package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
)

var bundleEntries = []string{"LICENSE", "THIRD-PARTY.txt", "GO-DEPENDENCIES.txt", "TERMINAL-LICENSES.txt", "QUICKSTART.txt", "start-toolbox.cmd", "VERSION.txt", "tools-manifest.json", "desktop-client-info.json", "release-info.json", "desktop-runtime", "hamster-toolbox.exe", "hamster-toolbox-desktop.exe"}

func updateHash(path string) (string, error) {
	f, e := os.Open(path)
	if e != nil {
		return "", e
	}
	defer f.Close()
	h := sha256.New()
	_, e = io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), e
}
func verifyUpdateTree(dir string, m appupdate.Manifest) error {
	return verifyOrCompleteTree(dir, "", m)
}
func verifyOrCompleteTree(dir, source string, m appupdate.Manifest) error {
	var info struct {
		Version, Revision, ExecutableSHA256, DesktopExecutableSHA256, ToolsManifestSHA256 string
		DesktopClient                                                                     struct{ SHA256 string }
	}
	raw, e := readUpdateFile(filepath.Join(dir, "release-info.json"), 1<<20)
	if e != nil || json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf}), &info) != nil || info.Version != m.Version || info.Revision != m.Revision() || m.Tools != "" && !strings.EqualFold(info.ToolsManifestSHA256, m.Tools) {
		return errors.New("升级后的发布信息与目标构建不匹配")
	}
	for name, want := range map[string]string{"hamster-toolbox.exe": info.ExecutableSHA256, "hamster-toolbox-desktop.exe": info.DesktopExecutableSHA256, "tools-manifest.json": info.ToolsManifestSHA256} {
		if got, e := updateHash(filepath.Join(dir, name)); e != nil || !strings.EqualFold(got, want) {
			return fmt.Errorf("升级文件不匹配：%s", name)
		}
	}
	client := desktopClientManager{root: filepath.Join(dir, "desktop-runtime"), supported: true, version: m.Version, hash: strings.ToLower(info.DesktopClient.SHA256)}
	bundle, e := client.inventory()
	if e != nil || m.Schema == 3 && bundle.Runtime != m.Runtime {
		return errors.New("桌面运行时版本或清单不匹配")
	}
	for _, entry := range bundle.Files {
		if !filepath.IsLocal(entry.Path) || strings.Contains(entry.Path, ":") || filepath.ToSlash(filepath.Clean(entry.Path)) != entry.Path {
			return errors.New("运行时路径无效")
		}
		target := filepath.Join(client.root, entry.Path)
		if _, err := os.Lstat(target); os.IsNotExist(err) && m.Schema == 3 && source != "" && !strings.HasPrefix(entry.Path, "resources/app/") {
			from := filepath.Join(source, "desktop-runtime", entry.Path)
			if !regularClientFile(from) || cleanClientDirectories(filepath.Dir(from)) != nil {
				return errors.New("缺少可复用的运行时组件")
			}
			if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
				return err
			}
			if err = os.Link(from, target); err != nil {
				return fmt.Errorf("无法复用桌面组件，请重试完整更新：%w", err)
			}
		}
		if hash, e := updateHash(target); e != nil || !strings.EqualFold(hash, entry.SHA256) {
			return fmt.Errorf("桌面组件校验失败：%s", entry.Path)
		}
	}
	if !client.installed() {
		return errors.New("升级包桌面组件不完整")
	}
	return nil
}
func unpackComponents(file *os.File, size int64, dest string) error {
	z, err := zip.NewReader(file, size)
	if err != nil {
		return err
	}
	allowed := map[string]bool{}
	for _, n := range bundleEntries {
		allowed[n] = true
	}
	left := int64(2 << 30)
	for _, entry := range z.File {
		name := strings.TrimSuffix(strings.ReplaceAll(entry.Name, "\\", "/"), "/")
		if name == "UPDATE.txt" {
			continue
		}
		top, _, sub := strings.Cut(name, "/")
		if !allowed[top] || sub && top != "desktop-runtime" || strings.Contains(name, ":") || !filepath.IsLocal(name) || filepath.ToSlash(filepath.Clean(name)) != name || entry.Mode()&os.ModeSymlink != 0 {
			return errors.New("便携升级包包含非程序文件或无效路径")
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > uint64(left) {
			return errors.New("升级包内容异常")
		}
		left -= int64(entry.UncompressedSize64)
		target := filepath.Join(dest, filepath.FromSlash(name))
		if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			return err
		}
		in, e := entry.Open()
		if e != nil {
			return e
		}
		out, e := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
		if e != nil {
			in.Close()
			return e
		}
		n, e := io.Copy(out, io.LimitReader(in, int64(entry.UncompressedSize64)+1))
		if e = errors.Join(e, in.Close(), out.Sync(), out.Close()); e != nil {
			return e
		}
		if uint64(n) != entry.UncompressedSize64 {
			return io.ErrUnexpectedEOF
		}
	}
	return nil
}

// Both trees live on the same volume. Never rename the user's data or tools.
// On rollback failure preserve the transaction directory for manual recovery.
func replaceComponents(dir, stage, old string, verify func() error) (err error) {
	var saved, placed []string
	defer func() {
		if err == nil {
			return
		}
		var undo error
		for i := len(placed) - 1; i >= 0; i-- {
			name := placed[i]
			undo = errors.Join(undo, os.Rename(filepath.Join(dir, name), filepath.Join(stage, name)))
		}
		for i := len(saved) - 1; i >= 0; i-- {
			name := saved[i]
			undo = errors.Join(undo, os.Rename(filepath.Join(old, name), filepath.Join(dir, name)))
		}
		if undo != nil {
			err = errors.Join(err, fmt.Errorf("自动恢复未完成，旧文件保留在 %s：%w", old, undo))
		}
	}()
	for _, name := range bundleEntries {
		target := filepath.Join(dir, name)
		if _, e := os.Lstat(target); e == nil {
			if err = os.Rename(target, filepath.Join(old, name)); err != nil {
				return err
			}
			saved = append(saved, name)
		} else if !os.IsNotExist(e) {
			return e
		}
		if err = os.Rename(filepath.Join(stage, name), target); err != nil {
			return err
		}
		placed = append(placed, name)
	}
	return verify()
}
func installComponents(dir string, file *os.File, m appupdate.Manifest) error {
	tx, e := os.MkdirTemp(dir, ".upgrade-*")
	if e != nil {
		return e
	}
	stage, old := filepath.Join(tx, "next"), filepath.Join(tx, "previous")
	defer func() { _ = os.RemoveAll(stage); _ = os.Remove(old); _ = os.Remove(tx) }()
	if e = os.Mkdir(old, 0700); e != nil {
		return e
	}
	if e = unpackComponents(file, m.Size, stage); e != nil {
		return e
	}
	if e = verifyOrCompleteTree(stage, dir, m); e != nil {
		return e
	}
	if e = replaceComponents(dir, stage, old, func() error { return verifyUpdateTree(dir, m) }); e != nil {
		return e
	}
	_ = os.RemoveAll(old)
	return nil
}
