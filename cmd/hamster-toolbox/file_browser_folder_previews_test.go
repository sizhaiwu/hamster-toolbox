package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestFolderPreviews(t *testing.T) {
	root := t.TempDir()
	album := filepath.Join(root, "album")
	if err := os.MkdirAll(filepath.Join(album, "nested"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"03.mp4", "1.mov", "10.png", "2.jpg", "notes.txt", ".hidden.jpeg", "nested/1.png"} {
		if err := os.WriteFile(filepath.Join(album, name), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.Symlink(filepath.Join(album, "2.jpg"), filepath.Join(album, "link.jpg"))
	b, _ := newFileBrowser(t.TempDir(), "owner")
	scope, err := toolbox.NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	b.scopes["demo"] = scope
	version := shortcutTestReference(t, b, album)
	call := func(path, version string, local bool) (int, []string) {
		body, _ := json.Marshal(map[string]string{"Path": path, "Version": version})
		r := httptest.NewRequest("POST", "/api/folder-previews?root=demo", bytes.NewReader(body))
		r.Header.Set("X-Hamster-Browser", "1")
		w := httptest.NewRecorder()
		b.dispatch(w, r, local, "api/folder-previews")
		var paths []string
		if w.Code == 200 && json.Unmarshal(w.Body.Bytes(), &paths) != nil {
			t.Fatal(w.Body.String())
		}
		return w.Code, paths
	}
	if code, paths := call("album", version, false); code != 200 || !slices.Equal(paths, []string{"album/2.jpg", "album/10.png", "album/1.mov", "album/03.mp4"}) {
		t.Fatal("guest paths or ordering", code, paths)
	}
	if code, paths := call(album, version, true); code != 200 || len(paths) != 4 || !filepath.IsAbs(paths[0]) || filepath.Base(paths[0]) != "2.jpg" {
		t.Fatal("local preview", code, paths)
	}
	if code, _ := call("../album", version, false); code == 200 {
		t.Fatal("escaped scope")
	}
	if code, _ := call(album, "", true); code == 200 {
		t.Fatal("missing version")
	}
	if code, _ := call(album, "stale", true); code == 200 {
		t.Fatal("unknown version")
	}
	if err := os.Rename(album, album+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(album, 0700); err != nil {
		t.Fatal(err)
	}
	if code, _ := call(album, version, true); code == 200 {
		t.Fatal("replaced folder")
	}
	if code, paths := call(album, shortcutTestReference(t, b, album), true); code != 200 || len(paths) != 0 {
		t.Fatal("empty folder", code, paths)
	}
}
