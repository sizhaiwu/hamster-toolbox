package main

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestSharedBinRead(t *testing.T) {
	b := &fileBrowser{}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	first, cancel := context.WithCancel(ctx)
	defer cancel()
	path := filepath.Join(t.TempDir(), "$Recycle.Bin", "S-1-test", "$Rsample.png")
	started, release := make(chan struct{}), make(chan struct{})
	run := func(worker context.Context, input explorerShellInput) (explorerShellResult, error) {
		close(started)
		select {
		case <-worker.Done():
			return explorerShellResult{}, worker.Err()
		case <-release:
			return explorerShellResult{Bin: []explorerBinItem{{Key: "one", Kind: "image", MediaPath: path}}}, nil
		}
	}
	done := make(chan error, 1)
	go func() {
		_, err := b.readExplorerBin(first, run)
		done <- err
	}()
	<-started
	go func() {
		result, err := b.readExplorerBin(ctx, run)
		if err == nil && (len(result.Bin) != 1 || result.Bin[0].MediaPath != "") {
			err = fmt.Errorf("invalid shared result: %+v", result)
		}
		done <- err
	}()
	for {
		b.listingMu.Lock()
		joined := b.binRead != nil && b.binRead.users == 2
		b.listingMu.Unlock()
		if joined {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("second reader did not join")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-done; err != context.Canceled {
		t.Fatalf("first reader: %v", err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("second reader: %v", err)
	}
	if b.binMedia["one"] != path || b.binRead != nil {
		t.Fatal("shared thumbnail index not published")
	}
}

func TestStaleBinReadCannotPublish(t *testing.T) {
	b := &fileBrowser{binMedia: map[string]string{"deleted": "old", "other": "valid"}}
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		_, err := b.readExplorerBin(context.Background(), func(worker context.Context, _ explorerShellInput) (explorerShellResult, error) {
			close(started)
			<-release
			if worker.Err() == nil {
				t.Error("stale worker was not canceled")
			}
			return explorerShellResult{}, nil
		})
		done <- err
	}()
	<-started
	b.invalidateBinRead([]string{"deleted"}, true)
	if b.binMedia["deleted"] != "" || b.binMedia["other"] != "valid" {
		t.Error("wrong deletion delta")
	}
	path := filepath.Join(t.TempDir(), "$Recycle.Bin", "S-1-test", "$Rsample.png")
	_, err := b.readExplorerBin(context.Background(), func(context.Context, explorerShellInput) (explorerShellResult, error) {
		return explorerShellResult{Bin: []explorerBinItem{{Key: "latest", Kind: "image", MediaPath: path}}}, nil
	})
	close(release)
	if stale := <-done; stale == nil || err != nil || b.binMedia["latest"] != path {
		t.Fatalf("old snapshot replaced newer result: stale=%v, latest=%v, index=%v", stale, err, b.binMedia)
	}
}

func TestLastBinReaderStopsWorker(t *testing.T) {
	b := &fileBrowser{}
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	_, err := b.readExplorerBin(ctx, func(worker context.Context, _ explorerShellInput) (explorerShellResult, error) {
		cancel()
		<-worker.Done()
		close(stopped)
		return explorerShellResult{}, worker.Err()
	})
	if err != context.Canceled {
		t.Fatalf("canceled read returned %v", err)
	}
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("no readers remain but the worker was not canceled")
	}
}

func TestShellSelectionPaths(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "shell")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	target := func(path string) explorerShellTarget {
		previewWrite(t, path, "sample")
		return explorerShellTarget{Path: path, Version: shortcutTestReference(t, b, path)}
	}
	items := make([]explorerShellTarget, 170)
	for i := range items {
		items[i] = target(filepath.Join(dir, fmt.Sprintf("%03d.rar", i+1)))
	}
	ctx := context.Background()
	for _, n := range []int{1, 64, 65, len(items)} {
		paths, err := b.shellSelectionPaths(ctx, items[:n])
		if err != nil || len(paths) != n {
			t.Fatalf("selected %d, got %d: %v", n, len(paths), err)
		}
		for i, path := range paths {
			if want := b.references[items[i].Version].Ref.SnapshotPath(); path != want {
				t.Fatalf("selection %d, item %d: got %q, want %q", n, i, path, want)
			}
		}
	}
	reject := func(items []explorerShellTarget) {
		t.Helper()
		if paths, err := b.shellSelectionPaths(ctx, items); err == nil || paths != nil {
			t.Fatalf("invalid selection returned %d paths: %v", len(paths), err)
		}
	}
	reject(nil)
	reject(make([]explorerShellTarget, maxShellSelection+1))
	reject(append(items, target(filepath.Join(t.TempDir(), "other.rar"))))
	// A stale item after the old cutoff must invalidate the entire operation.
	previewWrite(t, items[169].Path, "changed since the menu was read")
	reject(items)
}

func TestPropertySheetRequiresCurrentLocalSnapshot(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "sheet")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "test.txt")
	previewWrite(t, path, "temporary")
	item := explorerShellTarget{Path: path, Version: shortcutTestReference(t, b, path)}
	req := explorerShellRequest{Action: "permissions", Items: []explorerShellTarget{item}}
	if p, err := b.propertySheetPath(req); err != nil || p != b.references[item.Version].Ref.SnapshotPath() {
		t.Fatal(p, err)
	}
	for _, bad := range []explorerShellRequest{
		{}, {Items: []explorerShellTarget{item, item}}, {Items: []explorerShellTarget{{Path: path}}},
		{Items: []explorerShellTarget{{Path: dir, Version: item.Version}}},
		{Items: req.Items, Key: "security"}, {Items: req.Items, Group: "test"}, {Items: req.Items, Keys: []string{"x"}}, {Items: req.Items, Confirmed: true},
	} {
		if _, err := b.propertySheetPath(bad); err == nil {
			t.Error("accepted invalid sheet request", bad)
		}
	}
	previewWrite(t, path, "changed content")
	if _, err := b.propertySheetPath(req); err == nil {
		t.Fatal("stale reference accepted")
	}
}

func TestExplorerDriveSpaceLocalOnly(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows drive inventory")
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for _, tc := range []struct{ owner, proxy bool }{{false, false}, {true, true}, {true, false}} {
		r := httptest.NewRequest("POST", "/files/api/drive-space", strings.NewReader("{}"))
		r.RemoteAddr = "[::1]:5500"
		r.Header.Set("X-Hamster-Browser", "1")
		if tc.proxy {
			r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, true))
		}
		w := httptest.NewRecorder()
		b.dispatch(w, r, tc.owner, "api/drive-space")
		if !tc.owner || tc.proxy {
			if w.Code != 404 {
				t.Fatalf("drive inventory exposed: %d", w.Code)
			}
			continue
		}
		var spaces map[string]*browserDiskUsage
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &spaces) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		for _, root := range explorerSystemDrives() {
			space, exists := spaces[root]
			if !exists || space != nil && (space.Total == 0 || space.Free > space.Total) {
				t.Fatal("bad drive space", root, space)
			}
			if root == os.Getenv("SystemDrive")+string(filepath.Separator) && space == nil {
				t.Fatal("system drive missing capacity")
			}
		}
	}
}

func TestExplorerShellLocalOnly(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "shell")
	for _, tc := range []struct{ local, remote, loop bool }{{false, false, true}, {true, true, true}, {true, false, false}} {
		r := httptest.NewRequest("POST", "/files/api/explorer-shell", strings.NewReader(`{"Action":"bin"}`))
		if tc.loop {
			r.RemoteAddr = "127.0.0.1:2000"
		}
		if tc.remote {
			r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, true))
		}
		w := httptest.NewRecorder()
		b.explorerShellAPI(w, r, tc.local)
		if w.Code != 404 {
			t.Errorf("%+v: got %d", tc, w.Code)
		}
	}
	if runtime.GOOS != "windows" {
		return
	}
	for _, body := range []string{
		`{"Action":"drive-unlock","Items":[]}`, `{"Action":"drive-status","Items":[{"Path":"\\\\server\\share"}]}`, `{"Action":"drive-unlock","Items":[{"Path":"C:\\file"}]}`, `{"Action":"drive-unlock","Items":[{"Path":"C:\\"},{"Path":"D:\\"}]}`,
		`{"Action":"restore","Key":"fake"}`, `{"Action":"menu","Items":[{"Path":"C:\\demo.txt","Version":"fake"}]}`, `{"Action":"invoke","Paths":["C:\\sample"]}`} {
		r := httptest.NewRequest("POST", "/files/api/explorer-shell", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:2000"
		w := httptest.NewRecorder()
		b.explorerShellAPI(w, r, true)
		if w.Code < 400 {
			t.Fatal("invalid shell request accepted", body)
		}
	}
}

func TestExplorerRecycleLayoutAndShellPins(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows Shell")
	}
	data := t.TempDir()
	b, _ := newFileBrowser(data, "first")
	save := func(body string) error {
		r := httptest.NewRequest("POST", "/files/api/preferences", strings.NewReader(body))
		r.RemoteAddr = "[::1]:5500"
		_, err := b.saveExplorerPreferences(r)
		return err
	}
	pin := strings.Repeat("a", 64)
	if err := save(`{"binLayout":{"View":"icons","Size":3,"Sort":"Bytes","Order":"desc"},"shellPins":["` + pin + `"]}`); err != nil {
		t.Fatal(err)
	}
	if err := save(`{"binLayout":{"View":"icons","Size":3,"Sort":"Bytes","Order":"desc","Widths":{"Name":320,"Location":290,"DeletedAt":180,"Bytes":92},"Columns":["Bytes","DeletedAt","Location"]}}`); err != nil {
		t.Fatal(err)
	}
	if err := save(`{"view":"list"}`); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{
		`{"binLayout":{"View":"icons","Size":3,"Sort":"Bad","Order":"desc"}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Widths":{"Bad":210}}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Widths":{"Bytes":63}}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Widths":{"Name":1201}}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Columns":["Name","Bytes","Location"]}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Columns":["Bytes","Bytes","Location"]}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Columns":["Bytes","Location"]}}`,
		`{"binLayout":{"View":"details","Size":3,"Sort":"Name","Order":"asc","Columns":["Bytes","Bad","Location"]}}`,
		`{"shellPins":["invalid"]}`,
	} {
		if save(body) == nil {
			t.Fatal("invalid preferences accepted", body)
		}
	}
	b, _ = newFileBrowser(data, "second")
	p, err := b.loadExplorerPreferences()
	if err != nil || p == nil || p.BinLayout == nil || p.BinLayout.View != "icons" || p.BinLayout.Sort != "Bytes" || p.BinLayout.Size != 3 || p.BinLayout.Order != "desc" || len(p.ShellPins) != 1 || p.ShellPins[0] != pin || p.View != "list" {
		t.Fatal("lost shell preferences", p, err)
	}
	if widths := p.BinLayout.Widths; widths["Name"] != 320 || widths["Location"] != 290 || widths["DeletedAt"] != 180 || widths["Bytes"] != 92 || len(p.ListColumnWidths) != 0 {
		t.Fatal("incorrect recycle bin widths", widths, p.ListColumnWidths)
	}
	if strings.Join(p.BinLayout.Columns, ",") != "Bytes,DeletedAt,Location" {
		t.Fatal("lost recycle bin column order", p.BinLayout.Columns)
	}
}

func TestBinPreviewIndexAndAccess(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	key := strings.Repeat("e", 64)
	dir := filepath.Join(t.TempDir(), "$Recycle.Bin", "S-1-test")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(dir, "$Rfixture.png")
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	if err = png.Encode(f, image.NewRGBA(image.Rect(0, 0, 5, 4))); err != nil {
		t.Fatal(err)
	}
	f.Close()
	items := []explorerBinItem{
		{Key: key, Kind: "image", MediaPath: name},
		{Key: "outside", Kind: "image", MediaPath: filepath.Join(t.TempDir(), "$Rbad.png")},
		{Key: "folder", Kind: "image", MediaPath: name, Dir: true},
		{Key: "text", Kind: "text", MediaPath: name},
	}
	b.binMedia = extractBinMedia(items)
	for _, item := range items {
		if item.MediaPath != "" {
			t.Fatal("internal path exposed")
		}
	}
	if len(b.binMedia) != 1 || b.binMedia[key] != name {
		t.Fatal("wrong thumbnail index")
	}
	get := func(local bool, addr, token string) int {
		r := httptest.NewRequest("GET", "/files/bin-thumb?key="+token, nil)
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		b.dispatch(w, r, local, "bin-thumb")
		if w.Code == 200 && (w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Content-Type") != "image/jpeg") {
			t.Fatal("thumbnail headers")
		}
		return w.Code
	}
	const host = "127.0.0.1:3000"
	if get(false, host, key) != 404 || get(true, "192.0.2.1:2000", key) != 404 || get(true, host, "unknown") != 404 {
		t.Fatal("invalid access")
	}
	if runtime.GOOS == "windows" && get(true, host, key) != 200 {
		t.Fatal("no thumbnail")
	}
	b.binMedia = extractBinMedia(nil)
	if get(true, host, key) != 404 {
		t.Fatal("stale thumbnail")
	}
}
