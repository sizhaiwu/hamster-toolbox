package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestExplorerMediaMajority(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "media-test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	b.scopes["test"], err = toolbox.NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	type page struct {
		Entries       []browserEntry
		MediaMajority *bool
	}
	list := func(local bool, req browserListRequest) page {
		t.Helper()
		if local {
			req.Path = root
		}
		req.PageSize = 50
		body, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		b.list(w, httptest.NewRequest("POST", "/files/api/list?root=test", bytes.NewReader(body)), local)
		var got page
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return got
	}
	check := func(got page, want bool) {
		t.Helper()
		if got.MediaMajority == nil || *got.MediaMajority != want {
			t.Fatalf("expected MediaMajority=%t for %d entries on this page", want, len(got.Entries))
		}
	}
	req := browserListRequest{DetectMedia: true, Force: true}
	check(list(true, req), false) // Empty.
	for i := range 50 {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprintf("folder-%d.jpg", i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	previewWrite(t, filepath.Join(root, "folder-0.jpg", "nested.jpg"), "")
	check(list(true, req), false) // Subdirectories and their contents are excluded.
	previewWrite(t, filepath.Join(root, "music.mp3"), "")
	previewWrite(t, filepath.Join(root, "source.ts"), "const n = 1;")
	check(list(true, req), false)
	previewWrite(t, filepath.Join(root, "photo.JPG"), "")
	previewWrite(t, filepath.Join(root, "clip.MP4"), "")
	check(list(true, req), false) // Exactly half.
	previewWrite(t, filepath.Join(root, ".photo.png"), "")
	check(list(true, browserListRequest{DetectMedia: true, HideHidden: true}), false)
	for _, local := range []bool{true, false} {
		// Prime the same listing without detection, then request both pages.
		if got := list(local, browserListRequest{Force: true}); got.MediaMajority != nil {
			t.Fatal("detection should be opt-in")
		}
		first := list(local, browserListRequest{DetectMedia: true})
		second := list(local, browserListRequest{DetectMedia: true, Offset: 50})
		if len(first.Entries) != 50 || !first.Entries[49].Dir || len(second.Entries) != 5 {
			t.Fatal("unexpected page boundaries")
		}
		check(first, true)
		check(second, true)
		for _, filter := range []browserListRequest{
			{DetectMedia: true, Search: "photo"},
			{DetectMedia: true, Search: "jpg", Recursive: true},
			{DetectMedia: true, DirectoriesOnly: true},
		} {
			if got := list(local, filter); got.MediaMajority != nil {
				t.Fatal("filtered view requested a folder-wide layout")
			}
		}
	}
}
