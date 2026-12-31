package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func captionExitFixture(t *testing.T) (*server, *captionEngine) {
	t.Helper()
	s := &server{browser: &fileBrowser{dataDir: t.TempDir()}, scheduler: &scheduleManager{}}
	return s, s.browser.nativePlayer().captions
}

func rejectCaptionExit(t *testing.T, s *server) {
	t.Helper()
	if s.desktopCanExit() || s.canUpdateNow() || s.reserveUpgrade() != "" || s.beginDesktopExit() ||
		s.desktopClosing || s.scheduler.updateHold || s.updateGate.held {
		t.Fatal("an active caption job must veto exit and upgrade without acquiring a hold")
	}
}

func TestUpdateWaitsForAsyncCaptionInstaller(t *testing.T) {
	s, e := captionExitFixture(t)
	const body = "synthetic model data"
	started, proceed := make(chan struct{}), make(chan struct{})
	var once sync.Once
	mirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		once.Do(func() { close(started) })
		<-proceed
		fmt.Fprint(w, body)
	}))
	defer mirror.Close()
	root := t.TempDir()
	e.customRoot.Store(&root)
	asset := captionAsset{Name: "model.bin", Size: int64(len(body)), Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(body))), URL: mirror.URL}
	component := captionComponent{ID: "test-caption-update", Size: asset.Size, Files: []captionAsset{asset}}
	captionCatalog[component.ID] = component
	defer delete(captionCatalog, component.ID)
	if err := e.assets.start(e, []string{component.ID}, false, ""); err != nil {
		t.Fatal(err)
	}
	defer func() {
		close(proceed)
		deadline := time.Now().Add(5 * time.Second)
		for {
			e.assets.mu.Lock()
			state := e.assets.progress
			e.assets.mu.Unlock()
			if !state.Running {
				if state.Error != "" || !captionInstalled(root, component.ID) || !s.canUpdateNow() {
					t.Fatalf("download interrupted or hold leaked: %+v", state)
				}
				return
			}
			if time.Now().After(deadline) {
				t.Fatal("installer did not complete")
			}
			time.Sleep(5 * time.Millisecond)
		}
	}()
	select {
	case <-started:
		rejectCaptionExit(t, s)
	case <-time.After(5 * time.Second):
		t.Fatal("installer did not contact the test server")
	}
}

func TestUpdateCaptionBackgroundAndRecovery(t *testing.T) {
	s, e := captionExitFixture(t)
	e.assets.mu.Lock()
	rejectCaptionExit(t, s)
	e.assets.mu.Unlock()
	for _, action := range []string{"assets-import", "assets-check", "assets-repair", "assets-remove"} {
		e.assets.progress = captionInstallProgress{Action: action, Running: true}
		rejectCaptionExit(t, s)
	}
	e.assets.progress.Running = false
	e.slot <- struct{}{} // asynchronous preload, diagnostics, or in-flight inference
	rejectCaptionExit(t, s)
	<-e.slot
	// Idle cached workers must not block exit forever.
	e.resident.Store(&captionWorker{})
	lease := s.reserveUpgrade()
	if lease == "" || e.activity.begin() || e.activity.startBatch() != "" {
		t.Fatal("new job accepted during the upgrade reservation")
	}
	if !s.finishReservation(lease, false) || !s.canUpdateNow() || !e.activity.begin() {
		t.Fatal("aborted upgrade did not restore caption admission")
	}
	rejectCaptionExit(t, s)
	e.activity.end()
	if !s.beginDesktopExit() || e.activity.begin() {
		t.Fatal("normal exit did not stop new native work")
	}
}

func TestUpdateCaptionRequestHandoff(t *testing.T) {
	for _, path := range []string{"/api/captions", "/files/api/captions", "/files/api/native-player"} {
		t.Run(path, func(t *testing.T) {
			s, e := captionExitFixture(t)
			handler := s.updateGate.track(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				rejectCaptionExit(t, s)
				e.slot <- struct{}{}
			}), false)
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path, nil))
			rejectCaptionExit(t, s)
			<-e.slot
			if !s.canUpdateNow() || !s.beginDesktopExit() {
				t.Fatal("completed handoff still blocks exit")
			}
		})
	}
}

func TestUpdateCaptionBatchLifecycle(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("only local Windows admins can start a full-video job")
	}
	s, e := captionExitFixture(t)
	post := func(action, token string, local bool, want int) string {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"Action": action, "Batch": token})
		r := httptest.NewRequest("POST", "/files/api/captions", strings.NewReader(string(body)))
		r.RemoteAddr = "127.0.0.1:41001"
		w := httptest.NewRecorder()
		s.updateGate.track(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			s.browser.captionAPI(w, r, local)
		}), false).ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(action, w.Code, w.Body.String())
		}
		var result struct{ Batch string }
		if want == 200 && json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal(action, w.Body.String())
		}
		return result.Batch
	}
	post("batch-start", "", false, 404)
	first := post("batch-start", "", true, 200)
	second := post("batch-start", "", true, 200)
	if first == "" || second == "" || first == second {
		t.Fatal("concurrent players need distinct leases")
	}
	rejectCaptionExit(t, s)
	post("batch-end", second, false, 404)
	post("batch-end", first, true, 200)
	post("batch-ping", first, true, 404)
	rejectCaptionExit(t, s)
	e.activity.batches[second] = time.Now().Add(time.Second)
	post("batch-ping", second, true, 200)
	if time.Until(e.activity.batches[second]) < time.Minute {
		t.Fatal("heartbeat failed to extend the lease")
	}
	e.activity.batches[second] = time.Now().Add(-time.Second)
	if !s.canUpdateNow() || e.activity.touchBatch(second) {
		t.Fatal("a lost renderer left a permanent hold")
	}
	last := post("batch-start", "", true, 200)
	post("batch-end", last, true, 200)
	if !s.canUpdateNow() || !s.beginDesktopExit() {
		t.Fatal("completed web job still blocks exit")
	}
	post("batch-start", "", true, 503)
}

func TestUpdateNativeCaptionYield(t *testing.T) {
	s, e := captionExitFixture(t)
	var jobs nativeCaptionJobs
	o := e.config()
	player := &nativePlayback{}
	v := nativePlaybackView{Duration: 3 * captionSeconds}
	// The interactive player is using the CPU. No chunk is scheduled, but
	// the whole-file job still has pending work.
	jobs.update(context.Background(), player, e, v, o, o, 0, "", "generate", false)
	if !jobs.status.Running || jobs.work != nil {
		t.Fatal("expected an mpv job between chunks")
	}
	rejectCaptionExit(t, s)
	jobs.finish(player, "", nativeCaptionJobResult{index: 0})
	rejectCaptionExit(t, s)
	jobs.finish(player, "", nativeCaptionJobResult{err: errors.New("test failure")})
	if !s.canUpdateNow() {
		t.Fatal("failed native job leaked a hold")
	}
}

func TestUpdateCaptionAdmissionRace(t *testing.T) {
	s, e := captionExitFixture(t)
	for range 100 {
		started := make(chan bool, 1)
		go func() { started <- e.activity.begin() }()
		lease := s.reserveUpgrade()
		ok := <-started
		if ok == (lease != "") {
			t.Fatal("caption job and update must be mutually exclusive")
		}
		if ok {
			e.activity.end()
		} else if !s.finishReservation(lease, false) {
			t.Fatal("failed to abort reservation")
		}
	}
}
