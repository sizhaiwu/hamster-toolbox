package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type dockerRequest struct {
	Action, HostID, ID, Name, Image, Kind, Confirm, JobID, Shell     string
	Host                                                             dockerHost
	Profile                                                          sshProfile
	Project                                                          dockerProject
	Container                                                        dockerContainerSpec
	IDs                                                              []string
	Answers                                                          []string
	PromptID                                                         string
	RegistryUser, RegistryPassword, RegistryServer                   string
	Tail, Cols, Rows                                                 int
	Force                                                            bool
	AllowGroup                                                       bool
	Registry                                                         dockerRegistry
	RegistryID, Repository, Tag, Cursor                              string
	App                                                              dockerAppOptions
	Preferences                                                      dockerPreferences
	EngineSettings                                                   dockerEngineSettings
	ClearPassword                                                    bool
	CatalogRevision                                                  string
	TemplateSHA                                                      string
	Catalog                                                          json.RawMessage
	Page                                                             int
	Update                                                           dockerContainerUpdate
	NetworkID                                                        string
	Aliases                                                          []string
	Since, Until, Dockerfile, ConfigVersion, BackupID, MountPath     string
	Files                                                            map[string]string
	ChangeImage, ChangeEnv, ChangePorts, ChangeCommand, ChangeMounts bool
}
type dockerPort struct{ HostIP, HostPort, ContainerPort, Protocol string }
type dockerMount struct {
	Type, Source, Target string
	ReadOnly             bool
}
type dockerContainerSpec struct {
	Name, Image, Restart string
	Env, Command         []string
	Ports                []dockerPort
	Mounts               []dockerMount
	MemoryMB             int64
	CPUs                 float64
	Start                bool
}

func (s *server) dockerAPI(w http.ResponseWriter, r *http.Request) {
	if !workspaceSameOrigin(r) {
		http.Error(w, "请从工具箱页面操作", 403)
		return
	}
	if r.URL.Path == "/api/docker/upload" {
		s.dockerUpload(w, r)
		return
	}
	if r.URL.Path != "/api/docker" {
		http.NotFound(w, r)
		return
	}
	var q dockerRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*1024*1024)).Decode(&q); err != nil {
		fail(w, errors.New("Docker 请求无效或内容超过 2 MB"))
		return
	}
	m := s.dockerManager()
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	respond := func(v any, err error) {
		if err != nil {
			fail(w, err)
		} else {
			send(w, v)
		}
	}
	switch q.Action {
	case "image-sources", "image-index":
		m.imageSourcesAPI(w, r, q)
		return
	case "project-logs":
		m.projectLogs(w, r, owner, q)
		return
	case "image-build", "container-edit-info", "container-rebuild", "mount-backup", "backups-list", "backup-restore":
		m.advancedAPI(w, r, owner, q)
		return
	case "app-icons":
		send(w, m.appIcons(r.Context()))
		return
	case "container-settings", "container-update", "network-attach", "network-detach", "container-commit":
		m.containerAPI(w, r, owner, q)
		return
	case "app-template-info", "app-template-preview", "app-template-install":
		m.templateAPI(w, r, owner, q)
		return
	case "hub-details", "hub-search", "hub-discover":
		m.hubAPI(w, r, q)
		return
	case "catalog-info", "catalog-refresh", "catalog-import", "catalog-reset", "catalog-export":
		m.catalogAPI(w, r, q)
		return
	case "app-catalog", "apps-list", "app-preview", "app-install", "app-reconfigure", "app-update", "app-uninstall":
		m.appsAPI(w, r, owner, q)
		return
	case "registries", "registry-save", "registry-delete", "registry-test", "registry-repositories", "registry-tags", "image-tag", "image-push":
		m.registryAPI(w, r, owner, q)
		return
	case "preferences", "preferences-save", "engine-settings", "engine-save", "engine-restore", "engine-restart":
		m.settingsAPI(w, r, owner, q)
		return
	case "setup-info", "setup-install", "setup-start":
		m.setupAPI(w, r, owner, q)
		return
	case "connect-start":
		id, err := m.startConnection(owner, q)
		respond(map[string]string{"ID": id}, err)
		return
	case "connect-status", "connect-answer", "connect-cancel":
		a, err := m.connectionAuth(owner, q.ID)
		if err != nil {
			fail(w, err)
			return
		}
		if q.Action == "connect-cancel" {
			a.cancel()
			send(w, map[string]bool{"OK": true})
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		if q.Action == "connect-status" {
			send(w, map[string]any{"Done": a.Done, "Error": a.Error, "Prompt": a.Prompt, "Result": a.Result})
			return
		}
		if a.Done || a.Prompt == nil || a.Prompt.ID != q.PromptID || len(q.Answers) != len(a.Prompt.Questions) {
			fail(w, errors.New("验证请求已变化，请重试"))
			return
		}
		for _, answer := range q.Answers {
			if len(answer) > 8192 {
				fail(w, errors.New("验证内容过长"))
				return
			}
		}
		select {
		case a.answers <- q.Answers:
			a.Prompt = nil
			send(w, map[string]bool{"OK": true})
		default:
			fail(w, errors.New("验证正在处理中，请稍后"))
		}
		return
	case "hosts":
		m.mu.Lock()
		if m.loadErr != nil {
			err := m.loadErr
			m.mu.Unlock()
			fail(w, err)
			return
		}
		hosts := append([]dockerHost{}, m.store.Hosts...)
		connected := map[string]bool{}
		for _, h := range hosts {
			connected[h.ID] = m.clients[owner+"\x00"+h.ID] != nil
		}
		m.mu.Unlock()
		sm := s.serverManager()
		sm.mu.Lock()
		profiles := []sshProfile{}
		for _, p := range sm.store.Profiles {
			profiles = append(profiles, publicProfile(p))
		}
		sm.mu.Unlock()
		send(w, map[string]any{"Hosts": hosts, "SSHProfiles": profiles, "Connected": connected})
		return
	case "save-host":
		h, err := m.saveHost(q.Host)
		respond(h, err)
		return
	case "remove-host":
		h, err := m.host(q.HostID)
		if err == nil && q.Confirm != h.Name {
			err = errors.New("请输入主机名称确认移除；不会删除 Docker 容器或项目数据")
		}
		if err == nil {
			err = m.removeHost(q.HostID)
		}
		respond(map[string]bool{"OK": err == nil}, err)
		return
	case "connect":
		ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
		defer cancel()
		e, err := m.connect(ctx, owner, q.HostID, q.Profile)
		if err != nil {
			fail(w, err)
			return
		}
		var info map[string]any
		err = e.json(ctx, "GET", "/info", nil, &info, true)
		if err == nil {
			m.resolveSetup(owner, q.HostID)
		}
		respond(map[string]any{"Version": e.version, "OS": e.os, "Info": info}, err)
		return
	case "disconnect":
		m.mu.Lock()
		if owner == "local" {
			if m.setupPaused == nil {
				m.setupPaused = map[string]bool{}
			}
			m.setupPaused[q.HostID] = true
		}
		key := owner + "\x00" + q.HostID
		for _, stream := range m.streams {
			if stream.Owner == owner && stream.HostID == q.HostID {
				stream.cancel()
			}
		}
		for _, u := range m.uploads {
			if u.Owner == owner && u.HostID == q.HostID {
				u.cancel()
			}
		}
		for _, j := range m.jobs {
			if j.Owner == owner && j.HostID == q.HostID {
				j.cancel()
			}
		}
		if e := m.clients[key]; e != nil {
			e.close()
			delete(m.clients, key)
		}
		m.mu.Unlock()
		send(w, map[string]bool{"OK": true})
		return
	case "jobs":
		m.checkSetupReadiness(owner)
		m.mu.Lock()
		jobs := []dockerJobInfo{}
		for _, j := range m.jobs {
			if j.Owner == owner && (q.HostID == "" || q.HostID == j.HostID) {
				includeLogs := false
				for _, id := range q.IDs {
					if id == j.ID {
						includeLogs = true
						break
					}
				}
				jobs = append(jobs, j.snapshot(includeLogs))
			}
		}
		m.mu.Unlock()
		send(w, jobs)
		return
	case "cancel":
		m.mu.Lock()
		j := m.jobs[q.JobID]
		if j == nil || j.Owner != owner {
			m.mu.Unlock()
			fail(w, errors.New("任务不存在或无权访问"))
			return
		}
		j.mu.Lock()
		critical := j.critical
		j.mu.Unlock()
		if critical {
			m.mu.Unlock()
			fail(w, errors.New("任务正在执行系统写入或容器切换，请等待完成；如安装器提供取消按钮，可从系统窗口取消，网页不强行中断关键操作"))
			return
		}
		j.cancel()
		m.mu.Unlock()
		send(w, map[string]bool{"OK": true})
		return
	case "projects":
		m.mu.Lock()
		out := []dockerProject{}
		for _, p := range m.store.Projects {
			if p.HostID == q.HostID {
				p.YAML = ""
				p.Bundle = nil
				p.BundleDirectories = nil
				p.Application.Values = nil
				p.Env = ""
				p.Application.Password = ""
				p.Application.Values = nil
				out = append(out, p)
			}
		}
		m.mu.Unlock()
		send(w, out)
		return
	case "project-read", "project-save", "project-delete", "project-import":
		m.projectAPI(w, r, owner, q)
		return
	}
	if q.RegistryID != "" && (q.Action == "pull" || q.Action == "create") {
		reg, err := m.registry(q.RegistryID)
		if err != nil {
			fail(w, err)
			return
		}
		image := q.Image
		if q.Action == "create" {
			image = q.Container.Image
		}
		if err = dockerRegistryImageScope(reg, image); err != nil {
			fail(w, err)
			return
		}
		q.RegistryUser, q.RegistryPassword, q.RegistryServer = reg.Username, reg.Password, reg.Server
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	var result any
	switch q.Action {
	case "overview":
		var info map[string]any
		err = e.json(ctx, "GET", "/info", nil, &info, true)
		result = map[string]any{"Version": e.version, "OS": e.os, "Info": info}
	case "containers":
		result = []any{}
		err = e.json(ctx, "GET", "/containers/json?all=1", nil, &result, true)
	case "images":
		result, err = e.resourceViews(ctx, "images")
	case "networks":
		result = []any{}
		err = e.json(ctx, "GET", "/networks", nil, &result, true)
	case "volumes":
		result, err = e.resourceViews(ctx, "volumes")
	case "usage":
		err = e.json(ctx, "GET", "/system/df", nil, &result, true)
	case "registry-search":
		term := strings.TrimSpace(q.Name)
		if term == "" || len(term) > 128 || strings.ContainsAny(term, "\x00\r\n") {
			err = errors.New("请输入 Docker Hub 镜像关键词")
		} else {
			err = e.json(ctx, "GET", "/images/search?limit=20&term="+url.QueryEscape(term), nil, &result, true)
		}
	case "resource-details":
		switch q.Kind {
		case "images", "networks":
			if err = dockerResourceID(q.ID); err == nil {
				route := "/networks/" + q.ID
				if q.Kind == "images" {
					route = "/images/" + url.PathEscape(q.ID) + "/json"
				}
				err = e.json(ctx, "GET", route, nil, &result, true)
			}
		case "volumes":
			if !dockerNameRE.MatchString(q.Name) {
				err = errors.New("存储卷名称无效")
				break
			}
			var volume, containers any
			if err = e.json(ctx, "GET", "/volumes/"+url.PathEscape(q.Name), nil, &volume, true); err == nil {
				filters, _ := json.Marshal(map[string][]string{"volume": {q.Name}})
				err = e.json(ctx, "GET", "/containers/json?all=1&filters="+url.QueryEscape(string(filters)), nil, &containers, true)
			}
			result = map[string]any{"Volume": volume, "Containers": containers}
		default:
			err = errors.New("资源类型无效")
		}
	case "inspect", "stats":
		err = dockerResourceID(q.ID)
		if err != nil {
			break
		}
		route := "/containers/" + q.ID + "/json"
		if q.Action == "stats" {
			route = "/containers/" + q.ID + "/stats?stream=false&one-shot=true"
		}
		err = e.json(ctx, "GET", route, nil, &result, true)
	case "logs":
		var logQuery url.Values
		if logQuery, err = dockerLogTimeQuery(q.Since, q.Until); err != nil {
			break
		}
		if err = dockerResourceID(q.ID); err != nil {
			break
		}
		tail := q.Tail
		if tail <= 0 || tail > 2000 {
			tail = 300
		}
		var inspect struct{ Config struct{ Tty bool } }
		if err = e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &inspect, true); err != nil {
			break
		}
		var response *http.Response
		logQuery.Set("stdout", "1")
		logQuery.Set("stderr", "1")
		logQuery.Set("timestamps", "1")
		logQuery.Set("tail", strconv.Itoa(tail))
		response, err = e.request(ctx, "GET", "/containers/"+q.ID+"/logs?"+logQuery.Encode(), nil, true)
		if err == nil {
			var logs []byte
			logs, err = dockerLogBytes(response.Body, inspect.Config.Tty, 2*1024*1024)
			response.Body.Close()
			result = map[string]string{"Text": string(logs)}
		}
	case "terminal":
		result, err = m.execTicket(ctx, e, owner, q)
	case "export-image":
		if err = dockerResourceID(q.ID); err != nil {
			break
		}
		m.mu.Lock()
		for id, t := range m.tickets {
			if time.Now().After(t.Expires) {
				delete(m.tickets, id)
			}
		}
		if len(m.tickets) > 200 {
			err = errors.New("下载请求过多，请稍后重试")
		} else {
			id := randomID()
			m.tickets[id] = dockerTicket{Owner: owner, HostID: q.HostID, ImageID: q.ID, Expires: time.Now().Add(time.Minute), engine: e}
			result = map[string]string{"URL": "/docker-download?ticket=" + id}
		}
		m.mu.Unlock()
	case "create", "pull", "start", "stop", "restart", "pause", "unpause", "remove-container", "rename", "remove-image", "create-network", "remove-network", "create-volume", "remove-volume", "compose-check", "compose-up", "compose-pull", "compose-stop", "compose-start", "compose-restart", "compose-down", "compose-logs", "prune":
		if strings.HasPrefix(q.Action, "compose-") {
			result, err = m.composeJob(owner, e, q)
		} else {
			result, err = m.mutationJob(owner, e, q)
		}
	default:
		err = errors.New("不支持的 Docker 操作")
	}
	if q.Action == "inspect" || q.Action == "stats" || q.Action == "logs" || q.Action == "terminal" {
		err = dockerContainerFailure(err)
	}
	respond(result, err)
}

func dockerLogBytes(reader io.Reader, tty bool, limit int) ([]byte, error) {
	if tty {
		return io.ReadAll(io.LimitReader(reader, int64(limit)))
	}
	var out bytes.Buffer
	for out.Len() < limit {
		var header [8]byte
		_, err := io.ReadFull(reader, header[:])
		if err == io.EOF {
			return out.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
		if header[0] > 2 || header[1] != 0 || header[2] != 0 || header[3] != 0 {
			return nil, errors.New("Docker 日志帧无效")
		}
		n := int64(binary.BigEndian.Uint32(header[4:]))
		if n > 32*1024*1024 {
			return nil, errors.New("Docker 单条日志过大")
		}
		take := min(n, int64(limit-out.Len()))
		if _, err = io.CopyN(&out, reader, take); err != nil {
			return nil, err
		}
		if take < n {
			return out.Bytes(), nil
		}
	}
	return out.Bytes(), nil
}

func dockerCreateBody(spec dockerContainerSpec) (map[string]any, error) {
	if !dockerNameRE.MatchString(spec.Name) || spec.Image == "" || len(spec.Image) > 512 || strings.ContainsAny(spec.Image, "\x00\r\n ") {
		return nil, errors.New("请填写有效的容器名称和镜像，例如 nginx:alpine")
	}
	if len(spec.Env) > 200 || len(spec.Command) > 100 || len(spec.Mounts) > 100 || len(spec.Ports) > 100 || spec.MemoryMB < 0 || spec.MemoryMB > 1024*1024 || spec.CPUs < 0 || spec.CPUs > 1024 {
		return nil, errors.New("容器配置数量或资源限制超出范围")
	}
	for _, v := range spec.Env {
		if len(v) > 16384 || !strings.Contains(v, "=") || strings.ContainsRune(v, 0) {
			return nil, errors.New("环境变量应按 KEY=value 填写")
		}
	}
	for _, v := range spec.Command {
		if len(v) > 16384 || strings.ContainsRune(v, 0) {
			return nil, errors.New("启动参数无效")
		}
	}
	exposed := map[string]any{}
	ports := map[string][]map[string]string{}
	for _, p := range spec.Ports {
		if p.Protocol == "" {
			p.Protocol = "tcp"
		}
		cp, ce := strconv.Atoi(p.ContainerPort)
		hp, he := strconv.Atoi(p.HostPort)
		if ce != nil || he != nil || cp < 1 || cp > 65535 || hp < 1 || hp > 65535 || (p.Protocol != "tcp" && p.Protocol != "udp") || (p.HostIP != "" && net.ParseIP(p.HostIP) == nil) {
			return nil, errors.New("端口需为 1–65535，协议支持 TCP / UDP，绑定地址需为 IP")
		}
		if p.HostIP == "" {
			p.HostIP = "127.0.0.1"
		}
		key := strconv.Itoa(cp) + "/" + p.Protocol
		exposed[key] = map[string]any{}
		ports[key] = append(ports[key], map[string]string{"HostIp": p.HostIP, "HostPort": strconv.Itoa(hp)})
	}
	mounts := []map[string]any{}
	for _, v := range spec.Mounts {
		if (v.Type != "bind" && v.Type != "volume") || v.Source == "" || v.Target == "" || len(v.Source) > 2048 || len(v.Target) > 2048 || strings.ContainsAny(v.Source+v.Target, "\x00\r\n") {
			return nil, errors.New("请填写有效的挂载来源和容器目录")
		}
		if v.Type == "volume" && !dockerNameRE.MatchString(v.Source) {
			return nil, errors.New("存储卷名称无效")
		}
		mounts = append(mounts, map[string]any{"Type": v.Type, "Source": v.Source, "Target": v.Target, "ReadOnly": v.ReadOnly})
	}
	restart := spec.Restart
	if restart == "" {
		restart = "unless-stopped"
	}
	if restart != "no" && restart != "always" && restart != "unless-stopped" && restart != "on-failure" {
		return nil, errors.New("重启策略无效")
	}
	body := map[string]any{"Image": spec.Image, "Env": spec.Env, "ExposedPorts": exposed, "HostConfig": map[string]any{"PortBindings": ports, "Mounts": mounts, "RestartPolicy": map[string]string{"Name": restart}, "Memory": spec.MemoryMB * 1024 * 1024, "NanoCpus": int64(spec.CPUs * 1e9)}}
	if len(spec.Command) > 0 {
		body["Cmd"] = spec.Command
	}
	return body, nil
}

func (m *dockerManager) mutationJob(owner string, e *dockerEngine, q dockerRequest) (dockerJobInfo, error) {
	// Validate before queueing: failed forms do not create misleading background tasks.
	if q.Action == "create" {
		if _, err := dockerCreateBody(q.Container); err != nil {
			return dockerJobInfo{}, err
		}
		if q.Container.Start {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			err := e.checkLocalPorts(ctx, q.Container.Ports)
			cancel()
			if err != nil {
				return dockerJobInfo{}, err
			}
		}
	}
	ids := q.IDs
	if len(ids) == 0 && q.ID != "" {
		ids = []string{q.ID}
	}
	if len(ids) > 100 {
		return dockerJobInfo{}, errors.New("每批最多处理 100 项")
	}
	containerAction := q.Action == "start" || q.Action == "stop" || q.Action == "restart" || q.Action == "pause" || q.Action == "unpause" || q.Action == "remove-container" || q.Action == "rename"
	if containerAction || q.Action == "remove-image" || q.Action == "remove-network" {
		if len(ids) == 0 {
			return dockerJobInfo{}, errors.New("请先选择资源")
		}
		for _, id := range ids {
			if err := dockerResourceID(id); err != nil {
				return dockerJobInfo{}, err
			}
		}
	}
	if q.Action == "rename" && (!dockerNameRE.MatchString(q.Name) || len(ids) != 1) {
		return dockerJobInfo{}, errors.New("请输入有效名称，并只选择一个容器")
	}
	if strings.HasPrefix(q.Action, "remove-") && q.Confirm != "删除" {
		return dockerJobInfo{}, errors.New("请输入“删除”确认；删除容器会丢失其可写层，但不会同时删除存储卷")
	}
	if q.Action == "prune" && (q.Confirm != "清理" || (q.Kind != "images" && q.Kind != "networks" && q.Kind != "containers")) {
		return dockerJobInfo{}, errors.New("清理仅支持闲置镜像、网络或停止的容器，请输入“清理”确认；存储卷不在清理范围")
	}
	if (q.Action == "create-volume" || q.Action == "remove-volume" || q.Action == "create-network") && !dockerNameRE.MatchString(q.Name) {
		return dockerJobInfo{}, errors.New("请填写有效的网络或存储卷名称")
	}
	if q.Action == "pull" && (q.Image == "" || len(q.Image) > 512 || strings.ContainsAny(q.Image, "\x00\r\n ")) {
		return dockerJobInfo{}, errors.New("请填写镜像名称，例如 nginx:alpine")
	}
	resources := []string{}
	switch {
	case containerAction:
		for _, id := range ids {
			resources = append(resources, "container:"+id)
		}
	case q.Action == "pull":
		resources = append(resources, "image:"+q.Image)
	case q.Action == "create":
		resources = append(resources, "container-name:"+q.Container.Name)
	case q.Action == "prune":
		resources = append(resources, "*")
	case strings.HasSuffix(q.Action, "volume"):
		resources = append(resources, "volume:"+q.Name)
	case strings.HasSuffix(q.Action, "network"):
		resources = append(resources, "network:"+q.ID+q.Name)
	default:
		for _, id := range ids {
			resources = append(resources, "image-id:"+id)
		}
	}
	if containerAction {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		var containers []struct {
			ID     string `json:"Id"`
			Labels map[string]string
		}
		err := e.json(ctx, "GET", "/containers/json?all=1", nil, &containers, true)
		cancel()
		if err != nil {
			return dockerJobInfo{}, err
		}
		for _, container := range containers {
			for _, id := range ids {
				if strings.HasPrefix(container.ID, id) || strings.HasPrefix(id, container.ID) {
					if project := container.Labels["com.docker.compose.project"]; project != "" {
						resources = append(resources, "compose-name:"+project)
					}
				}
			}
		}
	}
	return m.startEngineJob(owner, e, q.Action, resources, func(ctx context.Context, j *dockerJob) error {
		j.maskSecrets(q.RegistryPassword)
		for _, env := range q.Container.Env {
			key, value, _ := strings.Cut(env, "=")
			key = strings.ToUpper(key)
			if strings.Contains(key, "PASSWORD") || strings.Contains(key, "SECRET") || strings.Contains(key, "TOKEN") || strings.HasSuffix(key, "_KEY") {
				j.maskSecrets(value)
			}
		}
		if q.Action == "pull" {
			return e.pull(ctx, q.Image, q, j)
		}
		if q.Action == "create" {
			body, _ := dockerCreateBody(q.Container)
			var image any
			if err := e.json(ctx, "GET", "/images/"+url.PathEscape(q.Container.Image)+"/json", nil, &image, true); err != nil {
				var api *dockerAPIError
				if !errors.As(err, &api) || api.Status != 404 {
					return err
				}
				j.line("本机没有此镜像，正在拉取")
				if err = e.pull(ctx, q.Container.Image, q, j); err != nil {
					return err
				}
			}
			var created struct {
				ID       string
				Warnings []string
			}
			if err := e.json(ctx, "POST", "/containers/create?name="+url.QueryEscape(q.Container.Name), body, &created, true); err != nil {
				return dockerContainerFailure(err)
			}
			j.line("已创建容器：" + created.ID)
			for _, v := range created.Warnings {
				j.line(v)
			}
			if q.Container.Start {
				if err := e.json(ctx, "POST", "/containers/"+created.ID+"/start", nil, nil, true); err != nil {
					return fmt.Errorf("容器已创建，但启动失败：%w；请查看容器列表", dockerContainerFailure(err))
				}
			}
			return nil
		}
		if q.Action == "create-network" {
			driver := "bridge"
			if e.os == "windows" {
				driver = "nat"
			}
			return e.json(ctx, "POST", "/networks/create", map[string]any{"Name": q.Name, "Driver": driver, "CheckDuplicate": true}, nil, true)
		}
		if q.Action == "create-volume" {
			return e.json(ctx, "POST", "/volumes/create", map[string]string{"Name": q.Name}, nil, true)
		}
		if q.Action == "remove-volume" {
			return e.json(ctx, "DELETE", "/volumes/"+url.PathEscape(q.Name), nil, nil, true)
		}
		if q.Action == "prune" {
			var result any
			filters := url.QueryEscape(`{"dangling":["true"]}`)
			route := "/" + q.Kind + "/prune"
			if q.Kind == "images" {
				route += "?filters=" + filters
			}
			if err := e.json(ctx, "POST", route, nil, &result, true); err != nil {
				return err
			}
			b, _ := json.Marshal(result)
			j.line(string(b))
			return nil
		}
		failed := 0
		for _, id := range ids {
			if err := ctx.Err(); err != nil {
				return err
			}
			method, route := "POST", "/containers/"+id+"/"+q.Action
			switch q.Action {
			case "stop", "restart":
				route += "?t=10"
			case "remove-container":
				method = "DELETE"
				route = "/containers/" + id + "?force=" + strconv.FormatBool(q.Force) + "&v=false"
			case "remove-image":
				method = "DELETE"
				route = "/images/" + url.PathEscape(id) + "?force=false"
			case "remove-network":
				method = "DELETE"
				route = "/networks/" + id
			case "rename":
				route = "/containers/" + id + "/rename?name=" + url.QueryEscape(q.Name)
			}
			status, err := e.jsonStatus(ctx, method, route, nil, nil, true)
			if err != nil {
				failed++
				if containerAction {
					err = dockerContainerFailure(err)
				}
				j.line(id + "：" + err.Error())
			} else if containerAction && status == http.StatusNotModified {
				j.line(id + "：已处于目标状态，无需重复操作")
			} else {
				j.line(id + "：完成")
			}
		}
		if failed > 0 {
			return fmt.Errorf("%d 项操作失败，请查看任务日志；已成功的操作已保留", failed)
		}
		return nil
	})
}

func (e *dockerEngine) pull(ctx context.Context, image string, q dockerRequest, j *dockerJob) error {
	route := "/" + e.apiVersion + "/images/create?fromImage=" + url.QueryEscape(image)
	req, err := http.NewRequestWithContext(ctx, "POST", "http://docker"+route, nil)
	if err != nil {
		return err
	}
	if q.RegistryUser != "" || q.RegistryPassword != "" {
		auth, _ := json.Marshal(map[string]string{"username": q.RegistryUser, "password": q.RegistryPassword, "serveraddress": q.RegistryServer})
		req.Header.Set("X-Registry-Auth", base64.URLEncoding.EncodeToString(auth))
		defer clear(auth)
	}
	response, err := e.streamingClient().Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		return errors.New("镜像拉取失败（HTTP " + strconv.Itoa(response.StatusCode) + "），请检查名称、网络或仓库登录信息")
	}
	return dockerProgress(response.Body, j)
}
func dockerProgress(reader io.Reader, j *dockerJob) error {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), 1024*1024)
	last := time.Time{}
	for scanner.Scan() {
		var v struct {
			ID, Status, Progress, Error, Stream string
			ErrorDetail                         struct{ Message string }
		}
		if err := json.Unmarshal(scanner.Bytes(), &v); err != nil {
			return errors.New("Docker 进度响应无效")
		}
		if v.Error != "" {
			return errors.New(v.Error)
		}
		if v.ErrorDetail.Message != "" {
			return errors.New(v.ErrorDetail.Message)
		}
		if v.Stream != "" {
			j.line(strings.TrimSpace(v.Stream))
		}
		if v.Status != "" && (time.Since(last) > 500*time.Millisecond || v.Progress == "") {
			j.line(strings.TrimSpace(v.ID + " " + v.Status + " " + v.Progress))
			last = time.Now()
		}
	}
	return scanner.Err()
}
