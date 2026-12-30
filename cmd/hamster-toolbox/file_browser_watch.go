package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Each visible explorer waits for one batch of changes. A bounded wait keeps
// stale connections from retaining a directory handle indefinitely.
var directoryWatchSlots = make(chan struct{}, 32)

type directoryWatchResponse struct {
	Changed     bool
	Dirty       uint64 `json:"Dirty,omitempty"`
	Unavailable bool
}

// Below JS's exact integer limit. The client resolves positions against
// the original request, never paths supplied by a filesystem event.
const maxWatchedFolders = 48

var startFolderWatch func(context.Context, string, map[string]uint64) (<-chan uint64, func())

func (b *fileBrowser) watchDirectory(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Path, Stamp    string
		FolderVersions []string
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || req.Stamp == "" {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	p, _, err := b.resolve(r, local, false, req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	unavailable := directoryWatchResponse{Unavailable: true}
	select {
	case directoryWatchSlots <- struct{}{}:
		defer func() { <-directoryWatchSlots }()
	default:
		send(w, unavailable)
		return
	}
	var folders []*toolbox.BrowserItemRef
	if local && len(req.FolderVersions) > 0 && !networkSizePath(p) {
		for _, version := range req.FolderVersions[:min(len(req.FolderVersions), maxWatchedFolders)] {
			ref, _ := b.propertyReference(version)
			folders = append(folders, ref)
		}
	}
	result := waitForDirectoryChange(r, p, req.Stamp, folders...)
	// Windows may leave a watch attached to the moved directory until the
	// bounded wait expires. Avoid the unavailable-provider backoff in that case.
	if !result.Changed && r.Context().Err() == nil && explorerLocationsAllowed(r, local) && !networkSizePath(p) {
		if _, err := os.Stat(p); os.IsNotExist(err) {
			result = directoryWatchResponse{Changed: true}
		}
	}
	if result.Dirty != 0 {
		b.listingMu.Lock()
		b.listingEpoch++
		for i, ref := range folders {
			if ref != nil && result.Dirty&(1<<i) != 0 {
				b.forgetSizeAndParents(ref.SnapshotPath())
				b.forgetSizeSubtree(ref.SnapshotPath())
			}
		}
		b.listingMu.Unlock()
	}
	if r.Context().Err() == nil {
		send(w, result)
	}
}

func waitForDirectoryChange(r *http.Request, p, stamp string, folders ...*toolbox.BrowserItemRef) directoryWatchResponse {
	unavailable := directoryWatchResponse{Unavailable: true}
	changed := directoryWatchResponse{Changed: true}
	dir, err := toolbox.BrowseOpen(p)
	if err != nil {
		return unavailable
	}
	// Keep the ordinary directory handle only for registration. On Windows it
	// can otherwise prevent another program from moving the open directory.
	info, err := dir.Stat()
	if err != nil || !info.IsDir() {
		dir.Close()
		return unavailable
	}
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		dir.Close()
		return unavailable
	}
	defer watcher.Close()
	if watcher.Add(dir.Name()) != nil {
		dir.Close()
		return unavailable
	}
	// Register before comparing: a file may have arrived between listing the
	// directory and subscribing. Only send a dirty flag, never event paths.
	info, err = dir.Stat()
	dir.Close()
	if err != nil || strconv.FormatInt(info.ModTime().UnixNano(), 10) != stamp {
		return changed
	}
	children := make(map[string]uint64)
	for i, ref := range folders {
		if ref == nil || filepath.Dir(ref.SnapshotPath()) != dir.Name() {
			continue
		}
		child := ref.SnapshotPath()
		children[strings.ToLower(filepath.Base(child))] |= 1 << i
		if st, e := os.Lstat(child); e == nil && st.IsDir() && !st.ModTime().Equal(ref.SnapshotModified()) {
			changed.Dirty |= 1 << i
		}
	}
	if changed.Dirty != 0 {
		return changed
	}
	var tree <-chan uint64
	if len(children) > 0 && startFolderWatch != nil {
		var stop func()
		tree, stop = startFolderWatch(r.Context(), dir.Name(), children)
		if stop != nil {
			defer stop()
		}
	}
	expiry := time.NewTimer(24 * time.Second)
	defer expiry.Stop()
	// A write inside a child folder need not notify its parent. Check only
	// visible local children, never enumerate their contents or hold them open.
	var checkFolders <-chan time.Time
	if len(children) > 0 && tree == nil {
		tick := time.NewTicker(2500 * time.Millisecond)
		defer tick.Stop()
		checkFolders = tick.C
	}
	var quiet, limit <-chan time.Time
	var debounce *time.Timer
	var result directoryWatchResponse
	note := func() {
		if debounce == nil {
			debounce = time.NewTimer(160 * time.Millisecond)
			quiet = debounce.C
			limit = time.After(700 * time.Millisecond)
		} else {
			debounce.Reset(160 * time.Millisecond)
		}
	}
	defer func() {
		if debounce != nil {
			debounce.Stop()
		}
	}()
	for {
		select {
		case <-r.Context().Done():
			return directoryWatchResponse{}
		case <-expiry.C:
			return result
		case bits, ok := <-tree:
			if !ok {
				if r.Context().Err() != nil {
					return directoryWatchResponse{}
				}
				// Overflow or an unavailable recursive watch. Revalidate once and
				// let the normal watch re-arm with the next request.
				for _, bit := range children {
					result.Dirty |= bit
				}
				result.Unavailable = true
				return result
			}
			result.Dirty |= bits
			note()
		case <-checkFolders:
			for i, ref := range folders {
				if ref == nil {
					continue
				}
				child := ref.SnapshotPath()
				if filepath.Dir(child) != dir.Name() {
					continue
				}
				if st, err := os.Lstat(child); err == nil && st.IsDir() && !st.ModTime().Equal(ref.SnapshotModified()) {
					changed.Dirty |= 1 << i
					return changed
				}
			}
		case <-quiet:
			return result
		case <-limit:
			return result
		case err, ok := <-watcher.Errors:
			if !ok || err != fsnotify.ErrEventOverflow {
				return unavailable
			}
			return changed
		case event, ok := <-watcher.Events:
			if !ok {
				return unavailable
			}
			if strings.HasPrefix(filepath.Base(event.Name), ".toolbox-") {
				continue
			}
			result.Changed = true
			if bit := children[strings.ToLower(filepath.Base(event.Name))]; bit != 0 {
				result.Dirty |= bit
			}
			note()
		}
	}
}
