package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestExplorerShowAllListing(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "listing")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	b.scopes["test"], err = toolbox.NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 53 {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprintf("album-%02d", i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	previewWrite(t, filepath.Join(root, "album-00", "album-photo.jpg"), "")
	previewWrite(t, filepath.Join(root, "cover.jpg"), "")
	type page struct {
		Entries                 []browserEntry
		Total, Offset, PageSize int
	}
	list := func(local bool, req browserListRequest, total, offset, pageSize, count int) page {
		t.Helper()
		if local {
			req.Path = root
		}
		req.PageSize, req.Offset = 50, 50
		body, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		b.list(w, httptest.NewRequest("POST", "/files/api/list?root=test", bytes.NewReader(body)), local)
		var got page
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		if got.Total != total || got.Offset != offset || got.PageSize != pageSize || len(got.Entries) != count {
			t.Fatalf("unexpected page: items %d/%d, offset %d, size %d", len(got.Entries), got.Total, got.Offset, got.PageSize)
		}
		return got
	}
	list(true, browserListRequest{}, 54, 50, 50, 4)
	list(true, browserListRequest{ShowAll: true}, 54, 0, 54, 54)
	list(true, browserListRequest{ShowAll: true, DirectoriesOnly: true}, 53, 50, 50, 3)
	list(false, browserListRequest{ShowAll: true}, 54, 50, 50, 4)
	list(true, browserListRequest{ShowAll: true, Search: "absent"}, 0, 0, 1, 0)
	got := list(true, browserListRequest{ShowAll: true, Search: "album", Recursive: true}, 54, 0, 54, 54)
	if got.Entries[53].Name != "album-photo.jpg" {
		t.Fatal("missing nested result")
	}
	list(true, browserListRequest{}, 54, 50, 50, 4)
	for _, all := range []bool{false, true} {
		if upgradeJSON(b, "list", browserListRequest{Path: root, PageSize: 1001, ShowAll: all}).Code == 200 {
			t.Fatalf("invalid page size accepted with ShowAll=%t", all)
		}
	}
}

func TestBrowserReferenceBatchEviction(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "refs")
	if err != nil {
		t.Fatal(err)
	}
	add := func(prefix string, n int) {
		rows := make([]pendingBrowserReference, n)
		for i := range rows {
			rows[i].version = fmt.Sprintf("%s-%d", prefix, i)
		}
		b.publishBrowserReferences(rows)
	}
	for i := range 5 {
		add(fmt.Sprintf("large%d", i), 1001)
	}
	for i := range 9 {
		add(fmt.Sprintf("small%d", i), 1000)
	}
	if len(b.references) != 4*1001+8*1000 {
		t.Fatalf("unexpected cache size %d", len(b.references))
	}
	for _, key := range []string{"large0-1000", "small0-999"} {
		if _, ok := b.references[key]; ok {
			t.Fatalf("old batch not evicted: %s", key)
		}
	}
	for _, key := range []string{"large1-0", "large4-1000", "small1-0", "small8-999"} {
		if _, ok := b.references[key]; !ok {
			t.Fatalf("recent batch missing: %s", key)
		}
	}
	b.largeReferences.batches[0].at = time.Now().Add(-16 * time.Minute)
	add("conflict", 1)
	if _, ok := b.references["large1-0"]; ok {
		t.Fatal("expired batch still cached")
	}
}
