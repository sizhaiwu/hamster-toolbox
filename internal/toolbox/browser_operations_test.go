package toolbox

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestBrowserOperationsTransferScope(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "From", "Album"), filepath.Join(root, "To", "Album")
	var ops BrowserOperations
	ops.Lock()
	_, finish := ops.AllowEdits(t.Context(), src, dst)
	if ops.TryLock() {
		t.Fatal("exclusive action admitted during transfer")
	}
	ops.LockEdit()
	for _, path := range []string{src, dst, filepath.Dir(src), filepath.Join(dst, "a"), root} {
		if !ops.Conflicts(path) || runtime.GOOS == "windows" && !ops.Conflicts(strings.ToLower(path)) {
			t.Errorf("missed overlapping path %q", path)
		}
	}
	for _, path := range []string{src + "2", dst + ".txt", filepath.Join(root, "To", "elsewhere")} {
		if ops.Conflicts(path) {
			t.Errorf("blocked sibling %q", path)
		}
	}
	ops.UnlockEdit()
	finish()
	ops.Unlock()
	ops.LockEdit()
	if ops.Conflicts(src) || ops.TryLock() {
		t.Fatal("stale reservation or idle check missed an ongoing edit")
	}
	ops.UnlockEdit()
	if !ops.TryLock() {
		t.Fatal("exclusive lock not released")
	}
	ops.Unlock()
}
