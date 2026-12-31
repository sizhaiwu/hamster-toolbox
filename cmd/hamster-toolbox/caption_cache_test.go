package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestCaptionCacheFolder(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows desktop")
	}
	data := t.TempDir()
	b, err := newFileBrowser(data, "owner")
	if err != nil {
		t.Fatal(err)
	}
	opened := ""
	b.openDirectory = func(dir string) error { opened = dir; return nil }
	for _, action := range []string{"cache-folder", "model-status", "warm-player", "coverage"} {
		w := explorerSettingsRequest(b, "captions", map[string]string{"Action": action}, false)
		if w.Code != 404 || opened != "" {
			t.Fatal(action, w.Code, opened)
		}
	}
	r := httptest.NewRequest("POST", "/files/api/captions", strings.NewReader(`{"Action":"cache-folder","Path":"ignore"}`))
	r.RemoteAddr = "127.0.0.1:41001"
	w := httptest.NewRecorder()
	b.captionAPI(w, r, true)
	want := filepath.Join(data, "caption-cache")
	info, err := os.Stat(want)
	if err != nil || !info.IsDir() {
		t.Fatal(info, err)
	}
	actual, err := os.Stat(opened)
	if w.Code != 200 || err != nil || !os.SameFile(info, actual) {
		t.Fatal(w.Code, w.Body.String(), opened, want, err)
	}
}

func TestCaptionCoverageMatchesPlayback(t *testing.T) {
	e := newCaptionEngine(t.TempDir())
	o := e.config()
	o.Engine = "lite"
	o.Language = "ja"
	f, err := os.CreateTemp(t.TempDir(), "sample*.mp4")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	source, err := captionSource(f, 0, o)
	if err != nil {
		t.Fatal(err)
	}
	line := captionLine{Text: "猫", Chinese: "猫", Start: 1, End: 2}
	for i, r := range []captionResult{
		{Lines: []captionLine{line}, Language: "ja", Translation: "lite", Target: "zh"},
		{},
		{Lines: []captionLine{line}, Language: "ja", Translation: "quality", Target: "zh"},
	} {
		if err = e.saveSegment(e.cacheFile(source, i), r); err != nil {
			t.Fatal(err)
		}
	}
	if err = os.WriteFile(e.cacheFile(source, 3), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	check := func(opts captionOptions, track int, want ...int) {
		t.Helper()
		got, err := e.cachedIndexes(context.Background(), f, track, 4, opts)
		if err != nil || !slices.Equal(got, want) {
			t.Fatal(got, want, err)
		}
	}
	check(o, 0, 0, 1)
	check(o, 1)
	for _, index := range []int{0, 1} {
		got, err := e.segment(context.Background(), f, 0, index, o)
		if err != nil || !got.Cached || e.warmed(o) {
			t.Fatal(got, err)
		}
	}
	other := o
	other.Display = "both"
	other.Position = "top"
	check(other, 0, 0, 1)
	other.Target = "ko"
	check(other, 0, 1)
	other.Display = "original"
	check(other, 0, 0, 1, 2)
	other.Language = "en"
	check(other, 0)
	other = o
	other.Cache = false
	check(other, 0)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := e.cachedIndexes(ctx, f, 0, 4, o); err == nil {
		t.Fatal("cancellation ignored")
	}
	if _, err := e.cachedIndexes(context.Background(), f, 0, 100002, o); err == nil {
		t.Fatal("unchecked coverage request")
	}
	e.maintain(true)
	check(o, 0)
	if e.cleared.Load() != 1 {
		t.Fatal("expected cache reset")
	}
	if err := e.saveSegment(f.Name()+"/child", captionResult{}); err == nil {
		t.Fatal("ignored write failure")
	}
}
