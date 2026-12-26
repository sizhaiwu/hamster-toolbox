package main

import (
	"context"
	"strings"
	"syscall"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestExplorerNetworkWindowsABI(t *testing.T) {
	// Match NETRESOURCEW and CREDENTIALW on both 32- and 64-bit Windows
	// without making a connection or saving any secrets.
	ptr := unsafe.Sizeof(uintptr(0))
	if unsafe.Sizeof(explorerNetResource{}) != 16+4*ptr || unsafe.Sizeof(explorerCredential{}) != 24+7*ptr {
		t.Fatal("incorrect Windows API structure layout")
	}
	for _, proc := range []*windows.LazyProc{explorerWNetGet, explorerWNetAdd, explorerWNetCancel, explorerWNetDialog, explorerCredWrite} {
		if err := proc.Find(); err != nil {
			t.Skip("optional Windows networking features unavailable:", err)
		}
	}
}

func TestExplorerNetworkWindowsMessages(t *testing.T) {
	if explorerNetworkStatus(0) != nil {
		t.Fatal("Windows success reported as error")
	}
	for code, want := range map[syscall.Errno]string{
		windows.ERROR_ALREADY_ASSIGNED:            "该盘符已被占用",
		windows.ERROR_OPEN_FILES:                  "仍在使用中",
		windows.ERROR_SESSION_CREDENTIAL_CONFLICT: "已有其他账号",
		windows.ERROR_LOGON_FAILURE:               "用户名或密码错误",
		windows.ERROR_BAD_NETPATH:                 "无法访问网络位置",
		windows.ERROR_NOT_CONNECTED:               "网络映射已变化",
		windows.ERROR_EXTENDED_ERROR:              "Windows 无法完成网络操作",
	} {
		if err := explorerNetworkStatus(uintptr(code)); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("Windows error %d: %v", code, err)
		}
	}
	if _, err := windowsNetworkShares(context.Background(), "invalid\x00"); err == nil || err.Error() != "无法列出共享，请检查服务器地址和 Windows 网络访问权限" {
		t.Fatalf("untranslatable share enumeration error: %v", err)
	}
}
