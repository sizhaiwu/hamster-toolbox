//go:build windows

package main

import (
	"bufio"
	"context"
	"debug/pe"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
	"unsafe"
)

func TestDesktopGUIAndSingleInstanceIntegration(t *testing.T) {
	exe := os.Getenv("TOOLBOX_DESKTOP_TEST_EXE")
	if exe == "" {
		t.Skip("requires a freshly built GUI test executable")
	}
	binary, err := pe.Open(exe)
	if err != nil {
		t.Fatal(err)
	}
	header, ok := binary.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || header.Subsystem != 2 {
		t.Fatal("desktop executable has a console subsystem")
	}
	binary.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	data := t.TempDir()
	first := exec.CommandContext(ctx, exe, "-tray", "-no-open", "-data", data)
	stdout, err := first.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = first.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if first.ProcessState == nil {
			first.Process.Kill()
			first.Wait()
		}
	}()
	addresses := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if strings.HasPrefix(line, "http://127.0.0.1:") {
				addresses <- line
				return
			}
		}
	}()
	var address string
	select {
	case address = <-addresses:
	case <-ctx.Done():
		t.Fatal("desktop startup did not emit a local URL")
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := http.Client{Timeout: 3 * time.Second, Jar: jar}
	var response *http.Response
	for tries := 0; tries < 20; tries++ {
		response, err = client.Get(address)
		if err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatal(response.StatusCode)
	}
	trayRequest := func(action string) bool {
		u, err := url.Parse(address)
		if err != nil {
			return false
		}
		base := u.Scheme + "://" + u.Host
		body := `{"Action":"` + action + `","ClientID":"` + strings.Repeat("a", 48) + `"}`
		req, err := http.NewRequest("POST", base+"/api/desktop-client", strings.NewReader(body))
		if err != nil {
			return false
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", base)
		req.Header.Set("X-Toolbox-Token", u.Query().Get("session"))
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		defer res.Body.Close()
		return res.StatusCode == http.StatusOK
	}
	// Give the test server a chance to remove its tray icon before exiting.
	defer func() {
		if trayRequest("exit") {
			if err := first.Wait(); err != nil {
				t.Errorf("test service shutdown: %v", err)
			}
		}
	}()
	// Exercise the real static allowlists; DOM mocks do not fetch script tags.
	ownerURL, e := url.Parse(address)
	if e != nil {
		t.Fatal(e)
	}
	ownerURL.Path = "/files/"
	ownerPage, e := client.Get(ownerURL.String())
	if e != nil {
		t.Fatal(e)
	}
	ownerPage.Body.Close()
	if ownerPage.StatusCode != 200 {
		t.Fatal("owner Explorer bootstrap failed", ownerPage.StatusCode)
	}
	for _, path := range []string{"/version-info.js", "/files/version-info.js"} {
		u, e := url.Parse(address)
		if e != nil {
			t.Fatal(e)
		}
		u.Path = path
		u.RawQuery = ""
		asset, e := client.Get(u.String())
		if e != nil {
			t.Fatal(e)
		}
		body, e := io.ReadAll(io.LimitReader(asset.Body, 128<<10))
		asset.Body.Close()
		if e != nil || asset.StatusCode != 200 || !strings.Contains(string(body), "window.toolboxVersion") || !strings.Contains(asset.Header.Get("Content-Type"), "javascript") {
			t.Fatal("version script not served", path, asset.StatusCode, e)
		}
	}
	second := exec.CommandContext(ctx, exe, "-no-open", "-data", data)
	if err = second.Run(); err != nil {
		t.Fatal("duplicate launcher failed", err)
	}
	response, err = client.Get(address)
	if err != nil {
		t.Fatal("original instance stopped", err)
	}
	response.Body.Close()
	if os.Getenv("TOOLBOX_DESKTOP_TRAY_TEST") != "1" {
		return
	}
	// Exercise the actual launcher and claim endpoint on the private -data
	// test window only. Never broadcast messages or restart Explorer.
	key := desktopUTF16(desktopInstanceName(data))
	window := desktopCall("FindWindowW", uintptr(unsafe.Pointer(key)), 0)
	var pid uint32
	desktopCall("GetWindowThreadProcessId", window, uintptr(unsafe.Pointer(&pid)))
	if window == 0 || int(pid) != first.Process.Pid {
		t.Fatal("test tray window not found in the expected process")
	}
	exists := func() bool {
		n := desktopNotifyIcon{Size: uint32(unsafe.Sizeof(desktopNotifyIcon{})), Hwnd: window, ID: 1}
		r, _, _ := desktopShell.NewProc("Shell_NotifyIconW").Call(trayModify, uintptr(unsafe.Pointer(&n)))
		return r != 0
	}
	if !exists() {
		t.Fatal("missing autostart icon")
	}
	created := desktopCall("RegisterWindowMessageW", uintptr(unsafe.Pointer(desktopUTF16("TaskbarCreated"))))
	for i := 0; i < 2; i++ {
		desktopCall("SendMessageW", window, created, 0, 0)
	}
	for _, action := range []string{"tray-claim", "tray-release"} {
		if !trayRequest(action) {
			t.Fatal("test service refused", action)
		}
		want := action == "tray-release"
		for deadline := time.Now().Add(time.Second); exists() != want; {
			if time.Now().After(deadline) {
				t.Fatalf("native icon after %s: visible=%t, want %t", action, !want, want)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
}
