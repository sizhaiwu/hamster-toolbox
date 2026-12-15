//go:build windows

package toolbox

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func makeSafetyJunction(t *testing.T, link, target string) {
	t.Helper()
	cmd := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", link, target)
	hideWindow(cmd)
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("create owned test junction: %v %s", e, out)
	}
	// Remove only the junction itself, never recurse into its destination.
	t.Cleanup(func() { os.Remove(link) })
}

func TestSafetyWindowsJunctionsAndPreviewSwap(t *testing.T) {
	root, victim := t.TempDir(), t.TempDir()
	file(t, filepath.Join(victim, "photo.jpg"), []byte("untouched"))
	link := filepath.Join(root, "linked")
	makeSafetyJunction(t, link, victim)
	if _, e := safePath(filepath.Join(link, "future", "out.jpg")); e == nil {
		t.Fatal("ancestor junction accepted")
	}
	c := DefaultConfig()
	c.Tool, c.Root = "format", root
	p, e := BuildPlan(context.Background(), c, quiet)
	if e != nil || len(p.Items) != 0 {
		t.Fatalf("junction was scanned: %v %+v", e, p)
	}
	c.Root = link
	if _, e := BuildPlan(context.Background(), c, quiet); e == nil {
		t.Fatal("selected junction accepted")
	}
	c.Root = root
	file(t, filepath.Join(root, "normal", "a.jpg"), []byte("image"))
	p, e = BuildPlan(context.Background(), c, quiet)
	if e != nil {
		t.Fatal(e)
	}
	normal := filepath.Join(root, "normal")
	if e = os.Rename(normal, filepath.Join(root, "saved")); e != nil {
		t.Fatal(e)
	}
	makeSafetyJunction(t, normal, victim)
	if r := Execute(context.Background(), p, quiet, progress); r.Success != 0 || r.Failed == 0 {
		t.Fatal(r)
	}
	if data, e := os.ReadFile(filepath.Join(victim, "photo.jpg")); e != nil || string(data) != "untouched" {
		t.Fatalf("victim changed: %v", e)
	}
}

func TestSafetyWindowsAliasesAndDevicePaths(t *testing.T) {
	for _, path := range []string{`C:`, `C:relative`, `\\.\C:\Windows`, `\\?\C:\Windows`, `//./C:/Windows`, `C:\data:stream`, `\\server\share`, `\\server\C$\data`} {
		if _, e := safePath(path); e == nil {
			t.Fatalf("unsafe path accepted: %s", path)
		}
	}
	path := filepath.Join(filepath.VolumeName(systemDirectory())+`\`, "Program Files")
	src, _ := syscall.UTF16PtrFromString(path)
	b := make([]uint16, 32768)
	n, e := syscall.GetShortPathName(src, &b[0], uint32(len(b)))
	if e != nil || n == 0 {
		t.Skip("short names unavailable")
	}
	if _, e := safePath(syscall.UTF16ToString(b[:n])); e == nil {
		t.Fatal("short-name system directory accepted")
	}
}

func TestPhysicalExistingLongPath(t *testing.T) {
	root := t.TempDir()
	first, err := physicalExistingPath(root)
	if err != nil {
		t.Fatal(err)
	}
	rel := filepath.Join(strings.Repeat("a", 130), strings.Repeat("b", 130))
	long := filepath.Join(root, rel)
	if err := os.MkdirAll(long, 0700); err != nil {
		t.Fatal(err)
	}
	got, err := physicalExistingPath(`\\?\` + long)
	if err != nil || got != filepath.Join(first, rel) {
		t.Fatalf("long path resolution: %q, %v", got, err)
	}
}

func TestBrowserDirectorySizeWindowsShortAlias(t *testing.T) {
	root := filepath.Join(t.TempDir(), "directory with a long name")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	file(t, filepath.Join(root, "sample.txt"), []byte("12345"))
	src, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		t.Fatal(err)
	}
	buffer := make([]uint16, 32768)
	n, err := syscall.GetShortPathName(src, &buffer[0], uint32(len(buffer)))
	if err != nil || n == 0 || n >= uint32(len(buffer)) {
		t.Skip("short names unavailable")
	}
	alias := syscall.UTF16ToString(buffer[:n])
	if sameExtractPath(alias, root) {
		t.Skip("filesystem did not provide a short alias")
	}
	scope, err := NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, selectedScope := range []*BrowserScope{nil, scope} {
		result, err := BrowserDirectorySize(context.Background(), alias, selectedScope)
		if err != nil || !result.Complete || result.Size != 5 || result.Files != 1 {
			t.Fatalf("short alias size: %+v, %v", result, err)
		}
	}
}
