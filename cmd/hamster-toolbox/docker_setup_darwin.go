//go:build darwin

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

func dockerPlatformArch() string {
	if runtime.GOARCH == "amd64" {
		ctx, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		if out, err := exec.CommandContext(ctx, "/usr/sbin/sysctl", "-in", "sysctl.proc_translated").Output(); err == nil && strings.TrimSpace(string(out)) == "1" {
			return "arm64"
		}
	}
	return runtime.GOARCH
}
func dockerPlatformRoot() bool { return os.Geteuid() == 0 }
func dockerPlatformCLIPaths() []string {
	home, _ := os.UserHomeDir()
	return []string{"/Applications/Docker.app/Contents/Resources/bin/docker", filepath.Join(home, "Applications/Docker.app/Contents/Resources/bin/docker"), "/usr/local/bin/docker", "/opt/homebrew/bin/docker"}
}
func dockerPlatformInstalled() bool {
	_, err := os.Stat("/Applications/Docker.app")
	if err == nil {
		return true
	}
	home, _ := os.UserHomeDir()
	_, err = os.Stat(filepath.Join(home, "Applications/Docker.app"))
	return err == nil
}
func dockerPlatformRequirements(p *dockerSetupInfo) {}
func dockerPlatformInstall(ctx context.Context, p dockerSetupInfo, installer, dir string, allowGroup bool, j *dockerJob) error {
	if err := dockerSetupRun(ctx, j, "/usr/bin/hdiutil", "verify", installer); err != nil {
		return errors.New("Docker 磁盘映像校验失败，请重新下载")
	}
	mount := filepath.Join(dir, "mounted")
	if err := os.Mkdir(mount, 0700); err != nil {
		return err
	}
	if err := dockerSetupRun(ctx, j, "/usr/bin/hdiutil", "attach", installer, "-nobrowse", "-readonly", "-mountpoint", mount); err != nil {
		return err
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		_ = exec.CommandContext(cleanup, "/usr/bin/hdiutil", "detach", mount).Run()
	}()
	app := filepath.Join(mount, "Docker.app")
	if err := dockerSetupRun(ctx, j, "/usr/bin/codesign", "--verify", "--deep", "--strict", app); err != nil {
		return errors.New("Docker 应用签名验证失败，已停止安装")
	}
	command := dockerQuote(filepath.Join(app, "Contents/MacOS/install"))
	// Pass the shell command as argv, never interpolate paths into AppleScript source.
	script := "on run argv\n do shell script (item 1 of argv) with administrator privileges\nend run"
	j.line("请在 macOS 系统授权窗口完成安装确认，不需要在网页输入系统密码")
	if err := dockerSetupRun(ctx, j, "/usr/bin/osascript", "-e", script, command); err != nil {
		return errors.New("macOS 安装未完成或授权已取消，请查看系统安装提示后重试")
	}
	return nil
}
func dockerPlatformStart(ctx context.Context, j *dockerJob) error {
	j.line("打开 Docker Desktop；首次启动请在其窗口确认条款")
	app := "/Applications/Docker.app"
	if _, err := os.Stat(app); err != nil {
		home, _ := os.UserHomeDir()
		app = filepath.Join(home, "Applications/Docker.app")
	}
	return dockerSetupRun(ctx, j, "/usr/bin/open", app)
}

func dockerPlatformPrepare(ctx context.Context, p dockerSetupInfo, j *dockerJob) error { return nil }
