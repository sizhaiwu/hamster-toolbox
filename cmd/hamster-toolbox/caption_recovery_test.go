package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func fixtureCaptionComponent(t *testing.T, id, name, content, url string) captionComponent {
	t.Helper()
	f := captionAsset{Name: name, Size: int64(len(content)), Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(content))), URL: url}
	c := captionComponent{ID: id, Label: id, Size: f.Size, Files: []captionAsset{f}}
	old, exists := captionCatalog[id]
	captionCatalog[id] = c
	t.Cleanup(func() {
		if exists {
			captionCatalog[id] = old
		} else {
			delete(captionCatalog, id)
		}
	})
	return c
}

func TestCaptionSwitchBackToDefaultTranslator(t *testing.T) {
	data := t.TempDir()
	e := newCaptionEngine(data)
	e.options.Translator = "mt7"
	before := e.config()
	fixtureCaptionComponent(t, "mt", "model.bin", "model", "")
	if err := e.assets.start(e, []string{"mt"}, true, "mt"); err != nil {
		t.Fatal(err)
	}
	if p := captionFinished(t, e); p.Error == "" || e.config() != before {
		t.Fatal("failed install changed translator", p)
	}
	putCaptionFile(t, filepath.Join(e.location(), "mt", "model.bin"), "model")
	putCaptionFile(t, filepath.Join(e.location(), "mt", "llama_cpp", "lib", "llama.dll"), "runtime")
	if err := e.assets.start(e, []string{"mt"}, false, "mt"); err != nil {
		t.Fatal(err)
	}
	expected := before
	expected.Translator = ""
	if p := captionFinished(t, e); p.Error != "" || e.config() != expected || newCaptionEngine(data).config() != expected {
		t.Fatalf("did not persist default translator after install: %+v %+v", e.config(), p)
	}
}

func putCaptionFile(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func wantCaptionFile(t *testing.T, name, content string) {
	t.Helper()
	got, err := os.ReadFile(name)
	if err != nil || string(got) != content {
		t.Fatalf("%s: %v, %q", name, err, got)
	}
}

func captionFinished(t *testing.T, e *captionEngine) captionInstallProgress {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		e.assets.mu.Lock()
		p := e.assets.progress
		e.assets.mu.Unlock()
		if !p.Running {
			return p
		}
		if time.Now().After(deadline) {
			t.Fatal("job did not finish", p)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestCaptionStoragePreflight(t *testing.T) {
	root := filepath.Join(t.TempDir(), "新用户", "ai-subtitles")
	if free, _ := captionDisk(root); free < 0 {
		t.Fatal("unable to check free space before first installation")
	}
	c := captionCatalog["base"]
	peak, installed := c.space(root, false)
	if peak != c.Size*2 || installed != c.Size {
		t.Fatal(peak, installed)
	}
	for _, test := range []struct {
		queue   []captionComponent
		free    int64
		offline bool
		fat32   bool
		want    error
	}{
		{[]captionComponent{c}, peak - 1, false, false, errCaptionSpace},
		{[]captionComponent{c}, peak, false, true, nil},
		{[]captionComponent{c, c}, peak*2 - installed, false, false, nil},
		{[]captionComponent{c, c}, peak*2 - installed - 1, false, false, errCaptionSpace},
		{[]captionComponent{captionCatalog["mt7"]}, -1, false, true, errCaptionFAT32},
		{[]captionComponent{c}, -1, false, false, nil},
		{[]captionComponent{c}, -1, true, false, errCaptionOffline},
	} {
		err := captionPreflight(root, test.queue, test.offline, test.free, test.fat32)
		if !errors.Is(err, test.want) {
			t.Fatalf("got %v, want %v", err, test.want)
		}
	}
	missing := c.offlineMissing(root)
	if len(missing) != len(c.Files) || missing[0] != "config.json" {
		t.Fatal(missing)
	}
	putCaptionFile(t, filepath.Join(root, ".downloads", c.ID, "model.bin.part"), "part")
	if next, _ := c.space(root, false); next != peak-4 {
		t.Fatal(next)
	}
}

func TestCaptionRecoveryLifecycle(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	if err := e.setLocation(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	root := e.location()
	const data = "verified model"
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, data)
	}))
	defer s.Close()
	c := fixtureCaptionComponent(t, "fixture", "model.bin", data, s.URL)
	b := &fileBrowser{}
	do := func(action, code string) captionInstallProgress {
		t.Helper()
		if err := b.captionAssets(e, action, c.ID, "", nil); err != nil {
			t.Fatal(err)
		}
		p := captionFinished(t, e)
		if p.Code != code || (code == "") != (p.Error == "") {
			t.Fatalf("%s: %+v", action, p)
		}
		return p
	}
	if err := b.captionAssets(e, "assets-remove", "py", "", nil); err == nil {
		t.Fatal("shared runtime removal was accepted")
	}
	dest := filepath.Join(root, c.ID, "model.bin")
	user := filepath.Join(root, c.ID, "user.txt")
	manual := filepath.Join(root, "offline", c.ID, "model.bin")
	part := filepath.Join(root, ".downloads", c.ID, "model.bin.part")
	bad := strings.Repeat("x", len(data))
	putCaptionFile(t, manual, bad)
	putCaptionFile(t, part, bad)
	putCaptionFile(t, dest, bad)
	putCaptionFile(t, user, "preserve")
	do("assets-check", "hash")
	do("assets-remove", "hash")
	wantCaptionFile(t, dest, bad)
	e.slot <- struct{}{}
	do("assets-repair", "busy")
	<-e.slot
	wantCaptionFile(t, dest, bad)
	wantCaptionFile(t, user, "preserve")
	wantCaptionFile(t, part, data)
	p := do("assets-repair", "")
	if p.Backup == "" || p.Phase != "已修复" || calls.Load() != 1 {
		t.Fatalf("repair lost backup or didn't reuse cache: %+v, %d", p, calls.Load())
	}
	wantCaptionFile(t, filepath.Join(p.Backup, c.ID, "user.txt"), "preserve")
	wantCaptionFile(t, filepath.Join(p.Backup, c.ID, "model.bin"), bad)
	wantCaptionFile(t, dest, data)
	wantCaptionFile(t, manual, bad)
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("published cache copy not removed", err)
	}
	do("assets-check", "")
	putCaptionFile(t, user, "preserve")
	token := e.activity.startBatch()
	do("assets-remove", "busy")
	wantCaptionFile(t, dest, data)
	e.activity.mu.Lock()
	delete(e.activity.batches, token)
	e.activity.mu.Unlock()
	if p := do("assets-remove", ""); p.Done != int64(len(data)) || p.Total != p.Done {
		t.Fatalf("removal progress: %+v", p)
	}
	if c.present(root) || captionInstalled(root, c.ID) {
		t.Fatal("model still installed")
	}
	wantCaptionFile(t, user, "preserve")
	wantCaptionFile(t, manual, bad)
}

func TestCaptionRecoveryRollback(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	root := e.location()
	c := fixtureCaptionComponent(t, "fixture", "model.bin", "valid", "")
	dest := filepath.Join(root, c.ID, "model.bin")
	putCaptionFile(t, dest, "existing")
	if err := e.assets.publish(context.Background(), e, root, c, filepath.Join(root, "missing"), nil); err == nil {
		t.Fatal("missing stage was published")
	}
	wantCaptionFile(t, dest, "existing")
	if dirs, err := os.ReadDir(root); err != nil || len(dirs) != 1 {
		t.Fatal("rollback left residue", dirs, err)
	}
}

func TestCaptionRecoveryReceipt(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	root := e.location()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	w, err := z.Create("library/file")
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprint(w, "test")
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	c := fixtureCaptionComponent(t, "runtime", "runtime.whl", buf.String(), "")
	putCaptionFile(t, filepath.Join(root, "offline", c.ID, "runtime.whl"), buf.String())
	if err := e.assets.installComponent(t.Context(), e, root, c, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.assets.verify(t.Context(), root, c); err != nil {
		t.Fatal(err)
	}
	if p := e.assets.progress; p.Total != 4 || p.Done != 4 || p.File != filepath.FromSlash("library/file") {
		t.Fatalf("expected unpacked member size, got %+v", p)
	}
	putCaptionFile(t, filepath.Join(root, c.ID, "library", "file"), "bad!")
	if _, err := e.assets.verify(t.Context(), root, c); !errors.Is(err, errCaptionHash) {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, c.ID, captionReceipt)); err != nil {
		t.Fatal(err)
	}
	if phase, err := e.assets.verify(t.Context(), root, c); err != nil || phase != "已检查关键文件" {
		t.Fatal(phase, err)
	}
	if p := e.assets.progress; p.Total != 0 || p.Done != 0 {
		t.Fatalf("legacy installation has no member bytes to hash: %+v", p)
	}
	// A legacy runtime can share a directory with ordinary model weights.
	c.Files = append(c.Files, fixtureCaptionComponent(t, "weights", "model.bin", "valid", "").Files[0])
	putCaptionFile(t, filepath.Join(root, c.ID, "model.bin"), "wrong")
	if _, err := e.assets.verify(t.Context(), root, c); !errors.Is(err, errCaptionHash) {
		t.Fatal("legacy runtime skipped model verification", err)
	}
}

type captionCheckContext struct {
	context.Context
	check func()
}

func (c captionCheckContext) Err() error {
	c.check()
	return c.Context.Err()
}

func TestCaptionVerificationStreaming(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	root := e.location()
	data := strings.Repeat("x", 2<<20)
	c := fixtureCaptionComponent(t, "weights", "model.bin", data, "")
	putCaptionFile(t, filepath.Join(root, c.ID, "model.bin"), data)
	// Cancel synchronously at the next read after seeing partial progress.
	// This also catches implementations that only report whole-file sizes.
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	watch := captionCheckContext{ctx, func() {
		if p := e.assets.progress; p.Done > 0 && p.Done < p.Total {
			cancel()
		}
	}}
	if _, err := e.assets.verify(watch, root, c); !errors.Is(err, context.Canceled) {
		t.Fatalf("no cancellable partial progress: %v", err)
	}
	if p := e.assets.progress; p.File != "model.bin" || p.Total != int64(len(data)) || p.Done <= 0 || p.Done >= p.Total {
		t.Fatalf("unexpected partial progress: %+v", p)
	}
	if _, err := e.assets.verify(t.Context(), root, c); err != nil {
		t.Fatal(err)
	}
	if p := e.assets.progress; p.Total != int64(len(data)) || p.Done != p.Total {
		t.Fatalf("unexpected final progress: %+v", p)
	}
}

func TestCaptionRecoveryCancel(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	root := e.location()
	const data = "model body"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", fmt.Sprint(len(data)))
		fmt.Fprint(w, data[:4])
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer s.Close()
	c := fixtureCaptionComponent(t, "fixture", "model.bin", data, s.URL)
	dest := filepath.Join(root, c.ID, "model.bin")
	putCaptionFile(t, dest, "working")
	b := &fileBrowser{}
	if err := b.captionAssets(e, "assets-repair", c.ID, "", nil); err != nil {
		t.Fatal(err)
	}
	defer b.captionAssets(e, "assets-cancel", "", "", nil)
	limit := time.Now().Add(5 * time.Second)
	for {
		e.assets.mu.Lock()
		done := e.assets.progress.Done
		e.assets.mu.Unlock()
		if done == 4 {
			break
		}
		if time.Now().After(limit) {
			t.Fatal("no download progress")
		}
		time.Sleep(time.Millisecond)
	}
	if err := b.captionAssets(e, "assets-cancel", "", "", nil); err != nil {
		t.Fatal(err)
	}
	if p := captionFinished(t, e); p.Code != "cancelled" {
		t.Fatal(p)
	}
	wantCaptionFile(t, dest, "working")
	wantCaptionFile(t, filepath.Join(root, ".downloads", c.ID, "model.bin.part"), data[:4])
	if dirs, err := os.ReadDir(root); err != nil || len(dirs) != 2 {
		t.Fatal("cancellation left staging files", dirs, err)
	}
}

func TestCaptionPresetSwitch(t *testing.T) {
	data := t.TempDir()
	e := newCaptionEngine(data)
	e.options.Language, e.options.Target, e.options.Display = "ja", "de", "original"
	e.options.Budget, e.options.Device = 8192, "cuda"
	root := e.location()
	for _, file := range []string{"python.exe", "python312.zip", "python312.dll", "faster_whisper/__init__.py",
		"faster_whisper/assets/silero_vad_v6.onnx", "ctranslate2/ctranslate2.dll", "ctranslate2/_ext.cp312-win_amd64.pyd",
		"onnxruntime/capi/onnxruntime_pybind11_state.pyd", "sentencepiece/_sentencepiece.cp312-win_amd64.pyd"} {
		putCaptionFile(t, filepath.Join(root, "py", file), "runtime")
	}
	before := e.options
	for _, id := range []string{"base", "m2m", "turbo"} {
		fixtureCaptionComponent(t, id, "model.bin", id, "")
		putCaptionFile(t, filepath.Join(root, id, "model.bin"), id)
	}
	if err := e.assets.start(e, nil, false, "preset-turbo"); err != nil {
		t.Fatal(err)
	}
	if p := captionFinished(t, e); p.Error == "" || e.config() != before {
		t.Fatal("applied an incomplete preset", p)
	}
	if err := e.assets.start(e, []string{"py", "base", "m2m"}, false, "preset-base"); err != nil {
		t.Fatal(err)
	}
	if p := captionFinished(t, e); p.Error != "" || p.Total != 0 {
		t.Fatal(p)
	}
	expected := before
	expected.Model, expected.Device, expected.Engine, expected.Budget, expected.Display = "base", "cpu", "lite", 0, "chinese"
	if e.config() != expected || newCaptionEngine(data).config() != expected {
		t.Fatalf("preset options %+v", e.config())
	}
	started, release := make(chan struct{}), make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		fmt.Fprint(w, "small")
	}))
	defer s.Close()
	fixtureCaptionComponent(t, "small", "model.bin", "small", s.URL)
	if err := e.assets.start(e, []string{"small"}, false, "preset-small"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("download did not start")
	}
	e.mu.Lock()
	e.options.Target = "es"
	e.mu.Unlock()
	close(release)
	expected.Target = "es"
	if p := captionFinished(t, e); p.Error != "" || e.config() != expected {
		t.Fatal("preset overwrote a newer user preference", p, e.config())
	}
}
