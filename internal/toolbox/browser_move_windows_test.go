//go:build windows

package toolbox

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestCopyEntryInfoRefreshesListedWindowsDirectory(t *testing.T) {
	dir := moveFixtureRoot(t)
	listed, err := os.Lstat(dir)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate an out-of-date timestamp from the parent directory index.
	changed := listed.ModTime().Add(-time.Hour)
	if err := os.Chtimes(dir, changed, changed); err != nil {
		t.Fatal(err)
	}
	current, err := copyEntryInfo(dir, fs.FileInfoToDirEntry(listed))
	if err != nil || !current.ModTime().Equal(changed) {
		t.Fatalf("snapshot used stale directory metadata: %v (%v)", current, err)
	}
}

func markMoveReadOnly(t *testing.T, path string) {
	t.Helper()
	if err := os.Chmod(path, 0400); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(path, 0600) })
	requireMoveReadOnly(t, path)
}

func requireMoveReadOnly(t *testing.T, path string) {
	t.Helper()
	attrs, err := windows.GetFileAttributes(windows.StringToUTF16Ptr(path))
	if err != nil || attrs&windows.FILE_ATTRIBUTE_READONLY == 0 {
		t.Fatalf("expected read-only attribute on %s, got %#x (%v)", path, attrs, err)
	}
}

func TestBrowserMoveReadOnlyTree(t *testing.T) {
	for _, mode := range []string{"rename", "copy-cleanup", "merge"} {
		t.Run(mode, func(t *testing.T) {
			root := moveFixtureRoot(t)
			src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
			item := filepath.Join("nested", "item.txt")
			writeMovedSource(t, filepath.Join(src, item), "verified")
			writeMovedSource(t, filepath.Join(src, "ordinary.txt"), "ordinary")
			for _, rel := range []string{item, "nested", "."} {
				markMoveReadOnly(t, filepath.Join(src, rel))
			}

			progress := func(int64, int64) {}
			var err error
			switch mode {
			case "rename":
				err = BrowserMove(src, dst)
			case "copy-cleanup":
				err = BrowserCopy(t.Context(), src, dst, true, progress)
			case "merge":
				writeMovedSource(t, filepath.Join(dst, "existing.txt"), "keep")
				_, err = BrowserMerge(t.Context(), src, dst, true, "skip", progress)
				requireMovedSource(t, filepath.Join(dst, "existing.txt"), "keep")
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err := os.Lstat(src); !os.IsNotExist(err) {
				t.Fatalf("source tree not removed: %v", err)
			}
			requireMovedSource(t, filepath.Join(dst, item), "verified")
			requireMovedSource(t, filepath.Join(dst, "ordinary.txt"), "ordinary")
			requireMoveReadOnly(t, filepath.Join(dst, item))
		})
	}
}

func TestMoveReadOnlyStillRequiresDeleteAccess(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "sample")
	writeMovedSource(t, src, "keep")
	markMoveReadOnly(t, src)
	id, err := snapshotFileIdentity(src)
	if err != nil {
		t.Fatal(err)
	}
	// Use the target handle's access mask to withhold DELETE.
	f, err := openMoveItem(src, id, false, false)
	if err != nil {
		t.Fatal(err)
	}
	err = removeMoveItem(context.Background(), f, nil, false)
	f.Close()
	if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		t.Fatalf("expected access denied, got %v", err)
	}
	requireMovedSource(t, src, "keep")
	requireMoveReadOnly(t, src)
}

func TestCleanupMovedReadOnlyFileRespectsSharing(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "sample")
	writeMovedSource(t, src, "verified")
	markMoveReadOnly(t, src)
	dst, snapshots := publishMoveFixture(t, src)
	reader, err := windows.CreateFile(windows.StringToUTF16Ptr(src), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	err = cleanupMovedSource(t.Context(), src, dst, snapshots)
	windows.CloseHandle(reader)
	if !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		t.Fatalf("expected sharing violation, got %v", err)
	}
	requireMovedSource(t, src, "verified")
	requireMovedSource(t, dst, "verified")
	requireMoveReadOnly(t, src)
}

func TestCleanupMovedReadOnlyDirectoryPreservesNewFile(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "source")
	if err := os.Mkdir(src, 0700); err != nil {
		t.Fatal(err)
	}
	markMoveReadOnly(t, src)
	dst, snapshots := publishMoveFixture(t, src)
	added := filepath.Join(src, "new.txt")
	writeMovedSource(t, added, "not copied")
	if err := cleanupMovedSource(t.Context(), src, dst, snapshots); !errors.Is(err, windows.ERROR_DIR_NOT_EMPTY) {
		t.Fatalf("expected nonempty directory, got %v", err)
	}
	requireMovedSource(t, added, "not copied")
	requireMoveReadOnly(t, src)
}

func TestCleanupMovedSourceRejectsOpenWriter(t *testing.T) {
	for _, side := range []string{"source", "target"} {
		t.Run(side, func(t *testing.T) {
			src := filepath.Join(moveFixtureRoot(t), "sample")
			writeMovedSource(t, src, "verified")
			dst, snapshots := publishMoveFixture(t, src)
			path := src
			if side == "target" {
				path = dst
			}
			writer, err := os.OpenFile(path, os.O_WRONLY, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer writer.Close()
			if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err == nil {
				t.Fatal("accepted a file that could still be written")
			}
			requireMovedSource(t, src, "verified")
			requireMovedSource(t, dst, "verified")
		})
	}
}

func TestMoveHandlesKeepCheckedNamesAndBytes(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "sample")
	writeMovedSource(t, src, "verified")
	dst, snapshots := publishMoveFixture(t, src)
	item := snapshots[0]
	for _, path := range []string{src, dst} {
		id := item.identity
		if path == dst {
			id = item.proof.targetID
		}
		handle, err := openMoveItem(path, id, false, path == src)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(path, path+".other"); err == nil {
			t.Error("rename allowed during verification")
		}
		if w, err := os.OpenFile(path, os.O_WRONLY, 0); err == nil {
			w.Close()
			t.Error("new writer allowed during verification")
		}
		if err := handle.Close(); err != nil {
			t.Fatal(err)
		}
		requireMovedSource(t, path, "verified")
	}
	if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err != nil {
		t.Fatal(err)
	}
	requireMovedSource(t, dst, "verified")
}
