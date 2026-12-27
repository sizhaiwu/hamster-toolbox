package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserPhotoSizes(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "album")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	scope, err := toolbox.NewBrowserScope(dir)
	if err != nil {
		t.Fatal(err)
	}
	b.scopes["demo"] = scope
	type item struct{ Path, Version string }
	makeImage := func(name string, w, h int) item {
		t.Helper()
		var data bytes.Buffer
		if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, data.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		return item{name, shortcutTestReference(t, b, path)}
	}
	call := func(local bool, status int, items ...item) []photoSize {
		t.Helper()
		payload, _ := json.Marshal(map[string]any{"Items": items})
		r := httptest.NewRequest("POST", "/api/photo-sizes?root=demo", bytes.NewReader(payload))
		r.Header.Set("X-Hamster-Browser", "1")
		w := httptest.NewRecorder()
		b.dispatch(w, r, local, "api/photo-sizes")
		if w.Code != status {
			t.Fatalf("status %d, expected %d, body %s", w.Code, status, w.Body)
		}
		var sizes []photoSize
		if status == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &sizes); err != nil {
				t.Fatal(err)
			}
		}
		return sizes
	}
	portrait := makeImage("vertical.png", 60, 100)
	landscape := makeImage("横图.png", 150, 80)
	outside := makeImage("../outside.png", 12, 11)
	other := makeImage("not-image.txt", 10, 10)
	stale := makeImage("old.png", 32, 32)
	makeImage("old.png", 116, 47)
	got := call(false, http.StatusOK, portrait, outside, other, stale, item{portrait.Path, ""}, item{landscape.Path, portrait.Version}, landscape)
	if !slices.Equal(got, []photoSize{{60, 100}, {}, {}, {}, {}, {}, {150, 80}}) {
		t.Fatalf("wrong dimensions or invalid reference accepted: %v", got)
	}
	portrait.Path = filepath.Join(dir, portrait.Path)
	if got := call(true, http.StatusOK, portrait); !slices.Equal(got, []photoSize{{60, 100}}) {
		t.Fatalf("local photo: %v", got)
	}
	call(true, http.StatusBadRequest)
	call(true, http.StatusBadRequest, make([]item, 65)...)
}
