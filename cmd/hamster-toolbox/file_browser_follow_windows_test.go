package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestFollowListedFolder(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	source := filepath.Join(root, "before")
	child := filepath.Join(source, "sub folder")
	if err = os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	list := func(path, ref string, follow, owner bool) (folderLocation, int) {
		t.Helper()
		body, _ := json.Marshal(browserListRequest{Path: path, FolderRef: ref, FollowFolder: follow, Live: true})
		req := httptest.NewRequest("POST", "/files/api/list", bytes.NewReader(body))
		if owner {
			req.RemoteAddr = "127.0.0.1:9111"
		}
		req.Header.Set("X-Hamster-Browser", "1")
		w := httptest.NewRecorder()
		b.dispatch(w, req, true, "api/list")
		var got folderLocation
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
		}
		return got, w.Code
	}
	first, status := list(child, "", false, true)
	if status != 200 {
		t.Fatal(status)
	}
	if first.FolderRef == "" {
		t.Skip("requires local NTFS")
	}
	if remote, status := list(child, "", false, false); status != 200 || remote.FolderRef != "" {
		t.Fatal("remote identity leaked")
	}
	after := filepath.Join(root, "after")
	if err = os.Rename(source, after); err != nil {
		t.Fatal(err)
	}
	found, status := list(child, first.FolderRef, true, true)
	if status != 200 || found.Gone || !filepath.IsAbs(found.Redirect) {
		t.Fatal(status, found)
	}
	// GetFinalPathNameByHandle returns the long, on-disk spelling even when
	// TEMP uses an 8.3 alias or different casing. Verify directory identity.
	want := filepath.Join(after, "sub folder")
	expected, err := os.Stat(want)
	if err != nil {
		t.Fatal(err)
	}
	actual, err := os.Stat(found.Redirect)
	if err != nil || !actual.IsDir() || !os.SameFile(actual, expected) {
		t.Fatalf("redirect %q does not identify %q: %v", found.Redirect, want, err)
	}
	if _, status = list(child, first.FolderRef, false, true); status == 200 {
		t.Fatal("manual path redirected")
	}
	if _, status = list(child, first.FolderRef, true, false); status == 200 {
		t.Fatal("remote lookup accepted")
	}
	if got, _ := list(filepath.Join(source, "other"), first.FolderRef, true, true); !got.Gone || got.Redirect != root {
		t.Fatal("unrelated path followed", got)
	}
	if err = os.Rename(after, filepath.Join(root, "$Recycle.Bin")); err != nil {
		t.Fatal(err)
	}
	if got, _ := list(child, first.FolderRef, true, true); !got.Gone || got.Redirect != root {
		t.Fatal("followed into recycle bin", got)
	}
}
