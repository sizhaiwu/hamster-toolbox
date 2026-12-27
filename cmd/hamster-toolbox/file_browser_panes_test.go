package main

import "testing"

func TestExplorerWorkspacePaneGroups(t *testing.T) {
	w := explorerSavedWorkspace{Version: 1, Active: "a"}
	for _, id := range []string{"a", "b", "c", "d", "e", "f"} {
		group := "left"
		if len(w.Tabs) >= 4 {
			group = "right"
		}
		w.Tabs = append(w.Tabs, explorerSavedTab{ID: id, Group: group, Sort: "name", Order: "asc", View: "list"})
	}
	if err := validateSavedWorkspace(&w); err != nil {
		t.Fatalf("independent groups of four and two tabs: %v", err)
	}
	for _, bad := range []struct {
		group string
		bin   bool
	}{{"left", false}, {"../bad", false}, {"right", true}} {
		w.Tabs[4].Group, w.Tabs[4].Bin = bad.group, bad.bin
		if err := validateSavedWorkspace(&w); err == nil {
			t.Errorf("unexpectedly accepted group %q with bin=%v", bad.group, bad.bin)
		}
	}
}
