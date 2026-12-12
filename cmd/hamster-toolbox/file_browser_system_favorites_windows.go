package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// This fixed query enumerates pinned folders without invoking shell verbs or resolving targets.
const readWindowsQuickAccess = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$shell = New-Object -ComObject Shell.Application
$quick = $shell.NameSpace('shell:::{679F85CB-0220-4080-B29B-5540CC05AAB6}')
$count = 0
$folders = @(if ($null -ne $quick) {
  foreach ($item in $quick.Items()) {
    try {
      if (!$item.IsFolder) { continue }
      $pinned = $item.ExtendedProperty('System.Home.IsPinned')
      if ($pinned -isnot [bool]) { $pinned = $item.ExtendedProperty('System.IsPinnedToNameSpaceTree') }
      if ($pinned -isnot [bool] -or !$pinned) { continue }
      [pscustomobject]@{Path = [string]$item.Path; Name = [string]$item.Name; Kind = 'folder'}
      $count++
      if ($count -ge 64) { break }
    } catch { continue }
  }
})
ConvertTo-Json -InputObject $folders -Compress
`

func explorerSystemFavorites(ctx context.Context) []explorerSystemFavorite {
	var known []explorerSystemFavorite
	for _, entry := range []struct {
		id         *windows.KNOWNFOLDERID
		name, kind string
	}{
		{windows.FOLDERID_Desktop, "桌面", "computer"},
		{windows.FOLDERID_Downloads, "下载", "download"},
		{windows.FOLDERID_Documents, "文档", "document"},
		{windows.FOLDERID_Pictures, "图片", "image"},
		{windows.FOLDERID_Music, "音乐", "audio"},
		{windows.FOLDERID_Videos, "视频", "video"},
	} {
		if path, err := windows.KnownFolderPath(entry.id, windows.KF_FLAG_DONT_VERIFY); err == nil {
			known = append(known, explorerSystemFavorite{Path: path, Name: entry.name, Kind: entry.kind})
		}
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return cleanExplorerSystemFavorites(known, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(dir, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", readWindowsQuickAccess)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	var pinned []explorerSystemFavorite
	if data, err := cmd.Output(); err == nil {
		if err := json.Unmarshal(data, &pinned); err != nil {
			pinned = nil
		}
	}
	return cleanExplorerSystemFavorites(known, pinned)
}
