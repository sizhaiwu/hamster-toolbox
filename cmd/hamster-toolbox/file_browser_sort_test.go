package main

import (
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserNaturalOrderingAndDirection(t *testing.T) {
	names := []string{"1024 - album", "2 - album", "1022 - album", "10 - album", "1 - album", "3 - album"}
	items := []browserEntry{{Name: "0.jpg", Size: 1}, {Name: "11.jpg", Size: 11}, {Name: "2.jpg", Size: 2}}
	for _, name := range names {
		items = append(items, browserEntry{Name: name, Dir: true})
	}
	sortBrowserEntries(items, "name", "asc")
	got := []string{}
	for _, item := range items {
		got = append(got, item.Name)
	}
	want := []string{"1 - album", "2 - album", "3 - album", "10 - album", "1022 - album", "1024 - album", "0.jpg", "2.jpg", "11.jpg"}
	if !reflect.DeepEqual(got, want) {
		t.Fatal(got)
	}
	sortBrowserEntries(items, "name", "desc")
	if !items[0].Dir || items[0].Name != "1024 - album" || items[6].Dir || items[6].Name != "11.jpg" {
		t.Fatal(items)
	}
	for _, key := range []string{"size", "modified"} {
		entries := []browserEntry{{Name: "folder", Dir: true}, {Name: "1", Size: 1, Modified: time.Unix(1, 0)}, {Name: "2", Size: 2, Modified: time.Unix(2, 0)}}
		sortBrowserEntries(entries, key, "asc")
		if entries[1].Name != "1" || !entries[0].Dir {
			t.Fatal(key, entries)
		}
		sortBrowserEntries(entries, key, "desc")
		if entries[1].Name != "2" || !entries[0].Dir {
			t.Fatal(key, entries)
		}
	}
	// Numeric runs are compared without overflowing a machine integer.
	if !toolbox.BrowserNameLess("file9.jpg", "file10000000000000000000000000000.jpg") {
		t.Fatal("long numeric names")
	}
}

func TestBrowserDriveLetterOrder(t *testing.T) {
	labels := map[string]string{
		"C": "系统 (C:)", "D": "系统 (D:)", "E": "软件 (E:)", "F": "爱国者固态 (F:)",
		"G": "机械1 (G:)", "H": "机械2 (H:)", "J": "新加卷 (J:)", "P": "P:\\",
		"S": "学习资料 (S:)", "V": "新加卷 (V:)", "Z": "01 教学视频 (Z:)",
	}
	var items []browserEntry
	for letter, label := range labels {
		items = append(items, browserEntry{Path: letter + ":\\", Name: label, Kind: "drive", Dir: true})
	}
	for _, tc := range []struct{ key, order, letters string }{
		{"", "", "CDEFGHJPSVZ"},
		{"name", "desc", "ZVSPJHGFEDC"},
	} {
		key, order, _, err := browserListOptions(tc.key, tc.order, 0)
		if err != nil {
			t.Fatal(err)
		}
		sortBrowserEntries(items, key, order)
		for i, letter := range strings.Split(tc.letters, "") {
			if items[i].Path != letter+":\\" || items[i].Name != labels[letter] {
				t.Fatalf("drive %d in %s order: got %q (%q), wanted %s", i, order, items[i].Path, items[i].Name, letter)
			}
		}
	}
	items[1].Modified = time.Unix(100, 0)
	sortBrowserEntries(items, "modified", "desc")
	if items[0].Path != "V:\\" {
		t.Fatal("drive order overrode the requested modification-time sort")
	}
}

func TestBrowserNameTiebreakers(t *testing.T) {
	// Recursive searches can return the same filename in multiple directories.
	items := []browserEntry{
		{Name: "clip1.mp4", Path: "b/clip1.mp4"},
		{Name: "Clip1.mp4", Path: "z/Clip1.mp4"},
		{Name: "clip1.mp4", Path: "a/clip1.mp4"},
	}
	for _, order := range []string{"asc", "desc"} {
		sortBrowserEntries(items, "size", order)
		if order == "asc" {
			if items[0].Name != "Clip1.mp4" || items[1].Path != "a/clip1.mp4" || items[2].Path != "b/clip1.mp4" {
				t.Fatal(order, items)
			}
		} else if items[2].Name != "Clip1.mp4" || items[1].Path != "a/clip1.mp4" || items[0].Path != "b/clip1.mp4" {
			t.Fatal(order, items)
		}
	}
}

func TestBrowserMetadataOrdering(t *testing.T) {
	older, newer := time.Unix(1000, 0), time.Unix(2000, 0)
	for _, test := range []struct {
		key, nameA, nameB string
		kindA, kindB      string
		metaA, metaB      *browserSortMetadata
	}{
		{key: "type", nameA: "z.mp3", nameB: "a.png", kindA: "audio", kindB: "image"},
		{key: "extension", nameA: "z.GIF", nameB: "a.webp"},
		{key: "created", nameA: "z", nameB: "a", metaA: &browserSortMetadata{Created: &older}, metaB: &browserSortMetadata{Created: &newer}},
		{key: "attributes", nameA: "z", nameB: "a", metaA: &browserSortMetadata{}, metaB: &browserSortMetadata{Attributes: browserAttributeReadOnly | browserAttributeHidden}},
		{key: "image-size", nameA: "z.png", nameB: "a.png", metaA: &browserSortMetadata{Width: 20, Height: 5}, metaB: &browserSortMetadata{Width: 16, Height: 16}},
	} {
		for _, order := range []string{"asc", "desc"} {
			entries := []browserEntry{{Name: test.nameB, Kind: test.kindB, SortMetadata: test.metaB}, {Name: test.nameA, Kind: test.kindA, SortMetadata: test.metaA}, {Name: "folder", Dir: true}}
			unknownLast := test.key == "created" || test.key == "image-size"
			if unknownLast {
				entries = append(entries, browserEntry{Name: "unknown"})
			}
			sortBrowserEntries(entries, test.key, order)
			first := test.nameA
			if order == "desc" {
				first = test.nameB
			}
			if !entries[0].Dir || entries[1].Name != first || unknownLast && entries[len(entries)-1].Name != "unknown" {
				t.Fatal(test.key, order, entries)
			}
		}
	}
	if browserSortExtension(browserEntry{Name: ".env"}) != "" {
		t.Fatal("a leading dot is not an extension")
	}
}

func TestBrowserImageSortBeforePagination(t *testing.T) {
	dir := t.TempDir()
	for width := 1; width <= 52; width++ {
		file, err := os.Create(filepath.Join(dir, fmt.Sprintf("%02d.png", 53-width)))
		if err != nil {
			t.Fatal(err)
		}
		if err := png.Encode(file, image.NewGray(image.Rect(0, 0, width, 1))); err != nil {
			file.Close()
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "00.png"), []byte("damaged image"), 0600); err != nil {
		t.Fatal(err)
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for _, test := range []struct {
		offset, firstWidth int
		order              string
	}{{0, 1, "asc"}, {50, 51, "asc"}, {50, 2, "desc"}} {
		w := explorerSettingsRequest(b, "list", map[string]any{"Path": dir, "Sort": "image-size", "Order": test.order, "PageSize": 50, "Offset": test.offset}, true)
		var page struct {
			Entries []browserEntry
			Total   int
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Total != 53 || len(page.Entries) == 0 {
			t.Fatal(w.Code, w.Body.String())
		}
		first := page.Entries[0]
		if first.SortMetadata == nil || first.SortMetadata.Width != test.firstWidth || first.Version == "" {
			t.Fatal(test, first)
		}
		if test.offset == 50 && page.Entries[2].Name != "00.png" {
			t.Fatal("unknown image dimensions must remain at the end", page.Entries)
		}
	}
	scope, err := toolbox.NewBrowserScope(dir)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("POST", "/files/api/list", nil)
	shared, err := b.readDirectoryListing(request, scope.Root, scope, "", false, false, false, false, "image-size")
	if err != nil || len(shared) != 53 {
		t.Fatal(len(shared), err)
	}
	sortBrowserEntries(shared, "image-size", "asc")
	if shared[0].Path != "52.png" || shared[0].SortMetadata == nil || shared[0].SortMetadata.Width != 1 {
		t.Fatal("shared sorting must retain relative paths and actual dimensions", shared[0])
	}
}

func TestBrowserDirectFileCount(t *testing.T) {
	root := t.TempDir()
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for i := 0; i < 51; i++ {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprint(i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	album := filepath.Join(root, "50")
	if err := os.Mkdir(filepath.Join(album, "nested"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "nested/g", ".hidden", ".toolbox-temp"} {
		if err := os.WriteFile(filepath.Join(album, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, order := range []string{"asc", "desc"} {
		offset := 0
		if order == "asc" {
			offset = 50
		}
		w := explorerSettingsRequest(b, "list", map[string]any{"Path": root, "Sort": "count", "Order": order, "PageSize": 50, "Offset": offset, "HideHidden": true}, true)
		var page struct{ Entries []browserEntry }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) == 0 || page.Entries[0].Name != "50" {
			t.Fatal(order, w.Code, w.Body.String())
		}
		count := page.Entries[0].SortMetadata.Count
		if count.Files != 6 || count.Directories != 1 || len(count.Preview) != 0 {
			t.Fatal(count)
		}
		if offset == 0 && page.Entries[1].SortMetadata.Count.Files != 0 {
			t.Fatal("empty directory count")
		}
	}
	for _, preview := range []bool{false, true} {
		body := map[string]any{"Path": album, "IncludeContents": preview}
		if !preview {
			body["Columns"] = []string{"count", "created"}
		}
		w := explorerSettingsRequest(b, "properties", body, true)
		var data struct{ Count *browserDirectoryCount }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || data.Count == nil || data.Count.Files != 7 || data.Count.Directories != 1 || (len(data.Count.Preview) == 5) != preview {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}

func TestBrowserTotalFileCount(t *testing.T) {
	root := t.TempDir()
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for i := 0; i < 51; i++ {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprint(i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(root, "0/nested/deeper"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"regular", "0/a", "0/nested/b", "0/nested/c", "0/nested/deeper/d", "50/a", "50/b", "50/c"} {
		if err := os.WriteFile(filepath.Join(root, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		key, order string
		offset     int
		want       string
	}{{"count", "desc", 0, "50"}, {"total-count", "", 0, "0"}, {"total-count", "asc", 50, "0"}} {
		w := explorerSettingsRequest(b, "list", map[string]any{"Path": root, "Sort": tc.key, "Order": tc.order, "PageSize": 50, "Offset": tc.offset}, true)
		var page struct{ Entries []browserEntry }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) == 0 || page.Entries[0].Name != tc.want {
			t.Fatal(tc, w.Code, w.Body.String())
		}
		if tc.key == "total-count" {
			if stat := page.Entries[0].FolderSize; stat == nil || stat.Files != 4 || !stat.Complete {
				t.Fatal(tc, stat)
			}
		}
	}
	for _, order := range []string{"asc", "desc"} {
		partial, empty := &listingFolderSize{}, &listingFolderSize{}
		partial.Files, partial.Skipped, empty.Complete = 20, 1, true
		items := []browserEntry{{Name: "partial", Dir: true, FolderSize: partial}, {Name: "empty", Dir: true, FolderSize: empty}, {Name: "unknown", Dir: true}}
		sortBrowserEntries(items, "total-count", order)
		if items[0].Name != "empty" {
			t.Fatal(order, items)
		}
	}
	w := explorerSettingsRequest(b, "preferences", map[string]any{"sort": "total-count", "listColumns": []string{"count", "total-count"}}, true)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestBrowserPaginationAndSavedControls(t *testing.T) {
	dir := t.TempDir()
	for i := 1; i <= 113; i++ {
		if err := os.Mkdir(filepath.Join(dir, fmt.Sprintf("%d - sample", i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for _, tc := range []struct {
		size, offset, count, wantOffset int
		order, first                    string
	}{{50, 0, 50, 0, "asc", "1 - sample"}, {50, 50, 50, 50, "asc", "51 - sample"}, {50, 999, 13, 100, "asc", "101 - sample"}, {100, 0, 100, 0, "desc", "113 - sample"}, {200, 0, 113, 0, "asc", "1 - sample"}} {
		w := explorerSettingsRequest(b, "list", map[string]any{"Path": dir, "Sort": "name", "Order": tc.order, "PageSize": tc.size, "Offset": tc.offset}, true)
		var page struct {
			Entries                 []browserEntry
			Offset, PageSize, Total int
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		if len(page.Entries) != tc.count || page.Offset != tc.wantOffset || page.PageSize != tc.size || page.Total != 113 || page.Entries[0].Name != tc.first {
			t.Fatal(tc, page)
		}
		if page.Entries[0].Version == "" {
			t.Fatal("pagination dropped safe mutation references")
		}
	}
	for _, tc := range []struct {
		reveal, order string
		wantOffset    int
	}{
		{"112 - sample", "asc", 100},
		{"112 - sample", "desc", 0},
		{"missing", "asc", 50},
		{"../1 - sample", "asc", 50},
	} {
		w := explorerSettingsRequest(b, "list", map[string]any{
			"Path": dir, "Sort": "name", "Order": tc.order, "PageSize": 50, "Offset": 50, "RevealName": tc.reveal,
		}, true)
		var page struct{ Offset int }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Offset != tc.wantOffset {
			t.Fatalf("reveal %+v: status %d, offset %d", tc, w.Code, page.Offset)
		}
	}
	for _, body := range []map[string]any{{"PageSize": -1}, {"PageSize": 20000}, {"Order": "invalid"}, {"Sort": "invalid"}} {
		body["Path"] = dir
		if w := explorerSettingsRequest(b, "list", body, true); w.Code != 400 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]any{"pageSize": 500, "sort": "size", "order": "asc", "sidebarCollapsed": true}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	restarted, _ := newFileBrowser(b.dataDir, "restarted")
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p.PageSize != 500 || p.Sort != "size" || p.Order != "asc" || !p.SidebarCollapsed {
		t.Fatal(p, err)
	}
	// Legacy files gain defaults without losing their stored view or favorites.
	old := `{"version":1,"view":"list","tileSize":240,"favorites":[]}`
	if err := os.WriteFile(filepath.Join(b.dataDir, "explorer.json"), []byte(old), 0600); err != nil {
		t.Fatal(err)
	}
	p, err = b.loadExplorerPreferences()
	if err != nil || p.PageSize != 200 || p.Order != "asc" || p.View != "list" {
		t.Fatal(p, err)
	}
}

func TestToolboxSidebarSettingPreservesWorkspaces(t *testing.T) {
	s := &server{dataDir: t.TempDir(), token: "owner"}
	c := toolbox.DefaultConfig()
	c.Tool = "image"
	if _, err := s.saveWorkspace(c); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/ui-settings", strings.NewReader(`{"SidebarCollapsed":true}`))
	r.Header.Set("X-Toolbox-Token", s.token)
	w := httptest.NewRecorder()
	s.guard(s.api)(w, r)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	p, err := s.loadPreferences()
	if err != nil || !p.SidebarCollapsed || p.Workspaces["image"].Tool != "image" {
		t.Fatal(p, err)
	}
	c.Tool = "rename"
	p, err = s.saveWorkspace(c)
	if err != nil || !p.SidebarCollapsed {
		t.Fatal(p, err)
	}
	r = httptest.NewRequest("POST", "/api/ui-settings", strings.NewReader(`{"SidebarCollapsed":false}`))
	w = httptest.NewRecorder()
	s.guard(s.api)(w, r)
	if w.Code != 403 {
		t.Fatal("UI settings lost owner authentication")
	}
}
