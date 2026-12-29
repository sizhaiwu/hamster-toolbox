package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestExplorerSearchRevealsSelectedPathAfterSort(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	for i := range 105 {
		dir := filepath.Join(root, fmt.Sprintf("folder-%03d", i))
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "match.txt"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	target := filepath.Join(root, "folder-103", "match.txt")
	w := explorerSettingsRequest(b, "list", map[string]any{
		"Path": root, "Recursive": true, "Search": "match", "Sort": "name",
		"Order": "asc", "PageSize": 50, "RevealPath": target,
	}, true)
	var page struct {
		Entries []browserEntry
		Total   int
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Total != 105 ||
		!slices.ContainsFunc(page.Entries, func(item browserEntry) bool { return item.Path == target }) {
		t.Fatalf("selected search result missing: status %d, total %d", w.Code, page.Total)
	}
}

func TestExplorerSearchPageMatchesCompleteSort(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	for i := 0; i < 184; i++ {
		name := fmt.Sprintf("%s%d.%s", []string{"ab", "xab", "a-b", "aaab"}[i%4], 184-i, []string{"txt", "png", "md"}[i%3])
		path := filepath.Join(root, name)
		if i%7 == 0 {
			err = os.Mkdir(path, 0700)
		} else {
			err = os.WriteFile(path, nil, 0600)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, req := range []browserListRequest{
		{Search: "ab", Sort: "name", Order: "desc", FolderOrder: "first"},
		{Search: "ab similar:on", Sort: "extension", Order: "asc", Relevance: true, FolderOrder: "mixed"},
		{Search: "ab", Sort: "modified", Order: "desc", Relevance: true},
		{Search: "ab", Sort: "type", Order: "asc"},
		{Search: "missing", Sort: "name", Order: "asc"},
	} {
		req.PageSize = 50
		req.Recursive = true
		req.Stream = true
		list := func(all bool, offset int) ([]string, int) {
			req.ShowAll, req.Offset = all, offset
			var progress searchProgress
			hits, err := b.findFiles(context.Background(), root, req, &progress, nil)
			if err != nil {
				t.Fatal(err)
			}
			sortBrowserEntriesWithFolders(hits, req.Sort, req.Order, req.FolderOrder)
			if req.Relevance {
				slices.SortStableFunc(hits, func(a, b browserEntry) int { return b.searchScore - a.searchScore })
			}
			var names []string
			for _, h := range hits {
				names = append(names, h.Name)
			}
			return names, progress.resultTotal
		}
		all, total := list(true, 0)
		if total != len(all) || req.Search == "ab" && total != 138 || req.Search == "ab similar:on" && total != 184 {
			t.Fatal(req.Search, total, len(all))
		}
		for off := 0; off <= 200; off += 50 {
			page, count := list(false, off)
			if count != total || !slices.Equal(page, all[:min(total, off+50)]) {
				t.Fatalf("%s offset %d, got %d of %d, want %d", req.Sort, off, len(page), count, total)
			}
		}
	}
}

func TestExplorerSearchScopedIndexAndPrefetch(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	sub := filepath.Join(root, "sub")
	if err = os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	add := func(name string) {
		if err := os.WriteFile(filepath.Join(sub, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	add("first.txt")
	ctx := context.Background()
	s := &b.search
	s.load(b.dataDir)
	if err = os.MkdirAll(s.dir, 0700); err != nil {
		t.Fatal(err)
	}
	s.config.Roots = []string{root}
	s.build(ctx, []string{root}, []string{sub}, nil, true)
	defer func() { s.mu.Lock(); defer s.mu.Unlock(); s.pending.Stop() }()
	check := func(force bool, want, fromIndex int) {
		p := &searchProgress{}
		hits, e := b.findFiles(ctx, root, browserListRequest{Search: "*.txt", Recursive: true, Stream: true, Force: force}, p, nil)
		if e != nil || len(hits) != want || p.Indexed != fromIndex {
			t.Fatalf("hits=%d indexed=%d err=%v", len(hits), p.Indexed, e)
		}
	}
	check(false, 1, 1)
	s.build(ctx, []string{root}, nil, nil, true)
	check(false, 1, 2)
	add("second.txt")
	check(true, 2, 0)
	check(false, 2, 0)
	// A cancelled consumer must not cancel another pane or leak its filters.
	dir, _ := readSearchDir(ctx, sub, nil, searchReadOptions{})
	key := searchReadKey{sub, false, s.generation}
	pending := &searchRead{key: key, done: make(chan struct{}), dir: dir, users: 1, cancel: func() {}}
	s.mu.Lock()
	s.reads = map[searchReadKey]*searchRead{key: pending}
	s.mu.Unlock()
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = s.awaitRead(canceled, pending); err != context.Canceled {
		t.Fatal(err)
	}
	again := s.startRead(sub, false)
	if again != pending {
		t.Fatal("did not reuse in-flight read")
	}
	close(pending.done)
	s.mu.Lock()
	delete(s.reads, key)
	s.mu.Unlock()
	if d, e := s.awaitRead(ctx, again); e != nil || d != dir {
		t.Fatal(e)
	}
}
