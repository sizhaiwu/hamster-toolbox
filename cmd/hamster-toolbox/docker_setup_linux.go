//go:build linux

package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func dockerPlatformArch() string       { return runtime.GOARCH }
func dockerPlatformRoot() bool         { return os.Geteuid() == 0 }
func dockerPlatformCLIPaths() []string { return []string{"/usr/bin/docker", "/usr/local/bin/docker"} }
func dockerPlatformInstalled() bool {
	for _, p := range []string{"/usr/bin/dockerd", "/usr/local/bin/dockerd", "/var/run/docker.sock"} {
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}
func dockerPlatformRequirements(p *dockerSetupInfo) {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		p.CanInstall = false
		p.Notice = "当前环境未运行 systemd，不自动安装系统级 Docker；容器、WSL 或其他初始化系统请参考官方安装说明。"
	}
	if os.Geteuid() != 0 {
		if _, err := exec.LookPath("pkexec"); err != nil || os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
			p.CanInstall = false
			p.Notice = "当前账户没有可用的图形管理员授权。可在本机以 root 运行工具箱完成安装，或按官方说明安装后返回检测。系统密码不通过网页收集。"
		}
	}
}

func dockerPlatformInstall(ctx context.Context, p dockerSetupInfo, installer, dir string, allowGroup bool, j *dockerJob) error {
	release, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return err
	}
	values := dockerOSRelease(string(release))
	p.Version = values["VERSION_CODENAME"]
	name := ""
	if allowGroup && !dockerPlatformRoot() {
		name, err = dockerInstallUser()
		if err != nil {
			return err
		}
	} else {
		allowGroup = false
	}
	script, err := dockerLinuxInstallScript(p, allowGroup, name)
	if err != nil {
		return err
	}
	filename := filepath.Join(dir, "install-docker.sh")
	if err = os.WriteFile(filename, []byte(script), 0600); err != nil {
		return err
	}
	if dockerPlatformRoot() {
		err = dockerSetupRun(ctx, j, "/bin/sh", filename)
	} else {
		err = dockerSetupRun(ctx, j, "pkexec", "/bin/sh", filename)
	}
	if err != nil {
		return errors.New("Docker 安装未完成。请查看日志检查系统授权、发行版支持、冲突软件或网络；现有容器软件不会自动删除")
	}
	if !dockerPlatformRoot() {
		if allowGroup {
			j.line("账户已加入 Docker 用户组，请注销并重新登录系统后再启动工具箱；仅刷新网页不会更新用户组")
		} else {
			j.line("安装完成；当前非 root 账户尚需 Docker 访问权限，请按官方 Linux 安装后步骤配置")
		}
	}
	return nil
}
func dockerPlatformStart(ctx context.Context, j *dockerJob) error {
	// Respect a selected per-user engine instead of starting an unrelated system daemon.
	probe, stop := context.WithTimeout(ctx, 5*time.Second)
	endpoint, _ := dockerDefaultEndpoint(probe)
	stop()
	if strings.HasSuffix(endpoint, "/.docker/desktop/docker.sock") {
		j.line("启动当前账户的 Docker Desktop 服务")
		return dockerSetupRun(ctx, j, "systemctl", "--user", "start", "docker-desktop")
	}
	if strings.HasPrefix(endpoint, "unix:///run/user/") {
		j.line("启动当前账户的 Rootless Docker 服务")
		return dockerSetupRun(ctx, j, "systemctl", "--user", "start", "docker")
	}
	j.line("启动 Docker 系统服务（不会修改已安装环境的开机启动设置）")
	if dockerPlatformRoot() {
		return dockerSetupRun(ctx, j, "systemctl", "start", "docker")
	}
	if strings.TrimSpace(os.Getenv("DISPLAY"))+strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) == "" {
		return errors.New("启动系统服务需要本机管理员授权，请在本机运行 sudo systemctl start docker，再返回检测")
	}
	return dockerSetupRun(ctx, j, "pkexec", "systemctl", "start", "docker")
}

func dockerPlatformPrepare(ctx context.Context, p dockerSetupInfo, j *dockerJob) error { return nil }
