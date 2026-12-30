package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func validShellLinkHeader(r io.Reader) bool {
	// ShellLinkHeader size and CLSID_ShellLink. Check before loading via COM.
	var header [20]byte
	_, err := io.ReadFull(r, header[:])
	return err == nil && bytes.Equal(header[:], []byte{0x4c, 0, 0, 0, 1, 0x14, 2, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46})
}

// The default and shared operations are navigation only. Opening a program
// requires an explicit action from the local Windows owner.
func (b *fileBrowser) directoryShortcut(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct{ Path, Version, Action string }
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || strings.ContainsFunc(req.Path, unicode.IsControl) ||
		(req.Action != "" && req.Action != "open" && req.Action != "target") {
		browserFail(w, local, errors.New("操作参数无效"))
		return
	}
	if req.Action != "" && !explorerLocationsAllowed(r, local) {
		http.NotFound(w, r)
		return
	}
	urlLink := strings.EqualFold(filepath.Ext(req.Path), ".url") && req.Action == "open"
	if !urlLink && !strings.EqualFold(filepath.Ext(req.Path), ".lnk") {
		browserFail(w, local, errors.New("请选择有效的快捷方式"))
		return
	}
	p, scope, err := b.resolve(r, local, false, req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	b.mu.Lock()
	ref, ok := b.references[req.Version]
	b.mu.Unlock()
	if !ok || ref.Ref == nil || time.Since(ref.At) > 15*time.Minute {
		browserFail(w, local, errors.New("选择已过期，请刷新目录后重新选择"))
		return
	}
	if err = ref.Ref.Check(p); err != nil {
		browserFail(w, local, err)
		return
	}
	f, err := toolbox.BrowseOpen(p)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > 1<<20 {
		browserFail(w, local, errors.New("快捷方式无效或过大"))
		return
	}
	openShortcut := func() {
		if networkSizePath(f.Name()) || !strings.EqualFold(filepath.Ext(f.Name()), filepath.Ext(req.Path)) || ref.Ref.Check(f.Name()) != nil {
			browserFail(w, local, errors.New("请重新选择本机快捷方式"))
			return
		}
		result, err := runExplorerShell(r.Context(), explorerShellInput{Action: "open-shortcut", Paths: []string{f.Name()}})
		if err != nil {
			browserFail(w, local, err)
			return
		}
		send(w, map[string]bool{"Launched": !result.Preview, "Preview": result.Preview})
	}
	if urlLink {
		openShortcut()
		return
	}
	if !validShellLinkHeader(f) {
		browserFail(w, local, errors.New("文件不是有效的 Windows 快捷方式"))
		return
	}
	target, err := readDirectoryShortcut(f.Name())
	if err == nil {
		err = ref.Ref.Check(f.Name())
	}
	if err == nil && (!filepath.IsAbs(target) || strings.ContainsFunc(target, unicode.IsControl)) {
		err = errors.New("快捷方式没有可访问的目标路径")
	}
	display := target
	if err == nil && req.Action == "target" {
		send(w, map[string]string{"Path": target})
		return
	}
	if err == nil && !local {
		// Check lexical scope before opening the target, including network paths.
		var relative string
		relative, err = filepath.Rel(scope.Root, target)
		if err == nil {
			display = filepath.ToSlash(relative)
			target, err = scope.Resolve(display, false)
		}
		if err == nil && display == "." {
			display = ""
		}
	}
	if err == nil {
		opened, openErr := toolbox.BrowseOpen(target)
		if openErr != nil {
			err = errors.New("快捷方式目标不可访问，请检查磁盘是否连接、目录是否已移动或删除")
		} else {
			info, statErr := opened.Stat()
			if statErr == nil && info.Mode().IsRegular() && req.Action == "open" && strings.EqualFold(filepath.Ext(target), ".exe") && !networkSizePath(target) {
				opened.Close()
				openShortcut()
				return
			}
			if statErr != nil || !info.IsDir() {
				err = errors.New("此快捷方式没有可打开的文件夹目标")
			}
			if local {
				display = opened.Name()
			}
			opened.Close()
		}
	}
	if err != nil {
		browserFail(w, local, err)
		return
	}
	if r.Context().Err() == nil {
		send(w, map[string]string{"Path": display})
	}
}
