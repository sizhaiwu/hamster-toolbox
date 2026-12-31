package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var captionHTTP = &http.Client{
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 8 || req.URL.Scheme != "https" {
			return errors.New("下载重定向异常")
		}
		return nil
	},
}

func (a *captionInstaller) phase(label string, done int64) {
	a.mu.Lock()
	a.progress.Phase = label
	a.progress.Done = done
	a.mu.Unlock()
}

func (a *captionInstaller) install(ctx context.Context, root string, c captionComponent, offline bool) error {
	return a.installComponent(ctx, nil, root, c, offline)
}

func (a *captionInstaller) installComponent(ctx context.Context, e *captionEngine, root string, c captionComponent, offline bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	dest := filepath.Join(root, c.ID)
	if st, err := os.Lstat(dest); err == nil {
		if e == nil || !st.IsDir() {
			return fmt.Errorf("安装目录已存在：%s", dest)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	cache := filepath.Join(root, ".downloads", c.ID)
	for _, dir := range []string{root, filepath.Dir(cache), cache} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		st, err := os.Lstat(dir)
		if err != nil || !st.IsDir() {
			return fmt.Errorf("安装目录不可用：%s", dir)
		}
	}
	stage, err := os.MkdirTemp(root, ".install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	out := filepath.Join(stage, c.ID)
	if err := os.Mkdir(out, 0700); err != nil {
		return err
	}
	// The receipt contains hashes of ZIP members, not of the original
	// downloads. It supports explicit verification without a network request.
	members := map[string]string{}
	for _, f := range c.Files {
		if err := ctx.Err(); err != nil {
			return err
		}
		a.mu.Lock()
		a.progress.File = f.Name
		base := a.progress.Done
		a.mu.Unlock()
		part := filepath.Join(cache, f.Name+".part")
		manual := filepath.Join(root, "offline", c.ID, f.Name)
		if err := a.stageFile(ctx, f, base, manual, part, out, offline, members); err != nil {
			return fmt.Errorf("%s：%w", f.Name, err)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !captionInstalled(stage, c.ID) {
		return errors.New("组件解包后缺少必要文件")
	}
	if len(members) != 0 {
		p, err := json.Marshal(members)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(out, captionReceipt), p, 0600); err != nil {
			return err
		}
		members[captionReceipt] = fmt.Sprintf("%x", sha256.Sum256(p))
	}
	if err := a.publish(ctx, e, root, c, out, members); err != nil {
		return err
	}
	for _, f := range c.Files {
		_ = os.Remove(filepath.Join(cache, f.Name+".part"))
	}
	_ = os.Remove(cache)
	return nil
}

func (a *captionInstaller) stageFile(ctx context.Context, f captionAsset, base int64, manual, part, out string, offline bool, members map[string]string) error {
	unpack := func(src string) error {
		a.phase("校验并安装", base+f.Size)
		return unpackCaptionMember(ctx, src, out, f, members)
	}
	// Never remove user-supplied files. A wrong manual file should not
	// prevent choosing the online route or retrying a complete cached copy.
	if captionFileSize(manual) == f.Size {
		err := unpack(manual)
		var pathErr *os.PathError
		invalid := errors.Is(err, errCaptionHash) || (errors.As(err, &pathErr) && pathErr.Path == manual)
		if !invalid || (offline && captionFileSize(part) != f.Size) {
			return err
		}
	}
	if offline && captionFileSize(part) != f.Size {
		return errCaptionOffline
	}
	// If the resumed prefix was damaged, allow one clean attempt. Do not
	// repeatedly re-download a bad response from the upstream server.
	resumed := captionFileSize(part) > 0
	for {
		if !offline {
			if err := a.download(ctx, part, f, base); err != nil {
				return err
			}
		}
		err := unpack(part)
		if !errors.Is(err, errCaptionHash) {
			return err
		}
		if remErr := os.Remove(part); remErr != nil {
			return remErr
		}
		if offline || !resumed {
			return err
		}
		resumed = false
	}
}

func (a *captionInstaller) download(ctx context.Context, part string, f captionAsset, base int64) error {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			a.phase("连接中断，正在重试", base)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Second * time.Duration(attempt)):
			}
		}
		retry := false
		retry, err = a.fetch(ctx, part, f, base)
		if !retry || err == nil {
			return err
		}
	}
	return err
}

func (a *captionInstaller) fetch(ctx context.Context, part string, f captionAsset, base int64) (bool, error) {
	var offset int64
	if st, err := os.Lstat(part); err == nil {
		if !st.Mode().IsRegular() {
			return false, errors.New("临时文件异常")
		}
		offset = st.Size()
		if offset > f.Size {
			if err := os.Remove(part); err != nil {
				return false, err
			}
			offset = 0
		}
		if offset == f.Size {
			return false, nil
		}
	} else if !os.IsNotExist(err) {
		return false, err
	}
	a.phase("正在连接", base+offset)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	timer := time.AfterFunc(40*time.Second, cancel)
	defer timer.Stop()
	req, err := http.NewRequestWithContext(ctx, "GET", f.URL, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Accept-Encoding", "identity")
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	resp, err := captionHTTP.Do(req)
	if err != nil {
		return true, fmt.Errorf("%w · %s 连接失败，请检查网络或使用离线安装", errCaptionNetwork, req.URL.Hostname())
	}
	defer resp.Body.Close()
	if resp.StatusCode == 200 {
		offset = 0
	} else if resp.StatusCode == 206 {
		if resp.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", offset, f.Size-1, f.Size) {
			return false, fmt.Errorf("%w · 服务器返回的文件范围异常", errCaptionNetwork)
		}
	} else if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && offset > 0 {
		if err := os.Remove(part); err != nil {
			return false, err
		}
		return true, fmt.Errorf("%w · 服务器拒绝续传", errCaptionNetwork)
	} else {
		return resp.StatusCode >= 500 || resp.StatusCode == 429, fmt.Errorf("%w · %s 返回 HTTP %d，请重试或使用离线安装", errCaptionNetwork, req.URL.Hostname(), resp.StatusCode)
	}
	if resp.ContentLength >= 0 && resp.ContentLength != f.Size-offset {
		return false, fmt.Errorf("%w · %s 的下载大小不匹配", errCaptionNetwork, f.Name)
	}
	flags := os.O_WRONLY | os.O_APPEND
	if offset == 0 {
		// Never truncate another file through a link in the download cache.
		if err := os.Remove(part); err != nil && !os.IsNotExist(err) {
			return false, err
		}
		flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
	}
	file, err := os.OpenFile(part, flags, 0600)
	if err != nil {
		return false, err
	}
	defer file.Close()
	if offset > 0 && !captionCanResume(file) {
		return false, errors.New("临时文件异常")
	}
	buf := make([]byte, 128<<10)
	for offset < f.Size {
		n, readErr := resp.Body.Read(buf[:min(int64(len(buf)), f.Size-offset)])
		if n > 0 {
			timer.Reset(40 * time.Second)
			if _, err := file.Write(buf[:n]); err != nil {
				return false, err
			}
			offset += int64(n)
			a.phase("下载中", base+offset)
		}
		if readErr != nil && offset != f.Size {
			return true, fmt.Errorf("%w · 下载中断，已保留进度", errCaptionNetwork)
		}
	}
	return false, file.Sync()
}

var errCaptionHash = errors.New("文件校验失败，请重新下载原文件")

type captionReader struct {
	ctx context.Context
	r   io.Reader
}

func (r captionReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

// Never execute an installer or invoke the system Python. Extract only
// pinned ZIPs and Windows wheels into a new, unpublished directory.
func unpackCaptionAsset(ctx context.Context, src, out string, f captionAsset) error {
	return unpackCaptionMember(ctx, src, out, f, nil)
}

func unpackCaptionMember(ctx context.Context, src, out string, f captionAsset, members map[string]string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	st, err := in.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() != f.Size {
		return errCaptionHash
	}
	h := sha256.New()
	reader := captionReader{ctx, in}
	if f.archive() {
		if _, err := io.Copy(h, reader); err != nil {
			return err
		}
	} else {
		if err := writeCaptionFile(filepath.Join(out, f.Name), io.TeeReader(reader, h)); err != nil {
			return err
		}
	}
	if !strings.EqualFold(fmt.Sprintf("%x", h.Sum(nil)), f.Hash) {
		return errCaptionHash
	}
	if !f.archive() {
		return nil
	}
	z, err := zip.NewReader(in, st.Size())
	if err != nil {
		return err
	}
	for _, entry := range z.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		name := filepath.FromSlash(entry.Name)
		if !filepath.IsLocal(name) || !entry.Mode().IsRegular() {
			return errors.New("压缩包包含不支持的文件")
		}
		r, err := entry.Open()
		if err != nil {
			return err
		}
		h.Reset()
		err = writeCaptionFile(filepath.Join(out, name), io.TeeReader(captionReader{ctx, r}, h))
		r.Close()
		if err != nil {
			return err
		}
		if members != nil {
			members[name] = fmt.Sprintf("%x", h.Sum(nil))
		}
	}
	return nil
}
func writeCaptionFile(name string, r io.Reader) error {
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		return err
	}
	file, err := os.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, r)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	return closeErr
}
