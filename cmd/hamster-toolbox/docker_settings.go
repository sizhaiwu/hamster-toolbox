package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

type dockerPreferences struct {
	DefaultBind, DefaultRestart, AppDataDirectory string
	MemoryMB                                      int64
	CPUs                                          float64
	LogMaxMB, LogFiles                            int
	RegistryIDs                                   []string
}
type dockerEngineSettings struct {
	Version                        string
	Mirrors, DNS                   []string
	LogMaxMB, LogFiles             int
	HTTPProxy, HTTPSProxy, NoProxy string
}

func dockerDefaultPreferences() dockerPreferences {
	return dockerPreferences{DefaultBind: "127.0.0.1", DefaultRestart: "unless-stopped", LogMaxMB: 20, LogFiles: 3}
}
func (m *dockerManager) preferences(id string) dockerPreferences {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p, ok := m.store.Preferences[id]; ok {
		return p
	}
	return dockerDefaultPreferences()
}
func dockerValidatePreferences(e *dockerEngine, p dockerPreferences) error {
	if net.ParseIP(p.DefaultBind) == nil {
		return errors.New("默认绑定地址需要是有效 IP")
	}
	if p.DefaultRestart != "no" && p.DefaultRestart != "always" && p.DefaultRestart != "unless-stopped" && p.DefaultRestart != "on-failure" {
		return errors.New("默认重启策略无效")
	}
	if p.MemoryMB < 0 || p.MemoryMB > 1024*1024 || p.CPUs < 0 || p.CPUs > 1024 || p.LogMaxMB < 1 || p.LogMaxMB > 1024 || p.LogFiles < 1 || p.LogFiles > 100 {
		return errors.New("请检查内存、CPU 和日志保留范围")
	}
	if !dockerTargetDirectory(e, p.AppDataDirectory) {
		return errors.New("应用数据目录需要是 Docker 主机上的绝对资源子目录；留空使用 Docker 数据卷")
	}
	if len(p.RegistryIDs) > 16 {
		return errors.New("Compose 最多选择 16 个仓库登录")
	}
	return nil
}
func (m *dockerManager) settingsAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	host, hostErr := m.host(q.HostID)
	if hostErr != nil {
		fail(w, hostErr)
		return
	}
	if q.Action == "preferences" {
		send(w, m.preferences(q.HostID))
		return
	}
	e, err := m.engine(owner, q.HostID)
	offline := err != nil
	if err != nil {
		if q.Action == "preferences-save" {
			e = &dockerEngine{host: host}
		} else {
			if host.Kind != "local" {
				fail(w, errors.New("SSH 未连接；可先在终端连接此服务器，通过 SFTP 恢复 /etc/docker/daemon.json.hamster-backup，再重启 Docker 服务"))
				return
			}
			if q.Action != "engine-settings" && q.Action != "engine-restore" && q.Action != "engine-restart" && q.Action != "preferences-save" {
				fail(w, errors.New("引擎未连接时只能查看、恢复配置或重启；请连接后再保存引擎参数"))
				return
			}
			ctx, stop := context.WithTimeout(r.Context(), 6*time.Second)
			e, err = newDockerClient(ctx, host, nil)
			stop()
			if err != nil {
				fail(w, err)
				return
			}
			defer e.close()
			m.mu.Lock()
			e.os = m.store.EngineOS[host.ID]
			m.mu.Unlock()
			if e.os == "" {
				e.os = "linux"
				if runtime.GOOS == "windows" {
					endpoint := strings.ToLower(e.endpoint)
					if strings.Contains(endpoint, "windows") {
						e.os = "windows"
					} else if !strings.Contains(endpoint, "linux") {
						fail(w, errors.New("尚未记录此引擎的类型，请先启动 Docker 并检测一次；配置损坏时可在原生设置中恢复 daemon.json.hamster-backup"))
						return
					}
				}
			}
		}
	}
	if !offline && (e.os == "linux" || e.os == "windows") {
		m.mu.Lock()
		if m.store.EngineOS[host.ID] != e.os {
			next := m.store
			next.EngineOS = map[string]string{}
			for id, os := range m.store.EngineOS {
				next.EngineOS[id] = os
			}
			next.EngineOS[host.ID] = e.os
			_ = m.persist(next)
		}
		m.mu.Unlock()
	}
	if q.Action == "preferences-save" {
		if err = dockerValidatePreferences(e, q.Preferences); err != nil {
			fail(w, err)
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		validHost := false
		for _, h := range m.store.Hosts {
			validHost = validHost || h == host
		}
		if !validHost {
			fail(w, errors.New("主机配置已变化，请刷新"))
			return
		}
		next := m.store
		servers := map[string]bool{}
		for _, id := range q.Preferences.RegistryIDs {
			found := false
			for _, reg := range m.store.Registries {
				if reg.ID == id {
					if servers[reg.Server] {
						fail(w, errors.New("每个仓库地址只能选择一份登录信息"))
						return
					}
					servers[reg.Server] = true
					found = true
				}
			}
			if id == "dockerhub" && !found {
				found = true
			}
			if !found {
				fail(w, errors.New("所选仓库登录已删除，请重新选择"))
				return
			}
		}
		next.Preferences = map[string]dockerPreferences{}
		for k, p := range m.store.Preferences {
			next.Preferences[k] = p
		}
		next.Preferences[q.HostID] = q.Preferences
		if err = m.persist(next); err != nil {
			fail(w, err)
			return
		}
		send(w, q.Preferences)
		return
	}
	m.engineSettingsMu.Lock()
	defer m.engineSettingsMu.Unlock()
	ctx, stop := context.WithTimeout(r.Context(), 20*time.Second)
	defer stop()
	openAccess := m.daemonAccess
	if openAccess == nil {
		openAccess = dockerDaemonAccess
	}
	access, err := openAccess(ctx, e)
	if err != nil {
		fail(w, err)
		return
	}
	defer access.close()
	current, raw, err := access.settings()
	if err != nil && q.Action != "engine-settings" && q.Action != "engine-restore" && q.Action != "engine-restart" {
		fail(w, err)
		return
	}
	if q.Action == "engine-settings" {
		invalid := err != nil
		readError := err
		if invalid {
			current = dockerEngineSettings{LogMaxMB: 20, LogFiles: 3}
		}
		var info map[string]any
		probe, cancel := context.WithTimeout(ctx, 4*time.Second)
		probeErr := e.json(probe, "GET", "/info", nil, &info, false)
		cancel()
		notice := ""
		noticeDetail := ""
		if probeErr != nil {
			notice = "引擎暂不可用，仍可恢复配置后重启。"
		}
		if invalid {
			noticeDetail = readError.Error()
			notice = "无法读取现有配置，已禁止保存覆盖；可恢复上次备份或在原生设置修复：" + noticeDetail
		}
		storage := ""
		if info != nil {
			storage, _ = info["DockerRootDir"].(string)
		}
		desktop := e.ssh == nil && e.os == "linux" && (runtime.GOOS == "windows" || runtime.GOOS == "darwin")
		if desktop && runtime.GOOS == "windows" {
			var conf struct{ CustomWslDistroDir string }
			if data, err := os.ReadFile(filepath.Join(os.Getenv("APPDATA"), "Docker", "settings-store.json")); err == nil && json.Unmarshal(data, &conf) == nil {
				storage = conf.CustomWslDistroDir
			}
			if storage == "" {
				storage = filepath.Join(os.Getenv("LOCALAPPDATA"), "Docker", "wsl")
			}
		}
		_, backupErr := access.read(access.filename + ".hamster-backup")
		send(w, map[string]any{"Settings": current, "File": access.filename, "Storage": storage, "Desktop": desktop, "HasBackup": backupErr == nil, "Notice": notice, "NoticeDetail": noticeDetail, "Invalid": invalid, "RequiresRestart": true})
		return
	}
	if q.Action == "engine-restart" {
		if q.Confirm != "重启 Docker" {
			fail(w, errors.New("请先确认会暂时影响正在运行的容器，再重启 Docker"))
			return
		}
		check := func() error {
			if !offline {
				return m.checkEngineLocked(owner, e)
			}
			if m.clients[owner+"\x00"+host.ID] != nil {
				return errors.New("连接状态已变化，请刷新后重试")
			}
			for _, h := range m.store.Hosts {
				if h == host {
					return nil
				}
			}
			return errors.New("主机配置已变化")
		}
		job, err := m.startCheckedJob(owner, host.ID, "重启 Docker 引擎", []string{"*"}, check, func(ctx context.Context, j *dockerJob) error {
			j.makeCritical("正在重启 Docker 引擎，运行中的容器可能短暂中断")
			restart, stop := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
			err := dockerRestartEngine(restart, e, j)
			stop()
			if err != nil {
				return err
			}
			j.mu.Lock()
			j.critical = false
			j.mu.Unlock()
			wait, cancel := context.WithTimeout(ctx, 90*time.Second)
			defer cancel()
			e.transport.CloseIdleConnections()
			for {
				probe, stop := context.WithTimeout(wait, 4*time.Second)
				var info any
				err := e.json(probe, "GET", "/info", nil, &info, false)
				stop()
				if err == nil {
					j.line("Docker 引擎已恢复；如页面尚未连接，请点击“连接 / 检测环境”")
					return nil
				}
				select {
				case <-wait.Done():
					return errors.New("Docker 尚未恢复，请查看 Docker 原生日志；如刚修改配置，可恢复上次配置后重试")
				case <-time.After(3 * time.Second):
				}
			}
		})
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	if q.Action == "engine-restore" {
		if q.Confirm != "恢复配置" {
			fail(w, errors.New("请输入“恢复配置”确认，恢复后需重启 Docker 生效"))
			return
		}
		backup, err := access.read(access.filename + ".hamster-backup")
		if err != nil {
			fail(w, errors.New("没有可用的配置备份"))
			return
		}
		var valid map[string]any
		if json.Unmarshal(backup, &valid) != nil || valid == nil {
			fail(w, errors.New("备份配置格式无效，已保留现有文件"))
			return
		}
		if err = access.write(access.filename, backup); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]string{"Message": "已恢复上次配置，重启 Docker 后生效"})
		return
	}
	if q.Action != "engine-save" || q.Confirm != "保存引擎设置" {
		fail(w, errors.New("请先核对引擎设置并确认保存"))
		return
	}
	if q.EngineSettings.Version != current.Version {
		fail(w, errors.New("配置已在其他程序中修改，请重新读取后再保存"))
		return
	}
	if e.ssh == nil && e.os == "linux" && (runtime.GOOS == "windows" || runtime.GOOS == "darwin") && (q.EngineSettings.HTTPProxy != current.HTTPProxy || q.EngineSettings.HTTPSProxy != current.HTTPSProxy || q.EngineSettings.NoProxy != current.NoProxy) {
		fail(w, errors.New("Docker Desktop 不使用 daemon.json 的代理配置，请在 Docker Desktop 原生设置中修改代理"))
		return
	}
	updated, err := dockerMergeEngineSettings(raw, q.EngineSettings, e.apiVersion)
	if err != nil {
		fail(w, err)
		return
	}
	if err = access.write(access.filename+".hamster-backup", raw); err == nil {
		err = access.write(access.filename, updated)
	}
	if err != nil {
		fail(w, fmt.Errorf("配置未能保存，请检查当前账户的配置目录写入权限；不自动提权或删除原配置：%w", err))
		return
	}
	send(w, map[string]string{"Message": "配置和上次备份已保存，点击“重启引擎”后生效；现有数据没有迁移或删除"})
}
func dockerMergeEngineSettings(raw []byte, p dockerEngineSettings, apiVersion string) ([]byte, error) {
	if len(p.Mirrors) > 16 || len(p.DNS) > 16 || p.LogMaxMB < 1 || p.LogMaxMB > 1024 || p.LogFiles < 1 || p.LogFiles > 100 || len(p.NoProxy) > 4096 || strings.ContainsAny(p.NoProxy, "\x00\r\n") {
		return nil, errors.New("请检查日志限制、DNS 或代理排除列表")
	}
	for _, mirror := range p.Mirrors {
		u, err := url.Parse(mirror)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return nil, errors.New("镜像加速地址需要是可信的 HTTPS 地址，不包含账号、查询参数或锚点")
		}
	}
	for _, dns := range p.DNS {
		if net.ParseIP(dns) == nil {
			return nil, errors.New("DNS 服务器需要填写有效 IP")
		}
	}
	for _, proxy := range []string{p.HTTPProxy, p.HTTPSProxy} {
		if proxy != "" {
			u, err := url.Parse(proxy)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || len(proxy) > 2048 || strings.ContainsAny(proxy, "\x00\r\n") {
				return nil, errors.New("代理地址需要为 http:// 或 https:// 地址")
			}
		}
	}
	if (p.HTTPProxy != "" || p.HTTPSProxy != "" || p.NoProxy != "") && dockerAPINumber(strings.TrimPrefix(apiVersion, "v")) < 142 {
		return nil, errors.New("此 Docker 版本不支持守护进程代理字段，请升级 Docker 或在 Docker Desktop 中配置代理")
	}
	var out map[string]any
	if json.Unmarshal(raw, &out) != nil || out == nil {
		return nil, errors.New("现有 Docker 配置不是有效 JSON 对象")
	}
	if len(p.Mirrors) > 0 {
		out["registry-mirrors"] = p.Mirrors
	} else {
		delete(out, "registry-mirrors")
	}
	if len(p.DNS) > 0 {
		out["dns"] = p.DNS
	} else {
		delete(out, "dns")
	}
	out["log-driver"] = "json-file"
	logOptions, mapOK := out["log-opts"].(map[string]any)
	if !mapOK {
		logOptions = map[string]any{}
	}
	logOptions["max-size"] = fmt.Sprintf("%dm", p.LogMaxMB)
	logOptions["max-file"] = strconv.Itoa(p.LogFiles)
	out["log-opts"] = logOptions
	if p.HTTPProxy != "" || p.HTTPSProxy != "" || p.NoProxy != "" {
		out["proxies"] = map[string]string{"http-proxy": p.HTTPProxy, "https-proxy": p.HTTPSProxy, "no-proxy": p.NoProxy}
	} else {
		delete(out, "proxies")
	}
	return json.MarshalIndent(out, "", "  ")
}

type dockerDaemonFiles struct {
	filename string
	remote   *sftp.Client
	stop     func() bool
}

func dockerDaemonAccess(ctx context.Context, e *dockerEngine) (*dockerDaemonFiles, error) {
	if e.ssh != nil {
		if e.os == "windows" {
			return nil, errors.New("远程 Windows 引擎配置请在目标电脑 Docker Desktop 中调整")
		}
		sc, err := sftp.NewClient(e.ssh)
		if err != nil {
			return nil, err
		}
		stop := context.AfterFunc(ctx, func() { sc.Close() })
		filename := "/etc/docker/daemon.json"
		if strings.HasPrefix(e.endpoint, "unix:///run/user/") {
			home, err := sc.Getwd()
			if err != nil {
				stop()
				sc.Close()
				return nil, err
			}
			filename = path.Join(home, ".config/docker/daemon.json")
		}
		return &dockerDaemonFiles{filename: filename, remote: sc, stop: stop}, nil
	}
	if e.ssh == nil && runtime.GOOS == "linux" && strings.HasSuffix(e.endpoint, "/.docker/desktop/docker.sock") {
		return nil, errors.New("Linux Docker Desktop 的引擎设置请在 Docker Desktop 原生设置中修改；本页默认参数仍可使用")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	filename := filepath.Join(home, ".docker", "daemon.json")
	if runtime.GOOS == "windows" && e.os == "windows" {
		filename = filepath.Join(os.Getenv("ProgramData"), "Docker", "config", "daemon.json")
	}
	if runtime.GOOS == "linux" {
		filename = "/etc/docker/daemon.json"
		if strings.HasPrefix(e.endpoint, "unix:///run/user/") {
			filename = filepath.Join(home, ".config/docker/daemon.json")
		}
	}
	return &dockerDaemonFiles{filename: filename}, nil
}
func (a *dockerDaemonFiles) close() {
	if a.stop != nil {
		a.stop()
	}
	if a.remote != nil {
		a.remote.Close()
	}
}
func (a *dockerDaemonFiles) read(filename string) ([]byte, error) {
	var f io.ReadCloser
	var err error
	if a.remote != nil {
		f, err = a.remote.Open(filename)
	} else {
		f, err = os.Open(filename)
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 1024*1024+1))
	if len(b) > 1024*1024 {
		return nil, errors.New("Docker 配置超过 1 MB")
	}
	return b, err
}
func (a *dockerDaemonFiles) write(filename string, data []byte) error {
	if a.remote != nil {
		if err := a.remote.MkdirAll(path.Dir(filename)); err != nil {
			return err
		}
		tmp := filename + ".hamster-" + randomID()
		f, err := a.remote.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
		if err != nil {
			return err
		}
		defer a.remote.Remove(tmp)
		if err = f.Chmod(0600); err == nil {
			_, err = f.Write(data)
		}
		ce := f.Close()
		if err == nil {
			err = ce
		}
		if err != nil {
			return err
		}
		return a.remote.PosixRename(tmp, filename)
	}
	if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(filename), ".hamster-docker-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	ce := f.Close()
	if err == nil {
		err = ce
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filename)
}
func (a *dockerDaemonFiles) settings() (dockerEngineSettings, []byte, error) {
	raw, err := a.read(a.filename)
	if os.IsNotExist(err) {
		raw = []byte("{}")
		err = nil
	}
	if err != nil {
		return dockerEngineSettings{}, nil, err
	}
	var config struct {
		Mirrors []string          `json:"registry-mirrors"`
		DNS     []string          `json:"dns"`
		Options map[string]string `json:"log-opts"`
		Proxies struct {
			HTTP  string `json:"http-proxy"`
			HTTPS string `json:"https-proxy"`
			No    string `json:"no-proxy"`
		} `json:"proxies"`
	}
	if json.Unmarshal(raw, &config) != nil {
		return dockerEngineSettings{}, nil, errors.New("现有 Docker 配置无法解析，请先在 Docker 原生配置中检查")
	}
	sum := sha256.Sum256(raw)
	maxMB, _ := strconv.Atoi(strings.TrimSuffix(config.Options["max-size"], "m"))
	files, _ := strconv.Atoi(config.Options["max-file"])
	if maxMB < 1 {
		maxMB = 20
	}
	if files < 1 {
		files = 3
	}
	return dockerEngineSettings{Version: hex.EncodeToString(sum[:]), Mirrors: config.Mirrors, DNS: config.DNS, LogMaxMB: maxMB, LogFiles: files, HTTPProxy: config.Proxies.HTTP, HTTPSProxy: config.Proxies.HTTPS, NoProxy: config.Proxies.No}, raw, nil
}
func dockerRestartEngine(ctx context.Context, e *dockerEngine, j *dockerJob) error {
	if e.ssh == nil && runtime.GOOS == "windows" && e.os == "windows" {
		return errors.New("Windows 原生容器引擎请在系统服务管理器中重启 Docker 服务；此操作不启动 Docker Desktop")
	}
	if e.ssh != nil {
		session, err := e.ssh.NewSession()
		if err != nil {
			return err
		}
		defer session.Close()
		stop := context.AfterFunc(ctx, func() { session.Close() })
		defer stop()
		session.Stdout = &dockerJobWriter{job: j}
		session.Stderr = &dockerJobWriter{job: j}
		command := "systemctl restart docker"
		if strings.HasPrefix(e.endpoint, "unix:///run/user/") {
			command = "systemctl --user restart docker"
		}
		if err = session.Run(command); err != nil {
			return errors.New("重启未完成，请检查目标 SSH 账户的服务管理权限")
		}
		return nil
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		program, err := dockerProgram()
		if err != nil {
			return err
		}
		return dockerSetupRun(ctx, j, program, "desktop", "restart")
	}
	if strings.HasPrefix(e.endpoint, "unix:///run/user/") {
		return dockerSetupRun(ctx, j, "systemctl", "--user", "restart", "docker")
	}
	if dockerPlatformRoot() {
		return dockerSetupRun(ctx, j, "systemctl", "restart", "docker")
	}
	return dockerSetupRun(ctx, j, "pkexec", "systemctl", "restart", "docker")
}
