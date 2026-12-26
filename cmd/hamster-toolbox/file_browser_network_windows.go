package main

import (
	"errors"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	explorerMPR        = windows.NewLazySystemDLL("mpr.dll")
	explorerWNetGet    = explorerMPR.NewProc("WNetGetConnectionW")
	explorerWNetAdd    = explorerMPR.NewProc("WNetAddConnection2W")
	explorerWNetCancel = explorerMPR.NewProc("WNetCancelConnection2W")
	explorerWNetDialog = explorerMPR.NewProc("WNetConnectionDialog")
	explorerCredWrite  = windows.NewLazySystemDLL("advapi32.dll").NewProc("CredWriteW")
)

type explorerMPRProvider struct{}

func windowsNetworkProvider() explorerNetworkProvider { return explorerMPRProvider{} }

// MPR reports session-only mappings which don't appear in HKCU\Network.
// Neither lookup opens directory contents or attempts to reconnect a share.
func (explorerMPRProvider) drives() explorerNetworkDrives {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return explorerNetworkDriveList(^uint32(0), nil)
	}
	targets := make(map[string]string)
	for letter, remote := range explorerUserRegistryValues("Network", "RemotePath") {
		targets[strings.ToUpper(letter)+":"] = remote
	}
	for i := 0; i < 26; i++ {
		drive := string(rune('A'+i)) + ":"
		saved, remembered := targets[drive]
		if mask&(1<<i) == 0 && !remembered {
			continue
		}
		root, _ := windows.UTF16PtrFromString(drive + "\\")
		kind := windows.GetDriveType(root)
		switch kind {
		case windows.DRIVE_REMOTE, windows.DRIVE_UNKNOWN, windows.DRIVE_NO_ROOT_DIR:
		default:
			delete(targets, drive)
			continue
		}
		if explorerWNetGet.Find() != nil {
			continue
		}
		letter, _ := windows.UTF16PtrFromString(drive)
		var name [4097]uint16
		size := uint32(len(name))
		status, _, _ := explorerWNetGet.Call(uintptr(unsafe.Pointer(letter)), uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(&size)))
		if status == 0 || status == uintptr(windows.ERROR_CONNECTION_UNAVAIL) {
			remote := windows.UTF16ToString(name[:])
			if remote == "" && status != 0 {
				continue // Only the registry has the disconnected target.
			}
			// Do not offer to disconnect one target while forgetting a
			// different persistent mapping under the same drive letter.
			if remembered && !sameExplorerMappedTarget(saved, remote) {
				remote = ""
			}
			targets[drive] = remote
		} else if kind == windows.DRIVE_REMOTE {
			// A registry value cannot identify a live mapping on its own.
			targets[drive] = ""
		}
	}
	return explorerNetworkDriveList(mask, targets)
}

// Mirrors NETRESOURCEW. Using the Windows APIs keeps credentials out of
// command lines and permits operation without launching an external process.
type explorerNetResource struct {
	scope, kind, display, usage      uint32
	local, remote, comment, provider *uint16
}

const explorerResourceDisk = 1

func (explorerMPRProvider) connect(remote, drive, username, password string, serverOnly bool) error {
	if explorerWNetAdd.Find() != nil {
		return errExplorerNetworkOperation
	}
	resource := explorerNetResource{kind: explorerResourceDisk}
	if serverOnly {
		resource.kind = 0 // RESOURCETYPE_ANY for IPC$.
	}
	resource.remote, _ = windows.UTF16PtrFromString(remote)
	if drive != "" {
		resource.local, _ = windows.UTF16PtrFromString(drive)
	}
	var user, secret *uint16
	if username != "" {
		user, _ = windows.UTF16PtrFromString(username)
		buf, err := windows.UTF16FromString(password)
		if err != nil || user == nil {
			return errExplorerNetworkOperation
		}
		defer clear(buf)
		secret = &buf[0]
	}
	// No profile update or interactive retry. On a conflicting session return
	// the error without ever cancelling the user's existing connection.
	status, _, _ := explorerWNetAdd.Call(uintptr(unsafe.Pointer(&resource)), uintptr(unsafe.Pointer(secret)), uintptr(unsafe.Pointer(user)), 0)
	return explorerNetworkStatus(status)
}

// Mirrors CREDENTIALW from wincred.h. The password blob is UTF-16 without
// its trailing NUL; Windows Credential Manager owns persistence, not Toolbox.
type explorerCredential struct {
	flags, kind     uint32
	target, comment *uint16
	written         windows.Filetime
	size            uint32
	blob            *uint16
	persist, count  uint32
	attributes      uintptr
	alias, username *uint16
}

func (explorerMPRProvider) remember(host, username, password string) error {
	const domainPassword, persistLocalMachine = 2, 2
	if explorerCredWrite.Find() != nil {
		return errExplorerNetworkOperation
	}
	target, _ := windows.UTF16PtrFromString(host)
	user, _ := windows.UTF16PtrFromString(username)
	buf, err := windows.UTF16FromString(password)
	if err != nil {
		return errExplorerNetworkOperation
	}
	defer clear(buf)
	cred := explorerCredential{
		kind: domainPassword, persist: persistLocalMachine, target: target, username: user,
		blob: &buf[0], size: uint32((len(buf) - 1) * 2),
	}
	ok, _, _ := explorerCredWrite.Call(uintptr(unsafe.Pointer(&cred)), 0)
	if ok == 0 {
		return errExplorerNetworkOperation
	}
	return nil
}

func (explorerMPRProvider) disconnect(drive string) error {
	if !validExplorerDriveRoot(drive+"\\") || explorerWNetCancel.Find() != nil {
		return errExplorerNetworkOperation
	}
	// Never pass a UNC here: that would cancel other deviceless sessions.
	// Only forget this drive. Keep it connected if files are still open.
	const updateProfile = 1
	letter, _ := windows.UTF16PtrFromString(drive)
	status, _, _ := explorerWNetCancel.Call(uintptr(unsafe.Pointer(letter)), updateProfile, 0)
	if status == uintptr(windows.ERROR_NOT_CONNECTED) {
		// Windows may return NOT_CONNECTED even after forgetting an
		// offline mapping. Verify removal rather than trying to force it.
		key, err := registry.OpenKey(registry.CURRENT_USER, "Network\\"+drive[:1], registry.QUERY_VALUE)
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		if err == nil {
			key.Close()
		}
	}
	return explorerNetworkStatus(status)
}

func (explorerMPRProvider) dialog() (bool, error) {
	if explorerWNetDialog.Find() != nil {
		return false, errExplorerNetworkOperation
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) { // S_FALSE is success
		return false, errExplorerNetworkOperation
	}
	defer windows.CoUninitialize()
	status, _, _ := explorerWNetDialog.Call(0, explorerResourceDisk)
	if uint32(status) == ^uint32(0) || status == uintptr(windows.ERROR_CANCELLED) {
		return true, nil
	}
	return false, explorerNetworkStatus(status)
}

// Use fixed, translatable messages. Provider-supplied details can contain
// account names, remote URLs, or credential prompts.
func explorerNetworkStatus(status uintptr) error {
	switch syscall.Errno(status) {
	case 0:
		return nil
	case windows.ERROR_ALREADY_ASSIGNED, windows.ERROR_DEVICE_ALREADY_REMEMBERED:
		return errExplorerDriveTaken
	case windows.ERROR_NOT_CONNECTED:
		return errExplorerMappingChanged
	case windows.ERROR_SESSION_CREDENTIAL_CONFLICT:
		return errors.New("该服务器已有其他账号的连接，请先在 Windows 中确认并断开冲突的连接")
	case windows.ERROR_INVALID_PASSWORD, windows.ERROR_LOGON_FAILURE, windows.ERROR_BAD_USERNAME, windows.ERROR_ACCESS_DENIED,
		windows.ERROR_NETWORK_ACCESS_DENIED, windows.ERROR_PASSWORD_EXPIRED, windows.ERROR_NOT_AUTHENTICATED:
		return errors.New("用户名或密码错误，或没有访问权限")
	case windows.ERROR_BAD_NET_NAME, windows.ERROR_BAD_NETPATH, windows.ERROR_NO_NETWORK, windows.ERROR_NO_NET_OR_BAD_PATH,
		windows.ERROR_NETWORK_UNREACHABLE, windows.ERROR_HOST_UNREACHABLE, windows.ERROR_CONNECTION_REFUSED:
		return errors.New("无法访问网络位置，请检查地址和网络连接")
	case windows.ERROR_OPEN_FILES, windows.ERROR_DEVICE_IN_USE, windows.ERROR_ACTIVE_CONNECTIONS:
		return errors.New("网络驱动器仍在使用中，请关闭相关文件后重试")
	default:
		return errExplorerNetworkOperation
	}
}
