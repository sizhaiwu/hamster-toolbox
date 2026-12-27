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

func TestDirectoryWatchVisibleFolderChange(t *testing.T) {
	root := t.TempDir()
	folder := filepath.Join(root, "output")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	ref, err := toolbox.CaptureBrowserItem(folder)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate extraction finishing before the next watch was armed. The
	// parent stamp is current, only the direct child's snapshot is stale.
	previewWrite(t, filepath.Join(folder, "new.txt"), "data")
	newTime := ref.SnapshotModified().Add(-time.Minute)
	if err := os.Chtimes(folder, newTime, newTime); err != nil {
		t.Fatal(err)
	}
	rootInfo, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	stamp := strconv.FormatInt(rootInfo.ModTime().UnixNano(), 10)
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "/api/directory-watch", nil)
	if got := waitForDirectoryChange(req, root, stamp, ref); !got.Changed || got.Unavailable {
		t.Fatalf("missed an update inside a visible folder: %+v", got)
	}
}

func TestDirectoryWatch(t *testing.T) {
	dir := t.TempDir()
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	stamp := strconv.FormatInt(info.ModTime().UnixNano(), 10)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "/api/directory-watch", nil)
	if got := waitForDirectoryChange(req, dir, "stale"); !got.Changed || got.Unavailable {
		t.Fatalf("lost change between listing and registration: %+v", got)
	}
	result := make(chan directoryWatchResponse, 1)
	go func() { result <- waitForDirectoryChange(req, dir, stamp) }()
	select {
	case got := <-result:
		t.Fatalf("idle directory returned early: %+v", got)
	case <-time.After(80 * time.Millisecond):
	}
	for i := range 10 {
		if err := os.WriteFile(filepath.Join(dir, strconv.Itoa(i)), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if got := <-result; !got.Changed || got.Unavailable {
		t.Fatalf("missing write notification: %+v", got)
	}
	info, err = os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	if got := waitForDirectoryChange(req, dir, strconv.FormatInt(info.ModTime().UnixNano(), 10)); got != (directoryWatchResponse{}) {
		t.Fatalf("cancelled watch: %+v", got)
	}
}
