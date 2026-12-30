package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowsNewCatalog(t *testing.T) {
	var c shellNewCatalog
	start := time.Now()
	types := c.list()
	t.Log("first scan", time.Since(start))
	if len(types) == 0 {
		t.Fatal("missing shortcut wizard")
	}
	seen := map[string]bool{}
	for _, item := range types {
		if seen[item.Extension] || item.Key == "" || item.Label == "" {
			t.Fatal("invalid entry", item.Extension)
		}
		seen[item.Extension] = true
		t.Log(item.Extension, item.Label, "app", item.launch != nil, "template", item.template != "", "bytes", len(item.data))
	}
	if !seen[".lnk"] || seen[".txt"] {
		t.Fatal("bad shortcut/text entries")
	}
	if &c.list()[0] != &types[0] {
		t.Fatal("not cached")
	}
}

func TestWindowsNewCommand(t *testing.T) {
	dst := `C:\A & B\%1 %L\新建 文件.doc`
	app := `C:\My App\Create.exe`
	cmd := newShellCommand([]string{app, "%1", "/path=%L", "%l"}, dst)
	if cmd.Path != app || cmd.Dir != filepath.Dir(app) || len(cmd.Args) != 4 ||
		cmd.Args[1] != dst || cmd.Args[2] != "/path="+dst || cmd.Args[3] != dst {
		t.Fatal("invalid registered arguments", cmd.Args)
	}
	cmd = newShellCommand([]string{app, "--new-file=doc"}, dst)
	if cmd.Dir != filepath.Dir(dst) || len(cmd.Args) != 2 {
		t.Fatal("missing application destination")
	}
	for _, command := range []string{"", `"%SystemRoot%\System32\cmd.exe" /c %1`, `"\\server\share\app.exe" %1`} {
		if _, ok := newApplication(command); ok {
			t.Fatal("unexpected application", command)
		}
	}
}

func TestWindowsNewFiles(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(t.TempDir(), "new-test")
	if err != nil {
		t.Fatal(err)
	}
	template := filepath.Join(dir, "template.xlsx")
	if err := os.WriteFile(template, []byte("example data"), 0600); err != nil {
		t.Fatal(err)
	}
	items := map[string]shellNewType{}
	addPackageNewTypes(items, dir, "Test", []byte(`<Package xmlns:u="example"><u:FileType u:ShellNewFileName="template.xlsx" u:ShellNewDisplayName="表格">.XLSX</u:FileType><u:FileType u:ShellNewFileName="../escape">.bad</u:FileType></Package>`))
	if len(items) != 1 || items[".xlsx"].template != template {
		t.Fatal("package types")
	}
	var archive bytes.Buffer
	if err := zip.NewWriter(&archive).Close(); err != nil {
		t.Fatal(err)
	}
	launches := 0
	b.newFiles = shellNewCatalog{refresh: time.Now().Add(time.Hour), types: []shellNewType{
		items[".xlsx"], {Key: "zip", Label: "压缩包", Extension: ".zip", data: archive.Bytes()},
		{Key: "empty", Label: "文档", Extension: ".docx"},
		{Key: "app", Label: "App", Extension: ".app", launch: func(string) error { launches++; return nil }},
	}}
	request := func(route string, body map[string]any, owner, loopback bool) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", "/files/api/"+route, bytes.NewReader(data))
		if loopback {
			r.RemoteAddr = "127.0.0.1:9570"
		}
		r.Header.Set("X-Hamster-Browser", "1")
		w := httptest.NewRecorder()
		b.dispatch(w, r, owner, "api/"+route)
		return w
	}
	menu := map[string]any{"Action": "new-types"}
	w := request("explorer-shell", menu, true, true)
	if w.Code != 200 || strings.Contains(w.Body.String(), "template.xlsx") || !strings.Contains(w.Body.String(), "表格") {
		t.Fatal(w.Body.String())
	}
	create := map[string]any{"Action": "create", "NewType": "app", "Path": dir, "AutoName": true}
	for _, p := range [][2]bool{{false, true}, {true, false}} {
		if request("explorer-shell", menu, p[0], p[1]).Code == 200 || request("mutate", create, p[0], p[1]).Code == 200 {
			t.Fatal("non-local registration access")
		}
	}
	create["Name"] = "injected.exe"
	if request("mutate", create, true, true).Code == 200 || launches != 0 {
		t.Fatal("name override")
	}
	delete(create, "Name")
	if w = request("mutate", create, true, true); w.Code != 200 || launches != 1 || !strings.Contains(w.Body.String(), "Launched") {
		t.Fatal(w.Body.String())
	}
	create["NewType"] = "unknown"
	if request("mutate", create, true, true).Code == 200 {
		t.Fatal("unknown key accepted")
	}
	for _, key := range []string{items[".xlsx"].Key, items[".xlsx"].Key, "zip", "empty"} {
		create["NewType"] = key
		if w = request("mutate", create, true, true); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	for _, name := range []string{"新建 表格.xlsx", "新建 表格 (2).xlsx"} {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(data) != "example data" {
			t.Fatal(name, err)
		}
	}
	if info, err := os.Stat(filepath.Join(dir, "新建 文档.docx")); err != nil || info.Size() != 0 {
		t.Fatal("empty type", err)
	}
	z, err := zip.OpenReader(filepath.Join(dir, "新建 压缩包.zip"))
	if err != nil {
		t.Fatal(err)
	}
	z.Close()
	if err := os.Remove(template); err != nil {
		t.Fatal(err)
	}
	create["NewType"] = items[".xlsx"].Key
	if request("mutate", create, true, true).Code == 200 {
		t.Fatal("missing template created empty document")
	}
}
