package main

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode"
)

var networkHostName = regexp.MustCompile("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}$")

func explorerNetworkPath(value string) (string, []string, error) {
	if len(value) > 4096 || strings.ContainsFunc(value, unicode.IsControl) {
		return "", nil, errors.New("网络路径过长或包含无效字符")
	}
	value = strings.TrimSpace(strings.ReplaceAll(value, "/", "\\"))
	if !strings.HasPrefix(value, "\\\\") {
		return "", nil, errors.New("请输入 Windows 网络路径，例如 \\\\NAS 或 \\\\NAS\\共享目录")
	}
	parts := strings.Split(strings.TrimRight(value[2:], "\\"), "\\")
	host := parts[0]
	if !networkHostName.MatchString(host) || strings.Contains(host, "..") || strings.EqualFold(strings.TrimSuffix(host, "."), "wsl.localhost") {
		return "", nil, errors.New("请输入有效的共享服务器名称或 IP 地址")
	}
	for _, part := range parts[1:] {
		if part == "" || strings.TrimRight(part, ". ") != part || strings.ContainsAny(part, ":*?\"<>|") {
			return "", nil, errors.New("网络路径包含无效的共享名或目录名")
		}
	}
	if len(parts) > 1 && strings.HasSuffix(parts[1], "$") {
		return "", nil, errors.New("请选择可见的文件共享")
	}
	return "\\\\" + strings.Join(parts, "\\"), parts, nil
}

type explorerWindowsPlaces struct {
	explorerNetworkDrives
	Home  *explorerSystemFavorite `json:",omitempty"`
	WSL   []explorerSystemFavorite
	Saved []string
}

func explorerLocationsAllowed(r *http.Request, local bool) bool {
	return runtime.GOOS == "windows" && local && desktopLoopback(r) && r.Context().Value(serverOwnerKey{}) == nil
}

func (b *fileBrowser) explorerLocationsAPI(w http.ResponseWriter, r *http.Request, local bool) {
	if !explorerLocationsAllowed(r, local) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	req, err := readExplorerLocationRequest(r.Body)
	if err != nil {
		fail(w, err)
		return
	}
	switch req.Action {
	case "list":
		places := windowsExplorerPlaces()
		p, err := b.loadExplorerPreferences()
		if err != nil {
			fail(w, err)
			return
		}
		if p != nil {
			places.Saved = p.NetworkLocations
		}
		send(w, places)
		return
	case "open-ftp":
		if err := openExplorerFTP(req.Path); err != nil {
			fail(w, err)
			return
		}
		send(w, struct{}{})
		return
	case "connect", "dialog", "disconnect":
		result, err := b.explorerNetworkAction(req, windowsNetworkProvider())
		if err != nil {
			fail(w, err)
			return
		}
		send(w, result)
		return
	}
	locations, err := b.updateExplorerNetworkLocations(req.Action, req.Path)
	if err != nil {
		fail(w, err)
		return
	}
	send(w, locations)
}

func (b *fileBrowser) updateExplorerNetworkLocations(action, path string) ([]string, error) {
	if action != "add" && action != "remove" {
		return nil, errors.New("未识别的网络位置操作")
	}
	path, _, err := explorerNetworkPath(path)
	if err != nil {
		return nil, err
	}
	b.explorerSettings.Lock()
	defer b.explorerSettings.Unlock()
	p, err := b.readExplorerPreferences()
	if err != nil {
		return nil, err
	}
	if p == nil {
		p = &explorerPreferences{Version: 1, View: "grid", TileSize: 180, Favorites: []string{}}
	}
	index := slices.IndexFunc(p.NetworkLocations, func(saved string) bool { return strings.EqualFold(saved, path) })
	if action == "add" && index < 0 {
		if len(p.NetworkLocations) >= 40 {
			return nil, errors.New("最多保存 40 个网络位置")
		}
		p.NetworkLocations = append(p.NetworkLocations, path)
	} else if action == "remove" && index >= 0 {
		p.NetworkLocations = slices.Delete(p.NetworkLocations, index, index+1)
	} else {
		return p.NetworkLocations, nil
	}
	_, err = b.writeExplorerPreferences(p)
	return p.NetworkLocations, err
}

// A disconnected share may leave a Windows file API waiting past a cancelled
// request. Bound the number of those calls even after their HTTP timeout.
var explorerNetworkReads = make(chan struct{}, 4)

func serveExplorerNetworkRead(w http.ResponseWriter, r *http.Request, read http.HandlerFunc) {
	select {
	case explorerNetworkReads <- struct{}{}:
	default:
		http.Error(w, "正在等待其他网络位置，请稍后重试", http.StatusServiceUnavailable)
		return
	}
	handler := http.TimeoutHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { <-explorerNetworkReads }()
		read(w, r)
	}), 8*time.Second, "连接网络位置超时，请确认服务器或 WSL 目录可用后重试")
	handler.ServeHTTP(w, r)
}

func explorerWindowsShares(ctx context.Context, host, search string) ([]browserEntry, error) {
	names, err := windowsNetworkShares(ctx, host)
	if err != nil {
		return nil, err
	}
	entries := []browserEntry{}
	for _, name := range names {
		path, parts, err := explorerNetworkPath("\\\\" + host + "\\" + name)
		if err == nil && len(parts) == 2 && strings.Contains(strings.ToLower(name), strings.ToLower(search)) {
			entries = append(entries, browserEntry{Name: name, Path: path, Dir: true, Kind: "network-share"})
		}
	}
	return entries, nil
}
