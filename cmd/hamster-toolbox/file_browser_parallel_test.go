package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Stop the actual HTTP stream at a deterministic point. A mutation that
// merely waits for the transfer to finish cannot satisfy these tests.
func holdBrowserTransfer(t *testing.T, b *fileBrowser, route string, body any, atCopy bool) (string, func() *httptest.ResponseRecorder) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(t.Context(), "POST", "/files/api/"+route, bytes.NewReader(data))
	req.Header.Set("X-Hamster-Browser", "1")
	ready, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var once sync.Once
	var control string
	w := transferObserver{httptest.NewRecorder(), func(line []byte) {
		var event struct{ Control, Phase string }
		if json.Unmarshal(line, &event) != nil {
			return
		}
		if event.Control != "" {
			control = event.Control
		}
		if atCopy && event.Phase == "copy" || !atCopy && event.Control != "" {
			once.Do(func() {
				close(ready)
				<-release
			})
		}
	}}
	go func() {
		defer close(done)
		b.dispatch(w, req, true, "api/"+route)
	}()
	resume := sync.OnceFunc(func() { close(release) })
	wait := func() {
		t.Helper()
		resume()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("transfer did not release")
		}
	}
	t.Cleanup(wait)
	select {
	case <-ready:
	case <-done:
		t.Fatalf("transfer stopped before checkpoint: %d %s", w.Code, w.Body.String())
	case <-time.After(5 * time.Second):
		t.Fatal("no transfer checkpoint")
	}
	return control, func() *httptest.ResponseRecorder {
		t.Helper()
		wait()
		return w.ResponseRecorder
	}
}

func parallelBrowserMutation(t *testing.T, b *fileBrowser, action, path, name, share string, want int) string {
	t.Helper()
	version := ""
	if action != "create" && action != "mkdir" {
		version = shortcutTestReference(t, b, path)
	}
	local := share == ""
	if !local {
		rel, err := filepath.Rel(share, path)
		if err != nil {
			t.Fatal(err)
		}
		path = filepath.ToSlash(rel)
	}
	data, err := json.Marshal(map[string]any{"Action": action, "Path": path, "Name": name, "Version": version, "Permanent": true})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "/api/mutate?root=demo", bytes.NewReader(data))
	req.Header.Set("X-Hamster-Browser", "1")
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.dispatch(w, req, local, "api/mutate")
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatalf("%s %q blocked behind a stalled transfer", action, path)
	}
	if w.Code != want {
		t.Fatalf("%s %q: got %d, want %d: %s", action, path, w.Code, want, w.Body.String())
	}
	if want == http.StatusConflict {
		if msg := strings.TrimSpace(w.Body.String()); msg != "此项目正用于传输，请等待传输完成后重试" {
			t.Fatalf("unexpected conflict for %q: %s", path, msg)
		}
		return ""
	}
	var result struct {
		OK      bool
		History string
	}
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.OK {
		t.Fatalf("mutation failed: %s", w.Body.String())
	}
	return result.History
}

func TestBrowserParallelMutationsDuringMove(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	src := filepath.Join(root, "in", "album")
	dst := filepath.Join(root, "out", "album")
	child := filepath.Join(src, "photo.txt")
	sibling := src + "2"
	other := filepath.Join(root, "out", "other.txt")
	previewWrite(t, child, "incoming")
	previewWrite(t, sibling, "sibling")
	previewWrite(t, other, "unrelated")
	scope, err := toolbox.NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	b.scopes["demo"] = scope
	b.config.Roots = []sharedFolder{{ID: "demo", Writable: true}}
	_, finish := holdBrowserTransfer(t, b, "transfer", map[string]string{
		"Action": "move", "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src),
	}, false)

	// Siblings on both sides are free, even if one name starts with "album".
	renameID := parallelBrowserMutation(t, b, "rename", sibling, "renamed", "", 200)
	parallelBrowserMutation(t, b, "create", filepath.Dir(dst), "fresh.txt", "", 200)
	parallelBrowserMutation(t, b, "delete", filepath.Join(root, "out", "fresh.txt"), "", "", 200)
	parallelBrowserMutation(t, b, "rename", src, "changed", "", 409)
	parallelBrowserMutation(t, b, "delete", child, "", "", 409)
	parallelBrowserMutation(t, b, "create", src, "changed.txt", "", 409)
	parallelBrowserMutation(t, b, "delete", filepath.Dir(src), "", "", 409)
	parallelBrowserMutation(t, b, "rename", filepath.Dir(dst), "elsewhere", "", 409)
	parallelBrowserMutation(t, b, "rename", other, filepath.Base(dst), "", 409)
	// A shared path and a local path must see the same reservation.
	parallelBrowserMutation(t, b, "delete", child, "", root, 409)
	parallelBrowserMutation(t, b, "create", filepath.Dir(dst), "guest.txt", root, 200)

	result := previewFinished(t, finish())
	moveID, _ := result["History"].(string)
	if moveID == "" || renameID == "" || moveID == renameID {
		t.Fatalf("lost operation history: move=%q rename=%q", moveID, renameID)
	}
	check := func(path, value string) {
		t.Helper()
		if got, err := os.ReadFile(path); err != nil || string(got) != value {
			t.Fatalf("wrong file %s: %q %v", path, got, err)
		}
	}
	out := filepath.Join(dst, "photo.txt")
	check(out, "incoming")
	check(other, "unrelated")
	check(filepath.Join(root, "out", "guest.txt"), "")
	if _, err := os.Stat(filepath.Join(root, "out", "fresh.txt")); !os.IsNotExist(err) {
		t.Fatal("unrelated deletion was not committed")
	}
	// Both operations are moves, so replay never invokes the system bin.
	for _, id := range []string{moveID, renameID} {
		if w := explorerSettingsRequest(b, "file-history", map[string]string{"ID": id}, true); w.Code != 200 {
			t.Fatalf("failed to undo %s: %s", id, w.Body.String())
		}
	}
	check(child, "incoming")
	check(sibling, "sibling")
	parallelBrowserMutation(t, b, "rename", src, "released", "", 200)
	parallelBrowserMutation(t, b, "rename", other, filepath.Base(dst), "", 200)
}

func TestBrowserParallelMutationsKeepBoth(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	src, dir := filepath.Join(t.TempDir(), "a.txt"), t.TempDir()
	dst, other := filepath.Join(dir, "a.txt"), filepath.Join(dir, "b.txt")
	previewWrite(t, src, "incoming")
	previewWrite(t, dst, "old")
	previewWrite(t, filepath.Join(dir, "a (2).txt"), "also old")
	previewWrite(t, other, "unrelated")
	// At the first byte report, the actual destination has been allocated.
	_, finish := holdBrowserTransfer(t, b, "transfer", map[string]string{
		"Action": "copy", "Path": src, "Target": dst, "Conflict": "rename", "Version": shortcutTestReference(t, b, src),
	}, true)
	parallelBrowserMutation(t, b, "rename", other, "a (3).txt", "", 409)
	parallelBrowserMutation(t, b, "rename", other, "available.txt", "", 200)
	previewFinished(t, finish())
	if got, err := os.ReadFile(filepath.Join(dir, "a (3).txt")); err != nil || string(got) != "incoming" {
		t.Fatalf("wrong keep-both target: %s %v", got, err)
	}
}

func TestBrowserParallelMutationsDuringCopyBatch(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	src, dst := t.TempDir(), t.TempDir()
	var items []map[string]string
	for _, name := range []string{"one.txt", "two.txt"} {
		p := filepath.Join(src, name)
		previewWrite(t, p, name)
		items = append(items, map[string]string{"Path": p, "Version": shortcutTestReference(t, b, p)})
	}
	_, finish := holdBrowserTransfer(t, b, "transfer-batch", map[string]any{"Items": items, "Target": dst}, false)
	parallelBrowserMutation(t, b, "create", dst, "unrelated.txt", "", 200)
	parallelBrowserMutation(t, b, "delete", items[1]["Path"], "", "", 409)
	parallelBrowserMutation(t, b, "create", dst, "two.txt", "", 409)
	if result := previewFinished(t, finish()); result["Copied"] != float64(2) || result["PartialError"] != nil {
		t.Fatal(result)
	}
}

func TestBrowserParallelMutationsPauseCancel(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	src, dir := filepath.Join(t.TempDir(), "incoming.txt"), t.TempDir()
	previewWrite(t, src, "incoming")
	control, finish := holdBrowserTransfer(t, b, "transfer", map[string]string{
		"Action": "copy", "Path": src, "Target": filepath.Join(dir, "out.txt"), "Version": shortcutTestReference(t, b, src),
	}, true)
	command := func(key string) {
		t.Helper()
		w := explorerSettingsRequest(b, "transfer-control", map[string]any{"ID": control, key: true}, true)
		if w.Code != 200 {
			t.Fatalf("%s failed: %s", key, w.Body.String())
		}
	}
	command("Paused")
	staging, err := os.ReadDir(dir)
	if err != nil || len(staging) != 1 || !strings.HasPrefix(staging[0].Name(), ".toolbox-copy-") {
		t.Fatalf("expected a private staging folder: %v %v", staging, err)
	}
	parallelBrowserMutation(t, b, "rename", filepath.Join(dir, staging[0].Name()), "new", "", 409)
	parallelBrowserMutation(t, b, "create", dir, "out.txt", "", 409)
	parallelBrowserMutation(t, b, "create", dir, "sibling.txt", "", 200)
	command("Cancel")
	w := finish()
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"Cancelled":true`) {
		t.Fatal(w.Code, w.Body.String())
	}
	if remaining, err := os.ReadDir(dir); err != nil || len(remaining) != 1 || remaining[0].Name() != "sibling.txt" {
		t.Fatalf("unexpected files after cancellation: %v %v", remaining, err)
	}
	parallelBrowserMutation(t, b, "rename", src, "released.txt", "", 200)
	parallelBrowserMutation(t, b, "create", dir, "out.txt", "", 200)
}
