package main

import (
	"encoding/json"
	"io"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBrowserParallelUpload(t *testing.T) {
	for _, mode := range []string{"upload", "upload-chunk"} {
		t.Run(mode, func(t *testing.T) {
			b, err := newFileBrowser(t.TempDir(), "test")
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			name := "new.txt"
			other := filepath.Join(dir, "other.txt")
			previewWrite(t, other, "other")
			query := "?name=" + name + "&path=" + url.QueryEscape(dir)
			var session struct{ ID string }
			if mode == "upload-chunk" {
				init := upgradeJSON(b, "upload-init", map[string]any{"Path": dir, "RelativePath": name, "Size": 2})
				if err := json.Unmarshal(init.Body.Bytes(), &session); err != nil || session.ID == "" {
					t.Fatal("upload init", init.Body.String())
				}
				query = "?id=" + session.ID + "&offset=0"
			}
			reader, writer := io.Pipe()
			defer writer.Close()
			req := httptest.NewRequestWithContext(t.Context(), "POST", "/files/api/"+mode+query, reader)
			req.ContentLength = 2
			req.Header.Set("X-Hamster-Browser", "1")
			w := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				defer reader.Close()
				b.dispatch(w, req, true, "api/"+mode)
			}()
			// The server must be reading the body before we attempt edits.
			if _, err := io.WriteString(writer, "a"); err != nil {
				<-done
				t.Fatal(err, w.Body.String())
			}
			parts, _ := filepath.Glob(filepath.Join(dir, ".toolbox-upload-*"))
			if len(parts) != 1 {
				t.Fatal("missing upload part", parts)
			}
			parallelBrowserMutation(t, b, "delete", parts[0], "", "", 409)
			parallelBrowserMutation(t, b, "rename", other, name, "", 409)
			parallelBrowserMutation(t, b, "rename", other, "renamed.txt", "", 200)
			parallelBrowserMutation(t, b, "delete", filepath.Join(dir, "renamed.txt"), "", "", 200)
			if _, err := io.WriteString(writer, "b"); err != nil {
				t.Fatal(err)
			}
			writer.Close()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("upload blocked")
			}
			if w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			if session.ID != "" {
				finish := upgradeJSON(b, "upload-finish?id="+session.ID, map[string]any{})
				if finish.Code != 200 {
					t.Fatal(finish.Body.String())
				}
			}
			if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != "ab" {
				t.Fatal("upload corrupted", string(data), err)
			}
			parallelBrowserMutation(t, b, "rename", filepath.Join(dir, name), "done.txt", "", 200)
		})
	}
}
