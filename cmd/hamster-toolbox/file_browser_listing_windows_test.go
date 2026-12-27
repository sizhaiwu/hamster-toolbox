package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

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
