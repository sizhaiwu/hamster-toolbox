package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type dockerPublicTransport func(*http.Request) (*http.Response, error)

func (f dockerPublicTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func dockerPublicReply(text string) *http.Response {
	return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(text))}
}
func TestDockerCatalogCoverageAndRecipes(t *testing.T) {
	var coverage struct {
		EnabledSourceApps int
		Entries           []struct{ ApplicationID string }
	}
	b, err := os.ReadFile("catalog/coverage.json")
	if err != nil || json.Unmarshal(b, &coverage) != nil {
		t.Fatal(err)
	}
	if coverage.EnabledSourceApps < 296 || len(coverage.Entries) != coverage.EnabledSourceApps {
		t.Fatal("source coverage lost")
	}
	for _, entry := range coverage.Entries {
		if _, err := dockerDefinition(dockerBundledCatalog, entry.ApplicationID); err != nil {
			t.Fatal(entry, err)
		}
	}
	e := &dockerEngine{os: "linux"}
	for _, app := range dockerBundledCatalog.Apps {
		if app.Guided {
			if app.Template == nil {
				t.Fatal("placeholder instead of usable source", app.ID)
			}
			continue
		}
		t.Run(app.ID, func(t *testing.T) {
			o := dockerDemoApp(t, app.ID)
			o.Values = map[string]string{}
			if app.Recipe != nil {
				for _, f := range app.Recipe.Parameters {
					if f.Required && f.Default == "" {
						o.Values[f.Key] = "synthetic-test"
						if f.Type == "email" {
							o.Values[f.Key] = "demo@example.test"
						}
						if f.Type == "number" {
							o.Values[f.Key] = "1"
						}
					}
				}
			}
			for _, tag := range app.Tags {
				o.Version = tag
				p, err := dockerBuildApp(e, o, dockerDefaultPreferences(), false)
				if err != nil || !json.Valid([]byte(p.YAML)) {
					t.Fatal(err)
				}
				p, err = dockerBuildApp(e, o, dockerDefaultPreferences(), true)
				if err != nil || strings.Contains(p.YAML, "VALUE") {
					t.Fatal("secret preview", err)
				}
			}
		})
	}
	if _, err := dockerParseCatalog(append(append([]byte{}, dockerCatalogSeed...), []byte(" {}")...)); err == nil {
		t.Fatal("trailing JSON accepted")
	}
}
func TestDockerPublicCatalogMerge(t *testing.T) {
	b := []byte(`[{"appname":"new_demo","apptitle":"New Demo","appstatus":1,"appTypeCN":"实用工具","appdesc":"Demo","appversion":[{"m_version":"2","s_version":["1"]}],"field":[{"attr":"http_port","name":"端口","type":"number","default":8080}]},{"appname":"nginx","apptitle":"Nginx","appstatus":1}]`)
	out, err := dockerMergePublicApps(dockerBundledCatalog, b)
	if err != nil {
		t.Fatal(err)
	}
	app, err := dockerDefinition(out, "bt-new_demo")
	if err != nil || app.Template == nil || app.Tags[0] != "2.1" || app.Template.Fields[0].Key != "HTTP_PORT" {
		t.Fatal(app, err)
	}
	n := 0
	for _, a := range out.Apps {
		if strings.EqualFold(a.Name, "nginx") {
			n++
		}
	}
	if n != 1 {
		t.Fatal("duplicate native app")
	}
	for _, bad := range []string{`[]`, `[{"appname":"../evil","apptitle":"Bad","appstatus":1}]`, `<html>bad</html>`} {
		if _, err := dockerMergePublicApps(out, []byte(bad)); err == nil {
			t.Fatal("accepted invalid source")
		}
	}
}
func dockerTestTemplateZIP(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	for name, text := range files {
		f, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		f.Write([]byte(text))
	}
	z.Close()
	return data.Bytes()
}
func TestDockerTemplateArchiveAndAssets(t *testing.T) {
	good := map[string]string{"demo/docker-compose.yml": "services:\n  app:\n    image: nginx:alpine\n    ports: ['8080:80']\n    networks: [baota_net]\nnetworks:\n  baota_net:\n    external: true\n", "demo/.env": "PASSWORD=old\nAPP_PATH=/www/unsafe\n", "demo/config/site.conf": "seed"}
	b, err := dockerReadTemplate(dockerTestTemplateZIP(t, good), "demo")
	if err != nil {
		t.Fatal(err)
	}
	text, warnings, err := dockerAdaptTemplate(b, dockerAppOptions{Bind: "127.0.0.1"})
	if err != nil || !strings.Contains(text, "127.0.0.1:8080:80") || strings.Contains(text, "external: true") || len(warnings) == 0 {
		t.Fatal(text, warnings, err)
	}
	for _, bad := range []string{"demo/../evil", "demo/C:/evil", "demo/config\\evil", "other/file", "demo/CON", "demo/ends. "} {
		files := map[string]string{}
		for k, v := range good {
			files[k] = v
		}
		files[bad] = "bad"
		if _, err := dockerReadTemplate(dockerTestTemplateZIP(t, files), "demo"); err == nil {
			t.Fatal("unsafe archive accepted", bad)
		}
	}
	dir := t.TempDir()
	e := &dockerEngine{}
	p := dockerProject{Bundle: b.Files}
	if err = e.writeProjectBundle(context.Background(), dir, p); err != nil {
		t.Fatal(err)
	}
	filename := filepath.Join(dir, "config", "site.conf")
	os.WriteFile(filename, []byte("user-edited"), 0600)
	if err = e.writeProjectBundle(context.Background(), dir, p); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filename)
	if string(data) != "user-edited" {
		t.Fatal("reinstall overwrote user data")
	}
	p.Bundle = map[string][]byte{"../escape": []byte("bad")}
	if e.writeProjectBundle(context.Background(), dir, p) == nil {
		t.Fatal("unsafe project file accepted")
	}
}
func TestDockerPublicFetchAndSafeDescription(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	m := s.dockerManager()
	var calls atomic.Int32
	m.publicClient = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("credential leaked")
		}
		if strings.Contains(r.URL.Path, "namespaces/demo/") {
			return dockerPublicReply(`{"name":"app","namespace":"demo","description":"Demo","full_description":"# Hello\n<script>alert(1)</script>\n![tracking](https://example.test/pixel)\n[click](javascript:alert(1))"}`), nil
		}
		return dockerPublicReply(`{"results":[{"name":"low","namespace":"library","pull_count":1},{"name":"high","namespace":"library","pull_count":10}]}`), nil
	})}
	w := dockerTestCall(t, s, dockerRequest{Action: "hub-details", Name: "demo/app:latest"})
	var description struct{ HTML string }
	_ = json.Unmarshal(w.Body.Bytes(), &description)
	if w.Code != 200 || strings.Contains(description.HTML, "<script>") || strings.Contains(description.HTML, "<img ") || strings.Contains(description.HTML, "href=\"javascript") {
		t.Fatal(w.Code, w.Body.String())
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "hub-discover"})
	if w.Code != 200 || strings.Index(w.Body.String(), `"name":"high"`) > strings.Index(w.Body.String(), `"name":"low"`) {
		t.Fatal(w.Body.String())
	}
	before := calls.Load()
	dockerTestCall(t, s, dockerRequest{Action: "hub-discover"})
	if calls.Load() != before {
		t.Fatal("cache missed")
	}
	for _, address := range []string{"http://hub.docker.com/v2/x", "https://hub.docker.com.evil.test/v2/x", "https://download.bt.cn/src/dk_app/apps/templates/../evil.zip", "https://user:pass@hub.docker.com/v2/x"} {
		if _, err := m.publicDownload(context.Background(), address, 100); err == nil {
			t.Fatal("unsafe fetch", address)
		}
	}
}

// Explicit network opt-in: download source data and run the local Compose parser.
// This never pulls images, creates containers or changes daemon settings.
func TestDockerPublicTemplatesRealComposeConfig(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_SOURCE_QA") != "1" {
		t.Skip("opt-in public template parser check")
	}
	program, err := dockerProgram()
	if err != nil {
		t.Fatal(err)
	}
	s, _, _ := dockerTestServer(t)
	m := s.dockerManager()
	for _, app := range dockerBundledCatalog.Apps {
		if app.Template == nil {
			continue
		}
		t.Run(app.ID, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
			defer cancel()
			b, err := m.templateBundle(ctx, app.Template.Slug)
			if err != nil {
				t.Fatal(err)
			}
			portValues := map[string]string{}
			for _, f := range dockerTemplateFields(app.Template, b) {
				portValues[f.Key] = f.Default
			}
			text, _, err := dockerAdaptTemplate(b, dockerAppOptions{Bind: "127.0.0.1", Values: portValues})
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			e := &dockerEngine{}
			if err = e.writeProjectBundle(ctx, dir, dockerProject{Bundle: b.Files, BundleDirectories: b.Directories}); err != nil {
				t.Fatal(err)
			}
			env := b.Env + "\nAPP_PATH=.\nHOST_IP=127.0.0.1\nCPUS=0\nMEMORY_LIMIT=0\nCONTAINER_NAME=synthetic-qa\n"
			if len(app.Tags) > 0 {
				env += "VERSION=" + app.Tags[0] + "\n"
			}
			for _, f := range dockerTemplateFields(app.Template, b) {
				if f.Required && f.Default == "" {
					f.Default = "synthetic-test"
					if strings.HasSuffix(f.Key, "PATH") {
						f.Default = "./synthetic-data"
					}
				}
				if f.Default != "" {
					env += f.Key + "=" + dockerDotEnvValue(f.Default) + "\n"
				}
			}
			if err = os.WriteFile(filepath.Join(dir, ".env"), []byte(env), 0600); err != nil {
				t.Fatal(err)
			}
			filename := filepath.Join(dir, "compose.yaml")
			os.WriteFile(filename, []byte(text), 0600)
			cmd := exec.CommandContext(ctx, program, "compose", "--project-name", "synthetic-qa", "--file", filename, "config", "--quiet")
			cmd.Dir = dir
			prepareDockerCommand(cmd)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatal(fmt.Sprint(err), string(out))
			}
		})
	}
}

func TestDockerTemplateLiteralEnvironment(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_COMPOSE_QA") != "1" {
		t.Skip("opt-in Compose environment check")
	}
	program, err := dockerProgram()
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"a'b", `one\two`, `trailing\`, "${HOME} $$ value: 密码"} {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "compose.yaml"), []byte("services:\n  app:\n    image: nginx:alpine\n    environment:\n      PASSWORD: ${PASSWORD}\n"), 0600)
		os.WriteFile(filepath.Join(dir, ".env"), []byte("PASSWORD="+dockerDotEnvValue(value)+"\n"), 0600)
		cmd := exec.Command(program, "compose", "--project-directory", dir, "--file", filepath.Join(dir, "compose.yaml"), "config", "--environment")
		prepareDockerCommand(cmd)
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		found := ""
		for _, line := range strings.Split(string(out), "\n") {
			if strings.HasPrefix(line, "PASSWORD=") {
				found = strings.TrimSuffix(strings.TrimPrefix(line, "PASSWORD="), "\r")
			}
		}
		if found != value {
			t.Fatalf("environment changed: want %q got %q", value, found)
		}
	}
}
