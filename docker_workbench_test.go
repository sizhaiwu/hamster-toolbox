package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func dockerDemoApp(t *testing.T, id string) dockerAppOptions {
	t.Helper()
	item, err := dockerCatalogItem(id)
	if err != nil {
		t.Fatal(err)
	}
	return dockerAppOptions{ID: id, Name: "test-" + id, Version: item.Tags[0], Bind: "127.0.0.1", Port: item.Port, Password: "test-${VALUE}:\"' 密码", MediaDirectory: filepath.Join(t.TempDir(), "media")}
}

func TestDockerAppCatalogAndValidation(t *testing.T) {
	e := &dockerEngine{os: "linux"}
	for _, item := range dockerAppCatalog {
		t.Run(item.ID, func(t *testing.T) {
			options := dockerDemoApp(t, item.ID)
			for _, tag := range item.Tags {
				options.Version = tag
				p, err := dockerBuildApp(e, options, dockerDefaultPreferences(), false)
				if err != nil {
					t.Fatal(err)
				}
				var doc struct {
					Services map[string]map[string]any
					Volumes  map[string]any
				}
				if err = json.Unmarshal([]byte(p.YAML), &doc); err != nil {
					t.Fatal(err)
				}
				app := doc.Services["app"]
				if app["image"] != item.Image+":"+tag || len(doc.Volumes) == 0 {
					t.Fatal("missing image/persistent volumes")
				}
				if item.Media {
					mounts := app["volumes"].([]any)
					media := mounts[len(mounts)-1].(map[string]any)
					if media["read_only"] != true {
						t.Fatal("media must be read only")
					}
				}
				if item.Password && !strings.Contains(p.YAML, "$${VALUE}") {
					t.Fatal("Compose variable escaping missing")
				}
				if item.ID == "wordpress" || item.ID == "nextcloud" {
					if _, ok := doc.Services["database"]["ports"]; ok {
						t.Fatal("internal database exposed")
					}
				}
				preview, err := dockerBuildApp(e, options, dockerDefaultPreferences(), true)
				if err != nil || strings.Contains(preview.YAML, "VALUE") || strings.Contains(preview.Application.Password, "VALUE") {
					t.Fatal("preview exposed secret", err)
				}
			}
		})
	}
	options := dockerDemoApp(t, "redis")
	for _, change := range []func(*dockerAppOptions){func(p *dockerAppOptions) { p.Name = "../bad" }, func(p *dockerAppOptions) { p.Port = 0 }, func(p *dockerAppOptions) { p.Bind = "not-ip" }, func(p *dockerAppOptions) { p.Password = "" }, func(p *dockerAppOptions) { p.Version = "unknown" }, func(p *dockerAppOptions) { p.DataDirectory = string(filepath.Separator) }} {
		bad := options
		change(&bad)
		if _, err := dockerBuildApp(e, bad, dockerDefaultPreferences(), false); err == nil {
			t.Fatal("accepted invalid options")
		}
	}
	if _, err := dockerBuildApp(&dockerEngine{os: "windows"}, options, dockerDefaultPreferences(), false); err == nil {
		t.Fatal("Linux apps offered for Windows containers")
	}
}

func TestDockerWorkbenchEncryptedStoreAndPublicViews(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	reg := dockerRegistry{Name: "Example", Server: "registry.example.test:5000", Namespace: "team", Username: "demo", Password: "synthetic-registry-secret"}
	w := dockerTestCall(t, s, dockerRequest{Action: "registry-save", Registry: reg})
	if w.Code != 200 || strings.Contains(w.Body.String(), reg.Password) {
		t.Fatal(w.Code, w.Body.String())
	}
	var view dockerRegistryPublic
	json.Unmarshal(w.Body.Bytes(), &view)
	reg.ID = view.ID
	reg.Password = ""
	w = dockerTestCall(t, s, dockerRequest{Action: "registry-save", Registry: reg})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	saved, err := s.dockerManager().registry(view.ID)
	if err != nil || saved.Password != "synthetic-registry-secret" {
		t.Fatal("blank edit should preserve encrypted password", err)
	}
	options := dockerDemoApp(t, "postgres")
	w = dockerTestCall(t, s, dockerRequest{Action: "app-preview", HostID: "local", App: options})
	if w.Code != 200 || strings.Contains(w.Body.String(), "VALUE") {
		t.Fatal(w.Code, w.Body.String())
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "app-install", HostID: "local", App: options})
	if w.Code == 200 {
		t.Fatal("installation must require confirmation")
	}
	m := s.dockerManager()
	p, _ := dockerBuildApp(&dockerEngine{os: "linux"}, options, dockerDefaultPreferences(), false)
	p.ID = "app-fixture"
	p.HostID = "local"
	p.Version = dockerProjectVersion(p)
	m.mu.Lock()
	next := m.store
	next.Projects = append(next.Projects, p)
	err = m.persist(next)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"projects", "apps-list", "registries"} {
		w = dockerTestCall(t, s, dockerRequest{Action: action, HostID: "local"})
		if w.Code != 200 || strings.Contains(w.Body.String(), "VALUE") || strings.Contains(w.Body.String(), saved.Password) {
			t.Fatal("public list leaked secret", action, w.Body.String())
		}
	}
	files, err := filepath.Glob(filepath.Join(s.dataDir, "docker*"))
	if err != nil || len(files) == 0 {
		t.Fatal("store missing")
	}
	for _, name := range files {
		b, _ := os.ReadFile(name)
		if bytes.Contains(b, []byte(saved.Password)) || bytes.Contains(b, []byte("VALUE")) {
			t.Fatal("plaintext persisted")
		}
	}
	reg.Username = "changed"
	w = dockerTestCall(t, s, dockerRequest{Action: "registry-save", Registry: reg})
	saved, err = m.registry(reg.ID)
	if w.Code != 200 || err != nil || saved.Password != "" {
		t.Fatal("changed account must not retain old credential")
	}
	prefs := dockerDefaultPreferences()
	prefs.MemoryMB = 384
	w = dockerTestCall(t, s, dockerRequest{Action: "preferences-save", HostID: "local", Preferences: prefs})
	if w.Code != 200 || m.preferences("local").MemoryMB != 384 || m.preferences("other-host").MemoryMB != 0 {
		t.Fatal("host defaults leaked across hosts", w.Body.String())
	}
	loaded := (&server{dataDir: s.dataDir}).dockerManager()
	if loaded.loadErr != nil || loaded.preferences("local").MemoryMB != 384 {
		t.Fatal("defaults did not survive reload", loaded.loadErr)
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "image-push", HostID: "local", RegistryID: reg.ID, Repository: "demo", Tag: "latest", ID: "sha256:" + dockerTestID})
	if w.Code == 200 {
		t.Fatal("push requires full target confirmation")
	}
	if len(m.jobs) != 0 {
		t.Fatal("unconfirmed actions started jobs")
	}
}

func TestDockerRegistryScopeAndBrowsing(t *testing.T) {
	reg, err := dockerValidateRegistry(dockerRegistry{Name: "test", Server: "https://registry.example.test:5000/", Namespace: "team"})
	if err != nil || reg.Server != "registry.example.test:5000" {
		t.Fatal(reg, err)
	}
	ref, err := dockerRegistryReference(reg, "demo", "v1", true)
	if err != nil || ref != "registry.example.test:5000/team/demo:v1" {
		t.Fatal(ref, err)
	}
	ref, err = dockerRegistryReference(reg, "other/demo", "v1", true)
	if err != nil || ref != "registry.example.test:5000/other/demo:v1" {
		t.Fatal("explicit namespace must not be prefixed twice", ref, err)
	}
	if dockerRegistryImageScope(reg, "evil.test/team/demo:v1") == nil {
		t.Fatal("credential scope mismatch accepted")
	}
	if _, err = dockerRegistryReference(dockerHubRegistry(), "nginx", "latest", true); err == nil {
		t.Fatal("Hub push without namespace")
	}
	for _, server := range []string{"https://user:secret@example.test", "example.test/path", "http://example.test", "example.test?query=1"} {
		if _, err = dockerValidateRegistry(dockerRegistry{Name: "bad", Server: server}); err == nil {
			t.Fatal("invalid address accepted", server)
		}
	}
	calls := 0
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		user, pass, ok := r.BasicAuth()
		if !ok || user != "demo" || pass != "test-secret" {
			t.Error("missing scoped Basic auth")
		}
		if strings.Contains(r.URL.Path, "challenge") {
			w.Header().Set("WWW-Authenticate", `Bearer realm="https://evil.example.test/token",service="test"`)
			w.WriteHeader(401)
			return
		}
		if strings.Contains(r.URL.Path, "redirect") {
			http.Redirect(w, r, "https://evil.example.test", 302)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"repositories":["team/app"]}`))
	}))
	defer fixture.Close()
	reg = dockerRegistry{Server: strings.TrimPrefix(fixture.URL, "http://"), HTTP: true, Username: "demo", Password: "test-secret"}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	b, err := dockerRegistryJSON(ctx, &dockerEngine{}, reg, "/v2/_catalog?n=100")
	if err != nil || !strings.Contains(string(b), "team/app") {
		t.Fatal(string(b), err)
	}
	for _, route := range []string{"/challenge", "/redirect"} {
		if _, err = dockerRegistryJSON(ctx, &dockerEngine{}, reg, route); err == nil {
			t.Fatal("unsafe auth/redirect accepted")
		}
	}
	if calls != 3 {
		t.Fatal("unexpected extra request", calls)
	}
}

func TestDockerCLIHelperEnvironment(t *testing.T) {
	t.Setenv("DOCKER_HOST", "tcp://unwanted.test:2375")
	t.Setenv("COMPOSE_FILE", "unwanted.yaml")
	program := filepath.Join(t.TempDir(), "docker-bin", "docker")
	env := dockerCLIEnvironmentForProgram("unix:///synthetic.sock", program)
	found := false
	for _, value := range env {
		key, v, _ := strings.Cut(value, "=")
		if strings.EqualFold(key, "PATH") {
			found = strings.HasPrefix(v, filepath.Dir(program)+string(os.PathListSeparator))
		}
		if key == "COMPOSE_FILE" || strings.Contains(value, "unwanted.test") {
			t.Fatal("inherited external Docker/Compose target")
		}
	}
	if !found {
		t.Fatal("Docker credential helper directory not prepended")
	}
}

func TestDockerEngineConfigMergeAndAtomicFiles(t *testing.T) {
	raw := []byte(`{"live-restore":true,"custom":{"keep":1},"log-opts":{"labels":"app"}}`)
	settings := dockerEngineSettings{Mirrors: []string{"https://mirror.example.test"}, DNS: []string{"1.1.1.1", "::1"}, LogMaxMB: 10, LogFiles: 4, HTTPProxy: "http://127.0.0.1:8080"}
	b, err := dockerMergeEngineSettings(raw, settings, "v1.52")
	if err != nil {
		t.Fatal(err)
	}
	var result map[string]any
	json.Unmarshal(b, &result)
	if result["live-restore"] != true || result["custom"] == nil || result["log-opts"].(map[string]any)["labels"] != "app" {
		t.Fatal("unrelated config lost")
	}
	for _, change := range []func(*dockerEngineSettings){func(p *dockerEngineSettings) { p.Mirrors = []string{"http://insecure.test"} }, func(p *dockerEngineSettings) { p.DNS = []string{"dns.example.test"} }, func(p *dockerEngineSettings) { p.LogFiles = 0 }, func(p *dockerEngineSettings) { p.HTTPProxy = "file:///bad" }} {
		bad := settings
		change(&bad)
		if _, err = dockerMergeEngineSettings(raw, bad, "v1.52"); err == nil {
			t.Fatal("invalid engine settings")
		}
	}
	if _, err = dockerMergeEngineSettings(raw, settings, "v1.41"); err == nil {
		t.Fatal("proxy requires supported engine")
	}
	access := dockerDaemonFiles{filename: filepath.Join(t.TempDir(), "docker", "daemon.json")}
	if err = access.write(access.filename, raw); err != nil {
		t.Fatal(err)
	}
	before, _, err := access.settings()
	if err != nil {
		t.Fatal(err)
	}
	if err = access.write(access.filename+".hamster-backup", raw); err != nil {
		t.Fatal(err)
	}
	if err = access.write(access.filename, b); err != nil {
		t.Fatal(err)
	}
	after, _, err := access.settings()
	if err != nil || before.Version == after.Version || after.LogMaxMB != 10 {
		t.Fatal(after, err)
	}
	backup, _ := access.read(access.filename + ".hamster-backup")
	if !bytes.Equal(backup, raw) {
		t.Fatal("backup changed")
	}
	entries, _ := os.ReadDir(filepath.Dir(access.filename))
	if len(entries) != 2 {
		t.Fatal("temporary file leaked", entries)
	}
}

// Optional real CLI validation. This runs only `compose config --quiet`: no pull,
// engine config writes, deployment or user resources are involved.
func TestDockerAppRealComposeConfig(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_COMPOSE_QA") != "1" {
		t.Skip("opt-in local Compose parser check")
	}
	program, err := dockerProgram()
	if err != nil {
		t.Fatal(err)
	}
	for _, definition := range dockerBundledCatalog.Apps {
		if definition.Guided {
			continue
		}
		item := definition.dockerAppCatalogItem
		for _, tag := range item.Tags {
			t.Run(item.ID+"/"+tag, func(t *testing.T) {
				options := dockerDemoApp(t, item.ID)
				options.Version = tag
				options.Values = map[string]string{}
				if definition.Recipe != nil {
					for _, f := range definition.Recipe.Parameters {
						if f.Required && f.Default == "" {
							options.Values[f.Key] = "synthetic-test"
							if f.Type == "email" {
								options.Values[f.Key] = "demo@example.test"
							}
							if f.Type == "number" {
								options.Values[f.Key] = "1"
							}
						}
					}
				}
				p, err := dockerBuildApp(&dockerEngine{os: "linux"}, options, dockerDefaultPreferences(), false)
				if err != nil {
					t.Fatal(err)
				}
				filename := filepath.Join(t.TempDir(), "compose.json")
				if err = os.WriteFile(filename, []byte(p.YAML), 0600); err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				cmd := exec.CommandContext(ctx, program, "compose", "--project-name", "hamster-synthetic-qa", "--file", filename, "config", "--quiet")
				prepareDockerCommand(cmd)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatal(item.ID, err, string(out))
				}
			})
		}
	}
}

// Explicit opt-in: deploy one uniquely named loopback-only synthetic application.
// Cleanup targets this project's own containers, network and named volumes only.
func TestDockerAppDeploymentSmoke(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_DEPLOY_QA") != "1" {
		t.Skip("opt-in isolated Docker deployment")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "synthetic-qa", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	name := "hamster-synthetic-qa-" + strings.ToLower(randomID())[:16]
	p, err := dockerBuildApp(e, dockerAppOptions{ID: "nginx", Name: name, Bind: "127.0.0.1", Port: port}, dockerDefaultPreferences(), false)
	if err != nil {
		t.Fatal(err)
	}
	p.ID = name
	p.HostID = e.host.ID
	dataDir := t.TempDir()
	dir := dockerLocalProjectDir(dataDir, p.ID)
	j := &dockerJob{}
	defer func() {
		clean, stop := context.WithTimeout(context.Background(), 25*time.Second)
		defer stop()
		if _, err := os.Stat(filepath.Join(dir, "compose.yaml")); err == nil {
			err = e.composeCommand(clean, dir, []string{"compose", "--project-name", name, "--file", filepath.Join(dir, "compose.yaml"), "down", "--volumes", "--timeout", "5"}, io.Discard)
			if err != nil {
				t.Error("synthetic project cleanup failed", name, err)
			}
		}
	}()
	if err = e.runCompose(ctx, dataDir, p, "compose-up", j); err != nil {
		t.Fatal(err, strings.Join(j.info().Logs, "\n"))
	}
	client := &http.Client{Timeout: 3 * time.Second}
	address := "http://" + net.JoinHostPort("127.0.0.1", fmt.Sprint(port))
	response, err := client.Get(address)
	if err != nil {
		t.Fatal(err)
	}
	text, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
	response.Body.Close()
	if response.StatusCode != 200 || !strings.Contains(string(text), "Welcome to nginx") {
		t.Fatal("application access failed", response.StatusCode)
	}
	if err = e.runCompose(ctx, dataDir, p, "compose-down", j); err != nil {
		t.Fatal(err)
	}
	var volume map[string]any
	if err = e.json(ctx, "GET", "/volumes/"+name+"_web-data", nil, &volume, true); err != nil {
		t.Fatal("application removal lost persistent data volume", err)
	}
	if err = e.runCompose(ctx, dataDir, p, "compose-up", j); err != nil {
		t.Fatal("redeploy failed", err)
	}
	response, err = client.Get(address)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatal("redeployed app unavailable")
	}
	t.Log("isolated Nginx install, HTTP access, data-preserving removal and redeployment passed")
}
