package main

import (
	"maps"
	"net/http"
	"testing"
)

func TestSavedExplorerBinTab(t *testing.T) {
	dir, root := t.TempDir(), t.TempDir()
	b, err := newFileBrowser(dir, "bin-first")
	if err != nil {
		t.Fatal(err)
	}
	folder := map[string]any{"id": "folder", "root": "", "path": root, "search": "abc", "recursive": true, "sort": "size", "order": "desc", "view": "list"}
	bin := map[string]any{"id": "bin", "bin": true, "root": "", "path": "", "search": "", "recursive": false, "sort": "name", "order": "asc", "view": "grid", "offset": 0, "scroll": 0}
	save := func(expected int, tabs ...map[string]any) {
		t.Helper()
		workspace := map[string]any{"version": 1, "active": "bin", "tabs": tabs}
		w := upgradeJSON(b, "preferences", map[string]any{"workspace": workspace})
		if w.Code != expected {
			t.Fatalf("save %v: HTTP %d, %s", tabs, w.Code, w.Body.String())
		}
	}
	save(http.StatusOK, bin)
	save(http.StatusOK, folder, bin)
	duplicate := maps.Clone(bin)
	duplicate["id"] = "another-bin"
	save(http.StatusBadRequest, folder, bin, duplicate)
	for key, value := range map[string]any{
		"path": root, "root": "share", "search": "private", "recursive": true, "offset": 1, "scroll": 1,
		"sort": "DeletedAt", "order": "invalid", "view": "icons", "items": []string{"private"},
	} {
		bad := maps.Clone(bin)
		bad[key] = value
		save(http.StatusBadRequest, folder, bad)
	}
	restarted, err := newFileBrowser(dir, "bin-restarted")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.Workspace == nil || len(p.Workspace.Tabs) != 2 || p.Workspace.Active != "bin" {
		t.Fatal("workspace not restored", p, err)
	}
	tabs := p.Workspace.Tabs
	if tabs[0].Bin || tabs[0].Path != root || tabs[0].Search != "abc" || !tabs[0].Recursive ||
		tabs[1] != (explorerSavedTab{ID: "bin", Bin: true, Sort: "name", Order: "asc", View: "grid"}) {
		t.Fatal("restored tab state changed", tabs)
	}
}
