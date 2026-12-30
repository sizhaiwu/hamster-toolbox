package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestMediaCacheManagement(t *testing.T) {
	s := &server{dataDir: t.TempDir(), token: "test-session"}
	b, err := newFileBrowser(s.dataDir, s.token)
	if err != nil {
		t.Fatal(err)
	}
	s.browser = b
	root := t.TempDir()
	location := func(root string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"Root": root})
		r := httptest.NewRequest("POST", "/api/cache-location", bytes.NewReader(body))
		r.RemoteAddr = "127.0.0.1:5000"
		r.Header.Set("X-Toolbox-Token", s.token)
		w := httptest.NewRecorder()
		s.guard(s.api)(w, r)
		return w
	}
	if w := requestAPI(t, s, "/api/cache-location", map[string]string{"Root": root}); w.Code != 403 {
		t.Fatal("remote location change", w.Code)
	}
	if w := location("relative"); w.Code == 200 {
		t.Fatal("accepted relative path")
	}
	occupied := t.TempDir()
	if err = os.Mkdir(filepath.Join(occupied, "HamsterToolbox-Cache"), 0700); err != nil {
		t.Fatal(err)
	}
	if w := location(occupied); w.Code == 200 {
		t.Fatal("adopted unmanaged folder")
	}
	b.storeDiskThumbnail("original", []byte{255, 216, 217})
	if w := location(root); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	// The cache API resolves the chosen directory, including Windows short names.
	dir, err := filepath.EvalSymlinks(filepath.Join(root, "HamsterToolbox-Cache"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"family.jpg", strings.Repeat("x", 64) + ".jpg", "user.frames"} {
		if err = os.WriteFile(filepath.Join(dir, name), []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	state := b.mediaState()
	clear := func(kind string) {
		t.Helper()
		w := requestAPI(t, s, "/api/cache-clear", map[string]string{"Kind": kind})
		if w.Code != 200 {
			t.Fatal(kind, w.Body.String())
		}
	}
	state.sheets.put("a", []byte{1}, 1)
	state.hover.put("b", []byte{2}, 1)
	old := state.sheets.revision()
	clear("sheets")
	state.sheets.store(old, "c", []byte{3}, 1)
	if state.sheets.usage("sheets").Count != 0 || state.hover.usage("hover").Count != 1 {
		t.Fatal("memory cache not isolated")
	}
	b.storeDiskThumbnail("one", []byte{255, 216, 217})
	generation := state.thumbnailSettings.generation.Load()
	b.writeDiskPreview(diskSheetName("two"), sheetSuffix, []byte("data"), generation)
	var info struct {
		Disk, DiskSheets mediaCacheUsage
		Memory           []mediaCacheUsage
		Directory        string
	}
	w := requestAPI(t, s, "/api/cache-info", map[string]string{})
	if err = json.Unmarshal(w.Body.Bytes(), &info); err != nil || info.Disk.Bytes != 3 || info.DiskSheets.Bytes != 4 || len(info.Memory) != 6 || !strings.EqualFold(info.Directory, dir) {
		t.Fatal(w.Body.String(), err)
	}
	clear("diskSheets")
	b.writeDiskPreview(diskSheetName("late"), sheetSuffix, []byte("late"), generation)
	if _, ok := b.diskThumbnail("one"); !ok {
		t.Fatal("removed unrelated thumbnail")
	}
	if _, ok := b.readDiskPreview(diskSheetName("late"), sheetSuffix); ok {
		t.Fatal("stale write")
	}
	if w := requestAPI(t, s, "/api/ui-settings", map[string]int{"SheetCacheMB": 0, "SheetDiskMB": 0}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	state.sheets.put("new", []byte("x"), 1)
	b.writeDiskPreview(diskSheetName("new"), sheetSuffix, []byte("data"), state.thumbnailSettings.generation.Load())
	if _, err = os.Stat(filepath.Join(dir, diskSheetName("new"))); !os.IsNotExist(err) || state.sheets.usage("sheets").Count != 0 {
		t.Fatal("disabled caches written")
	}
	clear("all")
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 4 || state.hover.usage("hover").Count != 0 {
		t.Fatal("unexpected clear", files, err)
	}
	if w := location(""); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if _, ok := b.diskThumbnail("original"); !ok {
		t.Fatal("switching lost original cache")
	}
}

func TestMediaCacheRetentionReset(t *testing.T) {
	s := &server{dataDir: t.TempDir(), token: "test-session"}
	for _, days := range []int{30, 0} {
		if w := requestAPI(t, s, "/api/ui-settings", map[string]int{"CacheRetentionDays": days}); w.Code != http.StatusOK {
			t.Fatal(w.Body.String())
		}
		// An open window merges the response into its existing settings. An
		// omitted value would leave the previous retention period in place.
		w := requestAPI(t, s, "/api/settings", map[string]any{})
		var got struct{ CacheRetentionDays *int }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.CacheRetentionDays == nil || *got.CacheRetentionDays != days {
			t.Fatalf("want explicit CacheRetentionDays %d, got %s", days, w.Body.String())
		}
	}
}

func TestMediaCacheQuotaAndLegacyOptOut(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"ThumbnailCacheMB":0}`), 0600); err != nil {
		t.Fatal(err)
	}
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	if b.thumbnailConfig().sheetLimit != 0 {
		t.Fatal("legacy disk opt out ignored")
	}
	s := &server{browser: b, dataDir: dir, token: "owner"}
	set := func(mb int) {
		w := requestAPI(t, s, "/api/ui-settings", map[string]int{"SheetDiskMB": mb})
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	set(2)
	body := bytes.Repeat([]byte("x"), 600<<10)
	for _, key := range []string{"first", "second", "third"} {
		b.writeDiskPreview(diskSheetName(key), sheetSuffix, body, b.mediaState().thumbnailSettings.generation.Load())
	}
	if got := b.cacheInfo()["DiskSheets"].(mediaCacheUsage); got.Count != 3 {
		t.Fatal(got)
	}
	set(1)
	if got := b.cacheInfo()["DiskSheets"].(mediaCacheUsage); got.Count != 1 || got.Bytes != 600<<10 {
		t.Fatal("quota reduction", got)
	}
	if b.thumbnailConfig().limit != 0 {
		t.Fatal("changing sheet quota enabled thumbnails")
	}
}

func TestMediaCacheRestartSheet(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if err = os.WriteFile(path, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	st, _ := f.Stat()
	key := "sheet:medium:4:3:" + browserMediaKey(f, st)
	f.Close()
	jpeg := []byte{255, 216, 1, 2, 255, 217}
	b.writeDiskPreview(diskSheetName(key), sheetSuffix, packSheet(jpeg, 1.5), 0)
	restarted, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/files/video-preview?path="+url.QueryEscape(path)+"&seconds=3&sheet=medium&rows=4", nil)
	r.AddCookie(&http.Cookie{Name: "hamster_files_" + restarted.cookieTag, Value: restarted.localCookie})
	w := httptest.NewRecorder()
	restarted.local(w, r)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), jpeg) || w.Header().Get("X-Preview-Duration") != "1.500" {
		t.Fatal(w.Code, w.Body.String())
	}
	if restarted.mediaState().info.usage("metadata").Count != 0 {
		t.Fatal("unnecessary probe")
	}
	// A smaller request with matching timing reuses the existing JPEG, in
	// memory and on disk, without creating a second lower-resolution file.
	for _, want := range []string{"memory", "disk"} {
		if want == "disk" {
			restarted.mediaState().sheets.clear()
		}
		r.URL.RawQuery = strings.Replace(r.URL.RawQuery, "sheet=medium", "sheet=small", 1)
		rec := httptest.NewRecorder()
		restarted.local(rec, r)
		if rec.Code != 200 || rec.Header().Get("X-Preview-Cache") != want || rec.Header().Get("X-Preview-Edge") != "128" || !bytes.Equal(rec.Body.Bytes(), jpeg) {
			t.Fatalf("%s downscale failed %d %s", want, rec.Code, rec.Body.String())
		}
	}
	stats := restarted.cacheInfo()["PreviewStats"].(map[string]uint64)
	if stats["Memory"] != 1 || stats["Disk"] != 2 || stats["Generated"] != 0 {
		t.Fatal(stats)
	}
	if err = os.WriteFile(path, []byte("source now changed"), 0600); err != nil {
		t.Fatal(err)
	}
	f, err = toolbox.BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	st, _ = f.Stat()
	for _, other := range []string{"sheet:medium:4:3:" + browserMediaKey(f, st), strings.Replace(key, "medium", "large", 1), strings.Replace(key, ":3:", ":2:", 1)} {
		if _, ok := restarted.readDiskPreview(diskSheetName(other), sheetSuffix); ok {
			t.Fatal("stale sheet", other)
		}
	}
}

func TestMediaCacheMaintenance(t *testing.T) {
	s := &server{dataDir: t.TempDir(), token: "owner"}
	b, err := newFileBrowser(s.dataDir, s.token)
	if err != nil {
		t.Fatal(err)
	}
	s.browser = b
	source := t.TempDir()
	existing := filepath.Join(source, "keep.jpg")
	if err := os.WriteFile(existing, []byte("source"), 0600); err != nil {
		t.Fatal(err)
	}
	dir, err := b.thumbnailCacheDirectory()
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{existing, filepath.Join(source, "gone.jpg"), filepath.Join(source, "offline", "file.jpg")} {
		b.storeDiskThumbnail(path+"\x001", []byte{255, 216, 217})
	}
	journal, err := os.ReadFile(b.sourceJournal(dir))
	if err != nil || bytes.Contains(journal, []byte("keep.jpg")) {
		t.Fatal("source index", err)
	}
	restarted, err := newFileBrowser(s.dataDir, s.token)
	if err != nil {
		t.Fatal(err)
	}
	n, err := restarted.pruneMissingPreviews(t.Context())
	if err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if _, ok := restarted.diskThumbnail(existing + "\x001"); !ok {
		t.Fatal("live file evicted")
	}
	if _, ok := restarted.diskThumbnail(filepath.Join(source, "offline", "file.jpg") + "\x001"); !ok {
		t.Fatal("offline file evicted")
	}
	if _, ok := restarted.diskThumbnail(filepath.Join(source, "gone.jpg") + "\x001"); ok {
		t.Fatal("deleted file retained")
	}
	s.browser = restarted
	opened := ""
	restarted.openDirectory = func(path string) error { opened = path; return nil }
	for _, route := range []string{"/api/cache-open", "/api/cache-prune"} {
		if w := requestAPI(t, s, route, map[string]string{}); w.Code != 403 {
			t.Fatal("remote use", route, w.Code)
		}
		r := httptest.NewRequest("POST", route, strings.NewReader("{}"))
		r.RemoteAddr = "127.0.0.1:5066"
		r.Header.Set("X-Toolbox-Token", s.token)
		w := httptest.NewRecorder()
		s.guard(s.api)(w, r)
		if w.Code != 200 {
			t.Fatal(route, w.Body.String())
		}
	}
	if opened != dir {
		t.Fatal("opened", opened)
	}
	for _, bad := range []map[string]int{{"CacheRetentionDays": 1}, {"MetadataDiskMB": -1}, {"MetadataDiskMB": 129}} {
		if w := requestAPI(t, s, "/api/ui-settings", bad); w.Code == 200 {
			t.Fatal("invalid settings", bad)
		}
	}
	restarted.writeDiskMetadata(existing+"\x001", []byte("abc"), 0)
	old := time.Now().AddDate(0, 0, -8)
	if err = os.Chtimes(filepath.Join(dir, diskMetaName(existing+"\x001")), old, old); err != nil {
		t.Fatal(err)
	}
	restarted.previewCacheInfo(true)
	if w := requestAPI(t, s, "/api/ui-settings", map[string]int{"CacheRetentionDays": 7}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if got := restarted.cacheInfo()["DiskMetadata"].(mediaCacheUsage); got.Count != 0 {
		t.Fatal("expired file", got)
	}
	if got := restarted.cacheInfo()["Disk"].(mediaCacheUsage); got.Count != 2 {
		t.Fatal("recent file removed", got)
	}
	restarted.cacheMaintenance = previewMaintenance{dir: dir, available: previewSpaceReserve + 2, nextSpaceCheck: time.Now().Add(time.Minute)}
	restarted.storeDiskThumbnail("low", []byte{255, 216, 217})
	if _, ok := restarted.diskThumbnail("low"); ok {
		t.Fatal("low space write")
	}
	if err := restarted.clearCacheKind("all"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(restarted.sourceJournal(dir)); !os.IsNotExist(err) {
		t.Fatal("journal not cleared")
	}
	if data, err := os.ReadFile(existing); err != nil || string(data) != "source" {
		t.Fatal("source changed")
	}
}
