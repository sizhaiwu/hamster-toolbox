package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func seedBrowserSizes(t *testing.T, b *fileBrowser, root string) map[string]toolbox.DirectorySizeSample {
	t.Helper()
	total, samples, err := toolbox.LocalDirectorySizes(t.Context(), root, false)
	if err != nil || !total.Complete || samples[root].Total != total {
		t.Fatalf("cannot seed size cache: %+v %v", total, err)
	}
	b.cacheFolderSizes(root, samples, b.listingEpoch, time.Millisecond)
	return samples
}

func checkBrowserSizes(t *testing.T, b *fileBrowser, present bool, paths ...string) {
	t.Helper()
	for _, path := range paths {
		if _, ok := b.directorySizes[path]; ok != present {
			t.Errorf("cached size for %q: got %t, want %t", path, ok, present)
		}
	}
}

func TestDirectorySizeInvalidationAfterRename(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	// On Windows the temp directory may be spelled with an 8.3 alias.
	logical := t.TempDir()
	root, err := toolbox.CanonicalResourcePath(logical)
	if err != nil {
		t.Fatal(err)
	}
	src, sibling := filepath.Join(root, "album"), filepath.Join(root, "album2")
	for _, folder := range []string{src, sibling} {
		previewWrite(t, filepath.Join(folder, "sub", "file.txt"), "abc")
	}
	samples := seedBrowserSizes(t, b, root)
	epoch := b.listingEpoch
	expires := b.directorySizes[sibling].expires
	input := filepath.Join(logical, "album")
	if runtime.GOOS == "windows" {
		input = filepath.Join(logical, "ALBUM")
	}
	w := upgradeJSON(b, "mutate", map[string]string{
		"Action": "rename", "Path": input, "Version": shortcutTestReference(t, b, src), "Name": "updated",
	})
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	// A scan started before the rename cannot resurrect the old subtree.
	b.cacheFolderSizes(root, samples, epoch, time.Second)
	checkBrowserSizes(t, b, false, root, src, filepath.Join(src, "sub"))
	checkBrowserSizes(t, b, true, sibling, filepath.Join(sibling, "sub"))
	for _, reuse := range []bool{true, false} {
		w := upgradeJSON(b, "list", browserListRequest{Path: logical, Force: true, Live: true, ReuseFolderSizes: reuse})
		var page struct{ Entries []browserEntry }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) != 2 {
			t.Fatal(w.Code, w.Body.String())
		}
		for _, item := range page.Entries {
			want := reuse && item.Name == "album2"
			if (item.FolderSize != nil) != want || want && item.FolderSize.Size != 3 {
				t.Fatalf("reuse=%t: %s size %+v", reuse, item.Name, item.FolderSize)
			}
		}
	}
	if !b.directorySizes[sibling].expires.Equal(expires) {
		t.Fatal("a listing refresh extended the lifetime of a size sample")
	}
}

func TestDirectorySizeInvalidationKnownFileWrites(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	root, err := toolbox.CanonicalResourcePath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src, dst := filepath.Join(root, "from"), filepath.Join(root, "to")
	untouched := filepath.Join(dst, "untouched")
	previewWrite(t, filepath.Join(untouched, "keep.txt"), "keep")
	var items []map[string]string
	for _, name := range []string{"a.txt", "b.txt"} {
		p := filepath.Join(src, name)
		previewWrite(t, p, name)
		items = append(items, map[string]string{"Path": p, "Version": shortcutTestReference(t, b, p)})
	}
	check := func(w *httptest.ResponseRecorder) {
		t.Helper()
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		checkBrowserSizes(t, b, false, root, dst)
		checkBrowserSizes(t, b, true, src, untouched)
	}
	seedBrowserSizes(t, b, root)
	batch := upgradeJSON(b, "transfer-batch", map[string]any{"Target": dst, "Items": items})
	if result := previewFinished(t, batch); result["Copied"] != float64(len(items)) {
		t.Fatal(result)
	}
	check(batch)

	// Editing a file need not change the mtime of its enclosing directories.
	file := filepath.Join(dst, "a.txt")
	opened := upgradeJSON(b, "text-open", map[string]string{"Path": file})
	var text struct{ Revision string }
	if json.Unmarshal(opened.Body.Bytes(), &text) != nil || text.Revision == "" {
		t.Fatal(opened.Body.String())
	}
	seedBrowserSizes(t, b, root)
	check(upgradeJSON(b, "text-save", map[string]string{"Path": file, "Revision": text.Revision, "Text": "more bytes"}))
	seedBrowserSizes(t, b, root)
	init := upgradeJSON(b, "upload-init", map[string]any{"Path": dst, "RelativePath": "upload.txt", "Size": 3})
	check(init)
	var upload struct{ ID string }
	if json.Unmarshal(init.Body.Bytes(), &upload) != nil || upload.ID == "" {
		t.Fatal(init.Body.String())
	}
	chunk := upgradeRequest(b, "upload-chunk?id="+upload.ID+"&offset=0", []byte("abc"))
	if chunk.Code != 200 {
		t.Fatal(chunk.Code, chunk.Body.String())
	}
	seedBrowserSizes(t, b, root)
	check(upgradeJSON(b, "upload-finish?id="+upload.ID, map[string]any{}))
}

func TestDirectorySizeInvalidationPartialMerge(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	root, err := toolbox.CanonicalResourcePath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src, dst, other := filepath.Join(root, "in"), filepath.Join(root, "out"), filepath.Join(root, "other")
	previewWrite(t, filepath.Join(src, "a.txt"), "new")
	previewWrite(t, filepath.Join(src, "b.txt"), "pending")
	previewWrite(t, filepath.Join(dst, "a.txt"), "previous")
	previewWrite(t, filepath.Join(dst, "b.txt", "nested.txt"), "conflict")
	previewWrite(t, filepath.Join(other, "kept.txt"), "keep")
	seedBrowserSizes(t, b, root)
	req := map[string]string{"Action": "move", "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src)}
	if w := upgradeJSON(b, "transfer", req); w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	checkBrowserSizes(t, b, true, src, dst, root, other)
	// Keep both writes to a newly allocated sibling, not the conflicted tree.
	copyRequest := map[string]string{"Action": "copy", "Path": src, "Target": dst, "Version": req["Version"], "Conflict": "rename"}
	previewFinished(t, upgradeJSON(b, "transfer", copyRequest))
	checkBrowserSizes(t, b, false, root)
	checkBrowserSizes(t, b, true, src, dst, filepath.Join(dst, "b.txt"), other)
	seedBrowserSizes(t, b, root)
	req["Conflict"] = "overwrite"
	w := upgradeJSON(b, "transfer", req)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"Error"`) {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(src, "a.txt")); !os.IsNotExist(err) {
		t.Fatal("first entry was not moved")
	}
	checkBrowserSizes(t, b, false, root, src, dst, filepath.Join(dst, "b.txt"))
	checkBrowserSizes(t, b, true, other)
}
