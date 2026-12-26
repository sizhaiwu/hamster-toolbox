package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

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
