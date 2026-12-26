package main

import (
	"encoding/json"
	"net/http"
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

func (b *fileBrowser) watchDirectory(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct{ Path, Stamp string }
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
	result := waitForDirectoryChange(r, p, req.Stamp)
	if r.Context().Err() == nil {
		send(w, result)
	}
}

func waitForDirectoryChange(r *http.Request, p, stamp string) directoryWatchResponse {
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
	var quiet, limit <-chan time.Time
	var debounce *time.Timer
	for {
		select {
		case <-r.Context().Done():
			return directoryWatchResponse{}
		case <-expiry.C:
			return directoryWatchResponse{Changed: debounce != nil}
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
