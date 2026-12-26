package main

import (
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The Shell worker already runs in a COM apartment. Only ask the property
// system about local volumes which cannot report free space.
func explorerProtectionValue(root *uint16) (uint32, bool) {
	var key struct {
		format windows.GUID
		id     uint32
	}
	lookup := windows.NewLazySystemDLL("propsys.dll").NewProc("PSGetPropertyKeyFromName")
	prop, _ := windows.UTF16PtrFromString("System.Volume.BitLockerProtection")
	hr, _, _ := lookup.Call(uintptr(unsafe.Pointer(prop)), uintptr(unsafe.Pointer(&key)))
	if int32(hr) < 0 {
		return 0, false
	}
	iid := windows.GUID{Data1: 0x7e9fb0d3, Data2: 0x919f, Data3: 0x4307, Data4: [8]byte{0xab, 0x2e, 0x9b, 0x18, 0x60, 0x31, 0x0c, 0x93}}
	var item *shortcutCOM
	hr, _, _ = shell32Explorer.NewProc("SHCreateItemFromParsingName").Call(uintptr(unsafe.Pointer(root)), 0, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&item)))
	if int32(hr) < 0 || item == nil {
		return 0, false
	}
	defer shellRelease(item)
	var value uint32
	// IShellItem2::GetUInt32
	hr, _, _ = syscall.SyscallN(item.table[18], uintptr(unsafe.Pointer(item)), uintptr(unsafe.Pointer(&key)), uintptr(unsafe.Pointer(&value)))
	return value, int32(hr) == 0
}

func explorerDriveAvailability(path string) string {
	if !validExplorerDriveRoot(path) {
		return "unknown"
	}
	root, _ := windows.UTF16PtrFromString(path)
	switch windows.GetDriveType(root) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE:
	default:
		return "unknown"
	}
	var free uint64
	if windows.GetDiskFreeSpaceEx(root, &free, nil, nil) == nil {
		return "ready"
	}
	return "waiting"
}

func explorerDriveState(path string) string {
	if state := explorerDriveAvailability(path); state != "waiting" {
		return state
	}
	root, _ := windows.UTF16PtrFromString(path)
	// Matches HKCR\Drive\shell\unlock-bde\AppliesTo. Access denied alone
	// is not evidence of a locked volume.
	if value, ok := explorerProtectionValue(root); ok && value == 6 {
		return "locked"
	}
	return "unknown"
}

func explorerBitLockerDrives(input explorerShellInput) (result explorerShellResult, err error) {
	unlock := input.Action == "drive-unlock"
	if len(input.Paths) == 0 || len(input.Paths) > 26 || unlock && len(input.Paths) != 1 {
		return result, errShellRead
	}
	for _, path := range input.Paths {
		if !validExplorerDriveRoot(path) {
			return result, errShellRead
		}
		state := explorerDriveState(path)
		if unlock && state == "locked" {
			// Always recheck here. Never accept commands, passwords or recovery keys.
			root, _ := windows.UTF16PtrFromString(path)
			verb, _ := windows.UTF16PtrFromString("unlock-bde")
			if windows.ShellExecute(0, verb, root, nil, nil, windows.SW_SHOWNORMAL) != nil {
				return result, errShellRead
			}
		}
		result.Drives = append(result.Drives, explorerDriveStatus{Path: path, State: state})
	}
	return result, nil
}
