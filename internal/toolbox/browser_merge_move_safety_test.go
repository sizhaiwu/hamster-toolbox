package toolbox

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBrowserMergeMoveChecksPublishedCopyBeforeCleanup(t *testing.T) {
	const original, copied, edited = "old!", "data", "edit"
	for _, change := range []string{"none", "move-target", "replace-target", "edit-target", "edit-source"} {
		t.Run(change, func(t *testing.T) {
			root := t.TempDir()
			src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
			rel := filepath.Join("sub", "sample.txt")
			in, out := filepath.Join(src, rel), filepath.Join(dst, rel)
			aside := filepath.Join(root, "published.txt")
			file(t, in, []byte(copied))
			file(t, out, []byte(original))

			// A replacement has the same bytes but another identity. An edit
			// keeps the identity. Both keep the original size and mtime.
			rewrite := func(path string, replace bool) {
				t.Helper()
				before, err := os.Stat(path)
				if err != nil {
					t.Fatal(err)
				}
				beforeID, err := snapshotFileIdentity(path)
				if err != nil {
					t.Fatal(err)
				}
				value := edited
				if replace {
					if err := os.Rename(path, aside); err != nil {
						t.Fatal(err)
					}
					value = copied
				}
				if err := os.WriteFile(path, []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(path, before.ModTime(), before.ModTime()); err != nil {
					t.Fatal(err)
				}
				after, err := os.Stat(path)
				if err != nil || after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) {
					t.Fatalf("unexpected fixture metadata for %s: %v", path, err)
				}
				if id, err := snapshotFileIdentity(path); err != nil || sameFileIdentity(beforeID, id) == replace {
					t.Fatalf("unexpected fixture identity for %s: %v", path, err)
				}
			}

			published := false
			result, err := BrowserMerge(context.Background(), src, dst, true, "overwrite", func(done, total int64) {
				// Staging also reports 100%. Only act after the new bytes
				// have actually replaced the old destination.
				if published || done != total {
					return
				}
				if data, e := os.ReadFile(out); e != nil || string(data) != copied {
					return
				}
				published = true
				switch change {
				case "move-target":
					if e := os.Rename(out, aside); e != nil {
						t.Fatal(e)
					}
				case "replace-target":
					rewrite(out, true)
				case "edit-target":
					rewrite(out, false)
				case "edit-source":
					rewrite(in, false)
				}
			})
			if !published || result.Backup == "" {
				t.Fatalf("overwrite did not reach publication: %+v, %v", result, err)
			}
			check := func(path, want string) {
				t.Helper()
				if got, err := os.ReadFile(path); err != nil || string(got) != want {
					t.Errorf("%s: got %q, %v, want %q", path, got, err, want)
				}
			}
			check(filepath.Join(result.Backup, rel), original)
			if change == "none" {
				if err != nil || result.Copied != 1 {
					t.Fatalf("normal move: %+v, %v", result, err)
				}
				check(out, copied)
				if _, e := os.Stat(src); !os.IsNotExist(e) {
					t.Errorf("source tree still present: %v", e)
				}
				return
			}
			if err == nil {
				t.Error("move succeeded after a change during publication")
			}
			if change == "edit-source" {
				check(in, edited)
			} else {
				check(in, copied)
			}
			switch change {
			case "move-target":
				check(aside, copied)
				if _, e := os.Stat(out); !os.IsNotExist(e) {
					t.Errorf("moved destination unexpectedly recreated: %v", e)
				}
			case "edit-target":
				check(out, edited)
			default:
				check(out, copied)
			}
		})
	}
}

func TestBrowserMergeMoveRetainedSourceChildren(t *testing.T) {
	for _, scenario := range []string{"new-after-publication", "skipped-conflict"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
			in, out := filepath.Join(src, "move.txt"), filepath.Join(dst, "move.txt")
			kept, existing := filepath.Join(src, "keep.txt"), filepath.Join(dst, "keep.txt")
			file(t, in, []byte("moving"))
			file(t, existing, []byte("original"))
			skipped := scenario == "skipped-conflict"
			if skipped {
				file(t, kept, []byte("keep"))
			}

			added := false
			result, err := BrowserMerge(context.Background(), src, dst, true, "skip", func(done, total int64) {
				if skipped || added || done != total {
					return
				}
				if data, e := os.ReadFile(out); e == nil && string(data) == "moving" {
					file(t, kept, []byte("keep"))
					added = true
				}
			})
			if skipped {
				if err != nil || result.Skipped != 1 {
					t.Fatalf("expected a normal skip: %+v, %v", result, err)
				}
				if _, e := os.Stat(in); !os.IsNotExist(e) {
					t.Errorf("non-conflicting file was not moved: %v", e)
				}
			} else if !added || err == nil || result.Skipped != 0 {
				t.Errorf("expected an error after adding a new source file: added=%t, %+v, %v", added, result, err)
			}
			for path, want := range map[string]string{kept: "keep", existing: "original", out: "moving"} {
				if got, e := os.ReadFile(path); e != nil || string(got) != want {
					t.Errorf("%s: got %q, %v, want %q", path, got, e, want)
				}
			}
		})
	}
}
