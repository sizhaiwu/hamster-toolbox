package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestExplorerSearchTagsOnlyInOwnerListing(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "report.txt")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	b.search.load(b.dataDir)
	b.search.config.Tags = map[string][]string{file: {"private-tag"}}
	body, _ := json.Marshal(browserListRequest{Path: dir})
	// A cached local listing is shared with remote admin requests.
	for _, owner := range []bool{true, false, true} {
		req := httptest.NewRequest("POST", "/files/api/list", bytes.NewReader(body))
		if owner {
			req.RemoteAddr = "127.0.0.1:1234"
		}
		w := httptest.NewRecorder()
		b.list(w, req, true)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "report.txt") ||
			strings.Contains(w.Body.String(), "private-tag") != owner {
			t.Fatalf("owner=%t: %d %s", owner, w.Code, w.Body.String())
		}
	}
}

func TestExplorerSearchMatching(t *testing.T) {
	files := []browserEntry{
		{Name: "碧蓝航线.JPG", Kind: "image", Path: filepath.Join("D:", "摄影", "碧蓝航线.JPG"), Size: 12 << 20, Modified: time.Now()},
		{Name: "Report 2.txt", Kind: "text", Size: 1234},
		{Name: "Report 6.txt", Dir: true},
		{Name: "[a].rar", Kind: "archive"},
	}
	for term, want := range map[string]string{
		"blhx": "0", "bilanhangxian": "0", "'blhx": "", "摄影\\碧蓝": "0", "*.jpg": "0", "*.*": "0123", "[a].r?r": "3",
		"report 2": "1", "rprt": "12", "file: report": "1", "folder: report": "2", "type:image;video size:>10mb dm:今天": "0", "size:1kb..1mb ext:txt;rar": "1",
		"type:archive": "3", "ext:txt": "1", "dm:7d": "0", "'rprt": "", "type:image dm:" + time.Now().Format("2006-01"): "0",
	} {
		q, e := parseFileQuery(term)
		if e != nil {
			t.Fatal(e)
		}
		got := ""
		for i, f := range files {
			if score, _ := q.score(f); score >= 0 && q.basic(f) {
				got += string(rune('0' + i))
			}
		}
		if got != want {
			t.Errorf("%s: %q want %q", term, got, want)
		}
	}
	for _, term := range []string{"size:-1", "duration:>1tb", "width:xx", "dm:999-12", "size:3..2"} {
		if _, e := parseFileQuery(term); e == nil {
			t.Error(term)
		}
	}
}
func TestExplorerSearchFiles(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "test")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	folder := filepath.Join(root, "sub")
	must(os.Mkdir(folder, 0700))
	must(os.Mkdir(filepath.Join(root, "empty"), 0700))
	must(os.WriteFile(filepath.Join(folder, "hello.txt"), []byte("hello world"), 0600))
	img, err := os.Create(filepath.Join(folder, "pic.png"))
	must(err)
	must(png.Encode(img, image.NewGray(image.Rect(0, 0, 40, 25))))
	must(img.Close())
	doc, err := os.Create(filepath.Join(root, "meeting.docx"))
	must(err)
	z := zip.NewWriter(doc)
	p, err := z.Create("word/document.xml")
	must(err)
	_, err = p.Write([]byte("<p><t>蓝</t><t>色会议</t></p>"))
	must(err)
	must(z.Close())
	must(doc.Close())
	ctx := context.Background()
	query := func(s string, want int) {
		t.Helper()
		hits, e := b.findFiles(ctx, root, browserListRequest{Search: s, Recursive: true}, &searchProgress{}, nil)
		must(e)
		if len(hits) != want {
			t.Fatalf("%q got %v", s, hits)
		}
	}
	query("folder: sub", 1)
	b.search.mu.Lock()
	projection := b.search.recent[folder]
	b.search.mu.Unlock()
	if projection == nil || len(projection.Entries) != 0 || projection.omittedFiles != 2 {
		t.Fatal("expected directory-only projection")
	}
	query("type:folder", 2)
	// A file-only directory can gain a child after it was projected.
	nested := filepath.Join(folder, "newChild")
	must(os.Mkdir(nested, 0700))
	must(os.Chtimes(folder, time.Now(), time.Now().Add(2*time.Second)))
	query("folder: newChild", 1)
	must(os.Remove(nested))
	must(os.Chtimes(folder, time.Now(), time.Now().Add(3*time.Second)))
	query("folder: newChild", 0)
	// File and metadata searches must never reuse an incomplete tree.
	query("resolution:40x25", 1)
	query("width:>45", 0)
	query("height:25", 1)
	query("content:\"hello world\"", 1)
	query("content:蓝色会议", 1)
	query("foldersize:>1", 1)
	query("total:2", 1)
	query("count:0", 1)
	query("hello", 1)
	must(os.WriteFile(filepath.Join(folder, "hello2.txt"), []byte("copy"), 0600))
	stamp := time.Now().Add(time.Second)
	must(os.Chtimes(folder, stamp, stamp))
	query("hello", 2)
	must(os.Remove(filepath.Join(folder, "hello2.txt")))
	b.invalidateDirectoryListings(folder)
	query("hello", 1)
	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = b.findFiles(cancelCtx, root, browserListRequest{Search: "*"}, &searchProgress{}, nil); err == nil {
		t.Fatal("cancel ignored")
	}
	if _, err = b.findFiles(ctx, "", browserListRequest{Search: "content:test"}, &searchProgress{}, nil); err == nil {
		t.Fatal("computer-wide content read allowed")
	}
}
func TestExplorerSearchIndex(t *testing.T) {
	base := t.TempDir()
	root := t.TempDir()
	b, err := newFileBrowser(base, "test")
	if err != nil {
		t.Fatal(err)
	}
	ignored := filepath.Join(root, "omit")
	if e := os.Mkdir(ignored, 0700); e != nil {
		t.Fatal(e)
	}
	for _, p := range []string{root, ignored} {
		if e := os.WriteFile(filepath.Join(p, "needle.txt"), []byte("1"), 0600); e != nil {
			t.Fatal(e)
		}
	}
	call := func(action string) {
		payload, _ := json.Marshal(map[string]any{"Action": action, "Roots": []string{root}, "Exclude": []string{ignored}})
		r := httptest.NewRequest("POST", "/files/api/search-settings", bytes.NewReader(payload))
		r.RemoteAddr = "127.0.0.1:1234"
		w := httptest.NewRecorder()
		b.searchSettings(w, r, true)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, local := range []bool{false, true} {
		r := httptest.NewRequest("POST", "/files/api/search-settings", strings.NewReader("{}"))
		w := httptest.NewRecorder()
		b.searchSettings(w, r, local)
		if w.Code != 404 {
			t.Fatal("non-loopback settings exposed")
		}
	}
	wait := func() {
		for i := 0; i < 400; i++ {
			b.search.mu.Lock()
			ok := !b.search.building && b.search.pending != nil
			problem := b.search.problem
			b.search.mu.Unlock()
			if problem != "" {
				t.Fatal(problem)
			}
			if ok {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("index did not finish")
	}
	call("save")
	wait()
	query := func(want int) {
		hits, e := b.findFiles(context.Background(), "", browserListRequest{Search: "needle"}, &searchProgress{}, nil)
		if e != nil || len(hits) != want {
			t.Fatal(e, hits)
		}
	}
	query(1)
	if _, err := os.Stat(filepath.Join(base, "explorer-search", "names.jsonl")); err != nil {
		t.Fatal(err)
	}
	call("pause")
	call("resume")
	wait()
	query(1)
	if err := os.WriteFile(filepath.Join(root, "needle2.txt"), []byte("2"), 0600); err != nil {
		t.Fatal(err)
	}
	b.invalidateDirectoryListings(root)
	query(2)
	call("rebuild")
	wait()
	query(2)
	call("pause")
}
