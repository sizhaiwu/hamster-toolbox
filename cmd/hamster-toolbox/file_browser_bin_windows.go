//go:build windows

package main

import (
	"errors"
	"math"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var shellStrRet = windows.NewLazySystemDLL("shlwapi.dll").NewProc("StrRetToBufW")

// The recycle bin is a virtual Shell folder. Ask Windows for display values
// and opaque item identities, never edit the underlying $I / $R records.
func readShellBin(input explorerShellInput) ([]explorerBinItem, error) {
	var pidl uintptr
	hr, _, _ := shell32Explorer.NewProc("SHGetSpecialFolderLocation").Call(0, 10, uintptr(unsafe.Pointer(&pidl)))
	if int32(hr) < 0 || pidl == 0 {
		return nil, errShellRead
	}
	defer shellFree.Call(pidl)
	var desktop, bin, enum *shortcutCOM
	hr, _, _ = shell32Explorer.NewProc("SHGetDesktopFolder").Call(uintptr(unsafe.Pointer(&desktop)))
	if int32(hr) < 0 || desktop == nil {
		return nil, errShellRead
	}
	defer shellRelease(desktop)
	hr, _, _ = syscall.SyscallN(desktop.table[5], uintptr(unsafe.Pointer(desktop)), pidl, 0, uintptr(unsafe.Pointer(&shellFolder2IID)), uintptr(unsafe.Pointer(&bin)))
	if int32(hr) < 0 || bin == nil {
		return nil, errShellRead
	}
	defer shellRelease(bin)
	hr, _, _ = syscall.SyscallN(bin.table[4], uintptr(unsafe.Pointer(bin)), 0, 0x20|0x40|0x80, uintptr(unsafe.Pointer(&enum)))
	if int32(hr) < 0 {
		return nil, errShellRead
	}
	if enum != nil {
		defer shellRelease(enum)
	}
	next := func() (uintptr, error) {
		if enum == nil {
			return 0, nil
		}
		var child uintptr
		hr, _, _ := syscall.SyscallN(enum.table[3], uintptr(unsafe.Pointer(enum)), 1, uintptr(unsafe.Pointer(&child)), 0)
		if hr == 1 && child == 0 { // S_FALSE, no more items.
			return 0, nil
		}
		if hr != 0 || child == 0 {
			return 0, errShellRead
		}
		return child, nil
	}
	if input.Action == "bin-delete" && !input.Confirmed {
		return nil, errors.New("操作参数无效")
	}
	if input.Action == "restore" || input.Action == "bin-delete" {
		return nil, withBinSelection(input.Keys, next,
			func(child uintptr) string { return describeRecycled(bin, child, false).Key },
			func(child uintptr) { shellFree.Call(child) },
			func(children []uintptr) error { return invokeBinSelection(bin, children, input.Action) })
	}
	var items []explorerBinItem
	for {
		child, err := next()
		if err != nil {
			return nil, err
		}
		if child == 0 {
			break
		}
		entry := describeRecycled(bin, child, true)
		shellFree.Call(child)
		if entry.Name == "" {
			continue
		}
		if !entry.Dir {
			entry.Kind = browserKind(entry.Name)
		}
		if entry.Kind != "image" && entry.Kind != "video" {
			entry.MediaPath = ""
		}
		items = append(items, entry)
	}
	return items, nil
}

// Keep only the selected PIDLs alive until the native multi-selection menu
// has been released. An incomplete or ambiguous match aborts the entire batch.
func withBinSelection(keys []string, next func() (uintptr, error), identify func(uintptr) string, release func(uintptr), invoke func([]uintptr) error) error {
	index, err := binKeyIndex(keys)
	if err != nil {
		return err
	}
	children := make([]uintptr, len(keys))
	defer func() {
		for _, child := range children {
			if child != 0 {
				release(child)
			}
		}
	}()
	matched := 0
	for {
		child, err := next()
		if err != nil {
			return err
		}
		if child == 0 {
			break
		}
		i, selected := index[identify(child)]
		if !selected {
			release(child)
			continue
		}
		if children[i] != 0 {
			release(child)
			return errors.New("回收站内容已变化，请刷新")
		}
		children[i] = child
		matched++
	}
	if matched != len(keys) {
		return errors.New("回收站内容已变化，请刷新")
	}
	return invoke(children)
}

type binFileOperation struct{ table *[23]uintptr }

// The toolbox already confirmed this exact selection. Use the virtual Shell
// items and never delete filesystem paths, or dispatch the "delete" verb
// (which asks for a second confirmation in Windows Explorer).
func deleteBinSelection(bin *shortcutCOM, children []uintptr) error {
	if bin == nil || len(children) == 0 || len(children) > maxBinSelection {
		return errShellRead
	}
	var items *shortcutCOM
	hr, _, _ := shell32Explorer.NewProc("SHCreateShellItemArray").Call(
		0, uintptr(unsafe.Pointer(bin)), uintptr(len(children)), uintptr(unsafe.Pointer(&children[0])), uintptr(unsafe.Pointer(&items)))
	if int32(hr) < 0 || items == nil {
		return errShellRead
	}
	defer shellRelease(items)

	clsid, _ := windows.GUIDFromString("{3AD05575-8857-4850-9277-11B85BDB8E09}")
	iid, _ := windows.GUIDFromString("{947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8}")
	var op *binFileOperation
	hr, _, _ = shortcutCreate.Call(uintptr(unsafe.Pointer(&clsid)), 0, 1, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&op)))
	if int32(hr) < 0 || op == nil {
		return errShellRead
	}
	defer syscall.SyscallN(op.table[2], uintptr(unsafe.Pointer(op)))
	return performBinDelete(op, items)
}

func performBinDelete(op *binFileOperation, items *shortcutCOM) error {
	this := uintptr(unsafe.Pointer(op))
	// IFileOperation: silent, no confirmation, no error dialogs, stop on
	// first error and do not include associated items outside the selection.
	const flags = 0x0004 | 0x0010 | 0x0400 | 0x2000 | 0x00100000
	hr, _, _ := syscall.SyscallN(op.table[5], this, flags) // SetOperationFlags
	if int32(hr) < 0 {
		return errShellRead
	}
	hr, _, _ = syscall.SyscallN(op.table[19], this, uintptr(unsafe.Pointer(items))) // DeleteItems
	if int32(hr) < 0 {
		return errShellRead
	}
	hr, _, _ = syscall.SyscallN(op.table[21], this) // PerformOperations
	var aborted int32
	status, _, _ := syscall.SyscallN(op.table[22], this, uintptr(unsafe.Pointer(&aborted)))
	if int32(hr) < 0 || int32(status) < 0 || aborted != 0 {
		return errors.New("系统操作未完成")
	}
	return nil
}

func invokeBinSelection(bin *shortcutCOM, children []uintptr, action string) error {
	if action == "bin-delete" {
		return deleteBinSelection(bin, children)
	}
	if action != "restore" {
		return errShellRead
	}
	menu, err := shellContext(bin, children)
	if err != nil {
		return err
	}
	defer shellRelease(menu)
	handle, err := queryShellMenu(menu)
	if err != nil {
		return err
	}
	defer shellUser.NewProc("DestroyMenu").Call(handle)
	verb, _ := windows.BytePtrFromString("undelete")
	return invokeShellMenu(menu, uintptr(unsafe.Pointer(verb)), nil)
}

func describeRecycled(bin *shortcutCOM, child uintptr, listing bool) explorerBinItem {
	detail := func(index int) string {
		// SHELLDETAILS begins with two 32-bit integers followed by STRRET.
		var storage [40]uint64
		start := unsafe.Pointer(&storage[0])
		var ret uintptr
		if index < 0 {
			ret, _, _ = syscall.SyscallN(bin.table[11], uintptr(unsafe.Pointer(bin)), child, 0x8000, uintptr(start))
		} else {
			ret, _, _ = syscall.SyscallN(bin.table[18], uintptr(unsafe.Pointer(bin)), child, uintptr(index), uintptr(start))
			start = unsafe.Add(start, 8)
		}
		if int32(ret) < 0 {
			return ""
		}
		var text [4096]uint16
		ret, _, _ = shellStrRet.Call(uintptr(start), child, uintptr(unsafe.Pointer(&text[0])), uintptr(len(text)))
		if int32(ret) < 0 {
			return ""
		}
		return windows.UTF16ToString(text[:])
	}
	entry := explorerBinItem{Name: detail(0), Location: detail(1), Deleted: detail(2)}
	if listing {
		entry.Size = detail(3)
		entry.Bytes = binNumber(bin, child, 3)
		entry.DeletedAt = binNumber(bin, child, 2)
	}
	var attrs uint32 = 0x20000000
	hr, _, _ := syscall.SyscallN(bin.table[9], uintptr(unsafe.Pointer(bin)), 1, uintptr(unsafe.Pointer(&child)), uintptr(unsafe.Pointer(&attrs)))
	entry.Dir = int32(hr) >= 0 && attrs&0x20000000 != 0
	parsing := detail(-1)
	if parsing != "" {
		if ext := filepath.Ext(parsing); !entry.Dir && ext != "" && !strings.HasSuffix(strings.ToLower(entry.Name), strings.ToLower(ext)) && filepath.IsAbs(parsing) {
			entry.Name += ext
		}
		entry.MediaPath = parsing
		entry.Key = shellKey(parsing + "\x00" + entry.Location + "\x00" + entry.Deleted + "\x00" + entry.Name)
	}
	return entry
}

var shellVariantClear = windows.NewLazySystemDLL("oleaut32.dll").NewProc("VariantClear")

// GetDetailsOf is localized and rounded. Sort on the typed Shell column
// instead of parsing units, date formats and bidi markers from its text.
func binNumber(bin *shortcutCOM, child uintptr, index uintptr) *int64 {
	var key [5]uint32
	hr, _, _ := syscall.SyscallN(bin.table[19], uintptr(unsafe.Pointer(bin)), index, uintptr(unsafe.Pointer(&key)))
	if int32(hr) < 0 {
		return nil
	}
	var value [3]uint64
	hr, _, _ = syscall.SyscallN(bin.table[17], uintptr(unsafe.Pointer(bin)), child, uintptr(unsafe.Pointer(&key)), uintptr(unsafe.Pointer(&value)))
	if int32(hr) < 0 {
		return nil
	}
	defer shellVariantClear.Call(uintptr(unsafe.Pointer(&value)))
	n := int64(value[1])
	switch uint16(value[0]) {
	case 7:
		n = int64((math.Float64frombits(value[1]) - 25569) * 86400000)
	case 64:
		n = n/10000 - 11644473600000
	case 3, 19:
		n = int64(uint32(n))
	case 20, 21:
	default:
		return nil
	}
	return &n
}
