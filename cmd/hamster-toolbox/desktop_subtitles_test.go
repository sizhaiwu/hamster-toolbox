package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestDesktopSpeechBuffer(t *testing.T) {
	var b desktopSpeechBuffer
	q := make(chan desktopUtterance, 2)
	quiet := make([]byte, desktopFrameBytes)
	sound := make([]byte, desktopFrameBytes)
	b.write(bytes.Repeat(quiet, 3000), q)
	if len(q) != 0 || len(b.pcm) > 12*desktopFrameBytes {
		t.Fatal("retained idle audio")
	}
	for i := 1; i <= 3; i++ {
		for j := 0; j < len(sound); j += 2 {
			binary.LittleEndian.PutUint16(sound[j:], uint16(i*200))
		}
		b.write(bytes.Repeat(sound, 40), q)
		b.write(bytes.Repeat(quiet, 20), q)
	}
	if len(q) != 2 {
		t.Fatal("missing phrases")
	}
	for _, amp := range []uint16{400, 600} {
		chunk := (<-q).pcm
		if binary.LittleEndian.Uint16(chunk[20*desktopFrameBytes:]) != amp {
			t.Fatal("stale audio won over recent speech")
		}
	}
	b.write(bytes.Repeat(sound, 340), q)
	if len(q) != 2 || len((<-q).pcm) > desktopMaxFrames*desktopFrameBytes {
		t.Fatal("unbounded continuous audio")
	}
}

func TestDesktopSpeechFastDialogue(t *testing.T) {
	frames := func(count int, level uint16) []byte {
		return bytes.Repeat([]byte{byte(level), byte(level >> 8)}, count*desktopFrameBytes/2)
	}
	var b desktopSpeechBuffer
	q := make(chan desktopUtterance, 2)
	// Background sound never crosses the absolute silence threshold.
	b.write(frames(48, 4200), q)
	b.write(frames(6, 200), q)
	if len(q) != 1 || len((<-q).pcm) != 54*desktopFrameBytes {
		t.Fatal("missed a 120 ms pause over background audio")
	}
	// Continuous dialogue has just one short dip. A cut there must
	// preserve the beginning of the next word, including its timestamp.
	phrase := append(frames(96, 3500), frames(1, 120)...)
	tail := frames(desktopMaxFrames-97, 3000)
	before := time.Now()
	b.write(append(phrase, tail...), q)
	if len(q) != 1 {
		t.Fatal("continuous speech not delivered")
	}
	chunk := <-q
	if !bytes.Equal(chunk.pcm, phrase) || !bytes.Equal(b.pcm, tail) {
		t.Fatal("audio skipped or duplicated around the boundary")
	}
	cutTime := chunk.end.Add(time.Duration(desktopMaxFrames-97) * loopbackPeriod)
	if cutTime.Before(before) || cutTime.After(time.Now()) {
		t.Fatal("capture timestamp drifted")
	}
}

func TestDesktopSpeechCatchUp(t *testing.T) {
	now := time.Now()
	chunk := func(age time.Duration, frames int, level byte) desktopUtterance {
		return desktopUtterance{end: now.Add(-age), pcm: bytes.Repeat([]byte{level}, frames*desktopFrameBytes)}
	}
	q := make(chan desktopUtterance, 2)
	first := chunk(1800*time.Millisecond, 50, 1)
	next := chunk(600*time.Millisecond, 55, 2)
	q <- next
	got, dropped := first.catchUp(now, q)
	if dropped || got.end != next.end || !bytes.Equal(got.pcm, append(first.pcm, next.pcm...)) {
		t.Fatal("short adjacent phrases should be recognized together")
	}
	q <- chunk(2400*time.Millisecond, 110, 3)
	q <- chunk(200*time.Millisecond, 110, 4)
	got, dropped = chunk(6*time.Second, 120, 5).catchUp(now, q)
	if !dropped || got.pcm[0] != 4 || len(got.pcm) != 110*desktopFrameBytes || len(q) != 0 {
		t.Fatal("slow model replayed stale audio")
	}
	q <- next
	got, dropped = chunk(700*time.Millisecond, 45, 6).catchUp(now, q)
	if dropped || len(q) != 1 || got.pcm[0] != 6 {
		t.Fatal("unnecessary batching when current")
	}
}

func TestDesktopSubtitleBurst(t *testing.T) {
	var d desktopSubtitles
	now := time.Now()
	d.show(now, "早安", "Good morning")
	d.show(now.Add(100*time.Millisecond), "欢迎", "Welcome")
	if d.state.Main != "早安 欢迎" || d.state.Secondary != "Good morning Welcome" {
		t.Fatal("short utterance lost between polls")
	}
	d.show(now.Add(750*time.Millisecond), "再见", "Bye")
	if d.state.Main != "再见" || d.state.Secondary != "Bye" {
		t.Fatal("old caption retained")
	}
}

func TestDesktopSubtitleAccess(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows desktop")
	}
	s, e := captionExitFixture(t)
	e.root = t.TempDir()
	s.token = "desktop-owner"
	call := func(addr, token, origin, header string, remote bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "http://127.0.0.1/api/desktop-subtitles", strings.NewReader(`{"Action":"start"}`))
		req.RemoteAddr = addr
		req.Header.Set("X-Toolbox-Token", token)
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Hamster-Desktop", header)
		if remote {
			req = req.WithContext(context.WithValue(req.Context(), serverOwnerKey{}, true))
		}
		rec := httptest.NewRecorder()
		s.guard(s.api)(rec, req)
		return rec
	}
	const local = "127.0.0.1:42000"
	for _, r := range []*httptest.ResponseRecorder{
		call(local, "", "", "subtitles", false),
		call("192.0.2.1:8080", s.token, "", "subtitles", false),
		call(local, s.token, "", "subtitles", true),
		call(local, s.token, "", "", false),
		call(local, s.token, "http://127.0.0.1", "subtitles", false),
	} {
		if r.Code != http.StatusForbidden && r.Code != http.StatusNotFound {
			t.Fatalf("ordinary request got %d", r.Code)
		}
	}
	r := call(local, s.token, "", "subtitles", false)
	if r.Code != 200 || !strings.Contains(r.Body.String(), `"Error":"models"`) || !s.captionsIdle(false) {
		t.Fatalf("missing model guard: %d %s", r.Code, r.Body.String())
	}
}

func TestDesktopSubtitleLeaseAndExit(t *testing.T) {
	s, e := captionExitFixture(t)
	// No real device or inference. Occupy the slot while exercising session
	// cancellation and fail the test if the device does not close promptly.
	e.root = t.TempDir()
	e.options.Display = "original"
	fixtureCaptionComponent(t, "small", "model.bin", "x", "")
	for _, name := range []string{"small/model.bin", "py/python.exe", "py/python312.zip", "py/python312.dll", "py/faster_whisper/__init__.py", "py/faster_whisper/assets/silero_vad_v6.onnx", "py/ctranslate2/ctranslate2.dll", "py/ctranslate2/_ext.cp312-win_amd64.pyd", "py/onnxruntime/capi/onnxruntime_pybind11_state.pyd", "py/sentencepiece/_sentencepiece.cp312-win_amd64.pyd"} {
		p := filepath.Join(e.root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	e.slot <- struct{}{}
	captured, ended := make(chan string, 4), make(chan string, 4)
	capture := func(ctx context.Context, id string, emit func([]byte)) error {
		captured <- id
		<-ctx.Done()
		ended <- id
		return ctx.Err()
	}
	control := func(action, id string) desktopSubtitleState {
		return e.desktop.control(e, desktopSubtitleCommand{Action: action, ID: id, DeviceID: "headphones"}, capture)
	}
	check := func(ch chan string) {
		t.Helper()
		select {
		case got := <-ch:
			if got != "headphones" {
				t.Fatal(got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("device lifecycle timeout")
		}
	}
	start := control("start", "")
	if start.ID == "" || !start.Running {
		t.Fatalf("start: %+v", start)
	}
	check(captured)
	if control("start", "").Error != "busy" || control("poll", "another-window").Error != "expired" {
		t.Fatal("wrong owner admitted")
	}
	if e.activity.idle(false, nil) {
		t.Fatal("desktop stream absent from update gate")
	}
	rejectCaptionExit(t, s)
	if !control("pause", start.ID).Running {
		t.Fatal("lost paused session")
	}
	check(ended)
	control("resume", start.ID)
	check(captured)
	e.desktop.mu.Lock()
	e.desktop.until = time.Now().Add(-time.Second)
	e.desktop.mu.Unlock()
	e.desktop.expire(e, start.ID)
	check(ended)
	if control("poll", start.ID).Error != "expired" {
		t.Fatal("abandoned session revived")
	}
	next := control("start", "")
	check(captured)
	if control("stop", start.ID).Error != "expired" || !control("poll", next.ID).Running {
		t.Fatal("stale window stopped new session")
	}
	if control("stop", next.ID).Running {
		t.Fatal("did not stop")
	}
	check(ended)
	<-e.slot
	// Allow a cancelled inference goroutine to return the slot if both
	// select cases became ready at the same time.
	deadline := time.Now().Add(time.Second)
	for !s.captionsIdle(false) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if !s.captionsIdle(false) {
		t.Fatal("leaked activity")
	}
}

// Use only the synthetic school/window fixture, never the user's audio output.
func TestDesktopSubtitleSpeechIntegration(t *testing.T) {
	path := os.Getenv("CAPTION_TEST_VIDEO")
	if path == "" {
		t.Skip("set CAPTION_TEST_VIDEO to synthetic spoken fixture")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	pcm, err := toolbox.BrowserCaptionAudio(t.Context(), f, 0, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	_, e := captionExitFixture(t)
	e.root, err = filepath.Abs("ai-subtitles")
	if err != nil {
		t.Fatal(err)
	}
	e.options.Language = "en"
	e.options.Target = "zh"
	e.options.Device = "cpu"
	e.options.Engine = "lite"
	e.options.Display = "both"
	begin := time.Now()
	capture := func(ctx context.Context, _ string, emit func([]byte)) error {
		timer := time.NewTicker(20 * time.Millisecond)
		defer timer.Stop()
		for i := 0; i+desktopFrameBytes <= len(pcm); i += desktopFrameBytes {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				emit(pcm[i : i+desktopFrameBytes])
			}
		}
		<-ctx.Done()
		return ctx.Err()
	}
	state := e.desktop.control(e, desktopSubtitleCommand{Action: "start"}, capture)
	if !state.Running {
		t.Fatal(state.Error)
	}
	defer func() {
		e.desktop.control(e, desktopSubtitleCommand{Action: "stop", ID: state.ID}, capture)
		e.slot <- struct{}{}
		e.release()
		<-e.slot
	}()
	var prior string
	for time.Since(begin) < 40*time.Second {
		time.Sleep(100 * time.Millisecond)
		state = e.desktop.control(e, desktopSubtitleCommand{Action: "poll", ID: state.ID}, capture)
		if !state.Running {
			t.Fatal(state.Error)
		}
		if state.Main != "" && state.Main != prior {
			t.Logf("after %v: %s / %s", time.Since(begin).Round(time.Millisecond), state.Main, state.Secondary)
			prior = state.Main
		}
		if strings.Contains(state.Main, "学校") && strings.Contains(strings.ToLower(state.Secondary), "school") {
			if entries, _ := os.ReadDir(e.cache); len(entries) != 0 {
				t.Fatal("desktop audio was cached")
			}
			return
		}
	}
	t.Fatal("missing bilingual speech")
}
