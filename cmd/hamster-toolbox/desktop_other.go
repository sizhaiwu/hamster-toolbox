//go:build !windows

package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

func prepareDesktop(data string, tray, noOpen bool) (func(), bool, error) {
	if tray {
		return func() {}, false, errors.New("系统托盘启动目前仅支持 Windows；请使用普通服务启动方式")
	}
	return func() {}, false, nil
}
func (l nativeLanguage) desktopError(text string) { fmt.Fprintln(os.Stderr, l.text(text)) }
func hostLanguage() string {
	// Finder launches may have no locale environment variables.
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, "/usr/bin/defaults", "read", "-g", "AppleLanguages").Output(); err == nil {
			if first, _, _ := strings.Cut(strings.Trim(string(out), "() \t\r\n"), ","); first != "" {
				return strings.Trim(first, "\" \t\r\n")
			}
		}
	}
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if lang := os.Getenv(key); lang != "" {
			return lang
		}
	}
	return ""
}
func detachDesktopConsole() {}
func runDesktopTray(url string, s *server, service *http.Server, listener net.Listener) error {
	return errors.New("此平台暂不支持系统托盘")
}
