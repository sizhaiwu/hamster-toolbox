package main

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestExplorerSidebarGroupPreferences(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []map[string]any{
		{"sidebarGroups": map[string]bool{"system": false, "quickAccess": false}},
		{"sidebarGroups": map[string]bool{"network": true}},
		{"sidebarCollapsed": true},
		{"sidebarGroups": map[string]bool{"quickAccess": true}},
	} {
		if w := explorerSettingsRequest(b, "preferences", change, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"sidebarGroups": map[string]bool{"unknown": true}}, true); w.Code != 400 {
		t.Fatal("unknown sidebar group accepted", w.Code)
	}
	restarted, err := newFileBrowser(dir, "new-owner")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || !p.SidebarCollapsed || !maps.Equal(p.SidebarGroups, map[string]bool{"system": false, "network": true, "quickAccess": true}) {
		t.Fatalf("sidebar group settings were not restored: %+v, %v", p, err)
	}
}

func explorerSettingsRequest(b *fileBrowser, route string, body any, owner bool) *httptest.ResponseRecorder {
	data, _ := json.Marshal(body)
	r := httptest.NewRequest("POST", "/files/api/"+route, bytes.NewReader(data))
	r.Header.Set("X-Hamster-Browser", "1")
	w := httptest.NewRecorder()
	if owner {
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		b.local(w, r)
	} else {
		b.dispatch(w, r, false, "api/"+route)
	}
	return w
}

func TestExplorerShowAllPreference(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		change   map[string]any
		status   int
		showAll  bool
		pageSize int
	}{
		{map[string]any{"view": "list"}, 200, false, 200},
		{map[string]any{"pageSize": 500}, 200, false, 500},
		{map[string]any{"showAll": true}, 200, true, 500},
		{map[string]any{"pageSize": 1000}, 200, true, 1000},
		{map[string]any{"showAll": "off"}, 400, true, 1000},
		{map[string]any{"showAll": false, "pageSize": 0}, 400, true, 1000},
		{map[string]any{"showAll": false}, 200, false, 1000},
	} {
		w := explorerSettingsRequest(b, "preferences", step.change, true)
		if w.Code != step.status {
			t.Fatalf("change %v: HTTP %d, %s", step.change, w.Code, w.Body.String())
		}
		b, err = newFileBrowser(dir, "restarted")
		if err != nil {
			t.Fatal(err)
		}
		p, err := b.loadExplorerPreferences()
		if err != nil || p == nil || p.ShowAll != step.showAll || p.PageSize != step.pageSize || p.View != "list" {
			t.Fatalf("after change %v: %+v, %v", step.change, p, err)
		}
	}
}

func TestExplorerShortcutOverrides(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	write := func(shortcuts map[string][]string, owner bool) int {
		return explorerSettingsRequest(b, "preferences", map[string]any{"shortcuts": shortcuts}, owner).Code
	}
	shortcuts := map[string][]string{"newTab": {"Ctrl+K", "F6"}, "closeTab": {}}
	if write(shortcuts, false) == 200 || write(shortcuts, true) != 200 {
		t.Fatal("only the owner should be able to save shortcuts")
	}
	for _, invalid := range []map[string][]string{
		{"undo": {"Ctrl+K"}, "copy": {"Ctrl+K"}},
		{"undo": {"Ctrl+K", "Ctrl+K"}},
		{"bad id": {"Ctrl+K"}},
		{"newTab": {"<script>"}},
		{"newTab": nil},
		{"newTab": {"Ctrl+K", "Ctrl+M", "Ctrl+B", "Ctrl+I"}},
	} {
		if write(invalid, true) != 400 {
			t.Fatal("accepted malformed binding", invalid)
		}
	}
	if res := explorerSettingsRequest(b, "preferences", map[string]any{"pageSize": 500}, true); res.Code != 200 {
		t.Fatal(res.Body.String())
	}
	restarted, err := newFileBrowser(dir, "another-port")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || strings.Join(p.Shortcuts["newTab"], " ") != "Ctrl+K F6" || p.Shortcuts["closeTab"] == nil || len(p.Shortcuts["closeTab"]) != 0 {
		t.Fatalf("unexpected shortcut preferences: %+v, %v", p, err)
	}
	if write(map[string][]string{}, true) != 200 {
		t.Fatal("could not reset key bindings")
	}
	p, err = b.loadExplorerPreferences()
	if err != nil || p == nil || len(p.Shortcuts) != 0 || p.PageSize != 500 {
		t.Fatalf("shortcut reset affected other preferences: %+v, %v", p, err)
	}
}

func TestExplorerGridGapPersistenceAndCompatibility(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	// Existing version-1 settings without a gap remain valid.
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"tileSize": 220}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	for _, gap := range []int{0, 6, 16, 32} {
		w := explorerSettingsRequest(b, "preferences", map[string]any{"tileGap": gap}, true)
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		restarted, err := newFileBrowser(dir, "new-owner")
		if err != nil {
			t.Fatal(err)
		}
		p, err := restarted.loadExplorerPreferences()
		if err != nil || p.TileGap == nil || *p.TileGap != gap || p.TileSize != 220 {
			t.Fatal("gap or independent size lost", p, err)
		}
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"photoGap": 0}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	restarted, err := newFileBrowser(dir, "photo-owner")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.PhotoGap == nil || *p.PhotoGap != 0 || p.TileGap == nil || *p.TileGap != 32 {
		t.Fatal("photo spacing must survive restart independently of grid spacing", p, err)
	}
	before, err := os.ReadFile(filepath.Join(dir, "explorer.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"tileGap", "photoGap"} {
		for _, gap := range []int{-1, 33} {
			if w := explorerSettingsRequest(b, "preferences", map[string]any{field: gap}, true); w.Code != 400 {
				t.Fatal("invalid gap accepted", field, w.Code)
			}
		}
	}
	after, err := os.ReadFile(filepath.Join(dir, "explorer.json"))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("invalid gap changed stored settings", err)
	}
}

func TestExplorerDetailsSizing(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	for _, change := range []map[string]int{
		{"detailsWidth": 3500, "previewHeight": 4400}, {"detailsHeight": 3300}, {"previewHeight": 0},
	} {
		if w := explorerSettingsRequest(b, "preferences", change, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	for _, change := range []map[string]int{{"detailsWidth": -1}, {"detailsHeight": 5501}, {"previewHeight": 7001}} {
		if w := explorerSettingsRequest(b, "preferences", change, true); w.Code != 400 {
			t.Fatal("invalid details size accepted", change)
		}
	}
	restarted, _ := newFileBrowser(dir, "owner")
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.DetailsWidth != 3500 || p.DetailsHeight != 3300 || p.PreviewHeight != 0 {
		t.Fatal("details sizing lost", p, err)
	}
}

func TestExplorerLayoutsPersistWithWorkspace(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	workspace := &explorerSavedWorkspace{Version: 1, Active: "tab-photos", Tabs: []explorerSavedTab{
		{ID: "tab-photos", View: "photos", Sort: "modified", Order: "desc", Search: "假期", Recursive: true},
		{ID: "tab-columns", View: "columns", Sort: "name", Order: "asc"},
	}}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"view": "compact", "workspace": workspace, "detailsPane": true}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"view": "unknown"}, true); w.Code != 400 {
		t.Fatal("invalid layout accepted", w.Code)
	}
	restarted, _ := newFileBrowser(dir, "new-owner")
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.View != "compact" || !p.DetailsPane || p.Workspace == nil || len(p.Workspace.Tabs) != 2 || p.Workspace.Tabs[0].View != "photos" || !p.Workspace.Tabs[0].Recursive || p.Workspace.Tabs[1].View != "columns" {
		t.Fatal("layout preferences did not survive restart", p, err)
	}
	if w := explorerSettingsRequest(restarted, "preferences", map[string]any{"detailsPane": false}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	p, err = restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.DetailsPane || p.View != "compact" {
		t.Fatal("closing the pane changed other preferences", p, err)
	}
}

func TestExplorerDetachedTabsIndependent(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	save := func(field, id, root string, expected int) {
		t.Helper()
		tab := explorerSavedTab{ID: id, Root: root, Path: dir, Sort: "name", Order: "asc", View: "grid"}
		saved := explorerSavedWorkspace{Version: 1, Active: id, Tabs: []explorerSavedTab{tab}}
		w := explorerSettingsRequest(b, "preferences", map[string]any{field: saved}, true)
		if w.Code != expected {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	save("workspace", "main", "", 200)
	save("detachedWorkspace", "other", "", 200)
	save("workspace", "main-new", "", 200)
	save("detachedWorkspace", "invalid", "guest", 400)
	restarted, _ := newFileBrowser(dir, "new-owner")
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.Workspace == nil || p.DetachedTabs == nil ||
		p.Workspace.Active != "main-new" || p.DetachedTabs.Active != "other" {
		t.Fatal("lost separate window tabs on restart", p, err)
	}
}

func TestExplorerRemembersLayoutsPerFolder(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	photos, docs := filepath.Join(dir, "photos"), filepath.Join(dir, "docs")
	photoLayout := &explorerLayoutSnapshot{View: "photos", Sort: "modified", Order: "desc", TileSize: 240, TileGap: 16, PhotoGap: 2}
	docLayout := &explorerLayoutSnapshot{View: "list", Sort: "name", Order: "asc", TileSize: 180, TileGap: 0, PhotoGap: 4}
	for _, change := range []explorerFolderLayout{{Path: photos, Layout: photoLayout}, {Path: docs, Layout: docLayout}} {
		if w := explorerSettingsRequest(b, "preferences", map[string]any{"folderLayout": change}, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"folderLayout": explorerFolderLayout{Path: "relative", Layout: docLayout}}, true); w.Code != 400 {
		t.Fatal("invalid path accepted", w.Code)
	}
	restart, _ := newFileBrowser(dir, "new-owner")
	p, err := restart.loadExplorerPreferences()
	if err != nil || p == nil || len(p.FolderLayouts) != 2 || *p.FolderLayouts[0].Layout != *photoLayout || *p.FolderLayouts[1].Layout != *docLayout {
		t.Fatal("directory layouts did not survive restart", p, err)
	}
	if w := explorerSettingsRequest(restart, "preferences", map[string]any{"folderLayout": explorerFolderLayout{Path: photos}, "rememberLayouts": false}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	p, err = restart.loadExplorerPreferences()
	if err != nil || p == nil || p.RememberLayouts == nil || *p.RememberLayouts || len(p.FolderLayouts) != 1 || p.FolderLayouts[0].Path != docs {
		t.Fatal("clearing one layout changed another", p, err)
	}
}

func TestExplorerAutoPhotoFoldersPreference(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []map[string]any{{"autoPhotoFolders": true}, {"view": "columns"}, {"rememberLayouts": false}} {
		if w := explorerSettingsRequest(b, "preferences", change, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	restart, err := newFileBrowser(dir, "new-owner")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restart.loadExplorerPreferences()
	if err != nil || p == nil || !p.AutoPhotoFolders || p.View != "columns" || p.RememberLayouts == nil || *p.RememberLayouts {
		t.Fatalf("lost independent settings: %+v, %v", p, err)
	}
	if w := explorerSettingsRequest(restart, "preferences", map[string]any{"autoPhotoFolders": false}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	p, err = restart.loadExplorerPreferences()
	if err != nil || p == nil || p.AutoPhotoFolders || p.View != "columns" {
		t.Fatal("disabled detection changed defaults", err)
	}
}

func TestExplorerPreferencesSurviveRestartAndPartialUpdates(t *testing.T) {
	data := t.TempDir()
	b, _ := newFileBrowser(data, "first-owner-token")
	if p, err := b.loadExplorerPreferences(); p != nil || err != nil {
		t.Fatal("new installations must permit legacy migration", p, err)
	}
	// A currently missing disk/directory must still be saved as a favorite.
	favorite := filepath.Join(t.TempDir(), "offline-library")
	w := explorerSettingsRequest(b, "preferences", map[string]any{"favorites": []string{favorite}, "view": "list", "tileSize": 320, "listColumnWidths": map[string]int{"name": 320, "size": 105}}, true)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	restarted, _ := newFileBrowser(data, "new-token-and-port")
	w = explorerSettingsRequest(restarted, "boot", nil, true)
	var boot struct{ Preferences *explorerPreferences }
	if err := json.Unmarshal(w.Body.Bytes(), &boot); err != nil || boot.Preferences == nil {
		t.Fatal("settings missing after restart", err, w.Body.String())
	}
	p := boot.Preferences
	if p.View != "list" || p.TileSize != 320 || len(p.Favorites) != 1 || p.Favorites[0] != favorite || p.ListColumnWidths["name"] != 320 || p.ListColumnWidths["size"] != 105 {
		t.Fatal("restart lost preferences", p)
	}
	// Independent browser tabs can update different fields without clearing others.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			w := explorerSettingsRequest(restarted, "preferences", map[string]any{"tileSize": 200 + i}, true)
			if w.Code != 200 {
				t.Errorf("concurrent update: %d %s", w.Code, w.Body.String())
			}
		}(i)
	}
	wg.Wait()
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p.View != "list" || len(p.Favorites) != 1 || p.Favorites[0] != favorite || p.ListColumnWidths["size"] != 105 {
		t.Fatal("partial update cleared other fields", p, err)
	}
	w = explorerSettingsRequest(restarted, "preferences", map[string]any{"favorites": []string{}}, true)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	third, _ := newFileBrowser(data, "third-owner")
	p, err = third.loadExplorerPreferences()
	if err != nil || p == nil || len(p.Favorites) != 0 {
		t.Fatal("intentionally empty favorites must remain saved", p, err)
	}
	isolated, _ := newFileBrowser(t.TempDir(), "other-data-directory")
	if p, err := isolated.loadExplorerPreferences(); p != nil || err != nil {
		t.Fatal("different data directories share preferences", p, err)
	}
}

func TestExplorerHoverPreferenceSurvivesRestart(t *testing.T) {
	data := t.TempDir()
	b, _ := newFileBrowser(data, "owner")
	for _, enabled := range []bool{false, true} {
		w := explorerSettingsRequest(b, "preferences", map[string]any{"hoverPreview": enabled}, true)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		w = explorerSettingsRequest(b, "preferences", map[string]any{"view": "list"}, true)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		restarted, _ := newFileBrowser(data, "new-owner")
		p, err := restarted.loadExplorerPreferences()
		if err != nil || p.HoverPreview == nil || *p.HoverPreview != enabled {
			t.Fatal("hover preference lost", p, err)
		}
	}
}

func TestExplorerPreferencesGuestIsolationAndValidation(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "private-owner")
	favorite := filepath.Join(t.TempDir(), "private-favorite")
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"favorites": []string{favorite, favorite}}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	p, _ := b.loadExplorerPreferences()
	if len(p.Favorites) != 1 {
		t.Fatal("duplicate favorites not removed")
	}
	guest := explorerSettingsRequest(b, "boot", nil, false)
	if strings.Contains(guest.Body.String(), "Preferences") || strings.Contains(guest.Body.String(), favorite) {
		t.Fatal("guest received private owner settings", guest.Body.String())
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"favorites": []string{}}, false); w.Code != 404 {
		t.Fatal("guest can modify owner preferences", w.Code)
	}
	r := httptest.NewRequest("POST", "/files/api/preferences", strings.NewReader(`{"favorites":[]}`))
	r.Header.Set("X-Hamster-Browser", "1")
	w := httptest.NewRecorder()
	b.local(w, r)
	if w.Code != 403 {
		t.Fatal("unauthenticated owner endpoint accepted", w.Code)
	}
	for _, body := range []any{
		map[string]any{"view": "invalid"}, map[string]any{"tileSize": 421},
		map[string]any{"favorites": []string{"relative-directory"}},
		map[string]any{"favorites": []string{favorite + "\x00"}},
		map[string]any{"favorites": make([]string, 21)}, map[string]any{"unknown": true},
		map[string]any{"listColumnWidths": map[string]int{"name": 115}},
		map[string]any{"listColumnWidths": map[string]int{"size": 1201}},
		map[string]any{"listColumnWidths": map[string]int{"unknown": 120}},
	} {
		if w := explorerSettingsRequest(b, "preferences", body, true); w.Code != 400 {
			t.Fatal("invalid settings accepted", body, w.Code)
		}
	}
	p, _ = b.loadExplorerPreferences()
	if len(p.Favorites) != 1 || p.Favorites[0] != favorite {
		t.Fatal("failed updates destroyed saved favorites", p)
	}
}

func TestExplorerPreferencesKeepDamagedFileAndReportSaveFailure(t *testing.T) {
	data := t.TempDir()
	b, _ := newFileBrowser(data, "owner")
	file := filepath.Join(data, "explorer.json")
	damaged := []byte("{broken-settings")
	if err := os.WriteFile(file, damaged, 0600); err != nil {
		t.Fatal(err)
	}
	boot := explorerSettingsRequest(b, "boot", nil, true)
	if boot.Code != 200 || !strings.Contains(boot.Body.String(), "PreferencesError") || !strings.Contains(boot.Body.String(), "损坏") {
		t.Fatal("damaged settings must not prevent browsing or hide the error", boot.Body.String())
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"favorites": []string{}}, true); w.Code != 400 {
		t.Fatal("damaged original was overwritten", w.Code)
	}
	got, _ := os.ReadFile(file)
	if !bytes.Equal(got, damaged) {
		t.Fatal("original damaged file was changed")
	}
	// A regular file in place of the data directory reliably simulates save failure.
	blocked := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(blocked, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	b.dataDir = blocked
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"view": "list"}, true); w.Code != 400 {
		t.Fatal("unwritable settings reported success", w.Code)
	}
}
