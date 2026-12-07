package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type dockerHost struct{ ID, Name, Kind, SSHProfileID, Socket string }
type dockerProject struct {
	ID, HostID, Name, YAML, Env, Directory, Version string
	External                                        bool
	ApplicationID                                   string
	Application                                     dockerAppOptions
	ApplicationInfo                                 dockerInstalledAppInfo
	Bundle                                          map[string][]byte `json:",omitempty"`
	BundleDirectories                               []string          `json:",omitempty"`
	TemplateSHA                                     string            `json:",omitempty"`
	TemplateSlug                                    string            `json:",omitempty"`
}
type dockerStore struct {
	Version     int
	Hosts       []dockerHost
	Projects    []dockerProject
	Registries  []dockerRegistry
	Preferences map[string]dockerPreferences
	EngineOS    map[string]string
}
type dockerManager struct {
	iconsMu           sync.Mutex
	icons             map[string]string
	iconsChecked      time.Time
	publicClient      *http.Client
	daemonAccess      func(context.Context, *dockerEngine) (*dockerDaemonFiles, error)
	hubMu             sync.Mutex
	hubCache          map[string]dockerPublicCacheEntry
	catalogMu         sync.Mutex
	catalogCache      *dockerCatalogCache
	catalogRefreshing bool
	engineSettingsMu  sync.Mutex
	setupPaused       map[string]bool
	setupChecking     map[string]bool
	setupCheckAfter   map[string]time.Time
	setupMu           sync.Mutex
	mu                sync.Mutex
	server            *server
	store             dockerStore
	loadErr           error
	clients           map[string]*dockerEngine
	connecting        map[string]bool
	jobs              map[string]*dockerJob
	tickets           map[string]dockerTicket
	auth              map[string]*dockerConnectAuth
	uploads           map[string]dockerUploadTransfer
	streams           map[string]dockerStreamActivity
	closed            bool
}
type dockerUploadTransfer struct {
	Owner, HostID string
	cancel        context.CancelFunc
}
type dockerStreamActivity struct {
	Owner, HostID, Kind, Resource string
	cancel                        context.CancelFunc
}

// Serialize activity registration with the desktop's idle-and-exit decision.
func (m *dockerManager) beginActivity() (func(), error) {
	r := m.server.taskRoot()
	r.taskDispatchMu.Lock()
	r.mu.Lock()
	closing := r.desktopClosing
	r.mu.Unlock()
	if closing {
		r.taskDispatchMu.Unlock()
		return nil, errors.New("工具箱正在退出")
	}
	return r.taskDispatchMu.Unlock, nil
}

func (s *server) dockerIdle() bool {
	s.dockerMu.Lock()
	m := s.docker
	s.dockerMu.Unlock()
	if m == nil {
		return true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.connecting) > 0 || len(m.uploads) > 0 || len(m.streams) > 0 {
		return false
	}
	for _, j := range m.jobs {
		if j.summary().Status == "running" {
			return false
		}
	}
	for _, a := range m.auth {
		a.mu.Lock()
		done := a.Done
		a.mu.Unlock()
		if !done {
			return false
		}
	}
	return true
}

type dockerTicket struct {
	Owner, HostID, ImageID, ExecID string
	Expires                        time.Time
	engine                         *dockerEngine
}
type dockerJob struct {
	mu                                     sync.Mutex
	ID, HostID, Owner, Name, Status, Error string
	Logs                                   []string
	critical                               bool
	logBytes                               int
	resources                              []string
	Started, Finished                      time.Time
	cancel                                 context.CancelFunc
	secrets                                []string
}
type dockerJobInfo struct {
	Cancellable                     bool
	ID, HostID, Name, Status, Error string
	Logs                            []string
	Started, Finished               time.Time
}

func (j *dockerJob) info() dockerJobInfo    { return j.snapshot(true) }
func (j *dockerJob) summary() dockerJobInfo { return j.snapshot(false) }
func (j *dockerJob) snapshot(includeLogs bool) dockerJobInfo {
	j.mu.Lock()
	defer j.mu.Unlock()
	var logs []string
	if includeLogs {
		logs = append([]string{}, j.Logs...)
	}
	return dockerJobInfo{Cancellable: !j.critical && j.Status == "running", ID: j.ID, HostID: j.HostID, Name: j.Name, Status: j.Status, Error: j.Error, Logs: logs, Started: j.Started, Finished: j.Finished}
}
func (j *dockerJob) line(text string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	text = j.redactLocked(text)
	if len(text) > 4096 {
		text = text[:4096] + "…"
	}
	line := time.Now().Format("15:04:05") + " " + text
	j.Logs = append(j.Logs, line)
	j.logBytes += len(line)
	for len(j.Logs) > 600 || j.logBytes > 256*1024 {
		j.logBytes -= len(j.Logs[0])
		j.Logs[0] = ""
		j.Logs = j.Logs[1:]
	}
}
func (j *dockerJob) maskSecrets(values ...string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, value := range values {
		if value != "" && !containsString(j.secrets, value) {
			j.secrets = append(j.secrets, value)
		}
	}
}
func (j *dockerJob) redactLocked(text string) string {
	for _, secret := range j.secrets {
		text = strings.ReplaceAll(text, secret, "********")
	}
	return text
}

func (s *server) dockerManager() *dockerManager {
	s.dockerMu.Lock()
	defer s.dockerMu.Unlock()
	if s.docker == nil {
		m := &dockerManager{server: s, store: dockerStore{Version: 1, Hosts: []dockerHost{{ID: "local", Name: "本机 Docker", Kind: "local"}}, Projects: []dockerProject{}}, clients: map[string]*dockerEngine{}, connecting: map[string]bool{}, jobs: map[string]*dockerJob{}, tickets: map[string]dockerTicket{}}
		b, err := os.ReadFile(filepath.Join(s.dataDir, "docker.dat"))
		if err == nil {
			var plain []byte
			plain, err = s.serverManager().crypt(b, false)
			if err == nil {
				err = json.Unmarshal(plain, &m.store)
				clear(plain)
			}
			if err == nil && m.store.Version != 1 {
				err = errors.New("不支持的 Docker 配置版本")
			}
		}
		if err != nil && !os.IsNotExist(err) {
			m.loadErr = errors.New("无法读取 Docker 配置，原文件已保留，请检查数据目录及加密密钥")
		}
		s.docker = m
	}
	return s.docker
}
func (s *server) closeDocker(owner string) {
	s.dockerMu.Lock()
	m := s.docker
	s.dockerMu.Unlock()
	if m != nil {
		m.closeOwner(owner)
	}
}
func (m *dockerManager) persist(next dockerStore) error {
	if m.loadErr != nil {
		return m.loadErr
	}
	if err := os.MkdirAll(m.server.dataDir, 0700); err != nil {
		return err
	}
	b, err := json.Marshal(next)
	if err != nil {
		return err
	}
	defer clear(b)
	if len(b) > 16*1024*1024 {
		return errors.New("Docker 配置超过 16 MB，请减少项目数量")
	}
	encrypted, err := m.server.serverManager().crypt(b, true)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(m.server.dataDir, ".docker-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = f.Chmod(0600)
	if err == nil {
		_, err = f.Write(encrypted)
	}
	if err == nil {
		err = f.Sync()
	}
	ce := f.Close()
	if err == nil {
		err = ce
	}
	if err == nil {
		err = os.Rename(f.Name(), filepath.Join(m.server.dataDir, "docker.dat"))
	}
	if err == nil {
		m.store = next
	}
	return err
}
func (m *dockerManager) host(id string) (dockerHost, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.loadErr != nil {
		return dockerHost{}, m.loadErr
	}
	for _, h := range m.store.Hosts {
		if h.ID == id {
			return h, nil
		}
	}
	return dockerHost{}, errors.New("Docker 主机不存在，请重新选择")
}
func (m *dockerManager) saveHost(h dockerHost) (dockerHost, error) {
	h.Name = strings.TrimSpace(h.Name)
	h.Socket = strings.TrimSpace(h.Socket)
	if h.Name == "" || len(h.Name) > 100 || (h.Kind != "local" && h.Kind != "ssh") || len(h.Socket) > 512 || strings.ContainsAny(h.Socket, "\x00\r\n") {
		return h, errors.New("请填写主机名称并选择有效的连接方式")
	}
	if h.Socket != "" && !strings.HasPrefix(h.Socket, "unix://") && !strings.HasPrefix(h.Socket, "npipe://") {
		return h, errors.New("仅支持本机套接字或 SSH 连接，不开放未加密的 TCP 管理端口")
	}
	if h.Kind == "ssh" {
		if _, err := m.server.serverManager().profile(h.SSHProfileID); err != nil {
			return h, errors.New("请选择终端中已保存的服务器")
		}
	} else {
		h.SSHProfileID = ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return h, errors.New("工具箱正在退出")
	}
	for _, stream := range m.streams {
		if stream.HostID == h.ID {
			return h, errors.New("此主机有容器终端或镜像下载，请先关闭或等待完成后修改")
		}
	}
	for _, u := range m.uploads {
		if u.HostID == h.ID {
			return h, errors.New("此主机正在导入镜像，请等待完成后修改连接设置")
		}
	}
	for _, j := range m.jobs {
		info := j.summary()
		if info.HostID == h.ID && info.Status == "running" {
			return h, errors.New("此主机有任务执行中，请等待完成后修改连接设置")
		}
	}
	next := m.store
	next.Hosts = append([]dockerHost{}, m.store.Hosts...)
	found := false
	for i, old := range next.Hosts {
		if old.ID == h.ID {
			if old.Kind != h.Kind || old.Socket != h.Socket || old.SSHProfileID != h.SSHProfileID {
				next.EngineOS = map[string]string{}
				for id, os := range m.store.EngineOS {
					if id != h.ID {
						next.EngineOS[id] = os
					}
				}
			}
			found = true
			next.Hosts[i] = h
		}
	}
	if !found {
		if h.ID != "" {
			return h, errors.New("Docker 主机已被删除")
		}
		if len(next.Hosts) >= 100 {
			return h, errors.New("最多保存 100 个 Docker 主机")
		}
		h.ID = randomID()
		next.Hosts = append(next.Hosts, h)
	}
	if err := m.persist(next); err != nil {
		return h, err
	}
	for key, e := range m.clients {
		if e.host.ID == h.ID {
			e.close()
			delete(m.clients, key)
		}
	}
	return h, nil
}
func (m *dockerManager) removeHost(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, stream := range m.streams {
		if stream.HostID == id {
			return errors.New("此主机有容器终端或镜像下载，请先关闭或等待完成")
		}
	}
	for _, u := range m.uploads {
		if u.HostID == id {
			return errors.New("此主机正在导入镜像，请等待完成后移除")
		}
	}
	for _, p := range m.store.Projects {
		if p.HostID == id {
			return errors.New("此主机仍有 Compose 项目配置，请先导出或移除项目配置；不会删除主机上的应用数据")
		}
	}
	for _, j := range m.jobs {
		info := j.summary()
		if info.HostID == id && info.Status == "running" {
			return errors.New("此主机仍有运行中的任务，请先等待完成或取消")
		}
	}
	next := m.store
	next.Hosts = []dockerHost{}
	for _, h := range m.store.Hosts {
		if h.ID != id {
			next.Hosts = append(next.Hosts, h)
		}
	}
	if err := m.persist(next); err != nil {
		return err
	}
	for key, e := range m.clients {
		if e.host.ID == id {
			e.close()
			delete(m.clients, key)
		}
	}
	return nil
}
func (m *dockerManager) engine(owner, hostID string) (*dockerEngine, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.clients[owner+"\x00"+hostID]
	if e == nil {
		return nil, errors.New("请先点击连接 / 检测环境；SSH 凭据未记忆时需要重新填写")
	}
	return e, nil
}
func (m *dockerManager) connect(ctx context.Context, owner, id string, credentials sshProfile) (*dockerEngine, error) {
	h, err := m.host(id)
	if err != nil {
		return nil, err
	}
	key := owner + "\x00" + id
	release, err := m.beginActivity()
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if m.closed || m.connecting[key] {
		m.mu.Unlock()
		release()
		return nil, errors.New("正在连接或工具箱正在退出，请稍后重试")
	}
	{
		for _, stream := range m.streams {
			if stream.HostID == id {
				m.mu.Unlock()
				release()
				return nil, errors.New("此主机有容器终端或镜像下载，请先关闭或等待完成再重连")
			}
		}
		for _, j := range m.jobs {
			if j.HostID == id && j.summary().Status == "running" {
				m.mu.Unlock()
				release()
				return nil, errors.New("此主机仍有任务，请等待完成后重新连接")
			}
		}
		for _, u := range m.uploads {
			if u.HostID == id {
				m.mu.Unlock()
				release()
				return nil, errors.New("此主机正在导入镜像，请等待完成后重新连接")
			}
		}
	}
	m.connecting[key] = true
	m.mu.Unlock()
	release()
	defer func() { m.mu.Lock(); delete(m.connecting, key); m.mu.Unlock() }()
	var e *dockerEngine
	if h.Kind == "ssh" {
		manager := m.server.serverManager()
		p, pe := manager.profile(h.SSHProfileID)
		if pe != nil {
			return nil, pe
		}
		if credentials.Password != "" {
			p.Password = credentials.Password
		}
		if credentials.PrivateKey != "" {
			p.PrivateKey = credentials.PrivateKey
		}
		if credentials.Passphrase != "" {
			p.Passphrase = credentials.Passphrase
		}
		if credentials.ProxyPassword != "" {
			p.ProxyPassword = credentials.ProxyPassword
		}
		client, _, ce := manager.dialProfile(ctx, p, false, nil)
		if ce != nil {
			return nil, ce
		}
		e, err = newDockerEngine(ctx, h, client)
		if err != nil {
			client.Close()
		}
	} else {
		e, err = newDockerEngine(ctx, h, nil)
	}
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		e.close()
		return nil, errors.New("工具箱正在退出")
	}
	if err := ctx.Err(); err != nil {
		e.close()
		return nil, err
	}
	current := false
	for _, v := range m.store.Hosts {
		if v == h {
			current = true
		}
	}
	if !current {
		e.close()
		return nil, errors.New("连接期间主机配置发生变化，请重试")
	}
	if old := m.clients[key]; old != nil {
		old.close()
	}
	m.clients[key] = e
	if owner == "local" {
		delete(m.setupPaused, id)
	}
	m.resolveSetupLocked(owner, id)
	return e, nil
}
func (m *dockerManager) closeOwner(owner string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if owner == "" {
		m.closed = true
	}
	for _, a := range m.auth {
		if owner == "" || a.Owner == owner {
			a.cancel()
		}
	}
	for _, u := range m.uploads {
		if owner == "" || u.Owner == owner {
			u.cancel()
		}
	}
	for _, stream := range m.streams {
		if owner == "" || stream.Owner == owner {
			stream.cancel()
		}
	}
	for key, e := range m.clients {
		if owner == "" || strings.HasPrefix(key, owner+"\x00") {
			e.close()
			delete(m.clients, key)
		}
	}
	for _, j := range m.jobs {
		if owner == "" || j.Owner == owner {
			j.cancel()
		}
	}
	for id, t := range m.tickets {
		if owner == "" || t.Owner == owner {
			delete(m.tickets, id)
		}
	}
}
func (m *dockerManager) startJob(owner, hostID, name string, resources []string, fn func(context.Context, *dockerJob) error) (dockerJobInfo, error) {
	return m.startCheckedJob(owner, hostID, name, resources, nil, fn)
}
func (m *dockerManager) startEngineJob(owner string, e *dockerEngine, name string, resources []string, fn func(context.Context, *dockerJob) error) (dockerJobInfo, error) {
	return m.startCheckedJob(owner, e.host.ID, name, resources, func() error { return m.checkEngineLocked(owner, e) }, fn)
}
func (m *dockerManager) checkEngineLocked(owner string, e *dockerEngine) error {
	if m.clients[owner+"\x00"+e.host.ID] != e || m.connecting[owner+"\x00"+e.host.ID] {
		return errors.New("Docker 连接已变化或正在重连，请刷新后重新操作")
	}
	return nil
}
func (m *dockerManager) startProjectJob(owner string, e *dockerEngine, p dockerProject, name string, fn func(context.Context, *dockerJob) error) (dockerJobInfo, error) {
	var logins []dockerRegistry
	return m.startCheckedJob(owner, e.host.ID, name, []string{"compose:" + p.ID, "compose-name:" + p.Name}, func() error {
		if err := m.checkEngineLocked(owner, e); err != nil {
			return err
		}
		for _, current := range m.store.Projects {
			if current.ID == p.ID && current.HostID == e.host.ID && current.Version == p.Version {
				for _, id := range m.store.Preferences[e.host.ID].RegistryIDs {
					found := id == "dockerhub"
					for _, reg := range m.store.Registries {
						if reg.ID == id {
							logins = append(logins, reg)
							found = true
						}
					}
					if !found {
						return errors.New("Compose 选择的仓库登录已被移除，请到 Docker 设置重新选择")
					}
				}
				return nil
			}
		}
		return errors.New("项目配置已变化或移除，请重新读取后再执行")
	}, func(ctx context.Context, j *dockerJob) error {
		secrets := []string{p.Application.Password}
		for key, value := range p.Application.Values {
			upper := strings.ToUpper(key)
			if strings.Contains(upper, "PASS") || strings.Contains(upper, "SECRET") || strings.Contains(upper, "TOKEN") || strings.Contains(upper, "KEY") {
				secrets = append(secrets, value)
			}
		}
		for _, reg := range logins {
			secrets = append(secrets, reg.Password)
		}
		for key, value := range dockerTemplateDefaults(p.Env) {
			upper := strings.ToUpper(key)
			if strings.Contains(upper, "PASSWORD") || strings.Contains(upper, "SECRET") || strings.Contains(upper, "TOKEN") || strings.HasSuffix(upper, "_KEY") {
				secrets = append(secrets, value)
			}
		}
		j.maskSecrets(secrets...)
		return fn(context.WithValue(ctx, dockerComposeLoginsKey{}, logins), j)
	})
}
func (m *dockerManager) projectBusyLocked(p dockerProject) bool {
	for _, j := range m.jobs {
		if j.HostID != p.HostID || j.summary().Status != "running" {
			continue
		}
		for _, key := range j.resources {
			if key == "*" || key == "compose:"+p.ID || key == "compose-name:"+p.Name {
				return true
			}
		}
	}
	return false
}
func (m *dockerManager) startCheckedJob(owner, hostID, name string, resources []string, check func() error, fn func(context.Context, *dockerJob) error) (dockerJobInfo, error) {
	release, err := m.beginActivity()
	if err != nil {
		return dockerJobInfo{}, err
	}
	defer release()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return dockerJobInfo{}, errors.New("工具箱正在退出")
	}
	if check != nil {
		if err := check(); err != nil {
			return dockerJobInfo{}, err
		}
	}
	for _, stream := range m.streams {
		if stream.HostID != hostID {
			continue
		}
		for _, key := range resources {
			if key == "*" || (stream.Kind == "export" && key == stream.Resource) {
				return dockerJobInfo{}, errors.New("所选主机或镜像有终端/下载正在使用，请关闭终端或等待下载完成")
			}
		}
	}
	for _, u := range m.uploads {
		if u.HostID == hostID {
			return dockerJobInfo{}, errors.New("此主机正在导入镜像，请等待完成后操作")
		}
	}
	active := 0
	hostActive := 0
	for _, j := range m.jobs {
		v := j.summary()
		if v.Status == "running" {
			active++
			if v.HostID == hostID {
				hostActive++
				for _, existing := range j.resources {
					for _, requested := range resources {
						if existing == "*" || requested == "*" || existing == requested {
							return dockerJobInfo{}, errors.New("所选资源已有任务执行中，请在任务记录中查看或取消；其他资源仍可操作")
						}
					}
				}
			}
		}
	}
	if active >= 32 || hostActive >= 4 {
		return dockerJobInfo{}, errors.New("后台任务较多（每台主机最多 4 项、总计 32 项），请等待部分任务完成后再操作")
	}
	for len(m.jobs) >= 80 {
		var oldest *dockerJob
		for _, j := range m.jobs {
			v := j.summary()
			if v.Status != "running" && (oldest == nil || j.Started.Before(oldest.Started)) {
				oldest = j
			}
		}
		if oldest == nil {
			break
		}
		delete(m.jobs, oldest.ID)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	j := &dockerJob{ID: randomID(), HostID: hostID, Owner: owner, Name: name, resources: append([]string{}, resources...), Status: "running", Started: time.Now(), cancel: cancel, Logs: []string{}}
	m.jobs[j.ID] = j
	go func() {
		defer cancel()
		err := fn(ctx, j)
		j.mu.Lock()
		defer j.mu.Unlock()
		j.Finished = time.Now()
		if ctx.Err() != nil {
			j.Status = "cancelled"
			j.Error = "任务已取消或超时；已完成的 Docker 操作不会撤销，请刷新检查状态"
		} else if pending := new(dockerSetupPendingError); errors.As(err, &pending) {
			j.Status = "attention"
			j.Error = err.Error()
		} else if err != nil {
			j.Status = "failed"
			j.Error = j.redactLocked(err.Error())
		} else {
			j.Status = "done"
		}
	}()
	return j.summary(), nil
}
