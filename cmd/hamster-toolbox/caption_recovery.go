package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const captionReceipt = ".caption-members.json"

type captionCheckFile struct {
	name, hash string
	info       os.FileInfo
}

func inspectCaptionFile(ctx context.Context, dir *os.Root, name, hash string) (captionCheckFile, error) {
	if err := ctx.Err(); err != nil {
		return captionCheckFile{}, err
	}
	st, err := dir.Lstat(name)
	if err != nil {
		return captionCheckFile{}, err
	}
	if !st.Mode().IsRegular() {
		return captionCheckFile{}, errCaptionHash
	}
	return captionCheckFile{name, hash, st}, nil
}

func (item captionCheckFile) verify(ctx context.Context, dir *os.Root, buf []byte, progress io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, err := dir.Open(item.name)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	var dst io.Writer = h
	if progress != nil {
		dst = io.MultiWriter(h, progress)
	}
	n, err := io.CopyBuffer(dst, captionReader{ctx, f}, buf)
	if err != nil {
		return err
	}
	if n != item.info.Size() || !strings.EqualFold(fmt.Sprintf("%x", h.Sum(nil)), item.hash) {
		return errCaptionHash
	}
	return nil
}

// One counter per job. Count bytes in the hash pass and publish at most
// ten times a second, even for runtimes containing thousands of tiny files.
type captionCheckProgress struct {
	installer *captionInstaller
	file      string
	done      int64
	last      time.Time
}

func (p *captionCheckProgress) Write(b []byte) (int, error) {
	p.done += int64(len(b))
	if time.Since(p.last) >= 100*time.Millisecond {
		p.flush()
	}
	return len(b), nil
}

func (p *captionCheckProgress) flush() {
	a := p.installer
	a.mu.Lock()
	a.progress.File = p.file
	a.progress.Done = min(p.done, a.progress.Total)
	a.mu.Unlock()
	p.last = time.Now()
}

func (a *captionInstaller) verifyFiles(ctx context.Context, dir *os.Root, files []captionCheckFile) error {
	var total int64
	for _, file := range files {
		total += file.info.Size()
	}
	a.mu.Lock()
	a.progress.Total, a.progress.Done = total, 0
	a.mu.Unlock()
	p := &captionCheckProgress{installer: a}
	defer p.flush()
	buf := make([]byte, 128<<10)
	for _, file := range files {
		p.file = file.name
		if err := file.verify(ctx, dir, buf, p); err != nil {
			return fmt.Errorf("%s · %w", file.name, err)
		}
	}
	return nil
}

func (a *captionInstaller) verify(ctx context.Context, root string, c captionComponent) (string, error) {
	dir, err := os.OpenRoot(filepath.Join(root, c.ID))
	if err != nil {
		return "", err
	}
	defer dir.Close()
	result := "校验通过"
	if !captionInstalled(root, c.ID) {
		return "", fmt.Errorf("%w · 组件缺少文件或文件大小不符", errCaptionHash)
	}
	var archives bool
	var files []captionCheckFile
	for _, f := range c.Files {
		if f.archive() {
			archives = true
			continue
		}
		file, err := inspectCaptionFile(ctx, dir, f.Name, f.Hash)
		if err != nil {
			return "", fmt.Errorf("%s · %w", f.Name, err)
		}
		files = append(files, file)
	}
	if archives {
		members, err := captionReceiptMembers(dir)
		if err != nil {
			return "", err
		}
		if members == nil {
			// Legacy script installs have no per-file receipt. Still hash
			// any ordinary model files in the same component.
			result = "已检查关键文件"
		}
		for name, hash := range members {
			if !filepath.IsLocal(name) || len(hash) != 64 {
				return "", errCaptionHash
			}
			file, err := inspectCaptionFile(ctx, dir, name, hash)
			if err != nil {
				return "", fmt.Errorf("%s · %w", name, err)
			}
			files = append(files, file)
		}
	}
	if err := a.verifyFiles(ctx, dir, files); err != nil {
		return "", err
	}
	return result, nil
}

// Receipts are only used for read-only integrity checks. Never use paths
// from an on-disk receipt to decide what can be replaced or deleted.
func captionReceiptMembers(dir *os.Root) (map[string]string, error) {
	receipt, err := dir.Open(captionReceipt)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer receipt.Close()
	var members map[string]string
	if err := json.NewDecoder(io.LimitReader(receipt, 8<<20)).Decode(&members); err != nil || len(members) == 0 {
		return nil, fmt.Errorf("%s · %w", captionReceipt, errCaptionHash)
	}
	return members, nil
}

// Do not interrupt playback or an in-flight batch to replace loaded DLLs or
// weights. The slot is needed only for publication, never during downloads.
func (e *captionEngine) changeComponent(ctx context.Context, change func() error) error {
	if e != nil {
		select {
		case e.slot <- struct{}{}:
			defer func() { <-e.slot }()
		default:
			return errCaptionBusy
		}
		if e.activity.busy() {
			return errCaptionBusy
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if e != nil {
		e.release()
		e.fallbackUntil.Store(0)
	}
	return change()
}

func (a *captionInstaller) rememberBackup(path string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.progress.Backup != "" {
		a.progress.Backup += "\n"
	}
	a.progress.Backup += path
}

func (a *captionInstaller) publish(ctx context.Context, e *captionEngine, root string, c captionComponent, out string, members map[string]string) error {
	dest := filepath.Join(root, c.ID)
	st, err := os.Lstat(dest)
	if os.IsNotExist(err) {
		if c.ID == "gpu" || c.ID == "mtcpu" {
			return e.changeComponent(ctx, func() error { return os.Rename(out, dest) })
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return os.Rename(out, dest)
	}
	if err != nil {
		return err
	}
	if !st.IsDir() || e == nil {
		return fmt.Errorf("安装目录已存在：%s", dest)
	}
	// Keep the previous directory outside the temporary extraction tree.
	// Even if rollback itself fails, the original must remain recoverable.
	backup, err := os.MkdirTemp(root, ".backup-"+c.ID+"-")
	if err != nil {
		return err
	}
	old := filepath.Join(backup, c.ID)
	err = e.changeComponent(ctx, func() error {
		if err := os.Rename(dest, old); err != nil {
			return err
		}
		if err := os.Rename(out, dest); err != nil {
			return errors.Join(err, os.Rename(old, dest))
		}
		return nil
	})
	if err == nil {
		// Only discard byte-for-byte duplicates from the just verified
		// package. Keep modified files, custom files and unrecognized paths.
		for _, f := range c.Files {
			if !f.archive() {
				members[f.Name] = f.Hash
			}
		}
		cleanCaptionBackup(ctx, old, members)
	}
	if remErr := os.Remove(backup); remErr != nil && !os.IsNotExist(remErr) {
		a.rememberBackup(backup)
	}
	return err
}

func cleanCaptionBackup(ctx context.Context, old string, members map[string]string) {
	dir, err := os.OpenRoot(old)
	if err != nil {
		return
	}
	buf := make([]byte, 128<<10)
	for name, hash := range members {
		if ctx.Err() != nil {
			break
		}
		file, err := inspectCaptionFile(ctx, dir, name, hash)
		if err != nil || file.verify(ctx, dir, buf, nil) != nil {
			continue
		}
		if dir.Remove(name) != nil {
			continue
		}
		for p := filepath.Dir(name); p != "."; p = filepath.Dir(p) {
			if dir.Remove(p) != nil {
				break
			}
		}
	}
	dir.Close()
	_ = os.Remove(old)
}

// Only remove known model files with the catalogue's original bytes.
// Unknown files, auxiliary runtimes, offline originals and caches are kept.
func (a *captionInstaller) remove(ctx context.Context, e *captionEngine, root string, c captionComponent) error {
	dest := filepath.Join(root, c.ID)
	if st, err := os.Lstat(dest); err != nil || !st.IsDir() || !c.model() {
		return errors.New("无效的字幕组件")
	}
	dir, err := os.OpenRoot(dest)
	if err != nil {
		return err
	}
	defer dir.Close()
	var files []captionCheckFile
	for _, f := range c.Files {
		if f.archive() {
			continue
		}
		file, err := inspectCaptionFile(ctx, dir, f.Name, f.Hash)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("%s · %w", f.Name, err)
		}
		files = append(files, file)
	}
	if len(files) == 0 {
		return errors.New("无效的字幕组件")
	}
	if err := a.verifyFiles(ctx, dir, files); err != nil {
		return err
	}
	// Windows may lock one file in a model while the others are removable.
	// Quarantine the complete set before deleting any of it.
	pending := ".remove-" + randomID()
	if err := dir.Mkdir(pending, 0700); err != nil {
		return err
	}
	var moved []string
	err = e.changeComponent(ctx, func() error {
		for _, file := range files {
			expected := file.info
			st, err := dir.Lstat(file.name)
			if err != nil || !os.SameFile(expected, st) || st.Size() != expected.Size() || !st.ModTime().Equal(expected.ModTime()) {
				return errCaptionHash
			}
		}
		for _, file := range files {
			name := file.name
			if err := dir.Rename(name, filepath.Join(pending, name)); err != nil {
				for _, prior := range moved {
					err = errors.Join(err, dir.Rename(filepath.Join(pending, prior), prior))
				}
				return err
			}
			moved = append(moved, name)
		}
		return nil
	})
	if err == nil {
		for _, name := range moved {
			err = errors.Join(err, dir.Remove(filepath.Join(pending, name)))
		}
	}
	if remErr := dir.Remove(pending); remErr != nil {
		a.rememberBackup(filepath.Join(dest, pending))
		err = errors.Join(err, remErr)
	}
	dir.Close()
	if err == nil {
		_ = os.Remove(dest) // only succeeds when empty
	}
	return err
}
