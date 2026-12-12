package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDesktopNativeFileDragPaths(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	s := &server{browser: b}
	root := t.TempDir()
	folder := filepath.Join(root, "相册")
	file := filepath.Join(root, "网盘 测试.txt")
	if err = os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	input, _ := json.Marshal(map[string]any{"Action": "drop-items", "Paths": []string{file, folder}})
	got := clientRequest(s, string(input))
	var items []struct{ Path, Version string }
	if got.Code != 200 || json.Unmarshal(got.Body.Bytes(), &items) != nil || len(items) != 2 {
		t.Fatal(got.Code, got.Body.String())
	}
	request := func() []byte {
		body, _ := json.Marshal(map[string]any{"Action": "file-drag-paths", "Items": items})
		return body
	}
	out := clientRequest(s, string(request()))
	var paths []string
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &paths) != nil || len(paths) != 2 || paths[0] != file || paths[1] != folder {
		t.Fatal(out.Code, out.Body.String())
	}
	r := httptest.NewRequest("POST", "http://localhost/api/desktop-client", bytes.NewReader(request()))
	r.RemoteAddr = "127.0.0.1:2345"
	r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, "remote-owner"))
	w := httptest.NewRecorder()
	s.desktopClientAPI(w, r)
	if w.Code != 403 {
		t.Fatal("remote workspace can initiate native file drag", w.Code)
	}
	items[0].Path = folder
	if w := clientRequest(s, string(request())); w.Code == 200 {
		t.Fatal("file reference accepted for different directory")
	}
	items[0].Path = file
	if err = os.WriteFile(file, []byte("changed since selection"), 0600); err != nil {
		t.Fatal(err)
	}
	if w := clientRequest(s, string(request())); w.Code == 200 {
		t.Fatal("stale file accepted")
	}
}

func TestDesktopDropReferencesAndTransfer(t *testing.T) {
	b, e := newFileBrowser(t.TempDir(), "owner")
	if e != nil {
		t.Fatal(e)
	}
	s := &server{browser: b}
	source := filepath.Join(t.TempDir(), "example.txt")
	if e = os.WriteFile(source, []byte("synthetic example"), 0600); e != nil {
		t.Fatal(e)
	}
	body, _ := json.Marshal(map[string]any{"Action": "drop-items", "Paths": []string{source}})
	w := clientRequest(s, string(body))
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var items []struct {
		Path, Name, Version string
		Dir                 bool
	}
	if e = json.Unmarshal(w.Body.Bytes(), &items); e != nil || len(items) != 1 || items[0].Version == "" || items[0].Path != source || items[0].Name != "example.txt" || items[0].Dir {
		t.Fatal(e, w.Body.String())
	}
	destination := filepath.Join(t.TempDir(), "copied.txt")
	transfer, _ := json.Marshal(map[string]string{"Action": "copy", "Path": source, "Target": destination, "Version": items[0].Version})
	r := httptest.NewRequest("POST", "http://localhost/files/api/transfer", bytes.NewReader(transfer))
	out := httptest.NewRecorder()
	b.transfer(out, r, true)
	if out.Code != 200 || !strings.Contains(out.Body.String(), `"Finished":true`) {
		t.Fatal(out.Code, out.Body.String())
	}
	if copied, e := os.ReadFile(destination); e != nil || string(copied) != "synthetic example" {
		t.Fatal(e, string(copied))
	}
	if _, e = os.Stat(source); e != nil {
		t.Fatal("copy removed source", e)
	}
	// The same reference cannot authorize a different file or a changed source.
	if e = os.WriteFile(source, []byte("changed after selection"), 0600); e != nil {
		t.Fatal(e)
	}
	out = httptest.NewRecorder()
	b.transfer(out, httptest.NewRequest("POST", "http://localhost/files/api/transfer", bytes.NewReader(transfer)), true)
	if out.Code == 200 {
		t.Fatal("changed source accepted", out.Body.String())
	}
}

func TestDesktopDropValidationAndAssets(t *testing.T) {
	b, e := newFileBrowser(t.TempDir(), "owner")
	if e != nil {
		t.Fatal(e)
	}
	s := &server{browser: b, token: "owner"}
	for _, body := range []string{`{"Action":"drop-items","Paths":[]}`, `{"Action":"drop-items","Paths":["relative.txt"]}`, `{"Action":"drop-items","Paths":["\u0000"]}`} {
		if w := clientRequest(s, body); w.Code == 200 {
			t.Fatal("invalid drop accepted", body)
		}
	}
	r := httptest.NewRequest("POST", "http://localhost/api/desktop-client", strings.NewReader(`{"Action":"drop-items","Paths":[]}`))
	r.RemoteAddr = "192.0.2.1:1234"
	w := httptest.NewRecorder()
	s.desktopClientAPI(w, r)
	if w.Code != 403 {
		t.Fatal("remote desktop access", w.Code)
	}
	for _, asset := range []string{"desktop-experience.js", "desktop-experience.css"} {
		if !browserStaticAsset(asset) {
			t.Fatal("missing explorer asset", asset)
		}
		w := httptest.NewRecorder()
		s.httpHandler().ServeHTTP(w, httptest.NewRequest("GET", "http://localhost/"+asset, nil))
		if w.Code != 200 {
			t.Fatal(asset, w.Code)
		}
	}
}
