package toolbox

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBrowserDirectoryReferenceIgnoresIndexSize(t *testing.T) {
	root := moveFixtureRoot(t)
	dir := filepath.Join(root, "folder")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	info, err := entries[0].Info()
	if err != nil {
		t.Fatal(err)
	}
	listed, err := CaptureListedBrowserItem(dir, info)
	if err != nil {
		t.Fatal(err)
	}
	direct, err := CaptureBrowserItem(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range []*BrowserItemRef{listed, direct} {
		// Simulate a different reported directory index length. No contents,
		// timestamp or file ID have changed since the reference was taken.
		before := *ref
		ref.size += 8192
		if err := ref.Check(dir); err != nil {
			t.Errorf("unchanged directory rejected: %v", err)
		}
		if !(DirectorySizeSample{ref: &before}).Matches(ref) {
			t.Error("unchanged directory size cache invalidated")
		}
	}
	changed := direct.modified.Add(-time.Hour)
	if err := os.Chtimes(dir, changed, changed); err != nil {
		t.Fatal(err)
	}
	for _, ref := range []*BrowserItemRef{listed, direct} {
		if ref.Check(dir) == nil || ref.CheckReadMetadata(dir) != nil {
			t.Error("only metadata reads should tolerate directory timestamp changes")
		}
	}
	if err := os.Rename(dir, dir+"-original"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(dir, direct.modified, direct.modified); err != nil {
		t.Fatal(err)
	}
	for _, ref := range []*BrowserItemRef{listed, direct} {
		if ref.Check(dir) == nil || ref.CheckReadMetadata(dir) == nil {
			t.Error("replacement directory accepted at the same path and timestamp")
		}
	}
}

func TestBrowserReferenceRejectsResizedFileWithSameTime(t *testing.T) {
	path := filepath.Join(moveFixtureRoot(t), "item.txt")
	if err := os.WriteFile(path, []byte("one"), 0600); err != nil {
		t.Fatal(err)
	}
	ref, err := CaptureBrowserItem(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("longer"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, ref.modified, ref.modified); err != nil {
		t.Fatal(err)
	}
	if ref.Check(path) == nil || ref.CheckReadMetadata(path) == nil {
		t.Fatal("resized file accepted")
	}
}
