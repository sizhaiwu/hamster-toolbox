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
var shellUser = windows.NewLazySystemDLL("user32.dll")
var shellFree = shortcutOLE.NewProc("CoTaskMemFree")
var shellFolderIID = windows.GUID{Data1: 0x000214e6, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var shellFolder2IID = windows.GUID{Data1: 0x93f2f68c, Data2: 0x1d1b, Data3: 0x11d3, Data4: [8]byte{0xa3, 0x0e, 0, 0xc0, 0x4f, 0x79, 0xab, 0xd1}}
var shellMenuIID = windows.GUID{Data1: 0x000214e4, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var shellMenu2IID = windows.GUID{Data1: 0x000214f4, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
var errShellChanged = errors.New("系统选项已变化，请重新打开菜单")

func init() {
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
	if input.Action == "menu" || input.Action == "video-cover" {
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
	case "bin", "restore", "bin-delete":
		result.Bin, err = readShellBin(input)
	case "menu", "invoke":
		result.Menu, err = readShellMenu(input, onInvoked)
	default:
		err = errShellRead
	}
	return result, err
}

// Bind the selected siblings to their actual parent shell folder. Relative
// PIDLs point into the absolute lists and must stay alive until menu release.
func readShellMenu(input explorerShellInput, onInvoked func()) ([]explorerShellItem, error) {
	var parent *shortcutCOM
	var children []uintptr
	for i, path := range input.Paths {
		if !filepath.IsAbs(path) || i > 0 && !strings.EqualFold(filepath.Dir(path), filepath.Dir(input.Paths[0])) {
			return nil, errShellRead
		}
		name, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return nil, errShellRead
		}
		var pidl, child uintptr
		hr, _, _ := shell32Explorer.NewProc("SHParseDisplayName").Call(uintptr(unsafe.Pointer(name)), 0, uintptr(unsafe.Pointer(&pidl)), 0, 0)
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
			child, _, _ = shell32Explorer.NewProc("ILFindLastID").Call(pidl)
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
	walker := shellMenuWalker{dynamic: dynamic, commands: make(map[string]uintptr), budget: 360, icons: input.Action == "menu"}
	entries := walker.read(handle, "", 0)
	if input.Action == "invoke" {
		offset, ok := walker.commands[input.Key]
		if !ok || offset == 0 {
			return nil, errShellChanged
		}
		return nil, invokeShellMenu(menu, offset-1, onInvoked)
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
	dynamic  *shortcutCOM
	commands map[string]uintptr
	budget   int
	icons    bool
}
type nativeMenuInfo struct {
	Size, Mask, Kind, State, ID   uint32
	Sub, Checked, Unchecked, Data uintptr
	Text                          *uint16
	Length                        uint32
	Bitmap                        uintptr
}

func (w *shellMenuWalker) read(handle uintptr, prefix string, depth int) []explorerShellItem {
	var result []explorerShellItem
	n, _, _ := shellUser.NewProc("GetMenuItemCount").Call(handle)
	for i := 0; i < int(int32(n)) && w.budget > 0; i++ {
		w.budget--
		var buf [512]uint16
		info := nativeMenuInfo{Mask: 0x1c7, Text: &buf[0], Length: uint32(len(buf) - 1)}
		info.Size = uint32(unsafe.Sizeof(info))
		ok, _, _ := shellUser.NewProc("GetMenuItemInfoW").Call(handle, uintptr(i), 1, uintptr(unsafe.Pointer(&info)))
		if ok == 0 || info.Kind&0x800 != 0 {
			continue
		}
		label, _, _ := strings.Cut(windows.UTF16ToString(buf[:]), "\t")
		label = strings.TrimSpace(strings.NewReplacer("&&", "&", "&", "").Replace(label))
		if label == "" {
			continue
		}
		path := prefix + "\x00" + label
		entry := explorerShellItem{Key: shellKey(path), Label: label, Disabled: info.State&3 != 0}
		if info.Sub != 0 {
			if depth >= 3 || entry.Disabled {
				continue
			}
			if w.dynamic != nil {
				// WM_INITMENUPOPUP lets Shell extensions populate lazy submenus.
				syscall.SyscallN(w.dynamic.table[6], uintptr(unsafe.Pointer(w.dynamic)), 0x117, info.Sub, uintptr(i))
			}
			entry.Children = w.read(info.Sub, path, depth+1)
			if len(entry.Children) == 0 {
				continue
			}
		} else {
			if info.ID < 1 || info.ID > 0x7fff {
				continue
			}
			if _, duplicate := w.commands[entry.Key]; duplicate {
				w.commands[entry.Key] = 0
				continue
			}
			if !entry.Disabled {
				w.commands[entry.Key] = uintptr(info.ID)
			}
		}
		if w.icons {
			entry.Icon = shellMenuIcon(info.Bitmap)
		}
		result = append(result, entry)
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
