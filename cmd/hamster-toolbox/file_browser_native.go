package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func (b *fileBrowser) openLocalDirectory(r *http.Request) error {
	var req struct{ Path string }
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		return errors.New("请选择已进入的本机目录")
	}
	dir, err := browseLocalDirectory(req.Path)
	if err != nil {
		return err
	}
	return b.openDirectory(dir)
}

func browseLocalDirectory(path string) (string, error) {
	if !filepath.IsAbs(path) || strings.ContainsFunc(path, unicode.IsControl) {
		return "", errors.New("请选择已进入的本机目录")
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("请选择文件夹")
	}
	return f.Name(), nil
}
