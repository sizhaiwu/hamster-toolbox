package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func testLease(t *testing.T, b *fileBrowser, req referenceLeaseRequest) string {
	t.Helper()
	w := upgradeJSON(b, "transfer-lease", req)
	var result struct{ ID string }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	return result.ID
}

func TestTransferLeasePaneRefreshAndClipboard(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	src, dst := filepath.Join(t.TempDir(), "file.txt"), t.TempDir()
	previewWrite(t, src, "source")
	w := upgradeJSON(b, "list", browserListRequest{Path: filepath.Dir(src), Live: true, PageSize: 50})
	var page struct {
		Entries        []browserEntry
		ReferenceBatch string
	}
	if json.Unmarshal(w.Body.Bytes(), &page) != nil || page.ReferenceBatch == "" || len(page.Entries) != 1 {
		t.Fatal(w.Code, w.Body.String())
	}
	key := page.Entries[0].Version
	view := testLease(t, b, referenceLeaseRequest{Batch: page.ReferenceBatch})
	if view == "" {
		t.Fatal("no pane lease")
	}
	// Fill the ordinary queue from other panes. The left pane and then
	// its clipboard must keep the original reference independently.
	for i := range 10 {
		refs := make([]pendingBrowserReference, 1000)
		for j := range refs {
			refs[j].version = fmt.Sprintf("%d-%d", i, j)
		}
		b.publishBrowserReferences(refs)
	}
	if !b.referenceLeases.pins[key].detached {
		t.Fatal("ordinary cache was not exhausted")
	}
	clip := testLease(t, b, referenceLeaseRequest{Versions: []string{key, key}})
	testLease(t, b, referenceLeaseRequest{Release: []string{view}})
	task := testLease(t, b, referenceLeaseRequest{Versions: []string{key}})
	testLease(t, b, referenceLeaseRequest{Release: []string{clip}})
	if clip == "" || task == "" || b.referenceLeases.count != 1 {
		t.Fatal(b.referenceLeases.count)
	}
	item := transferItem{Path: src, Target: filepath.Join(dst, "file.txt"), Version: key}
	plans := previewPlans(t, upgradeJSON(b, "transfer-preview", map[string]any{"Action": "move", "Items": []transferItem{item}, "Lease": task}))
	if len(plans) != 0 {
		t.Fatal(plans)
	}
	previewFinished(t, upgradeJSON(b, "transfer", transferRequest{Action: "move", transferItem: item}))
	testLease(t, b, referenceLeaseRequest{Release: []string{task}})
	if _, ok := b.references[key]; ok || len(b.referenceLeases.pins) != 0 || b.referenceLeases.count != 0 {
		t.Fatal("leaked released version")
	}
	if data, err := os.ReadFile(item.Target); err != nil || string(data) != "source" {
		t.Fatal(err)
	}
}

func TestTransferLeaseLargeListingChurn(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	left, right := filepath.Join(t.TempDir(), "item"), filepath.Join(t.TempDir(), "item")
	for _, p := range []string{left, right} {
		previewWrite(t, p, "file")
	}
	for i := range 9 {
		path := right
		if i == 0 {
			path = left
		}
		ref, err := toolbox.CaptureBrowserItem(path)
		if err != nil {
			t.Fatal(err)
		}
		batch := make([]pendingBrowserReference, 1001)
		for j := range batch {
			batch[j] = pendingBrowserReference{fmt.Sprintf("%d-%d", i, j), ref}
		}
		b.publishBrowserReferences(batch)
	}
	if len(b.references) != 4004 || b.references["0-0"].Ref == nil || b.references["8-0"].Ref == nil {
		t.Fatal("one directory's refreshes displaced the other pane")
	}
}

func TestTransferLeaseRenewAndValidatePlan(t *testing.T) {
	for _, change := range []string{"none", "source", "target", "expired", "released", "unrelated"} {
		t.Run(change, func(t *testing.T) {
			b, _ := newFileBrowser(t.TempDir(), "owner")
			src, dst := filepath.Join(t.TempDir(), "file.txt"), filepath.Join(t.TempDir(), "file.txt")
			previewWrite(t, src, "new")
			previewWrite(t, dst, "old")
			item := transferItem{Path: src, Target: dst, Version: shortcutTestReference(t, b, src)}
			key := item.Version
			if change == "unrelated" {
				key = shortcutTestReference(t, b, dst)
			}
			id := testLease(t, b, referenceLeaseRequest{Versions: []string{key}})
			plans := previewPlans(t, upgradeJSON(b, "transfer-preview", map[string]any{"Action": "move", "Items": []transferItem{item}, "Lease": id}))
			if id == "" || len(plans) != 1 || plans[0].ID == "" {
				t.Fatal(plans)
			}
			p := b.transferPlans[plans[0].ID]
			p.expires = time.Now().Add(-time.Minute)
			// Model a 22-minute pause while an earlier item holds the
			// operation lock. No renewal should ever replace the snapshot.
			old := b.references[key]
			old.At = time.Now().Add(-22 * time.Minute)
			b.references[key] = old
			l := b.referenceLeases.active[id]
			l.expires = old.At.Add(referenceLeaseTTL)
			b.operations.Lock()
			for tick := 1; tick <= 10; tick++ {
				b.mu.Lock()
				b.updateReferenceLease(l.owner, referenceLeaseRequest{Renew: []string{id}}, old.At.Add(time.Duration(2*tick)*time.Minute))
				b.mu.Unlock()
			}
			testLease(t, b, referenceLeaseRequest{Renew: []string{id}})
			b.operations.Unlock()
			if fresh := b.references[key]; fresh.Ref != old.Ref || !fresh.At.After(old.At) {
				t.Fatal("renewal lost original identity")
			}
			switch change {
			case "source", "target":
				path := src
				if change == "target" {
					path = dst
				}
				st, err := os.Stat(path)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(path, path+".old"); err != nil {
					t.Fatal(err)
				}
				previewWrite(t, path, "XXX")
				if err := os.Chtimes(path, st.ModTime(), st.ModTime()); err != nil {
					t.Fatal(err)
				}
			case "expired":
				b.referenceLeases.active[id].expires = time.Now().Add(-time.Second)
				testLease(t, b, referenceLeaseRequest{Renew: []string{id}})
			case "released":
				testLease(t, b, referenceLeaseRequest{Release: []string{id}})
			}
			req := transferRequest{Action: "move", transferItem: item, Conflict: "planned", Plan: plans[0].ID, Policies: []string{"replace"}}
			w := upgradeJSON(b, "transfer", req)
			if change == "none" {
				previewFinished(t, w)
				if got, err := os.ReadFile(dst); err != nil || string(got) != "new" {
					t.Fatal(err, string(got))
				}
				if upgradeJSON(b, "transfer", req).Code == 200 {
					t.Fatal("plan replay succeeded")
				}
				return
			}
			if w.Code != 400 {
				t.Fatal(w.Code, w.Body.String())
			}
			for path, want := range map[string]string{src: "new", dst: "old"} {
				if change == "source" && path == src || change == "target" && path == dst {
					want = "XXX"
				}
				if got, err := os.ReadFile(path); err != nil || string(got) != want {
					t.Fatal(err, string(got))
				}
			}
		})
	}
}

func TestTransferLeaseLimits(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	f := filepath.Join(t.TempDir(), "item")
	previewWrite(t, f, "old")
	key := shortcutTestReference(t, b, f)
	req := referenceLeaseRequest{Versions: []string{key}}
	if w := explorerSettingsRequest(b, "transfer-lease", req, false); w.Code == 200 {
		t.Fatal("shared session created local lease")
	}
	id := testLease(t, b, req)
	b.updateReferenceLease(transferOwner{local: true, user: "another"}, referenceLeaseRequest{Release: []string{id}}, time.Now())
	if b.referenceLeases.active[id] == nil {
		t.Fatal("different owner released a lease")
	}
	next := shortcutTestReference(t, b, f)
	if testLease(t, b, referenceLeaseRequest{Append: id, Versions: []string{key, next}}) != id || b.referenceLeases.count != 2 {
		t.Fatal("chunk retention failed")
	}
	testLease(t, b, referenceLeaseRequest{Release: []string{id}})
	old := b.references[key]
	old.At = time.Now().Add(-16 * time.Minute)
	b.references[key] = old
	if testLease(t, b, req) != "" || b.referenceLeases.count != 0 {
		t.Fatal("revived expired version")
	}
	if testLease(t, b, referenceLeaseRequest{Append: id, Versions: []string{next}}) != "" {
		t.Fatal("revived released lease")
	}
	b.referenceLeases.count = referenceVersionLimit
	if testLease(t, b, referenceLeaseRequest{Versions: []string{next}}) != "" {
		t.Fatal("budget exceeded")
	}
}

func TestTransferLeaseBatchCannotReviveOrCrossOwners(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	f := filepath.Join(t.TempDir(), "item")
	previewWrite(t, f, "old")
	ref, err := toolbox.CaptureBrowserItem(f)
	if err != nil {
		t.Fatal(err)
	}
	b.publishBrowserReferences([]pendingBrowserReference{{"live", ref}, {"old", ref}, {"gone", ref}})
	b.pageReferences.batches = append(b.pageReferences.batches, browserReferenceBatch{})
	delete(b.references, "gone")
	old := b.references["old"]
	old.At = time.Now().Add(-16 * time.Minute)
	b.references["old"] = old
	req := referenceLeaseRequest{Batch: "live"}
	other := transferOwner{local: true, user: "another"}
	if b.updateReferenceLease(other, req, time.Now()) != "" || b.updateReferenceLease(other, referenceLeaseRequest{Versions: []string{"live"}}, time.Now()) != "" {
		t.Fatal("acquired another owner's references")
	}
	id := testLease(t, b, req)
	if id == "" || b.referenceLeases.count != 1 {
		t.Fatal("batch did not retain only the live reference")
	}
	testLease(t, b, referenceLeaseRequest{Renew: []string{id}})
	if _, ok := b.references["gone"]; ok || b.references["old"].At != old.At {
		t.Fatal("revived an invalid reference")
	}
	testLease(t, b, referenceLeaseRequest{Release: []string{id}})
	if b.referenceLeases.count != 0 || len(b.referenceLeases.pins) != 0 {
		t.Fatal("unbalanced release")
	}
}
