package main

import (
	"os"
	"runtime"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// Go's Windows ReadDir uses FileIdBothDirectoryInfo on volumes supporting
// these flags. Only trust IDs enumerated on a verified local NTFS handle.
func browserListingIDs(dir *os.File) bool {
	var flags uint32
	var fs [32]uint16
	err := windows.GetVolumeInformationByHandle(windows.Handle(dir.Fd()), nil, 0, nil, nil, &flags, &fs[0], uint32(len(fs)))
	runtime.KeepAlive(dir)
	const required = windows.FILE_SUPPORTS_OBJECT_IDS | windows.FILE_SUPPORTS_OPEN_BY_FILE_ID
	return err == nil && flags&required == required && windows.UTF16ToString(fs[:]) == "NTFS"
}

func browserOrdinaryEntry(info os.FileInfo) bool {
	attrs := browserNativeAttributes(info)
	return attrs != 0 && attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT == 0
}

func browserNativeAttributes(info os.FileInfo) uint32 {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok {
		return 0
	}
	return data.FileAttributes
}

func browserHiddenAttribute(info os.FileInfo) bool {
	return browserNativeAttributes(info)&syscall.FILE_ATTRIBUTE_HIDDEN != 0
}

func browserSystemAttribute(info os.FileInfo) bool {
	return browserNativeAttributes(info)&syscall.FILE_ATTRIBUTE_SYSTEM != 0
}

func browserPlatformSortAttributes(info os.FileInfo) uint8 {
	attrs := browserNativeAttributes(info)
	var flags uint8
	if attrs&syscall.FILE_ATTRIBUTE_READONLY != 0 {
		flags |= browserAttributeReadOnly
	}
	if attrs&syscall.FILE_ATTRIBUTE_HIDDEN != 0 {
		flags |= browserAttributeHidden
	}
	if attrs&syscall.FILE_ATTRIBUTE_SYSTEM != 0 {
		flags |= browserAttributeSystem
	}
	if attrs&syscall.FILE_ATTRIBUTE_ARCHIVE != 0 {
		flags |= browserAttributeArchive
	}
	return flags
}

func browserCreationTime(_ string, info os.FileInfo) time.Time {
	if data, ok := info.Sys().(*syscall.Win32FileAttributeData); ok && data.CreationTime != (syscall.Filetime{}) {
		return time.Unix(0, data.CreationTime.Nanoseconds())
	}
	return time.Time{}
}
