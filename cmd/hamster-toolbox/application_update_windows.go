package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func registeredUpdateInstallation() (string, string) {
	if runtime.GOARCH != "amd64" {
		return "", ""
	}
	for _, view := range []uint32{registry.WOW64_64KEY, registry.WOW64_32KEY} {
		k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Uninstall\HamsterToolbox_is1`, registry.QUERY_VALUE|view)
		if err != nil {
			continue
		}
		location, _, err := k.GetStringValue("InstallLocation")
		version, _, _ := k.GetStringValue("DisplayVersion")
		k.Close()
		if err == nil && filepath.IsAbs(location) {
			dir, err := filepath.EvalSymlinks(filepath.Clean(location))
			if err == nil {
				return dir, version
			}
		}
	}
	return "", ""
}

func applicationUpdateInstallation() string {
	dir, version := registeredUpdateInstallation()
	if dir == "" || version != appVersion {
		return ""
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	physical, err := filepath.EvalSymlinks(filepath.Dir(exe))
	if err != nil || !strings.EqualFold(dir, physical) {
		return ""
	}
	return dir
}

func launchApplicationUpdate(u *applicationUpdate, clientPID uint32, restart bool) error {
	if applicationUpdateInstallation() != u.installation || u.installation == "" {
		return errors.New("当前程序不在已登记的安装目录内")
	}
	if _, err := u.readPrepared(); err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	src, err := os.Open(exe)
	if err != nil {
		return err
	}
	defer src.Close()
	f, err := os.CreateTemp(u.directory, "update-helper-*.exe")
	if err != nil {
		return err
	}
	helper := f.Name()
	_, copyErr := io.Copy(f, src)
	if err = errors.Join(copyErr, f.Sync(), f.Close()); err != nil {
		os.Remove(helper)
		return err
	}
	cmd := exec.Command(helper, "apply-app-update", u.data, u.installation, strconv.Itoa(os.Getpid()), strconv.FormatUint(uint64(clientPID), 10), strconv.FormatBool(restart))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	cmd.Dir = u.directory
	if err := cmd.Start(); err != nil {
		os.Remove(helper)
		return err
	}
	go cmd.Wait()
	return nil
}

func waitUpdateProcess(pid uint32, expected ...string) error {
	if pid == 0 {
		return nil
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return nil
	}
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	if status, _ := windows.WaitForSingleObject(h, 0); status == windows.WAIT_OBJECT_0 {
		return nil
	}
	name := make([]uint16, 32768)
	size := uint32(len(name))
	if err = windows.QueryFullProcessImageName(h, 0, &name[0], &size); err != nil {
		return err
	}
	actual := windows.UTF16ToString(name[:size])
	for _, target := range expected {
		if strings.EqualFold(filepath.Clean(actual), target) {
			status, err := windows.WaitForSingleObject(h, 90000)
			if err != nil {
				return err
			}
			if status != windows.WAIT_OBJECT_0 {
				return errors.New("等待工具箱退出超时")
			}
			return nil
		}
	}
	return nil // PID was reused by another process.
}

func applyApplicationUpdate(args []string) error {
	if len(args) != 5 {
		return errors.New("升级助手参数无效")
	}
	data, installation := args[0], args[1]
	registered, _ := registeredUpdateInstallation()
	if !filepath.IsAbs(data) || !strings.EqualFold(installation, registered) || installation == "" {
		return errors.New("无法确认原安装目录")
	}
	dir := filepath.Join(data, "application-update")
	if exe, err := os.Executable(); err != nil || !strings.EqualFold(filepath.Dir(exe), dir) {
		return errors.New("升级助手不在指定的升级目录内")
	}
	parent, e1 := strconv.ParseUint(args[2], 10, 32)
	client, e2 := strconv.ParseUint(args[3], 10, 32)
	restart, e3 := strconv.ParseBool(args[4])
	if e1 != nil || e2 != nil || e3 != nil || parent == 0 {
		return errors.New("升级进程参数无效")
	}
	u := applicationUpdate{directory: dir, current: appVersion, key: appupdate.PublicKey(applicationUpdateKey)}
	m, err := u.readPrepared()
	if err != nil {
		return err
	}
	result := applicationUpdateResult{Version: m.Version}
	launcher := filepath.Join(installation, "hamster-toolbox-desktop.exe")
	installer := filepath.Join(dir, updateInstallerName)
	apply := func() error {
		if err := waitUpdateProcess(uint32(parent), launcher, filepath.Join(installation, "hamster-toolbox.exe")); err != nil {
			return err
		}
		if err := waitUpdateProcess(uint32(client), filepath.Join(installation, "desktop-runtime", "hamster-desktop-client.exe")); err != nil {
			return err
		}
		registered, version := registeredUpdateInstallation()
		if !strings.EqualFold(registered, installation) || version != appVersion {
			return errors.New("原安装版本已变化，已取消此升级")
		}
		filename, err := windows.UTF16PtrFromString(installer)
		if err != nil {
			return err
		}
		handle, err := windows.CreateFile(filename, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
		if err != nil {
			return err
		}
		file := os.NewFile(uintptr(handle), installer)
		defer file.Close()
		hash := sha256.New()
		size, err := io.Copy(hash, io.LimitReader(file, m.Size+1))
		if err != nil {
			return err
		}
		if size != m.Size || hex.EncodeToString(hash.Sum(nil)) != m.SHA256 {
			return errors.New("安装前重新校验未通过")
		}
		cmd := exec.Command(installer, "/SP-", "/SILENT", "/NORESTART", "/NOCLOSEAPPLICATIONS", "/NORESTARTAPPLICATIONS", "/HAMSTERUPDATE", "/DIR="+installation, "/LOG="+filepath.Join(dir, "installer.log"))
		cmd.Dir = dir
		if err := cmd.Run(); err != nil {
			return err
		}
		installed, version := registeredUpdateInstallation()
		if !strings.EqualFold(installed, installation) || version != m.Version {
			return errors.New("安装器未登记目标版本")
		}
		versionFile, err := readUpdateFile(filepath.Join(installation, "VERSION.txt"), 128)
		if err != nil || strings.TrimSpace(string(versionFile)) != m.Version {
			return errors.New("安装目录中的版本文件与升级版本不一致")
		}
		return nil
	}
	if err = apply(); err != nil {
		result.Message = "安装未完成：" + err.Error() + "。可在通用设置重新尝试，安装器日志位于升级缓存目录。"
	} else {
		result.Success = true
		_ = os.Remove(filepath.Join(dir, updatePreparedName))
		_ = os.Remove(installer)
	}
	raw, _ := json.Marshal(result)
	_ = writeUpdateFile(filepath.Join(dir, updateResultName), raw)
	// Relaunch only for the explicit Install and Restart action, after the
	// installer exits and the backend and client have released the old files.
	if restart {
		cmd := exec.Command(launcher, "-data", data)
		cmd.Dir = installation
		if startErr := cmd.Start(); startErr != nil {
			return errors.Join(err, startErr)
		}
	}
	return err
}
