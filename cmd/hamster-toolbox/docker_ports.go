package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

// Probe the publishing host, never the client's host for an SSH engine. This
// detects Windows exclusions as well as listeners outside Docker. Availability
// remains a point-in-time check; Docker performs the authoritative bind later.
func (e *dockerEngine) checkLocalPorts(ctx context.Context, ports []dockerPort) error {
	if e.ssh != nil || e.host.Kind == "ssh" {
		return nil
	}
	probe := e.portProbe
	if probe == nil {
		probe = dockerProbePort
	}
	for _, p := range ports {
		if err := ctx.Err(); err != nil {
			return err
		}
		bind, protocol := p.HostIP, p.Protocol
		if bind == "" {
			bind = "127.0.0.1"
		}
		if protocol == "" {
			protocol = "tcp"
		}
		port, err := strconv.Atoi(p.HostPort)
		if err != nil || port < 1 || port > 65535 {
			return fmt.Errorf("宿主机端口需为 1–65535")
		}
		if err = probe(ctx, protocol, net.JoinHostPort(bind, p.HostPort)); err == nil {
			continue
		}
		// On Unix, the desktop user's inability to bind a privileged port does
		// not imply that the Docker daemon/helper cannot publish it.
		if runtime.GOOS != "windows" && (errors.Is(err, syscall.EACCES) || errors.Is(err, syscall.EPERM)) {
			continue
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		message := fmt.Sprintf("本机端口 %s/%s 无法绑定，可能已被占用、被系统保留，或绑定地址不可用。请更换宿主机端口或检查绑定地址", net.JoinHostPort(bind, p.HostPort), strings.ToUpper(protocol))
		// Prefer a nearby alternative outside the Windows block that commonly
		// contains the selected port. Suggest only; never silently change a port.
		for i := 0; i < 12; i++ {
			candidate := (port+9999+i)%65535 + 1
			if candidate < 1024 {
				continue
			}
			if probe(ctx, protocol, net.JoinHostPort(bind, strconv.Itoa(candidate))) == nil {
				message += fmt.Sprintf("；可尝试 %d（当前检测可用，实际部署时仍可能变化）", candidate)
				break
			}
		}
		return fmt.Errorf("%s", message)
	}
	return nil
}

func dockerProbePort(ctx context.Context, protocol, address string) error {
	var config net.ListenConfig
	if protocol == "udp" {
		listener, err := config.ListenPacket(ctx, "udp", address)
		if err == nil {
			return listener.Close()
		}
		return err
	}
	listener, err := config.Listen(ctx, "tcp", address)
	if err == nil {
		return listener.Close()
	}
	return err
}

func dockerComposeFailure(err error, logs []string) error {
	if err == nil {
		return nil
	}
	for i := len(logs) - 1; i >= 0; i-- {
		line := strings.ToLower(logs[i])
		if strings.Contains(line, "ports are not available") || strings.Contains(line, "port is already allocated") || strings.Contains(line, "address already in use") {
			return fmt.Errorf("宿主机端口绑定失败：端口可能已被占用或被系统保留。请到“已安装应用 → 配置”更换 published 宿主机端口，保存后点击“部署 / 重试”；不要修改容器内部 target 端口。原配置和数据卷保留：%w", err)
		}
		var hint string
		switch {
		case strings.Contains(line, "unauthorized"), strings.Contains(line, "authentication required"), strings.Contains(line, "pull access denied"):
			hint = "镜像仓库拒绝访问：请核对完整镜像名称，并在“镜像仓库”保存有访问权限的账号，再在默认设置中选择 Compose 使用的登录"
		case strings.Contains(line, "manifest unknown"), strings.Contains(line, "no matching manifest"):
			hint = "镜像标签不存在或不支持目标主机的系统与架构：请选择可用版本并核对镜像说明"
		case strings.Contains(line, "no space left on device"):
			hint = "Docker 主机存储空间不足：请检查 Docker 数据盘空间，清理确认无用的镜像后重试，不要删除业务数据卷"
		case strings.Contains(line, "permission denied"):
			hint = "权限不足：请检查 Docker 访问权限及主机挂载目录的读写权限"
		case strings.Contains(line, "bind source path does not exist"):
			hint = "挂载来源目录不存在：请在 Docker 所在主机创建或更正目录；远程主机不能使用本机的目录路径"
		case strings.Contains(line, "i/o timeout"), strings.Contains(line, "no such host"), strings.Contains(line, "tls handshake timeout"):
			hint = "镜像下载网络或域名解析失败：请检查 Docker 主机的网络、DNS、代理和可信镜像加速设置后重试"
		}
		if hint != "" {
			return fmt.Errorf("%s；请查看任务日志确认已完成的步骤：%w", hint, err)
		}
	}
	return err
}
