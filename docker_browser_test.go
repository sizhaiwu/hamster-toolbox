package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Opt-in isolated UI fixture. Docker requests terminate in the synthetic daemon;
// it never invokes a user's Docker engine or deploys an application.
func TestDockerBrowserFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_DOCKER_BROWSER_QA")
	if dir == "" {
		t.Skip("opt-in Docker browser fixture")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute QA directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	s, b, _ := workspaceFixture(t)
	e, daemon := dockerTestEngine(t)
	m := s.dockerManager()
	m.catalogCache = &dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin", LastCheck: time.Now()}
	m.publicClient = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() == dockerPublicIconsURL {
			data, err := os.ReadFile(filepath.Join(dir, "app-icons.zip"))
			if err != nil {
				return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data)), Header: make(http.Header)}, nil
		}
		if strings.HasSuffix(r.URL.Path, ".zip") {
			slug := strings.TrimSuffix(path.Base(r.URL.Path), ".zip")
			data := dockerTestTemplateZIP(t, map[string]string{slug + "/docker-compose.yml": "services:\n  app:\n    image: nginx:fixture\n    ports: ['${WEB_HTTP_PORT}:80']\n", slug + "/.env": "WEB_HTTP_PORT=8080\nAPP_PATH=.\n", slug + "/config/example.txt": "Synthetic demonstration only"})
			return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data)), Header: make(http.Header)}, nil
		}
		return dockerPublicReply("{\"name\":\"nginx\",\"namespace\":\"library\",\"description\":\"Web server for static sites and reverse proxy.\",\"full_description\":\"# Nginx\\nA web server for static sites and reverse proxy.\\n\\n## Quick start\\nUse port 80 in the container and choose an unused local port.\\n\\n```sh\\ndocker pull nginx:stable-alpine\\n```\",\"pull_count\":10000000000,\"star_count\":23000,\"last_updated\":\"2026-12-01T00:00:00Z\",\"results\":[{\"name\":\"nginx\",\"namespace\":\"library\",\"description\":\"Web server\",\"pull_count\":10000000000,\"star_count\":23000,\"last_updated\":\"2026-12-01T00:00:00Z\"}]}"), nil
	})}
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	app, err := dockerBuildApp(e, dockerAppOptions{ID: "nginx", Name: "demo-website", Port: 8080, Bind: "127.0.0.1"}, dockerDefaultPreferences(), false)
	if err != nil {
		t.Fatal(err)
	}
	app.ID, app.HostID = "synthetic-website", "local"
	app.Version = dockerProjectVersion(app)
	m.store.Projects = []dockerProject{app}
	// Synthetic metadata only: no application is deployed by this fixture.
	daemon.mu.Lock()
	_ = json.Unmarshal([]byte(`{"cpu_stats":{"cpu_usage":{"total_usage":120},"system_cpu_usage":1000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":100},"system_cpu_usage":800},"memory_stats":{"usage":134217728,"limit":536870912,"stats":{"inactive_file":16777216}},"networks":{"eth0":{"rx_bytes":1048576,"tx_bytes":262144}},"blkio_stats":{"io_service_bytes_recursive":[{"op":"Read","value":10485760},{"op":"Write","value":2097152}]},"pids_stats":{"current":4}}`), &daemon.stats)
	daemon.containers = []any{map[string]any{"Id": dockerTestID, "Names": []string{"/demo-container"}, "Image": "nginx:fixture", "State": "running", "Status": "Up 1 hour", "Labels": map[string]string{"com.docker.compose.project": "demo-website"}, "Ports": []any{}}}
	_ = json.Unmarshal([]byte(`{"Id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","Name":"/demo-container","Image":"sha256:synthetic","Created":"2026-01-01T00:00:00Z","Config":{"Image":"nginx:fixture","Cmd":["nginx","-g","daemon off;"],"Env":["APP_ENV=demo","API_TOKEN=synthetic-demo-only"],"Labels":{"com.docker.compose.project":"demo-website"}},"State":{"Status":"running","StartedAt":"2026-12-01T00:00:00Z"},"HostConfig":{"NetworkMode":"bridge","RestartPolicy":{"Name":"unless-stopped"}},"Mounts":[{"Type":"volume","Name":"demo-data","Source":"/synthetic/docker/volumes/demo-data","Destination":"/data","RW":true}],"NetworkSettings":{"Ports":{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8080"}]},"Networks":{"demo-network":{"IPAddress":"172.20.0.2","Gateway":"172.20.0.1","MacAddress":"02:42:ac:14:00:02"}}}}`), &daemon.inspection)
	daemon.mu.Unlock()
	m.jobs["synthetic-first-start"] = &dockerJob{ID: "synthetic-first-start", Owner: "local", HostID: "local", Name: "setup-install", Status: "attention", Error: "演示：首次启动等待条款确认", Started: time.Now().Add(-2 * time.Minute), Finished: time.Now().Add(-time.Minute), cancel: func() {}}
	sshProfile, _ := dockerSSHTestFixture(t, http.HandlerFunc((&dockerTestDaemon{}).handler))
	sshProfile.ID = ""
	sshProfile.Name = "演示 Linux 服务器"
	sshProfile.Auth = "interactive"
	sshProfile.Password = ""
	sshProfile, err = s.serverManager().saveProfile(sshProfile, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.saveHost(dockerHost{Name: "SSH 动态验证演示", Kind: "ssh", SSHProfileID: sshProfile.ID}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.closeServers)
	local := sshBrowserHTTPServer(t, s.httpHandler())
	defer local.Close()
	remote := sshBrowserHTTPServer(t, http.HandlerFunc(b.remote))
	defer remote.Close()
	info := map[string]string{"LocalURL": local.URL + "/docker.html?session=" + s.token, "RemoteURL": remote.URL, "Password": testWorkspacePassword}
	data, _ := json.Marshal(info)
	if err := os.WriteFile(filepath.Join(dir, "fixture.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Minute)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(filepath.Join(dir, "done")); err == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("Docker browser fixture timed out")
}
