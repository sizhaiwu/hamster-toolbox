package main

import (
	"path/filepath"
	"testing"
)

func TestExplorerSystemFavoritesAreDeduplicatedAndScoped(t *testing.T) {
	base := t.TempDir()
	downloads := filepath.Join(base, "Downloads")
	pinned := filepath.Join(base, "pinned")
	locations := cleanExplorerSystemFavorites(
		[]explorerSystemFavorite{{Path: downloads, Name: "下载", Kind: "download"}},
		[]explorerSystemFavorite{{Path: downloads, Kind: "folder"}, {Path: pinned, Kind: "folder"}, {Path: "::{shell-id}"}, {Path: "relative"}},
	)
	if len(locations) != 2 || locations[0].Name != "下载" || locations[1].Name != "pinned" {
		t.Fatalf("unexpected system favorites: %+v", locations)
	}
	if !locations[0].BuiltIn || locations[1].BuiltIn {
		t.Fatalf("expected only predefined folders to be marked built in: %+v", locations)
	}
	b, _ := newFileBrowser(base, "owner")
	if w := explorerSettingsRequest(b, "system-favorites", nil, false); w.Code != 404 {
		t.Fatalf("shared visitor could access system favorites: %d", w.Code)
	}
}
