package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestUpdateReservationBlocksNewWorkWithoutStoppingTasks(t *testing.T) {
	s := &server{browser: &fileBrowser{}, scheduler: &scheduleManager{active: map[string]context.CancelFunc{}}}
	reject := func(reason string) {
		t.Helper()
		if id := s.reserveUpgrade(); id != "" || s.desktopClosing || s.scheduler.updateHold {
			t.Fatal("accepted", reason)
		}
	}
	s.state.Status = "running"
	reject("running")
	s.state.Status = "scanning"
	reject("preview")
	s.state.Status = "idle"
	s.tasks = map[string]*server{"other": {state: state{Status: "running"}}}
	reject("second task")
	s.tasks = nil
	s.docker = &dockerManager{connecting: map[string]bool{"host": true}}
	reject("docker connection")
	s.docker = nil
	s.scheduler.active["job"] = func() { t.Fatal("cancelled running task") }
	reject("scheduled job")
	delete(s.scheduler.active, "job")
	s.scheduler.queue = []string{"waiting"}
	reject("queue")
	s.scheduler.queue = nil
	s.scheduler.store.Jobs = []scheduledJob{{Enabled: true, Next: time.Now().Add(time.Minute)}}
	reject("imminent job")
	s.scheduler.store.Jobs = nil
	s.browser.operations.Lock()
	reject("transfer")
	s.browser.operations.Unlock()
	s.browser.operations.LockEdit()
	reject("edit")
	s.browser.operations.UnlockEdit()
	s.servers = &serverManager{sessions: map[string]*sshTerminal{"term": {}}}
	reject("terminal")
	s.servers = nil
	s.browser.native = &nativePlayerManager{sessions: map[string]*nativePlayback{"video": {}}}
	reject("playback")
	s.browser.native = nil

	for _, remote := range []bool{false, true} {
		started, finish, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
		handler := s.updateGate.track(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { close(started); <-finish; io.WriteString(w, "complete") }), remote)
		out := httptest.NewRecorder()
		go func() {
			defer close(done)
			handler.ServeHTTP(out, httptest.NewRequest("POST", "/files/api/upload-chunk", nil))
		}()
		<-started
		reject("streaming")
		close(finish)
		<-done
		if out.Body.String() != "complete" {
			t.Fatal("upload was interrupted")
		}
		reject("between chunks")
		s.updateGate.quietUntil = time.Time{}
	}
	id := s.reserveUpgrade()
	if id == "" || !s.scheduler.updateHold {
		t.Fatal("could not reserve idle window")
	}
	if s.finishReservation("wrong", false) || s.reserveUpgrade() != "" {
		t.Fatal("duplicate reservation")
	}
	w := httptest.NewRecorder()
	s.updateGate.track(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("started during upgrade") }), false).ServeHTTP(w, httptest.NewRequest("POST", "/api/preview", nil))
	if w.Code != 503 || !s.finishReservation(id, false) || s.desktopClosing || s.scheduler.updateHold || !s.canUpdateNow() {
		t.Fatal("cancellation failed")
	}
}
func TestUpdateLocalDirectoryWatchDoesNotBlockInstall(t *testing.T) {
	s := &server{}
	for _, remote := range []bool{false, true} {
		handler := s.updateGate.track(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id := s.reserveUpgrade()
			if (id != "") == remote {
				t.Fatalf("unexpected reservation for remote=%t", remote)
			}
			if id != "" {
				s.finishReservation(id, false)
			}
		}), remote)
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/files/api/directory-watch", nil))
	}
}
func TestUpdateStartRace(t *testing.T) {
	for range 100 {
		s := &server{}
		var wg sync.WaitGroup
		wg.Add(2)
		var id string
		reserved := make(chan struct{})
		started := make(chan bool, 1)
		release := make(chan struct{})
		h := s.updateGate.track(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { started <- true; <-release }), false)
		go func() {
			defer wg.Done()
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest("POST", "/files/api/transfer", nil))
			if w.Code == 503 {
				started <- false
			}
		}()
		go func() { defer wg.Done(); id = s.reserveUpgrade(); close(reserved) }()
		active := <-started
		<-reserved
		// Keep any accepted request running until the reservation has completed.
		if active {
			if s.reserveUpgrade() != "" {
				t.Fatal("accepted during request")
			}
		}
		close(release)
		wg.Wait()
		if active == (id != "") {
			t.Fatal("rejected both contenders")
		}
		if id != "" {
			s.finishReservation(id, false)
		}
	}
}
func TestUpdateDownloadResumeAndRangeFallback(t *testing.T) {
	const content = "abcdefghij"
	hash := sha256.Sum256([]byte(content))
	m := appupdate.Manifest{Size: 10, SHA256: hex.EncodeToString(hash[:])}
	for _, mode := range []string{"resume", "ignore", "wrong range", "corrupt"} {
		t.Run(mode, func(t *testing.T) {
			var requests int
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if requests == 1 {
					io.WriteString(w, "abc")
					return
				}
				if r.Header.Get("Range") != "bytes=3-" {
					t.Error("lost partial download")
				}
				if mode == "ignore" {
					io.WriteString(w, content)
					return
				}
				v := "bytes 3-9/10"
				if mode == "wrong range" {
					v = "bytes 2-9/10"
				}
				w.Header().Set("Content-Range", v)
				w.WriteHeader(206)
				if mode == "corrupt" {
					io.WriteString(w, "xxxxxxx")
				} else {
					io.WriteString(w, "defghij")
				}
			}))
			defer srv.Close()
			u := applicationUpdate{directory: t.TempDir(), client: srv.Client()}
			if e := u.receivePackage(t.Context(), srv.URL, m, nil); e == nil {
				t.Fatal("accepted partial")
			}
			e := u.receivePackage(t.Context(), srv.URL, m, nil)
			got, readErr := os.ReadFile(filepath.Join(u.directory, updateInstallerName))
			if mode == "corrupt" || mode == "wrong range" {
				if e == nil || readErr == nil {
					t.Fatal("accepted invalid bytes")
				}
				return
			}
			if e != nil || readErr != nil || string(got) != content || u.snapshot().Received != 10 {
				t.Fatal(e, readErr, string(got))
			}
		})
	}
}

func TestUpdatePackageMirrorBodyFallback(t *testing.T) {
	const payload = "verified file"
	const original = "https://github.com/test/setup.exe"
	const route = "https://mirror.example"
	m := appupdate.Manifest{Size: int64(len(payload)), SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(payload)))}
	for _, mode := range []string{"short", "disconnected", "stalled", "corrupt", "html", "wrong-range", "both-corrupt", "cancel", "busy", "bad-cache"} {
		t.Run(mode, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				u := applicationUpdate{directory: t.TempDir()}
				u.state.Route = route
				part := filepath.Join(u.directory, ".partial-"+m.SHA256)
				if mode == "wrong-range" {
					if err := os.WriteFile(part, []byte(payload[:4]), 0600); err != nil {
						t.Fatal(err)
					}
				}
				if mode == "bad-cache" {
					if err := os.Mkdir(part, 0700); err != nil {
						t.Fatal(err)
					}
				}
				var mirror, origin int
				u.client = &http.Client{Transport: updateRoundTrip(func(req *http.Request) (*http.Response, error) {
					response := &http.Response{StatusCode: 200, Header: http.Header{}, ContentLength: m.Size}
					data := payload
					switch req.URL.String() {
					case route + "/" + original:
						mirror++
						switch mode {
						case "html":
							response.Header.Set("Content-Type", "text/html")
							data = "<html>"
						case "corrupt", "both-corrupt":
							data = strings.Repeat("X", len(data))
						case "wrong-range":
							response.StatusCode = 206
							response.Header.Set("Content-Range", "bytes 1-12/13")
						case "cancel":
							cancel()
							data = payload[:4]
						case "disconnected", "stalled":
							tail := interruptedUpdateReader{}
							if mode == "stalled" {
								tail.wait = req.Context()
							}
							response.Body = io.NopCloser(io.MultiReader(strings.NewReader(payload[:4]), tail))
							return response, nil
						default:
							data = payload[:4]
						}
					case original:
						origin++
						wantRange := ""
						switch mode {
						case "wrong-range", "disconnected", "stalled", "short":
							wantRange = "bytes=4-"
							data = payload[4:]
							response.StatusCode = 206
							response.Header.Set("Content-Range", "bytes 4-12/13")
							response.ContentLength = int64(len(data))
						case "both-corrupt":
							data = strings.Repeat("Y", len(data))
						}
						if r := req.Header.Get("Range"); r != wantRange {
							t.Fatalf("unexpected range %q, expected %q", r, wantRange)
						}
					default:
						t.Fatalf("untrusted URL %s", req.URL)
					}
					response.Body = io.NopCloser(strings.NewReader(data))
					return response, nil
				})}
				begin := time.Now()
				err := u.receivePackage(ctx, original, m, func() bool { return mode != "busy" })
				if mode == "stalled" && time.Since(begin) != updateMirrorStall {
					t.Fatal("stalled transfer did not switch after inactivity period")
				}
				got, readErr := os.ReadFile(filepath.Join(u.directory, updateInstallerName))
				switch mode {
				case "cancel", "busy", "bad-cache":
					if err == nil || readErr == nil || origin != 0 || u.snapshot().Fallback ||
						(mode == "busy" && !errors.Is(err, errYieldDownload)) ||
						(mode == "cancel" && !errors.Is(err, context.Canceled)) ||
						(mode == "bad-cache" && mirror != 0) {
						t.Fatal(err, readErr, origin, mirror)
					}
				default:
					if origin != 1 || mirror != 1 || !u.snapshot().Fallback {
						t.Fatal(err, origin, mirror)
					}
					if mode == "both-corrupt" {
						if err == nil || readErr == nil {
							t.Fatal("unverified package accepted")
						}
					} else if err != nil || readErr != nil || string(got) != payload || u.snapshot().Received != m.Size {
						t.Fatal(err, readErr, string(got))
					}
				}
			})
		})
	}
}

type interruptedUpdateReader struct{ wait context.Context }

func (r interruptedUpdateReader) Read([]byte) (int, error) {
	if r.wait != nil {
		<-r.wait.Done()
		return 0, r.wait.Err()
	}
	return 0, io.ErrUnexpectedEOF
}

func TestUpdateChannelsAndRevision(t *testing.T) {
	tags := []string{"v1.0.0", "v1.0.1-rc.2", "v1.0.1-rc.10", "v1.0.2-nightly.20261230", "v9.0.0-test", "v1/../2"}
	for ch, want := range map[string]string{"stable": tags[0], "rc": tags[2], "nightly": tags[3]} {
		v, e := chooseRelease(tags, ch, "0.9.0")
		if e != nil || v.Latest != want || !v.Available {
			t.Fatal(ch, v, e)
		}
	}
	orig := buildRevision
	defer func() { buildRevision = orig }()
	buildRevision = "20261201-120000"
	u := applicationUpdate{current: "1.0.0"}
	for rev, want := range map[string]bool{"20261201-115959": false, buildRevision: false, "20261201-120001": true} {
		m := appupdate.Manifest{Version: u.current, Asset: "hamster-toolbox-1.0.0-windows-x64-" + rev + "-setup.exe"}
		if u.newer(m) != want {
			t.Fatal(rev)
		}
	}
}
func TestUpdateRollbackOnIncompleteOrInvalidComponentSet(t *testing.T) {
	for _, missing := range []bool{true, false} {
		root := t.TempDir()
		stage, old := filepath.Join(root, "stage"), filepath.Join(root, "old")
		for _, d := range []string{stage, old} {
			if err := os.Mkdir(d, 0700); err != nil {
				t.Fatal(err)
			}
		}
		for _, name := range bundleEntries {
			for _, d := range []string{root, stage} {
				if missing && d == stage && name == "hamster-toolbox.exe" {
					continue
				}
				if err := os.WriteFile(filepath.Join(d, name), []byte(d), 0600); err != nil {
					t.Fatal(err)
				}
			}
		}
		if err := replaceComponents(root, stage, old, func() error { return errors.New("bad tree") }); err == nil {
			t.Fatal("expected failure")
		}
		for _, name := range bundleEntries {
			b, e := os.ReadFile(filepath.Join(root, name))
			if e != nil || string(b) != root {
				t.Fatal(name, e)
			}
		}
	}
}
func TestUpdateRejectsNonComponentEntries(t *testing.T) {
	for _, name := range []string{"../outside", "desktop-runtime/../../outside", "data/private", "tools/bin/file", "desktop-runtime/a:stream"} {
		f, e := os.CreateTemp(t.TempDir(), "z")
		if e != nil {
			t.Fatal(e)
		}
		w := zip.NewWriter(f)
		_, _ = w.Create(name)
		w.Close()
		info, _ := f.Stat()
		if unpackComponents(f, info.Size(), t.TempDir()) == nil {
			t.Fatal(name)
		}
		f.Close()
	}
}

// Start a real tool through its normal API while receiving the package.
// The task must finish successfully before the same download can resume.
func TestUpdateYieldsToRenameThenResumes(t *testing.T) {
	u := &applicationUpdate{directory: t.TempDir(), state: applicationUpdateState{Ready: true, State: "ready", Scheduled: true}}
	s := &server{dataDir: t.TempDir(), applicationUpdates: u}
	c := toolbox.DefaultConfig()
	c.Tool, c.Root, c.Find, c.Replace, c.Files, c.Dirs = "rename", t.TempDir(), "old", "new", true, false
	if err := os.WriteFile(filepath.Join(c.Root, "old.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if w := toolRequest(t, s, "rename", "plan", c); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	st := waitTool(t, s, "rename", "ready")
	release := make(chan struct{})
	start := make(chan struct{})
	var once sync.Once
	finish := func() { once.Do(func() { close(release) }); s.taskWait.Wait() }
	defer finish()
	s.taskExecutor = func(ctx context.Context, p *toolbox.Plan, log func(string), progress func(int, int), observe func(toolbox.FileOutcome)) toolbox.Result {
		close(start)
		select {
		case <-release:
		case <-ctx.Done():
			t.Error("upgrade cancelled work")
		}
		return toolbox.ExecuteObserved(ctx, p, log, progress, observe)
	}
	payload := strings.Repeat("a", 3<<20)
	hash := sha256.Sum256([]byte(payload))
	m := appupdate.Manifest{Size: int64(len(payload)), SHA256: hex.EncodeToString(hash[:])}
	resumed := false
	u.client = &http.Client{Transport: updateRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Range") == "" {
			if w := toolRequest(t, s, "rename", "execute", map[string]string{"PlanID": st.PlanID}); w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			select {
			case <-start:
			case <-time.After(5 * time.Second):
				t.Fatal("task didn't start")
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(payload))}, nil
		}
		n := u.snapshot().Received
		if n < 1<<20 || n >= m.Size || r.Header.Get("Range") != fmt.Sprintf("bytes=%d-", n) {
			t.Fatal("incorrect resume offset", n)
		}
		resumed = true
		return &http.Response{StatusCode: 206, Header: http.Header{"Content-Range": {fmt.Sprintf("bytes %d-%d/%d", n, m.Size-1, m.Size)}}, Body: io.NopCloser(strings.NewReader(payload[n:]))}, nil
	})}
	const url = "https://example.test/setup.exe"
	if err := u.receivePackage(t.Context(), url, m, s.desktopCanExit); !errors.Is(err, errYieldDownload) {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/desktop-client", strings.NewReader(`{"Action":"reserve-update","UpdateIntent":"scheduled"}`))
	r.RemoteAddr = "127.0.0.1:2345"
	w := httptest.NewRecorder()
	s.updateGate.track(http.HandlerFunc(s.api), false).ServeHTTP(w, r)
	var reservation struct{ Lease string }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &reservation) != nil || reservation.Lease != "" || u.reserved || s.desktopClosing {
		t.Fatal("unexpected exit", w.Body.String())
	}
	finish()
	if done := waitTool(t, s, "rename", "finished"); done.Result.Success != 1 {
		t.Fatal(done)
	}
	if b, e := os.ReadFile(filepath.Join(c.Root, "new.txt")); e != nil || string(b) != "keep" {
		t.Fatal(e)
	}
	if !s.canUpdateNow() {
		t.Fatal("still blocked")
	}
	if err := u.receivePackage(t.Context(), url, m, s.desktopCanExit); err != nil || !resumed {
		t.Fatal("resume failed", err)
	}
}

type updateRoundTrip func(*http.Request) (*http.Response, error)

func (f updateRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestUpdateMirrorFallbackAndFeed(t *testing.T) {
	u := applicationUpdate{directory: t.TempDir(), current: "0.1.0"}
	u.state.Supported = true
	for _, bad := range []string{"http://mirror", "https://user:pass@mirror/", "proxy:99999", "file:///tmp", "host:0"} {
		if u.preferences(updatePreferences{Channel: "stable", Route: bad}) == nil {
			t.Fatal(bad)
		}
	}
	if e := u.preferences(updatePreferences{Channel: "rc", Route: "https://mirror.example/"}); e != nil {
		t.Fatal(e)
	}
	u.client = &http.Client{Transport: updateRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "mirror.example" {
			return nil, fmt.Errorf("offline")
		}
		code, data := 429, ""
		if r.URL.Path == "/sizhaiwu/hamster-toolbox/releases.atom" {
			code = 200
			data = "<feed><entry><id>tag:github.com,2008:Repository/123/v1.0.0-rc.1</id></entry></feed>"
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(data))}, nil
	})}
	v, e := u.latest(t.Context(), false)
	if e != nil || !v.Available || !u.state.Fallback {
		t.Fatal(v, e)
	}
}

func TestUpdateMirrorInvalidListFallsBackInSameChannel(t *testing.T) {
	u := applicationUpdate{current: "0.1.0"}
	u.state.Channel, u.state.Route = "stable", "https://mirror.example"
	u.client = &http.Client{Transport: updateRoundTrip(func(r *http.Request) (*http.Response, error) {
		body := "[{\"tag_name\":\"v0.2.0\"},{\"tag_name\":\"v1.0.0-rc.1\"},{\"tag_name\":\"v3.0.0\",\"draft\":true}]"
		if r.URL.Host == "mirror.example" {
			body = "<html>sign in</html>"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	v, err := u.latest(t.Context(), true)
	if err != nil || !v.Available || v.Latest != "v0.2.0" || !u.snapshot().Fallback {
		t.Fatal(v, err)
	}
}

func TestUpdateRetryStopsAfterThreeAttempts(t *testing.T) {
	original := retryDelays
	retryDelays = []time.Duration{5 * time.Millisecond, 10 * time.Millisecond, 15 * time.Millisecond}
	defer func() { retryDelays = original }()
	var calls atomic.Int32
	u := &applicationUpdate{current: "0.3.5", client: &http.Client{Transport: updateRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		return nil, errors.New("offline")
	})}}
	u.state.Channel = "rc"
	u.state.Supported = true
	u.state.Mode = updateDownload
	u.check(t.Context(), false, true)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		v := u.snapshot()
		if calls.Load() == 4 && !v.Busy && v.State == "error" && v.RetryAt == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal(calls.Load(), u.snapshot())
}

func TestUpdateReservationPinsBuildAndHonoursCancellation(t *testing.T) {
	u := &applicationUpdate{directory: t.TempDir(), state: applicationUpdateState{Supported: true, Ready: true, State: "ready", Mode: updateDownload}}
	s := server{applicationUpdates: u}
	if u.reserve("idle") || u.reserve("scheduled") {
		t.Fatal("unexpected upgrade")
	}
	u.state.Scheduled = true
	if !u.reserve("scheduled") || u.reserve("") {
		t.Fatal("overlapping reservations")
	}
	id := s.reserveUpgrade()
	if id == "" {
		t.Fatal("could not lock idle instance")
	}
	u.check(t.Context(), true, true)
	if u.snapshot().Busy || u.preferences(updatePreferences{Channel: "rc"}) == nil || u.setMode(updateNotify) == nil {
		t.Fatal("build changed during shutdown")
	}
	if !s.finishReservation(id, false) || u.reserved || u.setMode(updateNotify) != nil {
		t.Fatal("reservation survived cancelled shutdown")
	}
}
func TestUpdateScheduleCancellation(t *testing.T) {
	s := server{applicationUpdates: &applicationUpdate{state: applicationUpdateState{Supported: true, Ready: true, State: "ready"}}}
	for _, action := range []string{"schedule", "cancel-schedule"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/api/application-update", strings.NewReader(fmt.Sprintf("{\"Action\":%q}", action)))
		r.RemoteAddr = "127.0.0.1:3210"
		s.applicationUpdateAPI(w, r)
		var got applicationUpdateState
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Scheduled != (action == "schedule") {
			t.Fatal(w.Body.String())
		}
	}
}

// Optional package acceptance. No process is started, and all mutations stay in t.TempDir().
func TestUpdateSignedPortableFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_TEST_UPGRADE_FIXTURE")
	if dir == "" {
		t.Skip("set HAMSTER_TEST_UPGRADE_FIXTURE with signed full and app archives")
	}
	key := appupdate.PublicKey(os.Getenv("HAMSTER_TEST_UPGRADE_PUBLIC"))
	for _, suffix := range []string{"bundle", "app"} {
		matches, e := filepath.Glob(filepath.Join(dir, "*-windows-"+suffix+".json"))
		if e != nil || len(matches) != 1 {
			t.Fatal(matches, e)
		}
		raw, _ := os.ReadFile(matches[0])
		sig, _ := os.ReadFile(matches[0] + ".sig")
		m, e := appupdate.Verify(raw, sig, key)
		if e != nil {
			t.Fatal(e)
		}
		path := filepath.Join(dir, m.Asset)
		if h, e := updateHash(path); e != nil || h != m.SHA256 {
			t.Fatal("bad signed archive", e)
		}
		root := t.TempDir()
		if e = os.WriteFile(filepath.Join(root, "keep.txt"), []byte("untouched"), 0600); e != nil {
			t.Fatal(e)
		}
		if suffix == "app" {
			if e = os.CopyFS(filepath.Join(root, "desktop-runtime"), os.DirFS(filepath.Join(dir, "payload", "desktop-runtime"))); e != nil {
				t.Fatal(e)
			}
		}
		f, e := os.Open(path)
		if e != nil {
			t.Fatal(e)
		}
		e = installComponents(root, f, m)
		f.Close()
		if e != nil {
			t.Fatal(suffix, e)
		}
		if b, e := os.ReadFile(filepath.Join(root, "keep.txt")); e != nil || string(b) != "untouched" {
			t.Fatal("non-program file changed")
		}
		t.Log(m.Asset, m.Size)
	}
}
