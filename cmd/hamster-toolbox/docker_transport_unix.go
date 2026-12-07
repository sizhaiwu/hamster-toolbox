//go:build !windows

package main

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func dockerPlatformEndpoint() (string, error) {
	home, _ := os.UserHomeDir()
	paths := []string{filepath.Join(home, ".docker", "run", "docker.sock"), filepath.Join(home, ".docker", "desktop", "docker.sock")}
	if runtimeDir := os.Getenv("XDG_RUNTIME_DIR"); runtimeDir != "" {
		paths = append(paths, filepath.Join(runtimeDir, "docker.sock"))
	}
	paths = append(paths, "/var/run/docker.sock")
	for _, p := range paths {
		if st, e := os.Stat(p); e == nil && st.Mode()&os.ModeSocket != 0 {
			return "unix://" + p, nil
		}
	}
	return "", errors.New("没有找到 Docker 套接字，请启动 Docker 或在高级设置中填写本机 unix:// 路径")
}
func dockerPlatformDial(ctx context.Context, endpoint string) (net.Conn, error) {
	if !strings.HasPrefix(endpoint, "unix://") || !filepath.IsAbs(strings.TrimPrefix(endpoint, "unix://")) {
		return nil, errors.New("本机 Docker 连接需要绝对 unix:// 套接字路径")
	}
	return (&net.Dialer{}).DialContext(ctx, "unix", strings.TrimPrefix(endpoint, "unix://"))
}
func prepareDockerCommand(cmd *exec.Cmd) {}
