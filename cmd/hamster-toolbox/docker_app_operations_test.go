package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestDockerApplicationOperationStatesAndOwnership(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	p, _ := dockerBuildApp(e, dockerDemoApp(t, "nginx"), dockerDefaultPreferences(), false)
	p.ID, p.HostID = "installing-fixture", "local"
	m.store.Projects = []dockerProject{p}
	j := &dockerJob{ID: "install-job", Owner: "local", HostID: "local", Name: "安装应用 · nginx", Status: "running", cancel: func() {}, Started: time.Now(), resources: []string{"compose:" + p.ID}, Logs: []string{"layer Downloading 32%"}}
	m.jobs[j.ID] = j
	op := m.appOperation("local", p, 0)
	if op == nil || op.State != "installing" || op.ID != j.ID || !strings.Contains(op.Phase, "下载") {
		t.Fatal("pulling images must show installation before any container exists", op)
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "apps-list", HostID: "local"})
	var rows []struct {
		State     string
		Operation *dockerAppOperation
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 || rows[0].State != "installing" || rows[0].Operation.ID != j.ID {
		t.Fatal("application card must associate the active task", w.Code, w.Body.String())
	}
	if other := m.appOperation("other-session", p, 0); other == nil || other.Status != "running" || other.ID != "" || other.Error != "" {
		t.Fatal("other sessions see busy state without task IDs or private errors", other)
	}
	j.mu.Lock()
	j.Status, j.Error = "failed", "Synthetic installation failure"
	j.mu.Unlock()
	w = dockerTestCall(t, s, dockerRequest{Action: "apps-list", HostID: "local"})
	json.Unmarshal(w.Body.Bytes(), &rows)
	if rows[0].State != "install-failed" || rows[0].Operation.Error != "Synthetic installation failure" {
		t.Fatal("installation errors require a visible recovery state", w.Body.String())
	}
	update := &dockerJob{ID: "update-job", Owner: "local", HostID: "local", Name: "更新应用 · nginx", Status: "running", cancel: func() {}, Started: time.Now().Add(time.Second), resources: []string{"compose-name:" + p.Name}}
	m.jobs[update.ID] = update
	if op := m.appOperation("local", p, 1); op.State != "updating" || op.ID != update.ID {
		t.Fatal("active update must take precedence over an old failure", op)
	}
	update.HostID = "another-host"
	if op := m.appOperation("local", p, 1); op.ID == update.ID {
		t.Fatal("same-name applications on different hosts must remain isolated")
	}
}
