package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// A real SSH handshake, PTY channel and SFTP subsystem, with an in-memory
// filesystem and an echo shell. Never connects to a user's server or runs a
// command in the host OS.
func sshFixture(t *testing.T) (sshProfile, func()) {
	t.Helper()
	pub, key, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	_ = pub
	signer, e := ssh.NewSignerFromKey(key)
	if e != nil {
		t.Fatal(e)
	}
	cfg := &ssh.ServerConfig{PasswordCallback: func(c ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		if c.User() == "demo" && string(p) == "synthetic-only-secret" {
			return nil, nil
		}
		return nil, errors.New("denied")
	}}
	cfg.PublicKeyCallback = func(c ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
		if c.User() == "demo" && bytes.Equal(k.Marshal(), signer.PublicKey().Marshal()) {
			return nil, nil
		}
		return nil, errors.New("denied")
	}
	cfg.KeyboardInteractiveCallback = func(meta ssh.ConnMetadata, challenge ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
		answers, e := challenge(meta.User(), "Synthetic verification", []string{"Password:", "OTP:"}, []bool{false, false})
		if e != nil || len(answers) != 2 || answers[0] != "synthetic-only-secret" || answers[1] != "123456" {
			return nil, errors.New("denied")
		}
		return nil, nil
	}
	cfg.AddHostKey(signer)
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	var mu sync.Mutex
	all := []net.Conn{}
	handlers := sftp.InMemHandler()
	var wg sync.WaitGroup
	go func() {
		for {
			raw, e := listener.Accept()
			if e != nil {
				return
			}
			mu.Lock()
			all = append(all, raw)
			mu.Unlock()
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer raw.Close()
				conn, chans, reqs, e := ssh.NewServerConn(raw, cfg)
				if e != nil {
					return
				}
				defer conn.Close()
				go advancedFixtureRequests(conn, reqs)
				for newChannel := range chans {
					if newChannel.ChannelType() == "direct-tcpip" {
						go advancedFixtureChannel(newChannel)
						continue
					}
					if newChannel.ChannelType() != "session" {
						newChannel.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					ch, requests, e := newChannel.Accept()
					if e != nil {
						continue
					}
					wg.Add(1)
					go func() {
						defer wg.Done()
						defer ch.Close()
						for req := range requests {
							switch req.Type {
							case "pty-req", "window-change":
								req.Reply(true, nil)
							case "shell":
								req.Reply(true, nil)
								io.WriteString(ch, "SSH fixture 中文终端\r\n")
								io.Copy(ch, ch)
								ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							case "subsystem":
								var p struct{ Name string }
								ssh.Unmarshal(req.Payload, &p)
								req.Reply(p.Name == "sftp", nil)
								if p.Name == "sftp" {
									rs := sftp.NewRequestServer(ch, handlers)
									rs.Serve()
									rs.Close()
								}
								return
							default:
								req.Reply(false, nil)
							}
						}
					}()
				}
			}()
		}
	}()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	n, _ := strconv.Atoi(port)
	cleanup := func() {
		listener.Close()
		mu.Lock()
		for _, c := range all {
			c.Close()
		}
		mu.Unlock()
		wg.Wait()
	}
	t.Cleanup(cleanup)
	privateBlock, e := ssh.MarshalPrivateKeyWithPassphrase(key, "fixture", []byte("fixture-key-passphrase"))
	if e != nil {
		t.Fatal(e)
	}
	return sshProfile{Name: "Synthetic test server", Group: "Tests", Host: host, Port: n, User: "demo", Auth: "password", Password: "synthetic-only-secret", PrivateKey: string(pem.EncodeToMemory(privateBlock)), Passphrase: "fixture-key-passphrase", Fingerprint: ssh.FingerprintSHA256(signer.PublicKey())}, cleanup
}
func sshAPICall(t *testing.T, s *server, owner string, q sshRequest) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(q)
	r := httptest.NewRequest("POST", "http://local/api/servers", bytes.NewReader(b))
	r.Header.Set("X-Toolbox-Token", s.token)
	r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, owner))
	w := httptest.NewRecorder()
	s.guard(s.api)(w, r)
	return w
}
func TestSSHCredentialsPersistenceAndValidation(t *testing.T) {
	m := newServerManager(t.TempDir())
	p := sshProfile{Name: "demo", Host: "127.0.0.1", User: "demo", Auth: "password", Password: "never-plaintext-password"}
	saved, e := m.saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	if !saved.HasSecret || saved.Password != "" || saved.PrivateKey != "" {
		t.Fatal("credentials leaked in profile result")
	}
	b, e := os.ReadFile(filepath.Join(m.dir, "servers.dat"))
	if e != nil || bytes.Contains(b, []byte(p.Password)) {
		t.Fatal("plaintext persistence", e)
	}
	reloaded := newServerManager(m.dir)
	loaded, e := reloaded.profile(saved.ID)
	if e != nil || loaded.Password != p.Password {
		t.Fatal("encrypted restart", e)
	}
	loaded.Password = ""
	if _, e = m.saveProfile(loaded, false); e != nil {
		t.Fatal(e)
	}
	kept, _ := m.profile(saved.ID)
	if kept.Password != p.Password {
		t.Fatal("blank edit lost stored password")
	}
	if _, e = m.saveProfile(loaded, true); e != nil {
		t.Fatal(e)
	}
	cleared, _ := m.profile(saved.ID)
	if cleared.Password != "" {
		t.Fatal("clear credentials ignored")
	}
	if runtime.GOOS != "windows" {
		info, e := os.Stat(filepath.Join(m.dir, "servers.key"))
		if e != nil || info.Mode().Perm() != 0600 {
			t.Fatal("key permissions", e)
		}
	}
	b[0] = '!'
	os.WriteFile(filepath.Join(m.dir, "servers.dat"), b, 0600)
	bad := newServerManager(m.dir)
	if _, e = bad.saveProfile(p, false); e == nil {
		t.Fatal("corrupt store overwritten")
	}
	after, _ := os.ReadFile(filepath.Join(m.dir, "servers.dat"))
	if !bytes.Equal(after, b) {
		t.Fatal("corrupt input not preserved")
	}
	for _, host := range []string{"https://server.test", "user@host", "host:22", "bad\nname"} {
		p.Host = host
		if validateSSHProfile(&p) == nil {
			t.Fatal("invalid host accepted", host)
		}
	}
}
func TestSSHRealHandshakeFingerprintAndInput(t *testing.T) {
	p, _ := sshFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	keyProfile := p
	keyProfile.Auth = "key"
	keyProfile.Password = ""
	keyClient, _, keyErr := sshDial(ctx, keyProfile, false)
	if keyErr != nil {
		t.Fatal("encrypted private-key authentication", keyErr)
	}
	keyClient.Close()
	keyProfile.Passphrase = "wrong"
	if c, _, e := sshDial(ctx, keyProfile, false); e == nil {
		c.Close()
		t.Fatal("wrong private-key passphrase accepted")
	}
	_, fingerprint, e := sshDial(ctx, p, true)
	if e != nil || fingerprint != p.Fingerprint {
		t.Fatal("probe", e, fingerprint)
	}
	wrong := p
	wrong.Fingerprint = "SHA256:wrong"
	if c, _, e := sshDial(ctx, wrong, false); e == nil {
		c.Close()
		t.Fatal("changed hostkey accepted")
	}
	wrong = p
	wrong.Password = "wrong"
	if c, _, e := sshDial(ctx, wrong, false); e == nil {
		c.Close()
		t.Fatal("wrong password accepted")
	}
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	saved, e := s.serverManager().saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	w := sshAPICall(t, s, "owner-a", sshRequest{Action: "connect", ID: saved.ID, Cols: 90, Rows: 25})
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var connected map[string]string
	json.Unmarshal(w.Body.Bytes(), &connected)
	id := connected["ID"]
	if _, e = s.serverManager().terminal(id, "owner-b"); e == nil {
		t.Fatal("other browser used terminal")
	}
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, "owner-a"))
		s.guard(s.api)(w, r)
	}))
	defer httpServer.Close()
	body, _ := json.Marshal(sshRequest{ID: id})
	streamCtx, stop := context.WithCancel(ctx)
	req, _ := http.NewRequestWithContext(streamCtx, "POST", httpServer.URL+"/api/servers/stream", bytes.NewReader(body))
	req.Header.Set("X-Toolbox-Token", s.token)
	res, e := http.DefaultClient.Do(req)
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatal("stream", res.StatusCode)
	}
	text := "你好，中文输入\r"
	w = sshAPICall(t, s, "owner-a", sshRequest{Action: "input", ID: id, Data: text})
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	scan := bufio.NewScanner(res.Body)
	seen := ""
	for scan.Scan() {
		line := scan.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var chunk struct{ Data string }
		json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &chunk)
		b, _ := base64.StdEncoding.DecodeString(chunk.Data)
		seen += string(b)
		if strings.Contains(seen, text) {
			break
		}
	}
	if !strings.Contains(seen, "中文终端") || !strings.Contains(seen, text) {
		t.Fatal("terminal output", seen)
	}
	w = sshAPICall(t, s, "owner-a", sshRequest{Action: "resize", ID: id, Cols: 120, Rows: 40})
	if w.Code != 200 {
		t.Fatal("resize", w.Body.String())
	}
	stop()
	res.Body.Close()
	if _, e = s.serverManager().terminal(id, "owner-a"); e != nil {
		t.Fatal("leaving the page closed the persistent SSH session", e)
	}
	w = sshAPICall(t, s, "owner-a", sshRequest{Action: "disconnect", ID: id})
	if w.Code != 200 {
		t.Fatal("explicit disconnect", w.Body.String())
	}
	if _, e = s.serverManager().terminal(id, "owner-a"); e == nil {
		t.Fatal("explicit disconnect left a session")
	}
	list := sshAPICall(t, s, "owner-a", sshRequest{Action: "list"})
	if strings.Contains(list.Body.String(), p.Password) {
		t.Fatal("list disclosed password")
	}
}
func TestSSHSFTPAtomicFilesAndTickets(t *testing.T) {
	p, _ := sshFixture(t)
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	m := s.serverManager()
	terminal, e := m.connect(context.Background(), "local", p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	call := func(q sshRequest) *httptest.ResponseRecorder {
		q.ID = terminal.id
		w := sshAPICall(t, s, "local", q)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", q.Action, w.Code, w.Body.String())
		}
		return w
	}
	call(sshRequest{Action: "mkdir", Path: "/", Name: "docs"})
	call(sshRequest{Action: "write", Path: "/docs/test.txt", Text: "原内容\n"})
	var read map[string]string
	json.Unmarshal(call(sshRequest{Action: "read", Path: "/docs/test.txt"}).Body.Bytes(), &read)
	if read["Text"] != "原内容\n" || read["Version"] == "" {
		t.Fatal("read", read)
	}
	conflict := sshAPICall(t, s, "local", sshRequest{Action: "write", ID: terminal.id, Path: "/docs/test.txt", Text: "lost update", Version: "wrong"})
	if conflict.Code == 200 {
		t.Fatal("stale file edit overwrote original")
	}
	call(sshRequest{Action: "write", Path: "/docs/test.txt", Text: "保存后\n", Version: read["Version"]})
	duplicate := sshAPICall(t, s, "local", sshRequest{Action: "write", ID: terminal.id, Path: "/docs/test.txt", Text: "oops"})
	if duplicate.Code == 200 {
		t.Fatal("new file overwrote existing file")
	}
	list := call(sshRequest{Action: "files", Path: "/docs"})
	if !strings.Contains(list.Body.String(), "test.txt") {
		t.Fatal("listing", list.Body.String())
	}
	upload := httptest.NewRequest("POST", "http://local/api/servers/upload?id="+terminal.id+"&path=/docs/upload.txt", strings.NewReader("upload 中文"))
	upload.Header.Set("X-Toolbox-Token", s.token)
	out := httptest.NewRecorder()
	s.guard(s.api)(out, upload)
	if out.Code != 200 {
		t.Fatal("upload", out.Body.String())
	}
	var ticket map[string]string
	json.Unmarshal(call(sshRequest{Action: "download", Path: "/docs/upload.txt"}).Body.Bytes(), &ticket)
	download := httptest.NewRecorder()
	s.serverDownload(download, httptest.NewRequest("GET", "http://local"+ticket["URL"], nil))
	if download.Code != 200 || download.Body.String() != "upload 中文" {
		t.Fatal("download", download.Body.String())
	}
	again := httptest.NewRecorder()
	s.serverDownload(again, httptest.NewRequest("GET", "http://local"+ticket["URL"], nil))
	if again.Code != 403 {
		t.Fatal("download ticket reused")
	}
	call(sshRequest{Action: "rename", Path: "/docs/upload.txt", Name: "renamed.txt"})
	call(sshRequest{Action: "remove", Path: "/docs/renamed.txt"})
	notEmpty := sshAPICall(t, s, "local", sshRequest{Action: "remove", ID: terminal.id, Path: "/docs"})
	if notEmpty.Code == 200 {
		t.Fatal("nonempty directory recursively removed")
	}
	call(sshRequest{Action: "remove", Path: "/docs/test.txt"})
	call(sshRequest{Action: "remove", Path: "/docs"})
}
func TestRemoteWorkspaceSSHAuthorization(t *testing.T) {
	owner, b, _ := workspaceFixture(t)
	defer owner.closeServers()
	c := workspaceSignIn(t, b)
	for _, route := range []string{"/servers.html?session=" + c.csrf, "/servers.js", "/servers.css", "/server-terminal.js", "/server-terminal.css", "/file-code-editor.js"} {
		w := workspaceCall(b, c, "GET", route, nil, nil)
		if w.Code != 200 || strings.Contains(w.Body.String(), owner.token) {
			t.Fatal("remote page", route, w.Code)
		}
		if strings.Contains(route, "servers.html") && (!strings.Contains(w.Body.String(), "remote-workspace.js") || strings.Contains(w.Body.String(), "__SERVER_EDITOR_NONCE__")) {
			t.Fatal("remote page setup")
		}
	}
	if w := c.post("/api/servers", sshRequest{Action: "list"}); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, route := range []string{"/api/servers", "/api/servers/stream", "/api/servers/upload"} {
		if w := workspaceCall(b, nil, "POST", route, sshRequest{Action: "list"}, map[string]string{"X-Toolbox-Token": c.csrf}); w.Code != 401 {
			t.Fatal("unauthenticated", route, w.Code)
		}
		if w := workspaceCall(b, c, "POST", route, sshRequest{}, map[string]string{"X-Toolbox-Token": c.csrf, "Origin": "https://evil.test"}); w.Code != 403 {
			t.Fatal("cross origin", route, w.Code)
		}
	}
	p, _ := sshFixture(t)
	m := owner.serverManager()
	terminal, e := m.connect(context.Background(), c.csrf, p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	other := workspaceSignIn(t, b)
	w := other.post("/api/servers", sshRequest{Action: "input", ID: terminal.id, Data: "whoami\r"})
	if w.Code == 200 {
		t.Fatal("another administrator browser accessed a terminal")
	}
	if w := c.post("/admin/logout", nil); w.Code != 200 {
		t.Fatal("logout", w.Body.String())
	}
	select {
	case <-terminal.done:
	case <-time.After(time.Second):
		t.Fatal("logout did not close terminal")
	}
	b.config.WorkspaceEnabled = false
	w = workspaceCall(b, nil, "POST", "/api/servers", sshRequest{Action: "list"}, nil)
	if w.Code != 403 {
		t.Fatal("disabled remote terminal reachable", w.Code)
	}
}
func TestSSHPathValidation(t *testing.T) {
	for _, p := range []string{"relative", "\x00/etc", "/bad\nname"} {
		if _, e := remoteSSHPath(p); e == nil {
			t.Fatal("invalid path", fmt.Sprintf("%q", p))
		}
	}
}

func TestSSHConcurrentEdits(t *testing.T) {
	p, _ := sshFixture(t)
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	m := s.serverManager()
	one, e := m.connect(context.Background(), "local", p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	two, e := m.connect(context.Background(), "local", p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	w := sshAPICall(t, s, "local", sshRequest{Action: "write", ID: one.id, Path: "/race.txt", Text: "original"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var read map[string]string
	w = sshAPICall(t, s, "local", sshRequest{Action: "read", ID: one.id, Path: "/race.txt"})
	json.Unmarshal(w.Body.Bytes(), &read)
	start := make(chan struct{})
	results := make(chan int, 2)
	for _, id := range []string{one.id, two.id} {
		go func(id string) {
			<-start
			w := sshAPICall(t, s, "local", sshRequest{Action: "write", ID: id, Path: "/race.txt", Version: read["Version"], Text: id})
			results <- w.Code
		}(id)
	}
	close(start)
	a, b := <-results, <-results
	if (a == 200) == (b == 200) {
		t.Fatal("concurrent writes must accept one and preserve the other editor's conflict", a, b)
	}
}

func TestSSHWebSocketsAndConcurrentFileAPI(t *testing.T) {
	p, _ := sshFixture(t)
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	saved, e := s.serverManager().saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	server := httptest.NewServer(s.httpHandler())
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var sockets []*websocket.Conn
	defer func() {
		for _, c := range sockets {
			c.CloseNow()
		}
	}()
	for i := 0; i < 8; i++ {
		w := sshAPICall(t, s, "local", sshRequest{Action: "connect", ID: saved.ID})
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		var connected map[string]string
		json.Unmarshal(w.Body.Bytes(), &connected)
		address := server.URL + connected["StreamURL"]
		c, _, e := websocket.Dial(ctx, address, nil)
		if e != nil {
			t.Fatal("websocket handshake", e)
		}
		sockets = append(sockets, c)
		kind, data, e := c.Read(ctx)
		if e != nil || kind != websocket.MessageBinary || !bytes.Contains(data, []byte("中文终端")) {
			t.Fatal("socket output", e, string(data))
		}
		c.Write(ctx, websocket.MessageText, []byte(`{"Action":"ack"}`))
		text := fmt.Sprintf("session %d 中文\r", i)
		payload, _ := json.Marshal(sshRequest{Action: "input", Data: text})
		if e = c.Write(ctx, websocket.MessageText, payload); e != nil {
			t.Fatal(e)
		}
		_, data, e = c.Read(ctx)
		if e != nil || string(data) != text {
			t.Fatal("socket echo", e, string(data))
		}
		c.Write(ctx, websocket.MessageText, []byte(`{"Action":"ack"}`))
		if w := sshAPICall(t, s, "local", sshRequest{Action: "files", ID: connected["ID"], Path: "/"}); w.Code != 200 {
			t.Fatal("file API blocked with concurrent terminals", w.Code, w.Body.String())
		}
		if reused, _, e := websocket.Dial(ctx, address, nil); e == nil {
			reused.CloseNow()
			t.Fatal("socket ticket reused")
		}
	}
}

func TestRemoteWorkspaceSSHWebSocket(t *testing.T) {
	owner, b, _ := workspaceFixture(t)
	defer owner.closeServers()
	admin := workspaceSignIn(t, b)
	p, _ := sshFixture(t)
	saved, e := owner.serverManager().saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	out := admin.post("/api/servers", sshRequest{Action: "connect", ID: saved.ID})
	if out.Code != 200 {
		t.Fatal(out.Body.String())
	}
	var connected map[string]string
	json.Unmarshal(out.Body.Bytes(), &connected)
	shared := httptest.NewServer(http.HandlerFunc(b.remote))
	defer shared.Close()
	b.config.PublicURL = "https://ssh.example.test"
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	headers := http.Header{"Cookie": []string{admin.cookie.String()}, "Origin": []string{b.config.PublicURL}}
	c, _, e := websocket.Dial(ctx, shared.URL+connected["StreamURL"], &websocket.DialOptions{HTTPHeader: headers})
	if e != nil {
		t.Fatal("remote socket upgrade", e)
	}
	defer c.CloseNow()
	kind, data, e := c.Read(ctx)
	if e != nil || kind != websocket.MessageBinary || !bytes.Contains(data, []byte("中文终端")) {
		t.Fatal("remote socket output", e, string(data))
	}
	admin.post("/admin/logout", nil)
	if _, _, e = c.Read(ctx); e == nil {
		t.Fatal("logged out socket remains open")
	}
}
