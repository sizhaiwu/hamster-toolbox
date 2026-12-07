//go:build windows

package main

import (
	"context"
	"errors"
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func dockerPlatformArch() string {
	if strings.EqualFold(os.Getenv("PROCESSOR_ARCHITEW6432"), "ARM64") || strings.EqualFold(os.Getenv("PROCESSOR_ARCHITECTURE"), "ARM64") {
		return "arm64"
	}
	return runtime.GOARCH
}
func dockerPlatformRoot() bool { return windows.GetCurrentProcessToken().IsElevated() }
func dockerPlatformCLIPaths() []string {
	var out []string
	for _, root := range dockerWindowsDesktopRoots() {
		out = append(out, filepath.Join(root, "resources", "bin", "docker.exe"))
	}
	return out
}
func dockerWindowsDesktopRoots() []string {
	var out []string
	if base := os.Getenv("LOCALAPPDATA"); base != "" {
		out = append(out, filepath.Join(base, "Programs", "DockerDesktop"))
	}
	if base := os.Getenv("ProgramFiles"); base != "" {
		out = append(out, filepath.Join(base, "Docker", "Docker"))
	}
	return out
}
func dockerWindowsDesktopProgram() string {
	for _, root := range dockerWindowsDesktopRoots() {
		p := filepath.Join(root, "Docker Desktop.exe")
		if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
			return p
		}
	}
	return ""
}
func dockerPlatformInstalled() bool { return dockerWindowsDesktopProgram() != "" }
func dockerPlatformRequirements(p *dockerSetupInfo) {
	v := windows.RtlGetVersion()
	if v.ProductType != 1 || v.MajorVersion < 10 || v.BuildNumber < 19045 {
		p.CanInstall = false
		p.Notice = "当前 Windows 版本不满足 Docker Desktop 自动安装要求，或属于 Windows Server。请参考官方安装说明。"
	}
}
func dockerPlatformInstall(ctx context.Context, p dockerSetupInfo, installer, dir string, allowGroup bool, j *dockerJob) error {
	j.line("正在运行官方 Docker Desktop 安装器；当前用户安装，保留官方条款确认")
	// The official wizard must remain visible; don't apply hidden-console flags.
	cmd := exec.Command(installer, "install", "--user", "--backend=wsl-2")
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && (exit.ExitCode() == 3010 || exit.ExitCode() == 1641) {
			return &dockerSetupPendingError{"Docker Desktop 安装要求重启。请保存工作并按系统提示重启，再返回检测；不会自动重启电脑"}
		}
		return errors.New("Docker Desktop 安装未完成。请检查官方安装窗口；若系统要求重启，请重启后重新检测，不要重复覆盖安装")
	}
	return nil
}
func dockerPlatformStart(ctx context.Context, j *dockerJob) error {
	program := dockerWindowsDesktopProgram()
	if program == "" {
		return errors.New("未找到 Docker Desktop，请先完成官方安装窗口中的安装")
	}
	j.line("打开 Docker Desktop；首次启动请在其窗口确认条款，等待引擎启动")
	cmd := exec.Command(program)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func dockerPlatformPrepare(ctx context.Context, p dockerSetupInfo, j *dockerJob) error {
	wsl := filepath.Join(os.Getenv("SystemRoot"), "System32", "wsl.exe")
	check, stop := context.WithTimeout(ctx, 15*time.Second)
	cmd := exec.CommandContext(check, wsl, "--status")
	prepareDockerCommand(cmd)
	ready := cmd.Run() == nil
	stop()
	if !ready {
		j.makeCritical("正在准备 WSL 2 系统组件")
		defer func() { j.mu.Lock(); j.critical = false; j.mu.Unlock() }()
		ctx = context.WithoutCancel(ctx)
		j.line("准备 WSL 2 运行环境；请确认 Windows 管理员授权，系统可能要求重启")
		// Command and arguments are fixed; no browser-supplied text becomes PowerShell.
		script := `$ErrorActionPreference='Stop';$p=Start-Process -FilePath ($env:SystemRoot+'\System32\wsl.exe') -ArgumentList '--install','--no-distribution' -Verb RunAs -WindowStyle Hidden -PassThru -Wait;exit $p.ExitCode`
		if err := dockerSetupRun(ctx, j, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script); err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) && (exit.ExitCode() == 3010 || exit.ExitCode() == 1641) {
				return &dockerSetupPendingError{"WSL 组件准备完成，需要重启。请按 Windows 提示重启后再次安装 Docker；不会自动重启电脑"}
			}
			return errors.New("WSL 2 准备未完成或需要重启。请完成系统授权，按 Windows 提示重启后再次点击安装；不会自动重启电脑")
		}
		check, stop = context.WithTimeout(ctx, 15*time.Second)
		cmd = exec.CommandContext(check, wsl, "--status")
		prepareDockerCommand(cmd)
		ready = cmd.Run() == nil
		stop()
		if !ready {
			return &dockerSetupPendingError{"WSL 组件已准备，但尚未就绪，请按 Windows 提示重启，再次点击安装 Docker"}
		}
	}
	return nil
}
