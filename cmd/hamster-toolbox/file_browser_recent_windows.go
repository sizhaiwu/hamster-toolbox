//go:build windows

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const homeRecentLimit = 10

type homeRecentFile struct {
	Path, Name, Kind string
	Used             time.Time
}

// Internal preview/editor opens do not normally appear in Windows Recent.
// Keep additions in memory only. Only explicit removal affects Windows Recent.
type homeRecentFiles struct {
	mu      sync.Mutex
	changes sync.Mutex
	opened  []homeRecentFile
}

func homeHistoryEnabled() bool {
	const explorer = `Software\Microsoft\Windows\CurrentVersion\Explorer`
	const policy = `Software\Microsoft\Windows\CurrentVersion\Policies\Explorer`
	read := func(root registry.Key, key, name string, fallback uint64) uint64 {
		k, err := registry.OpenKey(root, key, registry.QUERY_VALUE)
		if err != nil {
			return fallback
		}
		defer k.Close()
		value, _, err := k.GetIntegerValue(name)
		if err != nil {
			return fallback
		}
		return value
	}
	return read(registry.CURRENT_USER, explorer, "ShowRecent", 1) != 0 &&
		read(registry.CURRENT_USER, explorer+"\\Advanced", "Start_TrackDocs", 1) != 0 &&
		read(registry.CURRENT_USER, policy, "NoRecentDocsHistory", 0) == 0 &&
		read(registry.LOCAL_MACHINE, policy, "NoRecentDocsHistory", 0) == 0
}

type homeRecentRequest struct {
	Action, Path string
	Confirm      bool
}

func (q homeRecentRequest) valid() bool {
	if q.Action == "clear" {
		return q.Confirm && q.Path == ""
	}
	if q.Confirm || (q.Action != "" && q.Action != "remove") {
		return false
	}
	if q.Path == "" {
		return q.Action == ""
	}
	return len(q.Path) <= 32768 && filepath.IsAbs(q.Path) && len(filepath.VolumeName(q.Path)) == 2 && !strings.ContainsRune(q.Path, 0)
}

func (b *fileBrowser) homeRecentAPI(w http.ResponseWriter, r *http.Request) {
	h := &b.homeRecent
	var req homeRecentRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || !req.valid() {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	enabled := homeHistoryEnabled()
	read := req.Path == "" || req.Action != ""
	var dir string
	if enabled && read {
		prefs, err := b.loadExplorerPreferences()
		if err != nil || prefs != nil && prefs.Display["recent"] == "off" {
			send(w, map[string]bool{"Enabled": false})
			return
		}
		dir, _ = windows.KnownFolderPath(windows.FOLDERID_Recent, windows.KF_FLAG_DONT_VERIFY)
	}
	if enabled && req.Action != "" {
		if dir == "" || h.remove(r.Context(), dir, req.Path) != nil {
			http.Error(w, "部分最近记录未能移除，请刷新后重试。", http.StatusInternalServerError)
			return
		}
	}
	h.mu.Lock()
	if !enabled {
		h.opened = nil
	} else if req.Action == "" && req.Path != "" {
		next := []homeRecentFile{{Path: filepath.Clean(req.Path), Used: time.Now()}}
		for _, file := range h.opened {
			if !strings.EqualFold(file.Path, next[0].Path) && len(next) < homeRecentLimit {
				next = append(next, file)
			}
		}
		h.opened = next
	}
	opened := append([]homeRecentFile(nil), h.opened...)
	h.mu.Unlock()
	var files []homeRecentFile
	if enabled && read {
		files = readHomeRecent(r.Context(), dir, opened)
	}
	send(w, struct {
		Enabled bool
		Files   []homeRecentFile
	}{enabled, files})
}

// Only delete regular .lnk entries enumerated directly inside KnownFolder Recent.
// Neither the caller's path nor any link target is ever passed to DeleteFile.
func (h *homeRecentFiles) remove(ctx context.Context, dir, path string) error {
	h.changes.Lock()
	defer h.changes.Unlock()
	started := time.Now()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var failure error
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !entry.Type().IsRegular() || !strings.EqualFold(filepath.Ext(entry.Name()), ".lnk") {
			continue
		}
		link := filepath.Join(dir, entry.Name())
		before, err := os.Lstat(link)
		if err != nil || !before.Mode().IsRegular() || before.ModTime().After(started) {
			continue
		}
		raw, err := readDirectoryShortcut(link)
		if err != nil {
			continue
		}
		target := homeRecentPath(raw)
		if target == "" || path != "" && !strings.EqualFold(path, target) {
			continue
		}
		if st, err := os.Lstat(target); err != nil || !st.Mode().IsRegular() {
			continue
		}
		after, err := os.Lstat(link)
		if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) || before.Size() != after.Size() {
			continue
		}
		name, err := windows.UTF16PtrFromString(link)
		if err == nil {
			err = windows.DeleteFile(name)
		}
		if err != nil && !os.IsNotExist(err) {
			failure = err
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	keep := h.opened[:0]
	for _, f := range h.opened {
		if f.Used.After(started) || path != "" && !strings.EqualFold(homeRecentPath(f.Path), path) {
			keep = append(keep, f)
		}
	}
	clear(h.opened[len(keep):])
	h.opened = keep
	return failure
}

func homeRecentPath(target string) string {
	target = filepath.Clean(strings.TrimPrefix(target, "\\\\?\\"))
	volume := filepath.VolumeName(target)
	if !filepath.IsAbs(target) || len(volume) != 2 || volume[1] != ':' || strings.EqualFold(filepath.Ext(target), ".lnk") {
		return ""
	}
	// Do not probe disconnected shares or mapped network drives for a home card.
	root, err := windows.UTF16PtrFromString(volume + "\\")
	if err != nil {
		return ""
	}
	switch windows.GetDriveType(root) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_RAMDISK:
	default:
		return ""
	}
	// Shell links can expand an 8.3 alias that the internal editor kept.
	if strings.Contains(target, "~") {
		if p, err := windows.UTF16PtrFromString(target); err == nil {
			buf := make([]uint16, 32768)
			if n, err := windows.GetLongPathName(p, &buf[0], uint32(len(buf))); err == nil && n > 0 && int(n) < len(buf) {
				target = windows.UTF16ToString(buf[:n])
			}
		}
	}
	return target
}

func readHomeRecent(ctx context.Context, dir string, candidates []homeRecentFile) []homeRecentFile {
	// Sort link timestamps first. Only parse enough shortcuts to fill the list.
	if dir != "" {
		entries, _ := os.ReadDir(dir)
		for _, entry := range entries {
			if ctx.Err() != nil {
				return nil
			}
			if !entry.Type().IsRegular() || !strings.EqualFold(filepath.Ext(entry.Name()), ".lnk") {
				continue
			}
			if info, err := entry.Info(); err == nil {
				candidates = append(candidates, homeRecentFile{Name: filepath.Join(dir, entry.Name()), Used: info.ModTime()})
			}
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].Used.After(candidates[j].Used) })
	seen := map[string]bool{}
	var files []homeRecentFile
	links := 0
	for _, candidate := range candidates {
		if ctx.Err() != nil || len(files) == homeRecentLimit {
			break
		}
		target := candidate.Path
		if target == "" {
			if links >= 128 {
				continue
			}
			links++
			target, _ = readDirectoryShortcut(candidate.Name)
		}
		target = homeRecentPath(target)
		if target == "" {
			continue
		}
		key := strings.ToLower(target)
		if seen[key] {
			continue
		}
		seen[key] = true
		if st, err := os.Lstat(target); err == nil && st.Mode().IsRegular() {
			files = append(files, homeRecentFile{Path: target, Name: filepath.Base(target), Kind: browserKind(target), Used: candidate.Used})
		}
	}
	return files
}
