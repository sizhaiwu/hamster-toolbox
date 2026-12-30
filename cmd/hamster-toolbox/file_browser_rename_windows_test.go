package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestBatchRenameSharingViolation(t *testing.T) {
	for _, release := range []bool{true, false} {
		b, _ := newFileBrowser(t.TempDir(), "owner")
		dir := t.TempDir()
		var items []renameItem
		for _, name := range []string{"a.mp4", "b.mp4"} {
			p := filepath.Join(dir, name)
			if err := os.WriteFile(p, []byte(name), 0600); err != nil {
				t.Fatal(err)
			}
			items = append(items, renameItem{Path: p, Version: shortcutTestReference(t, b, p)})
		}
		reader, err := windows.CreateFile(windows.StringToUTF16Ptr(items[1].Path), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if release {
			// A busy thumbnail worker can outlast the old 1.24 s retry budget.
			time.AfterFunc(1700*time.Millisecond, func() { windows.CloseHandle(reader) })
		}
		w := explorerSettingsRequest(b, "rename-batch", map[string]any{"Name": "video", "Items": items}, true)
		if !release {
			windows.CloseHandle(reader)
		}
		var reply struct {
			Changed               int
			PartialError, History string
			Paths                 []string
		}
		want := 1
		if release {
			want = 2
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply.History == "" || reply.Changed != want || (reply.PartialError == "") != release || len(reply.Paths) != 2 {
			t.Fatalf("temporary lock %v: %d %s", release, w.Code, w.Body.String())
		}
		if !release && reply.Paths[1] != items[1].Path {
			t.Fatal("lost unchanged item")
		}
		checkHistoryBatch(t, b, []string{reply.History}, false, 1)
		for _, item := range items {
			if data, err := os.ReadFile(item.Path); err != nil || string(data) != filepath.Base(item.Path) {
				t.Fatalf("undo %s: %v", item.Path, err)
			}
		}
	}
}

func TestRenameBusyCancellation(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "busy.mp4"), filepath.Join(dir, "new.mp4")
	if err := os.WriteFile(src, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	ref, err := b.propertyReference(shortcutTestReference(t, b, src))
	if err != nil {
		t.Fatal(err)
	}
	reader, err := windows.CreateFile(windows.StringToUTF16Ptr(src), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(reader)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	if err := renameBrowserItem(ctx, ref, src, dst); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected cancellation while waiting for reader, got %v", err)
	}
	if data, err := os.ReadFile(src); err != nil || string(data) != "original" {
		t.Fatalf("source changed: %q %v", data, err)
	}
	if _, err := os.Lstat(dst); !os.IsNotExist(err) {
		t.Fatalf("unexpected destination: %v", err)
	}
}
