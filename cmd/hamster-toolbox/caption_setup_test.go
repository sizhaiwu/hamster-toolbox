package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestCaptionPrivateLocations(t *testing.T) {
	data, share := t.TempDir(), t.TempDir()
	open := func(path string) *toolbox.BrowserScope {
		t.Helper()
		scope, err := toolbox.NewBrowserScope(path)
		if err != nil {
			t.Fatal(err)
		}
		return scope
	}
	stored := filepath.Join(t.TempDir(), "ai-subtitles")
	dir := filepath.Join(share, "ai-subtitles")
	for _, path := range []string{stored, dir, filepath.Join(share, "public")} {
		putCaptionFile(t, filepath.Join(path, "sample.txt"), "fixture")
	}
	existing, nested := open(share), open(dir)
	old, defaults := open(stored), open(data)
	toolbox.ProtectDataDirectory(data)
	legacy, _ := json.Marshal(stored)
	if err := os.WriteFile(filepath.Join(data, "caption-location.json"), legacy, 0600); err != nil {
		t.Fatal(err)
	}
	b, err := newFileBrowser(data, "test")
	if err != nil {
		t.Fatal(err)
	}
	checkPrivate := func(scope *toolbox.BrowserScope) {
		t.Helper()
		if _, err := scope.Resolve("", false); err == nil {
			t.Fatal("private share root still readable")
		}
		for _, write := range []bool{false, true} {
			if _, err := scope.Resolve("sample.txt", write); err == nil {
				t.Fatal("private file still accessible", write)
			}
		}
	}
	checkPrivate(old) // Already protected, before the player is initialized.
	b.scopes["nested"], b.scopes["parent"] = nested, existing
	list := func(want int) {
		t.Helper()
		req := httptest.NewRequest("POST", "/files/api/list?root=parent", nil)
		items, err := b.readDirectoryListing(req, existing.Root, existing, "", false, false, false, false, "name")
		if err != nil || len(items) != want {
			t.Fatalf("expected %d visible folders, got %d (%v)", want, len(items), err)
		}
	}
	list(2) // Prime the directory cache with the previously shared folder.
	e := b.nativePlayer().captions
	if err := b.setCaptionLocation(e, share); err != nil {
		t.Fatal(err)
	}
	list(1)
	if b.scopes["nested"] != nil || b.scopes["parent"] == nil {
		t.Fatal("incorrect active shares after component location change")
	}
	if _, err := existing.Resolve("public/sample.txt", true); err != nil {
		t.Fatal("unrelated file blocked", err)
	}
	if err := b.setCaptionLocation(e, ""); err != nil {
		t.Fatal(err)
	}
	for _, scope := range []*toolbox.BrowserScope{old, nested, defaults} {
		checkPrivate(scope)
	}
	for _, write := range []bool{false, true} {
		if _, err := existing.Resolve("ai-subtitles/sample.txt", write); err == nil {
			t.Fatal("parent share allowed private file access", write)
		}
	}
	if saved := loadCaptionLocations(data); saved.Current != "" || len(saved.Previous) != 2 {
		t.Fatalf("lost previous locations on reset: %+v", saved)
	}
}

func TestCaptionLocation(t *testing.T) {
	data := t.TempDir()
	e := newCaptionEngine(data)
	portable := filepath.Join(t.TempDir(), "ai-subtitles")
	if err := os.Mkdir(portable, 0700); err != nil {
		t.Fatal(err)
	}
	e.root = portable
	e.initLocation(data)
	if e.location() != filepath.Join(data, "ai-subtitles") {
		t.Fatal("empty program folder shadowed profile")
	}
	target := filepath.Join(t.TempDir(), "测试 日本語")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"relative", filepath.Join(target, "missing"), "//host/share"} {
		if e.setLocation(path) == nil {
			t.Fatal("accepted", path)
		}
	}
	e.assets.progress.Running = true
	if e.setLocation(target) == nil {
		t.Fatal("changed location during installation")
	}
	e.assets.progress.Running = false
	e.slot <- struct{}{}
	if e.setLocation(target) == nil {
		t.Fatal("changed location during recognition")
	}
	<-e.slot
	token := e.activity.startBatch()
	if token == "" || e.setLocation(target) == nil {
		t.Fatal("changed location during generation")
	}
	delete(e.activity.batches, token)
	if err := e.setLocation(target); err != nil {
		t.Fatal(err)
	}
	chosen := e.location()
	// Windows expands short (8.3) aliases when opening a directory.
	want, err := os.Stat(filepath.Join(target, "ai-subtitles"))
	actual, statErr := os.Stat(chosen)
	if err != nil || statErr != nil || !os.SameFile(want, actual) || newCaptionEngine(data).location() != chosen {
		t.Fatal("lost location", chosen)
	}
	mark := filepath.Join(chosen, "untouched")
	if err := os.WriteFile(mark, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.setLocation(chosen); err != nil || e.location() != chosen {
		t.Fatal("nested ai-subtitles", err)
	}
	if err := e.setLocation(""); err != nil || e.location() != filepath.Join(data, "ai-subtitles") {
		t.Fatal("reset", err)
	}
	if b, err := os.ReadFile(mark); err != nil || string(b) != "test" {
		t.Fatal("unexpected migration")
	}
}

func TestCaptionManagedPaths(t *testing.T) {
	app := t.TempDir()
	for _, sub := range []string{"desktop-runtime", "DESKTOP-RUNTIME/resources/app", "tools/ffmpeg"} {
		if !managedCaptionParent(app, filepath.Join(app, sub)) {
			t.Errorf("unsafe model destination %s", sub)
		}
	}
	for _, sub := range []string{".", "desktop-runtime-copy", "my/tools", "../tools", "ai-subtitles"} {
		if managedCaptionParent(app, filepath.Join(app, sub)) {
			t.Errorf("unrelated model destination %s", sub)
		}
	}
}

func TestCaptionIncompleteTranslator(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "mt", "llama_cpp", "lib"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"llama_cpp/lib/llama.dll", "HY-MT1.5-1.8B-Q6_K.gguf"} {
		if err := os.WriteFile(filepath.Join(root, "mt", file), []byte("incomplete"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	e := &captionEngine{root: root}
	if e.hasTranslationModel() {
		t.Fatal("truncated weights must not activate enhanced translation")
	}
}

func TestCaptionFallbackCache(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	o := e.config()
	o.Target = "zh"
	name := e.cacheFile("test", 0)
	res := captionResult{Language: "ja", Target: "zh", Translation: "lite", RequestedEngine: "gpu", TranslationFallback: true, Lines: []captionLine{{Text: "猫", Chinese: "猫"}}}
	if err := e.saveSegment(name, res); err != nil {
		t.Fatal(err)
	}
	if r := readCaptionCache(name, o, "gpu"); r == nil || !r.Cached || r.Translation != "lite" || !r.TranslationFallback {
		t.Fatal(r)
	}
	if r := readCaptionCache(name, o, "quality"); r == nil || r.Cached || r.Lines[0].Chinese != "" || r.RequestedEngine != "" || r.TranslationFallback {
		t.Fatal(r)
	}
	o.Target = "en"
	if r := readCaptionCache(name, o, "gpu"); r == nil || r.Cached {
		t.Fatal("target changed", r)
	}
}
