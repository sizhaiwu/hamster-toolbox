//go:build windows

package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestBrowserAttributeBatches(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "attributes")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	paths := []string{filepath.Join(dir, "one.txt"), filepath.Join(dir, "two.txt"), filepath.Join(dir, "album")}
	var targets []explorerShellTarget
	for i, p := range paths {
		if i < 2 {
			previewWrite(t, p, "seed")
		} else if err := os.Mkdir(p, 0755); err != nil {
			t.Fatal(err)
		}
		targets = append(targets, explorerShellTarget{Path: p, Version: shortcutTestReference(t, b, p)})
	}
	child := filepath.Join(paths[2], "sample.txt")
	previewWrite(t, child, "child")
	set := func(path string, attr uint32) {
		t.Helper()
		if err := windows.SetFileAttributes(windows.StringToUTF16Ptr(path), attr); err != nil {
			t.Fatal(err)
		}
	}
	attrs := func(path string) uint32 {
		t.Helper()
		a, e := windows.GetFileAttributes(windows.StringToUTF16Ptr(path))
		if e != nil {
			t.Fatal(e)
		}
		return a
	}
	set(paths[0], windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_ARCHIVE)
	set(paths[1], windows.FILE_ATTRIBUTE_NORMAL)
	call := func(payload any, local bool, status int) []browserAttributeResult {
		t.Helper()
		buf, _ := json.Marshal(payload)
		r := httptest.NewRequest("POST", "/files/api/attributes", bytes.NewReader(buf))
		r.RemoteAddr = "127.0.0.1:10000"
		w := httptest.NewRecorder()
		b.attributesAPI(w, r, local)
		if w.Code != status {
			t.Fatalf("status %d %s", w.Code, w.Body.String())
		}
		if w.Code != 200 {
			return nil
		}
		var result []browserAttributeResult
		if json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result) != 3 {
			t.Fatal(w.Body.String())
		}
		return result
	}
	payload := map[string]any{"Items": targets}
	states := call(payload, true, 200)
	if !states[0].Hidden || states[1].Hidden {
		t.Fatal(states)
	}
	payload["Attribute"] = "ReadOnly"
	call(payload, true, 400)
	payload["Value"] = true
	call(payload, false, 404)
	if attrs(paths[0])&windows.FILE_ATTRIBUTE_READONLY != 0 {
		t.Fatal("unauthorized write")
	}
	states = call(payload, true, 200)
	if !states[0].Hidden || states[1].Hidden || attrs(paths[0])&windows.FILE_ATTRIBUTE_ARCHIVE == 0 {
		t.Fatal(states)
	}
	for _, s := range states {
		if !s.ReadOnly || s.Error != "" {
			t.Fatal(states)
		}
	}
	if attrs(child)&windows.FILE_ATTRIBUTE_READONLY != 0 {
		t.Fatal("unexpected recursive change")
	}
	payload["Value"] = false
	for _, s := range call(payload, true, 200) {
		if s.ReadOnly || s.Error != "" {
			t.Fatal(s)
		}
	}
	payload["Attribute"] = "System"
	call(payload, true, 400)
	payload["Attribute"] = "Hidden"
	payload["Value"] = true
	if err := os.Rename(paths[1], paths[1]+".saved"); err != nil {
		t.Fatal(err)
	}
	previewWrite(t, paths[1], "seed")
	states = call(payload, true, 200)
	if states[1].Error == "" || attrs(paths[1])&windows.FILE_ATTRIBUTE_HIDDEN != 0 || !states[2].Hidden {
		t.Fatal(states)
	}
	payload["Value"] = false
	states = call(payload, true, 200)
	if states[0].Error != "" || states[2].Error != "" || states[0].Hidden || states[2].Hidden {
		t.Fatal(states)
	}
}
