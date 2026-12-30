package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
	"golang.org/x/sys/windows"
)

func init() { trackLocalFolder = windowsFolderLocation }

var openDirectoryByID = windows.NewLazySystemDLL("kernel32.dll").NewProc("OpenFileById")
var folderRefKey = []byte(randomID())

// FILE_ID_INFO: 64-bit volume serial followed by the 128-bit file ID.
type folderID [24]byte

func readFolderID(dir *os.File) (id folderID) {
	if dir != nil && browserListingIDs(dir) {
		err := windows.GetFileInformationByHandleEx(windows.Handle(dir.Fd()), windows.FileIdInfo, &id[0], uint32(len(id)))
		runtime.KeepAlive(dir)
		if err != nil {
			return folderID{}
		}
	}
	return id
}

// A client may only follow an identity previously issued for this exact path.
// References are for navigation, never an authorization for file operations.
func (id folderID) token(path string) string {
	if id == (folderID{}) {
		return ""
	}
	mac := hmac.New(sha256.New, folderRefKey)
	mac.Write(id[:])
	mac.Write([]byte(path))
	return hex.EncodeToString(mac.Sum(id[:]))
}

func locateFolder(path string, id folderID) string {
	root := filepath.VolumeName(path) + `\`
	volume, err := toolbox.BrowseOpen(root)
	if err != nil {
		return ""
	}
	defer volume.Close()
	rootID := readFolderID(volume)
	if rootID == (folderID{}) || !bytes.Equal(rootID[:8], id[:8]) || openDirectoryByID.Find() != nil {
		return ""
	}
	descriptor := struct {
		Size, Kind uint32
		ID         [16]byte
	}{Kind: 2} // ExtendedFileIdType
	descriptor.Size = uint32(unsafe.Sizeof(descriptor))
	copy(descriptor.ID[:], id[8:])
	h, _, _ := openDirectoryByID.Call(volume.Fd(), uintptr(unsafe.Pointer(&descriptor)), windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, 0,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT)
	if windows.Handle(h) == windows.InvalidHandle {
		return ""
	}
	defer windows.CloseHandle(windows.Handle(h))
	buf := make([]uint16, 32768)
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(h), &buf[0], uint32(len(buf)), 0)
	if err != nil || n == 0 || int(n) >= len(buf) {
		return ""
	}
	found := strings.TrimPrefix(windows.UTF16ToString(buf[:n]), `\\?\`)
	if !strings.EqualFold(filepath.VolumeName(found), filepath.VolumeName(path)) || !filepath.IsAbs(found) {
		return ""
	}
	for _, part := range strings.Split(strings.ToLower(found), `\`) {
		if part == "$recycle.bin" || part == "system volume information" || strings.HasPrefix(part, ".toolbox-") {
			return ""
		}
	}
	// Revalidate the returned name through the same path checks as browsing.
	f, err := toolbox.BrowseOpen(found)
	if err != nil {
		return ""
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.IsDir() || readFolderID(f) != id {
		return ""
	}
	return found
}

func windowsFolderLocation(path string, dir *os.File, prior string, follow bool) folderLocation {
	path = filepath.Clean(path)
	current := readFolderID(dir)
	location := folderLocation{FolderRef: current.token(path)}
	if !follow || filepath.Dir(path) == path {
		return location
	}
	if current != (folderID{}) && prior == location.FolderRef && dir.Name() != path && strings.EqualFold(dir.Name(), path) {
		return folderLocation{Redirect: dir.Name()}
	}
	var id folderID
	replaced := false
	if len(prior) == hex.EncodedLen(len(id)+sha256.Size) && prior != location.FolderRef {
		if _, err := hex.Decode(id[:], []byte(prior[:hex.EncodedLen(len(id))])); err == nil && hmac.Equal([]byte(prior), []byte(id.token(path))) {
			if found := locateFolder(path, id); found != "" && found != path {
				return folderLocation{Redirect: found}
			}
			// Never silently bind a tab to a replacement at the old name.
			replaced = current != (folderID{}) && current != id
		}
	}
	// A denied or offline location retains its tab. Only a confirmed
	// disappearance warrants moving to a surviving ancestor.
	if !replaced {
		if dir != nil {
			return location
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			return location
		}
	}
	for parent := filepath.Dir(path); ; parent = filepath.Dir(parent) {
		if f, err := toolbox.BrowseOpen(parent); err == nil {
			st, statErr := f.Stat()
			f.Close()
			if statErr == nil && st.IsDir() {
				return folderLocation{Redirect: parent, Gone: true}
			}
		}
		if filepath.Dir(parent) == parent {
			break
		}
	}
	return location
}
