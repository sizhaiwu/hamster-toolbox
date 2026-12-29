package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestExplorerBatchRename(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		sources, occupied, want []string
	}{
		{"ordered", []string{"b.TXT", "a.txt", "z.jpg"}, []string{"x (2).txt"}, []string{"x (1).TXT", "x (3).txt", "x (1).jpg"}},
		{"unique", []string{"a.txt", "b.png"}, []string{"x.txt", "x (2).txt"}, []string{"x (3).txt", "x.png"}},
		{"skip own", []string{"b.dat", "x (1).dat", "a.dat"}, nil, []string{"x (2).dat", "x (1).dat", "x (3).dat"}},
		{"folder and dotfile", []string{"folder.name", ".env", "a.tar.gz"}, nil, []string{"x (1)", "x (2)", "x (1).gz"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b, _ := newFileBrowser(t.TempDir(), "owner")
			dir := t.TempDir()
			path := func(name string) string { return filepath.Join(dir, name) }
			var items []renameItem
			for _, name := range append(tc.sources, tc.occupied...) {
				var err error
				if name == "folder.name" {
					err = os.Mkdir(path(name), 0700)
				} else {
					err = os.WriteFile(path(name), []byte(name), 0600)
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			for _, name := range tc.sources {
				items = append(items, renameItem{Path: path(name), Version: shortcutTestReference(t, b, path(name))})
			}
			req := map[string]any{"Name": "x", "Items": items}
			w := explorerSettingsRequest(b, "rename-batch", req, true)
			var res struct {
				Paths   []string
				History string
			}
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || len(res.Paths) != len(items) || res.History == "" {
				t.Fatal(w.Code, w.Body.String())
			}
			verify := func(names []string) {
				t.Helper()
				for i, name := range names {
					if tc.sources[i] == "folder.name" {
						if st, e := os.Stat(path(name)); e != nil || !st.IsDir() {
							t.Fatal("missing folder", name)
						}
						continue
					}
					if data, e := os.ReadFile(path(name)); e != nil || string(data) != tc.sources[i] {
						t.Fatalf("%s data %q err %v", name, data, e)
					}
				}
				for _, name := range tc.occupied {
					if data, e := os.ReadFile(path(name)); e != nil || string(data) != name {
						t.Fatal("overwritten", name)
					}
				}
			}
			verify(tc.want)
			checkHistoryBatch(t, b, []string{res.History}, false, 1)
			verify(tc.sources)
			checkHistoryBatch(t, b, []string{res.History}, true, 1)
			verify(tc.want)
		})
	}
}

func TestBatchRenameRejectsBeforeWrite(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	dir := t.TempDir()
	file := filepath.Join(dir, "a.txt")
	other := filepath.Join(dir, "b.txt")
	for _, p := range []string{file, other} {
		if err := os.WriteFile(p, []byte("contents"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	item := func(p string) renameItem { return renameItem{Path: p, Version: shortcutTestReference(t, b, p)} }
	a, c := item(file), item(other)
	reject := func(name string, local bool, items ...renameItem) {
		t.Helper()
		w := explorerSettingsRequest(b, "rename-batch", map[string]any{"Name": name, "Items": items}, local)
		if w.Code == http.StatusOK {
			t.Fatal("unexpected success", w.Body.String())
		}
		for _, p := range []string{file, other} {
			if _, err := os.Stat(p); err != nil {
				t.Fatal(err)
			}
		}
	}
	reject("x", false, a, c)
	reject("../x", true, a, c)
	reject("x", true, a, a)
	reject("x", true, a, item(dir))
	b.operations.Lock()
	_, release := b.operations.AllowEdits(context.Background(), filepath.Join(dir, "x (2).txt"))
	reject("x", true, a, c)
	release()
	b.operations.Unlock()
	if err := os.WriteFile(other, []byte("changed size"), 0600); err != nil {
		t.Fatal(err)
	}
	reject("x", true, a, c)
}
