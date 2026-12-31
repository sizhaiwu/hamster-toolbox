package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCaptionOptionalModelBudget(t *testing.T) {
	o := captionOptions{Model: "kotoba", Translator: "mt7", Engine: "gpu", Device: "auto", Budget: 8192,
		captionView: captionView{Display: "chinese"}, Ahead: 24, Idle: 60}
	o.defaults()
	for _, model := range []string{"kotoba", "qwen06", "qwen17", "turbo"} {
		o.Model = model
		if !o.valid() {
			t.Fatal(o)
		}
		for _, tc := range []struct {
			vram      int
			installed bool
			want      string
		}{{4096, true, "quality7"}, {8192, true, "gpu7"}, {8192, false, "lite"}} {
			p := o.resolve(captionHardware{CUDA: true, VRAM: tc.vram}, true, tc.installed, false)
			if p.Engine != tc.want {
				t.Fatalf("%s with %+v got %+v", model, tc, p)
			}
		}
	}
	o.Device = "cpu"
	if _, engine := o.plan(true); engine != "quality7" {
		t.Fatal(engine)
	}
	o.Translator = "unknown"
	if o.valid() {
		t.Fatal("unknown translator accepted")
	}
}

func TestCaptionOptionsAndAccess(t *testing.T) {
	dir := t.TempDir()
	b := &fileBrowser{dataDir: dir}
	e := b.nativePlayer().captions
	o := e.config()
	if !o.valid() || o.Guests || o.Auto || o.Preload || !o.Cache {
		t.Fatal(o)
	}
	o.Language = "../../invalid"
	if o.valid() {
		t.Fatal("invalid language accepted")
	}
	for _, action := range []string{"guest-access", "vc-help", "location", "diagnose", "assets-check", "assets-repair", "assets-remove", "assets-link", "assets-folder", "assets-download", "assets-import", "assets-status", "assets-cancel", "settings", "warm", "prepare", "clear", "save", "release", "segment"} {
		req := httptest.NewRequest("POST", "/files/api/captions", strings.NewReader("{\"Action\":\""+action+"\"}"))
		w := httptest.NewRecorder()
		b.captionAPI(w, req, false)
		if w.Code != 404 {
			t.Fatalf("guest action %s: %d", action, w.Code)
		}
	}
	if captionAudio([]nativeMediaTrack{{Type: "video"}, {Type: "audio"}, {Type: "audio", Selected: true}}) != 1 {
		t.Fatal("wrong audio stream")
	}
	if captionAudio([]nativeMediaTrack{{Type: "audio", Selected: true, External: true}}) != -1 {
		t.Fatal("external audio")
	}
	r := captionResult{Lines: []captionLine{{Start: 1, End: 2, Text: "Hello", Chinese: "你好"}}}
	if a, b := r.at(1, "both"); a != "你好" || b != "Hello" {
		t.Fatal(a, b)
	}
	if a, _ := r.at(2, "both"); a != "" {
		t.Fatal("stale cue")
	}
}

func TestCaptionSharingPolicy(t *testing.T) {
	b := guestLoginFixture(t)
	e := b.nativePlayer().captions
	e.root = t.TempDir()
	e.options.Auto = true
	e.options.Preload = true
	request := func(role, body string, status int) map[string]any {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/captions?root=synthetic-share", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:43210"
		if role == "remote" {
			req = req.WithContext(context.WithValue(req.Context(), serverOwnerKey{}, "remote"))
		}
		w := httptest.NewRecorder()
		b.captionAPI(w, req, role != "guest")
		if w.Code != status {
			t.Fatalf("%s: %s got %d: %s", role, body, w.Code, w.Body.String())
		}
		var result map[string]any
		if status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	denied := request("guest", `{"Action":"options"}`, 200)
	if denied["Allowed"] != false || denied["View"] != nil || denied["Fields"] != nil {
		t.Fatal("guest received host preferences", denied)
	}
	for _, role := range []string{"guest", "remote"} {
		request(role, `{"Action":"guest-access","Guests":true}`, 404)
	}
	remote := request("remote", `{"Action":"options"}`, 200)
	if remote["Allowed"] != true || remote["Export"] != false || e.config().Guests {
		t.Fatal("remote owner and file-sharing guest permissions were conflated")
	}
	e.options.Guests = true
	guest := request("guest", `{"Action":"options"}`, 200)
	if guest["Allowed"] != true || guest["Available"] != false || guest["Auto"] != false || guest["Preload"] != false || guest["Export"] != false {
		t.Fatal("guest must wait for host models and opt in", guest)
	}
	for _, action := range []string{"guest-access", "settings", "save", "batch-start", "coverage", "warm-player", "prepare", "assets-download"} {
		request("guest", `{"Action":"`+action+`"}`, 404)
	}
	request("guest", `{"Action":"segment","Path":"../private.mp4"}`, 400)
}

func TestCaptionCUDAUnavailable(t *testing.T) {
	if os.Getenv("CAPTION_TEST_VIDEO") == "" {
		t.Skip("requires the local caption runtime")
	}
	t.Setenv("CUDA_VISIBLE_DEVICES", "-1")
	e := newCaptionEngine(t.TempDir())
	e.root, _ = filepath.Abs("ai-subtitles")
	defer e.release()
	r, err := e.infer(captionInput{Warm: true, Model: "small", Device: "cuda", Engine: "gpu", Language: "en", Target: "zh"}, 15)
	if err != nil || r.Device != "cpu" || e.fallbackUntil.Load() <= time.Now().Unix() {
		t.Fatal("CPU recovery", r.Device, err)
	}
	if e.worker == nil || e.worker.device != "cpu" || e.worker.engine != "quality" {
		t.Fatal("translator did not fall back with recognition")
	}
}

func TestCaptionHardwarePlan(t *testing.T) {
	o := newCaptionEngine(t.TempDir()).config()
	o.Model, o.Engine = "turbo", "gpu"
	nvidia := captionHardware{Adapter: "NVIDIA", CUDA: true, VRAM: 16380}
	for _, tc := range []struct {
		hw                     captionHardware
		installed, fail        bool
		device, engine, reason string
	}{
		{captionHardware{Adapter: "AMD Radeon"}, true, false, "cpu", "quality", "driver"},
		{captionHardware{Adapter: "Intel Iris"}, false, false, "cpu", "quality", "driver"},
		{captionHardware{}, false, false, "cpu", "quality", "driver"},
		{nvidia, false, false, "cpu", "quality", "component"},
		{nvidia, true, true, "cpu", "quality", "fallback"},
		{nvidia, true, false, "cuda", "gpu", ""},
		{captionHardware{CUDA: true, VRAM: 1024}, true, false, "cpu", "quality", "budget"},
		{captionHardware{CUDA: true, VRAM: 3072}, true, false, "cuda", "quality", "budget"},
	} {
		for _, d := range []string{"auto", "cuda"} {
			o.Device = d
			p := o.resolve(tc.hw, tc.installed, true, tc.fail)
			if p.Device != tc.device || p.Engine != tc.engine || p.Reason != tc.reason {
				t.Fatalf("%+v: %+v", tc, p)
			}
		}
	}
	o.Device = "cpu"
	if p := o.resolve(nvidia, true, false, false); p.Device != "cpu" || p.Engine != "lite" || p.Reason != "cpu" {
		t.Fatal(p)
	}
}

func TestCaptionViewMigrationAndIsolation(t *testing.T) {
	dir := t.TempDir()
	legacy := []byte(`{"Model":"turbo","Display":"both","Language":"ja","Device":"cpu","Ahead":48,"Idle":180,"Cache":true}`)
	if err := os.WriteFile(filepath.Join(dir, "captions.json"), legacy, 0600); err != nil {
		t.Fatal(err)
	}
	b := &fileBrowser{dataDir: dir}
	e := b.nativePlayer().captions
	o := e.config()
	if !o.valid() || o.Target != "zh" || o.Language != "ja" || o.Size != "100" || o.Display != "both" || o.Position != "bottom" || o.Model != "turbo" {
		t.Fatal(o)
	}
	for _, choice := range captionLanguages {
		v := o.captionView
		v.Language, v.Target = choice[0], choice[0]
		if !v.valid() {
			t.Fatal(choice)
		}
	}
	for _, key := range []string{"Language", "Target", "Display", "Color", "Size", "Background", "Position"} {
		v := o.captionView
		if err := json.Unmarshal([]byte(`{"`+key+`":"unexpected"}`), &v); err != nil {
			t.Fatal(err)
		}
		if v.valid() {
			t.Fatal(key)
		}
	}
	v := o.captionView
	v.Target = "es"
	v.Size = "150"
	data, _ := json.Marshal(map[string]any{"Action": "segment", "View": v, "Path": "missing.mp4"})
	req := httptest.NewRequest("POST", "/files/api/captions", strings.NewReader(string(data)))
	b.captionAPI(httptest.NewRecorder(), req, true)
	if e.config() != o {
		t.Fatal("local override persisted")
	}
}

func TestCaptionRealPlayer(t *testing.T) {
	file := os.Getenv("CAPTION_TEST_VIDEO")
	if file == "" {
		t.Skip("set CAPTION_TEST_VIDEO to the synthetic school/window fixture")
	}
	file = filepath.Clean(file)
	dir := t.TempDir()
	program, err := exec.LookPath("mpv.exe")
	if err != nil {
		t.Fatal(err)
	}
	e := newCaptionEngine(dir)
	e.root, err = filepath.Abs("ai-subtitles")
	if err != nil {
		t.Fatal(err)
	}
	if !e.ready(e.config()) {
		t.Fatalf("missing components at %s", e.root)
	}
	e.options.Display = "both"
	e.options.Idle = 15
	m := &nativePlayerManager{program: program, dataDir: dir, windowSize: "compact", sessions: map[string]*nativePlayback{}, captions: e}
	if err = m.open(file, "video"); err != nil {
		t.Fatal(err)
	}
	s := m.mediaSessions()[0]
	defer func() {
		_ = s.send([]any{"quit"})
		e.slot <- struct{}{}
		e.release()
		<-e.slot
	}()
	wait := func(label string, fn func() bool) {
		t.Helper()
		for deadline := time.Now().Add(25 * time.Second); time.Now().Before(deadline); {
			if fn() {
				return
			}
			time.Sleep(75 * time.Millisecond)
		}
		for _, prop := range []string{"user-data/hamster-cc", "user-data/hamster-cc-view", "user-data/hamster-cc-trigger", "mouse-pos"} {
			v, _ := nativeTestProperty(s, prop)
			t.Log(prop, string(v))
		}
		t.Fatal(label, m.status())
	}
	wait("connected", func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.view.Connected && s.view.Duration > 30 })
	send := func(args ...any) {
		t.Helper()
		if err := s.request(args); err != nil {
			t.Fatal(err)
		}
	}
	// Use only the test's IPC mouse commands. Real cursor events from the
	// desktop can otherwise move the pointer between synthetic down and up.
	send("set_property", "input-cursor", false)
	send("set_property", "pause", true)
	send("set_property", "mute", true)
	send("seek", 2.5, "absolute+exact")
	wait("controls", func() bool { _, err := nativeTestProperty(s, "user-data/hamster-controls"); return err == nil })
	send("script-message", "hamster-controls-show", "yes")
	click := func(id string) {
		t.Helper()
		var target nativeControlRect
		wait(id, func() bool {
			v, err := nativeTestProperty(s, "user-data/hamster-controls")
			var layout nativeControlLayout
			if err != nil || json.Unmarshal(v, &layout) != nil {
				return false
			}
			for _, button := range layout.Controls {
				if button.ID == id {
					target = button
					return true
				}
			}
			return false
		})
		nativeTestClick(t, s, target)
	}
	click("speed")
	click("cc-Speed-1.5")
	wait("choose speed", func() bool {
		data, err := nativeTestProperty(s, "speed")
		var v float64
		return err == nil && json.Unmarshal(data, &v) == nil && v == 1.5
	})
	// mpv reports the speed change before Lua finishes closing the menu
	// and restoring the control bar's mouse region.
	wait("speed menu closed", func() bool {
		v, err := nativeTestProperty(s, "user-data/hamster-controls")
		var layout nativeControlLayout
		if err != nil || json.Unmarshal(v, &layout) != nil || !layout.Bottom {
			return false
		}
		for _, button := range layout.Controls {
			if strings.HasPrefix(button.ID, "cc-Speed-") {
				return false
			}
		}
		return true
	})
	send("set_property", "speed", 1)
	jobs := func(check func(nativeCaptionJobStatus) bool) bool {
		v, err := nativeTestProperty(s, "user-data/hamster-cc-jobs")
		var st nativeCaptionJobStatus
		return err == nil && json.Unmarshal(v, &st) == nil && st.Total > 0 && !st.Checking && check(st)
	}
	click("cc-menu")
	wait("empty cache", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return st.Cache && !st.Warmed && st.Done == 0 })
	})
	click("cc-warm")
	wait("preloaded without caching captions", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return st.Warmed && !st.Warming && st.Done == 0 })
	})
	click("cc-generate")
	wait("generating", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return st.Running })
	})
	click("cc-generate")
	wait("canceled", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return !st.Running && st.Done < st.Total })
	})
	click("cc-generate")
	wait("full video cached", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return !st.Running && st.Done == st.Total })
	})
	click("cc-close")
	e.slot <- struct{}{}
	e.release()
	<-e.slot
	click("cc-menu")
	wait("cache persists after model release", func() bool {
		return jobs(func(st nativeCaptionJobStatus) bool { return !st.Warmed && st.Done == st.Total })
	})
	click("cc-close")
	wait("caption menu closed", func() bool {
		v, err := nativeTestProperty(s, "user-data/hamster-controls")
		return err == nil && !strings.Contains(string(v), "cc-close")
	})
	click("captions")
	cc := func(word string, enabled bool) bool {
		v, err := nativeTestProperty(s, "user-data/hamster-cc")
		var data struct {
			Enabled         bool
			Main, Secondary string
		}
		if err != nil || json.Unmarshal(v, &data) != nil || data.Enabled != enabled {
			return false
		}
		return strings.Contains(data.Main, word) && (!enabled || data.Secondary != "")
	}
	wait("CC first", func() bool { return cc("学校", true) })
	click("cc-menu")
	click("cc-Size")
	click("cc-Size-125")
	click("cc-Background")
	click("cc-Background-dark")
	wait("style", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.captionOverride != nil && s.captionOverride.Size == "125" && s.captionOverride.Background == "dark"
	})
	click("cc-Target")
	click("cc-Target-es")
	wait("Spanish translation", func() bool { return cc("escuela", true) })
	click("cc-Target")
	click("cc-Target-zh")
	wait("target Chinese", func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.captionOverride.Target == "zh" })
	click("cc-close")
	wait("Chinese again", func() bool { return cc("学校", true) })
	if e.config().Size != "100" {
		t.Fatal("player changed global style")
	}
	send("seek", 13.25, "absolute+exact")
	wait("CC seek", func() bool { return cc("窗", true) })
	send("seek", 2.5, "absolute+exact")
	wait("CC reverse", func() bool { return cc("学校", true) })
	send("set_property", "aid", 2)
	wait("track change", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return captionAudio(s.view.Tracks) == 1
	})
	wait("decoder ready", func() bool { v, err := nativeTestProperty(s, "seeking"); return err == nil && string(v) == "false" })
	send("seek", 0.6, "absolute+exact")
	wait("CC audio", func() bool { return cc("窗", true) })
	send("keypress", "Ctrl+s")
	wait("CC off", func() bool { return cc("", false) })
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	result, err := e.segment(context.Background(), f, 0, 0, e.config())
	if err != nil || !result.Cached || len(result.Lines) == 0 {
		t.Fatal(result, err)
	}
	t.Log("cached", result.Device, result.Lines[0])
	if e.hasTranslationModel() {
		// A different translator reuses the timed source but not the old translation.
		o := e.config()
		o.Engine = "lite"
		changed, err := e.segment(context.Background(), f, 0, 0, o)
		if err != nil || changed.Cached || len(changed.Lines) == 0 || changed.Translation != "lite" || changed.Lines[0].Start != result.Lines[0].Start {
			t.Fatal("translator change", changed, err)
		}
		hit, err := e.segment(context.Background(), f, 0, 0, o)
		if err != nil || !hit.Cached {
			t.Fatal("translator cache", hit, err)
		}
	}
	wait("idle release", func() bool { e.slot <- struct{}{}; defer func() { <-e.slot }(); return e.worker == nil })
}

func TestCaptionAdjacentContext(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	add := func(source string, n int, language string) {
		e.remember(source, n, captionResult{Language: language, Lines: []captionLine{{Text: "テスト"}}})
	}
	add("one", 1, "ja")
	add("one", 2, "ja")
	add("one", 2, "ja")
	if len(e.recent[0]) != 1 || len(e.recent[1]) != 1 {
		t.Fatal("lost adjacency on cache hit")
	}
	add("one", 5, "ja")
	if len(e.recent[0]) != 0 {
		t.Fatal("context leaked across a seek")
	}
	add("two", 6, "ja")
	if len(e.recent[0]) != 0 {
		t.Fatal("context leaked between files")
	}
	add("two", 7, "en")
	if len(e.recent[0])+len(e.recent[1]) != 0 {
		t.Fatal("context leaked across languages")
	}
}

func TestCaptionBudget(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	o := e.config()
	if o.Engine != "quality" {
		t.Fatal(o)
	}
	for _, tc := range []struct {
		model, device       string
		budget              int
		installed           bool
		wantDev, wantEngine string
	}{
		{"small", "auto", 1024, true, "auto", "quality"},
		{"turbo", "auto", 1024, true, "cpu", "quality"},
		{"turbo", "cuda", 4096, true, "cuda", "gpu"},
		{"small", "cpu", 0, true, "cpu", "quality"},
		{"small", "auto", 0, false, "auto", "lite"},
	} {
		o.Model, o.Device, o.Budget, o.Engine = tc.model, tc.device, tc.budget, "gpu"
		d, m := o.plan(tc.installed)
		if !o.valid() || d != tc.wantDev || m != tc.wantEngine {
			t.Fatal(tc, d, m)
		}
	}
	o.Budget = -1
	if o.valid() {
		t.Fatal("bad budget")
	}
	o.Budget = 0
	o.Engine = "other"
	if o.valid() {
		t.Fatal("bad engine")
	}
}
