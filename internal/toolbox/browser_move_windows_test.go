//go:build windows

package toolbox

import (
	"os"
	"path/filepath"
	"testing"
)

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
