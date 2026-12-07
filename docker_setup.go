package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

type dockerSetupInfo struct {
	OS, Arch, Distribution, Version, Product, Download, Documentation, Notice string
	Installed, CanInstall, CanStart, Local, NeedsGroup                        bool
}

func dockerProgram() (string, error) {
	if p, err := exec.LookPath("docker"); err == nil {
		return p, nil
	}
	for _, p := range dockerPlatformCLIPaths() {
		if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
			return p, nil
		}
	}
	return "", errors.New("未找到 Docker CLI，请先安装 Docker 或启动 Docker Desktop 完成初始化")
}

func dockerOSRelease(data string) map[string]string {
	out := map[string]string{}
	scanner := bufio.NewScanner(strings.NewReader(data))
	for scanner.Scan() {
		key, value, ok := strings.Cut(strings.TrimSpace(scanner.Text()), "=")
		if ok {
			out[key] = strings.Trim(strings.TrimSpace(value), "\"'")
		}
	}
	return out
}

func dockerSetupPlan(goos, arch string, release map[string]string) dockerSetupInfo {
	p := dockerSetupInfo{OS: goos, Arch: arch, Documentation: "https://docs.docker.com/engine/install/"}
	switch goos {
	case "windows":
		p.Product = "Docker Desktop"
		p.Documentation = "https://docs.docker.com/desktop/setup/install/windows-install/"
		p.Notice = "安装到当前系统账户。首次启动需在 Docker 中确认使用条款；WSL 2、虚拟化或系统组件不满足要求时，按安装器提示完成后重新检测，可能需要重启。"
		if arch == "amd64" || arch == "arm64" {
			p.CanInstall = true
			p.Download = "https://desktop.docker.com/win/main/" + arch + "/Docker%20Desktop%20Installer.exe"
		}
	case "darwin":
		p.Product = "Docker Desktop"
		p.Documentation = "https://docs.docker.com/desktop/setup/install/mac-install/"
		p.Notice = "安装到 /Applications。系统会显示安装授权窗口；首次启动需在 Docker 中确认使用条款。Docker Desktop 对 macOS 版本有要求，旧系统请参考官方说明。"
		if arch == "amd64" || arch == "arm64" {
			p.CanInstall = true
			p.Download = "https://desktop.docker.com/mac/main/" + arch + "/Docker.dmg"
		}
	case "linux":
		p.Distribution = release["ID"]
		p.Version = release["VERSION_ID"]
		p.Product = "Docker Engine + Compose"
		p.Notice = "使用 Docker 官方软件源安装引擎、CLI 和 Compose，并启动 Docker 服务及其开机启动。需要系统管理员授权；不会自动卸载冲突软件或开放 TCP 管理端口。"
		if arch == "amd64" || arch == "arm64" {
			switch p.Distribution {
			case "ubuntu", "debian":
				p.CanInstall = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`).MatchString(release["VERSION_CODENAME"])
			case "fedora", "centos", "rhel":
				p.CanInstall = true
			}
		}
		if p.Distribution != "" {
			switch p.Distribution {
			case "ubuntu", "debian", "fedora", "centos", "rhel":
				p.Documentation = "https://docs.docker.com/engine/install/" + p.Distribution + "/"
			}
		}
	default:
		p.Notice = "当前系统不提供自动安装，请参考官方安装说明。"
	}
	if !p.CanInstall {
		p.Notice = "当前系统、架构或发行版暂不提供自动安装。可按官方说明手动安装后返回检测，已有 Docker 仍可连接。"
	}
	return p
}

func dockerSetupEnvironment(owner string, h dockerHost) dockerSetupInfo {
	release := map[string]string{}
	if b, err := os.ReadFile("/etc/os-release"); err == nil {
		release = dockerOSRelease(string(b))
	}
	p := dockerSetupPlan(runtime.GOOS, dockerPlatformArch(), release)
	p.Local = owner == "local" && h.Kind == "local"
	cli, _ := dockerProgram()
	p.Installed = cli != "" || dockerPlatformInstalled()
	p.CanStart = p.Installed
	p.NeedsGroup = runtime.GOOS == "linux" && !dockerPlatformRoot()
	dockerPlatformRequirements(&p)
	if p.Installed {
		p.CanInstall = false
		p.Notice = "检测到已有 Docker，优先启动后重新检测。若仍无法连接，请核对当前 Context、Docker 权限与官方说明；不自动覆盖或升级现有安装。"
	}
	if !p.Local {
		p.CanInstall = false
		p.CanStart = false
		p.Notice = "自动安装和启动仅在工具箱所在电脑的本机页面开放。SSH 主机请在目标服务器安装；远程访问本机时，请到该电脑完成系统授权。"
	}
	if os.Getenv("HAMSTER_CONTAINER") == "1" {
		p.CanInstall, p.CanStart, p.NeedsGroup = false, false, false
		p.Notice = "工具箱运行在容器中，不在容器内安装或启动宿主机 Docker。请添加 SSH Docker 主机；高级用户也可显式挂载宿主机套接字并配置组权限。"
	}
	return p
}

func (m *dockerManager) setupAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	h, err := m.host(q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	info := dockerSetupEnvironment(owner, h)
	if q.Action == "setup-info" {
		send(w, info)
		return
	}
	if !info.Local {
		http.Error(w, "请在工具箱所在电脑的本机页面安装或启动 Docker", 403)
		return
	}
	if q.Action == "setup-install" && q.Confirm != "安装 Docker" {
		fail(w, errors.New("请先确认安装说明，再开始安装"))
		return
	}
	if q.AllowGroup && info.OS != "linux" {
		fail(w, errors.New("当前系统无需 Docker 用户组设置"))
		return
	}
	if q.Action == "setup-install" && !info.CanInstall {
		fail(w, errors.New(info.Notice))
		return
	}
	if q.Action == "setup-start" && !info.CanStart {
		fail(w, errors.New("尚未找到 Docker，请先安装"))
		return
	}
	if !m.setupMu.TryLock() {
		fail(w, errors.New("Docker 安装或启动任务正在进行，请查看任务记录"))
		return
	}
	m.mu.Lock()
	delete(m.setupPaused, h.ID)
	m.mu.Unlock()
	// Lock is held until completion so duplicate local-host entries cannot install twice.
	job, err := m.startJob(owner, h.ID, q.Action, []string{"*"}, func(ctx context.Context, j *dockerJob) error {
		defer m.setupMu.Unlock()
		if q.Action == "setup-install" {
			current := dockerSetupEnvironment(owner, h)
			if !current.CanInstall {
				return errors.New(current.Notice)
			}
			j.line("准备安装：" + info.Product + " · " + info.OS + "/" + info.Arch)
			if err := dockerRunInstallation(ctx, m.server.dataDir, info, q.AllowGroup, j); err != nil {
				return err
			}
		} else {
			j.makeCritical("正在启动系统中的 Docker，请等待启动完成")
			if err := dockerPlatformStart(context.WithoutCancel(ctx), j); err != nil {
				return err
			}
		}
		j.mu.Lock()
		j.critical = false
		j.mu.Unlock()
		if q.Action == "setup-install" && info.NeedsGroup {
			return &dockerSetupPendingError{"Docker 已安装并启动。当前账户需要 Docker 访问权限：勾选用户组授权的，请注销并重新登录系统后启动工具箱；未授权的，请按官方 Linux 安装后步骤配置，再重新检测。"}
		}
		j.line("安装 / 启动流程已完成，正在等待 Docker 引擎响应")
		checkCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		for {
			attempt, stop := context.WithTimeout(checkCtx, 4*time.Second)
			engine, err := newDockerEngine(attempt, h, nil)
			stop()
			if err == nil {
				if err := m.acceptSetupEngine(owner, h, engine); err != nil {
					return err
				}
				j.line("Docker 引擎已就绪，已自动连接；可直接打开容器栏目使用")
				return nil
			}
			select {
			case <-checkCtx.Done():
				return &dockerSetupPendingError{"安装器已完成，但 Docker 引擎尚未就绪。请完成 Docker 窗口中的条款 / WSL 提示，工具箱会在页面中继续检测并自动连接。无需重复安装"}
			case <-time.After(3 * time.Second):
			}
		}
	})
	if err != nil {
		m.setupMu.Unlock()
		fail(w, err)
		return
	}
	send(w, job)
}

func (j *dockerJob) makeCritical(message string) {
	j.mu.Lock()
	j.critical = true
	j.mu.Unlock()
	j.line(message + "；此阶段请等待系统操作完成，不要强制关闭工具箱")
}

func dockerSetupHTTPClient() *http.Client {
	return &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 30 * time.Second, IdleConnTimeout: 30 * time.Second}, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 5 || r.URL.Scheme != "https" || (r.URL.Host != "desktop.docker.com" && r.URL.Host != "download.docker.com") {
			return errors.New("Docker 下载地址跳转到非官方地址，已停止")
		}
		return nil
	}}
}
func dockerSetupChecksum(data []byte, filename string) (string, error) {
	scanner := bufio.NewScanner(strings.NewReader(string(data)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if len(line) > 65 && strings.TrimLeft(line[64:], " *\t") == filename {
			hash := line[:64]
			decoded, err := hex.DecodeString(hash)
			if err == nil && len(decoded) == 32 {
				return strings.ToLower(hash), nil
			}
		}
	}
	return "", errors.New("未找到官方 SHA-256 校验值，已停止下载，请稍后重试")
}
func dockerDownloadInstaller(ctx context.Context, client *http.Client, address, dir string, j *dockerJob) (string, error) {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.Host != "desktop.docker.com" {
		return "", errors.New("安装包下载地址无效")
	}
	filename := filepath.Base(u.Path)
	if filename != "Docker Desktop Installer.exe" && filename != "Docker.dmg" {
		return "", errors.New("安装包名称无效")
	}
	checksumURL := *u
	checksumURL.Path = strings.TrimSuffix(u.Path, filename) + "checksums.txt"
	checksumURL.RawPath = ""
	req, err := http.NewRequestWithContext(ctx, "GET", checksumURL.String(), nil)
	if err != nil {
		return "", err
	}
	response, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("获取官方校验信息失败：%w", err)
	}
	data, readErr := io.ReadAll(io.LimitReader(response.Body, 64*1024+1))
	response.Body.Close()
	if readErr != nil || response.StatusCode != 200 || len(data) > 64*1024 {
		return "", errors.New("无法读取官方安装包校验信息，请检查网络后重试")
	}
	expected, err := dockerSetupChecksum(data, filename)
	if err != nil {
		return "", err
	}
	req, err = http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return "", err
	}
	response, err = client.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载 Docker 安装包失败：%w", err)
	}
	defer response.Body.Close()
	const limit = int64(4 * 1024 * 1024 * 1024)
	if response.StatusCode != 200 || response.ContentLength > limit {
		return "", errors.New("官方安装包响应异常或大于 4 GB，已停止")
	}
	file, err := os.OpenFile(filepath.Join(dir, filename+".partial"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	defer file.Close()
	defer os.Remove(file.Name())
	hash := sha256.New()
	progress := &dockerInstallProgress{job: j, total: response.ContentLength}
	n, err := io.Copy(io.MultiWriter(file, hash, progress), io.LimitReader(response.Body, limit+1))
	if err != nil {
		return "", fmt.Errorf("下载中断：%w；可重新开始安装", err)
	}
	if n > limit || (response.ContentLength >= 0 && n != response.ContentLength) {
		return "", errors.New("安装包下载不完整或体积异常，请重试")
	}
	if hex.EncodeToString(hash.Sum(nil)) != expected {
		return "", errors.New("安装包 SHA-256 校验未通过，已丢弃文件；官方更新或网络异常时请重试")
	}
	if err = file.Sync(); err != nil {
		return "", err
	}
	if err = file.Close(); err != nil {
		return "", err
	}
	final := filepath.Join(dir, filename)
	if err = os.Rename(file.Name(), final); err != nil {
		return "", err
	}
	j.line(fmt.Sprintf("下载完成，SHA-256 校验通过（%.1f MB）", float64(n)/(1024*1024)))
	return final, nil
}

type dockerInstallProgress struct {
	job         *dockerJob
	total, done int64
	last        time.Time
}

func (p *dockerInstallProgress) Write(b []byte) (int, error) {
	p.done += int64(len(b))
	if time.Since(p.last) >= time.Second {
		p.last = time.Now()
		if p.total > 0 {
			p.job.line(fmt.Sprintf("下载安装包：%.1f%% · %.1f / %.1f MB", 100*float64(p.done)/float64(p.total), float64(p.done)/(1024*1024), float64(p.total)/(1024*1024)))
		} else {
			p.job.line(fmt.Sprintf("下载安装包：已下载 %.1f MB", float64(p.done)/(1024*1024)))
		}
	}
	return len(b), nil
}

func dockerRunInstallation(ctx context.Context, dataDir string, p dockerSetupInfo, allowGroup bool, j *dockerJob) error {
	// Installers live in an account-owned cache, never in a resource directory.
	base, err := os.UserCacheDir()
	if err != nil {
		base = dataDir
	}
	base = filepath.Join(base, "hamster-toolbox", "docker-install")
	if err = os.MkdirAll(base, 0700); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(base, "install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err := dockerPlatformPrepare(ctx, p, j); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	installer := ""
	if p.Download != "" {
		installer, err = dockerDownloadInstaller(ctx, dockerSetupHTTPClient(), p.Download, dir, j)
		if err != nil {
			return err
		}
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if allowGroup && p.OS != "linux" {
		return errors.New("当前系统无需 Docker 用户组设置")
	}
	j.makeCritical("即将打开系统授权或安装窗口，请按提示完成")
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = dockerPlatformInstall(context.WithoutCancel(ctx), p, installer, dir, allowGroup, j); err != nil {
		return err
	}
	if p.OS == "linux" {
		return nil
	}
	return dockerPlatformStart(context.WithoutCancel(ctx), j)
}

var dockerCodenameRE = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)
var dockerUsernameRE = regexp.MustCompile(`^[a-z_][a-z0-9_.-]{0,63}[$]?$`)

func dockerInstallUser() (string, error) {
	u, err := user.Current()
	if err != nil {
		return "", err
	}
	if !dockerUsernameRE.MatchString(u.Username) {
		return "", errors.New("当前系统账户名不适合自动授权，请按官方文档手动配置 Docker 用户组")
	}
	return u.Username, nil
}

func dockerSetupRun(ctx context.Context, j *dockerJob, program string, args ...string) error {
	cmd := exec.CommandContext(ctx, program, args...)
	prepareDockerCommand(cmd)
	cmd.Stdout = &dockerJobWriter{job: j}
	cmd.Stderr = &dockerJobWriter{job: j}
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("系统操作未完成：%w；请查看本任务日志和系统授权窗口", err)
	}
	return nil
}

type dockerSetupPendingError struct{ Message string }

func (e *dockerSetupPendingError) Error() string { return e.Message }
