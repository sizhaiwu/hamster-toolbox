//go:build windows

package toolbox

import (
	"context"
	"errors"
	"os"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Hold the checked object against writes and renames until the caller closes
// it. Never request delete-on-close: failed checks must leave the item intact.
func openMoveItem(path string, expected fileIdentity, dir, source bool) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	access := uint32(windows.FILE_READ_ATTRIBUTES)
	if !dir {
		access |= windows.GENERIC_READ
	}
	if source {
		access |= windows.DELETE
	}
	const flags = windows.FILE_FLAG_BACKUP_SEMANTICS | windows.FILE_FLAG_OPEN_REPARSE_POINT
	h, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, flags, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(h), path)
	checked := false
	defer func() {
		if !checked {
			f.Close()
		}
	}()
	kind, err := windows.GetFileType(h)
	if err != nil {
		return nil, err
	}
	if kind != windows.FILE_TYPE_DISK {
		return nil, errors.New("不支持复制设备或特殊文件")
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return nil, err
	}
	id := fileIdentity{info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow}
	if !sameFileIdentity(id, expected) || (info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != dir ||
		info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return nil, errors.New("文件已变化，请刷新后重新选择")
	}
	actual, err := browserHandlePath(f)
	if err != nil {
		return nil, err
	}
	if !sameExtractPath(actual, path) {
		return nil, errors.New("文件路径已变化，请刷新")
	}
	checked = true
	return f, nil
}

// FileDispositionInfo marks only this verified object for deletion. Windows
// rejects nonempty directories. Never retry a failed deletion by path.
func removeMoveItem(_ context.Context, file, _ *os.File, _ bool) error {
	defer runtime.KeepAlive(file)
	h := windows.Handle(file.Fd())
	deleteFile := byte(1)
	err := windows.SetFileInformationByHandle(h, windows.FileDispositionInfo, &deleteFile, 1)
	if err != windows.ERROR_ACCESS_DENIED {
		return err
	}

	// Windows also uses READONLY on customized folders. Ignore that attribute
	// for this deletion only, without changing it on other hard links or on
	// a retained source. The same handle must still have DELETE access.
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(h, &info) != nil || info.FileAttributes&windows.FILE_ATTRIBUTE_READONLY == 0 {
		return err
	}
	flags := uint32(windows.FILE_DISPOSITION_DELETE | windows.FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE)
	retry := windows.SetFileInformationByHandle(h, windows.FileDispositionInfoEx, (*byte)(unsafe.Pointer(&flags)), uint32(unsafe.Sizeof(flags)))
	switch retry {
	case windows.ERROR_INVALID_PARAMETER, windows.ERROR_INVALID_FUNCTION, windows.ERROR_NOT_SUPPORTED, windows.ERROR_CALL_NOT_IMPLEMENTED:
		// Older systems and some file systems lack the extended disposition.
		return err
	default:
		return retry
	}
}
