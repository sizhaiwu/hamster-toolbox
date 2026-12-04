//go:build windows

package toolbox

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

func availableWorkerMemory() uint64 {
	var status struct {
		Length, Load                                                                                         uint32
		TotalPhysical, AvailablePhysical, TotalPage, AvailablePage, TotalVirtual, AvailableVirtual, Extended uint64
	}
	status.Length = uint32(unsafe.Sizeof(status))
	r, _, _ := windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx").Call(uintptr(unsafe.Pointer(&status)))
	if r == 0 {
		return 0
	}
	return status.AvailablePhysical
}
