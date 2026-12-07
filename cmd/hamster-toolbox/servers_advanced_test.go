package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSSHPortableConfig(t *testing.T) {
	plain := []byte(`{"secret":"test private key"}`)
	encrypted, e := portableSSH(plain, "test backup password", true)
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Contains(encrypted, plain) {
		t.Fatal("plaintext backup")
	}
	decoded, e := portableSSH(encrypted, "test backup password", false)
	if e != nil || !bytes.Equal(decoded, plain) {
		t.Fatal("portable roundtrip", e)
	}
	if _, e = portableSSH(encrypted, "wrong", false); e == nil {
		t.Fatal("wrong password accepted")
	}
	s := &server{dataDir: t.TempDir(), token: randomID()}
	p := sshProfile{Name: "source", Host: "127.0.0.1", User: "demo", Auth: "password", Password: "synthetic secret"}
	saved, e := s.serverManager().saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	w := sshAPICall(t, s, "local", sshRequest{Action: "export-config"})
	if strings.Contains(w.Body.String(), p.Password) {
		t.Fatal("public export leaked secret")
	}
	var exported struct{ Data []byte }
	json.Unmarshal(w.Body.Bytes(), &exported)
	if bytes.Contains(exported.Data, []byte(p.Password)) {
		t.Fatal("decoded public export leaked secret")
	}
	w = sshAPICall(t, s, "local", sshRequest{Action: "import-config", Binary: exported.Data})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	m := s.serverManager()
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.store.Profiles) != 2 || m.store.Profiles[1].ID == saved.ID {
		t.Fatal("import overwrote existing")
	}
}
func TestSSHProxyConnections(t *testing.T) {
	p, _ := sshFixture(t)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "CONNECT" {
			w.WriteHeader(405)
			return
		}
		up, e := net.Dial("tcp", r.Host)
		if e != nil {
			w.WriteHeader(502)
			return
		}
		raw, _, e := w.(http.Hijacker).Hijack()
		if e != nil {
			up.Close()
			return
		}
		io.WriteString(raw, "HTTP/1.1 200 Connection established\r\n\r\n")
		go func() { io.Copy(up, raw); up.Close() }()
		io.Copy(raw, up)
		raw.Close()
	}))
	defer proxy.Close()
	host, port, _ := net.SplitHostPort(strings.TrimPrefix(proxy.URL, "http://"))
	p.ProxyHost = host
	fmtPort := 0
	for _, ch := range port {
		fmtPort = fmtPort*10 + int(ch-'0')
	}
	p.ProxyPort = fmtPort
	p.ProxyType = "http"
	m := newServerManager(t.TempDir())
	client, fp, e := m.dialProfile(context.Background(), p, false, nil)
	if e != nil || fp != p.Fingerprint {
		t.Fatal("HTTP proxy SSH", e)
	}
	client.Close()
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer listener.Close()
	go func() {
		for {
			c, e := listener.Accept()
			if e != nil {
				return
			}
			go func() {
				defer c.Close()
				h := make([]byte, 2)
				if _, e := io.ReadFull(c, h); e != nil {
					return
				}
				io.CopyN(io.Discard, c, int64(h[1]))
				c.Write([]byte{5, 0})
				head := make([]byte, 5)
				if _, e := io.ReadFull(c, head); e != nil {
					return
				}
				name := make([]byte, int(head[4])+2)
				io.ReadFull(c, name)
				target := net.JoinHostPort(string(name[:len(name)-2]), intString(int(binary.BigEndian.Uint16(name[len(name)-2:]))))
				up, e := net.Dial("tcp", target)
				if e != nil {
					return
				}
				defer up.Close()
				c.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 0})
				go func() { io.Copy(up, c); up.Close() }()
				io.Copy(c, up)
			}()
		}
	}()
	addr := listener.Addr().(*net.TCPAddr)
	p.ProxyType = "socks5"
	p.ProxyHost = "127.0.0.1"
	p.ProxyPort = addr.Port
	client, _, e = m.dialProfile(context.Background(), p, false, nil)
	if e != nil {
		t.Fatal("SOCKS proxy SSH", e)
	}
	client.Close()
}
func intString(n int) string {
	if n == 0 {
		return "0"
	}
	b := []byte{}
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
func TestSSHAutoLogRotation(t *testing.T) {
	log, e := newSSHAutoLog(t.TempDir(), "synthetic")
	if e != nil {
		t.Fatal(e)
	}
	defer log.close()
	for i := 0; i < 7; i++ {
		log.write(bytes.Repeat([]byte("x"), 3*1024*1024))
	}
	if log.file == nil || log.size > 10*1024*1024 {
		t.Fatal("auto log not bounded", log.err)
	}
}
func TestSSHForwardOwnership(t *testing.T) {
	p, _ := sshFixture(t)
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	terminal, e := s.serverManager().connect(context.Background(), "a", p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	w := sshAPICall(t, s, "b", sshRequest{Action: "forward-add", ID: terminal.id, Forward: sshForwardSpec{Kind: "local", TargetHost: "127.0.0.1", TargetPort: 80}})
	if w.Code == 200 {
		t.Fatal("another owner managed forwarding")
	}
	f, e := terminal.addForward(sshForwardSpec{Kind: "local", TargetHost: "127.0.0.1", TargetPort: 80})
	if e != nil {
		t.Fatal(e)
	}
	if !strings.HasPrefix(f.Listen, "127.0.0.1:") {
		t.Fatal("forward exposed to LAN")
	}
	terminal.close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	for {
		c, e := net.DialTimeout("tcp", f.Listen, 20*time.Millisecond)
		if e != nil {
			break
		}
		c.Close()
		select {
		case <-ctx.Done():
			t.Fatal("forward listener survived disconnect")
		default:
		}
	}
}

var _ ssh.AuthMethod

func fixturePipe(a, b io.ReadWriteCloser) {
	defer a.Close()
	defer b.Close()
	done := make(chan struct{})
	go func() { io.Copy(a, b); a.Close(); close(done) }()
	io.Copy(b, a)
	b.Close()
	<-done
}
func advancedFixtureChannel(n ssh.NewChannel) {
	var q struct {
		Host       string
		Port       uint32
		Origin     string
		OriginPort uint32
	}
	if ssh.Unmarshal(n.ExtraData(), &q) != nil || q.Host != "127.0.0.1" {
		n.Reject(ssh.Prohibited, "loopback only")
		return
	}
	c, e := net.Dial("tcp", net.JoinHostPort(q.Host, intString(int(q.Port))))
	if e != nil {
		n.Reject(ssh.ConnectionFailed, "unreachable")
		return
	}
	ch, req, e := n.Accept()
	if e != nil {
		c.Close()
		return
	}
	go ssh.DiscardRequests(req)
	fixturePipe(c, ch)
}
func advancedFixtureRequests(conn *ssh.ServerConn, reqs <-chan *ssh.Request) {
	listeners := map[string]net.Listener{}
	defer func() {
		for _, l := range listeners {
			l.Close()
		}
	}()
	for req := range reqs {
		if req.Type == "tcpip-forward" {
			var q struct {
				Host string
				Port uint32
			}
			ssh.Unmarshal(req.Payload, &q)
			l, e := net.Listen("tcp", net.JoinHostPort("127.0.0.1", intString(int(q.Port))))
			if e != nil {
				req.Reply(false, nil)
				continue
			}
			port := l.Addr().(*net.TCPAddr).Port
			listeners[intString(port)] = l
			req.Reply(true, ssh.Marshal(struct{ Port uint32 }{uint32(port)}))
			go func() {
				for {
					c, e := l.Accept()
					if e != nil {
						return
					}
					go func() {
						ch, requests, e := conn.OpenChannel("forwarded-tcpip", ssh.Marshal(struct {
							Host       string
							Port       uint32
							Origin     string
							OriginPort uint32
						}{"127.0.0.1", uint32(port), "127.0.0.1", 1234}))
						if e != nil {
							c.Close()
							return
						}
						go ssh.DiscardRequests(requests)
						fixturePipe(c, ch)
					}()
				}
			}()
		} else if req.Type == "cancel-tcpip-forward" {
			var q struct {
				Host string
				Port uint32
			}
			ssh.Unmarshal(req.Payload, &q)
			if l := listeners[intString(int(q.Port))]; l != nil {
				l.Close()
				delete(listeners, intString(int(q.Port)))
			}
			req.Reply(true, nil)
		} else {
			req.Reply(true, nil)
		}
	}
}
func TestSSHJumpInteractiveAndForwardData(t *testing.T) {
	jump, _ := sshFixture(t)
	target, _ := sshFixture(t)
	m := newServerManager(t.TempDir())
	saved, e := m.saveProfile(jump, false)
	if e != nil {
		t.Fatal(e)
	}
	target.JumpID = saved.ID
	c, _, e := m.dialProfile(context.Background(), target, false, nil)
	if e != nil {
		t.Fatal("jump SSH", e)
	}
	c.Close()
	target.JumpID = ""
	target.Auth = "interactive"
	asked := false
	ctx := context.WithValue(context.Background(), sshChallengeKey{}, ssh.KeyboardInteractiveChallenge(func(user, instruction string, questions []string, echo []bool) ([]string, error) {
		asked = true
		return []string{"synthetic-only-secret", "123456"}, nil
	}))
	c, _, e = m.dialProfile(ctx, target, false, nil)
	if e != nil || !asked {
		t.Fatal("interactive MFA", e)
	}
	c.Close()
	target.Auth = "password"
	terminal, e := m.connect(context.Background(), "local", target, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	defer m.closeOwner("")
	echo, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer echo.Close()
	go func() {
		for {
			c, e := echo.Accept()
			if e != nil {
				return
			}
			go func() { defer c.Close(); io.Copy(c, c) }()
		}
	}()
	for _, kind := range []string{"local", "remote"} {
		spec, e := terminal.addForward(sshForwardSpec{Kind: kind, TargetHost: "127.0.0.1", TargetPort: echo.Addr().(*net.TCPAddr).Port})
		if e != nil {
			t.Fatal(kind, e)
		}
		c, e := net.DialTimeout("tcp", spec.Listen, time.Second)
		if e != nil {
			t.Fatal(e)
		}
		c.SetDeadline(time.Now().Add(3 * time.Second))
		c.Write([]byte("forwarded bytes"))
		b := make([]byte, 15)
		_, e = io.ReadFull(c, b)
		c.Close()
		if e != nil || string(b) != "forwarded bytes" {
			t.Fatal(kind, e, string(b))
		}
	}
}
func TestSSHInteractiveJobWorkflow(t *testing.T) {
	p, _ := sshFixture(t)
	p.Auth = "interactive"
	p.PrivateKey = ""
	p.Password = ""
	s := &server{dataDir: t.TempDir(), token: randomID()}
	defer s.closeServers()
	saved, e := s.serverManager().saveProfile(p, false)
	if e != nil {
		t.Fatal(e)
	}
	w := sshAPICall(t, s, "a", sshRequest{Action: "connect-start", ID: saved.ID})
	var started map[string]string
	json.Unmarshal(w.Body.Bytes(), &started)
	id := started["Job"]
	if id == "" {
		t.Fatal(w.Body.String())
	}
	deadline := time.Now().Add(5 * time.Second)
	var status struct {
		Done   bool
		Prompt *sshAuthPrompt
		Result *sshSessionInfo
		Error  string
	}
	for {
		w = sshAPICall(t, s, "a", sshRequest{Action: "connect-status", ID: id})
		json.Unmarshal(w.Body.Bytes(), &status)
		if status.Prompt != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("challenge absent", w.Body.String())
		}
		time.Sleep(10 * time.Millisecond)
	}
	if w := sshAPICall(t, s, "b", sshRequest{Action: "connect-answer", ID: id, Version: status.Prompt.ID, Values: []string{"synthetic-only-secret", "123456"}}); w.Code != 403 {
		t.Fatal("another owner answered MFA")
	}
	w = sshAPICall(t, s, "a", sshRequest{Action: "connect-answer", ID: id, Version: status.Prompt.ID, Values: []string{"synthetic-only-secret", "123456"}})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	for {
		w = sshAPICall(t, s, "a", sshRequest{Action: "connect-status", ID: id})
		json.Unmarshal(w.Body.Bytes(), &status)
		if status.Done {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("MFA completion timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if status.Error != "" || status.Result == nil || status.Result.ID == "" {
		t.Fatal("MFA result", w.Body.String())
	}
}
