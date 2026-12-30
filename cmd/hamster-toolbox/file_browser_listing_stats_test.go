package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestSelectedDirectoryBatch(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	makeTarget := func(name string) directorySizeTarget {
		folder := filepath.Join(root, name)
		if err := os.Mkdir(folder, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "sample"), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
		return directorySizeTarget{folder, shortcutTestReference(t, b, folder)}
	}
	a, bb, c := makeTarget("a"), makeTarget("bb"), makeTarget("ccc")
	call := func(local, auto bool, more ...directorySizeTarget) *httptest.ResponseRecorder {
		body, err := json.Marshal(map[string]any{"Path": a.Path, "Version": a.Version, "Auto": auto, "More": more})
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		b.resourceDirectorySize(w, httptest.NewRequest("POST", "/api/properties-size", bytes.NewReader(body)), local)
		if b.directorySizeRunning {
			t.Fatal("batch did not release traversal slot")
		}
		return w
	}
	if call(false, true, bb).Code == 200 || call(true, false, bb).Code == 200 ||
		call(true, true, make([]directorySizeTarget, 16)...).Code == 200 {
		t.Fatal("accepted a shared, manual or oversized batch")
	}
	var data struct {
		toolbox.DirectorySize
		More []toolbox.DirectorySize
	}
	w := call(true, true, bb, directorySizeTarget{Path: c.Path, Version: bb.Version}, c)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || data.Size != 1 || len(data.More) > 1 {
		t.Fatal("returned entries past a mismatched reference", w.Code, w.Body.String())
	}
	// A slow disk can legitimately exhaust the shared time budget before
	// the next item. In that case the unreturned item must remain retryable.
	if len(data.More) > 0 && (data.More[0].Size != 2 || !data.More[0].Complete) {
		t.Fatal("batch item out of order", w.Body.String())
	}
	if b.cachedFolderSize(b.references[c.Version].Ref) != nil {
		t.Fatal("scanned beyond a mismatched reference")
	}
}

func TestSearchReusesFilteredMetadataForSorting(t *testing.T) {
	b := &fileBrowser{}
	// These paths deliberately don't exist. A second read would lose the sample.
	for _, hit := range []browserEntry{
		{Dir: true, SortMetadata: &browserSortMetadata{Count: &browserDirectoryCount{Files: 3}}},
		{Kind: "image", SortMetadata: &browserSortMetadata{Width: 20, Height: 8}},
	} {
		key := "image-size"
		if hit.Dir {
			key = "count"
		}
		if got := b.searchSortMetadata(t.Context(), &hit, browserListRequest{}, key, ""); got != hit.SortMetadata {
			t.Fatalf("lost filtered %s sample", key)
		}
	}
	media := []browserEntry{{Kind: "video", SortMetadata: &browserSortMetadata{Duration: 20, Bitrate: 4}}}
	if err := b.populateMediaSort(t.Context(), media); err != nil || media[0].SortMetadata == nil || media[0].SortMetadata.Duration != 20 {
		t.Fatal(err, media)
	}
	items := []browserEntry{{Dir: true, FolderSize: &listingFolderSize{DirectorySize: toolbox.DirectorySize{Size: 27, Files: 9, Complete: true}}}}
	b.populateSortSizes(t.Context(), items, false, browserListRequest{Sort: "total-count"})
	if items[0].FolderSize == nil || items[0].FolderSize.Files != 9 {
		t.Fatal("lost folder total")
	}
	picture := browserEntry{Kind: "image", SortMetadata: &browserSortMetadata{Width: 20, Height: 8}}
	if b.searchSortMetadata(t.Context(), &picture, browserListRequest{}, "count", "") != nil {
		t.Fatal("a filtered image is not a directory count")
	}
}
