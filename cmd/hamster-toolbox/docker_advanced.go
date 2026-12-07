package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"path"
	"strconv"
	"strings"
	"time"
)

func dockerLogRange(since, until string) error {
	var start, end time.Time
	var err error
	if since != "" {
		start, err = time.Parse(time.RFC3339, since)
		if err != nil {
			return errors.New("日志开始时间无效")
		}
	}
	if until != "" {
		end, err = time.Parse(time.RFC3339, until)
		if err != nil {
			return errors.New("日志结束时间无效")
		}
	}
	if !start.IsZero() && !end.IsZero() && !end.After(start) {
		return errors.New("结束时间需要晚于开始时间")
	}
	return nil
}
func dockerLogTimeQuery(since, until string) (url.Values, error) {
	if err := dockerLogRange(since, until); err != nil {
		return nil, err
	}
	query := url.Values{}
	for key, value := range map[string]string{"since": since, "until": until} {
		if value == "" {
			continue
		}
		stamp, _ := time.Parse(time.RFC3339Nano, value)
		query.Set(key, strconv.FormatInt(stamp.Unix(), 10))
	}
	return query, nil
}

func dockerBuildContext(q dockerRequest) ([]byte, error) {
	if len(q.Dockerfile) == 0 || len(q.Dockerfile) > 256<<10 || len(q.Files) > 100 {
		return nil, errors.New("Dockerfile 不能为空，最多 256 KB；附加文本文件最多 100 个")
	}
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	files := map[string]string{"Dockerfile": q.Dockerfile}
	total := len(q.Dockerfile)
	for name, value := range q.Files {
		if name == "Dockerfile" || name == "" || path.Clean(name) != name || strings.HasPrefix(name, "/") || strings.ContainsAny(name, "\\:\x00") || name == ".." || strings.HasPrefix(name, "../") {
			return nil, errors.New("构建文件名需要是安全的相对路径，不能覆盖 Dockerfile")
		}
		total += len(value)
		if total > 1<<20 {
			return nil, errors.New("构建上下文文本总计最多 1 MB")
		}
		files[name] = value
	}
	for name, value := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Size: int64(len(value)), Mode: 0600}); err != nil {
			return nil, err
		}
		if _, err := io.WriteString(tw, value); err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}
func (e *dockerEngine) buildText(ctx context.Context, ref string, data []byte, j *dockerJob) error {
	args := []string{"build", "--tag", ref, "-"}
	out := &dockerJobWriter{job: j}
	if e.ssh == nil {
		program, err := dockerProgram()
		if err != nil {
			return err
		}
		cmd := exec.CommandContext(ctx, program, args...)
		prepareDockerCommand(cmd)
		cmd.Env = dockerCLIEnvironmentForProgram(e.endpoint, program)
		cmd.Stdin = bytes.NewReader(data)
		cmd.Stdout = out
		cmd.Stderr = out
		cmd.WaitDelay = 3 * time.Second
		return cmd.Run()
	}
	session, err := e.ssh.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	stop := context.AfterFunc(ctx, func() { session.Close() })
	defer stop()
	session.Stdin = bytes.NewReader(data)
	session.Stdout = out
	session.Stderr = out
	if e.endpoint != "" {
		args = append([]string{"--host", e.endpoint}, args...)
	}
	return session.Run(dockerRemoteCommand(args))
}
func dockerRawVersion(raw map[string]any) string {
	ns, _ := raw["NetworkSettings"].(map[string]any)
	data, _ := json.Marshal([]any{raw["Config"], raw["HostConfig"], raw["Mounts"], ns["Networks"]})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
func (m *dockerManager) advancedAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	if q.Action == "mount-backup" || q.Action == "backups-list" || q.Action == "backup-restore" {
		m.backupAPI(w, r, owner, e, q)
		return
	}
	if q.Action == "image-build" {
		ref, err := dockerRegistryReference(dockerHubRegistry(), strings.TrimPrefix(strings.TrimSpace(q.Repository), "docker.io/"), strings.TrimSpace(q.Tag), false)
		if err != nil {
			fail(w, err)
			return
		}
		if q.Confirm != ref {
			fail(w, errors.New("请输入完整镜像名称与标签确认构建"))
			return
		}
		data, err := dockerBuildContext(q)
		if err != nil {
			fail(w, err)
			return
		}
		job, err := m.startEngineJob(owner, e, "构建镜像 · "+ref, []string{"image:" + ref}, func(ctx context.Context, j *dockerJob) error {
			defer clear(data)
			var existing any
			if err := e.json(ctx, "GET", "/images/"+url.PathEscape(ref)+"/json", nil, &existing, true); err == nil {
				return errors.New("镜像标签已存在，请选择新标签")
			} else {
				var api *dockerAPIError
				if !errors.As(err, &api) || api.Status != 404 {
					return err
				}
			}
			j.line("正在发送已确认的文本构建上下文；Dockerfile 中的指令将在目标 Docker 主机执行，不自动推送镜像")
			return e.buildText(ctx, ref, data, j)
		})
		if err != nil {
			clear(data)
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	if err = dockerResourceID(q.ID); err != nil {
		fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	var raw map[string]any
	if err = e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &raw, true); err != nil {
		fail(w, err)
		return
	}
	cfg, _ := raw["Config"].(map[string]any)
	host, _ := raw["HostConfig"].(map[string]any)
	networks, _ := raw["NetworkSettings"].(map[string]any)
	if cfg == nil || host == nil || networks == nil {
		fail(w, errors.New("容器配置不完整，请刷新后重试"))
		return
	}
	labels, _ := cfg["Labels"].(map[string]any)
	if labels["com.docker.compose.project"] != "" && labels["com.docker.compose.project"] != nil {
		fail(w, errors.New("Compose 容器请在原项目中编辑或升级，避免覆盖项目配置"))
		return
	}
	version := dockerRawVersion(raw)
	if q.Action == "container-edit-info" {
		send(w, map[string]any{"Version": version, "Config": cfg, "HostConfig": host, "Mounts": raw["Mounts"], "Name": raw["Name"], "State": raw["State"]})
		return
	}
	name := strings.TrimPrefix(fmt.Sprint(raw["Name"]), "/")
	if q.Confirm != name || q.ConfigVersion != version {
		fail(w, errors.New("请输入容器名称确认；配置变化时请重新读取"))
		return
	}
	state, _ := raw["State"].(map[string]any)
	running := state["Status"] == "running"
	if !running && state["Status"] != "exited" {
		fail(w, errors.New("仅可重建运行中或已停止的独立容器，请先恢复暂停的容器或排查异常"))
		return
	}
	if host["AutoRemove"] == true {
		fail(w, errors.New("自动删除容器不能保留回退副本，请按原配置新建"))
		return
	}
	body := map[string]any{}
	for k, v := range cfg {
		body[k] = v
	}
	body["HostConfig"] = host
	spec := q.Container
	spec.Name = name
	if !q.ChangeImage {
		spec.Image = fmt.Sprint(cfg["Image"])
	}
	// Reuse the normal form validator; only selected fields replace original values.
	validated, err := dockerCreateBody(spec)
	if err != nil {
		fail(w, err)
		return
	}
	vh := validated["HostConfig"].(map[string]any)
	if q.ChangeImage {
		body["Image"] = spec.Image
	}
	if q.ChangeEnv {
		body["Env"] = spec.Env
	}
	if q.ChangeCommand {
		body["Cmd"] = spec.Command
	}
	if q.ChangePorts {
		host["PortBindings"] = vh["PortBindings"]
		body["ExposedPorts"] = validated["ExposedPorts"]
	}
	if q.ChangeMounts {
		host["Mounts"] = vh["Mounts"]
		delete(host, "Binds")
		delete(body, "Volumes")
	} else { // Resolve anonymous volumes so the new container reuses the exact existing data.
		mounts := []any{}
		originalMounts, _ := raw["Mounts"].([]any)
		for _, v := range originalMounts {
			mt := v.(map[string]any)
			typ := fmt.Sprint(mt["Type"])
			if typ != "bind" && typ != "volume" {
				fail(w, errors.New("此容器含特殊挂载，请使用原配置重建"))
				return
			}
			source := mt["Source"]
			if typ == "volume" {
				source = mt["Name"]
			}
			resolved := map[string]any{"Type": typ, "Source": source, "Target": mt["Destination"], "ReadOnly": mt["RW"] == false}
			if configured, ok := host["Mounts"].([]any); ok {
				for _, item := range configured {
					if existing, ok := item.(map[string]any); ok && existing["Target"] == mt["Destination"] {
						for k, v := range existing {
							if k != "Source" {
								resolved[k] = v
							}
						}
					}
				}
			}
			if typ == "bind" && mt["Propagation"] != nil && mt["Propagation"] != "" {
				if _, ok := resolved["BindOptions"]; !ok {
					resolved["BindOptions"] = map[string]any{"Propagation": mt["Propagation"]}
				}
			}
			mounts = append(mounts, resolved)
		}
		host["Mounts"] = mounts
		delete(host, "Binds")
	}
	endpoints := map[string]any{}
	if ns, ok := networks["Networks"].(map[string]any); ok {
		for key, v := range ns {
			n := v.(map[string]any)
			ep := map[string]any{}
			for _, field := range []string{"Aliases", "IPAMConfig", "DriverOpts", "Links"} {
				if n[field] != nil {
					ep[field] = n[field]
				}
			}
			endpoints[key] = ep
		}
	}
	body["NetworkingConfig"] = map[string]any{"EndpointsConfig": endpoints}
	delete(host, "ContainerIDFile")
	if fmt.Sprint(cfg["Hostname"]) == q.ID[:12] {
		body["Hostname"] = ""
	}
	resources := []string{"container:" + q.ID, "container-name:" + name}
	job, err := m.startEngineJob(owner, e, "重建容器 · "+name, resources, func(ctx context.Context, j *dockerJob) error {
		encoded, _ := json.Marshal(body["Env"])
		var env []string
		_ = json.Unmarshal(encoded, &env)
		for _, entry := range env {
			if _, value, ok := strings.Cut(entry, "="); ok {
				j.maskSecrets(value)
			}
		}
		var latest map[string]any
		if err := e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &latest, true); err != nil {
			return err
		}
		if dockerRawVersion(latest) != q.ConfigVersion {
			return errors.New("容器配置已变化，请重新读取")
		}
		latestState, _ := latest["State"].(map[string]any)
		if latestState["Status"] != state["Status"] {
			return errors.New("容器运行状态已变化，请重新读取后确认")
		}
		if q.Force {
			if err := e.pull(ctx, fmt.Sprint(body["Image"]), dockerRequest{}, j); err != nil {
				return err
			}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		j.mu.Lock()
		j.critical = true
		j.mu.Unlock()
		defer func() { j.mu.Lock(); j.critical = false; j.mu.Unlock() }()
		safe, stop := context.WithTimeout(context.WithoutCancel(ctx), 90*time.Second)
		defer stop()
		suffix := strings.ToLower(randomID())[:10]
		temporary := name + "-new-" + suffix
		backup := name + "-backup-" + suffix
		if len(temporary) > 200 {
			return errors.New("容器名称过长，无法生成回退名称")
		}
		var created struct{ ID string }
		if err := e.json(safe, "POST", "/containers/create?name="+url.QueryEscape(temporary), body, &created, true); err != nil {
			return err
		}
		oldRenamed := false
		switched := false
		defer func() {
			if switched {
				return
			}
			cleanup, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			defer cancel()
			_ = e.json(cleanup, "POST", "/containers/"+created.ID+"/stop?t=10", nil, nil, true)
			_ = e.json(cleanup, "DELETE", "/containers/"+created.ID+"?force=true&v=false", nil, nil, true)
			if oldRenamed {
				if err := e.json(cleanup, "POST", "/containers/"+q.ID+"/rename?name="+url.QueryEscape(name), nil, nil, true); err != nil {
					j.line("自动恢复名称失败，请手动检查：" + backup + " · " + err.Error())
				}
			}
			if running {
				if err := e.json(cleanup, "POST", "/containers/"+q.ID+"/start", nil, nil, true); err != nil {
					j.line("旧容器恢复启动失败：" + err.Error())
				}
			}
			j.line("已尝试恢复旧容器；共享卷中的应用数据变更无法自动回滚，请核对状态")
		}()
		if running {
			if err := e.json(safe, "POST", "/containers/"+q.ID+"/stop?t=10", nil, nil, true); err != nil {
				return err
			}
		}
		if err := e.json(safe, "POST", "/containers/"+q.ID+"/rename?name="+url.QueryEscape(backup), nil, nil, true); err != nil {
			return err
		}
		oldRenamed = true
		if err := e.json(safe, "POST", "/containers/"+created.ID+"/rename?name="+url.QueryEscape(name), nil, nil, true); err != nil {
			return err
		}
		if running {
			if err := e.json(safe, "POST", "/containers/"+created.ID+"/start", nil, nil, true); err != nil {
				return err
			}
			j.line("正在检查新容器是否立即退出；长期健康状态仍需部署后核对")
			for attempt := 0; attempt < 10; attempt++ {
				select {
				case <-safe.Done():
					return safe.Err()
				case <-time.After(200 * time.Millisecond):
				}
				var check dockerContainerInspection
				if err := e.json(safe, "GET", "/containers/"+created.ID+"/json", nil, &check, true); err != nil {
					return err
				}
				if check.State.Status != "running" || (check.State.Health != nil && check.State.Health.Status == "unhealthy") {
					return fmt.Errorf("新容器未稳定运行（状态 %s，退出码 %d），将尝试恢复旧容器", check.State.Status, check.State.ExitCode)
				}
			}
		}
		switched = true
		j.line("已切换容器，旧容器保留为 " + backup + "（已停止），挂载数据继续复用；请验证业务与健康检查后再删除旧容器。数据迁移不能靠旧容器自动回滚。")
		return nil
	})
	if err != nil {
		fail(w, err)
	} else {
		send(w, job)
	}
}
