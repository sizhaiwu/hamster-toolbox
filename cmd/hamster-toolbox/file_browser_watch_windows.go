package main

import (
	"context"
	"encoding/binary"
	"strings"

	"golang.org/x/sys/windows"
)

// One kernel subscription per listing, regardless of the number or depth
// of visible subtrees. Only return bits for already authorized children.
func init() { startFolderWatch = watchWindowsFolders }

func watchWindowsFolders(ctx context.Context, path string, children map[string]uint64) (<-chan uint64, func()) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, nil
	}
	h, err := windows.CreateFile(name, windows.FILE_LIST_DIRECTORY, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, nil
	}
	event, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(h)
		return nil, nil
	}
	ctx, cancel := context.WithCancel(ctx)
	changes := make(chan uint64, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer close(changes)
		defer windows.CloseHandle(h)
		defer windows.CloseHandle(event)
		buf := make([]byte, 32768)
		var pending uint64
		for ctx.Err() == nil {
			var n uint32
			ov := windows.Overlapped{HEvent: event}
			const mask = windows.FILE_NOTIFY_CHANGE_FILE_NAME | windows.FILE_NOTIFY_CHANGE_DIR_NAME | windows.FILE_NOTIFY_CHANGE_SIZE | windows.FILE_NOTIFY_CHANGE_LAST_WRITE
			err := windows.ReadDirectoryChanges(h, &buf[0], uint32(len(buf)), true, mask, nil, &ov, 0)
			if err != nil && err != windows.ERROR_IO_PENDING {
				return
			}
			// Cancel only this operation and drain it before releasing the buffer.
			stopped := make(chan struct{})
			stop := context.AfterFunc(ctx, func() { windows.CancelIoEx(h, &ov); close(stopped) })
			err = windows.GetOverlappedResult(h, &ov, &n, true)
			if !stop() {
				<-stopped
			}
			if err != nil || n == 0 || n > uint32(len(buf)) {
				return
			}
			pending |= changedFolderBits(buf[:n], children)
			if pending != 0 {
				select {
				case prior := <-changes:
					pending |= prior
				default:
				}
				changes <- pending
				pending = 0
			}
		}
	}()
	return changes, func() { cancel(); <-done }
}

func changedFolderBits(buf []byte, children map[string]uint64) uint64 {
	var bits uint64
	for len(buf) >= 12 {
		next := int(binary.LittleEndian.Uint32(buf))
		size := int(binary.LittleEndian.Uint32(buf[8:]))
		if size < 0 || size > len(buf)-12 || size%2 != 0 {
			break
		}
		name := buf[12 : 12+size]
		var first [256]uint16
		for i := 0; i < len(name)/2 && i < len(first); i++ {
			c := binary.LittleEndian.Uint16(name[i*2:])
			if c == '\\' {
				bits |= children[strings.ToLower(windows.UTF16ToString(first[:i]))]
				break
			}
			first[i] = c
		}
		if next <= 0 || next > len(buf) {
			break
		}
		buf = buf[next:]
	}
	return bits
}
