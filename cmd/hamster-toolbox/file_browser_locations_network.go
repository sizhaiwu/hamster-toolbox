package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"sync"
	"unicode"
)

// Only the connection action can receive credentials. Never return this
// request, put it in preferences or include it in a diagnostic.
type explorerLocationRequest struct {
	Action, Path, Drive, Username, Password string
	Remember                                bool
}

func readExplorerLocationRequest(body io.Reader) (explorerLocationRequest, error) {
	var req explorerLocationRequest
	invalid := errors.New("网络位置参数无效")
	raw, err := io.ReadAll(body) // already limited by fileBrowser.dispatch
	defer clear(raw)
	var header struct{ Action string }
	if err != nil || json.Unmarshal(raw, &header) != nil {
		return req, invalid
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	switch header.Action {
	case "connect":
		err = decoder.Decode(&req)
	case "disconnect":
		var pair struct{ Action, Path, Drive string }
		err = decoder.Decode(&pair)
		req.Action, req.Path, req.Drive = pair.Action, pair.Path, pair.Drive
	case "list", "dialog":
		err = decoder.Decode(&header)
		req.Action = header.Action
	default:
		var location struct{ Action, Path string }
		err = decoder.Decode(&location)
		req.Action, req.Path = location.Action, location.Path
	}
	if err != nil {
		return explorerLocationRequest{}, invalid
	}
	return req, nil
}

type explorerNetworkResult struct {
	Path, Warning string
	Cancelled     bool
}

type explorerNetworkMapping struct {
	explorerSystemFavorite
	Drive, Remote string
}

type explorerNetworkDrives struct {
	Mapped    []explorerNetworkMapping
	Available []string
}

// Keep the OS calls behind a small boundary so tests never map or disconnect
// a real drive, write a credential, or display an interactive system dialog.
type explorerNetworkProvider interface {
	drives() explorerNetworkDrives
	connect(remote, drive, username, password string, serverOnly bool) error
	remember(host, username, password string) error
	disconnect(drive string) error
	dialog() (cancelled bool, err error)
}

var (
	explorerNetworkChange       sync.Mutex
	errExplorerDriveTaken       = errors.New("该盘符已被占用，请刷新后重新选择")
	errExplorerMappingChanged   = errors.New("网络映射已变化，请刷新后重试")
	errExplorerNetworkOperation = errors.New("Windows 无法完成网络操作，请使用系统映射对话框重试")
)

func explorerMappedTarget(target string) string {
	if remote, parts, err := explorerNetworkPath(target); err == nil && len(parts) >= 2 {
		return remote
	}
	// A WebDAV mapping may be stored as an HTTPS URL but reported as UNC.
	if remote, err := explorerWebDAVPath(target); err == nil {
		return remote
	}
	return ""
}

// The registry and MPR can spell the server and share differently. Keep
// comparing the remaining components exactly, including WebDAV path case.
func sameExplorerMappedTarget(a, b string) bool {
	parts := func(target string) []string {
		return strings.SplitN(strings.TrimPrefix(explorerMappedTarget(target), "\\\\"), "\\", 3)
	}
	x, y := parts(a), parts(b)
	return len(x) >= 2 && len(x) == len(y) && strings.EqualFold(x[0], y[0]) &&
		strings.EqualFold(x[1], y[1]) && slices.Equal(x[2:], y[2:])
}

// occupied includes local and network drives. A disconnected or unsupported
// mapping also reserves its letter, even if we cannot safely expose its target.
func explorerNetworkDriveList(occupied uint32, targets map[string]string) explorerNetworkDrives {
	drives := explorerNetworkDrives{Mapped: []explorerNetworkMapping{}, Available: []string{}}
	for i := 0; i < 26; i++ {
		drive := string(rune('A'+i)) + ":"
		target, mapped := targets[drive]
		if !mapped {
			if occupied&(1<<i) == 0 {
				drives.Available = append(drives.Available, drive)
			}
			continue
		}
		remote := explorerMappedTarget(target)
		if remote == "" {
			continue
		}
		drives.Mapped = append(drives.Mapped, explorerNetworkMapping{
			explorerSystemFavorite: explorerSystemFavorite{Path: drive + "\\", Name: drive + " · " + remote, Kind: "drive"},
			Drive:                  drive, Remote: remote,
		})
	}
	slices.Reverse(drives.Available)
	return drives
}

func (b *fileBrowser) explorerNetworkAction(req explorerLocationRequest, provider explorerNetworkProvider) (result explorerNetworkResult, err error) {
	if provider == nil {
		return result, errors.New("网络位置参数无效")
	}
	if !explorerNetworkChange.TryLock() {
		return result, errors.New("正在处理其他网络连接，请稍后重试")
	}
	defer explorerNetworkChange.Unlock()

	drive := strings.ToUpper(req.Drive)
	if (drive != "" || req.Action == "disconnect") && (len(req.Drive) != 2 || !validExplorerDriveRoot(drive+"\\")) {
		return result, errors.New("请选择有效的盘符")
	}
	switch req.Action {
	case "dialog":
		result.Cancelled, err = provider.dialog()
		return result, err
	case "disconnect":
		// Require a fresh, matching pair. Passing only the letter could
		// disconnect a completely different drive after an external change.
		for _, mapping := range provider.drives().Mapped {
			if mapping.Drive == drive && sameExplorerMappedTarget(mapping.Remote, req.Path) {
				return result, provider.disconnect(drive)
			}
		}
		return result, errExplorerMappingChanged
	case "connect":
	default:
		return result, errors.New("未识别的网络位置操作")
	}

	user := strings.TrimSpace(req.Username)
	if len(req.Username) > 1024 || len(req.Password) > 4096 || strings.ContainsFunc(req.Username, unicode.IsControl) ||
		strings.ContainsRune(req.Password, 0) || user == ".\\" ||
		user == "" && (req.Username != "" || req.Password != "") || req.Remember && (user == "" || req.Password == "") {
		return result, errors.New("请输入有效的用户名和密码")
	}
	var remote, host string
	var serverOnly bool
	path := strings.TrimSpace(req.Path)
	if strings.HasPrefix(strings.ToLower(path), "https://") {
		if drive == "" {
			return result, errors.New("WebDAV 连接需要选择盘符")
		}
		if req.Remember {
			return result, errors.New("WebDAV 不支持记住凭据")
		}
		remote, err = explorerWebDAVPath(req.Path)
		if err != nil {
			return result, err
		}
	} else {
		var parts []string
		path, parts, err = explorerNetworkPath(req.Path)
		if err != nil {
			return result, err
		}
		remote, host, serverOnly = path, parts[0], len(parts) == 1
		if serverOnly {
			if drive != "" {
				return result, errors.New("映射盘符需要指定共享文件夹")
			}
			// Authenticate share enumeration, never offer IPC$ as a folder.
			remote += "\\IPC$"
		} else if drive == "" {
			// A deviceless SMB session authenticates to the share root.
			// The bookmark and navigation still include the requested subfolder.
			remote = "\\\\" + host + "\\" + parts[1]
		}
	}
	if drive != "" && !slices.Contains(provider.drives().Available, drive) {
		return result, errExplorerDriveTaken
	}
	if err = provider.connect(remote, drive, user, req.Password, serverOnly); err != nil {
		return result, err
	}
	result.Path = path
	// These follow-up failures do not undo a successful Windows connection.
	// A session may already be shared with another application.
	if req.Remember && provider.remember(host, strings.TrimPrefix(user, ".\\"), req.Password) != nil {
		result.Warning = "已连接，但 Windows 未能保存凭据"
	}
	if drive != "" {
		result.Path = drive + "\\"
	} else if _, saveErr := b.updateExplorerNetworkLocations("add", path); saveErr != nil {
		if result.Warning == "" {
			result.Warning = "已连接，但未能保存网络位置"
		} else {
			result.Warning = "已连接，但未能保存凭据和网络位置"
		}
	}
	return result, nil
}
