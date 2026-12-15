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

func TestDesktopTrayRepeatedNotificationAndFailedDelete(t *testing.T) {
	visible, deletes, adds, versions := false, 0, 0, 0
	tray := desktopTrayIcon{notify: func(action uintptr, data *desktopNotifyIcon) bool {
		if data.Hwnd != 101 || data.ID != 1 {
			t.Fatal("unexpected icon identity")
		}
		switch action {
		case trayModify:
			return visible
		case trayAdd:
			adds++
			if visible {
				return false
			}
			visible = true
		case traySetVersion:
			versions++
			if data.Version != 4 || !visible {
				t.Fatal("version must be negotiated after adding the icon")
			}
		case trayDelete:
			deletes++
			if deletes == 1 {
				return false // Explorer was busy; the icon still exists.
			}
			visible = false
		default:
			t.Fatal("unexpected tray operation", action)
		}
		return true
	}}
	data := newDesktopNotifyIcon(101, 303)
	if !tray.show(data) || !tray.show(data) || adds != 1 || versions != 1 {
		t.Fatal("repeated taskbar notifications must reuse the registered icon")
	}
	tray.hide(data)
	if !visible || tray.hidden {
		t.Fatal("a failed delete must remain eligible for retry")
	}
	tray.hide(data)
	tray.hide(data)
	if visible || deletes != 2 {
		t.Fatal("heartbeat should retry removal only until it succeeds")
	}
	if !tray.show(data) || !visible || adds != 2 || versions != 2 {
		t.Fatal("lease release must recreate the fallback icon")
	}
}
