package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

type transferObserver struct {
	*httptest.ResponseRecorder
	onEvent func([]byte)
}

func (o transferObserver) Write(data []byte) (int, error) {
	n, err := o.ResponseRecorder.Write(data)
	o.onEvent(data)
	return n, err
}

// Exercise the streaming API, not only BrowserMerge. The second file fails or
// is cancelled after a successful replacement of the first file.
func TestBrowserPartialMergeHistory(t *testing.T) {
	for _, stop := range []string{"conflict", "cancel"} {
		t.Run(stop, func(t *testing.T) {
			b, err := newFileBrowser(t.TempDir(), "owner")
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			src, dst := filepath.Join(dir, "from"), filepath.Join(dir, "to")
			for _, p := range []string{src, dst} {
				if err := os.Mkdir(p, 0700); err != nil {
					t.Fatal(err)
				}
			}
			a, bfile := filepath.Join(src, "a.txt"), filepath.Join(src, "b.txt")
			outA, outB := filepath.Join(dst, "a.txt"), filepath.Join(dst, "b.txt")
			for p, v := range map[string]string{a: "new", bfile: "pending", outA: "old"} {
				if err := os.WriteFile(p, []byte(v), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if stop == "conflict" {
				if err := os.Mkdir(outB, 0700); err != nil {
					t.Fatal(err)
				}
			}
			body, _ := json.Marshal(map[string]string{"Action": "move", "Conflict": "overwrite", "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src)})
			req := httptest.NewRequest("POST", "/files/api/transfer", bytes.NewReader(body))
			var control string
			var finished struct {
				Finished, Cancelled          bool
				Error, History, Backup       string
				CompletedPaths, PendingPaths []string
			}
			var cancelled bool
			w := transferObserver{httptest.NewRecorder(), func(line []byte) {
				var event struct {
					Control, Phase string
					Finished       bool
					Done, Total    int64
				}
				if err := json.Unmarshal(line, &event); err != nil {
					t.Fatal(err)
				}
				if event.Control != "" {
					control = event.Control
				}
				if event.Finished {
					if err := json.Unmarshal(line, &finished); err != nil {
						t.Fatal(err)
					}
				}
				if stop == "cancel" && !cancelled && event.Phase == "copy" && event.Total > 0 && event.Done == event.Total {
					if _, err := os.Lstat(a); !os.IsNotExist(err) {
						t.Fatal("first item not committed")
					}
					reply := explorerSettingsRequest(b, "transfer-control", map[string]any{"ID": control, "Cancel": true}, true)
					if reply.Code != 200 {
						t.Fatal(reply.Code, reply.Body.String())
					}
					cancelled = true
				}
			}}
			b.transfer(w, req, true)
			if !finished.Finished || finished.Error == "" || finished.History == "" || finished.Backup == "" || finished.Cancelled != (stop == "cancel") {
				t.Fatalf("wrong final result: %+v; %s", finished, w.Body.String())
			}
			if len(finished.CompletedPaths) != 1 || filepath.Base(finished.CompletedPaths[0]) != "a.txt" || len(finished.PendingPaths) != 1 || filepath.Base(finished.PendingPaths[0]) != "b.txt" {
				t.Fatalf("wrong partial item list: %+v", finished)
			}
			check := func(p, v string) {
				t.Helper()
				data, err := os.ReadFile(p)
				if err != nil || string(data) != v {
					t.Fatalf("%s: %v, got %q, want %q", p, err, data, v)
				}
			}
			check(outA, "new")
			check(bfile, "pending")
			check(filepath.Join(finished.Backup, "a.txt"), "old")
			for _, redo := range []bool{false, true} {
				answer := explorerSettingsRequest(b, "file-history", map[string]any{"ID": finished.History, "Redo": redo}, true)
				if answer.Code != 200 {
					t.Fatal(answer.Code, answer.Body.String())
				}
				check(bfile, "pending")
				if !redo {
					check(a, "new")
					check(outA, "old")
				} else {
					check(outA, "new")
					if _, e := os.Stat(a); !os.IsNotExist(e) {
						t.Fatal("source still exists")
					}
				}
			}
		})
	}
}
