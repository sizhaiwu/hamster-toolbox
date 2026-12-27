package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserTransferTargetName(t *testing.T) {
	for _, tc := range []struct {
		name, action, policy, want string
	}{
		{"normal", "move", "", "文档.txt"},
		{"keep-both", "move", "rename", "文档 (3).txt"},
		{"guest", "move", "rename", "文档 (3).txt"},
		{"replace", "move", "overwrite", "文档.txt"},
		{"merge", "move", "skip", "folder"},
		{"skipped", "move", "skip", ""},
		{"failed", "move", "overwrite", ""},
		{"cancelled", "move", "", ""},
		{"copy", "copy", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b, err := newFileBrowser(t.TempDir(), "owner")
			if err != nil {
				t.Fatal(err)
			}
			root := t.TempDir()
			out := filepath.Join(root, "out")
			mkdir := func(path string) {
				t.Helper()
				if err := os.Mkdir(path, 0700); err != nil {
					t.Fatal(err)
				}
			}
			write := func(path, value string) {
				t.Helper()
				if err := os.WriteFile(path, []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			mkdir(out)
			src, dst := filepath.Join(root, "source.txt"), filepath.Join(out, "文档.txt")
			if tc.name == "merge" {
				src, dst = filepath.Join(root, "album"), filepath.Join(out, "folder")
				mkdir(src)
				mkdir(dst)
				write(filepath.Join(src, "child.txt"), "new")
			} else {
				write(src, "new")
				if tc.policy != "" {
					write(dst, "old")
				}
				if tc.policy == "rename" {
					write(filepath.Join(out, "文档 (2).txt"), "occupied")
				}
			}
			req := map[string]string{"Action": tc.action, "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src), "Conflict": tc.policy}
			if tc.policy == "overwrite" {
				req["Expected"] = shortcutTestReference(t, b, dst)
				if tc.name == "failed" {
					write(dst, "changed during confirmation")
				}
			}
			local := tc.name != "guest"
			if !local {
				scope, err := toolbox.NewBrowserScope(root)
				if err != nil {
					t.Fatal(err)
				}
				b.scopes["share"] = scope
				b.config.Roots = []sharedFolder{{ID: "share", Writable: true}}
				req["Path"], req["Target"] = "source.txt", "out/文档.txt"
			}
			body, _ := json.Marshal(req)
			r := httptest.NewRequest("POST", "/api/transfer?root=share", bytes.NewReader(body))
			r.Header.Set("X-Hamster-Browser", "1")
			var result map[string]any
			w := transferObserver{httptest.NewRecorder(), func(line []byte) {
				var event map[string]any
				if err := json.Unmarshal(line, &event); err != nil {
					t.Fatal(err)
				}
				if event["Finished"] == true {
					result = event
				} else if _, ok := event["TargetName"]; ok {
					t.Fatal("destination reported before commit")
				}
				if id, ok := event["Control"]; ok && tc.name == "cancelled" {
					reply := explorerSettingsRequest(b, "transfer-control", map[string]any{"ID": id, "Cancel": true}, true)
					if reply.Code != 200 {
						t.Fatal(reply.Code, reply.Body.String())
					}
				}
			}}
			b.dispatch(w, r, local, "api/transfer")
			if w.Code != 200 || result == nil {
				t.Fatal(w.Code, w.Body.String())
			}
			if _, failed := result["Error"]; failed != (tc.name == "failed" || tc.name == "cancelled") ||
				(result["Cancelled"] == true) != (tc.name == "cancelled") || (result["Skipped"] == float64(1)) != (tc.name == "skipped") {
				t.Fatal(result)
			}
			got, present := result["TargetName"]
			if tc.want == "" {
				if present {
					t.Fatalf("unexpected selection: %v", result)
				}
				return
			}
			if got != tc.want {
				t.Fatalf("want only destination basename %q, got %v", tc.want, result)
			}
			target := filepath.Join(out, tc.want)
			if tc.name == "merge" {
				target = filepath.Join(target, "child.txt")
			}
			if data, err := os.ReadFile(target); err != nil || string(data) != "new" {
				t.Fatalf("wrong target %s: %q, %v", target, data, err)
			}
			if _, err := os.Stat(src); !os.IsNotExist(err) {
				t.Fatalf("source remains after move: %v", err)
			}
		})
	}
}
