package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func previewWrite(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func previewPlans(t *testing.T, response *httptest.ResponseRecorder) []transferPreviewResult {
	t.Helper()
	var result struct{ Plans []transferPreviewResult }
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Plans == nil {
		t.Fatal(response.Code, response.Body.String())
	}
	return result.Plans
}

func previewFinished(t *testing.T, response *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var result map[string]any
	lines := bytes.Split(bytes.TrimSpace(response.Body.Bytes()), []byte("\n"))
	if response.Code != 200 || json.Unmarshal(lines[len(lines)-1], &result) != nil || result["Finished"] != true || result["Error"] != nil {
		t.Fatal(response.Code, response.Body.String())
	}
	return result
}

func TestBrowserTransferPreviewDuplicateFolder(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "from", "album"), filepath.Join(root, "to", "album")
	previewWrite(t, filepath.Join(src, "item.txt"), "new")
	previewWrite(t, filepath.Join(dst, "item.txt"), "original")
	item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
	request := func(policy string) transferRequest {
		plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{
			"Action": "move", "Items": []transferItem{item}, "Duplicates": []int{0},
		}, true))
		if len(plans) != 1 || plans[0].Merge || plans[0].ID == "" {
			t.Fatal(plans)
		}
		return transferRequest{transferItem: item, Action: "move", Conflict: "planned", Plan: plans[0].ID, Policies: []string{policy}}
	}
	for _, policy := range []string{"overwrite", "replace"} {
		if w := explorerSettingsRequest(b, "transfer", request(policy), true); w.Code == 200 {
			t.Fatal("duplicate authorized replacement", w.Body.String())
		}
	}
	if result := previewFinished(t, explorerSettingsRequest(b, "transfer", request("skip"), true)); result["Skipped"] != float64(1) {
		t.Fatal(result)
	}
	req := request("rename")
	previewWrite(t, filepath.Join(dst+" (2)", "item.txt"), "late")
	result := previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
	if result["TargetName"] != "album (3)" || result["History"] == nil {
		t.Fatal(result)
	}
	for name, want := range map[string]string{dst: "original", dst + " (2)": "late", dst + " (3)": "new"} {
		if got, err := os.ReadFile(filepath.Join(name, "item.txt")); err != nil || string(got) != want {
			t.Fatal(name, err, string(got))
		}
	}
}

func TestBrowserTransferPreviewMergeHistory(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	for _, local := range []bool{true, false} {
		w := explorerSettingsRequest(b, "boot", nil, local)
		if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"TransferPreview":true`)) {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	root := t.TempDir()
	src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
	for _, name := range []string{"a.txt", "b.txt", "sub/c.txt"} {
		previewWrite(t, filepath.Join(src, name), "new")
		previewWrite(t, filepath.Join(dst, name), "original")
	}
	item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
	// An unavailable source must not suppress other independent selections.
	expired, missing := item, item
	expired.Version = "missing"
	missing.Target = filepath.Join(root, "unused")
	plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{
		"Action": "move", "Items": []transferItem{expired, missing, item},
	}, true))
	if len(plans) != 2 || plans[0].Index != 0 || plans[0].Error == "" || plans[0].ID != "" ||
		plans[1].Index != 2 || !plans[1].Merge || len(plans[1].Conflicts) != 3 || plans[1].ID == "" {
		t.Fatal(plans)
	}
	for i, name := range []string{"a.txt", "b.txt", "sub/c.txt"} {
		c := plans[1].Conflicts[i]
		if c.Rel != name || c.Size != 3 || c.ExistingSize != 8 || c.Modified.IsZero() || c.ExistingModified.IsZero() {
			t.Fatal(c)
		}
	}
	req := transferRequest{transferItem: item, Action: "move", Conflict: "planned", Plan: plans[1].ID, Policies: []string{"rename", "overwrite", "skip"}}
	res := previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
	if res["Skipped"] != float64(1) || res["Copied"] != float64(2) || res["History"] == "" || res["History"] == nil || res["TargetName"] != nil {
		t.Fatal(res)
	}
	check := func(dir, name, want string) {
		t.Helper()
		got, err := os.ReadFile(filepath.Join(dir, name))
		if want == "" && os.IsNotExist(err) {
			return
		}
		if err != nil || string(got) != want {
			t.Fatalf("%s/%s: %q, %v, wanted %q", dir, name, got, err, want)
		}
	}
	check(dst, "a.txt", "original")
	check(dst, "a (2).txt", "new")
	check(dst, "b.txt", "new")
	check(src, "sub/c.txt", "new")
	check(dst, "sub/c.txt", "original")
	for _, redo := range []bool{false, true} {
		w := explorerSettingsRequest(b, "file-history", map[string]any{"ID": res["History"], "Redo": redo}, true)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		if redo {
			check(dst, "a (2).txt", "new")
			check(dst, "b.txt", "new")
		} else {
			check(src, "a.txt", "new")
			check(src, "b.txt", "new")
			check(dst, "a (2).txt", "")
			check(dst, "b.txt", "original")
		}
	}
}

func TestBrowserTransferPreviewReplaceWithoutUndo(t *testing.T) {
	for _, action := range []string{"move", "copy"} {
		b, _ := newFileBrowser(t.TempDir(), "owner")
		root := t.TempDir()
		src, dst := filepath.Join(root, "a.txt"), filepath.Join(root, "b.txt")
		previewWrite(t, src, "new")
		previewWrite(t, dst, "original")
		item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
		plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": action, "Items": []transferItem{item}}, true))
		req := transferRequest{transferItem: item, Action: action, Conflict: "planned", Plan: plans[0].ID, Policies: []string{"replace"}}
		res := previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
		if res["Replaced"] != float64(1) || res["History"] != nil || res["Backup"] != "" || res["Error"] != nil || len(b.fileHistory) != 0 {
			t.Fatal(res)
		}
		if data, err := os.ReadFile(dst); err != nil || string(data) != "new" {
			t.Fatal(err)
		}
	}
}

func TestBrowserTransferPreviewGuards(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "from.txt"), filepath.Join(root, "to.txt")
	previewWrite(t, src, "new")
	previewWrite(t, dst, "old")
	item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
	preview := func(target transferItem) transferRequest {
		t.Helper()
		plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": "copy", "Items": []transferItem{target}}, true))
		if len(plans) != 1 || plans[0].ID == "" || plans[0].Merge || len(plans[0].Conflicts) != 1 || plans[0].Conflicts[0].Rel != "." {
			t.Fatal(plans)
		}
		return transferRequest{transferItem: target, Action: "copy", Conflict: "planned", Plan: plans[0].ID, Policies: []string{"overwrite"}}
	}
	reject := func(req transferRequest) {
		t.Helper()
		if w := explorerSettingsRequest(b, "transfer", req, true); w.Code != 400 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	req := preview(item)
	req.Action = "move"
	reject(req)
	req = preview(item)
	req.Target = filepath.Join(root, "unexpected")
	reject(req)
	req = preview(item)
	req.Version = shortcutTestReference(t, b, src)
	reject(req)
	req = preview(item)
	req.Policies = []string{}
	reject(req)
	req = preview(item)
	req.Policies = []string{"anything"}
	reject(req)
	req = preview(item)
	b.transferPlans[req.Plan].expires = time.Now().Add(-time.Second)
	reject(req)
	req = preview(item)
	explorerSettingsRequest(b, "transfer-preview", map[string]any{"Release": []string{req.Plan}}, true)
	reject(req)
	req = preview(item)
	req.Conflict = "overwrite"
	reject(req)
	same := item
	same.Target = same.Path
	reject(preview(same))
	if data, err := os.ReadFile(dst); err != nil || string(data) != "old" {
		t.Fatal("unapproved replacement", err)
	}
	req = preview(item)
	previewWrite(t, dst, "changed after preview")
	reject(req)
	req = preview(item)
	req.Policies = []string{"rename"}
	previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
	reject(req) // same source and original target still exist, token cannot replay
	if _, err := os.Stat(filepath.Join(root, "to (3).txt")); !os.IsNotExist(err) {
		t.Fatal("plan reused")
	}
}

func TestBrowserTransferPreviewKeepBothAcrossBatches(t *testing.T) {
	for _, action := range []string{"copy", "move"} {
		t.Run(action, func(t *testing.T) {
			b, _ := newFileBrowser(t.TempDir(), "owner")
			root := t.TempDir()
			dst := filepath.Join(root, "target")
			previewWrite(t, filepath.Join(dst, "a.txt"), "original")
			var selection []transferItem
			for i, name := range []string{"a.txt", "a (2).txt", "a (3).txt"} {
				src := filepath.Join(root, fmt.Sprint(i), name)
				previewWrite(t, src, name)
				selection = append(selection, transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: filepath.Join(dst, name)})
			}
			// Leave an unselected sibling behind. Only this selection counts.
			previewWrite(t, filepath.Join(root, "0", "a (5).txt"), "not selected")
			plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": action, "Items": selection[:2]}, true))
			if len(plans) != 1 || plans[0].Index != 0 || plans[0].ID == "" {
				t.Fatal(plans)
			}
			next := map[string]any{"Action": action, "Items": selection[2:], "Continue": plans[0].ID}
			if more := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", next, true)); len(more) != 0 {
				t.Fatal(more)
			}
			// A new, unrelated file after preview must be left untouched.
			previewWrite(t, filepath.Join(dst, "a (4).txt"), "late arrival")
			for i, item := range selection {
				req := transferRequest{transferItem: item, Action: action}
				if i == 0 {
					req.Conflict, req.Plan, req.Policies = "planned", plans[0].ID, []string{"rename"}
				}
				result := previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
				if action == "move" && i == 0 && result["TargetName"] != "a (5).txt" {
					t.Fatal(result)
				}
				if _, err := os.Stat(item.Path); (action == "move") != os.IsNotExist(err) {
					t.Fatal(item.Path, err)
				}
			}
			for name, want := range map[string]string{
				"a.txt": "original", "a (2).txt": "a (2).txt", "a (3).txt": "a (3).txt", "a (4).txt": "late arrival", "a (5).txt": "a.txt",
			} {
				if got, err := os.ReadFile(filepath.Join(dst, name)); err != nil || string(got) != want {
					t.Fatal(name, string(got), err)
				}
			}
			if w := explorerSettingsRequest(b, "transfer-preview", next, true); w.Code != 400 {
				t.Fatal("continued a consumed plan", w.Body.String())
			}
		})
	}
}

func TestBrowserTransferPreviewGuest(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := filepath.Join(t.TempDir(), "private-host-path")
	src, dst := filepath.Join(root, "a"), filepath.Join(root, "b")
	previewWrite(t, filepath.Join(src, "from.txt"), "new")
	previewWrite(t, filepath.Join(dst, "old.txt"), "keep")
	scope, err := toolbox.NewBrowserScope(root)
	if err != nil {
		t.Fatal(err)
	}
	b.scopes["demo"] = scope
	b.config.Roots = []sharedFolder{{ID: "demo", Writable: true}}
	guest := func(session, route string, body any) *httptest.ResponseRecorder {
		t.Helper()
		data, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", "/api/"+route+"?root=demo", bytes.NewReader(data))
		r.Header.Set("X-Hamster-Browser", "1")
		r.AddCookie(&http.Cookie{Name: "hamster_guest_" + b.cookieTag, Value: session})
		w := httptest.NewRecorder()
		b.dispatch(w, r, false, "api/"+route)
		if bytes.Contains(w.Body.Bytes(), []byte(filepath.Base(root))) || bytes.Contains(w.Body.Bytes(), []byte("History")) {
			t.Fatal("host data in guest response", w.Body.String())
		}
		return w
	}
	item := transferItem{Path: "a", Target: "b", Version: shortcutTestReference(t, b, src)}
	preview := func() []transferPreviewResult {
		return previewPlans(t, guest("alice", "transfer-preview", map[string]any{"Action": "move", "Items": []transferItem{item}}))
	}
	plans := preview()
	if len(plans) != 1 || !plans[0].Merge || plans[0].ID == "" || plans[0].Conflicts == nil || len(plans[0].Conflicts) != 0 {
		t.Fatal(plans)
	}
	req := transferRequest{transferItem: item, Action: "move", Conflict: "planned", Plan: plans[0].ID, Policies: []string{}}
	if w := guest("bob", "transfer-preview", map[string]any{"Action": "move", "Items": []transferItem{item}, "Continue": req.Plan}); w.Code != 400 {
		t.Fatal("another guest extended the selection", w.Body.String())
	}
	guest("bob", "transfer-preview", map[string]any{"Release": []string{req.Plan}})
	if guest("bob", "transfer", req).Code != 400 || b.transferPlans[req.Plan] == nil {
		t.Fatal("another guest accessed the plan")
	}
	b.config.Roots[0].Writable = false
	if guest("alice", "transfer", req).Code != 400 || preview()[0].Error == "" {
		t.Fatal("read-only share allowed transfer")
	}
	b.config.Roots[0].Writable = true
	req.Plan = preview()[0].ID
	result := previewFinished(t, guest("alice", "transfer", req))
	if result["TargetName"] != "b" || result["History"] != nil {
		t.Fatal(result)
	}
	previewWrite(t, filepath.Join(src, "old.txt"), "new")
	item.Version = shortcutTestReference(t, b, src)
	req.transferItem = item
	req.Plan = preview()[0].ID
	req.Policies = []string{"replace"}
	if w := guest("alice", "transfer", req); w.Code != 400 {
		t.Fatal("guest disabled replacement backups", w.Body.String())
	}
	if data, err := os.ReadFile(filepath.Join(dst, "old.txt")); err != nil || string(data) != "keep" {
		t.Fatal(err)
	}
}

func TestBrowserTransferPreviewNoConflictDefersSourceCheck(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "source.txt"), filepath.Join(root, "target.txt")
	previewWrite(t, src, "new")
	item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
	// Windows TEMP can be a short-path alias, for which a physical path
	// check is intentionally still required at preview time.
	item.Path = b.references[item.Version].Ref.SnapshotPath()
	preview := func() {
		t.Helper()
		plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": "move", "Items": []transferItem{item}}, true))
		if len(plans) != 0 || len(b.transferPlans) != 0 {
			t.Fatal("unexpected plan", plans)
		}
	}
	previewWrite(t, src, "changed after listing")
	preview()
	if w := explorerSettingsRequest(b, "transfer", transferRequest{transferItem: item, Action: "move"}, true); w.Code != 400 {
		t.Fatal("stale source moved", w.Code, w.Body.String())
	}
	item.Version = shortcutTestReference(t, b, src)
	preview()
	previewWrite(t, dst, "late conflict")
	if w := explorerSettingsRequest(b, "transfer", transferRequest{transferItem: item, Action: "move"}, true); w.Code != 409 {
		t.Fatal("late collision was not rejected", w.Code, w.Body.String())
	}
	if got, err := os.ReadFile(dst); err != nil || string(got) != "late conflict" {
		t.Fatal("late collision overwritten", err)
	}
}

func TestBrowserTransferPreviewCapacity(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "source.txt"), filepath.Join(root, "target.txt")
	previewWrite(t, src, "new")
	previewWrite(t, dst, "old")
	item := transferItem{Path: src, Version: shortcutTestReference(t, b, src), Target: dst}
	preview := func() transferPreviewResult {
		return previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": "copy", "Items": []transferItem{item}}, true))[0]
	}
	first := preview()
	b.transferPlans["full"] = &transferPlan{expires: time.Now().Add(time.Minute), pathBytes: transferPlanPathLimit}
	if p := preview(); p.ID != "" || p.Error == "" || b.transferPlans[first.ID] == nil {
		t.Fatal("capacity must not evict active plans", p)
	}
	b.transferPlans["full"].expires = time.Now().Add(-time.Minute)
	if p := preview(); p.ID == "" || b.transferPlans["full"] != nil {
		t.Fatal("expired plan not reclaimed", p)
	}
	if w := explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": "copy", "Items": make([]transferItem, 65)}, true); w.Code != 400 {
		t.Fatal("accepted oversized selection")
	}
}

func TestBrowserTransferPreviewLargeSelection(t *testing.T) {
	if testing.Short() {
		t.Skip("large collision list")
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	root := t.TempDir()
	src, dst := filepath.Join(root, "from"), filepath.Join(root, "to")
	const count = 693
	for i := 0; i < count; i++ {
		name := fmt.Sprintf("%03d.txt", i)
		previewWrite(t, filepath.Join(src, name), "a")
		previewWrite(t, filepath.Join(dst, name), "b")
	}
	item := transferItem{Path: src, Target: dst, Version: shortcutTestReference(t, b, src)}
	plans := previewPlans(t, explorerSettingsRequest(b, "transfer-preview", map[string]any{"Action": "copy", "Items": []transferItem{item}}, true))
	if len(plans) != 1 || len(plans[0].Conflicts) != count || plans[0].ID == "" {
		t.Fatal("conflict preview truncated")
	}
	req := transferRequest{transferItem: item, Action: "copy", Conflict: "planned", Plan: plans[0].ID, Policies: make([]string, count)}
	for i := range req.Policies {
		req.Policies[i] = "skip"
	}
	res := previewFinished(t, explorerSettingsRequest(b, "transfer", req, true))
	if res["Skipped"] != float64(count) {
		t.Fatal("not all decisions applied")
	}
}
