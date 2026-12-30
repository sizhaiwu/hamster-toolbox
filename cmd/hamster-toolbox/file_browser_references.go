package main

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type pendingBrowserReference struct {
	version string
	ref     *toolbox.BrowserItemRef
}

// For a large local NTFS page, overlap fresh attribute reads instead of
// waiting for a cold drive once per child. Only ordinary enumerated entries
// have a pinned ID. Keep shares and fallback validation on the caller.
var listingReadSlots = make(chan struct{}, 3)

func capturePageReferences(ctx context.Context, page []browserEntry, scope *toolbox.BrowserScope) []*toolbox.BrowserItemRef {
	refs := make([]*toolbox.BrowserItemRef, len(page))
	var next atomic.Uint64
	readLocal := func() {
		for ctx.Err() == nil {
			i := int(next.Add(1) - 1)
			if i >= len(page) {
				return
			}
			if page[i].listed != nil {
				refs[i], _ = toolbox.CaptureListedBrowserItem(page[i].Path, page[i].listed)
			}
		}
	}
	parallel := scope == nil && len(page) >= 64 && page[0].listed != nil
	if parallel {
		var wg sync.WaitGroup
		for range cap(listingReadSlots) {
			select {
			case listingReadSlots <- struct{}{}:
				wg.Go(func() {
					defer func() { <-listingReadSlots }()
					readLocal()
				})
			default:
			}
		}
		readLocal()
		wg.Wait()
	}
	for i := range page {
		if ctx.Err() != nil {
			break
		}
		if parallel && page[i].listed != nil {
			continue
		}
		actual := page[i].Path
		if scope != nil {
			actual = filepath.Join(scope.Root, filepath.FromSlash(actual))
		}
		refs[i], _ = toolbox.CaptureListedBrowserItem(actual, page[i].listed)
	}
	return refs
}

type browserReferenceBatch struct {
	at       time.Time
	versions []string
	parent   string
}

type browserReferenceQueue struct {
	batches []browserReferenceBatch
	count   int
}

// Publish a complete response together, after resolving all of its paths.
// A full directory can exceed the ordinary 8192-row budget on its own. Keep
// the last four such listings separately for split panes and refreshes, so a
// preview, a desktop drop or a transfer conflict can't evict their first rows.
func (b *fileBrowser) publishBrowserReferences(refs []pendingBrowserReference) {
	b.publishOwnerReferences("local", refs)
}

func (b *fileBrowser) publishOwnerReferences(owner string, refs []pendingBrowserReference) {
	if len(refs) == 0 {
		return
	}
	versions := make([]string, len(refs))
	for i := range refs {
		versions[i] = refs[i].version
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now()
	b.pruneReferenceLeases(now)
	q := &b.pageReferences
	batch := browserReferenceBatch{at: now, versions: versions}
	if len(refs) > 1000 {
		q = &b.largeReferences
		if refs[0].ref != nil {
			batch.parent = filepath.Dir(refs[0].ref.SnapshotPath())
		}
	}
	q.batches = append(q.batches, batch)
	q.count += len(refs)
	for len(b.pageReferences.batches) > 0 && (b.pageReferences.count > 8192 || now.Sub(b.pageReferences.batches[0].at) > 15*time.Minute) {
		b.pageReferences.drop(b, 0)
	}
	for len(b.largeReferences.batches) > 0 && (len(b.largeReferences.batches) > 4 || now.Sub(b.largeReferences.batches[0].at) > 15*time.Minute) {
		// A rapid series of refreshes can arrive before a pane has claimed
		// its response. Prefer discarding a superseded copy of that listing.
		index := 0
		if batch.parent != "" && now.Sub(b.largeReferences.batches[0].at) <= 15*time.Minute {
			for i, older := range b.largeReferences.batches[:len(b.largeReferences.batches)-1] {
				if older.parent == batch.parent {
					index = i
					break
				}
			}
		}
		b.largeReferences.drop(b, index)
	}
	for _, item := range refs {
		b.references[item.version] = browserReference{Ref: item.ref, At: now, leaseOwner: owner}
	}
}

func (q *browserReferenceQueue) drop(b *fileBrowser, index int) {
	batch := q.batches[index]
	for _, key := range batch.versions {
		if pin := b.referenceLeases.pins[key]; pin.count != 0 {
			pin.detached = true
			b.referenceLeases.pins[key] = pin
		} else {
			delete(b.references, key)
		}
	}
	q.count -= len(batch.versions)
	copy(q.batches[1:index+1], q.batches[:index])
	q.batches[0] = browserReferenceBatch{}
	q.batches = q.batches[1:]
}
