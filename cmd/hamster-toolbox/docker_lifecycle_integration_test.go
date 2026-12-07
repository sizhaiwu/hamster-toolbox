package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"golang.org/x/crypto/bcrypt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Opt-in real Engine acceptance test. Every mutable resource has this test's
// unique prefix. No daemon configuration, user resources or global prune calls.
func TestDockerLifecycleIntegration(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_LIFECYCLE_QA") != "1" {
		t.Skip("opt-in isolated Engine lifecycle acceptance")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local", Name: "Synthetic lifecycle QA"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	if e.os != "linux" {
		t.Skip("this fixture uses Linux images")
	}
	s := &server{dataDir: t.TempDir(), token: "synthetic-lifecycle-token"}
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	prefix := "hamster-lifecycle-qa-" + strings.ToLower(randomID())[:12]
	t.Setenv("WEB_HTTP_PORT", "1")
	web, registry, volume, network := prefix+"-web", prefix+"-registry", prefix+"-data", prefix+"-network"
	templateName := prefix + "-app"
	var registryRef string
	defer func() {
		m.closeOwner("")
		cleanup, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		for _, name := range []string{web, registry} {
			if !strings.HasPrefix(name, prefix+"-") {
				t.Error("unsafe fixture cleanup")
				continue
			}
			_ = e.json(cleanup, "DELETE", "/containers/"+name+"?force=true&v=false", nil, nil, true)
		}
		m.mu.Lock()
		projects := append([]dockerProject{}, m.store.Projects...)
		m.mu.Unlock()
		for _, p := range projects {
			if p.Name == templateName {
				j := &dockerJob{}
				if err := e.runCompose(cleanup, s.dataDir, p, "compose-down", j); err != nil {
					t.Error("template cleanup", err, j.info().Logs)
				}
			}
		}
		for _, name := range []string{volume, prefix + "-registry-data"} {
			_ = e.json(cleanup, "DELETE", "/volumes/"+name, nil, nil, true)
		}
		_ = e.json(cleanup, "DELETE", "/networks/"+network, nil, nil, true)
		if registryRef != "" {
			_ = e.json(cleanup, "DELETE", "/images/"+url.PathEscape(registryRef), nil, nil, true)
		}
	}()
	call := func(q dockerRequest, out any) {
		t.Helper()
		q.HostID = "local"
		w := dockerTestCall(t, s, q)
		if w.Code != 200 {
			t.Fatalf("%s: HTTP %d: %s", q.Action, w.Code, w.Body.String())
		}
		if out != nil && json.Unmarshal(w.Body.Bytes(), out) != nil {
			t.Fatalf("%s: invalid response", q.Action)
		}
	}
	wait := func(id string) dockerJobInfo {
		t.Helper()
		deadline := time.Now().Add(3 * time.Minute)
		for time.Now().Before(deadline) {
			m.mu.Lock()
			job := m.jobs[id]
			m.mu.Unlock()
			if job == nil {
				t.Fatal("missing job")
			}
			info := job.info()
			if info.Status != "running" {
				if info.Status != "done" {
					t.Fatalf("%s: %s\n%s", info.Name, info.Error, strings.Join(info.Logs, "\n"))
				}
				return info
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatal("job timed out", id)
		return dockerJobInfo{}
	}
	task := func(q dockerRequest) { t.Helper(); var job dockerJobInfo; call(q, &job); wait(job.ID) }
	port := func() int {
		t.Helper()
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		n := listener.Addr().(*net.TCPAddr).Port
		listener.Close()
		return n
	}
	readContainer := func(name string) map[string]any {
		t.Helper()
		var value map[string]any
		if err := e.json(ctx, "GET", "/containers/"+name+"/json", nil, &value, true); err != nil {
			t.Fatal(err)
		}
		return value
	}
	requestURL := func(address, expected string) {
		t.Helper()
		client := &http.Client{Timeout: 2 * time.Second}
		deadline := time.Now().Add(35 * time.Second)
		for time.Now().Before(deadline) {
			req, _ := http.NewRequest("GET", address, nil)
			if strings.HasSuffix(address, "/v2/") {
				req.SetBasicAuth("synthetic-user", "synthetic-registry-password")
			}
			res, err := client.Do(req)
			if err == nil {
				b, _ := io.ReadAll(io.LimitReader(res.Body, 10000))
				res.Body.Close()
				if res.StatusCode == 200 && strings.Contains(string(b), expected) {
					return
				}
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Fatal("service not ready", address)
	}
	exec := func(id, command string) string {
		t.Helper()
		var created struct{ ID string }
		if err := e.json(ctx, "POST", "/containers/"+id+"/exec", map[string]any{"AttachStdout": true, "AttachStderr": true, "Cmd": []string{"sh", "-c", command}}, &created, true); err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(map[string]bool{"Detach": false, "Tty": false})
		res, err := e.request(ctx, "POST", "/exec/"+created.ID+"/start", bytes.NewReader(body), true)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, err := dockerLogBytes(res.Body, false, 10000)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	task(dockerRequest{Action: "create-network", Name: network})
	task(dockerRequest{Action: "create-volume", Name: volume})
	webPort := port()
	spec := dockerContainerSpec{Name: web, Image: "nginx:alpine", Start: true, Restart: "no", MemoryMB: 128, CPUs: .5, Ports: []dockerPort{{HostIP: "127.0.0.1", HostPort: fmt.Sprint(webPort), ContainerPort: "80", Protocol: "tcp"}}, Mounts: []dockerMount{{Type: "volume", Source: volume, Target: "/qa-data"}}}
	task(dockerRequest{Action: "create", Container: spec})
	container := readContainer(web)
	id := container["Id"].(string)
	requestURL(fmt.Sprintf("http://127.0.0.1:%d", webPort), "Welcome to nginx")
	if !strings.Contains(exec(id, "printf synthetic-persistent-marker > /qa-data/marker; cat /qa-data/marker"), "synthetic-persistent-marker") {
		t.Fatal("volume write failed")
	}
	var settings struct{ Version string }
	call(dockerRequest{Action: "container-settings", ID: id}, &settings)
	task(dockerRequest{Action: "container-update", ID: id, Confirm: "更新容器设置", Update: dockerContainerUpdate{Version: settings.Version, ChangeMemory: true, MemoryMB: 256, ChangeCPU: true, CPUs: .75, ChangeRestart: true, Restart: "unless-stopped"}})
	config := readContainer(web)["HostConfig"].(map[string]any)
	if config["Memory"] != float64(256<<20) || config["NanoCpus"] != float64(750000000) {
		t.Fatal("resource update not applied", config)
	}
	var networks []struct{ ID, Name string }
	call(dockerRequest{Action: "networks"}, &networks)
	networkID := ""
	for _, item := range networks {
		if item.Name == network {
			networkID = item.ID
		}
	}
	if networkID == "" {
		t.Fatal("created network missing")
	}
	task(dockerRequest{Action: "network-attach", ID: id, NetworkID: networkID, Aliases: []string{"synthetic-web"}})
	if readContainer(web)["NetworkSettings"].(map[string]any)["Networks"].(map[string]any)[network] == nil {
		t.Fatal("network attach did not apply")
	}
	task(dockerRequest{Action: "network-detach", ID: id, NetworkID: networkID, Confirm: network})
	for _, action := range []string{"pause", "unpause", "restart", "stop", "start"} {
		task(dockerRequest{Action: action, ID: id})
	}
	requestURL(fmt.Sprintf("http://127.0.0.1:%d", webPort), "Welcome to nginx")
	var logs struct{ Text string }
	call(dockerRequest{Action: "logs", ID: id}, &logs)
	if !strings.Contains(logs.Text, "GET /") {
		t.Fatal("real container logs missing")
	}
	call(dockerRequest{Action: "stats", ID: id}, nil)
	t.Log("container create/access, exec, limits/restart policy, network attach/detach, pause/resume/restart/stop/start, logs/stats passed")

	httpServer := httptest.NewServer(s.httpHandler())
	defer httpServer.Close()
	var download map[string]string
	call(dockerRequest{Action: "export-image", ID: container["Image"].(string)}, &download)
	response, err := http.Get(httpServer.URL + download["URL"])
	if err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(t.TempDir(), "image.tar")
	file, err := os.Create(archive)
	if err != nil {
		t.Fatal(err)
	}
	n, err := io.Copy(file, response.Body)
	file.Close()
	response.Body.Close()
	if err != nil || n < 1024 {
		t.Fatal("export failed", n, err)
	}
	file, err = os.Open(archive)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", httpServer.URL+"/api/docker/upload?host=local", file)
	req.ContentLength = n
	req.Header.Set("X-Toolbox-Token", s.token)
	req.Header.Set("Content-Type", "application/x-tar")
	response, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(io.LimitReader(response.Body, 10000))
	response.Body.Close()
	file.Close()
	if response.StatusCode != 200 {
		t.Fatal("import failed", response.Status, string(b))
	}
	t.Log("real image tar export/import passed")

	registryPort := port()
	authDirectory := t.TempDir()
	hash, err := bcrypt.GenerateFromPassword([]byte("synthetic-registry-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(authDirectory, "htpasswd"), append([]byte("synthetic-user:"), append(hash, '\n')...), 0644); err != nil {
		t.Fatal(err)
	}
	task(dockerRequest{Action: "create", Container: dockerContainerSpec{Name: registry, Image: "registry:3", Start: true, Restart: "no", Env: []string{"REGISTRY_AUTH=htpasswd", "REGISTRY_AUTH_HTPASSWD_REALM=SyntheticRegistry", "REGISTRY_AUTH_HTPASSWD_PATH=/auth/htpasswd"}, Ports: []dockerPort{{HostIP: "127.0.0.1", HostPort: fmt.Sprint(registryPort), ContainerPort: "5000", Protocol: "tcp"}}, Mounts: []dockerMount{{Type: "volume", Source: prefix + "-registry-data", Target: "/var/lib/registry"}, {Type: "bind", Source: authDirectory, Target: "/auth", ReadOnly: true}}}})
	serverAddress := fmt.Sprintf("127.0.0.1:%d", registryPort)
	requestURL("http://"+serverAddress+"/v2/", "{}")
	var reg dockerRegistryPublic
	call(dockerRequest{Action: "registry-save", Registry: dockerRegistry{Name: "Synthetic loopback registry", Server: serverAddress, Namespace: prefix, HTTP: true, Username: "synthetic-user", Password: "synthetic-registry-password"}}, &reg)
	prefs := dockerDefaultPreferences()
	prefs.RegistryIDs = []string{reg.ID}
	call(dockerRequest{Action: "preferences-save", Preferences: prefs}, nil)
	call(dockerRequest{Action: "registry-test", RegistryID: reg.ID}, nil)
	registryRef = serverAddress + "/" + prefix + "/web:fixture"
	task(dockerRequest{Action: "image-push", ID: container["Image"].(string), RegistryID: reg.ID, Repository: "web", Tag: "fixture", Confirm: registryRef})
	var repositories struct{ Items []string }
	call(dockerRequest{Action: "registry-repositories", RegistryID: reg.ID}, &repositories)
	if !containsString(repositories.Items, prefix+"/web") {
		t.Fatal("pushed repository missing")
	}
	var tags struct{ Items []string }
	call(dockerRequest{Action: "registry-tags", RegistryID: reg.ID, Repository: prefix + "/web"}, &tags)
	if !containsString(tags.Items, "fixture") {
		t.Fatal("pushed tag missing")
	}
	if err = e.json(ctx, "DELETE", "/images/"+url.PathEscape(registryRef), nil, nil, true); err != nil {
		t.Fatal(err)
	}
	task(dockerRequest{Action: "pull", Image: registryRef, RegistryID: reg.ID})
	t.Log("loopback registry validation, tag/push, repositories/tags and re-pull passed")

	task(dockerRequest{Action: "stop", ID: id})
	task(dockerRequest{Action: "remove-container", ID: id, Confirm: "删除"})
	var existingVolume any
	call(dockerRequest{Action: "resource-details", Kind: "volumes", Name: volume}, &existingVolume)
	spec.Image = registryRef
	task(dockerRequest{Action: "create", Container: spec, RegistryID: reg.ID})
	container = readContainer(web)
	id = container["Id"].(string)
	if !strings.Contains(exec(id, "cat /qa-data/marker"), "synthetic-persistent-marker") {
		t.Fatal("remove/recreate lost volume data")
	}
	t.Log("container removal preserves named volume and data on recreation")

	// Exercise the full public-template adapter using a synthetic source archive,
	// with real Compose, real support files and the loopback registry image.
	appPort := port()
	slug := "synthetic-lifecycle"
	zipData := dockerTestTemplateZIP(t, map[string]string{slug + "/docker-compose.yml": "services:\n  app:\n    image: " + registryRef + "\n    ports: ['${WEB_HTTP_PORT}:80']\n    volumes: ['./site:/usr/share/nginx/html:ro']\n    networks: [baota_net]\nnetworks:\n  baota_net:\n    external: true\n", slug + "/.env": "WEB_HTTP_PORT=8080\nAPP_PATH=.\n", slug + "/site/index.html": "synthetic template application"})
	definition := dockerAppDefinition{dockerAppCatalogItem: dockerAppCatalogItem{ID: "bt-" + slug, Name: "Synthetic Template", Category: "测试", Documentation: "https://example.test/docs", Tags: []string{"latest"}}, Guided: true, Template: &dockerAppTemplate{Slug: slug, Fields: []dockerAppParameter{{Key: "WEB_HTTP_PORT", Label: "端口", Type: "number", Default: fmt.Sprint(appPort)}}}}
	m.catalogMu.Lock()
	m.catalogCache = &dockerCatalogCache{Document: dockerCatalogDocument{FormatVersion: 1, Revision: "synthetic-lifecycle", Apps: []dockerAppDefinition{definition}}, Source: "imported"}
	m.catalogMu.Unlock()
	m.publicClient = &http.Client{Transport: dockerPublicTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(zipData))}, nil
	})}
	var template struct{ SHA string }
	options := dockerAppOptions{ID: definition.ID, Name: templateName, Version: "latest", Bind: "127.0.0.1", Values: map[string]string{"WEB_HTTP_PORT": fmt.Sprint(appPort)}}
	call(dockerRequest{Action: "app-template-info", App: options}, &template)
	call(dockerRequest{Action: "app-template-preview", App: options, TemplateSHA: template.SHA, CatalogRevision: "synthetic-lifecycle"}, nil)
	var installed struct {
		Job       dockerJobInfo
		ProjectID string
	}
	call(dockerRequest{Action: "app-template-install", App: options, TemplateSHA: template.SHA, CatalogRevision: "synthetic-lifecycle", Force: true, Confirm: "部署第三方模板"}, &installed)
	wait(installed.Job.ID)
	requestURL(fmt.Sprintf("http://127.0.0.1:%d", appPort), "synthetic template application")
	m.catalogMu.Lock()
	m.catalogCache = &dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin"}
	m.catalogMu.Unlock()
	var apps []struct {
		Project   dockerProject
		URL, Name string
	}
	call(dockerRequest{Action: "apps-list"}, &apps)
	if len(apps) != 1 || apps[0].Project.Application.Port != appPort || apps[0].URL != fmt.Sprintf("http://127.0.0.1:%d", appPort) || apps[0].Name != "Synthetic Template" {
		t.Fatal("template/catalog change lost app access", apps)
	}
	task(dockerRequest{Action: "app-update", ID: installed.ProjectID, Confirm: "更新应用"})
	requestURL(fmt.Sprintf("http://127.0.0.1:%d", appPort), "synthetic template application")
	for _, action := range []string{"compose-stop", "compose-start", "compose-logs", "compose-restart"} {
		task(dockerRequest{Action: action, ID: installed.ProjectID})
	}
	task(dockerRequest{Action: "compose-down", ID: installed.ProjectID, Confirm: "停止并移除"})
	task(dockerRequest{Action: "compose-up", ID: installed.ProjectID})
	requestURL(fmt.Sprintf("http://127.0.0.1:%d", appPort), "synthetic template application")
	t.Log("template download/preview/install, supporting files, stable access after catalog change, app update, Compose controls and redeploy passed")
}
