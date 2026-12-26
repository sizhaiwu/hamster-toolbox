package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestExplorerDisplayPreferences(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	layout := &explorerLayoutSnapshot{View: "grid", Sort: "name", Order: "asc", TileSize: 180}
	for _, change := range []map[string]any{
		{"display": map[string]string{"single": "on", "accent": "#ab3456"}, "folderLayout": explorerFolderLayout{Path: filepath.Join(dir, "one"), Layout: layout}},
		{"display": map[string]string{"scale": "110"}, "forgetLayouts": true},
	} {
		if w := explorerSettingsRequest(b, "preferences", change, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	for key, value := range map[string]string{"accent": "url(x)", "scale": "0", "unknown": "on", "opacity": "120", "checks": "yes"} {
		if w := explorerSettingsRequest(b, "preferences", map[string]any{"display": map[string]string{key: value}}, true); w.Code != 400 {
			t.Fatalf("accepted %s", key)
		}
	}
	restarted, err := newFileBrowser(dir, "other")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || len(p.FolderLayouts) != 0 || p.Display["accent"] != "#ab3456" || p.Display["single"] != "on" || p.Display["scale"] != "110" {
		t.Fatalf("unexpected preferences %+v %v", p, err)
	}
}
func TestExplorerDisplayFilterAndOrder(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(dir, ".sample"), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, ".sample", "visible.txt"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, show := range []bool{false, true, false} {
		rows, err := b.directoryListing(httptest.NewRequest("POST", "/", nil), dir, nil, browserListRequest{ShowDotfiles: show, HideHidden: true, Recursive: true, Search: "visible"})
		if err != nil || (len(rows) == 1) != show {
			t.Fatalf("show=%v rows=%v error=%v", show, rows, err)
		}
	}
	items := []browserEntry{{Name: "a"}, {Name: "b", Dir: true}, {Name: "c"}}
	for mode, want := range map[string]string{"always": "bca", "first": "cab", "mixed": "cba"} {
		sortBrowserEntriesWithFolders(items, "name", "desc", mode)
		if got := items[0].Name + items[1].Name + items[2].Name; got != want {
			t.Errorf("%s got %s want %s", mode, got, want)
		}
	}
}
