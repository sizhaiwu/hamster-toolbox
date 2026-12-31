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
)

var captionHTTP = &http.Client{
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 8 || req.URL.Scheme != "https" {
			return errors.New("下载重定向异常")
		}
		return nil
	},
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
	files, err := a.collect(ctx, root, c, offline, false)
	if err != nil {
		return err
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
	for i, f := range c.Files {
		if err := ctx.Err(); err != nil {
			return err
		}
		a.mu.Lock()
		a.progress.File = f.Name
		a.progress.Phase = "校验并安装"
		a.mu.Unlock()
		if err := unpackCaptionMember(ctx, files[i], out, f, members); err != nil {
			return fmt.Errorf("%s：%w", f.Name, err)
		}
		if offline {
			a.mu.Lock()
			a.progress.Done += f.Size
			a.mu.Unlock()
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
