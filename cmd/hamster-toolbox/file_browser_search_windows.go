package main

import (
	"context"
	"encoding/binary"
	"os"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

func init() { nativeSearchRead = readSearchWindows }

var searchBuffers = sync.Pool{New: func() any { return new([64 << 10]byte) }}

// Enumerate the already verified directory handle. FILE_FULL_DIR_INFO has
// a 68-byte prefix followed by UTF-16. A folder query needs neither file IDs
// nor Go strings/FileInfo objects for every non-directory on the volume.
func readSearchWindows(ctx context.Context, f *os.File, d *searchDir, foldersOnly bool) (bool, error) {
	buf := searchBuffers.Get().(*[64 << 10]byte)
	defer searchBuffers.Put(buf)
	defer runtime.KeepAlive(f)
	class := uint32(windows.FileFullDirectoryRestartInfo)
	for {
		if ctx.Err() != nil {
			return true, ctx.Err()
		}
		err := windows.GetFileInformationByHandleEx(windows.Handle(f.Fd()), class, &buf[0], uint32(len(buf)))
		if err == windows.ERROR_NO_MORE_FILES || err == windows.ERROR_FILE_NOT_FOUND {
			return true, nil
		}
		if err != nil {
			if class == windows.FileFullDirectoryRestartInfo {
				return false, nil
			}
			return true, err
		}
		class = windows.FileFullDirectoryInfo
		data := buf[:]
		for {
			if len(data) < 68 {
				return true, os.ErrInvalid
			}
			u32 := binary.LittleEndian.Uint32
			next, attrs, n := int(u32(data)), u32(data[56:]), int(u32(data[60:]))
			if n <= 0 || n%2 != 0 || n > len(data)-68 || next != 0 && (next < 68+n || next > len(data) || next%8 != 0) {
				return true, os.ErrInvalid
			}
			raw := unsafe.Slice((*uint16)(unsafe.Pointer(&data[68])), n/2)
			dir := attrs&windows.FILE_ATTRIBUTE_DIRECTORY != 0
			if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0 {
				if foldersOnly && !dir && raw[0] != '.' {
					d.omittedFiles++
				} else {
					name := windows.UTF16ToString(raw)
					if name != "." && name != ".." && !strings.HasPrefix(name, ".toolbox-") {
						if foldersOnly && !dir {
							d.omittedFiles++
						} else {
							stamp := windows.Filetime{LowDateTime: u32(data[24:]), HighDateTime: u32(data[28:])}
							size := int64(binary.LittleEndian.Uint64(data[40:]))
							d.Entries = append(d.Entries, searchNode{Name: name, Dir: dir, Size: size, Time: stamp.Nanoseconds(), Hidden: attrs&windows.FILE_ATTRIBUTE_HIDDEN != 0, System: attrs&windows.FILE_ATTRIBUTE_SYSTEM != 0})
							d.cacheBytes += len(name)
						}
					}
				}
			}
			if next == 0 {
				break
			}
			data = data[next:]
		}
	}
}
