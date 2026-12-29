//go:build !windows

package main

import "errors"

func applicationUpdateInstallation() string { return "" }

func meteredUpdateNetwork() bool         { return false }
func portableUpdateInstallation() string { return "" }
func launchApplicationUpdate(*applicationUpdate, uint32, bool, bool) error {
	return errors.New("当前平台不支持自动安装")
}

func applyApplicationUpdate([]string) error { return errors.New("当前平台不支持自动安装") }
