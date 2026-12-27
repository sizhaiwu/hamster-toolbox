package main

import (
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type pendingBrowserReference struct {
	version string
	ref     *toolbox.BrowserItemRef
}

type browserReferenceBatch struct {
	at       time.Time
	versions []string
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
	q := &b.pageReferences
	if len(refs) > 1000 {
		q = &b.largeReferences
	}
	q.batches = append(q.batches, browserReferenceBatch{now, versions})
	q.count += len(refs)
	for len(b.pageReferences.batches) > 0 && (b.pageReferences.count > 8192 || now.Sub(b.pageReferences.batches[0].at) > 15*time.Minute) {
		b.pageReferences.dropOldest(b.references)
	}
	for len(b.largeReferences.batches) > 0 && (len(b.largeReferences.batches) > 4 || now.Sub(b.largeReferences.batches[0].at) > 15*time.Minute) {
		b.largeReferences.dropOldest(b.references)
	}
	for _, item := range refs {
		b.references[item.version] = browserReference{item.ref, now}
	}
}

func (q *browserReferenceQueue) dropOldest(refs map[string]browserReference) {
	oldest := q.batches[0]
	for _, key := range oldest.versions {
		delete(refs, key)
	}
	q.count -= len(oldest.versions)
	q.batches[0] = browserReferenceBatch{}
	q.batches = q.batches[1:]
}
