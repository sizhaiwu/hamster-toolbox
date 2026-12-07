package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type dockerRestartPolicy struct {
	Name              string
	MaximumRetryCount int
}
type dockerContainerHostConfig struct {
	Memory, MemorySwap, MemoryReservation, NanoCpus, CpuQuota, CpuPeriod int64
	RestartPolicy                                                        dockerRestartPolicy
	AutoRemove                                                           bool
	NetworkMode                                                          string
	Privileged, ReadonlyRootfs                                           bool
	LogConfig                                                            struct{ Type string }
}
type dockerContainerInspection struct {
	ID, Name, Created, Image, Platform, Path string
	Args                                     []string
	RestartCount                             int
	State                                    struct {
		Status, Error, StartedAt, FinishedAt string
		ExitCode                             int
		OOMKilled                            bool
		Health                               *struct {
			Status        string
			FailingStreak int
		}
	}
	Config struct {
		Labels                            map[string]string
		Image, Hostname, User, WorkingDir string
		Cmd, Entrypoint                   []string
		ExposedPorts                      map[string]any
	}
	Mounts []struct {
		Type, Name, Source, Destination, Driver, Mode, Propagation string
		RW                                                         bool
	}
	HostConfig      dockerContainerHostConfig
	NetworkSettings struct {
		Ports    map[string][]struct{ HostIP, HostPort string }
		Networks map[string]struct {
			NetworkID, IPAddress, GlobalIPv6Address, Gateway, MacAddress string
			Aliases                                                      []string
		}
	}
}
type dockerContainerUpdate struct {
	Version                                string
	ChangeMemory, ChangeCPU, ChangeRestart bool
	MemoryMB                               int64
	CPUs                                   float64
	Restart                                string
	RetryCount                             int
}

func dockerContainerConfigVersion(config dockerContainerHostConfig) string {
	b, _ := json.Marshal(config)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
func dockerContainerUpdateBody(os string, current dockerContainerHostConfig, q dockerContainerUpdate) (map[string]any, error) {
	if os != "linux" {
		return nil, errors.New("Docker 不支持 Windows 容器动态更新，请在原配置中调整后重新创建容器")
	}
	if q.Version != dockerContainerConfigVersion(current) {
		return nil, errors.New("容器设置已被修改，请重新读取后再保存")
	}
	body := map[string]any{}
	if q.ChangeMemory {
		if q.MemoryMB < 6 || q.MemoryMB > 1024*1024 {
			return nil, errors.New("内存上限需要为 6–1048576 MB；不勾选表示保留当前值")
		}
		memory := q.MemoryMB * 1024 * 1024
		if current.MemoryReservation > memory {
			return nil, errors.New("新上限低于现有预留内存，请先在 Compose 中调整预留值")
		}
		body["Memory"] = memory
		if current.MemorySwap > 0 {
			extra := max(int64(0), current.MemorySwap-current.Memory)
			body["MemorySwap"] = memory + extra
		}
	}
	if q.ChangeCPU {
		if q.CPUs <= 0 || q.CPUs > 1024 {
			return nil, errors.New("CPU 核数需要大于 0 且不超过 1024；不勾选表示保留当前值")
		}
		if current.CpuQuota > 0 || current.CpuPeriod > 0 {
			return nil, errors.New("容器已有自定义 CPU quota/period，请在原 Compose 中调整")
		}
		body["NanoCpus"] = int64(q.CPUs * 1e9)
	}
	if q.ChangeRestart {
		if q.Restart != "no" && q.Restart != "always" && q.Restart != "unless-stopped" && q.Restart != "on-failure" {
			return nil, errors.New("重启策略无效")
		}
		if current.AutoRemove && q.Restart != "no" {
			return nil, errors.New("自动删除容器不能设置自动重启策略")
		}
		if q.RetryCount < 0 || q.RetryCount > 10000 {
			return nil, errors.New("最大重试次数需要为 0–10000")
		}
		retry := 0
		if q.Restart == "on-failure" {
			retry = q.RetryCount
		}
		body["RestartPolicy"] = dockerRestartPolicy{Name: q.Restart, MaximumRetryCount: retry}
	}
	if len(body) == 0 {
		return nil, errors.New("请至少勾选一个需要更新的设置")
	}
	return body, nil
}
func (m *dockerManager) containerAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	if err := dockerResourceID(q.ID); err != nil {
		fail(w, err)
		return
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	var current dockerContainerInspection
	if err = e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &current, true); err != nil {
		fail(w, dockerContainerFailure(err))
		return
	}
	if q.Action == "container-settings" {
		projectID := ""
		m.mu.Lock()
		for _, p := range m.store.Projects {
			if p.HostID == q.HostID && p.Name == current.Config.Labels["com.docker.compose.project"] {
				projectID = p.ID
			}
		}
		m.mu.Unlock()
		send(w, map[string]any{"ID": current.ID, "Name": current.Name, "Created": current.Created, "Image": current.Config.Image, "ImageID": current.Image, "Platform": current.Platform, "Command": current.Config.Cmd, "Entrypoint": current.Config.Entrypoint, "User": current.Config.User, "WorkingDir": current.Config.WorkingDir, "Hostname": current.Config.Hostname, "Labels": current.Config.Labels, "Mounts": current.Mounts, "Ports": current.NetworkSettings.Ports, "ExposedPorts": current.Config.ExposedPorts, "State": current.State, "RestartCount": current.RestartCount, "Config": current.HostConfig, "Version": dockerContainerConfigVersion(current.HostConfig), "Project": current.Config.Labels["com.docker.compose.project"], "ProjectID": projectID, "Networks": current.NetworkSettings.Networks, "Supported": e.os == "linux"})
		return
	}
	if q.Action == "container-commit" {
		q.Repository = strings.TrimPrefix(strings.TrimSpace(q.Repository), "docker.io/")
		q.Tag = strings.TrimSpace(q.Tag)
		ref, err := dockerRegistryReference(dockerHubRegistry(), q.Repository, q.Tag, false)
		if err != nil {
			fail(w, err)
			return
		}
		if q.Confirm != ref {
			fail(w, errors.New("请输入完整镜像名称与标签确认；镜像包含容器可写层和配置，不包含挂载卷数据"))
			return
		}
		if status := current.State.Status; status != "running" && status != "paused" && status != "exited" {
			fail(w, errors.New("当前容器状态不适合创建镜像，请先刷新状态；删除中或异常容器请先排查"))
			return
		}
		resources := []string{"container:" + q.ID, "image:" + ref}
		if project := current.Config.Labels["com.docker.compose.project"]; project != "" {
			resources = append(resources, "compose-name:"+project)
		}
		job, err := m.startEngineJob(owner, e, "创建镜像 · "+current.Name, resources, func(ctx context.Context, j *dockerJob) error {
			var old any
			if err := e.json(ctx, "GET", "/images/"+url.PathEscape(ref)+"/json", nil, &old, true); err == nil {
				return errors.New("同名镜像标签已存在，请选择新标签，避免覆盖原镜像引用")
			} else {
				var api *dockerAPIError
				if !errors.As(err, &api) || api.Status != 404 {
					return err
				}
			}
			j.line("正在创建本地镜像；Docker 默认短暂暂停容器以提高一致性，不保存挂载卷数据")
			var result struct{ ID string }
			route := "/commit?container=" + url.QueryEscape(q.ID) + "&repo=" + url.QueryEscape(q.Repository) + "&tag=" + url.QueryEscape(q.Tag) + "&pause=true"
			if err := e.json(ctx, "POST", route, nil, &result, true); err != nil {
				return dockerContainerFailure(err)
			}
			j.line("已创建本地镜像：" + ref + " · " + result.ID + "；可在本地镜像中查看或导出")
			return nil
		})
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	resources := []string{"container:" + q.ID}
	if project := current.Config.Labels["com.docker.compose.project"]; project != "" {
		resources = append(resources, "compose-name:"+project)
	}
	var body map[string]any
	if q.Action == "container-update" {
		if q.Confirm != "更新容器设置" {
			fail(w, errors.New("请确认更新容器设置"))
			return
		}
		if body, err = dockerContainerUpdateBody(e.os, current.HostConfig, q.Update); err != nil {
			fail(w, err)
			return
		}
	} else {
		if err = dockerResourceID(q.NetworkID); err != nil {
			fail(w, err)
			return
		}
		var network struct{ Name, Driver string }
		if err = e.json(ctx, "GET", "/networks/"+q.NetworkID, nil, &network, true); err != nil {
			fail(w, err)
			return
		}
		if network.Driver == "host" || network.Driver == "null" {
			fail(w, errors.New("host / none 网络请在原容器配置中修改"))
			return
		}
		if q.Action == "network-detach" && q.Confirm != network.Name {
			fail(w, errors.New("请输入网络名称确认断开，容器可能失去与其他服务的连接"))
			return
		}
		if q.Action == "network-attach" {
			if len(q.Aliases) > 16 {
				fail(w, errors.New("网络别名最多 16 个"))
				return
			}
			for _, alias := range q.Aliases {
				if len(alias) > 100 || !dockerNameRE.MatchString(alias) {
					fail(w, errors.New("网络别名使用字母、数字、点、短横线或下划线"))
					return
				}
			}
			body = map[string]any{"Container": q.ID, "EndpointConfig": map[string]any{"Aliases": q.Aliases}}
		} else {
			body = map[string]any{"Container": q.ID, "Force": false}
		}
		resources = append(resources, "network:"+q.NetworkID)
	}
	job, err := m.startEngineJob(owner, e, q.Action+" · "+current.Name, resources, func(ctx context.Context, j *dockerJob) error {
		if q.Action == "container-update" {
			var latest dockerContainerInspection
			if err := e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &latest, true); err != nil {
				return err
			}
			if _, err := dockerContainerUpdateBody(e.os, latest.HostConfig, q.Update); err != nil {
				return err
			}
			var response struct{ Warnings []string }
			if err := e.json(ctx, "POST", "/containers/"+q.ID+"/update", body, &response, true); err != nil {
				return err
			}
			for _, warning := range response.Warnings {
				j.line(warning)
			}
			j.line("已更新容器设置；Compose 重建时会按项目配置覆盖，请同步修改项目配置")
			return nil
		}
		action := "connect"
		if q.Action == "network-detach" {
			action = "disconnect"
		}
		if err := e.json(ctx, "POST", fmt.Sprintf("/networks/%s/%s", q.NetworkID, action), body, nil, true); err != nil {
			return err
		}
		j.line("网络操作完成；可在容器网络设置中刷新查看")
		return nil
	})
	if err != nil {
		fail(w, err)
		return
	}
	send(w, job)
}
