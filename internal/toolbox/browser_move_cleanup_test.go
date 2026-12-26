package toolbox

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBrowserMovePhaseControl(t *testing.T) {
	for _, phase := range []string{"copy", "verify", "cleanup"} {
		for _, action := range []string{"resume", "cancel", "edit", "replace"} {
			t.Run(phase+"/"+action, func(t *testing.T) {
				root := moveFixtureRoot(t)
				src, dst := filepath.Join(root, "source"), filepath.Join(root, "dest")
				data := bytes.Repeat([]byte("123456789"), 250000)
				if err := os.WriteFile(src, data, 0600); err != nil {
					t.Fatal(err)
				}
				ctrl := new(BrowserTransferControl)
				defer ctrl.Cancel()
				paused, result := make(chan struct{}), make(chan error, 1)
				last := map[string]int64{}
				totals := map[string]int64{"copy": int64(len(data)), "verify": int64(len(data)), "cleanup": 2*int64(len(data)) + 1}
				check := func(stage string, done, total int64) {
					if done < last[stage] || done > total || total != totals[stage] {
						t.Errorf("bad %s progress %d -> %d/%d", stage, last[stage], done, total)
					}
					if stage == phase && last[stage] == 0 && done > 0 && done < total {
						ctrl.Pause(true)
						close(paused)
					}
					last[stage] = done
				}
				ctx := WithBrowserTransferPhase(ctrl.Context(t.Context()), check)
				go func() {
					result <- BrowserCopy(ctx, src, dst, true, func(n, total int64) { check("copy", n, total) })
				}()
				select {
				case <-paused:
				case err := <-result:
					t.Fatalf("finished before pause: %v", err)
				case <-time.After(10 * time.Second):
					t.Fatal("pause unreachable")
				}
				select {
				case err := <-result:
					t.Fatalf("pause ignored: %v", err)
				case <-time.After(50 * time.Millisecond):
				}
				target := dst
				if phase != "cleanup" {
					paths, err := filepath.Glob(filepath.Join(root, ".toolbox-copy-*", "resource"))
					if err != nil || len(paths) != 1 {
						t.Fatalf("stage %v: %v", paths, err)
					}
					target = paths[0]
				}
				// On Windows renaming is rejected if a paused worker still owns
				// a handle. Both paths must also be rechecked upon resumption.
				for _, path := range []string{src, target} {
					if err := os.Rename(path, path+".aside"); err != nil {
						t.Fatal(err)
					}
					if action == "replace" && path == target {
						// A byte-for-byte replacement still has the wrong identity.
						v, err := os.ReadFile(path + ".aside")
						if err != nil {
							t.Fatal(err)
						}
						if err := os.WriteFile(path, v, 0600); err != nil {
							t.Fatal(err)
						}
						continue
					}
					if err := os.Rename(path+".aside", path); err != nil {
						t.Fatal(err)
					}
					if action == "edit" {
						// Change both prefixes identically, keeping sizes and times.
						// Neither comparing bytes alone nor trusting the previously
						// verified prefix is enough to catch this.
						st, err := os.Stat(path)
						if err != nil {
							t.Fatal(err)
						}
						f, err := os.OpenFile(path, os.O_WRONLY, 0)
						if err != nil {
							t.Fatal(err)
						}
						_, err = f.Write([]byte("!"))
						if closeErr := f.Close(); err != nil || closeErr != nil {
							t.Fatalf("edit: %v %v", err, closeErr)
						}
						if err := os.Chtimes(path, st.ModTime(), st.ModTime()); err != nil {
							t.Fatal(err)
						}
					}
				}
				if action == "cancel" {
					ctrl.Cancel()
				} else {
					ctrl.Pause(false)
				}
				var err error
				select {
				case err = <-result:
				case <-time.After(10 * time.Second):
					t.Fatal("request did not finish")
				}
				if action == "resume" {
					if err != nil || last["cleanup"] != totals["cleanup"] || last["verify"] != totals["verify"] {
						t.Fatalf("resume %v, progress %v", err, last)
					}
					if _, err := os.Stat(src); !os.IsNotExist(err) {
						t.Fatal("source still present")
					}
				} else {
					if err == nil || action == "cancel" && !errors.Is(err, context.Canceled) {
						t.Fatalf("move should have stopped: %v", err)
					}
					if action == "edit" {
						data[0] = '!'
					}
					if got, err := os.ReadFile(src); err != nil || !bytes.Equal(got, data) {
						t.Fatal("original not retained intact")
					}
				}
				got, err := os.ReadFile(dst)
				if phase == "cleanup" || action == "resume" {
					if err != nil || !bytes.Equal(got, data) {
						t.Fatalf("published copy missing or modified: %v", err)
					}
				} else if !os.IsNotExist(err) {
					t.Fatal("unverified copy published")
				}
			})
		}
	}
}

func TestMoveCleanupReportsCancelledTree(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "tree")
	writeMovedSource(t, filepath.Join(src, "a"), "a")
	writeMovedSource(t, filepath.Join(src, "b"), "b")
	dst, snapshots := publishMoveFixture(t, src)
	ctrl := new(BrowserTransferControl)
	defer ctrl.Cancel()
	var report BrowserMoveReport
	ctx := WithBrowserMoveReport(ctrl.Context(t.Context()), &report)
	ctx = WithBrowserTransferPhase(ctx, func(phase string, done, total int64) {
		if phase != "cleanup" || total != 7 {
			t.Errorf("unexpected %s %d/%d", phase, done, total)
		}
		if done == 3 {
			ctrl.Cancel()
		}
	})
	if err := cleanupMovedSource(ctx, src, dst, snapshots); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	if len(report.Removed) != 1 || report.Removed[0].Source != filepath.Join(src, "b") || len(report.Pending) != 1 || report.Pending[0] != filepath.Join(src, "a") {
		t.Fatalf("incorrect partial report %+v", report)
	}
	requireMovedSource(t, filepath.Join(src, "a"), "a")
	requireMovedSource(t, filepath.Join(dst, "a"), "a")
	requireMovedSource(t, filepath.Join(dst, "b"), "b")
}

// Keep preparation outside the timed region. The two real files are in a
// private temporary directory, deliberately warm in the OS page cache.
func BenchmarkMoveCleanup(b *testing.B) {
	for _, size := range []int{4096, 32 << 20} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			root, err := safePath(b.TempDir())
			if err != nil {
				b.Fatal(err)
			}
			src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
			data := make([]byte, size)
			proof := &moveProof{sum: sha256.Sum256(data)}
			if err := os.WriteFile(dst, data, 0600); err != nil {
				b.Fatal(err)
			}
			proof.targetID, err = snapshotFileIdentity(dst)
			if err != nil {
				b.Fatal(err)
			}
			b.SetBytes(int64(size))
			b.ReportAllocs()
			for b.Loop() {
				b.StopTimer()
				if err := os.WriteFile(src, data, 0600); err != nil {
					b.Fatal(err)
				}
				item := copySnapshot{rel: ".", proof: proof}
				item.info, err = os.Stat(src)
				if err != nil {
					b.Fatal(err)
				}
				item.identity, err = snapshotFileIdentity(src)
				if err != nil {
					b.Fatal(err)
				}
				b.StartTimer()
				if err := cleanupMovedSource(b.Context(), src, dst, []copySnapshot{item}); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// BrowserCopy canonicalizes both paths before the transfer. Windows TEMP
// may contain a short name that differs from the path of the opened handle.
func moveFixtureRoot(t *testing.T) string {
	t.Helper()
	root, err := safePath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

// Create the published copy and its proofs in BrowserCopy's walk order.
// Mutations are made after publication without relying on a timing race.
func publishMoveFixture(t *testing.T, src string) (string, []copySnapshot) {
	t.Helper()
	dst := filepath.Join(filepath.Dir(src), "published")
	var snapshots []copySnapshot
	err := filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		id, err := snapshotFileIdentity(path)
		if err != nil {
			return err
		}
		out := filepath.Join(dst, rel)
		proof := new(moveProof)
		if info.IsDir() {
			if err := os.Mkdir(out, 0700); err != nil {
				return err
			}
		} else {
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			proof.sum = sha256.Sum256(data)
			if err := os.WriteFile(out, data, 0600); err != nil {
				return err
			}
		}
		proof.targetID, err = snapshotFileIdentity(out)
		if err != nil {
			return err
		}
		snapshots = append(snapshots, copySnapshot{rel: rel, info: info, identity: id, proof: proof})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := len(snapshots) - 1; i >= 0; i-- {
		item := snapshots[i]
		stamp := item.info.ModTime()
		if err := os.Chtimes(filepath.Join(dst, item.rel), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	return dst, snapshots
}

func writeMovedSource(t *testing.T, path, value string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
}

func requireMovedSource(t *testing.T, path, want string) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil || string(got) != want {
		t.Fatalf("expected %q at %s, got %q (%v)", want, path, got, err)
	}
}

func TestCleanupMovedSourcePreservesNewFile(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "source")
	writeMovedSource(t, filepath.Join(src, "nested", "old.txt"), "copied")
	dst, snapshots := publishMoveFixture(t, src)
	added := filepath.Join(src, "nested", "new.txt")
	writeMovedSource(t, added, "not copied")
	if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err == nil {
		t.Fatal("cleanup reported success despite a new file")
	}
	requireMovedSource(t, added, "not copied")
	requireMovedSource(t, filepath.Join(dst, "nested", "old.txt"), "copied")
}

func TestCleanupMovedSourcePreservesChangedFile(t *testing.T) {
	for _, tc := range []struct {
		name, value string
		replace     bool
		mtimeDelta  time.Duration
	}{
		{name: "changed size", value: "longer"},
		{name: "changed time", value: "old", mtimeDelta: -time.Hour},
		{name: "in-place edit with same size and time", value: "new"},
		{name: "same size and time replacement", value: "new", replace: true},
		{name: "identical content replacement", value: "old", replace: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := moveFixtureRoot(t)
			src := filepath.Join(root, "source")
			path := filepath.Join(src, "item.txt")
			writeMovedSource(t, path, "old")
			dst, snapshots := publishMoveFixture(t, src)
			file := snapshots[1]
			if tc.replace {
				// Keep the original alive to prevent file ID or inode reuse.
				if err := os.Rename(path, filepath.Join(root, "original")); err != nil {
					t.Fatal(err)
				}
			}
			writeMovedSource(t, path, tc.value)
			stamp := file.info.ModTime().Add(tc.mtimeDelta)
			if err := os.Chtimes(path, stamp, stamp); err != nil {
				t.Fatal(err)
			}
			if tc.replace {
				// The parent timestamp must not give the rename away.
				parentStamp := snapshots[0].info.ModTime()
				if err := os.Chtimes(src, parentStamp, parentStamp); err != nil {
					t.Fatal(err)
				}
			}
			current, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			id, err := snapshotFileIdentity(path)
			if err != nil {
				t.Fatal(err)
			}
			replaced := !sameFileIdentity(id, file.identity)
			if replaced != tc.replace || !current.ModTime().Equal(stamp) {
				t.Fatalf("unexpected fixture: replaced=%v, timestamp=%v", replaced, current.ModTime())
			}
			if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err == nil {
				t.Fatal("cleanup accepted a changed file")
			}
			requireMovedSource(t, path, tc.value)
			requireMovedSource(t, filepath.Join(dst, "item.txt"), "old")
		})
	}
}

func TestCleanupMovedSourceCancelled(t *testing.T) {
	src := filepath.Join(moveFixtureRoot(t), "source")
	path := filepath.Join(src, "item.txt")
	writeMovedSource(t, path, "keep")
	dst, snapshots := publishMoveFixture(t, src)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := cleanupMovedSource(ctx, src, dst, snapshots); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	requireMovedSource(t, path, "keep")
	requireMovedSource(t, filepath.Join(dst, "item.txt"), "keep")
}

func TestCleanupMovedSourceTargetChanged(t *testing.T) {
	for _, tc := range []struct {
		name, value string
		rename      bool
	}{
		{name: "removed", rename: true},
		{name: "replaced", rename: true, value: "old"},
		{name: "modified in place", value: "new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := moveFixtureRoot(t)
			src := filepath.Join(root, "source.txt")
			writeMovedSource(t, src, "old")
			dst, snapshots := publishMoveFixture(t, src)
			if tc.rename {
				if err := os.Rename(dst, filepath.Join(root, "aside")); err != nil {
					t.Fatal(err)
				}
			}
			if tc.value != "" {
				writeMovedSource(t, dst, tc.value)
				stamp := snapshots[0].info.ModTime()
				if err := os.Chtimes(dst, stamp, stamp); err != nil {
					t.Fatal(err)
				}
			}
			if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err == nil {
				t.Fatal("cleanup accepted a missing or changed target")
			}
			requireMovedSource(t, src, "old")
			if tc.value != "" {
				requireMovedSource(t, dst, tc.value)
			}
		})
	}
}

func TestCleanupMovedSourceTargetDirectoryReplaced(t *testing.T) {
	root := moveFixtureRoot(t)
	src := filepath.Join(root, "source")
	if err := os.Mkdir(src, 0700); err != nil {
		t.Fatal(err)
	}
	dst, snapshots := publishMoveFixture(t, src)
	if err := os.Rename(dst, filepath.Join(root, "aside")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dst, 0700); err != nil {
		t.Fatal(err)
	}
	stamp := snapshots[0].info.ModTime()
	if err := os.Chtimes(dst, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err == nil {
		t.Fatal("cleanup accepted a replacement destination directory")
	}
	for _, path := range []string{src, dst} {
		if st, err := os.Stat(path); err != nil || !st.IsDir() {
			t.Fatalf("directory not preserved: %s (%v)", path, err)
		}
	}
}

func TestCleanupMovedSourceUnchanged(t *testing.T) {
	for _, kind := range []string{"file", "empty directory", "tree"} {
		t.Run(kind, func(t *testing.T) {
			src := filepath.Join(moveFixtureRoot(t), "source")
			switch kind {
			case "file":
				writeMovedSource(t, src, "copied")
			case "empty directory":
				if err := os.Mkdir(src, 0700); err != nil {
					t.Fatal(err)
				}
			case "tree":
				writeMovedSource(t, filepath.Join(src, "item.txt"), "copied")
				writeMovedSource(t, filepath.Join(src, "nested", "item.txt"), "also copied")
			}
			dst, snapshots := publishMoveFixture(t, src)
			if err := cleanupMovedSource(t.Context(), src, dst, snapshots); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Lstat(src); !os.IsNotExist(err) {
				t.Fatalf("expected source to be removed, got %v", err)
			}
			switch kind {
			case "file":
				requireMovedSource(t, dst, "copied")
			case "empty directory":
				if entries, err := os.ReadDir(dst); err != nil || len(entries) != 0 {
					t.Fatalf("expected empty published directory, got %v (%v)", entries, err)
				}
			case "tree":
				requireMovedSource(t, filepath.Join(dst, "item.txt"), "copied")
				requireMovedSource(t, filepath.Join(dst, "nested", "item.txt"), "also copied")
			}
		})
	}
}
