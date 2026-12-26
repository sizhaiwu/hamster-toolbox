package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserSortDirectoryBytesBeforePagination(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 52; i++ {
		dir := filepath.Join(root, fmt.Sprint(52-i), "nested")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "file"), make([]byte, i), 0600); err != nil {
			t.Fatal(err)
		}
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for _, tc := range []struct {
		order  string
		offset int
		first  int64
	}{{"asc", 0, 0}, {"asc", 50, 50}, {"desc", 0, 51}, {"desc", 50, 1}} {
		w := explorerSettingsRequest(b, "list", map[string]any{"Path": root, "Sort": "size", "Order": tc.order, "PageSize": 50, "Offset": tc.offset}, true)
		var page struct{ Entries []browserEntry }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Entries) < 1 {
			t.Fatal(w.Body.String())
		}
		if size, ok := browserSortSize(page.Entries[0]); !ok || size != tc.first {
			t.Fatal(tc, page.Entries[0])
		}
	}
	for _, order := range []string{"asc", "desc"} {
		items := []browserEntry{{Name: "dir", Dir: true, Size: 4096}, {Name: "file", Size: 3}, {Name: "partial", Dir: true, FolderSize: &listingFolderSize{DirectorySize: toolbox.DirectorySize{Size: 9000}}}}
		sortBrowserEntriesWithFolders(items, "size", order, "mixed")
		if items[0].Name != "file" {
			t.Fatal(items)
		}
	}
}

func TestBrowserTransferHistoryReplacementAndGuards(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "a"), filepath.Join(root, "b")
	write := func(p, data string) {
		if err := os.WriteFile(p, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	check := func(p, data string) {
		if got, err := os.ReadFile(p); err != nil || string(got) != data {
			t.Fatalf("%s %s %v", p, got, err)
		}
	}
	write(src, "new")
	write(dst, "old")
	request := map[string]string{"Action": "move", "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src)}
	probe := explorerSettingsRequest(b, "transfer", request, true)
	var conflict struct{ Expected string }
	if probe.Code != 409 || json.Unmarshal(probe.Body.Bytes(), &conflict) != nil || conflict.Expected == "" {
		t.Fatal(probe.Body.String())
	}
	request["Conflict"] = "overwrite"
	request["Expected"] = conflict.Expected
	write(dst, "changed during confirmation")
	if w := explorerSettingsRequest(b, "transfer", request, true); !strings.Contains(w.Body.String(), `"Error"`) {
		t.Fatal(w.Body.String())
	}
	check(dst, "changed during confirmation")
	request["Expected"] = shortcutTestReference(t, b, dst)
	if w := explorerSettingsRequest(b, "transfer", request, true); !strings.Contains(w.Body.String(), `"History"`) {
		t.Fatal(w.Body.String())
	}
	check(dst, "new")
	id := b.fileHistory[0].id
	play := func(redo, owner bool) int {
		return explorerSettingsRequest(b, "file-history", map[string]any{"ID": id, "Redo": redo}, owner).Code
	}
	if play(false, false) != 404 || play(false, true) != 200 {
		t.Fatal("undo or isolation")
	}
	check(src, "new")
	check(dst, "changed during confirmation")
	if play(true, true) != 200 {
		t.Fatal("redo")
	}
	check(dst, "new")
	write(src, "occupied")
	if play(false, true) == 200 {
		t.Fatal("occupied path overwritten")
	}
	check(src, "occupied")
	check(dst, "new")
}

func TestBrowserTransferBatchAndHistoryRejectsEdits(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root, dest := t.TempDir(), t.TempDir()
	var items []map[string]string
	for i := range 24 {
		p := filepath.Join(root, fmt.Sprint(i))
		if err := os.WriteFile(p, []byte(fmt.Sprint(i)), 0600); err != nil {
			t.Fatal(err)
		}
		items = append(items, map[string]string{"Path": p, "Version": shortcutTestReference(t, b, p)})
	}
	req := map[string]any{"Target": dest, "Items": items}
	if w := explorerSettingsRequest(b, "transfer-batch", req, true); w.Code != 200 || !strings.Contains(w.Body.String(), `"Copied":24`) {
		t.Fatal(w.Code, w.Body.String())
	}
	for i := range 24 {
		if data, err := os.ReadFile(filepath.Join(dest, fmt.Sprint(i))); err != nil || string(data) != fmt.Sprint(i) {
			t.Fatal(i, err)
		}
	}
	if w := explorerSettingsRequest(b, "transfer-batch", req, true); w.Code != 409 {
		t.Fatal("conflict expected")
	}
	if w := explorerSettingsRequest(b, "transfer-batch", req, false); w.Code != 404 {
		t.Fatal("guest batch")
	}
	entry := b.fileHistory[0]
	p := entry.steps[len(entry.steps)-1].Target
	if err := os.WriteFile(p, []byte("new data"), 0600); err != nil {
		t.Fatal(err)
	}
	if w := explorerSettingsRequest(b, "file-history", map[string]string{"ID": entry.id}, true); w.Code == 200 {
		t.Fatal("changed file recycled")
	}
	if data, err := os.ReadFile(p); err != nil || string(data) != "new data" {
		t.Fatal(err)
	}
	id := b.rememberFileOperation(context.Background(), false, []toolbox.BrowserTransferChange{{Source: root, Target: dest}})
	if id == "" {
		t.Fatal("no directory history")
	}
	if err := os.WriteFile(p, []byte("newer data"), 0600); err != nil {
		t.Fatal(err)
	}
	if w := explorerSettingsRequest(b, "file-history", map[string]string{"ID": id}, true); w.Code == 200 {
		t.Fatal("descendant edit ignored")
	}
}
