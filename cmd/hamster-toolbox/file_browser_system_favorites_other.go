//go:build !windows

package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

func explorerSystemFavorites(_ context.Context) []explorerSystemFavorite {
	home, err := os.UserHomeDir()
	if err != nil {
		return []explorerSystemFavorite{}
	}
	configured := map[string]string{}
	if runtime.GOOS == "linux" {
		if config, err := os.UserConfigDir(); err == nil {
			if data, err := os.ReadFile(filepath.Join(config, "user-dirs.dirs")); err == nil {
				for _, line := range strings.Split(string(data), "\n") {
					key, value, found := strings.Cut(strings.TrimSpace(line), "=")
					if !found || !strings.HasPrefix(key, "XDG_") || !strings.HasSuffix(key, "_DIR") {
						continue
					}
					if path, err := strconv.Unquote(strings.TrimSpace(value)); err == nil {
						if path == "$HOME" || strings.HasPrefix(path, "$HOME/") {
							path = home + strings.TrimPrefix(path, "$HOME")
						}
						if filepath.IsAbs(path) {
							configured[key] = filepath.Clean(path)
						}
					}
				}
			}
		}
	}
	videos := "Videos"
	if runtime.GOOS == "darwin" {
		videos = "Movies"
	}
	var favorites []explorerSystemFavorite
	for _, entry := range []struct{ xdg, name, folder, kind string }{
		{"DESKTOP", "桌面", "Desktop", "computer"},
		{"DOWNLOAD", "下载", "Downloads", "download"},
		{"DOCUMENTS", "文档", "Documents", "document"},
		{"PICTURES", "图片", "Pictures", "image"},
		{"MUSIC", "音乐", "Music", "audio"},
		{"VIDEOS", "视频", videos, "video"},
	} {
		path, ok := configured["XDG_"+entry.xdg+"_DIR"]
		if !ok {
			path = filepath.Join(home, entry.folder)
		}
		if path != home {
			if info, err := os.Stat(path); err == nil && info.IsDir() {
				favorites = append(favorites, explorerSystemFavorite{Path: path, Name: entry.name, Kind: entry.kind})
			}
		}
	}
	return cleanExplorerSystemFavorites(favorites, nil)
}
