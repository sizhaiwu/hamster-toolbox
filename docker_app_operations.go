package main

import (
	"strings"
	"time"
)

type dockerAppOperation struct {
	ID, Status, State, Label, Phase, Error string
	Started                                time.Time
}

func (m *dockerManager) appOperation(owner string, p dockerProject, total int) *dockerAppOperation {
	m.mu.Lock()
	defer m.mu.Unlock()
	var latest *dockerJob
	var summary dockerJobInfo
	for _, job := range m.jobs {
		if job.HostID != p.HostID || (!containsString(job.resources, "compose:"+p.ID) && !containsString(job.resources, "compose-name:"+p.Name)) {
			continue
		}
		value := job.summary()
		if latest == nil || (value.Status == "running" && summary.Status != "running") || (value.Status == summary.Status && value.Started.After(summary.Started)) || (value.Status != "running" && summary.Status != "running" && value.Started.After(summary.Started)) {
			latest, summary = job, value
		}
	}
	if latest == nil {
		return nil
	}
	op := &dockerAppOperation{Status: summary.Status, Started: summary.Started, State: "processing", Label: "正在处理", Phase: "正在执行应用任务"}
	switch {
	case strings.HasPrefix(summary.Name, "安装应用"), strings.HasPrefix(summary.Name, "部署应用"), strings.HasPrefix(summary.Name, "compose-up"):
		op.State, op.Label, op.Phase = "deploying", "正在部署", "正在检查配置并部署容器"
		if total == 0 || strings.HasPrefix(summary.Name, "安装应用") || strings.HasPrefix(summary.Name, "部署应用") {
			op.State, op.Label = "installing", "正在安装"
		}
	case strings.HasPrefix(summary.Name, "更新应用"), strings.HasPrefix(summary.Name, "compose-pull"):
		op.State, op.Label, op.Phase = "updating", "正在更新", "正在下载镜像并更新应用"
	case strings.HasPrefix(summary.Name, "compose-stop"):
		op.State, op.Label = "stopping", "正在停止"
	case strings.HasPrefix(summary.Name, "卸载应用"):
		op.State, op.Label, op.Phase = "uninstalling", "正在卸载", "正在移除应用容器；完成后移除应用配置，保留数据"
	case strings.HasPrefix(summary.Name, "compose-down"):
		op.State, op.Label = "removing", "正在移除"
	case strings.HasPrefix(summary.Name, "compose-restart"):
		op.State, op.Label = "restarting", "正在重启"
	case strings.HasPrefix(summary.Name, "compose-start"):
		op.State, op.Label = "starting", "正在启动"
	}
	// Other sessions can see that the project is busy, but not its task ID,
	// errors, logs, or cancellation capability.
	if latest.Owner != owner {
		op.Phase = "任务由其他会话发起，请等待完成后刷新"
		return op
	}
	op.ID, op.Error = summary.ID, summary.Error
	if summary.Status == "running" {
		latest.mu.Lock()
		defer latest.mu.Unlock()
		for i := len(latest.Logs) - 1; i >= max(0, len(latest.Logs)-12); i-- {
			line := strings.ToLower(latest.Logs[i])
			switch {
			case strings.Contains(line, "starting"), strings.Contains(line, "started"):
				op.Phase = "正在启动应用容器"
			case strings.Contains(line, "creating"), strings.Contains(line, "created"):
				op.Phase = "正在创建容器和数据存储"
			case strings.Contains(line, "pulling"), strings.Contains(line, "download"), strings.Contains(line, "pull complete"), strings.Contains(line, "extracting"):
				op.Phase = "正在下载和解压镜像"
			default:
				continue
			}
			break
		}
	}
	return op
}
