//go:build windows

package main

import (
	"context"
	"errors"
	"github.com/Microsoft/go-winio"
	"net"
	"os/exec"
	"strings"
	"syscall"
)

func dockerPlatformEndpoint() (string, error) { return "npipe:////./pipe/docker_engine", nil }
func dockerPlatformDial(ctx context.Context, endpoint string) (net.Conn, error) {
	if !strings.HasPrefix(endpoint, "npipe:////./pipe/") {
		return nil, errors.New("Windows 本机连接需要 Docker 命名管道；远程主机请使用 SSH")
	}
	name := strings.TrimPrefix(endpoint, "npipe:////./pipe/")
	if name == "" || strings.ContainsAny(name, "/\\\x00\r\n") {
		return nil, errors.New("Docker 管道名称无效")
	}
	return winio.DialPipeContext(ctx, `\\.\pipe\`+name)
}
func prepareDockerCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
