//go:build windows

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestShellPinHintsFollowPins(t *testing.T) {
	data := t.TempDir()
	b, err := newFileBrowser(data, "first")
	if err != nil {
		t.Fatal(err)
	}
	save := func(change map[string]any) *explorerPreferences {
		t.Helper()
		body, err := json.Marshal(change)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/files/api/preferences", bytes.NewReader(body))
		r.RemoteAddr = "[::1]:5500"
		p, err := b.saveExplorerPreferences(r)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	group := explorerShellPinHint{Key: shellKey("\x00WinRAR"), Type: ".rar", Label: "WinRAR", Deferred: true}
	child := explorerShellPinHint{Key: shellKey("\x00WinRAR\x00解压到当前文件夹(X)"), Type: ".rar", Label: "解压到当前文件夹(X)", Parent: group.Label, ParentKey: group.Key}
	save(map[string]any{"shellPins": []string{group.Key}, "view": "list"})
	wrong := child
	wrong.ParentKey = "untrusted"
	p := save(map[string]any{"shellPinHints": []any{group, wrong, wrong, 13}})
	if !slices.Equal(p.ShellPinHints, explorerShellPinHints{group, child}) || !slices.Equal(p.ShellPins, []string{group.Key}) {
		t.Fatalf("incorrect group cache: %+v", p)
	}
	// A second window pinned the individual command and unpinned its group.
	save(map[string]any{"shellPins": []string{child.Key}, "shellPinHints": "bad cache"})
	zip := child
	zip.Type = ".zip"
	save(map[string]any{"shellPinHints": []any{group, zip}})
	reopened, err := newFileBrowser(data, "second")
	if err != nil {
		t.Fatal(err)
	}
	p, err = reopened.loadExplorerPreferences()
	if err != nil || p == nil || p.View != "list" || !slices.Equal(p.ShellPins, []string{child.Key}) || !slices.Equal(p.ShellPinHints, explorerShellPinHints{child, zip}) {
		t.Fatalf("restart lost pins or retained an unpinned entry: %+v %v", p, err)
	}
	r := httptest.NewRequest("POST", "/files/api/preferences", strings.NewReader(`{"shellPinHints":[]}`))
	if _, err := b.saveExplorerPreferences(r); err == nil {
		t.Fatal("remote hint update accepted")
	}
	save(map[string]any{"shellPins": []string{}})
	p = save(map[string]any{"shellPinHints": []any{group, child}})
	if len(p.ShellPinHints) != 0 || len(p.ShellPins) != 0 {
		t.Fatal("a stale update restored the removed pin")
	}
}

func TestShellPinHintFilter(t *testing.T) {
	parent := shellKey("\x00WinRAR")
	newHint := func(label string) explorerShellPinHint {
		return explorerShellPinHint{Key: shellKey("\x00WinRAR\x00" + label), Label: label, Parent: "WinRAR", Type: ".rar"}
	}
	var hints explorerShellPinHints
	for _, label := range []string{"", "x\ny", "ab\u202ecd", "C:\\Work", "/mnt/a", "“secret”", "a\"b", strings.Repeat("名", 81)} {
		hints = append(hints, newHint(label))
	}
	for _, ext := range []string{"rar", ".RAR", ".a b", ".a|b", "." + strings.Repeat("x", 17)} {
		h := newHint("Extract")
		h.Type = ext
		hints = append(hints, h)
	}
	nested, mismatch := newHint("Nested"), newHint("Original")
	nested.Deferred, mismatch.Label = true, "Renamed"
	p := explorerPreferences{ShellPins: []string{parent}, ShellPinHints: append(hints, nested, mismatch)}
	p.filterShellPinHints()
	if len(p.ShellPinHints) != 0 {
		t.Fatal("invalid or ambiguous cached entries retained", p.ShellPinHints)
	}
	for n := range 40 {
		p.ShellPinHints = append(p.ShellPinHints, newHint(fmt.Sprint(n)))
	}
	p.filterShellPinHints()
	if len(p.ShellPinHints) != 32 || p.ShellPinHints[0].Label != "8" || p.ShellPinHints[31].Label != "39" {
		t.Fatal("wrong retention order", p.ShellPinHints)
	}
}

func TestShellPinHintsIgnoreInvalidDiskCache(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "owner")
	if err != nil {
		t.Fatal(err)
	}
	key := shellKey("\x00WinRAR")
	for _, value := range []string{`false`, `[{"Key":"` + key + `","Label":"WinRAR","Type":".rar","Command":"unknown"}]`, `[{"Key":42}]`} {
		body := `{"version":1,"view":"list","tileSize":180,"shellPins":["` + key + `"],"shellPinHints":` + value + "}"
		if err := os.WriteFile(filepath.Join(dir, "explorer.json"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		p, err := b.loadExplorerPreferences()
		if err != nil || p == nil || len(p.ShellPinHints) != 0 || !slices.Equal(p.ShellPins, []string{key}) {
			t.Fatalf("invalid cache broke existing settings: %+v %v", p, err)
		}
	}
}
