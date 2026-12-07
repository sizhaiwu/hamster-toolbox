package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestDockerSetupReadyReconcilesOnlyPendingSetup(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	finished := time.Now().Add(-time.Minute)
	cases := []*dockerJob{
		{ID: "pending", Owner: "local", HostID: "local", Name: "setup-install", Status: "attention", Error: "synthetic first-start terms pending", Finished: finished},
		{ID: "other-owner", Owner: "other", HostID: "local", Name: "setup-install", Status: "attention"},
		{ID: "other-host", Owner: "local", HostID: "elsewhere", Name: "setup-install", Status: "attention"},
		{ID: "failed", Owner: "local", HostID: "local", Name: "setup-install", Status: "failed", Error: "real installer failure"},
		{ID: "unrelated", Owner: "local", HostID: "local", Name: "pull", Status: "attention"},
	}
	m.mu.Lock()
	for _, j := range cases {
		j.cancel = func() {}
		m.jobs[j.ID] = j
	}
	m.mu.Unlock()
	if err := m.acceptSetupEngine("local", e.host, e); err != nil {
		t.Fatal(err)
	}
	pending := cases[0].info()
	if pending.Status != "done" || pending.Error != "" || !pending.Finished.Equal(finished) || !strings.Contains(strings.Join(pending.Logs, "\n"), "synthetic first-start terms pending") {
		t.Fatal("pending setup not reconciled with history", pending)
	}
	for _, j := range cases[1:] {
		if j.info().Status == "done" {
			t.Fatal("unrelated job changed", j.info())
		}
	}
	var info any
	if err := e.json(context.Background(), "GET", "/info", nil, &info, true); err != nil {
		t.Fatal("accepted existing engine was closed", err)
	}
}
func TestDockerSetupReadinessPollAutomaticallyConnects(t *testing.T) {
	s, e, d := dockerTestServer(t)
	m := s.dockerManager()
	pending := &dockerJob{ID: "pending", Owner: "local", HostID: "local", Name: "setup-install", Status: "attention", Error: "synthetic wait", cancel: func() {}}
	m.mu.Lock()
	delete(m.clients, "local\x00local")
	m.jobs[pending.ID] = pending
	m.mu.Unlock()
	d.mu.Lock()
	before := len(d.requests)
	d.mu.Unlock()
	m.checkSetupReadiness("remote-owner")
	d.mu.Lock()
	after := len(d.requests)
	d.mu.Unlock()
	if after != before {
		t.Fatal("remote owner triggered a local readiness probe")
	}
	for i := 0; i < 20; i++ {
		m.checkSetupReadiness("local")
	}
	deadline := time.Now().Add(3 * time.Second)
	for pending.info().Status != "done" {
		if time.Now().After(deadline) {
			t.Fatal("readiness poll never resolved setup", pending.info())
		}
		time.Sleep(5 * time.Millisecond)
	}
	connected, err := m.engine("local", "local")
	if err != nil || connected.endpoint != e.endpoint {
		t.Fatal("probe did not register the fixture engine", err)
	}
	d.mu.Lock()
	requests := append([]string{}, d.requests[before:]...)
	d.mu.Unlock()
	versions := 0
	for _, req := range requests {
		if strings.HasSuffix(req, " /version") {
			versions++
		}
	}
	if versions != 1 {
		t.Fatal("readiness probe was not throttled", requests)
	}
}
func TestDockerSetupReadyRejectsChangedHost(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	ctx, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	other, err := newDockerEngine(ctx, e.host, nil)
	if err != nil {
		t.Fatal(err)
	}
	changed := e.host
	changed.Name = "changed-during-install"
	if err = m.acceptSetupEngine("local", changed, other); err == nil {
		t.Fatal("changed host accepted")
	}
	existing, err := m.engine("local", "local")
	if err != nil || existing != e {
		t.Fatal("existing connection was replaced after a stale probe")
	}
}

func TestDockerSetupReadyRespectsExplicitDisconnect(t *testing.T) {
	s, _, d := dockerTestServer(t)
	m := s.dockerManager()
	pending := &dockerJob{ID: "pending", Owner: "local", HostID: "local", Name: "setup-install", Status: "attention", cancel: func() {}}
	m.mu.Lock()
	m.jobs[pending.ID] = pending
	m.mu.Unlock()
	if w := dockerTestCall(t, s, dockerRequest{Action: "disconnect", HostID: "local"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	d.mu.Lock()
	before := len(d.requests)
	d.mu.Unlock()
	m.checkSetupReadiness("local")
	d.mu.Lock()
	after := len(d.requests)
	d.mu.Unlock()
	if after != before {
		t.Fatal("explicit disconnect was overridden by a background probe")
	}
	if _, err := m.engine("local", "local"); err == nil {
		t.Fatal("disconnect did not remove connection")
	}
	ctx, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	if _, err := m.connect(ctx, "local", "local", sshProfile{}); err != nil {
		t.Fatal(err)
	}
	if pending.info().Status != "done" {
		t.Fatal("manual reconnect did not resolve pending setup")
	}
}
