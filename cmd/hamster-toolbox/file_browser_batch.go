package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// One local request for a selection of small regular files. Reject the
// entire fast path before starting workers if a dialog might be required.
func (b *fileBrowser) copyFileBatch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Target string
		Items  []struct{ Path, Version string }
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || len(req.Items) == 0 || len(req.Items) > 128 || !filepath.IsAbs(req.Target) || networkSizePath(req.Target) {
		w.WriteHeader(http.StatusConflict)
		return
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	type job struct {
		ref    *toolbox.BrowserItemRef
		change toolbox.BrowserTransferChange
	}
	jobs := make([]job, 0, len(req.Items))
	seen := map[string]bool{}
	var total int64
	for _, it := range req.Items {
		ref, err := b.propertyReference(it.Version)
		if err != nil || ref == nil || !filepath.IsAbs(it.Path) || networkSizePath(it.Path) || ref.Check(it.Path) != nil {
			fail(w, historyChanged)
			return
		}
		target := filepath.Join(req.Target, filepath.Base(it.Path))
		info, err := os.Lstat(it.Path)
		_, destErr := os.Lstat(target)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 || !os.IsNotExist(destErr) || seen[target] {
			w.WriteHeader(http.StatusConflict)
			return
		}
		total += info.Size()
		seen[target] = true
		jobs = append(jobs, job{ref, toolbox.BrowserTransferChange{Source: it.Path, Target: target}})
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-Accel-Buffering", "no")
	encoder := json.NewEncoder(w)
	emit := func(value any) {
		encoder.Encode(value)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	paths := make([]string, 0, len(jobs)*2)
	for _, j := range jobs {
		paths = append(paths, j.change.Source, j.change.Target)
	}
	ctx, finish := b.operations.AllowEdits(r.Context(), paths...)
	defer finish()
	ctx, release := b.beginTransfer(ctx, emit)
	defer release()
	if err := checkTransferSpace(transferDiskUsage(req.Target), total); err != nil {
		result := map[string]any{"Finished": true, "Copied": 0}
		result["PartialError"] = transferFailureMessage(result, err)
		emit(result)
		return
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var group sync.WaitGroup
	var mu sync.Mutex
	var done int64
	var last time.Time
	var published []toolbox.BrowserTransferChange
	queue := make(chan job, len(jobs))
	for _, j := range jobs {
		queue <- j
	}
	close(queue)
	for range min(8, runtime.GOMAXPROCS(0), len(jobs)) {
		group.Go(func() {
			for j := range queue {
				if ctx.Err() != nil {
					return
				}
				if err := j.ref.Check(j.change.Source); err != nil {
					cancel(err)
					return
				}
				var previous int64
				err := toolbox.BrowserCopy(ctx, j.change.Source, j.change.Target, false, func(n, _ int64) {
					mu.Lock()
					defer mu.Unlock()
					done += n - previous
					previous = n
					if time.Since(last) > 150*time.Millisecond {
						last = time.Now()
						emit(map[string]any{"Done": done, "Total": total, "Copied": len(published)})
					}
				})
				if err != nil {
					cancel(err)
					return
				}
				mu.Lock()
				published = append(published, j.change)
				mu.Unlock()
			}
		})
	}
	group.Wait()
	b.invalidateFileParents(req.Target)
	result := map[string]any{"Finished": true, "Copied": len(published)}
	recordTransferHistory(b, r.Context(), result, false, published)
	if err := context.Cause(ctx); err != nil {
		// Workers complete out of order. A count alone cannot identify
		// which inputs are safe to retry.
		completed := make([]string, 0, len(published))
		for _, step := range published {
			completed = append(completed, step.Source)
		}
		result["CompletedPaths"] = completed
		result["PartialError"] = transferFailureMessage(result, err)
		result["Cancelled"] = err == context.Canceled
	}
	emit(result)
}
