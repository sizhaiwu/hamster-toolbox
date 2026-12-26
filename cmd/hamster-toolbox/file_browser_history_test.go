package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Model the files immediately after a successful move. All replays are
// same-volume moves inside the test directory and never use the Recycle Bin.
func movedHistoryFixture(t *testing.T, n int) (*fileBrowser, []string, string) {
	t.Helper()
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	ids := make([]string, n)
	for i := range ids {
		name := fmt.Sprint(i)
		change := toolbox.BrowserTransferChange{Source: filepath.Join(root, "src"+name), Target: filepath.Join(root, "dst"+name)}
		if err := os.WriteFile(change.Target, []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
		ids[i] = b.rememberFileOperation(context.Background(), true, []toolbox.BrowserTransferChange{change})
		if ids[i] == "" {
			t.Fatalf("failed to record move %d", i)
		}
	}
	slices.Reverse(ids)
	return b, ids, root
}

func checkHistoryFiles(t *testing.T, root, prefix string, n int) {
	t.Helper()
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != n {
		t.Fatalf("got %d items, want %d: %v", len(entries), n, err)
	}
	for i := range n {
		name := fmt.Sprint(i)
		got, err := os.ReadFile(filepath.Join(root, prefix+name))
		if err != nil || string(got) != name {
			t.Fatalf("%s%s: got %q: %v", prefix, name, got, err)
		}
	}
}

func checkHistoryBatch(t *testing.T, b *fileBrowser, ids []string, redo bool, completed int) {
	t.Helper()
	w := explorerSettingsRequest(b, "file-history", map[string]any{"IDs": ids, "Redo": redo, "Apply": true}, true)
	var result struct {
		OK        bool
		Completed int
		Error     string
	}
	ok := completed == len(ids)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Completed != completed || result.OK != ok || (result.Error == "") != ok {
		t.Fatalf("wanted %d/%d completed, got %d %s", completed, len(ids), w.Code, w.Body.String())
	}
}

func TestFileHistoryFullPageMove(t *testing.T) {
	for _, n := range []int{257, 1000} {
		t.Run(fmt.Sprint(n), func(t *testing.T) {
			b, ids, root := movedHistoryFixture(t, n)
			if w := explorerSettingsRequest(b, "file-history", map[string]any{"IDs": ids}, true); w.Code != http.StatusOK {
				t.Fatal(w.Body.String())
			}
			checkHistoryFiles(t, root, "dst", n)
			checkHistoryBatch(t, b, ids, false, n)
			checkHistoryFiles(t, root, "src", n)
			slices.Reverse(ids)
			checkHistoryBatch(t, b, ids, true, n)
			checkHistoryFiles(t, root, "dst", n)
		})
	}
}

func TestFileHistoryRejectsUnavailableBatchBeforeReplay(t *testing.T) {
	b, ids, root := movedHistoryFixture(t, 3)
	apply := map[string]any{"IDs": ids, "Apply": true}
	if w := explorerSettingsRequest(b, "file-history", apply, false); w.Code != http.StatusNotFound {
		t.Fatalf("guest could access file history: %d", w.Code)
	}
	b.fileHistory[2].at = time.Now().Add(-fileHistoryTTL - time.Second)
	for _, req := range []map[string]any{
		apply,
		{"IDs": ids},
		{"ID": ids[2]},
		{"IDs": []string{ids[0], ids[0]}, "Apply": true},
		{"IDs": []string{ids[0], randomID()}, "Apply": true},
		{"IDs": ids[:2], "Apply": true, "Redo": true},
	} {
		if w := explorerSettingsRequest(b, "file-history", req, true); w.Code != http.StatusConflict {
			t.Fatalf("wanted conflict, got %d %s", w.Code, w.Body.String())
		}
	}
	for _, req := range []map[string]any{{"IDs": []string{}, "Apply": true}, {"ID": ids[0], "IDs": ids[:1]}} {
		if w := explorerSettingsRequest(b, "file-history", req, true); w.Code != http.StatusBadRequest {
			t.Fatalf("wanted malformed batch rejection, got %d", w.Code)
		}
	}
	checkHistoryFiles(t, root, "dst", 3)
}

func TestFileHistoryPartialBatchCanResume(t *testing.T) {
	b, ids, root := movedHistoryFixture(t, 2)
	occupied := filepath.Join(root, "src0")
	if err := os.WriteFile(occupied, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	checkHistoryBatch(t, b, ids, false, 1)
	if got, err := os.ReadFile(occupied); err != nil || string(got) != "keep" {
		t.Fatalf("occupied file changed: %q %v", got, err)
	}
	if err := os.Rename(occupied, filepath.Join(t.TempDir(), "kept")); err != nil {
		t.Fatal(err)
	}
	checkHistoryBatch(t, b, ids[1:], false, 1)
	checkHistoryFiles(t, root, "src", 2)
}

func TestFileHistoryOnlyOneWindowCanReplayBatch(t *testing.T) {
	b, ids, root := movedHistoryFixture(t, 2)
	start := make(chan struct{})
	codes := make(chan int, 2)
	for range 2 {
		go func() {
			<-start
			codes <- explorerSettingsRequest(b, "file-history", map[string]any{"IDs": ids, "Apply": true}, true).Code
		}()
	}
	close(start)
	got := []int{<-codes, <-codes}
	slices.Sort(got)
	if got[0] != http.StatusOK || got[1] != http.StatusConflict {
		t.Fatalf("unexpected simultaneous replay results: %v", got)
	}
	checkHistoryFiles(t, root, "src", 2)
}

func TestFileHistoryCanceledBeforeDirectoryStep(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "removed")
	entry := fileHistoryEntry{position: 1, move: true, steps: []fileHistoryStep{
		{BrowserTransferChange: toolbox.BrowserTransferChange{Target: dir, RemovedDir: true}},
	}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := entry.replay(ctx, false); err != context.Canceled || entry.position != 1 {
		t.Fatalf("canceled entry advanced to %d: %v", entry.position, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("canceled operation restored a directory: %v", err)
	}
}

func TestFileHistoryLimits(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	// Removed directories are valid merge steps without on-disk targets.
	changes := make([]toolbox.BrowserTransferChange, fileHistorySteps+1)
	for i := range changes {
		changes[i] = toolbox.BrowserTransferChange{Target: filepath.Join(b.dataDir, fmt.Sprint(i)), RemovedDir: true}
	}
	record := func(n int) string {
		return b.rememberFileOperation(context.Background(), true, changes[:n])
	}
	if record(8193) == "" || record(fileHistorySteps) == "" || len(b.fileHistory) != 1 {
		t.Fatal("large merge record was dropped or exceeded the total step limit")
	}
	if record(fileHistorySteps+1) != "" || len(b.fileHistory) != 1 {
		t.Fatal("oversized merge should fail without displacing valid history")
	}
	// Share a string in the fixture so exercising the path budget uses
	// little memory. These empty-directory records never touch the disk.
	long := filepath.Join(b.dataDir, strings.Repeat("long/", 400))
	for i := range changes {
		changes[i].Target = long
	}
	if record(fileHistoryPathBytes/len(long)+1) != "" || len(b.fileHistory) != 1 {
		t.Fatal("oversized path data was admitted or displaced valid history")
	}
	ids := make([]string, fileHistoryHandles)
	for i := range ids {
		ids[i] = record(1)
	}
	if w := explorerSettingsRequest(b, "file-history", map[string]any{"IDs": ids}, true); w.Code != http.StatusOK {
		t.Fatalf("maximum batch should fit the request limit: %d %s", w.Code, w.Body.String())
	}
	next := record(1)
	if len(b.fileHistory) != fileHistoryHandles || next == "" {
		t.Fatal("unexpected handle limit")
	}
	for _, batch := range [][]string{ids, append(ids, next), append(slices.Clone(ids), ids...)} {
		if w := explorerSettingsRequest(b, "file-history", map[string]any{"IDs": batch}, true); w.Code != http.StatusConflict {
			t.Fatalf("expired or oversized batch: %d %s", w.Code, w.Body.String())
		}
	}
}
