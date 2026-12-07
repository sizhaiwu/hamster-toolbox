package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type dockerRegistry struct {
	ID, Name, Server, Namespace, Username, Password, Note string
	HTTP                                                  bool
}
type dockerRegistryPublic struct {
	ID, Name, Server, Namespace, Username, Note string
	HTTP, HasPassword                           bool
}

func dockerRegistryView(r dockerRegistry) dockerRegistryPublic {
	return dockerRegistryPublic{r.ID, r.Name, r.Server, r.Namespace, r.Username, r.Note, r.HTTP, r.Password != ""}
}
func dockerHubRegistry() dockerRegistry {
	return dockerRegistry{ID: "dockerhub", Name: "Docker Hub 官方仓库", Server: "docker.io"}
}
func (m *dockerManager) registry(id string) (dockerRegistry, error) {
	if source, ok := dockerPublicImageSourceByID(id); ok {
		return dockerRegistry{ID: source.ID, Name: source.Name, Server: source.Server}, nil
	}
	if id == "" {
		id = "dockerhub"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.loadErr != nil {
		return dockerRegistry{}, m.loadErr
	}
	for _, r := range m.store.Registries {
		if r.ID == id {
			return r, nil
		}
	}
	if id == "dockerhub" {
		return dockerHubRegistry(), nil
	}
	return dockerRegistry{}, errors.New("镜像仓库已不存在，请重新选择")
}

var dockerRepositoryRE = regexp.MustCompile(`^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$`)
var dockerTagRE = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

func dockerValidateRegistry(r dockerRegistry) (dockerRegistry, error) {
	r.Name = strings.TrimSpace(r.Name)
	r.Server = strings.TrimSpace(r.Server)
	r.Namespace = strings.Trim(r.Namespace, "/ ")
	if strings.HasPrefix(r.Server, "https://") {
		r.Server = strings.TrimPrefix(r.Server, "https://")
	}
	if strings.HasPrefix(r.Server, "http://") {
		if !r.HTTP {
			return r, errors.New("HTTP 仓库需要明确勾选仅用于可信内网")
		}
		r.Server = strings.TrimPrefix(r.Server, "http://")
	}
	r.Server = strings.TrimSuffix(r.Server, "/")
	u, err := url.Parse("https://" + r.Server)
	if err != nil || u.Host != r.Server || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(r.Server, " /\\\x00\r\n\t") || len(r.Server) > 253 {
		return r, errors.New("仓库地址只填写域名或 IP:端口，例如 ghcr.io 或 registry.example.com:5000")
	}
	if r.Server == "index.docker.io" || r.Server == "registry-1.docker.io" {
		r.Server = "docker.io"
	}
	if r.Server == "docker.io" && r.HTTP {
		return r, errors.New("Docker Hub 必须使用 HTTPS")
	}
	if r.Name == "" || len(r.Name) > 100 || len(r.Note) > 500 || len(r.Username) > 512 || len(r.Password) > 8192 || strings.ContainsAny(r.Username+r.Password, "\x00\r\n") || (r.Namespace != "" && !dockerRepositoryRE.MatchString(r.Namespace)) {
		return r, errors.New("请检查仓库名称、命名空间和登录信息")
	}
	return r, nil
}
func dockerImageHost(image string) string {
	first, rest, found := strings.Cut(image, "/")
	if found && (strings.ContainsAny(first, ".:") || first == "localhost") {
		_ = rest
		return first
	}
	return "docker.io"
}
func dockerRegistryImageScope(r dockerRegistry, image string) error {
	host := dockerImageHost(image)
	if host == "index.docker.io" {
		host = "docker.io"
	}
	if host != r.Server {
		return errors.New("镜像地址与所选登录仓库不一致，已阻止将凭据发送到其他仓库")
	}
	return nil
}
func dockerRegistryReference(r dockerRegistry, repo, tag string, push bool) (string, error) {
	repo = strings.TrimSpace(repo)
	repo = strings.TrimPrefix(repo, r.Server+"/")
	if r.Namespace != "" && !strings.Contains(repo, "/") {
		repo = r.Namespace + "/" + repo
	}
	if len(repo) > 255 || !dockerRepositoryRE.MatchString(repo) || !dockerTagRE.MatchString(tag) {
		return "", errors.New("请填写有效的镜像路径和标签，例如 team/my-app 与 latest")
	}
	if push && r.Server == "docker.io" && !strings.Contains(repo, "/") {
		return "", errors.New("推送 Docker Hub 时需要填写你的命名空间，例如 username/my-app")
	}
	if r.Server != "docker.io" {
		return r.Server + "/" + repo + ":" + tag, nil
	}
	return repo + ":" + tag, nil
}
func (m *dockerManager) registryAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	if _, builtin := dockerPublicImageSourceByID(q.Registry.ID); builtin && q.Action == "registry-save" {
		fail(w, errors.New("公共镜像源为只读预设，请另建自己的仓库记录"))
		return
	}
	if _, builtin := dockerPublicImageSourceByID(q.RegistryID); builtin && q.Action != "registry-tags" && q.Action != "registry-test" {
		fail(w, errors.New("公共镜像源仅用于匿名读取与拉取，不支持修改、浏览全站目录或推送"))
		return
	}
	if q.Action == "registries" {
		m.mu.Lock()
		out := []dockerRegistryPublic{}
		found := false
		for _, reg := range m.store.Registries {
			out = append(out, dockerRegistryView(reg))
			found = found || reg.ID == "dockerhub"
		}
		m.mu.Unlock()
		if !found {
			out = append([]dockerRegistryPublic{dockerRegistryView(dockerHubRegistry())}, out...)
		}
		send(w, out)
		return
	}
	if q.Action == "registry-save" {
		reg, err := dockerValidateRegistry(q.Registry)
		if err != nil {
			fail(w, err)
			return
		}
		if q.ClearPassword {
			reg.Password = ""
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		next := m.store
		next.Registries = append([]dockerRegistry{}, m.store.Registries...)
		found := false
		for i, old := range next.Registries {
			if old.ID == reg.ID {
				found = true
				if reg.Password == "" && !q.ClearPassword && old.Server == reg.Server && old.Username == reg.Username {
					reg.Password = old.Password
				}
				next.Registries[i] = reg
			}
		}
		if !found {
			if reg.ID != "" && reg.ID != "dockerhub" {
				fail(w, errors.New("仓库记录已删除"))
				return
			}
			if len(next.Registries) >= 50 {
				fail(w, errors.New("最多保存 50 个仓库"))
				return
			}
			if reg.ID == "" {
				reg.ID = randomID()
			}
			next.Registries = append(next.Registries, reg)
		}
		if err = m.persist(next); err != nil {
			fail(w, err)
			return
		}
		send(w, dockerRegistryView(reg))
		return
	}
	reg, err := m.registry(q.RegistryID)
	if err != nil {
		fail(w, err)
		return
	}
	if q.Action == "registry-delete" {
		if q.Confirm != "移除" {
			fail(w, errors.New("请输入“移除”确认，只移除工具箱登录记录，不删除线上镜像"))
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		next := m.store
		next.Registries = []dockerRegistry{}
		for _, old := range m.store.Registries {
			if old.ID != reg.ID {
				next.Registries = append(next.Registries, old)
			}
		}
		if err = m.persist(next); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
		return
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	ctx, stop := context.WithTimeout(r.Context(), 30*time.Second)
	defer stop()
	switch q.Action {
	case "registry-test":
		if reg.Username == "" && reg.Password == "" {
			if _, err = dockerRegistryJSON(ctx, e, reg, "/v2/"); err != nil {
				fail(w, err)
				return
			}
			send(w, map[string]string{"Message": "匿名仓库连接正常；私有镜像需要配置登录账号与 Token"})
			return
		}
		var result struct{ Status string }
		server := reg.Server
		if server == "docker.io" {
			server = "https://index.docker.io/v1/"
		}
		err = e.json(ctx, "POST", "/auth", map[string]string{"username": reg.Username, "password": reg.Password, "serveraddress": server}, &result, true)
		if err != nil {
			fail(w, errors.New("仓库验证失败，请检查账号 / Token、仓库权限与 Docker 主机网络；登录信息不会显示在日志中"))
			return
		}
		send(w, map[string]string{"Status": result.Status, "Message": "仓库验证成功"})
		return
	case "registry-repositories", "registry-tags":
		route := "/v2/_catalog?n=100"
		if q.Cursor != "" {
			if len(q.Cursor) > 512 || strings.ContainsAny(q.Cursor, "\x00\r\n") {
				fail(w, errors.New("分页标记无效"))
				return
			}
			route += "&last=" + url.QueryEscape(q.Cursor)
		}
		if q.Action == "registry-tags" {
			repo := strings.TrimSpace(q.Repository)
			if source, public := dockerPublicImageSourceByID(reg.ID); public {
				if !source.CanListTags {
					fail(w, errors.New("DaoCloud 当前不提供标签列表，请切换毫秒源查看标签，或填写完整镜像标签直接拉取"))
					return
				}
				var sourceErr error
				repo, sourceErr = dockerPublicSourceRepository(source, repo)
				if sourceErr != nil {
					fail(w, sourceErr)
					return
				}
			}
			repo = strings.TrimPrefix(repo, reg.Server+"/")
			if reg.Server != "docker.io" && reg.Namespace != "" && !strings.Contains(repo, "/") {
				repo = reg.Namespace + "/" + repo
			}
			if reg.Server == "docker.io" && !strings.Contains(repo, "/") {
				repo = "library/" + repo
			}
			if len(repo) > 255 || !dockerRepositoryRE.MatchString(repo) {
				fail(w, errors.New("请填写有效镜像路径"))
				return
			}
			route = "/v2/" + repo + "/tags/list?n=100"
			if q.Cursor != "" {
				route += "&last=" + url.QueryEscape(q.Cursor)
			}
		}
		data, err := dockerRegistryJSON(ctx, e, reg, route)
		if err != nil {
			fail(w, err)
			return
		}
		var out struct {
			Name               string
			Repositories, Tags []string
		}
		if json.Unmarshal(data, &out) != nil {
			fail(w, errors.New("仓库返回格式无法解析"))
			return
		}
		if q.Action == "registry-repositories" {
			items := []string{}
			for _, name := range out.Repositories {
				if reg.Namespace == "" || strings.HasPrefix(name, reg.Namespace+"/") {
					items = append(items, name)
				}
			}
			next := ""
			if len(out.Repositories) >= 100 {
				next = out.Repositories[len(out.Repositories)-1]
			}
			send(w, map[string]any{"Items": items, "Next": next})
		} else {
			next := ""
			if len(out.Tags) >= 100 {
				next = out.Tags[len(out.Tags)-1]
			}
			send(w, map[string]any{"Items": out.Tags, "Next": next})
		}
		return
	case "image-tag", "image-push":
		if err = dockerResourceID(q.ID); err != nil {
			fail(w, err)
			return
		}
		ref, err := dockerRegistryReference(reg, q.Repository, q.Tag, q.Action == "image-push")
		if err != nil {
			fail(w, err)
			return
		}
		if q.Action == "image-push" && q.Confirm != ref {
			fail(w, errors.New("请核对目标仓库后输入完整镜像地址确认推送"))
			return
		}
		job, err := m.startEngineJob(owner, e, q.Action+" · "+ref, []string{"image-id:" + q.ID, "image:" + ref}, func(ctx context.Context, j *dockerJob) error {
			j.maskSecrets(reg.Password)
			repo, tag := strings.TrimSuffix(ref, ":"+q.Tag), q.Tag
			if err := e.json(ctx, "POST", "/images/"+url.PathEscape(q.ID)+"/tag?repo="+url.QueryEscape(repo)+"&tag="+url.QueryEscape(tag), nil, nil, true); err != nil {
				return err
			}
			j.line("已添加本地标签：" + ref + "；原标签保留")
			if q.Action == "image-tag" {
				return nil
			}
			body, err := http.NewRequestWithContext(ctx, "POST", "http://docker/"+e.apiVersion+"/images/"+url.PathEscape(repo)+"/push?tag="+url.QueryEscape(tag), nil)
			if err != nil {
				return err
			}
			auth, _ := json.Marshal(map[string]string{"username": reg.Username, "password": reg.Password, "serveraddress": reg.Server})
			body.Header.Set("X-Registry-Auth", base64.URLEncoding.EncodeToString(auth))
			clear(auth)
			res, err := e.streamingClient().Do(body)
			if err != nil {
				return err
			}
			defer res.Body.Close()
			if res.StatusCode >= 300 {
				return fmt.Errorf("镜像推送失败（HTTP %d），请检查目标路径和写入权限", res.StatusCode)
			}
			return dockerProgress(res.Body, j)
		})
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	fail(w, errors.New("未知仓库操作"))
}

var dockerRegistryChallengeRE = regexp.MustCompile(`([a-zA-Z_]+)="([^"]*)"`)

func dockerRegistryJSON(ctx context.Context, e *dockerEngine, reg dockerRegistry, route string) ([]byte, error) {
	scheme, host := "https", reg.Server
	if reg.HTTP {
		scheme = "http"
	}
	if host == "docker.io" {
		host = "registry-1.docker.io"
	}
	origin := scheme + "://" + host
	transport := &http.Transport{Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 15 * time.Second, TLSHandshakeTimeout: 10 * time.Second}
	if e.ssh != nil {
		transport.Proxy = nil
		transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
			type result struct {
				conn net.Conn
				err  error
			}
			ch := make(chan result)
			go func() {
				conn, err := e.ssh.Dial(network, address)
				select {
				case ch <- result{conn, err}:
				case <-ctx.Done():
					if conn != nil {
						conn.Close()
					}
				}
			}()
			select {
			case v := <-ch:
				return v.conn, v.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return errors.New("仓库请求不跟随跨地址跳转")
	}}
	get := func(address, token string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
		if err != nil {
			return nil, err
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		} else if reg.Username != "" || reg.Password != "" {
			req.SetBasicAuth(reg.Username, reg.Password)
		}
		return client.Do(req)
	}
	response, err := get(origin+route, "")
	if err != nil {
		return nil, errors.New("无法连接镜像仓库，请检查地址、证书与 Docker 主机网络")
	}
	if response.StatusCode == 401 {
		challenge := response.Header.Get("WWW-Authenticate")
		response.Body.Close()
		if !strings.HasPrefix(strings.ToLower(challenge), "bearer ") || len(challenge) > 8192 {
			return nil, errors.New("仓库需要登录，请检查用户名与 Token")
		}
		params := map[string]string{}
		for _, part := range dockerRegistryChallengeRE.FindAllStringSubmatch(challenge, -1) {
			params[strings.ToLower(part[1])] = part[2]
		}
		realm, err := url.Parse(params["realm"])
		if err != nil || realm.Scheme != "https" || realm.User != nil || (realm.Host != host && !(reg.Server == "docker.io" && realm.Host == "auth.docker.io")) {
			return nil, errors.New("仓库要求不同认证地址，已阻止自动发送凭据；可直接填写完整镜像名，由 Docker 拉取")
		}
		query := realm.Query()
		for _, key := range []string{"service", "scope"} {
			if params[key] != "" {
				query.Set(key, params[key])
			}
		}
		realm.RawQuery = query.Encode()
		tokenRes, err := get(realm.String(), "")
		if err != nil {
			return nil, errors.New("获取仓库访问凭证失败")
		}
		data, err := io.ReadAll(io.LimitReader(tokenRes.Body, 1024*1024))
		tokenRes.Body.Close()
		if err != nil || tokenRes.StatusCode != 200 {
			return nil, errors.New("仓库认证失败，请检查登录信息和权限")
		}
		var token struct {
			Token       string `json:"token"`
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(data, &token) != nil {
			return nil, errors.New("仓库认证响应无效")
		}
		if token.Token == "" {
			token.Token = token.AccessToken
		}
		if token.Token == "" || len(token.Token) > 64*1024 {
			return nil, errors.New("仓库未提供有效访问凭证")
		}
		response, err = get(origin+route, token.Token)
		if err != nil {
			return nil, err
		}
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		return nil, fmt.Errorf("仓库不允许浏览此列表（HTTP %d）。部分云仓库不开放目录，请填写已知的镜像路径查看标签或直接拉取", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 4*1024*1024+1))
	if err != nil {
		return nil, err
	}
	if len(data) > 4*1024*1024 {
		return nil, errors.New("仓库返回内容过大，请缩小范围")
	}
	return data, nil
}
