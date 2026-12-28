package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestTransferSpacePreflight(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "src"), filepath.Join(root, "dst")
	for _, dir := range []string{src, dst} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for path, content := range map[string]string{"src/a": "12345", "src/b": "678", "dst/a": "original"} {
		if err := os.WriteFile(filepath.Join(root, path), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if transferDiskUsage(dst) == nil || !transferSameVolume(src, dst) {
		t.Skip("no local disk information")
	}
	for _, tt := range []struct {
		policy         string
		required, peak int64
	}{{"overwrite", 8, 5}, {"skip", 3, 3}, {"copy", 8, 8}, {"planned", 3, 3}} {
		t.Run(tt.policy, func(t *testing.T) {
			calls := 0
			ctx := toolbox.WithBrowserSpaceCheck(context.Background(), func(n, largest int64) error {
				calls++
				if n != tt.required || largest != tt.peak {
					t.Fatalf("got %d / %d", n, largest)
				}
				return checkTransferSpace(&browserDiskUsage{Free: 2}, n)
			})
			var err error
			switch tt.policy {
			case "copy":
				err = toolbox.BrowserCopy(ctx, src, filepath.Join(root, "new"), true, nil)
			case "planned":
				conflicts, e := toolbox.BrowserMergeConflicts(ctx, src, dst, 10)
				if e != nil || len(conflicts) != 1 {
					t.Fatalf("conflicts: %v %v", conflicts, e)
				}
				_, err = toolbox.BrowserMergePlanned(ctx, src, dst, true, []toolbox.BrowserMergeDecision{{Conflict: conflicts[0], Policy: "skip"}}, nil)
			default:
				_, err = toolbox.BrowserMerge(ctx, src, dst, true, tt.policy, nil)
			}
			var shortage *transferShortage
			if calls != 1 || !errors.As(err, &shortage) {
				t.Fatalf("calls=%d, error=%v", calls, err)
			}
			data := map[string]any{}
			transferFailureMessage(data, err)
			if data["SpaceRequired"] != uint64(tt.required) || data["SpaceFree"] != uint64(2) {
				t.Fatal(data)
			}
			for dir, count := range map[string]int{root: 2, src: 2, dst: 1} {
				if entries, e := os.ReadDir(dir); e != nil || len(entries) != count {
					t.Fatalf("unexpected writes: %v %v", entries, e)
				}
			}
			if raw, e := os.ReadFile(filepath.Join(dst, "a")); e != nil || string(raw) != "original" {
				t.Fatal("original changed")
			}
		})
	}
}

func TestTransferDiskFullAfterPreflight(t *testing.T) {
	if checkTransferSpace(nil, 123) != nil || checkTransferSpace(&browserDiskUsage{Free: 123}, 123) != nil {
		t.Fatal("false shortage")
	}
	response := map[string]any{}
	msg := transferFailureMessage(response, &os.PathError{Op: "write", Path: "private/stage", Err: syscall.ENOSPC})
	if msg != "目标磁盘空间不足，请释放空间后核对传输明细" || len(response) != 0 {
		t.Fatal(msg, response)
	}
}
