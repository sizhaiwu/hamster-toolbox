//go:build windows

package main

import (
	"context"
	"net"
	"os/exec"
	"runtime"
	"syscall"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func nativePlayerEndpoint(id string) (string, string, error) {
	return `\\.\pipe\hamster-mpv-` + id, "", nil
}
func dialNativePlayer(ctx context.Context, path string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, path)
}
func prepareNativePlayerCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
}

var (
	nativeThreadDPI       = desktopUser.NewProc("SetThreadDpiAwarenessContext")
	nativeMonitorDPI      = windows.NewLazySystemDLL("shcore.dll").NewProc("GetDpiForMonitor")
	nativeMonitorCallback = syscall.NewCallback(enumerateNativeMonitor)
)

type nativeMonitorList struct {
	target         uintptr
	index, primary int
	displays       []nativeDisplay
}

// Use the same zero-based EnumDisplayMonitors order as mpv's Windows VO.
// Keep one callback for the process, with separate state per enumeration.
func enumerateNativeMonitor(handle, _, _ uintptr, list *nativeMonitorList) uintptr {
	var info struct {
		Size         uint32
		Bounds, Work windows.Rect
		Flags        uint32
		Device       [32]uint16
	}
	info.Size = uint32(unsafe.Sizeof(info))
	index := len(list.displays)
	d := nativeDisplay{index: index, dpi: 96}
	if desktopCall("GetMonitorInfoW", handle, uintptr(unsafe.Pointer(&info))) != 0 {
		d.name = windows.UTF16ToString(info.Device[:])
		d.width = int(info.Work.Right - info.Work.Left)
		d.height = int(info.Work.Bottom - info.Work.Top)
		if info.Flags&1 != 0 {
			list.primary = index
		}
		if nativeMonitorDPI.Find() == nil {
			var x, y uint32
			if hr, _, _ := nativeMonitorDPI.Call(handle, 0, uintptr(unsafe.Pointer(&x)), uintptr(unsafe.Pointer(&y))); hr == 0 && x > 0 {
				d.dpi = int(x)
			}
		}
	}
	if handle == list.target {
		list.index = index
	}
	list.displays = append(list.displays, d)
	return 1
}

func nativeDisplays() (nativeDisplay, []nativeDisplay) {
	// Never change the DPI awareness of the tray or any other Go thread.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if nativeThreadDPI.Find() == nil {
		if previous, _, _ := nativeThreadDPI.Call(^uintptr(3)); previous != 0 { // PER_MONITOR_AWARE_V2
			defer nativeThreadDPI.Call(previous)
		}
	}
	foreground := desktopCall("GetForegroundWindow")
	list := nativeMonitorList{target: desktopCall("MonitorFromWindow", foreground, 2), index: -1}
	if desktopCall("EnumDisplayMonitors", 0, 0, nativeMonitorCallback, uintptr(unsafe.Pointer(&list))) == 0 || len(list.displays) == 0 {
		return nativeDisplay{}, nil
	}
	if list.index < 0 || list.displays[list.index].name == "" {
		list.index = list.primary
	}
	return list.displays[list.index], list.displays
}
