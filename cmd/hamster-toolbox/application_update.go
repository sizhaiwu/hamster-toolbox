package main

import (
	"context"
	"crypto/ed25519"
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
var applicationUpdateKey, buildRevision string

const updateNotify = "notify"
const updateDownload = "download"
const updateOnExit = "on-exit"
const updateIdleMode = "idle"

const updateInstallerName = "setup.exe"
const updatePreparedName = "prepared.json"
const updateResultName = "result.json"

type applicationUpdateState struct {
	updatePreferences
	Scheduled, Fallback, Portable, CanInstall bool
	Notes, Revision, Current, CurrentRevision string
	RetryAt, Checked                          int64
	Supported, Ready, Busy                    bool
	Mode, State, Message, Version             string
	PromptID                                  string `json:",omitempty"`
	Size, Received                            int64
}

type applicationUpdate struct {
	retry                                  *time.Timer
	failures                               int
	generation                             int
	portable                               bool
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
	installing, reserved                   bool
	downloadIdle                           func() bool
}

type preparedUpdate struct {
	Manifest  []byte
	Signature []byte
}

type applicationUpdateResult struct {
	Version, Message, Asset string
	Success                 bool
}

func newApplicationUpdate(data string, checker *releaseChecker) *applicationUpdate {
	data, _ = filepath.Abs(data)
	u := &applicationUpdate{data: data, directory: filepath.Join(data, "application-update"), current: appVersion, key: appupdate.PublicKey(applicationUpdateKey), checker: checker, assetBase: releasePageURL + "/download"}
	u.state.Mode = updateDownload
	u.state.Current = u.current
	u.state.CurrentRevision = buildRevision
	u.state.Channel = "stable"
	if ch := appupdate.Channel(u.current); ch != "" {
		u.state.Channel = ch
	}
	u.installation = applicationUpdateInstallation()
	if u.installation == "" && len(u.key) > 0 {
		u.installation = portableUpdateInstallation()
		u.portable = u.installation != ""
		u.state.Portable = u.portable
	}
	if u.installation == "" || appupdate.Channel(u.current) == "" || len(u.key) == 0 {
		u.state.Mode = updateNotify
		u.state.State, u.state.Message = "unsupported", "此构建仅支持手动更新。自动升级需要带签名验证的 Windows 安装版或完整便携版。"
		return u
	}
	u.state.Supported = true
	u.state.State, u.state.Message = "idle", "等待检查正式版本。"
	u.client = &http.Client{Transport: updateTransport(), CheckRedirect: func(req *http.Request, previous []*http.Request) error {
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
	var prefs updatePreferences
	if raw, err := readUpdateFile(filepath.Join(u.directory, "preferences.json"), 2048); err == nil && json.Unmarshal(raw, &prefs) == nil && prefs.validate() == nil {
		u.state.updatePreferences = prefs
	}
	if m, err := u.readPrepared(); err == nil {
		u.prepared = m
		u.state.Notes = m.Notes
		u.state.Revision = m.Revision()
		u.state.Ready, u.state.State, u.state.Version, u.state.Size = true, "ready", m.Version, m.Size
		u.state.Message = "已验证安装包，等待安装。"
	}
	if raw, err := readUpdateFile(filepath.Join(u.directory, updateResultName), 4096); err == nil {
		var result applicationUpdateResult
		if json.Unmarshal(raw, &result) == nil && appupdate.Channel(result.Version) != "" {
			if !result.Success {
				u.lastFailure = result.Asset
				if u.lastFailure == "" {
					u.lastFailure = result.Version
				}
				u.state.State = "error"
				if u.prepared.Asset == result.Asset || u.prepared.Version == u.lastFailure {
					u.state.Ready = false
				}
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
	return mode == updateNotify || mode == updateDownload || mode == updateOnExit || mode == updateIdleMode
}

func (u *applicationUpdate) snapshot() applicationUpdateState {
	u.mu.Lock()
	defer u.mu.Unlock()
	state := u.state
	state.PromptID = state.promptID()
	return state
}

func (state applicationUpdateState) promptID() string {
	if !state.Supported || state.Scheduled || state.Busy || state.Version == "" {
		return ""
	}
	ready := state.Ready && state.State == "ready" && (state.Mode == updateDownload || state.Mode == updateNotify)
	available := !state.Ready && state.State == "available" && state.Mode == updateNotify
	if !ready && !available {
		return ""
	}
	return state.Version + "/" + state.Revision + "/" + state.State
}

func (u *applicationUpdate) setMode(mode string) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if !u.state.Supported || !validUpdateMode(mode) || u.installing || u.reserved {
		return errors.New("当前版本不支持此升级模式")
	}
	if err := writeUpdateFile(filepath.Join(u.directory, "mode"), []byte(mode)); err != nil {
		return err
	}
	if mode != u.state.Mode {
		u.state.Scheduled = false
	}
	u.state.Mode = mode
	u.resetRetry()
	if mode == updateNotify && u.cancel != nil {
		u.cancel()
	}
	return nil
}

func (u *applicationUpdate) run(ctx context.Context) {
	if !u.snapshot().Supported {
		return
	}
	timer := time.NewTicker(time.Hour)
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

// All retry state is protected by mu. Changing the mode or starting a
// manual check invalidates callbacks even if the old timer already fired.
var retryDelays = []time.Duration{time.Minute, 10 * time.Minute, time.Hour}
var errYieldDownload = errors.New("任务正在运行，已暂停后台下载。")

func (u *applicationUpdate) resetRetry() {
	if u.retry != nil {
		u.retry.Stop()
		u.retry = nil
	}
	u.state.RetryAt = 0
	u.failures = 0
	u.generation++
}
func (u *applicationUpdate) check(ctx context.Context, manual, download bool) {
	u.startCheck(ctx, manual, download, -1)
}
func (u *applicationUpdate) startCheck(parent context.Context, manual, download bool, gen int) {
	u.mu.Lock()
	if parent.Err() != nil || !u.state.Supported || u.state.Busy || u.installing || u.reserved || gen >= 0 && gen != u.generation || gen < 0 && !manual && u.retry != nil {
		u.mu.Unlock()
		return
	}
	if gen < 0 {
		u.resetRetry()
	}
	u.retry = nil
	u.state.RetryAt = 0
	u.state.Fallback = false
	u.state.Busy, u.state.State, u.state.Message = true, "checking", "正在检查正式版本…"
	ctx, cancel := context.WithTimeout(parent, 30*time.Minute)
	u.cancel = cancel
	u.mu.Unlock()
	go func() {
		checked, err := u.latest(ctx, manual)
		if err == nil {
			err = u.checkRelease(ctx, checked, manual, download)
		}
		u.mu.Lock()
		defer u.mu.Unlock()
		defer cancel()
		u.cancel = nil
		u.state.Busy = false
		if ctx.Err() == context.Canceled && !u.state.Ready {
			u.state.State, u.state.Message = "idle", "等待检查正式版本。"
			return
		}
		u.state.Checked = time.Now().Unix()
		if errors.Is(err, errYieldDownload) {
			// Yielding to work never spends the network retry budget.
			u.state.State, u.state.Message = "available", err.Error()
			u.retryAfter(parent, time.Minute)
			return
		}
		if err != nil && !errors.Is(err, context.Canceled) && parent.Err() == nil && u.failures < len(retryDelays) && (!manual || download && u.state.Mode != updateNotify) {
			delay := retryDelays[u.failures]
			u.failures++
			u.retryAfter(parent, delay)
		}
		if err != nil {
			u.state.State, u.state.Message = "error", err.Error()
		}
	}()
}

func (u *applicationUpdate) retryAfter(ctx context.Context, delay time.Duration) {
	u.generation++
	id := u.generation
	u.state.RetryAt = time.Now().Add(delay).Unix()
	u.retry = time.AfterFunc(delay, func() { u.startCheck(ctx, false, true, id) })
}

func (u *applicationUpdate) checkRelease(ctx context.Context, checked versionUpdate, manual, download bool) error {
	if checked.State == "unavailable" {
		return errors.New(checked.Message)
	}
	if !checked.Available && !(buildRevision != "" && strings.TrimPrefix(checked.Latest, "v") == u.current) {
		u.mu.Lock()
		defer u.mu.Unlock()
		u.state.State, u.state.Message = checked.State, checked.Message
		if checked.State == "current" || checked.State == "ahead" {
			u.state.Ready = false
			u.state.Scheduled = false
			u.state.Notes = ""
			u.state.Version = ""
		}
		return nil
	}
	version := strings.TrimPrefix(strings.TrimPrefix(checked.Latest, "v"), "V")
	if !appupdate.Allowed(u.snapshot().Channel, version) || (checked.Latest != "v"+version && checked.Latest != version) {
		return errors.New("没有符合要求的正式升级版本")
	}
	base := u.assetBase + "/" + checked.Latest + "/"
	read := func(ctx context.Context, route, asset string) ([]byte, error) {
		res, err := u.get(ctx, base+asset, 0, route)
		if err != nil {
			return nil, errors.New("连接升级附件服务失败")
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("下载升级附件失败（HTTP %d）", res.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, appupdate.MaxManifest+1))
		if len(data) > appupdate.MaxManifest {
			return nil, errors.New("升级清单超过大小限制")
		}
		return data, err
	}
	load := func(name string) (appupdate.Manifest, preparedUpdate, error) {
		var p preparedUpdate
		var m appupdate.Manifest
		err := u.readUpdateMetadata(ctx, func(ctx context.Context, route string) error {
			var e error
			if p.Manifest, e = read(ctx, route, name); e != nil {
				return e
			}
			if p.Signature, e = read(ctx, route, name+".sig"); e != nil {
				return e
			}
			m, e = appupdate.Verify(p.Manifest, p.Signature, u.key)
			if e == nil && m.Version != version {
				return errors.New("升级清单与发布版本不匹配")
			}
			return e
		})
		return m, p, err
	}
	name := appupdate.ManifestName(version)
	if u.portable {
		name = appupdate.BundleName(version)
	}
	m, metadataBytes, err := load(name)
	if err != nil {
		return fmt.Errorf("无法验证升级清单：%w", err)
	}
	if u.portable != (m.Schema == 2) {
		return errors.New("升级清单的安装类型不匹配")
	}
	notes := m.Notes
	if buildRevision != "" && u.newer(m) {
		if !u.portable {
			if bundle, _, e := load(appupdate.BundleName(version)); e == nil && bundle.Schema == 2 && bundle.Revision() == m.Revision() {
				notes = bundle.Notes
			}
		} else if patch, meta, e := load(appupdate.PatchName(version)); e == nil && patch.Schema == 3 && patch.Revision() == m.Revision() && patch.Tools == m.Tools && patch.Size < m.Size {
			u.mu.Lock()
			failed := u.lastFailure == patch.Asset
			u.mu.Unlock()
			if bundle, e := newDesktopClientManager(filepath.Join(u.installation, "hamster-toolbox-desktop.exe")).inventory(); !failed && e == nil && bundle.Runtime == patch.Runtime {
				m, metadataBytes = patch, meta
			}
		}
	}
	u.mu.Lock()
	if !u.newer(m) {
		u.state.State = "current"
		u.state.Message = "当前版本已是最新。"
		u.state.Ready = false
		u.state.Scheduled = false
		u.state.Version = ""
		u.state.Notes = ""
		u.mu.Unlock()
		return nil
	}
	if u.state.Ready && (appupdate.Compare(u.prepared.Version, m.Version) > 0 || u.prepared.Version == m.Version && u.prepared.Revision() > m.Revision()) {
		u.mu.Unlock()
		return errors.New("已有更新的待安装构建")
	}
	u.state.Notes = notes
	u.state.Revision = m.Revision()
	failed := u.lastFailure == m.Asset || u.lastFailure == version
	if failed && !manual {
		u.state.State = "error"
		u.state.Message = "上次安装未完成，请手动重试。"
		u.state.Scheduled = false
		u.mu.Unlock()
		return nil
	}
	if u.prepared == m && u.state.Ready && !failed {
		u.state.State = "ready"
		u.state.Message = "已验证安装包，等待安装。"
		u.mu.Unlock()
		return nil
	}
	u.state.Ready = false
	u.state.Scheduled = false
	u.state.Version = version
	u.state.Received = 0
	if u.portable && !strings.EqualFold(m.Tools, toolsManifestSHA256) {
		u.mu.Unlock()
		return errors.New("媒体组件已变化，请从发布页下载完整便携版。")
	}
	explicitDownload := manual && download
	willDownload := explicitDownload || u.state.Mode != updateNotify
	u.state.Size = m.Size
	checkCost := willDownload && !explicitDownload && !u.state.AllowMetered
	u.mu.Unlock()
	var idle func() bool
	if willDownload && !explicitDownload {
		idle = u.downloadIdle
		if idle != nil && !idle() {
			return errYieldDownload
		}
	}
	metered := checkCost && meteredUpdateNetwork()
	u.mu.Lock()
	if ctx.Err() != nil {
		u.mu.Unlock()
		return ctx.Err()
	}
	if metered {
		u.state.State = "available"
		u.state.Message = "当前网络按流量计费，已暂停自动下载。"
		u.mu.Unlock()
		return nil
	}
	if willDownload {
		u.state.State, u.state.Message = "downloading", "正在下载并校验安装包…"
	} else {
		u.state.State, u.state.Message = "available", "有可下载的已签名版本。"
	}
	u.mu.Unlock()
	if !willDownload {
		return nil
	}
	if err = u.receivePackage(ctx, base+m.Asset, m, idle); err != nil {
		return err
	}
	metadata, _ := json.Marshal(metadataBytes)
	if err = writeUpdateFile(filepath.Join(u.directory, updatePreparedName), metadata); err != nil {
		return err
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.prepared = m
	// Preparing the full bundle does not rehabilitate a failed small patch.
	// Otherwise the next check would replace the verified fallback with it.
	if failed {
		u.lastFailure = ""
	}
	u.state.Ready, u.state.State, u.state.Message = true, "ready", "已验证安装包，等待安装。"
	return nil
}

const updateMirrorStall = 30 * time.Second

type updateProgress struct {
	u          *applicationUpdate
	idle       func() bool
	sinceCheck int
	remaining  int64
	stall      *time.Timer
}

func (p *updateProgress) Write(data []byte) (int, error) {
	if p.stall != nil {
		p.stall.Reset(updateMirrorStall)
	}
	p.u.mu.Lock()
	p.u.state.Received += int64(len(data))
	p.u.mu.Unlock()
	p.sinceCheck += len(data)
	p.remaining -= int64(len(data))
	if p.idle != nil && p.remaining > 0 && p.sinceCheck >= 1<<20 {
		p.sinceCheck = 0
		if !p.idle() {
			return len(data), errYieldDownload
		}
	}
	return len(data), nil
}

func (u *applicationUpdate) newer(m appupdate.Manifest) bool {
	cmp := appupdate.Compare(m.Version, u.current)
	return appupdate.Channel(u.current) != "" && (cmp > 0 || cmp == 0 && buildRevision != "" && m.Revision() > buildRevision)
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
	if !u.newer(m) || u.portable != (m.Schema >= 2) || !appupdate.Allowed(u.state.Channel, m.Version) || u.portable && !strings.EqualFold(m.Tools, toolsManifestSHA256) {
		return m, errors.New("待安装版本并不高于当前版本")
	}
	st, err := os.Lstat(filepath.Join(u.directory, packageFilename(m)))
	if err != nil {
		return m, err
	}
	if !st.Mode().IsRegular() || st.Size() != m.Size {
		return m, errors.New("待安装文件大小不匹配")
	}
	return m, nil
}

func (u *applicationUpdate) launchOnExit(explicit bool, clientPID uint32, background bool) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.installing {
		return nil
	}
	if !explicit && (!u.state.Ready || u.state.Mode != updateOnExit || u.prepared.Version == u.lastFailure || u.prepared.Asset == u.lastFailure) {
		return nil
	}
	if !u.state.Ready || u.state.Busy {
		return errors.New("没有已验证且可安装的升级包")
	}
	if err := launchApplicationUpdate(u, clientPID, explicit, background); err != nil {
		return err
	}
	u.installing = true
	return nil
}

func (u *applicationUpdate) recordLaunchFailure(err error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	result := applicationUpdateResult{Version: u.prepared.Version, Asset: u.prepared.Asset, Message: "启动安装失败：" + err.Error()}
	raw, _ := json.Marshal(result)
	_ = writeUpdateFile(filepath.Join(u.directory, updateResultName), raw)
}

func (s *server) applicationUpdateAPI(w http.ResponseWriter, r *http.Request) {
	if !desktopLoopback(r) {
		http.Error(w, "自动升级仅限服务端电脑本机操作", http.StatusForbidden)
		return
	}
	var input struct {
		Action, Mode, PromptID, PlaybackID string
		updatePreferences
	}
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
	case "playback", "playback-end":
		id, status := s.updateGate.trackPlayback(input.PlaybackID, input.Action == "playback-end")
		if status != http.StatusOK {
			w.WriteHeader(status)
		} else {
			send(w, map[string]string{"PlaybackID": id})
		}
		return
	case "status":
	case "preferences":
		if err := u.preferences(input.updatePreferences); err != nil {
			fail(w, err)
			return
		}
		u.check(ctx, true, false)
	case "schedule", "cancel-schedule":
		u.mu.Lock()
		if u.reserved || u.installing || input.PromptID != "" && input.PromptID != u.state.promptID() {
			u.mu.Unlock()
			fail(w, errors.New("当前无法修改升级设置"))
			return
		}
		u.state.Scheduled = input.Action == "schedule" && u.state.Ready
		u.mu.Unlock()
	case "mode":
		if err := u.setMode(input.Mode); err != nil {
			fail(w, err)
			return
		}
		if input.Mode != updateNotify {
			u.check(ctx, false, true)
		}
	case "check":
		u.check(ctx, true, false)
	case "download":
		u.check(ctx, true, true)
	default:
		fail(w, errors.New("未知的升级操作"))
		return
	}
	state := u.snapshot()
	state.CanInstall = state.Ready && !state.Busy && s.canUpdateNow()
	send(w, state)
}
