package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/pkg/sftp"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDockerProjectAndEngineActivityGuards(t *testing.T) {
	s, e, d := dockerTestServer(t)
	m := s.dockerManager()
	p, _ := dockerBuildApp(e, dockerDemoApp(t, "nginx"), dockerDefaultPreferences(), false)
	p.ID = "guarded-project"
	p.HostID = "local"
	p.Version = dockerProjectVersion(p)
	m.store.Projects = []dockerProject{p}
	d.mu.Lock()
	d.containers = []any{map[string]any{"Id": dockerTestID, "Labels": map[string]string{"com.docker.compose.project": p.Name}}}
	d.mu.Unlock()
	block := make(chan struct{})
	j, err := m.startProjectJob("local", e, p, "deployment", func(ctx context.Context, _ *dockerJob) error {
		select {
		case <-block:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	changed := p
	changed.YAML += "\n"
	w := dockerTestCall(t, s, dockerRequest{Action: "project-save", HostID: "local", Project: changed})
	if w.Code == 200 {
		t.Fatal("edited running deployment")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "stop", HostID: "local", ID: dockerTestID})
	if w.Code == 200 {
		t.Fatal("direct operation raced Compose")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "project-delete", HostID: "local", ID: p.ID, Confirm: "移除"})
	if w.Code == 200 {
		t.Fatal("removed running project")
	}
	close(block)
	dockerWaitJob(t, m, j.ID)
	changed.Version = "outdated"
	if _, err = m.startProjectJob("local", e, changed, "stale", func(context.Context, *dockerJob) error { return nil }); err == nil {
		t.Fatal("stale project started")
	}
	m.mu.Lock()
	delete(m.clients, "local\x00local")
	m.mu.Unlock()
	var ran atomic.Bool
	if _, err = m.startEngineJob("local", e, "stale", nil, func(context.Context, *dockerJob) error { ran.Store(true); return nil }); err == nil || ran.Load() {
		t.Fatal("stale connection used")
	}
}
func TestDockerStreamsAndTicketConnectionBinding(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	ctx, done, err := m.beginStream(context.Background(), "local", e, "export", "image-id:sha256:"+dockerTestID)
	if err != nil {
		t.Fatal(err)
	}
	if s.dockerIdle() {
		t.Fatal("download invisible to desktop exit guard")
	}
	if _, err = m.startEngineJob("local", e, "remove", []string{"image-id:sha256:" + dockerTestID}, func(context.Context, *dockerJob) error { return nil }); err == nil {
		t.Fatal("image removed during export")
	}
	if _, err = m.saveHost(e.host); err == nil {
		t.Fatal("host changed during transfer")
	}
	m.closeOwner("local")
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("logout did not cancel stream")
	}
	done()
	if !s.dockerIdle() {
		t.Fatal("stream guard leaked")
	}
	m.mu.Lock()
	m.clients["local\x00local"] = e
	m.mu.Unlock()
	m.tickets["old-ticket"] = dockerTicket{Owner: "local", HostID: "local", ImageID: "sha256:" + dockerTestID, Expires: time.Now().Add(time.Minute), engine: e}
	replacement, _ := dockerTestEngine(t)
	m.mu.Lock()
	m.clients["local\x00local"] = replacement
	m.mu.Unlock()
	r := httptest.NewRequest("GET", "http://localhost/docker-download?ticket=old-ticket", nil)
	if _, err = m.consumeTicket(r, false); err == nil {
		t.Fatal("ticket survived connection change")
	}
}
func TestDockerOfflineConfigRecovery(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	m := s.dockerManager()
	m.store.EngineOS = map[string]string{"local": "linux"}
	filename := filepath.Join(t.TempDir(), "daemon.json")
	os.WriteFile(filename, []byte("{broken"), 0600)
	backup := []byte(`{"debug":false,"log-driver":"json-file"}`)
	os.WriteFile(filename+".hamster-backup", backup, 0600)
	m.daemonAccess = func(context.Context, *dockerEngine) (*dockerDaemonFiles, error) {
		return &dockerDaemonFiles{filename: filename}, nil
	}
	m.mu.Lock()
	delete(m.clients, "local\x00local")
	m.mu.Unlock()
	w := dockerTestCall(t, s, dockerRequest{Action: "engine-settings", HostID: "local"})
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"Invalid":true`) {
		t.Fatal(w.Code, w.Body.String())
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "engine-restore", HostID: "local", Confirm: "恢复配置"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	after, _ := os.ReadFile(filename)
	if string(after) != string(backup) {
		t.Fatal("offline recovery failed")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "engine-save", HostID: "local", Confirm: "保存引擎设置"})
	if w.Code == 200 {
		t.Fatal("blind save permitted offline")
	}
	if e == nil {
		t.Fatal("fixture")
	}
}
func TestDockerContainerResourceUpdates(t *testing.T) {
	current := dockerContainerHostConfig{Memory: 128 << 20, MemorySwap: 256 << 20}
	version := dockerContainerConfigVersion(current)
	q := dockerContainerUpdate{Version: version, ChangeMemory: true, MemoryMB: 512, ChangeCPU: true, CPUs: .5, ChangeRestart: true, Restart: "on-failure", RetryCount: 3}
	body, err := dockerContainerUpdateBody("linux", current, q)
	if err != nil || body["Memory"] != int64(512<<20) || body["MemorySwap"] != int64(640<<20) || body["NanoCpus"] != int64(5e8) {
		t.Fatal(body, err)
	}
	if _, err = dockerContainerUpdateBody("windows", current, q); err == nil {
		t.Fatal("Windows update advertised")
	}
	q.Version = "old"
	if _, err = dockerContainerUpdateBody("linux", current, q); err == nil {
		t.Fatal("stale settings")
	}
	q.Version = version
	q.MemoryMB = 0
	if _, err = dockerContainerUpdateBody("linux", current, q); err == nil {
		t.Fatal("zero memory presented as clearing limit")
	}
	s, _, _ := dockerTestServer(t)
	w := dockerTestCall(t, s, dockerRequest{Action: "container-settings", HostID: "local", ID: dockerTestID})
	var view struct{ Version string }
	json.Unmarshal(w.Body.Bytes(), &view)
	if w.Code != 200 || view.Version == "" || strings.Contains(w.Body.String(), "TOKEN=") {
		t.Fatal(w.Body.String())
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "container-update", HostID: "local", ID: dockerTestID, Confirm: "更新容器设置", Update: dockerContainerUpdate{Version: view.Version, ChangeRestart: true, Restart: "always"}})
	var job dockerJobInfo
	json.Unmarshal(w.Body.Bytes(), &job)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if result := dockerWaitJob(t, s.dockerManager(), job.ID); result.Status != "done" {
		t.Fatal(result)
	}
}
func TestDockerComposeCredentialAndEnvironmentIsolation(t *testing.T) {
	e := &dockerEngine{}
	login := dockerRegistry{Server: "registry.example.test", Username: "demo", Password: "synthetic-secret"}
	ctx := context.WithValue(context.Background(), dockerComposeLoginsKey{}, []dockerRegistry{login})
	ctx, cleanup, err := e.composeAuthentication(ctx)
	if err != nil {
		t.Fatal(err)
	}
	dir := ctx.Value(dockerComposeConfigKey{}).(string)
	data, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), base64.StdEncoding.EncodeToString([]byte("demo:synthetic-secret"))) {
		t.Fatal("missing selected login")
	}
	cleanup()
	if _, err = os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("credential file leaked")
	}
	keys := dockerComposeUnsetKeys("POSTGRES_PASSWORD='from-project'\nAPP_SECRET=x\nPATH=/container/bin\n")
	env := dockerFilterComposeEnvironment([]string{"POSTGRES_PASSWORD=wrong", "PATH=system", "COMPOSE_FILE=other.yaml", "KEEP=value"}, keys)
	if strings.Contains(strings.Join(env, "\n"), "wrong") || !containsString(env, "PATH=system") || !containsString(env, "KEEP=value") {
		t.Fatal(env)
	}
	s, engine, _ := dockerTestServer(t)
	m := s.dockerManager()
	p, _ := dockerBuildApp(engine, dockerDemoApp(t, "redis"), dockerDefaultPreferences(), false)
	p.ID = "redaction"
	p.HostID = "local"
	p.Version = dockerProjectVersion(p)
	m.store.Projects = []dockerProject{p}
	job, err := m.startProjectJob("local", engine, p, "redacted", func(_ context.Context, j *dockerJob) error {
		j.line("error " + p.Application.Password)
		return errors.New(p.Application.Password)
	})
	if err != nil {
		t.Fatal(err)
	}
	result := dockerWaitJob(t, m, job.ID)
	if strings.Contains(strings.Join(result.Logs, "\n")+result.Error, p.Application.Password) {
		t.Fatal("job log leaked password")
	}
}

func TestDockerSSHComposeTemporaryLogin(t *testing.T) {
	p, commands := dockerSSHTestFixture(t, http.HandlerFunc((&dockerTestDaemon{}).handler))
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	client, _, err := sshDial(ctx, p, false)
	if err != nil {
		t.Fatal(err)
	}
	e, err := newDockerEngine(ctx, dockerHost{ID: "remote", Kind: "ssh"}, client)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	ctx = context.WithValue(ctx, dockerComposeLoginsKey{}, []dockerRegistry{{Server: "registry.example.test", Username: "demo", Password: "synthetic-only-secret"}})
	ctx, cleanup, err := e.composeAuthentication(ctx)
	if err != nil {
		t.Fatal(err)
	}
	filename := ctx.Value(dockerComposeConfigKey{}).(string) + "/config.json"
	sc, err := sftp.NewClient(client)
	if err != nil {
		t.Fatal(err)
	}
	defer sc.Close()
	file, err := sc.Open(filename)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(file)
	file.Close()
	if !strings.Contains(string(data), base64.StdEncoding.EncodeToString([]byte("demo:synthetic-only-secret"))) {
		t.Fatal("remote login missing")
	}
	ctx = context.WithValue(ctx, dockerComposeEnvKey{}, []string{"POSTGRES_PASSWORD", "COMPOSE_FILE"})
	if err = e.composeCommand(ctx, "/safe/project", []string{"compose", "version"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	command := strings.Join(commands(), "\n")
	if !strings.Contains(command, "'--config'") || !strings.Contains(command, "env -u") || strings.Contains(command, "synthetic-only-secret") {
		t.Fatal("unsafe remote CLI command", command)
	}
	cleanup()
	if _, err = sc.Stat(filename); err == nil {
		t.Fatal("remote credential file leaked")
	}
}

func TestDockerStreamingDoesNotStarveControls(t *testing.T) {
	e, d := dockerTestEngine(t)
	block := make(chan struct{})
	d.mu.Lock()
	d.blockExport = block
	d.mu.Unlock()
	defer close(block)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for i := 0; i < 9; i++ {
		response, err := e.request(ctx, "GET", "/images/sha256:"+dockerTestID+"/get", nil, true)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
	}
	control, stop := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer stop()
	var info map[string]any
	if err := e.json(control, "GET", "/info", nil, &info, true); err != nil {
		t.Fatal("archive streams blocked management requests", err)
	}
}
