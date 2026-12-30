package main

import (
	"image"
	"path/filepath"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Only a read-only child process enters thumbnail providers. The caller
// limits the lifetime of this exchange, including third-party codecs.
func windowsVideoCover(path string) []byte {
	volume := filepath.VolumeName(path)
	if !filepath.IsAbs(path) || len(volume) != 2 || volume[1] != ':' || browserKind(path) != "video" {
		return nil
	}
	root, err := windows.UTF16PtrFromString(volume + "\\")
	if err != nil {
		return nil
	}
	switch windows.GetDriveType(root) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_RAMDISK:
	default:
		return nil
	}
	const thumbnailOnly, cacheOnly = 0x08, 0x10
	picture := shellItemImage(path, 512, false, thumbnailOnly|cacheOnly, thumbnailOnly)
	if picture == nil {
		return nil
	}
	return renderBrowserThumbnail(picture, false, 1)
}

func shellItemImage(path string, edge uintptr, useAlpha bool, modes ...uintptr) *image.RGBA {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil
	}
	// IID_IShellItemImageFactory
	iid := windows.GUID{Data1: 0xbcc18b79, Data2: 0xba16, Data3: 0x442f, Data4: [8]byte{0x80, 0xc4, 0x8a, 0x59, 0xc3, 0x0c, 0x46, 0x3b}}
	var factory *shortcutCOM
	hr, _, _ := shell32Explorer.NewProc("SHCreateItemFromParsingName").Call(uintptr(unsafe.Pointer(name)), 0, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&factory)))
	if int32(hr) < 0 || factory == nil {
		return nil
	}
	defer shellRelease(factory)

	for _, flags := range modes {
		var bitmap uintptr
		// IShellItemImageFactory::GetImage takes a SIZE by value.
		if unsafe.Sizeof(uintptr(0)) == 4 {
			hr, _, _ = syscall.SyscallN(factory.table[3], uintptr(unsafe.Pointer(factory)), edge, edge, flags, uintptr(unsafe.Pointer(&bitmap)))
		} else {
			size := uint64(edge)<<32 | uint64(edge)
			hr, _, _ = syscall.SyscallN(factory.table[3], uintptr(unsafe.Pointer(factory)), uintptr(size), flags, uintptr(unsafe.Pointer(&bitmap)))
		}
		if int32(hr) < 0 || bitmap == 0 {
			continue
		}
		picture := shellBitmap(bitmap, int32(edge), useAlpha)
		explorerGDI.NewProc("DeleteObject").Call(bitmap)
		if picture != nil {
			return picture
		}
	}
	return nil
}
