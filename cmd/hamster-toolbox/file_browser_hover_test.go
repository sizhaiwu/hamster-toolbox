package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserHoverCacheRangeAndBudget(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "movie.mp4")
	if err = os.WriteFile(path, []byte("synthetic source"), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	st, _ := f.Stat()
	state := b.mediaState()
	opts := ""
	request := func(method, byteRange string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/files/video-preview?path="+url.QueryEscape(path)+opts, nil)
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		if byteRange != "" {
			r.Header.Set("Range", byteRange)
		}
		w := httptest.NewRecorder()
		b.local(w, r)
		return w
	}
	// Header probes do not start a decoder, even if every generation slot is busy.
	state.hoverSlots <- struct{}{}
	w := request("HEAD", "")
	if w.Code != 200 || w.Body.Len() != 0 {
		t.Fatal("HEAD launched work or returned content", w.Code)
	}
	w = request("GET", "")
	if w.Code != http.StatusTooManyRequests {
		t.Fatal("generation budget bypass", w.Code)
	}
	data := []byte("short cached preview bytes")
	state.hover.put(browserMediaKey(f, st), data, len(data))
	w = request("GET", "bytes=6-11")
	if w.Code != 206 || !bytes.Equal(w.Body.Bytes(), data[6:12]) || w.Header().Get("Content-Type") != "video/mp4" {
		t.Fatal("cached range playback failed", w.Code, w.Body.String())
	}
	opts = "&seconds=2"
	if w = request("GET", ""); w.Code != http.StatusTooManyRequests {
		t.Fatal("reused another preview duration", w.Code)
	}
	opts = "&sheet=small"
	state.sheets.put("sheet:small:6:"+browserMediaKey(f, st), packSheet([]byte("sheet"), 6), 13)
	if w = request("GET", ""); w.Code != 200 || w.Body.String() != "sheet" || w.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatal("sheet and hover caches must be independent", w.Code)
	}
	for _, query := range []string{"&seconds=0", "&seconds=16", "&seconds=-1", "&seconds=1.2", "&sheet=invalid", "&sheet=grid&rows=1", "&sheet=grid&rows=7"} {
		opts = query
		if w = request("GET", ""); w.Code != http.StatusBadRequest {
			t.Fatal("invalid seconds", query, w.Code)
		}
	}
	opts = ""
	// Source changes must not return stale cached media.
	f.Close()
	if err = os.WriteFile(path, []byte("changed source with a different size"), 0600); err != nil {
		t.Fatal(err)
	}
	w = request("GET", "")
	if w.Code != http.StatusTooManyRequests {
		t.Fatal("stale clip reused after source change", w.Code)
	}
	<-state.hoverSlots
}

func TestBrowserListVideoSettings(t *testing.T) {
	s := &server{dataDir: t.TempDir(), token: "test-session"}
	b, err := newFileBrowser(s.dataDir, s.token)
	if err != nil {
		t.Fatal(err)
	}
	s.browser = b
	read := func(mode string, seconds int, quality string) {
		t.Helper()
		w := requestAPI(t, s, "/api/settings", map[string]any{})
		var p preferences
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &p) != nil || p.ListVideoPreview != mode || p.ListVideoSeconds != seconds || p.ListVideoQuality != quality {
			t.Fatalf("want %s %d got %s %d", mode, seconds, p.ListVideoPreview, p.ListVideoSeconds)
		}
	}
	read("hover", 6, "auto")
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"hoverPreview": false}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	read("off", 6, "auto")
	for _, bad := range []map[string]any{{"ListVideoSeconds": 0}, {"ListVideoSeconds": 16}, {"ListVideoPreview": "bad"}, {"ListVideoQuality": "480"}, {"SheetCacheMB": 257}, {"SheetCacheMB": -1}} {
		if w := requestAPI(t, s, "/api/ui-settings", bad); w.Code == 200 {
			t.Fatal("invalid settings accepted", bad)
		}
	}
	for _, mode := range []string{"auto", "off", "hover"} {
		if w := requestAPI(t, s, "/api/ui-settings", map[string]any{"ListVideoPreview": mode, "ListVideoSeconds": 12, "ListVideoQuality": "224"}); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		read(mode, 12, "224")
	}
}
