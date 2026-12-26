package main

import (
	"golang.org/x/sys/windows"
	"os"
	"runtime"
	"testing"
)

func TestDriveProtectionShellProperty(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := shortcutInitialize.Call(0, 2)
	if int32(hr) < 0 {
		t.Skip("COM unavailable")
	}
	defer shortcutUninitialize.Call()
	path := os.Getenv("SystemDrive") + "\\"
	if !validExplorerDriveRoot(path) {
		t.Skip("no local system drive")
	}
	root, _ := windows.UTF16PtrFromString(path)
	value, ok := explorerProtectionValue(root)
	t.Logf("Shell property available=%v value=%d", ok, value)
	if ok && value == 6 {
		t.Fatal("system drive reported locked")
	}
	if explorerDriveState(path) != "ready" {
		t.Fatal("running system drive unavailable")
	}
}
func TestBitLockerDriveGuard(t *testing.T) {
	for _, path := range []string{"", "C:", "c:\\", "C:\\foo", "\\\\server\\share", "C:/", "1:\\", "C:\\..\\", "D:\\ /foo"} {
		if _, err := explorerBitLockerDrives(explorerShellInput{Action: "drive-unlock", Paths: []string{path}}); err == nil {
			t.Fatalf("accepted %q", path)
		}
	}
}
