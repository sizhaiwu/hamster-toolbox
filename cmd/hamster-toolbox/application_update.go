package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
)

// A public key is pinned by the release build. Unsigned and development builds
// keep the existing release checker but cannot run an installer.
var applicationUpdateKey string

const updateNotify = "notify"
const updateDownload = "download"
const updateOnExit = "on-exit"

const updateInstallerName = "setup.exe"
const updatePreparedName = "prepared.json"
const updateResultName = "result.json"

type applicationUpdateState struct {
	Supported, Ready, Busy        bool
	Mode, State, Message, Version string
	Size, Received                int64
}

type applicationUpdate struct {
	mu                                     sync.Mutex
	state                                  applicationUpdateState
	data, directory, installation, current string
	key                                    ed25519.PublicKey
	checker                                *releaseChecker
	client                                 *http.Client
	assetBase                              string
	prepared                               appupdate.Manifest
	cancel                                 context.CancelFunc
	lastFailure                            string
	installing                             bool
}

type preparedUpdate struct {
	Manifest  []byte
	Signature []byte
}

type applicationUpdateResult struct {
	Version, Message string
	Success          bool
}

func newApplicationUpdate(data string, checker *releaseChecker) *applicationUpdate {
	data, _ = filepath.Abs(data)
	u := &applicationUpdate{data: data, directory: filepath.Join(data, "application-update"), current: appVersion, key: appupdate.PublicKey(applicationUpdateKey), checker: checker, assetBase: releasePageURL + "/download"}
	u.state.Mode = updateNotify
	u.installation = applicationUpdateInstallation()
	if u.installation == "" || !appupdate.StableVersion(u.current) || len(u.key) == 0 {
		u.state.State, u.state.Message = "unsupported", "自动升级适用于启用了签名验证的 Windows 正式安装版。"
		return u
	}
	u.state.Supported = true
	u.state.State, u.state.Message = "idle", "等待检查正式版本。"
	u.client = &http.Client{CheckRedirect: func(req *http.Request, previous []*http.Request) error {
		switch req.URL.Host {
		case "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
			if req.URL.Scheme == "https" && req.URL.User == nil && len(previous) <= 5 {
				return nil
			}
		}
		return errors.New("升级附件转向了未授权的下载地址")
	}}
	if raw, err := readUpdateFile(filepath.Join(u.directory, "mode"), 32); err == nil && validUpdateMode(string(raw)) {
		u.state.Mode = string(raw)
	}
	if m, err := u.readPrepared(); err == nil {
		u.prepared = m
		u.state.Ready, u.state.State, u.state.Version, u.state.Size = true, "ready", m.Version, m.Size
		u.state.Message = "已验证安装包，等待安装。"
	}
	if raw, err := readUpdateFile(filepath.Join(u.directory, updateResultName), 4096); err == nil {
		var result applicationUpdateResult
		if json.Unmarshal(raw, &result) == nil && appupdate.StableVersion(result.Version) {
			if !result.Success {
				u.lastFailure = result.Version
				u.state.State = "error"
				u.state.Message = result.Message
			} else if result.Version == u.current {
				u.state.Message = "已升级至 v" + u.current + "。"
			}
		}
	}
	if files, err := os.ReadDir(u.directory); err == nil {
		for _, file := range files {
			name := file.Name()
			if !file.IsDir() && (strings.HasPrefix(name, ".installer-") || strings.HasPrefix(name, ".update-") || strings.HasPrefix(name, "update-helper-") && strings.HasSuffix(name, ".exe")) {
				_ = os.Remove(filepath.Join(u.directory, name))
			}
		}
	}
	return u
}

func readUpdateFile(name string, limit int64) ([]byte, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("升级记录超过大小限制")
	}
	return data, err
}

func writeUpdateFile(filename string, data []byte) error {
	dir := filepath.Dir(filename)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".update-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(data)
	if err = errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filename)
}

func validUpdateMode(mode string) bool {
	return mode == updateNotify || mode == updateDownload || mode == updateOnExit
}

func (u *applicationUpdate) snapshot() applicationUpdateState {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.state
}

func (u *applicationUpdate) setMode(mode string) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if !u.state.Supported || !validUpdateMode(mode) {
		return errors.New("当前版本不支持此升级模式")
	}
	if err := writeUpdateFile(filepath.Join(u.directory, "mode"), []byte(mode)); err != nil {
		return err
	}
	u.state.Mode = mode
	if mode == updateNotify && u.cancel != nil {
		u.cancel()
	}
	return nil
}

func (u *applicationUpdate) run(ctx context.Context) {
	if !u.snapshot().Supported {
		return
	}
	timer := time.NewTicker(4 * time.Hour)
	defer timer.Stop()
	for {
		u.check(ctx, false, true)
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
}

func (u *applicationUpdate) check(ctx context.Context, manual, download bool) {
	u.mu.Lock()
	if !u.state.Supported || u.state.Busy || u.installing {
		u.mu.Unlock()
		return
	}
	u.state.Busy, u.state.State, u.state.Message = true, "checking", "正在检查正式版本…"
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	u.cancel = cancel
	u.mu.Unlock()
	go func() {
		checked, err := u.checker.check(ctx, u.current, manual)
		if err == nil {
			err = u.checkRelease(ctx, checked, manual, download)
		}
		cancel()
		u.mu.Lock()
		defer u.mu.Unlock()
		u.cancel = nil
		u.state.Busy = false
		if err != nil {
			u.state.State, u.state.Message = "error", err.Error()
		}
	}()
}

func (u *applicationUpdate) checkRelease(ctx context.Context, checked versionUpdate, manual, download bool) error {
	if !checked.Available {
		u.mu.Lock()
		defer u.mu.Unlock()
		u.state.State, u.state.Message = checked.State, checked.Message
		if checked.State == "current" || checked.State == "ahead" {
			u.state.Ready = false
		}
		return nil
	}
	version := strings.TrimPrefix(strings.TrimPrefix(checked.Latest, "v"), "V")
	if !appupdate.StableVersion(version) || (checked.Latest != "v"+version && checked.Latest != version) {
		return errors.New("没有符合要求的正式升级版本")
	}
	u.mu.Lock()
	already := u.prepared.Version == version && u.state.Ready && !(manual && download && u.lastFailure == version)
	failed := u.lastFailure == version && !manual
	if already && !failed {
		u.state.State, u.state.Message = "ready", "已验证安装包，等待安装。"
		u.mu.Unlock()
		return nil
	}
	if failed {
		u.state.State, u.state.Message = "error", "上次安装未完成，可在通用设置手动重试。"
		u.mu.Unlock()
		return nil
	}
	u.state.Ready, u.state.Version, u.state.Received = false, version, 0
	u.mu.Unlock()
	base := u.assetBase + "/" + checked.Latest + "/"
	read := func(asset string) ([]byte, error) {
		f, err := u.updateResponse(ctx, base+asset)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, appupdate.MaxManifest+1))
		if len(data) > appupdate.MaxManifest {
			return nil, errors.New("升级清单超过大小限制")
		}
		return data, err
	}
	name := appupdate.ManifestName(version)
	raw, err := read(name)
	if err != nil {
		return errors.New("此正式版尚无可验证的自动升级清单，可在发布页手动下载。")
	}
	sig, err := read(name + ".sig")
	if err != nil {
		return errors.New("无法读取升级清单签名。")
	}
	m, err := appupdate.Verify(raw, sig, u.key)
	if err != nil {
		return err
	}
	if m.Version != version {
		return errors.New("升级清单与发布版本不匹配")
	}
	u.mu.Lock()
	willDownload := download && (manual || u.state.Mode != updateNotify)
	u.state.Size = m.Size
	if willDownload {
		u.state.State, u.state.Message = "downloading", "正在下载并校验安装包…"
	} else {
		u.state.State, u.state.Message = "available", "有可下载的已签名正式版。"
	}
	u.mu.Unlock()
	if !willDownload {
		return nil
	}
	if err = u.downloadInstaller(ctx, base+m.Asset, m); err != nil {
		return err
	}
	metadata, _ := json.Marshal(preparedUpdate{Manifest: raw, Signature: sig})
	if err = writeUpdateFile(filepath.Join(u.directory, updatePreparedName), metadata); err != nil {
		return err
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.prepared = m
	u.lastFailure = ""
	u.state.Ready, u.state.State, u.state.Message = true, "ready", "已验证安装包，等待安装。"
	return nil
}

func (u *applicationUpdate) updateResponse(ctx context.Context, location string) (io.ReadCloser, error) {
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, location, nil)
	if err != nil {
		return nil, err
	}
	r.Header.Set("User-Agent", "HamsterToolbox-Update")
	res, err := u.client.Do(r)
	if err != nil {
		return nil, errors.New("连接升级附件服务失败")
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("下载升级附件失败（HTTP %d）", res.StatusCode)
	}
	return res.Body, nil
}

type updateProgress struct{ u *applicationUpdate }

func (p updateProgress) Write(data []byte) (int, error) {
	p.u.mu.Lock()
	p.u.state.Received += int64(len(data))
	p.u.mu.Unlock()
	return len(data), nil
}

func (u *applicationUpdate) downloadInstaller(ctx context.Context, url string, m appupdate.Manifest) error {
	if err := os.MkdirAll(u.directory, 0700); err != nil {
		return err
	}
	if disk := browserDriveUsage(filepath.VolumeName(u.directory) + string(filepath.Separator)); disk != nil && disk.Free < uint64(m.Size) {
		return errors.New("升级缓存所在磁盘的可用空间不足")
	}
	body, err := u.updateResponse(ctx, url)
	if err != nil {
		return err
	}
	defer body.Close()
	f, err := os.CreateTemp(u.directory, ".installer-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h, updateProgress{u}), io.LimitReader(body, m.Size+1))
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	if n != m.Size || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return errors.New("安装包大小或 SHA-256 校验不匹配")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return os.Rename(f.Name(), filepath.Join(u.directory, updateInstallerName))
}

func (u *applicationUpdate) readPrepared() (appupdate.Manifest, error) {
	var p preparedUpdate
	raw, err := readUpdateFile(filepath.Join(u.directory, updatePreparedName), 2*appupdate.MaxManifest)
	if err != nil {
		return appupdate.Manifest{}, err
	}
	if err = json.Unmarshal(raw, &p); err != nil {
		return appupdate.Manifest{}, err
	}
	m, err := appupdate.Verify(p.Manifest, p.Signature, u.key)
	if err != nil {
		return m, err
	}
	if cmp, ok := compareReleaseVersion(u.current, m.Version); !ok || cmp >= 0 {
		return m, errors.New("待安装版本并不高于当前版本")
	}
	st, err := os.Lstat(filepath.Join(u.directory, updateInstallerName))
	if err != nil {
		return m, err
	}
	if !st.Mode().IsRegular() || st.Size() != m.Size {
		return m, errors.New("待安装文件大小不匹配")
	}
	return m, nil
}

func (u *applicationUpdate) launchOnExit(explicit bool, clientPID uint32) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.installing {
		return nil
	}
	if !explicit && (!u.state.Ready || u.state.Mode != updateOnExit || u.prepared.Version == u.lastFailure) {
		return nil
	}
	if !u.state.Ready || u.state.Busy {
		return errors.New("没有已验证且可安装的升级包")
	}
	if err := launchApplicationUpdate(u, clientPID, explicit); err != nil {
		return err
	}
	u.installing = true
	return nil
}

func (u *applicationUpdate) recordLaunchFailure(err error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	result := applicationUpdateResult{Version: u.prepared.Version, Message: "启动安装失败：" + err.Error()}
	raw, _ := json.Marshal(result)
	_ = writeUpdateFile(filepath.Join(u.directory, updateResultName), raw)
}

func (s *server) applicationUpdateAPI(w http.ResponseWriter, r *http.Request) {
	if !desktopLoopback(r) {
		http.Error(w, "自动升级仅限服务端电脑本机操作", http.StatusForbidden)
		return
	}
	var input struct{ Action, Mode string }
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if d.Decode(&input) != nil || d.Decode(new(any)) != io.EOF {
		fail(w, errors.New("升级设置请求无效"))
		return
	}
	u := s.applicationUpdates
	if u == nil {
		send(w, applicationUpdateState{Mode: updateNotify, State: "unsupported", Message: "当前运行方式不支持自动升级。"})
		return
	}
	ctx := s.applicationUpdateContext
	if ctx == nil {
		ctx = context.Background()
	}
	switch input.Action {
	case "status":
	case "mode":
		if err := u.setMode(input.Mode); err != nil {
			fail(w, err)
			return
		}
		if input.Mode != updateNotify {
			u.check(ctx, false, true)
		}
	case "check":
		u.check(ctx, true, u.snapshot().Mode != updateNotify)
	case "download":
		u.check(ctx, true, true)
	default:
		fail(w, errors.New("未知的升级操作"))
		return
	}
	send(w, u.snapshot())
}
