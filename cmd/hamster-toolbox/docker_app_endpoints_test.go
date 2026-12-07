package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDockerApplicationUsesLivePortBindings(t *testing.T) {
	s, e, daemon := dockerTestServer(t)
	options := dockerDemoApp(t, "nginx")
	p, err := dockerBuildApp(e, options, dockerDefaultPreferences(), false)
	if err != nil {
		t.Fatal(err)
	}
	p.ID, p.HostID = "live-port-app", "local"
	s.dockerManager().store.Projects = []dockerProject{p}
	set := func(ports []any, state string) {
		daemon.mu.Lock()
		daemon.containers = []any{map[string]any{"Id": dockerTestID, "State": state, "Labels": map[string]string{"com.docker.compose.project": p.Name}, "Ports": ports}}
		daemon.mu.Unlock()
	}
	set([]any{map[string]any{"PrivatePort": 80, "PublicPort": 18080, "IP": "127.0.0.1", "Type": "tcp"}}, "running")
	read := func() (string, string) {
		w := dockerTestCall(t, s, dockerRequest{Action: "apps-list", HostID: "local"})
		var rows []struct{ URL, Access string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 {
			t.Fatal(w.Code, w.Body.String())
		}
		return rows[0].URL, rows[0].Access
	}
	if address, access := read(); address != "http://127.0.0.1:18080" || access != "127.0.0.1:18080" {
		t.Fatal("changed Compose port must replace original install form value", address, access)
	}
	set([]any{map[string]any{"PrivatePort": 5432, "PublicPort": 15432, "IP": "127.0.0.1", "Type": "tcp"}}, "running")
	if address, _ := read(); address != "" {
		t.Fatal("database-only backend must not become the web application URL", address)
	}
	set([]any{map[string]any{"PrivatePort": 80, "PublicPort": 18080, "IP": "127.0.0.1", "Type": "tcp"}}, "exited")
	if address, _ := read(); address != "" {
		t.Fatal("stopped web service must not produce a live access link", address)
	}
}

func TestDockerRemoteAdminWildcardAccessHint(t *testing.T) {
	s, e, daemon := dockerTestServer(t)
	options := dockerDemoApp(t, "nginx")
	p, err := dockerBuildApp(e, options, dockerDefaultPreferences(), false)
	if err != nil {
		t.Fatal(err)
	}
	p.ID, p.HostID = "remote-access-app", "local"
	m := s.dockerManager()
	m.store.Projects = []dockerProject{p}
	m.clients["remote-admin\x00local"] = e
	for _, bind := range []string{"0.0.0.0", "127.0.0.1"} {
		daemon.mu.Lock()
		daemon.containers = []any{map[string]any{"Id": dockerTestID, "State": "running", "Labels": map[string]string{"com.docker.compose.project": p.Name}, "Ports": []any{map[string]any{"PrivatePort": 80, "PublicPort": 18080, "IP": bind, "Type": "tcp"}}}}
		daemon.mu.Unlock()
		w := httptest.NewRecorder()
		m.listApps(w, httptest.NewRequest("POST", "http://localhost/api/docker", nil), "remote-admin", dockerRequest{HostID: "local"})
		var rows []struct{ URL, Access string }
		if json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 {
			t.Fatal(w.Body.String())
		}
		if rows[0].URL != "" {
			t.Fatal("remote viewer must not receive its own loopback URL")
		}
		if bind == "0.0.0.0" && (!strings.Contains(rows[0].Access, "已允许其他设备访问") || !strings.Contains(rows[0].Access, ":18080")) {
			t.Fatal(rows[0].Access)
		}
		if bind == "127.0.0.1" && !strings.Contains(rows[0].Access, "仅 Docker 主机本机访问") {
			t.Fatal(rows[0].Access)
		}
	}
}

func TestDockerApplicationEndpointAmbiguity(t *testing.T) {
	if _, ok := dockerChooseAppEndpoint([]dockerAppEndpoint{{"127.0.0.1", 18080, 80}, {"127.0.0.1", 28080, 80}}, 80, 8080); ok {
		t.Fatal("ambiguous endpoints must not silently select an unrelated port")
	}
	chosen, ok := dockerChooseAppEndpoint([]dockerAppEndpoint{{"::", 18080, 80}, {"0.0.0.0", 18080, 80}}, 80, 8080)
	if !ok || chosen.Bind != "0.0.0.0" {
		t.Fatal("dual-stack publishing should select a stable local address", chosen, ok)
	}
	if !dockerLoopbackBind("127.0.0.2") || !dockerLoopbackBind("::1") || dockerLoopbackBind("0.0.0.0") {
		t.Fatal("SSH links must respect all loopback addresses")
	}
}

func TestDockerComposeFailureRecoveryHints(t *testing.T) {
	for _, tc := range []struct{ log, want string }{
		{"unauthorized: authentication required", "镜像仓库"},
		{"no matching manifest for linux/arm64", "架构"},
		{"manifest unknown", "标签"},
		{"no space left on device", "存储空间"},
		{"permission denied", "读写权限"},
		{"bind source path does not exist", "Docker 所在主机"},
		{"dial tcp: i/o timeout", "网络"},
	} {
		err := dockerComposeFailure(&dockerAPIError{Status: 500, Message: "exit status 1"}, []string{tc.log})
		if !strings.Contains(err.Error(), tc.want) {
			t.Fatal(tc.log, err)
		}
	}
}
