package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Return a small set of direct children for the existing thumbnail service.
// No recursive search, decoding or media probing on the listing request.
func (b *fileBrowser) folderPreviews(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct{ Path, Version string }
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || req.Version == "" {
		http.NotFound(w, r)
		return
	}
	dir, scope, err := b.resolve(r, local, false, req.Path)
	if err != nil || networkSizePath(dir) {
		http.NotFound(w, r)
		return
	}
	ref, err := b.propertyReference(req.Version)
	if err != nil || ref.CheckReadMetadata(dir) != nil {
		http.NotFound(w, r)
		return
	}
	if local {
		scope, err = toolbox.NewBrowserScope(dir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	f, err := toolbox.BrowseOpen(dir)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	// Only inspect one bounded batch. Keep spare candidates for corrupt images.
	entries, _ := f.ReadDir(512)
	var images, videos []browserEntry
	for _, entry := range entries {
		if r.Context().Err() != nil {
			return
		}
		name := entry.Name()
		if !entry.Type().IsRegular() || strings.HasPrefix(name, ".") || !toolbox.BrowserName(name) {
			continue
		}
		switch browserKind(name) {
		case "image":
			images = append(images, browserEntry{Name: name})
		case "video":
			videos = append(videos, browserEntry{Name: name})
		}
	}
	sortBrowserEntries(images, "name", "asc")
	sortBrowserEntries(videos, "name", "asc")
	paths := make([]string, 0, 4)
	for i, candidate := range append(images, videos...) {
		if len(paths) == cap(paths) || i >= 32 || r.Context().Err() != nil {
			break
		}
		relative := candidate.Name
		if !local {
			relative = filepath.Join(filepath.FromSlash(req.Path), candidate.Name)
		}
		child, err := scope.Resolve(relative, false)
		if err != nil {
			continue
		}
		info, err := os.Lstat(child)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || browserHiddenAttribute(info) {
			continue
		}
		if local {
			paths = append(paths, child)
		} else {
			paths = append(paths, filepath.ToSlash(relative))
		}
	}
	if ref.CheckReadMetadata(dir) != nil {
		http.NotFound(w, r)
		return
	}
	send(w, paths)
}
