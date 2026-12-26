package main

import (
	"os"
	"syscall"
	"time"
)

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
