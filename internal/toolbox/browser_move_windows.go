//go:build windows

package toolbox

import (
	"errors"
	"os"
	"runtime"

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
func removeMoveItem(file, _ *os.File, _ bool) error {
	defer runtime.KeepAlive(file)
	deleteFile := byte(1)
	return windows.SetFileInformationByHandle(windows.Handle(file.Fd()), windows.FileDispositionInfo, &deleteFile, 1)
}
