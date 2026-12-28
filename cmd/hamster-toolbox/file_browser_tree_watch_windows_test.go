package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestDirectoryWatchNestedGrowth(t *testing.T) {
	root := t.TempDir()
	var refs []*toolbox.BrowserItemRef
	for _, name := range []string{"untouched", "资料"} {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Join(p, "nested"), 0700); err != nil {
			t.Fatal(err)
		}
		ref, err := toolbox.CaptureBrowserItem(p)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, ref)
	}
	target := filepath.Join(root, "资料", "nested", "part.tmp")
	if err := os.WriteFile(target, []byte{1}, 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "/api/directory-watch", nil)
	done := make(chan directoryWatchResponse, 1)
	go func() {
		done <- waitForDirectoryChange(req, root, strconv.FormatInt(info.ModTime().UnixNano(), 10), refs...)
	}()
	tick := time.NewTicker(90 * time.Millisecond)
	defer tick.Stop()
	n := 0
	for {
		select {
		case result := <-done:
			if result.Dirty != 2 || result.Unavailable || result.Changed || n < 2 {
				t.Fatalf("writes=%d result=%+v", n, result)
			}
			return
		case <-tick.C:
			n++
			if err := os.WriteFile(target, make([]byte, n*4096), 0600); err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("continuous writes starved size updates")
		}
	}
}

func TestExplorerSearchNativeDirectory(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "目录"), 0700); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 700; i++ {
		if err := os.WriteFile(filepath.Join(root, "测试"+strconv.Itoa(i)+".jpg"), []byte{1, 2}, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, dirs := range []bool{false, true} {
		expected, e := readSearchDir(t.Context(), root, nil, searchReadOptions{foldersOnly: dirs, listed: map[string]os.FileInfo{}})
		if e != nil {
			t.Fatal(e)
		}
		actual, e := readSearchDir(t.Context(), root, nil, searchReadOptions{foldersOnly: dirs})
		if e != nil || len(actual.Entries) != len(expected.Entries) || actual.omittedFiles != expected.omittedFiles {
			t.Fatal("native count", e)
		}
		for i, x := range expected.Entries {
			if actual.Entries[i] != x {
				t.Fatalf("entry %d: %+v vs %+v", i, x, actual.Entries[i])
			}
		}
	}
}
