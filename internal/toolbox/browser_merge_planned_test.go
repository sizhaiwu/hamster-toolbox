package toolbox

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func checkMergeContents(t *testing.T, path, want string) {
	t.Helper()
	if b, err := os.ReadFile(path); err != nil || string(b) != want {
		t.Errorf("%s: got %q, %v; want %q", path, b, err, want)
	}
}

func TestBrowserMergeReplaceReclaimsSpace(t *testing.T) {
	for _, move := range []bool{false, true} {
		root := t.TempDir()
		src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
		names := []string{"a", "sub/b", "verified"}
		for _, name := range names {
			file(t, filepath.Join(src, name), []byte("incoming"))
			file(t, filepath.Join(dst, name), []byte("original"))
		}
		legacy := filepath.Join(root, ".toolbox-replaced-123", "previous")
		file(t, legacy, []byte("unrelated"))
		rows, err := BrowserMergeConflicts(t.Context(), src, dst, 10)
		if err != nil || len(rows) != len(names) {
			t.Fatal(rows, err)
		}
		var choices []BrowserMergeDecision
		for _, row := range rows {
			choices = append(choices, BrowserMergeDecision{row, "replace"})
		}
		var peak int64
		ctx := WithBrowserSpaceCheck(t.Context(), func(n, _ int64) error { peak = n; return nil })
		result, err := BrowserMergePlanned(ctx, src, dst, move, choices, nil)
		if err != nil || peak != 8 || result.Replaced != 3 || result.Backup != "" || result.Copied != 3 {
			t.Fatal(result, peak, err)
		}
		for _, name := range names {
			checkMergeContents(t, filepath.Join(dst, name), "incoming")
		}
		if _, err := os.Stat(src); os.IsNotExist(err) != move {
			t.Fatal("unexpected source state", err)
		}
		for _, dir := range []string{dst, filepath.Join(dst, "sub"), root} {
			left, _ := filepath.Glob(filepath.Join(dir, ".toolbox-*"))
			if len(left) > 0 && (dir != root || len(left) != 1 || left[0] != filepath.Dir(legacy)) {
				t.Fatal("stage left over", left)
			}
		}
		checkMergeContents(t, legacy, "unrelated")
	}
}

func TestBrowserMergeReplaceInterruptedRetainsOriginal(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
	file(t, src, []byte("incoming"))
	file(t, dst, []byte("previous"))
	rows, err := BrowserMergeConflicts(t.Context(), src, dst, 1)
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result, err := BrowserMergePlanned(ctx, src, dst, true, []BrowserMergeDecision{{rows[0], "replace"}}, func(done, total int64) {
		if done == total && done > 0 {
			if got, _ := os.ReadFile(dst); string(got) == "incoming" {
				cancel()
			}
		}
	})
	if err == nil || result.Backup == "" || result.Replaced != 0 {
		t.Fatal(result, err)
	}
	checkMergeContents(t, filepath.Join(result.Backup, filepath.Base(dst)), "previous")
	checkMergeContents(t, src, "incoming")
	checkMergeContents(t, dst, "incoming")
}

func TestBrowserMergePlannedNestedChoices(t *testing.T) {
	for _, move := range []bool{false, true} {
		t.Run(map[bool]string{true: "move", false: "copy"}[move], func(t *testing.T) {
			root := t.TempDir()
			src, dst := filepath.Join(root, "input"), filepath.Join(root, "out")
			for _, name := range []string{"sub/replace.txt", "sub/skip.txt", "sub/keep.txt", "sub/keep (2).txt", "sub/type/deeper/new.txt", "added.txt", "other", "skipped/child"} {
				file(t, filepath.Join(src, name), []byte("incoming"))
			}
			for _, name := range []string{"sub/replace.txt", "sub/skip.txt", "sub/keep.txt", "sub/type", "other/keep", "skipped"} {
				file(t, filepath.Join(dst, name), []byte("old"))
			}
			var report BrowserMoveReport
			ctx := WithBrowserMoveReport(t.Context(), &report)
			policies := map[string]string{"sub/replace.txt": "overwrite", "sub/skip.txt": "skip", "sub/keep.txt": "rename", "sub/type": "rename", "other": "rename", "skipped": "skip"}
			rows, err := BrowserMergeConflicts(ctx, src, dst, len(policies))
			if err != nil || len(rows) != len(policies) {
				t.Fatal(rows, err)
			}
			var choices []BrowserMergeDecision
			for _, row := range rows {
				if policies[row.Rel] == "" || row.Same || row.Modified.IsZero() || row.ExistingModified.IsZero() {
					t.Fatal(row)
				}
				if row.Rel == "sub/replace.txt" && (row.Size != 8 || row.ExistingSize != 3) {
					t.Fatal(row)
				}
				if row.Dir != (row.Rel == "sub/type" || row.Rel == "skipped") || row.ExistingDir != (row.Rel == "other") {
					t.Fatal(row)
				}
				choices = append(choices, BrowserMergeDecision{row, policies[row.Rel]})
			}
			result, err := BrowserMergePlanned(ctx, src, dst, move, choices, nil)
			if err != nil || result.Copied != 6 || result.Skipped != 2 || result.Backup == "" || result.Target != "" || len(report.Skipped) != 2 {
				t.Fatal(result, report, err)
			}
			checkMergeContents(t, filepath.Join(result.Backup, "sub/replace.txt"), "old")
			for _, name := range []string{"sub/replace.txt", "sub/keep (2).txt", "sub/keep (3).txt", "sub/type (2)/deeper/new.txt", "added.txt", "other (2)"} {
				checkMergeContents(t, filepath.Join(dst, name), "incoming")
			}
			for _, name := range []string{"sub/skip.txt", "sub/keep.txt", "sub/type", "other/keep", "skipped"} {
				checkMergeContents(t, filepath.Join(dst, name), "old")
			}
			for _, name := range []string{"sub/skip.txt", "skipped/child"} {
				checkMergeContents(t, filepath.Join(src, name), "incoming")
			}
			for _, name := range []string{"sub/type", "other", "added.txt", "sub/replace.txt", "sub/keep.txt"} {
				if _, e := os.Stat(filepath.Join(src, name)); move != os.IsNotExist(e) {
					t.Fatal(name, move, e)
				}
			}
			backupSteps, fileSteps := 0, 0
			for _, step := range result.Changes {
				if step.Backup != "" {
					backupSteps++
				}
				if step.Source != "" {
					fileSteps++
				}
			}
			if backupSteps != 1 || fileSteps != 6 {
				t.Fatalf("missing undo details: %+v", result.Changes)
			}
		})
	}
}

func TestBrowserMergePlannedRejectsStaleOrIncompleteBeforeWriting(t *testing.T) {
	for _, kind := range []string{"missing", "duplicate", "target", "source", "unexpected", "unknown-policy", "forged", "wrong-path", "type"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			src, dst := filepath.Join(root, "src"), filepath.Join(root, "dst")
			file(t, filepath.Join(src, "a.txt"), []byte("must stay"))
			in, out := filepath.Join(src, "z"), filepath.Join(dst, "z")
			file(t, in, []byte("new"))
			if kind == "type" {
				file(t, filepath.Join(out, "old"), []byte("old"))
			} else {
				file(t, out, []byte("old"))
			}
			rows, err := BrowserMergeConflicts(t.Context(), src, dst, 1)
			if err != nil || len(rows) != 1 {
				t.Fatal(rows, err)
			}
			choices := []BrowserMergeDecision{{rows[0], "overwrite"}}
			switch kind {
			case "missing":
				choices = nil
			case "duplicate":
				choices = append(choices, choices[0])
			case "source":
				file(t, in, []byte("modified"))
			case "target":
				if err := os.Rename(out, out+".old"); err != nil {
					t.Fatal(err)
				}
				file(t, out, []byte("old"))
				if err := os.Chtimes(out, rows[0].ExistingModified, rows[0].ExistingModified); err != nil {
					t.Fatal(err)
				}
			case "unexpected":
				file(t, filepath.Join(src, "zz"), []byte("unexpected"))
				file(t, filepath.Join(dst, "zz"), []byte("new target"))
			case "unknown-policy":
				choices[0].Policy = "anything"
			case "forged":
				b, _ := json.Marshal(choices)
				choices = nil
				if err := json.Unmarshal(b, &choices); err != nil {
					t.Fatal(err)
				}
			case "wrong-path":
				choices[0].Conflict.Rel = "../z"
			}
			result, err := BrowserMergePlanned(t.Context(), src, dst, true, choices, nil)
			if err == nil || len(result.Changes) != 0 || result.Backup != "" {
				t.Fatal(result, err)
			}
			checkMergeContents(t, filepath.Join(src, "a.txt"), "must stay")
			if _, e := os.Lstat(filepath.Join(dst, "a.txt")); !os.IsNotExist(e) {
				t.Fatal("partial write before validation", e)
			}
			if kind == "type" {
				out = filepath.Join(out, "old")
			}
			checkMergeContents(t, out, "old")
		})
	}
}

func TestBrowserMergePlannedTopLevel(t *testing.T) {
	src := filepath.Join(t.TempDir(), "source")
	file(t, filepath.Join(src, "a"), []byte("a"))
	dst := filepath.Join(filepath.Dir(src), "destination")
	if rows, err := BrowserMergeConflicts(t.Context(), src, dst, 0); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
	file(t, filepath.Join(dst, "b"), []byte("b"))
	if r, err := BrowserMergePlanned(t.Context(), src, dst, false, nil, nil); err != nil || r.Copied != 1 {
		t.Fatal(r, err)
	}
	if rows, err := BrowserMergeConflicts(t.Context(), src, dst, 0); err == nil || len(rows) != 0 {
		t.Fatal("returned a partial preview", rows, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := BrowserMergeConflicts(ctx, src, dst, 1); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	rows, err := BrowserMergeConflicts(t.Context(), src, src, 1)
	if err != nil || len(rows) != 1 || rows[0].Rel != "." || !rows[0].Same || !rows[0].Dir {
		t.Fatal(rows, err)
	}
	for _, policy := range []string{"overwrite", "skip", "rename"} {
		r, err := BrowserMergePlanned(t.Context(), src, src, false, []BrowserMergeDecision{{rows[0], policy}}, nil)
		if (policy == "overwrite") != (err != nil) || policy == "skip" && r.Skipped != 1 {
			t.Fatal(policy, r, err)
		}
		if policy == "rename" {
			checkMergeContents(t, filepath.Join(r.Target, "a"), "a")
		}
	}
}

func TestBrowserMergePlannedRechecksAtPublication(t *testing.T) {
	for _, existing := range []bool{true, false} {
		src, dst := filepath.Join(t.TempDir(), "input"), filepath.Join(t.TempDir(), "out")
		in, out := filepath.Join(src, "file"), filepath.Join(dst, "file")
		file(t, in, []byte("incoming"))
		file(t, filepath.Join(dst, "unrelated"), []byte("keep"))
		if existing {
			file(t, out, []byte("original"))
		}
		rows, err := BrowserMergeConflicts(t.Context(), src, dst, 1)
		if err != nil {
			t.Fatal(err)
		}
		var choices []BrowserMergeDecision
		for _, row := range rows {
			choices = append(choices, BrowserMergeDecision{row, "overwrite"})
		}
		changed := false
		r, err := BrowserMergePlanned(t.Context(), src, dst, true, choices, func(done, total int64) {
			if !changed && done > 0 {
				changed = true
				file(t, out, []byte("unexpected content"))
			}
		})
		if !changed || err == nil || r.Backup != "" {
			t.Fatal(existing, changed, r, err)
		}
		checkMergeContents(t, out, "unexpected content")
		checkMergeContents(t, in, "incoming")
	}
}

func TestBrowserMergePlannedRootFile(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "input.txt"), filepath.Join(root, "out.txt")
	file(t, src, []byte("source"))
	file(t, dst, []byte("previous"))
	rows, err := BrowserMergeConflicts(t.Context(), src, dst, 1)
	if err != nil || len(rows) != 1 || rows[0].Rel != "." || rows[0].Same || rows[0].Dir {
		t.Fatal(rows, err)
	}
	if _, err := BrowserMergePlanned(t.Context(), src, dst, true, nil, nil); err == nil {
		t.Fatal("no decision authorized a replacement")
	}
	r, err := BrowserMergePlanned(t.Context(), src, dst, true, []BrowserMergeDecision{{rows[0], "overwrite"}}, nil)
	if err != nil || len(r.Changes) != 1 || r.Changes[0].Backup == "" || r.Target != "" {
		t.Fatal(r, err)
	}
	checkMergeContents(t, r.Changes[0].Backup, "previous")
	checkMergeContents(t, dst, "source")
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatal(err)
	}
}

func TestBrowserMergePlannedKeepBothLeavesSiblingNamesFree(t *testing.T) {
	for _, move := range []bool{false, true} {
		root := t.TempDir()
		src, dst := filepath.Join(root, "from"), filepath.Join(root, "to")
		for _, name := range []string{"a.txt", "a (2).txt"} {
			file(t, filepath.Join(src, name), []byte(name))
		}
		file(t, filepath.Join(dst, "a.txt"), []byte("original"))
		in, out := filepath.Join(src, "a.txt"), filepath.Join(dst, "a.txt")
		rows, err := BrowserMergeConflicts(t.Context(), in, out, 1)
		if err != nil || len(rows) != 1 {
			t.Fatal(rows, err)
		}
		r, err := BrowserMergePlanned(t.Context(), in, out, move, []BrowserMergeDecision{{rows[0], "rename"}}, nil)
		if err != nil || filepath.Base(r.Target) != "a (3).txt" {
			t.Fatal(move, r, err)
		}
		checkMergeContents(t, out, "original")
		checkMergeContents(t, r.Target, "a.txt")
		checkMergeContents(t, filepath.Join(src, "a (2).txt"), "a (2).txt")
		if _, err := os.Lstat(filepath.Join(dst, "a (2).txt")); !os.IsNotExist(err) {
			t.Fatal("a later transfer lost its destination", err)
		}
	}
}

func TestBrowserMergePlannedSameFileAndLinks(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "input"), filepath.Join(root, "out")
	file(t, src, []byte("source"))
	if err := os.Link(src, dst); err != nil {
		t.Skip(err)
	}
	rows, err := BrowserMergeConflicts(t.Context(), src, dst, 1)
	if err != nil || len(rows) != 1 || !rows[0].Same {
		t.Fatal(rows, err)
	}
	rows[0].Same = false // public comparison fields are not an authorization
	if _, err := BrowserMergePlanned(t.Context(), src, dst, true, []BrowserMergeDecision{{rows[0], "overwrite"}}, nil); err == nil {
		t.Fatal("overwriting the same object must be refused")
	}
	checkMergeContents(t, src, "source")
	link := filepath.Join(root, "link")
	if err := os.Symlink(src, link); err == nil {
		if _, err := BrowserMergeConflicts(t.Context(), src, link, 1); err == nil {
			t.Fatal("link accepted")
		}
	}
}
