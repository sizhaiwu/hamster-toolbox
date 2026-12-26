//go:build windows

package toolbox

import (
	"os"
	"runtime"
	"syscall"

	"golang.org/x/sys/windows"
)

var setScanThreadPriority = pathKernel.NewProc("SetThreadPriority")

// Background mode also lowers I/O priority. Restore the same OS thread
// before returning it to the Go scheduler, including on cancellation.
func lowerDirectoryScanPriority() func() {
	const backgroundBegin, backgroundEnd = 0x00010000, 0x00020000
	runtime.LockOSThread()
	thread := uintptr(windows.CurrentThread())
	ok, _, _ := setScanThreadPriority.Call(thread, backgroundBegin)
	return func() {
		if ok != 0 {
			setScanThreadPriority.Call(thread, backgroundEnd)
		}
		runtime.UnlockOSThread()
	}
}

// On Windows ReadDir returns the metadata from the verified directory
// handle. Do not reopen each ordinary file or follow any reparse points.
func enumeratedFileSize(entry os.DirEntry) (int64, bool) {
	info, err := entry.Info()
	if err != nil || !info.Mode().IsRegular() {
		return 0, false
	}
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok || data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return 0, false
	}
	return info.Size(), true
}
