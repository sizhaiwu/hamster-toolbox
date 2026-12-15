//go:build darwin

package main

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

func openNativeFileWith(ctx context.Context, file, program string, lang nativeLanguage) error {
	if program != "" {
		return startExternalFile(program, file)
	}
	pickerCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	// User data never becomes AppleScript source. Only the chooser is scripted.
	script := "on run argv\nset chosenApp to choose application with prompt (item 1 of argv) as alias\nreturn POSIX path of chosenApp\nend run"
	output, err := exec.CommandContext(pickerCtx, "/usr/bin/osascript", "-e", script, lang.text("选择查看或编辑此文件的应用")).Output()
	if err != nil {
		if e, ok := err.(*exec.ExitError); ok && strings.Contains(string(e.Stderr), "(-128)") {
			return errOpenWithCancelled
		}
		return fmt.Errorf(lang.text("无法显示应用选择窗口，请确认本机有桌面环境：%w"), err)
	}
	application := strings.TrimSpace(string(output))
	if err := validateExternalProgram(application); err != nil {
		return err
	}
	return startExternalFile(application, file)
}
