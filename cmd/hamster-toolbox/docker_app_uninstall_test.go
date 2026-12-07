package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestDockerApplicationUninstallCommitsAfterDown(t *testing.T) {
	daemon := &dockerTestDaemon{}
	profile, commands := dockerSSHTestFixture(t, http.HandlerFunc(daemon.handler))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	client, _, err := sshDial(ctx, profile, false)
	if err != nil {
		t.Fatal(err)
	}
	e, err := newDockerEngine(ctx, dockerHost{ID: "remote", Kind: "ssh"}, client)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	s := &server{token: "synthetic-uninstall-owner", dataDir: t.TempDir()}
	defer s.closeServers()
	m := s.dockerManager()
	m.clients["local\x00remote"] = e
	p := dockerProject{ID: "remove-me", HostID: "remote", Name: "remove-me", ApplicationID: "nginx", YAML: "services:\n  app:\n    image: nginx:fixture\n"}
	p.Version = dockerProjectVersion(p)
	other := p
	other.ID = "keep-me"
	other.Name = "keep-me"
	other.Version = dockerProjectVersion(other)
	m.store.Projects = []dockerProject{p, other}
	w := dockerTestCall(t, s, dockerRequest{Action: "app-uninstall", HostID: "remote", ID: p.ID, ConfigVersion: p.Version, Confirm: "卸载应用"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var job dockerJobInfo
	if err = json.Unmarshal(w.Body.Bytes(), &job); err != nil {
		t.Fatal(err)
	}
	result := dockerWaitJob(t, m, job.ID)
	if result.Status != "done" {
		t.Fatal(result)
	}
	if _, err = m.project(p.ID); err == nil {
		t.Fatal("uninstalled app still listed")
	}
	if _, err = m.project(other.ID); err != nil {
		t.Fatal("unrelated app removed")
	}
	reloaded := (&server{dataDir: s.dataDir}).dockerManager()
	if _, err = reloaded.project(p.ID); err == nil {
		t.Fatal("uninstall did not persist")
	}
	down := false
	for _, command := range commands() {
		if strings.Contains(command, "'down'") {
			down = true
			if !strings.Contains(command, "--remove-orphans") {
				t.Fatal("uninstall should remove orphaned app services", command)
			}
			if strings.Contains(command, "--volumes") || strings.Contains(command, "'-v'") {
				t.Fatal("uninstall must retain volumes", command)
			}
		}
	}
	if !down {
		t.Fatal("configuration removed without Compose down")
	}
}

func TestDockerApplicationUninstallValidationAndFailure(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	p := dockerProject{ID: "failed-app", Name: "failed-app", HostID: "local", ApplicationID: "nginx", YAML: "services:\n  app:\n    image: nginx:fixture\n", TemplateSHA: strings.Repeat("a", 64), TemplateSlug: "missing"}
	p.Version = dockerProjectVersion(p)
	m.store.Projects = []dockerProject{p}
	for _, q := range []dockerRequest{
		{Action: "app-uninstall", HostID: "local", ID: p.ID},
		{Action: "app-uninstall", HostID: "local", ID: p.ID, Confirm: "卸载应用", ConfigVersion: "stale"},
		{Action: "app-uninstall", HostID: "other", ID: p.ID, Confirm: "卸载应用"},
	} {
		if w := dockerTestCall(t, s, q); w.Code == 200 {
			t.Fatal("accepted invalid uninstall", q)
		}
	}
	info, err := m.uninstallApp("local", e, dockerRequest{ID: p.ID, Confirm: "卸载应用"})
	if err != nil {
		t.Fatal(err)
	}
	result := dockerWaitJob(t, m, info.ID)
	if result.Status != "failed" {
		t.Fatal("missing template should fail before removal", result)
	}
	if _, err = m.project(p.ID); err != nil {
		t.Fatal("failed uninstall removed configuration")
	}
	stale := p
	stale.Version = "stale"
	if m.removeUninstalledApp(stale) == nil {
		t.Fatal("stale configuration removed")
	}
	m.loadErr = errors.New("synthetic persistence error")
	if m.removeUninstalledApp(p) == nil {
		t.Fatal("ignored persistence failure")
	}
	m.loadErr = nil
	if _, err = m.project(p.ID); err != nil {
		t.Fatal("persistence failure changed live configuration")
	}
}
