//go:build windows

package toolbox

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"slices"
	"strings"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

var errStreamsChanged = errors.New("附加数据流已变化，保留源文件")

// Query the already opened object, not a second path lookup. A local FAT
// volume may reject the query altogether. Only assume it has no streams
// when the volume explicitly advertises that limitation.
func namedStreams(f *os.File) ([]string, error) {
	defer runtime.KeepAlive(f)
	h := windows.Handle(f.Fd())
	for size := 256; size <= 1<<20; size *= 2 {
		buf := make([]byte, size)
		err := windows.GetFileInformationByHandleEx(h, windows.FileStreamInfo, &buf[0], uint32(len(buf)))
		switch err {
		case nil:
			return parseStreamNames(buf)
		case windows.ERROR_HANDLE_EOF:
			return nil, nil
		case windows.ERROR_MORE_DATA, windows.ERROR_INSUFFICIENT_BUFFER:
			continue
		case windows.ERROR_INVALID_PARAMETER, windows.ERROR_INVALID_FUNCTION, windows.ERROR_NOT_SUPPORTED:
			var flags uint32
			if windows.GetVolumeInformationByHandle(h, nil, 0, nil, nil, &flags, nil, 0) == nil && flags&windows.FILE_NAMED_STREAMS == 0 {
				return nil, nil
			}
		}
		return nil, fmt.Errorf("无法读取附加数据流列表，保留源文件：%w", err)
	}
	return nil, errors.New("附加数据流列表过大，保留源文件")
}

// FILE_STREAM_INFO is a chain of variable-sized records. Keep the explicit
// :$DATA suffix and only accept names returned by the filesystem. User paths
// containing stream selectors remain forbidden by safePath.
func parseStreamNames(buf []byte) ([]string, error) {
	const header = 24
	var names []string
	for len(buf) >= header {
		next := int(binary.LittleEndian.Uint32(buf))
		n := int(binary.LittleEndian.Uint32(buf[4:]))
		if n <= 0 || n%2 != 0 || n > len(buf)-header {
			break
		}
		chars := make([]uint16, n/2)
		for i := range chars {
			chars[i] = binary.LittleEndian.Uint16(buf[header+i*2:])
		}
		name := string(utf16.Decode(chars))
		if name != "::$DATA" {
			key, ok := strings.CutSuffix(name, ":$DATA")
			if !ok || len(key) < 2 || key[0] != ':' || strings.ContainsAny(key[1:], ":/\\\x00") ||
				!slices.Equal(utf16.Encode([]rune(name)), chars) {
				break
			}
			names = append(names, name)
		}
		if next == 0 {
			return names, nil
		}
		if next < header+n || next > len(buf)-header {
			break
		}
		buf = buf[next:]
	}
	return nil, errors.New("附加数据流名称或列表无效，保留源文件")
}

func directoryStreams(path string, id fileIdentity) ([]string, error) {
	f, err := openMoveItem(path, id, true, false)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return namedStreams(f)
}

// An existing directory belongs to the user. Its stream namespace cannot
// be merged by the ordinary file conflict policy.
func checkMergeDirectoryStreams(path string, id fileIdentity) error {
	names, err := directoryStreams(path, id)
	if err != nil {
		return err
	}
	if len(names) != 0 {
		return errors.New("源文件夹本身含附加数据流，无法安全合并，请先给文件夹改名再重试")
	}
	return nil
}

// Undo may only discard an empty folder. NTFS considers a directory with
// streams but no children empty, so check the same handle we will remove.
func removeEmptyBrowserDir(path string, id fileIdentity) error {
	f, err := openMoveItem(path, id, true, true)
	if err != nil {
		return err
	}
	defer f.Close()
	names, err := namedStreams(f)
	if err != nil {
		return err
	}
	if len(names) != 0 {
		return errors.New("文件夹含附加数据流，已停止删除")
	}
	return removeMoveItem(context.Background(), f, nil, true)
}

func copyDirectoryStreams(ctx context.Context, in, out string, it copySnapshot) error {
	names, err := directoryStreams(in, it.identity)
	if err != nil || len(names) == 0 {
		return err
	}
	return copyNamedStreams(ctx, in, out, it, names, make([]byte, 64*1024))
}

// A stream has the identity of its base file. Verify that identity before
// reading or writing. The source base handle can already have DELETE access.
func openNamedStream(path, name string, id fileIdentity, write, resume bool) (*os.File, error) {
	p, err := windows.UTF16PtrFromString(path + name)
	if err != nil {
		return nil, err
	}
	access, mode := uint32(windows.GENERIC_READ), uint32(windows.OPEN_EXISTING)
	if write {
		access |= windows.GENERIC_WRITE
		if !resume {
			mode = windows.CREATE_NEW
		}
	}
	const flags = windows.FILE_FLAG_BACKUP_SEMANTICS | windows.FILE_FLAG_OPEN_REPARSE_POINT
	h, err := windows.CreateFile(p, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_DELETE, nil, mode, flags, 0)
	if err != nil {
		return nil, err
	}
	var info windows.ByHandleFileInformation
	err = windows.GetFileInformationByHandle(h, &info)
	if err != nil || info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
		!sameFileIdentity(id, fileIdentity{info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow}) {
		windows.CloseHandle(h)
		return nil, errStreamsChanged
	}
	return os.NewFile(uintptr(h), path+name), nil
}

func copyNamedStreams(ctx context.Context, in, out string, it copySnapshot, names []string, buf []byte) error {
	targetID, err := snapshotFileIdentity(out)
	if err != nil {
		return err
	}
	if it.proof != nil && !it.info.IsDir() && !sameFileIdentity(targetID, it.proof.targetID) {
		return errStreamsChanged
	}
	sums := make(map[string][sha256.Size]byte, len(names))
	for _, name := range names {
		created := false
		err := transferStep(ctx, func() (err error) {
			src, err := openNamedStream(in, name, it.identity, false, false)
			if err != nil {
				return err
			}
			defer src.Close()
			dst, err := openNamedStream(out, name, targetID, true, created)
			if err != nil {
				return err
			}
			created = true
			defer func() {
				if e := dst.Close(); e != nil && (err == nil || err == errTransferPaused) {
					err = e
				}
			}()
			// Resume from zero. Never truncate an existing stream. A shorter
			// replacement source will fail the full read-back comparison.
			h := sha256.New()
			for {
				if e := transferInterrupt(ctx); e != nil {
					return e
				}
				n, e := src.Read(buf)
				if n > 0 {
					if _, err := dst.Write(buf[:n]); err != nil {
						return err
					}
					h.Write(buf[:n])
				}
				if e == io.EOF {
					break
				}
				if e != nil {
					return e
				}
			}
			if err = dst.Sync(); err != nil {
				return err
			}
			if _, err = dst.Seek(0, io.SeekStart); err != nil {
				return err
			}
			var sum [sha256.Size]byte
			h.Sum(sum[:0])
			if err = verifyMoveContents(ctx, dst, nil, sum, buf, func(int64) {}); err != nil {
				return err
			}
			sums[name] = sum
			return nil
		})
		if err != nil {
			return fmt.Errorf("无法复制或校验附加数据流，保留源文件：%w", err)
		}
	}
	// A provider may accept a stream write without preserving a named stream.
	// Verify the namespace through the base handle before publishing a copy.
	staged, err := openMoveItem(out, targetID, it.info.IsDir(), false)
	if err != nil {
		return err
	}
	defer staged.Close()
	if err = checkStreamSet(staged, sums); err != nil {
		return err
	}
	if it.proof != nil {
		it.proof.streams = sums
	}
	return nil
}

func checkStreamSet(f *os.File, sums map[string][sha256.Size]byte) error {
	names, err := namedStreams(f)
	if err != nil {
		return err
	}
	if len(names) != len(sums) {
		return errStreamsChanged
	}
	for _, name := range names {
		if _, ok := sums[name]; !ok {
			return errStreamsChanged
		}
	}
	return nil
}

// A writer can change a named stream without changing the main file's
// size or contents. Keep the compared streams open until deletion finishes.
func verifyMoveStreams(ctx context.Context, src, dst *os.File, it copySnapshot) (func(), error) {
	if len(it.proof.streams) == 0 {
		return nil, checkStreamSet(src, nil)
	}
	var handles []*os.File
	closeAll := func() {
		for _, f := range handles {
			f.Close()
		}
	}
	buf := make([]byte, 128*1024)
	for name, sum := range it.proof.streams {
		a, e := openNamedStream(src.Name(), name, it.identity, false, false)
		if e != nil {
			closeAll()
			return nil, fmt.Errorf("无法重新读取源附加数据流，保留源文件：%w", e)
		}
		handles = append(handles, a)
		b, e := openNamedStream(dst.Name(), name, it.proof.targetID, false, false)
		if e != nil {
			closeAll()
			return nil, fmt.Errorf("无法重新读取目标附加数据流，保留源文件：%w", e)
		}
		handles = append(handles, b)
		if e = verifyMoveContents(ctx, a, b, sum, buf, func(int64) {}); e != nil {
			closeAll()
			if e == errTransferPaused || ctx.Err() != nil {
				return nil, e
			}
			return nil, errStreamsChanged
		}
	}
	// Check for late additions after potentially long comparisons.
	for _, f := range []*os.File{src, dst} {
		if err := checkStreamSet(f, it.proof.streams); err != nil {
			closeAll()
			return nil, err
		}
	}
	return closeAll, nil
}
