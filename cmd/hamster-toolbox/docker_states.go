package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

func dockerContainerFailure(err error) error {
	if err == nil {
		return nil
	}
	var api *dockerAPIError
	if !errors.As(err, &api) {
		return err
	}
	message := strings.ToLower(api.Message)
	hint := ""
	switch {
	case api.Status == 404:
		hint = "容器或关联资源已不存在，请刷新列表确认；镜像缺失时重新拉取，被自动删除的容器需要按原配置重新创建"
	case strings.Contains(message, "ports are not available"), strings.Contains(message, "port is already allocated"), strings.Contains(message, "address already in use"):
		hint = "宿主机端口无法绑定，请更换端口。应用/Compose 项目可修改配置后重新部署；手动创建的容器需按原参数重建并保留数据挂载"
	case strings.Contains(message, "paused"):
		hint = "容器处于暂停状态，请先点击“恢复”，再执行此操作"
	case strings.Contains(message, "not running"):
		hint = "容器未运行，请先启动；启动失败时查看处理建议和日志"
	case strings.Contains(message, "restarting"):
		hint = "容器正在反复重启，请查看日志、重启策略及资源限制；可先停止后修复配置"
	case strings.Contains(message, "removal"), strings.Contains(message, "removing"):
		hint = "容器正在删除，请等待完成后刷新列表"
	case strings.Contains(message, "no space left"):
		hint = "Docker 存储空间不足，请先检查磁盘空间并清理确认无用的镜像；不要直接删除数据卷"
	case strings.Contains(message, "permission denied"), api.Status == 403:
		hint = "操作被拒绝，请检查 Docker 权限以及挂载目录的访问权限"
	case api.Status == 409:
		hint = "容器状态或名称发生冲突，请刷新状态并查看处理建议；重名时请选择其他名称"
	}
	if hint == "" {
		return err
	}
	return fmt.Errorf("%s：%w", hint, err)
}

type dockerStateSummary struct{ State, Status string }

var dockerExitFailureRE = regexp.MustCompile(`Exited \([1-9][0-9]*\)`)

// Summarize only containers actually reported by the daemon; a running process
// does not prove that the application's business endpoints are ready.
func dockerAppState(states []dockerStateSummary) string {
	if len(states) == 0 {
		return "not-created"
	}
	counts := map[string]int{}
	for _, c := range states {
		counts[c.State]++
		if c.State == "running" && strings.Contains(c.Status, "(unhealthy)") {
			counts["unhealthy"]++
		}
		if c.State == "running" && strings.Contains(c.Status, "(health: starting)") {
			counts["starting"]++
		}
		if c.State == "exited" && dockerExitFailureRE.MatchString(c.Status) {
			counts["failed"]++
		}
		if !containsString([]string{"running", "paused", "restarting", "created", "exited", "dead", "removing"}, c.State) {
			counts["unknown"]++
		}
	}
	for _, key := range []string{"removing", "dead", "restarting", "unhealthy", "failed", "starting", "unknown"} {
		if counts[key] > 0 {
			return key
		}
	}
	for _, key := range []string{"running", "paused", "created"} {
		if counts[key] == len(states) {
			return key
		}
	}
	if counts["running"] > 0 || counts["paused"] > 0 {
		return "partial"
	}
	return "stopped"
}
