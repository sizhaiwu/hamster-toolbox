package main

import (
	"context"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"unicode"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func explorerUserRegistryValues(branch, value string) map[string]string {
	result := make(map[string]string)
	key, err := registry.OpenKey(registry.CURRENT_USER, branch, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return result
	}
	defer key.Close()
	children, _ := key.ReadSubKeyNames(-1)
	for _, name := range children {
		child, err := registry.OpenKey(key, name, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		text, _, err := child.GetStringValue(value)
		child.Close()
		if err == nil {
			result[name] = text
		}
	}
	return result
}

func windowsExplorerPlaces() explorerWindowsPlaces {
	places := explorerWindowsPlaces{WSL: []explorerSystemFavorite{}, Mapped: []explorerSystemFavorite{}}
	distributions := explorerUserRegistryValues("Software\\Microsoft\\Windows\\CurrentVersion\\Lxss", "DistributionName")
	for _, name := range distributions {
		if name == "" || strings.TrimRight(name, ". ") != name || strings.ContainsAny(name, "\\/:*?\"<>|") || strings.ContainsFunc(name, unicode.IsControl) {
			continue
		}
		places.WSL = append(places.WSL, explorerSystemFavorite{Name: name, Path: "\\\\wsl$\\" + name, Kind: "terminal"})
	}
	places.WSL = cleanExplorerSystemFavorites(places.WSL, nil)
	sort.Slice(places.WSL, func(i, j int) bool { return strings.ToLower(places.WSL[i].Name) < strings.ToLower(places.WSL[j].Name) })
	mappings := explorerUserRegistryValues("Network", "RemotePath")
	for letter, remote := range mappings {
		letter = strings.ToUpper(letter)
		if len(letter) != 1 || letter[0] < 'A' || letter[0] > 'Z' {
			continue
		}
		if _, parts, err := explorerNetworkPath(remote); err == nil && len(parts) > 1 {
			places.Mapped = append(places.Mapped, explorerSystemFavorite{Name: letter + ": · " + remote, Path: letter + ":\\", Kind: "drive"})
		}
	}
	sort.Slice(places.Mapped, func(i, j int) bool { return places.Mapped[i].Path < places.Mapped[j].Path })
	return places
}

func explorerSystemDrives() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return browserLocations()
	}
	paths := []string{}
	for index := uint(2); index < 26; index++ {
		if mask&(1<<index) != 0 {
			paths = append(paths, string(rune('A'+index))+":\\")
		}
	}
	return paths
}

func explorerDriveName(path string) string {
	root, err := windows.UTF16PtrFromString(path)
	if err != nil || windows.GetDriveType(root) != windows.DRIVE_FIXED {
		return path
	}
	var name [261]uint16
	if err := windows.GetVolumeInformation(root, &name[0], uint32(len(name)), nil, nil, nil, nil, 0); err != nil {
		return path
	}
	if label := strings.TrimSpace(windows.UTF16ToString(name[:])); label != "" {
		return label + " (" + filepath.VolumeName(path) + ")"
	}
	return path
}

func explorerNetworkDrive(path string) bool {
	volume := filepath.VolumeName(path)
	if len(volume) != 2 || volume[1] != ':' {
		return false
	}
	root, err := windows.UTF16PtrFromString(volume + "\\")
	return err == nil && windows.GetDriveType(root) == windows.DRIVE_REMOTE
}

var explorerNetShareEnum = windows.NewLazySystemDLL("netapi32.dll").NewProc("NetShareEnum")

// Mirrors the Windows SHARE_INFO_1 structure. The Windows API owns the buffer.
type explorerShareInfo struct {
	name   *uint16
	kind   uint32
	remark *uint16
}

func windowsNetworkShares(ctx context.Context, host string) ([]string, error) {
	server, err := windows.UTF16PtrFromString("\\\\" + host)
	if err != nil {
		return nil, err
	}
	if err = explorerNetShareEnum.Find(); err != nil {
		return nil, err
	}
	names := []string{}
	var resume uint32
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var buffer *byte
		var count, total uint32
		previous := resume
		status, _, _ := explorerNetShareEnum.Call(uintptr(unsafe.Pointer(server)), 1, uintptr(unsafe.Pointer(&buffer)),
			64*1024, uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&total)), uintptr(unsafe.Pointer(&resume)))
		if buffer != nil {
			if status == 0 || status == uintptr(windows.ERROR_MORE_DATA) {
				for _, share := range unsafe.Slice((*explorerShareInfo)(unsafe.Pointer(buffer)), int(count)) {
					// Disk shares only. IPC, printers and hidden administrative shares are omitted.
					if share.kind&0x800000ff == 0 && share.name != nil {
						names = append(names, windows.UTF16PtrToString(share.name))
					}
				}
			}
			_ = windows.NetApiBufferFree(buffer)
		}
		if status == 0 {
			return names, nil
		}
		if status != uintptr(windows.ERROR_MORE_DATA) || resume == previous {
			return nil, fmt.Errorf("无法列出共享，请检查服务器地址和 Windows 网络访问权限：%w", syscall.Errno(status))
		}
	}
}
