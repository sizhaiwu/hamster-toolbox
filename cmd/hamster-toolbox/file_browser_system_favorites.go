package main

import (
	"path/filepath"
	"runtime"
	"strings"
	"unicode"
)

type explorerSystemFavorite struct {
	Path    string
	Name    string
	Kind    string
	BuiltIn bool `json:",omitempty"`
}

func cleanExplorerSystemFavorites(known, pinned []explorerSystemFavorite) []explorerSystemFavorite {
	result := []explorerSystemFavorite{}
	seen := make(map[string]bool)
	for index, group := range [][]explorerSystemFavorite{known, pinned} {
		for _, item := range group {
			if !filepath.IsAbs(item.Path) || strings.ContainsFunc(item.Path, unicode.IsControl) {
				continue
			}
			item.Path = filepath.Clean(item.Path)
			key := item.Path
			if runtime.GOOS == "windows" {
				key = strings.ToLower(key)
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			if item.Name == "" || strings.ContainsFunc(item.Name, unicode.IsControl) {
				item.Name = filepath.Base(item.Path)
			}
			item.BuiltIn = index == 0
			result = append(result, item)
		}
	}
	return result
}
