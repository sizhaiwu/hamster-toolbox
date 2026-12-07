package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const dockerTestID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const dockerTestExec = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

type dockerTestDaemon struct {
	mu          sync.Mutex
	requests    []string
	create      map[string]any
	blockPull   chan struct{}
	blockExport chan struct{}
	containers  []any
	inspection  map[string]any
	stats       map[string]any
}

func (d *dockerTestDaemon) handler(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	d.requests = append(d.requests, r.Method+" "+r.URL.Path)
	block := d.blockPull
	exportBlock := d.blockExport
	containers := d.containers
	inspection := d.inspection
	stats := d.stats
	d.mu.Unlock()
	p := r.URL.Path
	if strings.HasPrefix(p, "/v1.") {
		p = p[strings.Index(p[1:], "/")+1:]
	}
	w.Header().Set("Content-Type", "application/json")
	switch {
	case p == "/version":
		send(w, map[string]string{"Version": "29.0-fixture", "ApiVersion": "1.52", "MinAPIVersion": "1.41", "Os": "linux"})
	case p == "/info":
		send(w, map[string]any{"Name": "demo-docker", "Containers": 1, "ContainersRunning": 1, "Images": 1, "NCPU": 4, "MemTotal": 8589934592, "OperatingSystem": "Synthetic Linux", "DockerRootDir": "/var/lib/docker", "Driver": "overlay2"})
	case p == "/containers/json":
		if containers != nil {
			send(w, containers)
			return
		}
		send(w, []any{map[string]any{"Id": dockerTestID, "Names": []string{"/demo-container"}, "Image": "nginx:fixture", "State": "running", "Status": "Up 1 hour", "Ports": []any{}}})
	case p == "/images/json":
		send(w, []any{map[string]any{"Id": "sha256:" + dockerTestID, "RepoTags": []string{"nginx:fixture"}, "Size": 1024}})
	case p == "/volumes":
		send(w, map[string]any{"Volumes": []any{map[string]any{"Name": "demo-data", "Driver": "local", "Mountpoint": "/demo/volume"}}})
	case p == "/networks":
		send(w, []any{map[string]any{"Id": dockerTestID, "Name": "demo-network", "Driver": "bridge", "Scope": "local"}})
	case strings.HasSuffix(p, "/stats"):
		if stats != nil {
			send(w, stats)
			return
		}
		send(w, map[string]any{"memory_stats": map[string]any{"usage": 1024}, "cpu_stats": map[string]any{}})
	case strings.HasSuffix(p, "/json") && strings.HasPrefix(p, "/containers/"):
		if inspection != nil {
			send(w, inspection)
			return
		}
		send(w, map[string]any{"Id": dockerTestID, "Config": map[string]any{"Tty": false, "Image": "nginx:fixture", "Env": []string{"TOKEN=synthetic-only"}}})
	case strings.HasPrefix(p, "/images/") && strings.HasSuffix(p, "/json"):
		http.Error(w, `{"message":"No such image"}`, 404)
	case p == "/images/create":
		if block != nil {
			select {
			case <-block:
			case <-r.Context().Done():
				return
			}
		}
		io.WriteString(w, "{\"status\":\"Pull complete\",\"id\":\"demo-layer\"}\n")
	case p == "/containers/create":
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		d.mu.Lock()
		d.create = body
		d.mu.Unlock()
		send(w, map[string]any{"Id": dockerTestID})
	case strings.HasSuffix(p, "/logs"):
		w.Header().Set("Content-Type", "application/vnd.docker.raw-stream")
		text := []byte("2026-01-01T00:00:00Z synthetic log\n")
		var header [8]byte
		header[0] = 1
		binary.BigEndian.PutUint32(header[4:], uint32(len(text)))
		w.Write(header[:])
		w.Write(text)
	case strings.HasSuffix(p, "/exec"):
		send(w, map[string]string{"Id": dockerTestExec})
	case p == "/exec/"+dockerTestExec+"/start":
		conn, buffer, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		buffer.WriteString("HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n")
		buffer.Flush()
		conn.Write([]byte("synthetic-container-shell\r\n"))
		io.Copy(conn, conn)
	case strings.HasSuffix(p, "/resize"):
		w.WriteHeader(201)
	case p == "/images/load":
		_, _ = io.Copy(io.Discard, r.Body)
		io.WriteString(w, "{\"stream\":\"Loaded image: demo:fixture\"}\n")
	case strings.HasPrefix(p, "/images/") && strings.HasSuffix(p, "/get"):
		w.Header().Set("Content-Type", "application/x-tar")
		if exportBlock != nil {
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			select {
			case <-exportBlock:
			case <-r.Context().Done():
				return
			}
		}
		io.WriteString(w, "synthetic-tar-fixture")
	case strings.HasPrefix(p, "/containers/") || strings.HasPrefix(p, "/images/") || strings.HasPrefix(p, "/networks/") || strings.HasPrefix(p, "/volumes/"):
		send(w, map[string]bool{"OK": true})
	default:
		http.Error(w, `{"message":"fixture endpoint not found"}`, 404)
	}
}
func dockerTestEngine(t *testing.T) (*dockerEngine, *dockerTestDaemon) {
	t.Helper()
	daemon := &dockerTestDaemon{}
	listener, endpoint := dockerTestListener(t)
	srv := &http.Server{Handler: http.HandlerFunc(daemon.handler)}
	go srv.Serve(listener)
	t.Cleanup(func() { srv.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	engine, err := newDockerEngine(ctx, dockerHost{ID: "local", Name: "fixture Docker", Kind: "local", Socket: endpoint}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(engine.close)
	// The synthetic daemon does not publish ports on this machine.
	engine.portProbe = func(context.Context, string, string) error { return nil }
	return engine, daemon
}
func dockerTestServer(t *testing.T) (*server, *dockerEngine, *dockerTestDaemon) {
	t.Helper()
	engine, daemon := dockerTestEngine(t)
	s := &server{dataDir: t.TempDir(), token: "synthetic-docker-session"}
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{engine.host}
	m.clients["local\x00local"] = engine
	t.Cleanup(s.closeServers)
	return s, engine, daemon
}
func dockerTestCall(t *testing.T, s *server, q dockerRequest) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(q)
	r := httptest.NewRequest("POST", "http://localhost/api/docker", bytes.NewReader(b))
	r.Header.Set("X-Toolbox-Token", s.token)
	w := httptest.NewRecorder()
	s.httpHandler().ServeHTTP(w, r)
	return w
}
func dockerWaitJob(t *testing.T, m *dockerManager, id string) dockerJobInfo {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		m.mu.Lock()
		j := m.jobs[id]
		m.mu.Unlock()
		if j == nil {
			t.Fatal("job missing")
		}
		info := j.info()
		if info.Status != "running" {
			return info
		}
		if time.Now().After(deadline) {
			t.Fatal("job did not finish")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestDockerEngineAPIAndJobs(t *testing.T) {
	s, e, d := dockerTestServer(t)
	if e.apiVersion != "v1.52" {
		t.Fatal(e.apiVersion)
	}
	for _, action := range []string{"hosts", "overview", "containers", "images", "networks", "volumes", "jobs", "logs", "stats", "inspect"} {
		w := dockerTestCall(t, s, dockerRequest{Action: action, HostID: "local", ID: dockerTestID})
		if w.Code != 200 {
			t.Fatal(action, w.Code, w.Body.String())
		}
		if action == "hosts" && strings.Contains(w.Body.String(), "synthetic-only-secret") {
			t.Fatal("secret in listing")
		}
		if action == "logs" && !strings.Contains(w.Body.String(), "synthetic log") {
			t.Fatal(w.Body.String())
		}
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "create", HostID: "local", Container: dockerContainerSpec{Name: "demo", Image: "nginx:fixture", Start: true, Env: []string{"TZ=UTC"}, Ports: []dockerPort{{HostPort: "8080", ContainerPort: "80"}}, Mounts: []dockerMount{{Type: "volume", Source: "data", Target: "/data"}}, MemoryMB: 256, CPUs: 0.5}})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var job dockerJobInfo
	json.Unmarshal(w.Body.Bytes(), &job)
	result := dockerWaitJob(t, s.dockerManager(), job.ID)
	if result.Status != "done" {
		t.Fatal(result)
	}
	d.mu.Lock()
	body := d.create
	requests := strings.Join(d.requests, "\n")
	d.mu.Unlock()
	config := body["HostConfig"].(map[string]any)
	if config["Memory"].(float64) != 256*1024*1024 || config["NanoCpus"].(float64) != 500000000 {
		t.Fatal(config)
	}
	bindings := config["PortBindings"].(map[string]any)["80/tcp"].([]any)[0].(map[string]any)
	if bindings["HostIp"] != "127.0.0.1" {
		t.Fatal("ports must default to loopback", bindings)
	}
	if !strings.Contains(requests, "/images/create") || !strings.Contains(requests, "/containers/"+dockerTestID+"/start") {
		t.Fatal(requests)
	}
	for _, q := range []dockerRequest{{Action: "remove-container", ID: dockerTestID}, {Action: "remove-volume", Name: "data"}, {Action: "prune", Kind: "volumes", Confirm: "清理"}, {Action: "start", ID: "../unsafe"}, {Action: "create", Container: dockerContainerSpec{Name: "bad name", Image: "nginx"}}} {
		q.HostID = "local"
		if w := dockerTestCall(t, s, q); w.Code == 200 {
			t.Fatal("unsafe request accepted", q.Action)
		}
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "remove-container", HostID: "local", ID: dockerTestID, Confirm: "删除"})
	json.Unmarshal(w.Body.Bytes(), &job)
	if result = dockerWaitJob(t, s.dockerManager(), job.ID); result.Status != "done" {
		t.Fatal(result)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, route := range d.requests {
		if strings.Contains(route, "/volumes/data") {
			t.Fatal("container deletion touched a volume")
		}
	}
}
func TestDockerJobIsolationCancellationAndLimits(t *testing.T) {
	s, _, d := dockerTestServer(t)
	d.blockPull = make(chan struct{})
	q := dockerRequest{Action: "pull", HostID: "local", Image: "nginx:fixture"}
	w := dockerTestCall(t, s, q)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var job dockerJobInfo
	json.Unmarshal(w.Body.Bytes(), &job)
	if s.desktopCanExit() || s.beginDesktopExit() {
		t.Fatal("desktop exit interrupted a Docker background task")
	}
	if w = dockerTestCall(t, s, q); w.Code == 200 {
		t.Fatal("simultaneous same-host mutations accepted")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "cancel", JobID: job.ID})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	result := dockerWaitJob(t, s.dockerManager(), job.ID)
	if result.Status != "cancelled" {
		t.Fatal(result)
	}
	close(d.blockPull)
	if !s.desktopCanExit() {
		t.Fatal("completed Docker task blocked desktop exit")
	}
	m := s.dockerManager()
	j := m.jobs[job.ID]
	for i := 0; i < 1000; i++ {
		j.line(strings.Repeat("x", 5000))
	}
	info := j.info()
	if len(info.Logs) > 600 || len(strings.Join(info.Logs, "")) > 256*1024 || len(info.Logs[0]) > 4200 {
		t.Fatal("unbounded log")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "jobs"})
	if bytes.Contains(w.Body.Bytes(), []byte("xxxxxxxx")) {
		t.Fatal("background polling returned full logs")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "jobs", IDs: []string{job.ID}})
	if !bytes.Contains(w.Body.Bytes(), []byte("xxxxxxxx")) {
		t.Fatal("expanded job logs were missing")
	}
	m.closeOwner("other-owner")
	if _, err := m.engine("local", "local"); err != nil {
		t.Fatal("another owner's close affected local")
	}
}

func TestDockerDesktopExitGuardsActivity(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	m := s.dockerManager()
	if !s.beginDesktopExit() {
		t.Fatal("idle desktop could not exit")
	}
	if _, err := m.startJob("local", "local", "test", nil, func(context.Context, *dockerJob) error { return nil }); err == nil {
		t.Fatal("job started during shutdown")
	}
	if _, err := m.startConnection("local", dockerRequest{HostID: "local"}); err == nil {
		t.Fatal("connection started during shutdown")
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "connect", HostID: "local"})
	if w.Code == 200 {
		t.Fatal("direct connection started during shutdown")
	}
	r := httptest.NewRequest("POST", "http://localhost/api/docker/upload?host=local", strings.NewReader("synthetic-archive"))
	r.Header.Set("X-Toolbox-Token", s.token)
	w = httptest.NewRecorder()
	s.httpHandler().ServeHTTP(w, r)
	if w.Code == 200 {
		t.Fatal("upload started during shutdown")
	}
}
func TestDockerEncryptedProjectsAndPersistence(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	p := dockerProject{HostID: "local", Name: "demo", YAML: "services:\n  web:\n    image: nginx:alpine\n", Env: "PASSWORD=synthetic-sensitive-env"}
	w := dockerTestCall(t, s, dockerRequest{Action: "project-save", Project: p})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	json.Unmarshal(w.Body.Bytes(), &p)
	b, err := os.ReadFile(filepath.Join(s.dataDir, "docker.dat"))
	if err != nil || bytes.Contains(b, []byte("synthetic-sensitive-env")) {
		t.Fatal("project persisted in plaintext", err)
	}
	s2 := &server{dataDir: s.dataDir}
	restored, err := s2.dockerManager().project(p.ID)
	if err != nil || restored.Env != p.Env {
		t.Fatal("restart lost project", err)
	}
	stale := p
	stale.Name = "renamed-project"
	if w = dockerTestCall(t, s, dockerRequest{Action: "project-save", Project: stale}); w.Code == 200 {
		t.Fatal("project rename would create duplicate applications")
	}
	stale = p
	stale.Version = "stale"
	if w = dockerTestCall(t, s, dockerRequest{Action: "project-save", Project: stale}); w.Code == 200 {
		t.Fatal("stale project write accepted")
	}
	if w = dockerTestCall(t, s, dockerRequest{Action: "project-delete", ID: p.ID}); w.Code == 200 {
		t.Fatal("project removed without confirmation")
	}
	if w = dockerTestCall(t, s, dockerRequest{Action: "projects", HostID: "local"}); strings.Contains(w.Body.String(), "synthetic-sensitive-env") || strings.Contains(w.Body.String(), "services:") {
		t.Fatal("project listing exposed contents")
	}
	for _, endpoint := range []string{"http://example.com:2375", "tcp://127.0.0.1:2375", "file:///tmp/x"} {
		if _, err := s.dockerManager().saveHost(dockerHost{Name: "bad", Kind: "local", Socket: endpoint}); err == nil {
			t.Fatal("unsafe Docker endpoint accepted")
		}
	}
}

func TestDockerExternalProjectChangedEnvironmentAndSize(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "compose.yaml"), []byte("services:\n  web:\n    image: nginx:alpine\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("TOKEN=synthetic-only"), 0600); err != nil {
		t.Fatal(err)
	}
	e := &dockerEngine{}
	p, err := e.readProjectFiles(context.Background(), dockerProject{Directory: dir})
	if err != nil || p.Env == "" {
		t.Fatal(p, err)
	}
	previous := p.Version
	if err := os.Remove(filepath.Join(dir, ".env")); err != nil {
		t.Fatal(err)
	}
	p, err = e.readProjectFiles(context.Background(), p)
	if err != nil || p.Env != "" || p.Version == previous {
		t.Fatal("removed .env was not detected", p, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "compose.yaml"), bytes.Repeat([]byte("x"), 1024*1024+1), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.readProjectFiles(context.Background(), p); err == nil {
		t.Fatal("oversized external Compose accepted")
	}
}
func TestDockerTerminalAndTransferTickets(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	httpServer := httptest.NewServer(s.httpHandler())
	defer httpServer.Close()
	w := dockerTestCall(t, s, dockerRequest{Action: "terminal", HostID: "local", ID: dockerTestID, Shell: "sh"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var value map[string]string
	json.Unmarshal(w.Body.Bytes(), &value)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := strings.Replace(httpServer.URL, "http:", "ws:", 1) + value["URL"]
	conn, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	_, data, err := conn.Read(ctx)
	if err != nil || !bytes.Contains(data, []byte("synthetic-container-shell")) {
		t.Fatal(string(data), err)
	}
	message, _ := json.Marshal(dockerRequest{Action: "input", Name: "hello\n"})
	if err = conn.Write(ctx, websocket.MessageText, message); err != nil {
		t.Fatal(err)
	}
	_, data, err = conn.Read(ctx)
	if err != nil || string(data) != "hello\n" {
		t.Fatal(string(data), err)
	}
	if replay, _, err := websocket.Dial(ctx, url, nil); err == nil {
		replay.CloseNow()
		t.Fatal("terminal ticket replayed")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "export-image", HostID: "local", ID: "sha256:" + dockerTestID})
	json.Unmarshal(w.Body.Bytes(), &value)
	response, err := http.Get(httpServer.URL + value["URL"])
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if string(body) != "synthetic-tar-fixture" || !strings.Contains(response.Header.Get("Content-Disposition"), "attachment") {
		t.Fatal(response.Status, string(body))
	}
	response, err = http.Get(httpServer.URL + value["URL"])
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 403 {
		t.Fatal("download ticket replayed")
	}
	upload := httptest.NewRequest("POST", "http://localhost/api/docker/upload?host=local", strings.NewReader("synthetic-archive"))
	upload.Header.Set("X-Toolbox-Token", s.token)
	w = httptest.NewRecorder()
	s.httpHandler().ServeHTTP(w, upload)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}

func TestDockerRemoteWorkspaceAccess(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	client := workspaceSignIn(t, b)
	for _, route := range []string{"/docker.html?session=" + client.csrf, "/docker.js", "/docker-workbench.js", "/docker.css"} {
		w := workspaceCall(b, client, "GET", route, nil, nil)
		if w.Code != 200 || strings.Contains(w.Body.String(), s.token) {
			t.Fatal(route, w.Code)
		}
	}
	w := client.post("/api/docker", dockerRequest{Action: "hosts"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	for _, route := range []string{"/docker-workbench.js", "/api/docker", "/api/docker/upload?host=local", "/docker-terminal?ticket=fake", "/docker-download?ticket=fake"} {
		w = workspaceCall(b, nil, "POST", route, dockerRequest{Action: "hosts"}, nil)
		if w.Code != 401 && w.Code != 403 {
			t.Fatal("unauthenticated Docker access", route, w.Code)
		}
	}
	w = workspaceCall(b, client, "POST", "/api/docker", dockerRequest{Action: "hosts"}, map[string]string{"X-Toolbox-Token": client.csrf, "Origin": "https://evil.test"})
	if w.Code != 403 {
		t.Fatal("cross-origin access accepted", w.Code)
	}
}

// Real SSH handshake + Docker HTTP over exec stdio; no Docker process is started.
func dockerSSHTestFixture(t *testing.T, handler http.Handler) (sshProfile, func() []string) {
	files := sftp.InMemHandler()
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, _ := ssh.NewSignerFromKey(private)
	cfg := &ssh.ServerConfig{PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
		if meta.User() == "demo" && string(password) == "synthetic-docker-only" {
			return nil, nil
		}
		return nil, errors.New("denied")
	}}
	cfg.AddHostKey(signer)
	cfg.KeyboardInteractiveCallback = func(meta ssh.ConnMetadata, challenge ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
		answers, err := challenge(meta.User(), "Synthetic Docker verification", []string{"Password:", "OTP:"}, []bool{false, false})
		if err != nil || len(answers) != 2 || answers[0] != "synthetic-docker-only" || answers[1] != "123456" {
			return nil, errors.New("denied")
		}
		return nil, nil
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	commands := []string{}
	var mu sync.Mutex
	clients := []*ssh.ServerConn{}
	go func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				server, channels, requests, err := ssh.NewServerConn(raw, cfg)
				if err != nil {
					raw.Close()
					return
				}
				mu.Lock()
				clients = append(clients, server)
				mu.Unlock()
				go ssh.DiscardRequests(requests)
				for request := range channels {
					if request.ChannelType() != "session" {
						request.Reject(ssh.UnknownChannelType, "session only")
						continue
					}
					ch, reqs, err := request.Accept()
					if err != nil {
						continue
					}
					go func() {
						defer ch.Close()
						for req := range reqs {
							if req.Type == "subsystem" {
								var subsystem struct{ Name string }
								ssh.Unmarshal(req.Payload, &subsystem)
								if subsystem.Name == "sftp" {
									req.Reply(true, nil)
									fs := sftp.NewRequestServer(ch, files)
									_ = fs.Serve()
									_ = fs.Close()
									return
								}
							}
							if req.Type != "exec" {
								req.Reply(false, nil)
								continue
							}
							var payload struct{ Command string }
							ssh.Unmarshal(req.Payload, &payload)
							mu.Lock()
							commands = append(commands, payload.Command)
							mu.Unlock()
							req.Reply(true, nil)
							if strings.Contains(payload.Command, "dial-stdio") {
								reader := bufio.NewReader(ch)
								for {
									r, err := http.ReadRequest(reader)
									if err != nil {
										return
									}
									w := httptest.NewRecorder()
									handler.ServeHTTP(w, r)
									r.Body.Close()
									response := w.Result()
									response.Close = true
									response.Write(ch)
									response.Body.Close()
									return
								}
							} else {
								io.WriteString(ch, "synthetic compose complete\n")
								_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							}
						}
					}()
				}
			}()
		}
	}()
	t.Cleanup(func() {
		mu.Lock()
		defer mu.Unlock()
		for _, c := range clients {
			c.Close()
		}
	})
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	var number int
	fmtSscanf(port, &number)
	return sshProfile{ID: "demo-ssh", Name: "Synthetic Docker", Host: host, Port: number, User: "demo", Auth: "password", Password: "synthetic-docker-only", Fingerprint: ssh.FingerprintSHA256(signer.PublicKey())}, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string{}, commands...) }
}
func fmtSscanf(value string, n *int) {
	for _, c := range value {
		*n = *n*10 + int(c-'0')
	}
}
func TestDockerSSHTransportAndComposeQuoting(t *testing.T) {
	daemon := &dockerTestDaemon{}
	p, commands := dockerSSHTestFixture(t, http.HandlerFunc(daemon.handler))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	client, _, err := sshDial(ctx, p, false)
	if err != nil {
		t.Fatal(err)
	}
	engine, err := newDockerEngine(ctx, dockerHost{ID: "remote", Kind: "ssh"}, client)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.close()
	var containers []any
	if err = engine.json(ctx, "GET", "/containers/json?all=1", nil, &containers, true); err != nil || len(containers) != 1 {
		t.Fatal(containers, err)
	}
	outputJob := &dockerJob{Logs: []string{}}
	output := &dockerJobWriter{job: outputJob}
	if err = engine.composeCommand(ctx, "/demo/a'; echo unwanted; #", []string{"compose", "--project-name", "demo", "config", "--quiet"}, output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(outputJob.info().Logs, "\n"), "synthetic compose complete") {
		t.Fatal("missing compose output", outputJob.info())
	}
	allCommands := commands()
	last := allCommands[len(allCommands)-1]
	if !strings.Contains(last, `'"'"'`) || !strings.HasPrefix(last, "cd '") {
		t.Fatal("unsafe remote quoting", last)
	}
}

func TestDockerKeyboardInteractiveConnection(t *testing.T) {
	daemon := &dockerTestDaemon{}
	profile, _ := dockerSSHTestFixture(t, http.HandlerFunc(daemon.handler))
	profile.ID = ""
	profile.Auth = "interactive"
	profile.Password = ""
	s := &server{dataDir: t.TempDir(), token: "synthetic-auth-session"}
	t.Cleanup(s.closeServers)
	profile, err := s.serverManager().saveProfile(profile, false)
	if err != nil {
		t.Fatal(err)
	}
	host, err := s.dockerManager().saveHost(dockerHost{Name: "MFA Docker", Kind: "ssh", SSHProfileID: profile.ID})
	if err != nil {
		t.Fatal(err)
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "connect-start", HostID: host.ID})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var start map[string]string
	json.Unmarshal(w.Body.Bytes(), &start)
	var state struct {
		Done   bool
		Error  string
		Prompt *sshAuthPrompt
		Result any
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		w = dockerTestCall(t, s, dockerRequest{Action: "connect-status", ID: start["ID"]})
		json.Unmarshal(w.Body.Bytes(), &state)
		if state.Prompt != nil {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if state.Prompt == nil || len(state.Prompt.Questions) != 2 {
		t.Fatal("MFA prompt missing", state)
	}
	if _, err = s.dockerManager().connectionAuth("another-owner", start["ID"]); err == nil {
		t.Fatal("cross-owner auth access")
	}
	w = dockerTestCall(t, s, dockerRequest{Action: "connect-answer", ID: start["ID"], PromptID: state.Prompt.ID, Answers: []string{"synthetic-docker-only", "123456"}})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	for time.Now().Before(deadline) {
		w = dockerTestCall(t, s, dockerRequest{Action: "connect-status", ID: start["ID"]})
		json.Unmarshal(w.Body.Bytes(), &state)
		if state.Done {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !state.Done || state.Error != "" || state.Result == nil {
		t.Fatal("MFA connection failed", state)
	}
}
