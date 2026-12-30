package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
	"golang.org/x/sys/windows"
)

// Steam places InternetShortcut files on the desktop. Don't dispatch arbitrary
// URL protocols or accept a command line from these files.
func steamShortcut(path string) (string, string) {
	f, err := os.Open(path)
	if err != nil {
		return "", ""
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 65537))
	if err != nil || len(data) > 65536 {
		return "", ""
	}
	var address, icon string
	inSection := false
	for _, line := range strings.Split(strings.TrimPrefix(string(data), "\ufeff"), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			inSection = strings.EqualFold(line, "[InternetShortcut]")
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !inSection || !ok {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "url":
			if address != "" {
				return "", ""
			}
			address = strings.TrimSpace(value)
		case "iconfile":
			icon = strings.TrimSpace(value)
		}
	}
	id, ok := strings.CutPrefix(strings.ToLower(address), "steam://rungameid/")
	if !ok || len(id) < 1 || len(id) > 20 || strings.Trim(id, "0123456789") != "" {
		return "", ""
	}
	return "steam://rungameid/" + id, icon
}

func localShortcutFile(path string) bool {
	if !filepath.IsAbs(path) || networkSizePath(path) {
		return false
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	return err == nil && st.Mode().IsRegular() && st.Size() <= 1<<20 && (!strings.EqualFold(filepath.Ext(path), ".lnk") || validShellLinkHeader(f))
}

func windowsShortcutIcon(path string) string {
	if !localShortcutFile(path) {
		return ""
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".lnk":
		var icon string
		target, err := readStoredShortcut(path, &icon)
		// Do not ask Explorer to fetch an icon or target on a network share.
		if err != nil || !filepath.IsAbs(target) || networkSizePath(target) {
			return ""
		}
		if icon != "" {
			icon = newExpand(strings.Trim(icon, `"`))
			if !filepath.IsAbs(icon) || networkSizePath(icon) {
				return ""
			}
		}
	case ".url":
		_, icon := steamShortcut(path)
		if !strings.EqualFold(filepath.Ext(icon), ".ico") || !newLocalFile(icon) {
			return ""
		}
		path = icon
	default:
		return ""
	}
	const iconOnly = 0x04
	return shellPNG(shellItemImage(path, 96, true, iconOnly))
}

func openWindowsShortcut(path string) (explorerShellResult, error) {
	var result explorerShellResult
	if !localShortcutFile(path) {
		return result, errors.New("快捷方式已移动或不可访问")
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".lnk":
		target, err := readDirectoryShortcut(path)
		if err != nil || !strings.EqualFold(filepath.Ext(target), ".exe") || !newLocalFile(target) {
			return result, errors.New("找不到快捷方式指向的本机程序，请检查安装位置")
		}
		if shellScriptHost(target) {
			return result, errors.New("不直接运行指向命令或脚本解释器的快捷方式")
		}
		// Pass the original link to Windows. It owns arguments, working
		// directory, elevation prompts and the process's show state.
	case ".url":
		address, _ := steamShortcut(path)
		if address == "" {
			return explorerShellResult{Preview: true}, nil
		}
		path = address
	default:
		return result, errShellRead
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return result, err
	}
	return result, windows.ShellExecute(0, nil, file, nil, nil, windows.SW_SHOWNORMAL)
}
