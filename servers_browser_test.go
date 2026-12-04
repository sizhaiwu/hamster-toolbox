package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/pkg/sftp"
)

// Opt-in real-browser fixture. The synthetic SSH/SFTP server never executes OS
// commands and its filesystem exists only in memory. The browser runner writes
// done when it has finished checking desktop/mobile layouts.
func TestSSHBrowserFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_SSH_BROWSER_QA")
	if dir == "" {
		t.Skip("opt-in browser fixture")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute QA directory required")
	}
	if e := os.MkdirAll(dir, 0700); e != nil {
		t.Fatal(e)
	}
	s, b, _ := workspaceFixture(t)
	defer s.closeServers()
	s.scheduler = newScheduleManager(s.dataDir)
	defer s.scheduler.stop()
	demoRoot := filepath.Join(t.TempDir(), "演示资料")
	if e := os.MkdirAll(filepath.Join(demoRoot, "旅行相册 [旧统计]"), 0700); e != nil {
		t.Fatal(e)
	}
	for _, name := range []string{"transparent-card.png", "motion-demo.mp4"} {
		data, e := os.ReadFile(filepath.Join("samples", "assets", name))
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(demoRoot, "旅行相册 [旧统计]", name), data, 0600); e != nil {
			t.Fatal(e)
		}
	}
	p, _ := sshFixture(t)
	p.Name = "演示服务器"
	p.Group = "测试素材"
	p.Directory = "/demo"
	if _, e := s.serverManager().saveProfile(p, false); e != nil {
		t.Fatal(e)
	}
	c, _, e := sshDial(context.Background(), p, false)
	if e != nil {
		t.Fatal(e)
	}
	sc, e := sftp.NewClient(c)
	if e != nil {
		t.Fatal(e)
	}
	if e = sc.Mkdir("/demo"); e != nil {
		t.Fatal(e)
	}
	if e = sshWrite(sc, "/demo/README.md", strings.NewReader("# 演示文档\n\n这些是合成测试素材。\n"), false, ""); e != nil {
		t.Fatal(e)
	}
	sc.Close()
	c.Close()
	local := sshBrowserHTTPServer(t, s.httpHandler())
	defer local.Close()
	remote := sshBrowserHTTPServer(t, http.HandlerFunc(b.remote))
	defer remote.Close()
	info := map[string]string{"LocalURL": local.URL + "/servers.html?session=" + s.token, "RemoteURL": remote.URL, "Password": testWorkspacePassword, "DemoRoot": demoRoot}
	data, _ := json.Marshal(info)
	if e = os.WriteFile(filepath.Join(dir, "fixture.json"), data, 0600); e != nil {
		t.Fatal(e)
	}
	timer := time.NewTimer(3 * time.Minute)
	defer timer.Stop()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			if _, e = os.Stat(filepath.Join(dir, "done")); e == nil {
				return
			}
		case <-timer.C:
			t.Fatal("browser QA timed out")
		}
	}
}

// Windows can allocate a low dynamic port that Chromium blocks (e.g. 1720).
// Reserve an unused loopback port from a browser-safe range for this opt-in QA.
func sshBrowserHTTPServer(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	for port := 41000; port < 42000; port++ {
		listener, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(port))
		if err != nil {
			continue
		}
		s := httptest.NewUnstartedServer(handler)
		s.Listener.Close()
		s.Listener = listener
		s.Start()
		return s
	}
	t.Fatal("no available browser QA loopback port")
	return nil
}
