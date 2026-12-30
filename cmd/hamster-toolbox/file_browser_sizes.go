package main

import (
	"context"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func networkSizePath(path string) bool {
	return runtime.GOOS == "windows" && (strings.HasPrefix(filepath.FromSlash(path), `\\`) || explorerNetworkDrive(path))
}

type listingFolderSize struct {
	toolbox.DirectorySize
	RefreshMS int64
}

type cachedDirectorySize struct {
	sample  toolbox.DirectorySizeSample
	expires time.Time
}

// Returned inline with the listing so back/forward and other tabs need no
// extra requests. Reading a value never extends its lifetime.
func (b *fileBrowser) cachedFolderSize(ref *toolbox.BrowserItemRef) *listingFolderSize {
	path := ref.SnapshotPath()
	b.listingMu.Lock()
	defer b.listingMu.Unlock()
	cached, ok := b.directorySizes[path]
	if !ok {
		return nil
	}
	remaining := time.Until(cached.expires)
	if remaining <= 0 || !cached.sample.Matches(ref) {
		b.forgetSizeAndParents(path)
		return nil
	}
	return &listingFolderSize{cached.sample.Total, remaining.Milliseconds()}
}

// Caller holds listingMu.
func (b *fileBrowser) forgetSizeAndParents(path string) {
	for {
		delete(b.directorySizes, path)
		parent := filepath.Dir(path)
		if parent == path {
			return
		}
		path = parent
	}
}

// Caller holds listingMu. Paths are absolute and clean. Use a separator
// boundary so changing "album" never invalidates "album2".
func (b *fileBrowser) forgetSizeSubtree(root string) {
	for path := range b.directorySizes {
		if len(path) < len(root) || len(path) > len(root) && path[len(root)] != filepath.Separator {
			continue
		}
		prefix := path[:len(root)]
		if prefix == root || runtime.GOOS == "windows" && strings.EqualFold(prefix, root) {
			delete(b.directorySizes, path)
		}
	}
}

func (b *fileBrowser) cacheFolderSizes(path string, samples map[string]toolbox.DirectorySizeSample, epoch uint64, elapsed time.Duration) {
	b.listingMu.Lock()
	defer b.listingMu.Unlock()
	if epoch != b.listingEpoch {
		return
	}
	if old, ok := b.directorySizes[path]; !ok || old.sample.Total != samples[path].Total {
		b.forgetSizeAndParents(path)
	}
	const capacity = 4096
	if b.directorySizes == nil {
		b.directorySizes = make(map[string]cachedDirectorySize)
	}
	if len(b.directorySizes)+len(samples) > capacity {
		for key, entry := range b.directorySizes {
			if time.Now().After(entry.expires) {
				delete(b.directorySizes, key)
			}
		}
		for key := range b.directorySizes {
			if len(b.directorySizes)+len(samples) <= capacity {
				break
			}
			delete(b.directorySizes, key)
		}
	}
	// Keep expensive walks from dominating I/O, without requiring a disk index.
	expires := time.Now().Add(min(3*time.Minute, max(30*time.Second, 60*elapsed)))
	for p, sample := range samples {
		b.directorySizes[p] = cachedDirectorySize{sample, expires}
	}
}

// Sorting precedes pagination. Share one bounded pass across all siblings;
// large folders continue through the visible-row queue after the list opens.
func (b *fileBrowser) populateSortSizes(ctx context.Context, items []browserEntry, force bool, req browserListRequest) {
	b.listingMu.Lock()
	epoch := b.listingEpoch
	b.listingMu.Unlock()
	const quickBudget = 650 * time.Millisecond
	limit := quickBudget
	paged := !req.ShowAll && len(items) > req.PageSize
	prioritize := req.Sort == "total-count" && req.MeasureFolders
	automatic := paged && req.Sort == "size" && !req.MeasureFolders
	if automatic {
		// Off-page siblings can change page one. Allow extra time for many
		// small walks, but keep automatic navigation bounded on slow disks.
		limit = 2 * time.Second
	} else if prioritize || paged {
		limit = 15 * time.Second
	}
	budget, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	scan, finish := b.startSizeScan(budget, !prioritize)
	if finish != nil {
		defer finish()
	}
	// Give small siblings a chance even when the first entry is a large tree.
	started := time.Now()
	var deferred []*browserEntry
	measure := func(item *browserEntry, ref *toolbox.BrowserItemRef, walk context.Context) {
		start := time.Now()
		_, samples, err := toolbox.LocalDirectorySizes(walk, item.Path, true)
		if err == nil && walk.Err() == nil && samples != nil && ref.Check(item.Path) == nil {
			b.cacheFolderSizes(ref.SnapshotPath(), samples, epoch, time.Since(start))
			item.FolderSize = b.cachedFolderSize(ref)
		}
	}
	for i := range items {
		if ctx.Err() != nil {
			return
		}
		if automatic && len(deferred) >= 3 && time.Since(started) >= quickBudget {
			cancel()
		}
		item := &items[i]
		if !item.Dir || item.FolderSize != nil {
			// A folder-size or total-count filter has already measured this
			// entry in the same request. Don't overwrite it with older data.
			continue
		}
		if scan == nil || scan.Err() != nil {
			b.listingMu.Lock()
			_, hit := b.directorySizes[item.Path]
			b.listingMu.Unlock()
			if force || !hit {
				continue
			}
		}
		ref, err := toolbox.CaptureListedBrowserItem(item.Path, item.listed)
		if err != nil {
			continue
		}
		if !force {
			item.FolderSize = b.cachedFolderSize(ref)
		}
		if item.FolderSize != nil || scan == nil || scan.Err() != nil {
			continue
		}
		quick, stop := context.WithTimeout(scan, 100*time.Millisecond)
		measure(item, ref, quick)
		if quick.Err() != nil && scan.Err() == nil {
			deferred = append(deferred, item)
		}
		stop()
	}
	for _, item := range deferred {
		if scan.Err() != nil {
			return
		}
		if ref, err := toolbox.CaptureListedBrowserItem(item.Path, item.listed); err == nil {
			measure(item, ref, scan)
		}
	}
}
