package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestNTFSListingCountRevalidatesOnlyChangedChildren(t *testing.T) {
	parent, err := toolbox.BrowseOpen(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root, ids := parent.Name(), browserListingIDs(parent)
	parent.Close()
	if !ids {
		t.Skip("requires local NTFS file IDs")
	}
	for _, name := range []string{"static", "changed", "replaced"} {
		if err := os.Mkdir(filepath.Join(root, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	read := func(reuse bool) map[string]browserEntry {
		items, err := b.directoryListing(httptest.NewRequest("POST", "/api/list", nil), root, nil, browserListRequest{Sort: "count", Force: true, ReuseFolderSizes: reuse})
		if err != nil {
			t.Fatal(err)
		}
		index := map[string]browserEntry{}
		for _, item := range items {
			if item.SortMetadata == nil || item.SortMetadata.Count == nil {
				t.Fatal("missing count", item.Path)
			}
			index[item.Name] = item
		}
		return index
	}
	initial := read(false)
	replaced := filepath.Join(root, "replaced")
	if err := os.Rename(replaced, replaced+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(replaced, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"changed", "replaced"} {
		folder := filepath.Join(root, name)
		if err := os.WriteFile(filepath.Join(folder, "sample"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		stamp := initial[name].Modified
		if name == "changed" {
			stamp = stamp.Add(-time.Hour)
		}
		if err := os.Chtimes(folder, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	fresh := read(true)
	if fresh["static"].SortMetadata != initial["static"].SortMetadata {
		t.Fatal("re-read an unchanged directory")
	}
	for _, name := range []string{"changed", "replaced"} {
		if fresh[name].SortMetadata.Count.Files != 1 {
			t.Fatal("reused stale count", name)
		}
	}
	if read(false)["static"].SortMetadata == initial["static"].SortMetadata {
		t.Fatal("explicit refresh used cached count")
	}
}

func TestNTFSListingShortParent(t *testing.T) {
	root := filepath.Join(t.TempDir(), "test NTFS short directory")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	dir, err := toolbox.BrowseOpen(root)
	if err != nil {
		t.Fatal(err)
	}
	root, supported := dir.Name(), browserListingIDs(dir)
	dir.Close()
	if !supported {
		t.Skip("requires local NTFS with file IDs")
	}
	ptr, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]uint16, 32768)
	n, err := syscall.GetShortPathName(ptr, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || int(n) >= len(buf) || syscall.UTF16ToString(buf[:n]) == root {
		t.Skip("no short name available")
	}
	alias := syscall.UTF16ToString(buf[:n])
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	const count = 128
	for i := range count {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("file-%d.txt", i)), []byte("old"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	r := httptest.NewRequest("POST", "/files/api/list", nil)
	rows, err := b.directoryListing(r, alias, nil, browserListRequest{Sort: "name"})
	if err != nil || len(rows) != count {
		t.Fatalf("got %d rows, err %v", len(rows), err)
	}
	listed := make(map[string]os.FileInfo)
	if _, err := readSearchDir(t.Context(), alias, nil, searchReadOptions{listed: listed}); err != nil || len(listed) != count {
		t.Fatalf("got %d search IDs, err %v", len(listed), err)
	}
	// One exceptional entry must not lose its full per-path checks.
	rows[count/2].listed = nil
	refs := capturePageReferences(t.Context(), rows, nil)
	for i, row := range rows {
		if filepath.Dir(row.Path) != alias || (i != count/2 && row.listed == nil) {
			t.Fatalf("missing ID or changed display path %q", row.Path)
		}
		if refs[i] == nil || refs[i].SnapshotPath() != filepath.Join(root, row.Name) || refs[i].Check(row.Path) != nil {
			t.Fatalf("bad reference for row %d", i)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, ref := range capturePageReferences(ctx, rows, nil) {
		if ref != nil {
			t.Fatal("captured after cancellation")
		}
	}
	row := rows[0]
	searchRef, err := toolbox.CaptureListedBrowserItem(row.Path, listed[row.Name])
	if err != nil || searchRef.Check(row.Path) != nil {
		t.Fatal("invalid search reference")
	}
	if err := os.Rename(row.Path, row.Path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(row.Path, []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	stamp := refs[0].SnapshotModified()
	if err := os.Chtimes(row.Path, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if refs[0].Check(row.Path) == nil || searchRef.Check(row.Path) == nil {
		t.Fatal("same-size, same-time replacement accepted")
	}
}

func TestNTFSListingIdentity(t *testing.T) {
	root := t.TempDir()
	dir, err := toolbox.BrowseOpen(root)
	if err != nil {
		t.Fatal(err)
	}
	supported := browserListingIDs(dir)
	root = dir.Name() // The Windows temp directory can use an 8.3 alias.
	dir.Close()
	if !supported {
		t.Skip("requires local NTFS with file IDs")
	}
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	stamp := time.Unix(1700000000, 0)
	create := func(path string, folder bool) {
		t.Helper()
		if folder {
			if err := os.Mkdir(path, 0700); err != nil {
				t.Fatal(err)
			}
		} else if err := os.WriteFile(path, []byte("same size"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	create(filepath.Join(root, "目录 2"), true)
	create(filepath.Join(root, "file 10.txt"), false)
	r := httptest.NewRequest("POST", "/files/api/list", nil)
	req := browserListRequest{Path: root, Sort: "name", Order: "asc", PageSize: 1000, Live: true}
	items, err := b.directoryListing(r, root, nil, req)
	if err != nil || len(items) != 2 || items[0].listed == nil || items[1].listed == nil {
		t.Fatalf("expected two enumerated identities, got %d items (%v)", len(items), err)
	}
	folder := filepath.Join(root, "目录 2")
	// A cached parent index may predate a change inside one child.
	if err := os.Chtimes(folder, stamp.Add(time.Hour), stamp.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	b.listDirectory(w, r, true, req)
	var page struct{ Entries []browserEntry }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) != 2 {
		t.Fatal(w.Code, w.Body.String())
	}
	if !page.Entries[0].Modified.Equal(stamp.Add(time.Hour)) {
		t.Fatal("stale directory timestamp")
	}
	for _, item := range page.Entries {
		ref := b.references[item.Version].Ref
		if ref == nil || ref.Check(item.Path) != nil {
			t.Fatal("valid selection rejected", item.Name)
		}
		if err := os.Rename(item.Path, item.Path+".old"); err != nil {
			t.Fatal(err)
		}
		create(item.Path, item.Dir)
		if err := os.Chtimes(item.Path, item.Modified, item.Modified); err != nil {
			t.Fatal(err)
		}
		if ref.CheckReadMetadata(item.Path) == nil {
			t.Fatal("replacement accepted", item.Name)
		}
		resp := upgradeJSON(b, "mutate", map[string]any{"Action": "delete", "Permanent": true, "Path": item.Path, "Version": item.Version})
		if _, err := os.Stat(item.Path); resp.Code == 200 || err != nil {
			t.Fatal("stale selection removed a replacement", item.Name)
		}
	}
	// A new enumeration must allow normal operations on the replacement.
	req.Force = true
	w = httptest.NewRecorder()
	b.listDirectory(w, r, true, req)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) != 4 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, item := range page.Entries {
		if ref := b.references[item.Version].Ref; ref == nil || ref.Check(item.Path) != nil {
			t.Fatal("bad refreshed reference", item.Name)
		}
	}
}
