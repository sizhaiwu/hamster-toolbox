//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestLocalTerminalDisconnectCleansChildren(t *testing.T) {
	m := newServerManager(t.TempDir())
	defer m.closeOwner("")
	session, e := m.connectLocal(context.Background(), "child-qa", "powershell", "", 100, 30)
	if e != nil {
		t.Fatal(e)
	}
	defer m.drop(session)
	time.Sleep(time.Second)
	marker := filepath.Join(t.TempDir(), "owned-child.pid")
	command := fmt.Sprintf("$p=Start-Process -FilePath $env:ComSpec -ArgumentList '/D /C ping -n 120 127.0.0.1 >nul' -WindowStyle Hidden -PassThru; Set-Content -LiteralPath '%s' -Value $p.Id\r", strings.ReplaceAll(marker, "'", "''"))
	if _, e = session.stdin.Write([]byte(command)); e != nil {
		t.Fatal(e)
	}
	var pid int
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(marker); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(b)))
			if pid > 0 {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	if pid == 0 {
		t.Fatal("owned child did not start")
	}
	handle, e := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if e != nil {
		t.Fatal(e)
	}
	defer windows.CloseHandle(handle)
	m.drop(session)
	result, e := windows.WaitForSingleObject(handle, 5000)
	if e != nil || result != windows.WAIT_OBJECT_0 {
		t.Fatalf("owned child survived disconnect: %d %v", result, e)
	}
}
