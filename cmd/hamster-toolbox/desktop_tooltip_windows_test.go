//go:build windows

package main

import (
	"syscall"
	"testing"
	"unsafe"
)

func TestDesktopTrayStandardTooltip(t *testing.T) {
	// Both initial registration and Explorer restart use this configuration.
	for _, hwnd := range []uintptr{101, 202} {
		n := newDesktopNotifyIcon(hwnd, 303)
		if n.Flags&0x80 == 0 || n.Flags&0x7 != 0x7 {
			t.Fatal("version 4 tray icon must explicitly retain standard text tooltips", n.Flags)
		}
		if got := syscall.UTF16ToString(n.Tip[:]); got != "仓鼠工具箱 · 单击打开，右键菜单" {
			t.Fatalf("missing or truncated tooltip: %q", got)
		}
		if n.Tip[len(n.Tip)-1] != 0 || n.Size != uint32(unsafe.Sizeof(n)) || n.Hwnd != hwnd || n.Icon != 303 || n.Callback != desktopTrayEvent {
			t.Fatal("invalid native tooltip registration")
		}
		if n.Flags&0x10 != 0 {
			t.Fatal("hover tooltip must not request a balloon notification")
		}
	}
}
