//go:build windows

package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var shell32Explorer = windows.NewLazySystemDLL("shell32.dll")
var shellAssociationRisk = windows.NewLazySystemDLL("shlwapi.dll").NewProc("AssocIsDangerous")
var shellUser = windows.NewLazySystemDLL("user32.dll")
var shellFree = shortcutOLE.NewProc("CoTaskMemFree")
var shellParseName = shell32Explorer.NewProc("SHParseDisplayName")
var shellLastID = shell32Explorer.NewProc("ILFindLastID")
var shellItemCount = shellUser.NewProc("GetMenuItemCount")
var shellItemInfo = shellUser.NewProc("GetMenuItemInfoW")
var shellLabel = strings.NewReplacer("&&", "&", "&", "")
var shellFolderIID = windows.GUID{Data1: 0x000214e6, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var shellFolder2IID = windows.GUID{Data1: 0x93f2f68c, Data2: 0x1d1b, Data3: 0x11d3, Data4: [8]byte{0xa3, 0x0e, 0, 0xc0, 0x4f, 0x79, 0xab, 0xd1}}
var shellMenuIID = windows.GUID{Data1: 0x000214e4, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var shellMenu2IID = windows.GUID{Data1: 0x000214f4, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var errShellChanged = errors.New("系统选项已变化，请重新打开菜单")

func init() {
	doubleClickTime := shellUser.NewProc("GetDoubleClickTime")
	explorerDoubleClickMS = func() uint32 {
		ms, _, _ := doubleClickTime.Call()
		return uint32(ms)
	}
	configureExplorerShell = func(cmd *exec.Cmd) {
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	}
	if len(os.Args) != 2 || os.Args[1] != "explorer-shell-worker" {
		return
	}
	var input explorerShellInput
	decoder := json.NewDecoder(os.Stdin)
	if decoder.Decode(&input) != nil {
		os.Exit(2)
	}
	encoder := json.NewEncoder(os.Stdout)
	if input.Action == "menu" || input.Action == "video-cover" || input.Action == "shortcut-icons" {
		serveShellReads(input, decoder, encoder, handleExplorerShell)
		os.Exit(0)
	}
	replied := false
	result, err := handleExplorerShell(input, func() {
		_ = encoder.Encode(explorerShellResult{})
		replied = true
	})
	if err != nil {
		result.Error = err.Error()
	}
	if !replied {
		_ = encoder.Encode(result)
	}
	os.Exit(0)
}

func shellKey(s string) string      { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
func shellRelease(obj *shortcutCOM) { syscall.SyscallN(obj.table[2], uintptr(unsafe.Pointer(obj))) }

func handleExplorerShell(input explorerShellInput, onInvoked func()) (result explorerShellResult, err error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := shortcutInitialize.Call(0, 2)
	if int32(hr) < 0 {
		return result, errShellRead
	}
	defer shortcutUninitialize.Call()
	switch input.Action {
	case "shortcut-icons":
		if len(input.Paths) > 16 {
			return result, errShellRead
		}
		for _, path := range input.Paths {
			result.Icons = append(result.Icons, windowsShortcutIcon(path))
		}
		return result, nil
	case "open-shortcut":
		if len(input.Paths) != 1 {
			return result, errShellRead
		}
		return openWindowsShortcut(input.Paths[0])
	case "open-default":
		if len(input.Paths) != 1 || !filepath.IsAbs(input.Paths[0]) || !defaultApplicationDocument(input.Paths[0]) {
			return result, errShellRead
		}
		// Windows also flags some third-party archive associations (notably RAR and 7z).
		// Keep recognized data formats usable, and consult the Shell for unknown types.
		if browserKind(input.Paths[0]) == "file" {
			ext, err := windows.UTF16PtrFromString(filepath.Ext(input.Paths[0]))
			if err != nil || shellAssociationRisk.Find() != nil {
				return explorerShellResult{Preview: true}, nil
			}
			risk, _, _ := shellAssociationRisk.Call(uintptr(unsafe.Pointer(ext)))
			if risk != 0 {
				return explorerShellResult{Preview: true}, nil
			}
		}
		file, err := windows.UTF16PtrFromString(input.Paths[0])
		if err != nil {
			return result, err
		}
		// Let Windows resolve the association. Never build a command line from the file name.
		err = windows.ShellExecute(0, nil, file, nil, nil, windows.SW_SHOWNORMAL)
		if errors.Is(err, windows.ERROR_NO_ASSOCIATION) || errors.Is(err, syscall.Errno(31)) {
			return explorerShellResult{Preview: true}, nil
		}
		return result, err
	case "properties", "permissions":
		if len(input.Paths) != 1 {
			return result, errShellRead
		}
		err = openExplorerPropertySheet(input.Paths[0], input.Action == "permissions", onInvoked)
	case "video-cover":
		if len(input.Paths) != 1 {
			return result, errShellRead
		}
		result.Cover = windowsVideoCover(input.Paths[0])
	case "drive-status", "drive-unlock":
		return explorerBitLockerDrives(input)
	case "open-bin":
		system, err := windows.GetWindowsDirectory()
		if err != nil {
			return result, errShellRead
		}
		cmd := exec.Command(filepath.Join(system, "explorer.exe"), "shell:RecycleBinFolder")
		return result, cmd.Start()
	case "bin", "bin-snapshot", "restore", "bin-delete":
		result, err = readShellBin(input)
	case "menu", "invoke":
		result.Menu, err = readShellMenu(input, onInvoked)
	default:
		err = errShellRead
	}
	return result, err
}

// SHObjectProperties matches the localized caption, not the English verb.
// Follow Windows' display language independently of the toolbox language.
func securityPageName(lang uint16) string {
	switch lang {
	case 0x0404, 0x0c04, 0x1404:
		return "安全性"
	}
	switch lang & 0x3ff {
	case 0x04:
		return "安全"
	case 0x11:
		return "セキュリティ"
	case 0x12:
		return "보안"
	case 0x07:
		return "Sicherheit"
	case 0x0c:
		return "Sécurité"
	case 0x0a:
		return "Seguridad"
	case 0x10:
		return "Sicurezza"
	case 0x16:
		return "Segurança"
	case 0x19:
		return "Безопасность"
	default:
		return "Security"
	}
}

func openExplorerPropertySheet(path string, security bool, onInvoked func()) error {
	object, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return errShellRead
	}
	var page *uint16
	if security {
		lang, _, _ := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetUserDefaultUILanguage").Call()
		page, _ = windows.UTF16PtrFromString(securityPageName(uint16(lang)))
	}
	const shopFilePath = 2
	show := shell32Explorer.NewProc("SHObjectProperties")
	if show.Find() != nil {
		return errShellRead
	}
	ok, _, _ := show.Call(0, shopFilePath, uintptr(unsafe.Pointer(object)), uintptr(unsafe.Pointer(page)))
	if ok == 0 {
		return errors.New("无法打开 Windows 属性")
	}
	if onInvoked != nil {
		onInvoked()
	}
	pumpShellMessages(onInvoked != nil)
	return nil
}

// Bind the selected siblings to their actual parent shell folder. Relative
// PIDLs point into the absolute lists and must stay alive until menu release.
func readShellMenu(input explorerShellInput, onInvoked func()) ([]explorerShellItem, error) {
	var parent *shortcutCOM
	children := make([]uintptr, 0, len(input.Paths))
	for i, path := range input.Paths {
		if !filepath.IsAbs(path) || i > 0 && !strings.EqualFold(filepath.Dir(path), filepath.Dir(input.Paths[0])) {
			return nil, errShellRead
		}
		name, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return nil, errShellRead
		}
		var pidl, child uintptr
		hr, _, _ := shellParseName.Call(uintptr(unsafe.Pointer(name)), 0, uintptr(unsafe.Pointer(&pidl)), 0, 0)
		if int32(hr) < 0 || pidl == 0 {
			return nil, errShellRead
		}
		defer shellFree.Call(pidl)
		if i == 0 {
			hr, _, _ = shell32Explorer.NewProc("SHBindToParent").Call(pidl, uintptr(unsafe.Pointer(&shellFolderIID)), uintptr(unsafe.Pointer(&parent)), uintptr(unsafe.Pointer(&child)))
			if int32(hr) < 0 || parent == nil {
				return nil, errShellRead
			}
			defer shellRelease(parent)
		} else {
			child, _, _ = shellLastID.Call(pidl)
		}
		if child == 0 {
			return nil, errShellRead
		}
		children = append(children, child)
	}
	if parent == nil {
		return nil, errShellRead
	}
	menu, err := shellContext(parent, children)
	if err != nil {
		return nil, err
	}
	defer shellRelease(menu)
	handle, err := queryShellMenu(menu)
	if err != nil {
		return nil, err
	}
	defer shellUser.NewProc("DestroyMenu").Call(handle)
	var dynamic *shortcutCOM
	syscall.SyscallN(menu.table[0], uintptr(unsafe.Pointer(menu)), uintptr(unsafe.Pointer(&shellMenu2IID)), uintptr(unsafe.Pointer(&dynamic)))
	if dynamic != nil {
		defer shellRelease(dynamic)
	}
	walker := shellMenuWalker{dynamic: dynamic, input: input, budget: 360}
	entries := walker.read(handle, "", 0)
	if input.Action == "invoke" {
		if walker.command == 0 {
			return nil, errShellChanged
		}
		return nil, invokeShellMenu(menu, walker.command-1, onInvoked)
	}
	return entries, nil
}

func shellContext(parent *shortcutCOM, children []uintptr) (*shortcutCOM, error) {
	var menu *shortcutCOM
	hr, _, _ := syscall.SyscallN(parent.table[10], uintptr(unsafe.Pointer(parent)), 0, uintptr(len(children)), uintptr(unsafe.Pointer(&children[0])), uintptr(unsafe.Pointer(&shellMenuIID)), 0, uintptr(unsafe.Pointer(&menu)))
	if int32(hr) < 0 || menu == nil {
		return nil, errShellRead
	}
	return menu, nil
}
func queryShellMenu(menu *shortcutCOM) (uintptr, error) {
	handle, _, _ := shellUser.NewProc("CreatePopupMenu").Call()
	if handle == 0 {
		return 0, errShellRead
	}
	hr, _, _ := syscall.SyscallN(menu.table[3], uintptr(unsafe.Pointer(menu)), handle, 0, 1, 0x7fff, 0)
	if int32(hr) < 0 {
		shellUser.NewProc("DestroyMenu").Call(handle)
		return 0, errShellRead
	}
	return handle, nil
}

type shellMenuWalker struct {
	dynamic *shortcutCOM
	input   explorerShellInput
	budget  int
	command uintptr
}
type nativeMenuInfo struct {
	Size, Mask, Kind, State, ID   uint32
	Sub, Checked, Unchecked, Data uintptr
	Text                          *uint16
	Length                        uint32
	Bitmap                        uintptr
}

type shellMenuRow struct {
	explorerShellItem
	position, id, sub, bitmap uintptr
}

// Keys identify a label path. Check siblings for collisions before expanding
// a submenu or resolving a command, including collisions with disabled items.
func (w *shellMenuWalker) rows(handle uintptr, prefix string) []shellMenuRow {
	var rows []shellMenuRow
	seen := make(map[string]int)
	n, _, _ := shellItemCount.Call(handle)
	if int(int32(n)) > w.budget && w.input.Action == "invoke" {
		// A partial list cannot establish that the selected label is unique.
		w.budget = 0
		return nil
	}
	for i := 0; i < int(int32(n)) && w.budget > 0; i++ {
		w.budget--
		var buf [512]uint16
		info := nativeMenuInfo{Mask: 0x1c7, Text: &buf[0], Length: uint32(len(buf) - 1)}
		info.Size = uint32(unsafe.Sizeof(info))
		ok, _, _ := shellItemInfo.Call(handle, uintptr(i), 1, uintptr(unsafe.Pointer(&info)))
		if ok == 0 || info.Kind&0x800 != 0 {
			continue
		}
		label, _, _ := strings.Cut(windows.UTF16ToString(buf[:]), "\t")
		label = strings.TrimSpace(shellLabel.Replace(label))
		if label == "" {
			continue
		}
		if index, duplicate := seen[label]; duplicate {
			rows[index].Disabled = true
			continue
		}
		seen[label] = len(rows)
		rows = append(rows, shellMenuRow{
			explorerShellItem: explorerShellItem{Key: shellKey(prefix + "\x00" + label), Label: label, Disabled: info.State&3 != 0},
			position:          uintptr(i), id: uintptr(info.ID), sub: info.Sub, bitmap: info.Bitmap,
		})
	}
	return rows
}

func (w *shellMenuWalker) read(handle uintptr, prefix string, depth int) []explorerShellItem {
	var result []explorerShellItem
	reading := w.input.Action == "menu"
	group := w.input.Group
	if reading {
		group = w.input.Key
	}
	for _, row := range w.rows(handle, prefix) {
		entry := row.explorerShellItem
		if depth == 0 && group != "" {
			// Only an invocation with Group == Key targets a top-level leaf.
			wantSubmenu := reading || group != w.input.Key
			if entry.Key != group || (row.sub != 0) != wantSubmenu {
				continue
			}
		}
		if row.sub != 0 {
			if depth >= 3 || entry.Disabled {
				continue
			}
			if depth == 0 && reading && group == "" && len(w.input.Paths) > 1 {
				// Even a completely empty popup may be filled on WM_INITMENUPOPUP.
				entry.Deferred = true
			} else {
				if w.dynamic != nil {
					syscall.SyscallN(w.dynamic.table[6], uintptr(unsafe.Pointer(w.dynamic)), 0x117, row.sub, row.position)
				}
				entry.Children = w.read(row.sub, prefix+"\x00"+entry.Label, depth+1)
				if depth == 0 && reading && group != "" {
					return entry.Children
				}
				if len(entry.Children) == 0 {
					continue
				}
			}
		} else {
			if row.id < 1 || row.id > 0x7fff {
				continue
			}
			if !reading && !entry.Disabled && entry.Key == w.input.Key {
				w.command = row.id
			}
		}
		if reading {
			entry.Icon = shellMenuIcon(row.bitmap)
			result = append(result, entry)
		}
	}
	return result
}

type shellInvokeInfo struct {
	Size, Mask                         uint32
	Owner, Verb, Parameters, Directory uintptr
	Show                               int32
	HotKey                             uint32
	Icon                               uintptr
}

func invokeShellMenu(menu *shortcutCOM, verb uintptr, onInvoked func()) error {
	info := shellInvokeInfo{Mask: 0x100, Verb: verb, Show: 1} // CMIC_MASK_NOASYNC
	info.Size = uint32(unsafe.Sizeof(info))
	hr, _, _ := syscall.SyscallN(menu.table[4], uintptr(unsafe.Pointer(menu)), uintptr(unsafe.Pointer(&info)))
	if int32(hr) < 0 {
		return errors.New("系统操作未完成")
	}
	// Properties and some extensions show their own windows asynchronously.
	// Keep this STA and its COM objects alive while hosting those windows.
	if onInvoked != nil {
		onInvoked()
	}
	pumpShellMessages(onInvoked != nil)
	return nil
}

var shellWindowVisitor = syscall.NewCallback(func(hwnd windows.HWND, found *bool) uintptr {
	var pid uint32
	_, _ = windows.GetWindowThreadProcessId(hwnd, &pid)
	if pid == uint32(os.Getpid()) && windows.IsWindowVisible(hwnd) {
		*found = true // Include owned property sheets on other threads.
		return 0
	}
	return 1
})

func pumpShellMessages(hostDialogs bool) {
	var msg desktopMessageData
	peek, translate, dispatch := shellUser.NewProc("PeekMessageW"), shellUser.NewProc("TranslateMessage"), shellUser.NewProc("DispatchMessageW")
	wait := shellUser.NewProc("MsgWaitForMultipleObjectsEx")
	// Recycle Bin actions retain their original short message drain.
	until := time.Now().Add(500 * time.Millisecond)
	if hostDialogs {
		until = time.Now().Add(2 * time.Second)
	}
	for {
		for i := 0; i < 64; i++ {
			if ok, _, _ := peek.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1); ok == 0 {
				break
			}
			if msg.Message == 0x12 { // WM_QUIT
				return
			}
			translate.Call(uintptr(unsafe.Pointer(&msg)))
			dispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
		if time.Now().After(until) {
			if !hostDialogs {
				return
			}
			var found bool
			_ = windows.EnumWindows(shellWindowVisitor, unsafe.Pointer(&found))
			if !found {
				return
			}
			until = time.Now().Add(250 * time.Millisecond)
		}
		wait.Call(0, 0, 100, 0x04ff, 4) // QS_ALLINPUT | MWMO_INPUTAVAILABLE
	}
}
