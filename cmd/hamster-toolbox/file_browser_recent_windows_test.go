//go:build windows

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHomeRecentFiles(t *testing.T) {
	dir, files := t.TempDir(), t.TempDir()
	now := time.Now().Truncate(time.Second)
	link := func(name, target string, age time.Duration) {
		t.Helper()
		path := filepath.Join(dir, name+".lnk")
		createShortcutFixture(t, path, target)
		if err := os.Chtimes(path, now, now.Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	link("folder", files, 0)
	link("missing", filepath.Join(files, "missing.txt"), 0)
	for i := 0; i < 12; i++ {
		name := fmt.Sprintf("file%d.txt", i)
		target := filepath.Join(files, name)
		if err := os.WriteFile(target, []byte("hello"), 0600); err != nil {
			t.Fatal(err)
		}
		link(name, target, time.Duration(i+1)*time.Minute)
	}
	link("duplicate", filepath.Join(files, "file0.txt"), time.Second)
	opened := []homeRecentFile{{Path: filepath.Join(files, "file8.txt"), Used: now}}
	got := readHomeRecent(context.Background(), dir, opened)
	if len(got) != 10 {
		t.Fatalf("got %d recent files", len(got))
	}
	for i, n := range []int{8, 0, 1, 2, 3, 4, 5, 6, 7, 9} {
		want := fmt.Sprintf("file%d.txt", n)
		actual, err := os.Stat(got[i].Path)
		expected, wantErr := os.Stat(filepath.Join(files, want))
		if got[i].Name != want || err != nil || wantErr != nil || !os.SameFile(actual, expected) || got[i].Kind != "text" {
			t.Errorf("entry %d: %+v, want %s", i, got[i], want)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if len(readHomeRecent(ctx, dir, opened)) != 0 {
		t.Error("read continued after cancellation")
	}
}

func TestHomeRecentRestrictedToLocalOwner(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	for _, owner := range []bool{false, true} {
		// httptest requests come from a non-loopback address, even with an owner cookie.
		w := explorerSettingsRequest(b, "recent-files", map[string]string{}, owner)
		if w.Code != http.StatusNotFound {
			t.Errorf("owner=%t: status %d", owner, w.Code)
		}
	}
}

func TestHomeRecentRemoveAndClear(t *testing.T) {
	dir, files := t.TempDir(), t.TempDir()
	write := func(folder, name string) string {
		t.Helper()
		target := filepath.Join(folder, name)
		if err := os.WriteFile(target, []byte("preserved"), 0600); err != nil {
			t.Fatal(err)
		}
		return target
	}
	shortcut := func(name, target string) string {
		t.Helper()
		link := filepath.Join(dir, name+".lnk")
		createShortcutFixture(t, link, target)
		return link
	}
	a, b := write(files, "first.txt"), write(files, "second.txt")
	one, two := shortcut("one", a), shortcut("two", a)
	other := shortcut("other", b)
	keep := []string{a, b, shortcut("directory", files), write(dir, "other.txt"), write(dir, "invalid.lnk")}
	outside := filepath.Join(files, "outside.lnk")
	createShortcutFixture(t, outside, a)
	h := homeRecentFiles{opened: []homeRecentFile{{Path: a}, {Path: b}}}
	if err := h.remove(context.Background(), dir, homeRecentPath(a)); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{one, two} {
		if _, err := os.Stat(name); !os.IsNotExist(err) {
			t.Fatal("duplicate link was not removed", name)
		}
	}
	if len(h.opened) != 1 || h.opened[0].Path != b {
		t.Fatal("unexpected session entries", h.opened)
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 12; i++ {
		shortcut(fmt.Sprint(i), b)
	}
	if err := h.remove(context.Background(), dir, ""); err != nil {
		t.Fatal(err)
	}
	if len(h.opened) != 0 {
		t.Fatal("session entries survived clear")
	}
	for _, name := range append(keep, outside) {
		if _, err := os.Stat(name); err != nil {
			t.Fatal(err)
		}
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 3 {
		t.Fatalf("unexpected remaining entries %v %v", entries, err)
	}
}

func TestHomeRecentActions(t *testing.T) {
	for _, q := range []homeRecentRequest{{Action: "remove"}, {Action: "clear"}, {Action: "clear", Confirm: true, Path: "somewhere"}, {Action: "remove", Path: "relative"}, {Action: "bogus"}} {
		if q.valid() {
			t.Fatalf("invalid action accepted: %+v", q)
		}
	}
	if !(homeRecentRequest{Action: "clear", Confirm: true}).valid() {
		t.Fatal("confirmed clear rejected")
	}
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	w := explorerSettingsRequest(b, "preferences", map[string]any{"display": map[string]string{"recent": "off"}}, true)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	restarted, err := newFileBrowser(b.dataDir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.Display["recent"] != "off" {
		t.Fatal("missing preference", err)
	}
	r := httptest.NewRequest(http.MethodPost, "/files/api/recent-files", strings.NewReader("{}"))
	out := httptest.NewRecorder()
	restarted.homeRecentAPI(out, r)
	var result struct {
		Enabled *bool
		Files   []homeRecentFile
	}
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &result) != nil || result.Enabled == nil || *result.Enabled || len(result.Files) != 0 {
		t.Fatal("hidden history was not suppressed")
	}
}
