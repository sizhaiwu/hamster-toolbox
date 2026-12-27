//go:build windows

package main

import (
	"slices"
	"syscall"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Use private HMENUs and a fake IContextMenu2. No extension or command runs.
func TestShellMenuWalkerBranches(t *testing.T) {
	popup := func() uintptr {
		h, _, err := shellUser.NewProc("CreatePopupMenu").Call()
		if h == 0 {
			t.Fatal(err)
		}
		return h
	}
	add := func(parent, flags, id uintptr, label string) {
		name, _ := windows.UTF16PtrFromString(label)
		if ok, _, err := shellUser.NewProc("AppendMenuW").Call(parent, flags, id, uintptr(unsafe.Pointer(name))); ok == 0 {
			t.Error(err)
		}
	}
	const submenu = 0x10
	root, archive, other := popup(), popup(), popup()
	defer shellUser.NewProc("DestroyMenu").Call(root)
	add(root, 0, 1, "&Open")
	add(root, submenu, archive, "WinRAR")
	add(root, submenu, other, "Other")
	add(other, 0, 2, "Extract")

	var initialized []uintptr
	dynamic := &shortcutCOM{table: new([21]uintptr)}
	dynamic.table[6] = syscall.NewCallback(func(_ uintptr, msg, handle, position uintptr) uintptr {
		if msg != 0x117 {
			t.Errorf("unexpected message %#x", msg)
		}
		initialized = append(initialized, handle)
		return 0
	})
	read := func(input explorerShellInput, wantID uintptr, wantPopups ...uintptr) []explorerShellItem {
		t.Helper()
		initialized = nil
		walker := shellMenuWalker{input: input, dynamic: dynamic, budget: 360}
		items := walker.read(root, "", 0)
		if walker.command != wantID || !slices.Equal(initialized, wantPopups) {
			t.Fatalf("%+v: command %d, popups %v, want %d, %v", input, walker.command, initialized, wantID, wantPopups)
		}
		return items
	}
	multi := explorerShellInput{Action: "menu", Paths: []string{"a.rar", "b.rar"}}
	top := read(multi, 0)
	if len(top) != 3 || top[0].Deferred || !top[1].Deferred || !top[2].Deferred || len(top[2].Children) != 0 {
		t.Fatalf("expected the empty placeholder and populated popup to be deferred: %+v", top)
	}
	nested := popup()
	add(archive, submenu, nested, "Tools")
	add(nested, 0, 3, "Extract")
	multi.Key = top[1].Key
	branch := read(multi, 0, archive, nested)
	if len(branch) != 1 || branch[0].Deferred || len(branch[0].Children) != 1 || branch[0].Children[0].Key != shellKey("\x00WinRAR\x00Tools\x00Extract") {
		t.Fatalf("unexpected branch: %+v", branch)
	}
	full := read(explorerShellInput{Action: "menu", Paths: []string{"a.rar"}}, 0, archive, nested, other)
	if len(full) != 3 || len(full[1].Children) != 1 || len(full[2].Children) != 1 {
		t.Fatalf("incomplete single selection menu: %+v", full)
	}
	open, group, extract := top[0].Key, top[1].Key, branch[0].Children[0].Key
	for _, key := range []string{open, extract} {
		multi.Key = key
		if items := read(multi, 0); len(items) != 0 {
			t.Fatalf("queried a non-group key, got %+v", items)
		}
	}
	read(explorerShellInput{Action: "invoke", Key: open, Group: open}, 1)
	read(explorerShellInput{Action: "invoke", Key: group, Group: group}, 0)
	read(explorerShellInput{Action: "invoke", Key: extract, Group: group}, 3, archive, nested)
	read(explorerShellInput{Action: "invoke", Key: extract, Group: top[2].Key}, 0, other)
	read(explorerShellInput{Action: "invoke", Key: extract}, 3, archive, nested, other)
	add(root, 0, 5, "Open")
	read(explorerShellInput{Action: "invoke", Key: open, Group: open}, 0)
	add(nested, 0, 4, "&Extract")
	read(explorerShellInput{Action: "invoke", Key: extract, Group: group}, 0, archive, nested)
	add(root, submenu, popup(), "Win&RAR")
	read(explorerShellInput{Action: "invoke", Key: extract, Group: group}, 0)
}
