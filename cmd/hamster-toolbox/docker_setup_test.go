package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type dockerSetupTestTransport func(*http.Request) (*http.Response, error)

func (f dockerSetupTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDockerSetupPlatformPlans(t *testing.T) {
	for _, platform := range []string{"windows", "darwin", "linux"} {
		for _, arch := range []string{"amd64", "arm64"} {
			p := dockerSetupPlan(platform, arch, map[string]string{"ID": "ubuntu", "VERSION_ID": "24.04", "VERSION_CODENAME": "noble"})
			if !p.CanInstall || !strings.HasPrefix(p.Documentation, "https://docs.docker.com/") {
				t.Fatal(p)
			}
			if platform != "linux" && !strings.Contains(p.Download, "/"+arch+"/") {
				t.Fatal("wrong architecture", p)
			}
		}
	}
	for _, platform := range []string{"windows", "darwin", "linux"} {
		if p := dockerSetupPlan(platform, "386", nil); p.CanInstall {
			t.Fatal("unsupported architecture accepted", p)
		}
	}
	for _, distro := range []string{"fedora", "rhel", "centos", "debian", "ubuntu"} {
		p := dockerSetupPlan("linux", "arm64", map[string]string{"ID": distro, "VERSION_CODENAME": "bookworm"})
		if !p.CanInstall {
			t.Fatal(p)
		}
	}
	for _, distro := range []string{"arch", "alpine", "opensuse", "unknown"} {
		if p := dockerSetupPlan("linux", "amd64", map[string]string{"ID": distro}); p.CanInstall {
			t.Fatal("unsupported distro accepted", p)
		}
	}
	release := dockerOSRelease("ID=ubuntu\nVERSION_CODENAME=\"noble\"\n#no code is executed\nOTHER='$(echo unsafe)'\n")
	if release["VERSION_CODENAME"] != "noble" || release["OTHER"] != "$(echo unsafe)" {
		t.Fatal(release)
	}
	if p := dockerSetupPlan("linux", "amd64", map[string]string{"ID": "ubuntu", "VERSION_CODENAME": "noble;evil"}); p.CanInstall {
		t.Fatal("unsafe codename accepted")
	}
}
func TestDockerSetupDownloadsIntegrityAndOrigin(t *testing.T) {
	payload := []byte("synthetic inert installer fixture, never executed")
	sum := sha256.Sum256(payload)
	checksum := hex.EncodeToString(sum[:]) + " *Docker Desktop Installer.exe\n"
	address := "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe"
	for _, corrupt := range []bool{false, true} {
		requests := []string{}
		client := &http.Client{Transport: dockerSetupTestTransport(func(r *http.Request) (*http.Response, error) {
			requests = append(requests, r.URL.String())
			text := checksum
			if !strings.HasSuffix(r.URL.Path, "checksums.txt") {
				text = string(payload)
				if corrupt {
					text += "altered"
				}
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(text)), ContentLength: int64(len(text)), Header: make(http.Header)}, nil
		})}
		dir := t.TempDir()
		j := &dockerJob{}
		filename, err := dockerDownloadInstaller(context.Background(), client, address, dir, j)
		if corrupt {
			if err == nil {
				t.Fatal("corrupted installer accepted")
			}
			if _, err := os.Stat(filepath.Join(dir, "Docker Desktop Installer.exe")); !os.IsNotExist(err) {
				t.Fatal("corrupt executable retained")
			}
		} else {
			if err != nil {
				t.Fatal(err)
			}
			b, _ := os.ReadFile(filename)
			if !bytes.Equal(b, payload) {
				t.Fatal("installer changed")
			}
		}
		if len(requests) != 2 || requests[0] != "https://desktop.docker.com/win/main/amd64/checksums.txt" {
			t.Fatal(requests)
		}
	}
	for _, address := range []string{"http://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe", "https://evil.test/Docker.dmg", "https://desktop.docker.com/other.exe"} {
		if _, err := dockerDownloadInstaller(context.Background(), &http.Client{}, address, t.TempDir(), &dockerJob{}); err == nil {
			t.Fatal("unsafe download accepted", address)
		}
	}
	client := dockerSetupHTTPClient()
	for _, address := range []string{"http://desktop.docker.com/Docker.dmg", "https://evil.test/Docker.dmg", "https://desktop.docker.com:443/Docker.dmg"} {
		req, _ := http.NewRequest("GET", address, nil)
		if client.CheckRedirect(req, nil) == nil {
			t.Fatal("unsafe redirect accepted", address)
		}
	}
	if _, err := dockerSetupChecksum([]byte(strings.Repeat("a", 64)+" *other.exe\n"), "Docker.dmg"); err == nil {
		t.Fatal("wrong checksum filename accepted")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	client = &http.Client{Transport: dockerSetupTestTransport(func(r *http.Request) (*http.Response, error) { return nil, r.Context().Err() })}
	if _, err := dockerDownloadInstaller(ctx, client, address, t.TempDir(), &dockerJob{}); !errors.Is(err, context.Canceled) {
		t.Fatal("download cancellation ignored", err)
	}
}
func TestDockerSetupOnlyLocalExplicitAndCriticalCancellation(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	if w := dockerTestCall(t, s, dockerRequest{Action: "setup-info", HostID: "local"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := dockerTestCall(t, s, dockerRequest{Action: "setup-install", HostID: "local"}); w.Code == 200 {
		t.Fatal("installation started without confirmation")
	}
	_, b, _ := workspaceFixture(t)
	admin := workspaceSignIn(t, b)
	for _, action := range []string{"setup-start", "setup-install"} {
		w := admin.post("/api/docker", dockerRequest{Action: action, HostID: "local", Confirm: "安装 Docker"})
		if w.Code != 403 {
			t.Fatal("remote administrator triggered a native installer", action, w.Code, w.Body.String())
		}
	}
	m := s.dockerManager()
	job := &dockerJob{ID: "critical-fixture", HostID: "local", Owner: "local", Status: "running", critical: true, cancel: func() { t.Error("critical installer cancelled") }}
	m.mu.Lock()
	m.jobs[job.ID] = job
	m.mu.Unlock()
	if w := dockerTestCall(t, s, dockerRequest{Action: "cancel", JobID: job.ID}); w.Code == 200 {
		t.Fatal("critical system installer could be interrupted")
	}
	if s.desktopCanExit() {
		t.Fatal("desktop exited during installation")
	}
	m.mu.Lock()
	delete(m.jobs, job.ID)
	m.mu.Unlock()
	pending, err := m.startJob("local", "local", "setup-install", []string{"*"}, func(context.Context, *dockerJob) error { return &dockerSetupPendingError{"synthetic restart required"} })
	if err != nil {
		t.Fatal(err)
	}
	result := dockerWaitJob(t, m, pending.ID)
	if result.Status != "attention" || result.Cancellable {
		t.Fatal("post-install setup requirement misreported", result)
	}
}
func TestDockerLinuxRepositoryScripts(t *testing.T) {
	for _, distro := range []string{"ubuntu", "debian", "fedora", "rhel", "centos"} {
		p := dockerSetupInfo{Distribution: distro, Version: "noble"}
		script, err := dockerLinuxInstallScript(p, false, "")
		if err != nil {
			t.Fatal(err)
		}
		for _, required := range []string{"https://download.docker.com/linux/" + distro, "docker-compose-plugin", "systemctl enable --now docker"} {
			if !strings.Contains(script, required) {
				t.Fatal("missing installation step", distro, required)
			}
		}
		for _, forbidden := range []string{"curl |", "| sh", "chmod 666", "usermod", "apt-get remove", "dnf remove", "--nogpgcheck"} {
			if strings.Contains(script, forbidden) {
				t.Fatal("unsafe automatic installation step", forbidden)
			}
		}
		if distro == "ubuntu" || distro == "debian" {
			if !strings.Contains(script, "Signed-By:") {
				t.Fatal("repository signature scope missing")
			}
		}
		withGroup, err := dockerLinuxInstallScript(p, true, "demo-user")
		if err != nil || !strings.Contains(withGroup, "usermod -aG docker 'demo-user'") {
			t.Fatal(withGroup, err)
		}
		if _, err := dockerLinuxInstallScript(p, true, "demo;touch /tmp/unsafe"); err == nil {
			t.Fatal("shell injection via username")
		}
	}
	if _, err := dockerLinuxInstallScript(dockerSetupInfo{Distribution: "ubuntu", Version: "noble;unsafe"}, false, ""); err == nil {
		t.Fatal("shell injection via release")
	}
	if _, err := dockerLinuxInstallScript(dockerSetupInfo{Distribution: "unknown"}, false, ""); err == nil {
		t.Fatal("unsupported distro script")
	}
}

func TestDockerLinuxInstallerScriptSyntax(t *testing.T) {
	shell, err := exec.LookPath("sh")
	if err != nil {
		candidate := `C:\Program Files\Git\bin\bash.exe`
		if _, err := os.Stat(candidate); err != nil {
			t.Skip("shell parser unavailable")
		}
		shell = candidate
	}
	for _, distro := range []string{"ubuntu", "debian", "fedora", "centos", "rhel"} {
		script, err := dockerLinuxInstallScript(dockerSetupInfo{Distribution: distro, Version: "noble"}, true, "demo-user")
		if err != nil {
			t.Fatal(err)
		}
		filename := filepath.Join(t.TempDir(), "install.sh")
		if err = os.WriteFile(filename, []byte(script), 0600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command(shell, "-n", filename).CombinedOutput(); err != nil {
			t.Fatalf("%s syntax error: %s: %v", distro, out, err)
		}
	}
}
