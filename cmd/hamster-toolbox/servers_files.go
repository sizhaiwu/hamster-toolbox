package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

const sshTextLimit = 2 * 1024 * 1024

type sshFileLock struct {
	gate chan struct{}
	refs int
}

func (m *serverManager) lockFile(ctx context.Context, t *sshTerminal, p string) (func(), error) {
	key := t.target + "\x00" + path.Clean(p)
	m.mu.Lock()
	if m.fileLocks == nil {
		m.fileLocks = map[string]*sshFileLock{}
	}
	lock := m.fileLocks[key]
	if lock == nil {
		lock = &sshFileLock{gate: make(chan struct{}, 1)}
		m.fileLocks[key] = lock
	}
	lock.refs++
	m.mu.Unlock()
	releaseRef := func() {
		m.mu.Lock()
		lock.refs--
		if lock.refs == 0 {
			delete(m.fileLocks, key)
		}
		m.mu.Unlock()
	}
	select {
	case lock.gate <- struct{}{}:
		return func() { <-lock.gate; releaseRef() }, nil
	case <-ctx.Done():
		releaseRef()
		return nil, ctx.Err()
	case <-t.done:
		releaseRef()
		return nil, errors.New("连接已断开")
	}
}

type sshFile struct {
	Name, Path, Mode string
	Size             int64
	Dir, Link        bool
	Modified         time.Time
}

func remoteSSHPath(p string) (string, error) {
	if !strings.HasPrefix(p, "/") || len(p) > 4096 || strings.ContainsAny(p, "\x00\r\n") {
		return "", errors.New("请填写服务器上的绝对路径")
	}
	return path.Clean(p), nil
}
func remoteSSHName(n string) error {
	if n == "" || n == "." || n == ".." || len(n) > 255 || strings.ContainsAny(n, "/\x00\r\n") {
		return errors.New("请输入有效名称，不能包含路径分隔符")
	}
	return nil
}
func (t *sshTerminal) withFiles(ctx context.Context, timeout time.Duration, fn func(context.Context, *sftp.Client) error) error {
	if t.client == nil {
		return errors.New("本机文件请通过工具箱资源管理器操作；SFTP 仅用于 SSH 连接")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	select {
	case t.ops <- struct{}{}:
		defer func() { <-t.ops }()
	case <-ctx.Done():
		return ctx.Err()
	case <-t.done:
		return errors.New("终端已断开")
	}
	// Opening the subsystem may itself stall. Closing the SSH connection is the
	// only way to interrupt that handshake without leaving a goroutine behind.
	stopOpen := context.AfterFunc(ctx, func() { t.close() })
	openTimeout := time.AfterFunc(20*time.Second, func() { t.close() })
	sc, e := sftp.NewClient(t.client)
	openTimeout.Stop()
	stopOpen()
	if e != nil {
		return errors.New("服务器未开启 SFTP，终端仍可使用")
	}
	defer sc.Close()
	stop := context.AfterFunc(ctx, func() { sc.Close() })
	defer stop()
	return fn(ctx, sc)
}
func sshText(sc *sftp.Client, p string) (string, string, error) {
	f, e := sc.Open(p)
	if e != nil {
		return "", "", e
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil {
		return "", "", e
	}
	if !info.Mode().IsRegular() || info.Size() > sshTextLimit {
		return "", "", errors.New("仅支持编辑不超过 2 MB 的 UTF-8 文本，请下载后使用本地软件处理")
	}
	b, e := io.ReadAll(io.LimitReader(f, sshTextLimit+1))
	if e != nil {
		return "", "", e
	}
	if len(b) > sshTextLimit || !utf8.Valid(b) || strings.ContainsRune(string(b), 0) {
		return "", "", errors.New("文件不是有效 UTF-8 文本或内容过大")
	}
	sum := sha256.Sum256(b)
	return string(b), hex.EncodeToString(sum[:]), nil
}

// All replacements are written beside the destination, then atomically
// renamed. Never remove the destination as a fallback for missing extensions.
func sshWrite(sc *sftp.Client, p string, src io.Reader, overwrite bool, version string) (err error) {
	info, e := sc.Lstat(p)
	exists := e == nil
	if e != nil && !os.IsNotExist(e) {
		return e
	}
	perm := os.FileMode(0644)
	if exists {
		if !info.Mode().IsRegular() {
			return errors.New("目标不是普通文件，不能覆盖目录或链接")
		}
		perm = info.Mode().Perm()
		if !overwrite {
			return errors.New("目标文件已存在，请选择其他名称或明确允许覆盖")
		}
	}
	if version != "" {
		_, v, e := sshText(sc, p)
		if e != nil || v != version {
			return errors.New("文件已被其他程序修改，请重新读取后再保存")
		}
	}
	tmp := path.Join(path.Dir(p), ".hamster-upload-"+randomID())
	f, e := sc.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if e != nil {
		return e
	}
	defer sc.Remove(tmp)
	if e = f.Chmod(0600); e == nil {
		_, e = io.Copy(f, src)
	}
	ce := f.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		return e
	}
	if e = sc.Chmod(tmp, perm); e != nil {
		return e
	}
	// Recheck immediately before the replace as uploads may take a long time.
	if version != "" {
		_, v, e := sshText(sc, p)
		if e != nil || v != version {
			return errors.New("文件在保存期间被修改，未覆盖原文件")
		}
	}
	latest, e := sc.Lstat(p)
	if e == nil && !latest.Mode().IsRegular() {
		return errors.New("目标已变为目录或链接，未写入")
	}
	if e != nil && !os.IsNotExist(e) {
		return e
	}
	if e == nil {
		if !overwrite {
			return errors.New("目标文件刚刚被创建，未覆盖")
		}
		if _, ok := sc.HasExtension("posix-rename@openssh.com"); !ok {
			return errors.New("此服务器不支持安全覆盖，请另存为新文件")
		}
		return sc.PosixRename(tmp, p)
	}
	return sc.Rename(tmp, p)
}
func (m *serverManager) fileAction(w http.ResponseWriter, r *http.Request, t *sshTerminal, q sshRequest) {
	if t.client == nil {
		fail(w, errors.New("本机文件请通过工具箱资源管理器操作；SFTP 仅用于 SSH 连接"))
		return
	}
	if q.Action == "download" {
		p, e := remoteSSHPath(q.Path)
		if e != nil {
			fail(w, e)
			return
		}
		m.mu.Lock()
		for k, v := range m.tickets {
			if time.Now().After(v.expires) {
				delete(m.tickets, k)
			}
		}
		if len(m.tickets) >= 1024 {
			m.mu.Unlock()
			fail(w, errors.New("下载请求过多，请稍后重试"))
			return
		}
		ticket := randomID()
		m.tickets[ticket] = sshDownloadTicket{owner: t.owner, id: t.id, path: p, expires: time.Now().Add(time.Minute)}
		m.mu.Unlock()
		send(w, map[string]string{"URL": "/server-download?ticket=" + url.QueryEscape(ticket)})
		return
	}
	var result any = map[string]bool{"OK": true}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if q.Action == "write" || q.Action == "remove" || q.Action == "rename" {
		unlock, e := m.lockFile(ctx, t, q.Path)
		if e != nil {
			fail(w, e)
			return
		}
		defer unlock()
	}
	e := t.withFiles(ctx, 45*time.Second, func(ctx context.Context, sc *sftp.Client) error {
		p := q.Path
		if p == "" && q.Action == "files" {
			var e error
			p, e = sc.Getwd()
			if e != nil {
				return e
			}
		}
		p, e := remoteSSHPath(p)
		if e != nil {
			return e
		}
		switch q.Action {
		case "files":
			entries, e := sc.ReadDirContext(ctx, p)
			if e != nil {
				return e
			}
			if len(entries) > 50000 {
				return errors.New("此目录超过 50000 项，请输入更具体的子目录")
			}
			files := make([]sshFile, 0, len(entries))
			for _, f := range entries {
				files = append(files, sshFile{Name: f.Name(), Path: path.Join(p, f.Name()), Mode: f.Mode().String(), Size: f.Size(), Dir: f.IsDir(), Link: f.Mode()&os.ModeSymlink != 0, Modified: f.ModTime()})
			}
			sort.Slice(files, func(i, j int) bool {
				if files[i].Dir != files[j].Dir {
					return files[i].Dir
				}
				return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
			})
			result = map[string]any{"Path": p, "Entries": files}
			t.mu.Lock()
			t.directory = p
			t.mu.Unlock()
		case "read":
			text, version, e := sshText(sc, p)
			if e != nil {
				return e
			}
			result = map[string]string{"Text": text, "Version": version, "Path": p}
		case "write":
			if len(q.Text) > sshTextLimit || !utf8.ValidString(q.Text) || strings.ContainsRune(q.Text, 0) {
				return errors.New("只支持不超过 2 MB 的 UTF-8 文本")
			}
			if e = sshWrite(sc, p, strings.NewReader(q.Text), q.Version != "", q.Version); e != nil {
				return e
			}
			sum := sha256.Sum256([]byte(q.Text))
			result = map[string]string{"Version": hex.EncodeToString(sum[:])}
		case "mkdir":
			if e = remoteSSHName(q.Name); e != nil {
				return e
			}
			return sc.Mkdir(path.Join(p, q.Name))
		case "rename":
			if p == "/" {
				return errors.New("不能重命名根目录")
			}
			if e = remoteSSHName(q.Name); e != nil {
				return e
			}
			target := path.Join(path.Dir(p), q.Name)
			if _, e = sc.Lstat(target); !os.IsNotExist(e) {
				return errors.New("目标名称已存在或无法确认，请换个名称")
			}
			return sc.Rename(p, target)
		case "remove":
			if p == "/" {
				return errors.New("不能删除根目录")
			}
			info, e := sc.Lstat(p)
			if e != nil {
				return e
			}
			if info.IsDir() {
				return sc.RemoveDirectory(p)
			}
			return sc.Remove(p)
		default:
			return errors.New("未知文件操作")
		}
		return nil
	})
	if e != nil {
		fail(w, fmt.Errorf("远程文件操作失败：%w", e))
		return
	}
	send(w, result)
}
func (m *serverManager) upload(w http.ResponseWriter, r *http.Request, owner string) {
	t, e := m.terminal(r.URL.Query().Get("id"), owner)
	if e != nil {
		fail(w, e)
		return
	}
	p, e := remoteSSHPath(r.URL.Query().Get("path"))
	if e != nil {
		fail(w, e)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<30)
	defer r.Body.Close()
	ctx, cancel := context.WithTimeout(r.Context(), time.Hour)
	defer cancel()
	unlock, e := m.lockFile(ctx, t, p)
	if e != nil {
		fail(w, e)
		return
	}
	defer unlock()
	e = t.withFiles(ctx, time.Hour, func(_ context.Context, sc *sftp.Client) error {
		return sshWrite(sc, p, r.Body, r.URL.Query().Get("overwrite") == "1", "")
	})
	if e != nil {
		fail(w, fmt.Errorf("上传失败，原文件已保留：%w", e))
		return
	}
	send(w, map[string]bool{"OK": true})
}
func (m *serverManager) download(w http.ResponseWriter, r *http.Request, t *sshTerminal, p string) {
	started := false
	e := t.withFiles(r.Context(), time.Hour, func(ctx context.Context, sc *sftp.Client) error {
		f, e := sc.Open(p)
		if e != nil {
			return e
		}
		defer f.Close()
		info, e := f.Stat()
		if e != nil {
			return e
		}
		if !info.Mode().IsRegular() {
			return errors.New("只能下载普通文件")
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(p)}))
		w.Header().Set("Content-Length", fmt.Sprint(info.Size()))
		started = true
		_, e = io.Copy(w, f)
		return e
	})
	if e != nil && !started {
		fail(w, e)
	}
}
