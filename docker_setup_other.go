//go:build !windows && !darwin && !linux

package main

import (
	"context"
	"errors"
	"runtime"
)

func dockerPlatformArch() string                    { return runtime.GOARCH }
func dockerPlatformRoot() bool                      { return false }
func dockerPlatformCLIPaths() []string              { return nil }
func dockerPlatformInstalled() bool                 { return false }
func dockerPlatformRequirements(p *dockerSetupInfo) {}
func dockerPlatformInstall(context.Context, dockerSetupInfo, string, string, bool, *dockerJob) error {
	return errors.New("此平台请按 Docker 官方说明手动安装")
}
func dockerPlatformStart(context.Context, *dockerJob) error {
	return errors.New("请在本机启动 Docker 服务后重新检测")
}

func dockerPlatformPrepare(ctx context.Context, p dockerSetupInfo, j *dockerJob) error { return nil }
