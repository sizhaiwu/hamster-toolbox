package main

import (
	"errors"
	"path/filepath"
	"regexp"
)

// Persist navigation only. Credentials, selection versions and mutations have no fields here.
type explorerSavedWorkspace struct {
	Version int                `json:"version"`
	Active  string             `json:"active"`
	Tabs    []explorerSavedTab `json:"tabs"`
}
type explorerSavedTab struct {
	ID        string  `json:"id"`
	Group     string  `json:"group,omitempty"`
	Bin       bool    `json:"bin,omitempty"`
	Root      string  `json:"root"`
	Path      string  `json:"path"`
	Search    string  `json:"search"`
	Recursive bool    `json:"recursive,omitempty"`
	Sort      string  `json:"sort"`
	Order     string  `json:"order"`
	View      string  `json:"view"`
	Offset    int     `json:"offset"`
	Scroll    float64 `json:"scroll"`
}

func validateSavedWorkspace(w *explorerSavedWorkspace) error {
	if w.Version != 1 || len(w.Tabs) < 1 || len(w.Tabs) > 20 {
		return errors.New("标签恢复记录无效")
	}
	validID := regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
	seen := map[string]bool{}
	groups := map[string]int{}
	active := false
	hasBin := false
	for _, tab := range w.Tabs {
		if !validID.MatchString(tab.ID) || seen[tab.ID] || tab.Root != "" || len(tab.Path) > 32768 || tab.Path != "" && !filepath.IsAbs(tab.Path) || len(tab.Search) > 1024 || tab.Offset < 0 || tab.Scroll < 0 || tab.Scroll > 20000000 {
			return errors.New("标签恢复记录包含无效目录或状态")
		}
		if tab.Group != "" {
			if !validID.MatchString(tab.Group) || tab.Bin || groups[tab.Group] >= 4 {
				return errors.New("标签分栏组无效")
			}
			groups[tab.Group]++
		}
		if tab.Bin {
			// The bin is a single virtual tab. Its contents and query are transient.
			if hasBin || tab.Path != "" || tab.Search != "" || tab.Recursive || tab.Offset != 0 || tab.Scroll != 0 {
				return errors.New("标签恢复记录包含无效目录或状态")
			}
			hasBin = true
		}
		seen[tab.ID] = true
		if tab.ID == w.Active {
			active = true
		}
		if !validBrowserSort(tab.Sort) || tab.Order != "asc" && tab.Order != "desc" || !validExplorerLayout(tab.View) {
			return errors.New("标签显示状态无效")
		}
	}
	if !active {
		return errors.New("当前标签不存在")
	}
	return nil
}
