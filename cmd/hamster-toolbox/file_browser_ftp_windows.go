//go:build windows

package main

import (
	"errors"
	"os/exec"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func init() {
	launchExplorerFTP = func(address string) error {
		system, err := windows.GetWindowsDirectory()
		if err == nil {
			cmd := exec.Command(filepath.Join(system, "explorer.exe"), address)
			if cmd.Start() == nil {
				go cmd.Wait()
				return nil
			}
		}
		return errors.New("无法打开 Windows 文件资源管理器")
	}
}
