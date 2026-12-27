package main

import (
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
	Unavailable bool
}

const maxWatchedFolders = 48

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
			if ref, err := b.propertyReference(version); err == nil && ref != nil {
				folders = append(folders, ref)
			}
		}
	}
	result := waitForDirectoryChange(r, p, req.Stamp, folders...)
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
	expiry := time.NewTimer(24 * time.Second)
	defer expiry.Stop()
	// A write inside a child folder need not notify its parent. Check only
	// visible local children, never enumerate their contents or hold them open.
	var checkFolders <-chan time.Time
	if len(folders) > 0 {
		tick := time.NewTicker(2500 * time.Millisecond)
		defer tick.Stop()
		checkFolders = tick.C
	}
	var quiet, limit <-chan time.Time
	var debounce *time.Timer
	for {
		select {
		case <-r.Context().Done():
			return directoryWatchResponse{}
		case <-expiry.C:
			return directoryWatchResponse{Changed: debounce != nil}
		case <-checkFolders:
			for _, ref := range folders {
				child := ref.SnapshotPath()
				if filepath.Dir(child) != dir.Name() {
					continue
				}
				if st, err := os.Lstat(child); err == nil && st.IsDir() && !st.ModTime().Equal(ref.SnapshotModified()) {
					return changed
				}
			}
		case <-quiet:
			return changed
		case <-limit:
			return changed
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
			if debounce == nil {
				debounce = time.NewTimer(160 * time.Millisecond)
				defer debounce.Stop()
				quiet = debounce.C
				limit = time.After(850 * time.Millisecond)
			} else {
				debounce.Reset(160 * time.Millisecond)
			}
		}
	}
}
