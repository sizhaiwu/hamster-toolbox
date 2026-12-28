//go:build windows

package toolbox

import (
	"errors"
	"os"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// FileBasicInfo uses zero times to leave timestamps unchanged.
type browserBasicInfo struct {
	creation, access, write, change int64
	attributes                      uint32
	_                               uint32
}

// BrowserAttributes reads a selection or changes one flag. Check the identity
// on the same handle used for writing, even if a path is replaced after listing.
func (ref *BrowserItemRef) BrowserAttributes(path, attribute string, value bool) (uint32, error) {
	var bit uint32
	switch attribute {
	case "":
	case "ReadOnly":
		bit = windows.FILE_ATTRIBUTE_READONLY
	case "Hidden":
		bit = windows.FILE_ATTRIBUTE_HIDDEN
	default:
		return 0, errors.New("操作参数无效")
	}
	p, err := safePath(path)
	if err != nil {
		return 0, err
	}
	if !sameExtractPath(p, ref.path) {
		return 0, errors.New("文件路径已变化，请刷新")
	}
	name, err := windows.UTF16PtrFromString(p)
	if err != nil {
		return 0, err
	}
	access := uint32(windows.FILE_READ_ATTRIBUTES)
	if bit != 0 {
		access |= windows.FILE_WRITE_ATTRIBUTES
	}
	h, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return 0, err
	}
	f := os.NewFile(uintptr(h), p)
	defer f.Close()
	actual, err := browserHandlePath(f)
	if err != nil || !sameExtractPath(actual, p) {
		return 0, errors.New("文件路径已变化，请刷新")
	}
	var info windows.ByHandleFileInformation
	if err = windows.GetFileInformationByHandle(h, &info); err != nil {
		return 0, err
	}
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	id := fileIdentity{info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow}
	same := sameFileIdentity(id, ref.id)
	if ref.listed != nil {
		same = os.SameFile(ref.listed, st)
	}
	if !same || info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || (!st.IsDir() && (!st.Mode().IsRegular() || st.Size() != ref.size || !st.ModTime().Equal(ref.modified))) {
		return 0, errors.New("文件已变化，请刷新后重新选择")
	}
	attrs := info.FileAttributes
	if bit == 0 || (attrs&bit != 0) == value {
		return attrs, nil
	}
	attrs &^= windows.FILE_ATTRIBUTE_NORMAL | bit
	if value {
		attrs |= bit
	}
	if attrs == 0 {
		attrs = windows.FILE_ATTRIBUTE_NORMAL
	}
	update := browserBasicInfo{attributes: attrs}
	err = windows.SetFileInformationByHandle(h, windows.FileBasicInfo, (*byte)(unsafe.Pointer(&update)), uint32(unsafe.Sizeof(update)))
	runtime.KeepAlive(f)
	if err != nil {
		return 0, err
	}
	if err = windows.GetFileInformationByHandle(h, &info); err != nil {
		return 0, err
	}
	if (info.FileAttributes&bit != 0) != value {
		return 0, errors.New("系统操作未完成")
	}
	return info.FileAttributes, nil
}
