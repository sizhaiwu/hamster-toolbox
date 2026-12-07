package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type sshTerminal struct {
	id, owner, profile string
	target             string
	client             *ssh.Client
	local              *localTerminalProcess
	shell              *ssh.Session
	stdin              io.WriteCloser
	done               chan struct{}
	exited             chan struct{}
	once               sync.Once
	inputMu            sync.Mutex
	mu                 sync.Mutex
	ended              string
	name, directory    string
	cols, rows         int
	started            time.Time
	history            []sshOutput
	historyBytes       int
	sequence           uint64
	changed            chan struct{}
	forwards           map[string]*sshForward
	log                *sshAutoLog
	ops                chan struct{}
}

func (t *sshTerminal) close() {
	t.once.Do(func() {
		close(t.done)
		if t.client != nil {
			t.client.Close()
		}
		if t.local != nil {
			t.local.close()
		}
		t.mu.Lock()
		for _, f := range t.forwards {
			f.close()
		}
		if t.log != nil {
			t.log.close()
		}
		t.mu.Unlock()
	})
}
func sshDial(ctx context.Context, p sshProfile, probe bool) (*ssh.Client, string, error) {
	observed := ""
	cfg := &ssh.ClientConfig{User: p.User, Timeout: 20 * time.Second, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		observed = ssh.FingerprintSHA256(key)
		if probe {
			return errors.New("fingerprint probe complete")
		}
		if p.Fingerprint == "" {
			return errors.New("请先检查并确认服务器指纹")
		}
		if subtle.ConstantTimeCompare([]byte(observed), []byte(p.Fingerprint)) != 1 {
			return errors.New("服务器指纹已变化，请核实后重新确认")
		}
		return nil
	}}
	if !probe {
		switch p.Auth {
		case "password":
			if p.Password == "" {
				return nil, "", errors.New("请填写登录密码")
			}
			cfg.Auth = []ssh.AuthMethod{ssh.Password(p.Password)}
		case "interactive":
		case "key":
			var signer ssh.Signer
			var e error
			if p.Passphrase != "" {
				signer, e = ssh.ParsePrivateKeyWithPassphrase([]byte(p.PrivateKey), []byte(p.Passphrase))
			} else {
				signer, e = ssh.ParsePrivateKey([]byte(p.PrivateKey))
			}
			if e != nil {
				return nil, "", errors.New("无法读取私钥，请检查格式和私钥口令")
			}
			cfg.Auth = []ssh.AuthMethod{ssh.PublicKeys(signer)}
		}
	}
	if !probe && (p.Auth == "interactive" || p.Interactive) {
		if challenge, ok := ctx.Value(sshChallengeKey{}).(ssh.KeyboardInteractiveChallenge); ok {
			cfg.Auth = append(cfg.Auth, ssh.KeyboardInteractive(challenge))
		} else {
			return nil, "", errors.New("此连接需要交互式验证，请通过页面连接")
		}
	}
	dial := func(ctx context.Context, address string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, "tcp", address)
	}
	if custom, ok := ctx.Value(sshDialKey{}).(func(context.Context, string) (net.Conn, error)); ok && custom != nil {
		dial = custom
	}
	raw, e := dial(ctx, sshAddress(p))
	if e != nil {
		return nil, "", errors.New("连接失败，请检查主机、端口、网络与 SSH 服务")
	}
	deadline := time.Now().Add(20 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if _, ok := ctx.Value(sshChallengeKey{}).(ssh.KeyboardInteractiveChallenge); ok {
		if d, yes := ctx.Deadline(); yes {
			deadline = d
		}
	}
	raw.SetDeadline(deadline)
	stop := context.AfterFunc(ctx, func() { raw.Close() })
	conn, chans, reqs, e := ssh.NewClientConn(raw, sshAddress(p), cfg)
	stop()
	if probe && observed != "" {
		raw.Close()
		return nil, observed, nil
	}
	if e != nil {
		raw.Close()
		if strings.Contains(e.Error(), "指纹") {
			return nil, observed, errors.New("服务器指纹未确认或已变化，请先核实指纹")
		}
		return nil, observed, errors.New("SSH 握手或认证失败，请检查账户、密码、私钥及服务器支持的算法")
	}
	raw.SetDeadline(time.Time{})
	return ssh.NewClient(conn, chans, reqs), observed, nil
}
func (m *serverManager) connect(ctx context.Context, owner string, p sshProfile, cols, rows int) (*sshTerminal, error) {
	select {
	case m.pending <- struct{}{}:
		defer func() { <-m.pending }()
	default:
		return nil, errors.New("正在建立其他连接，请稍后重试")
	}
	if cols < 20 || cols > 500 {
		cols = 100
	}
	if rows < 5 || rows > 200 {
		rows = 30
	}
	client, _, e := m.dialProfile(ctx, p, false, nil)
	if e != nil {
		return nil, e
	}
	stop := context.AfterFunc(ctx, func() { client.Close() })
	defer stop()
	session, e := client.NewSession()
	if e != nil {
		client.Close()
		return nil, errors.New("服务器无法创建终端会话")
	}
	t := &sshTerminal{id: randomID(), owner: owner, profile: p.ID, client: client, shell: session, name: p.Name, directory: p.Directory, cols: cols, rows: rows, started: time.Now(), changed: make(chan struct{}), done: make(chan struct{}), exited: make(chan struct{}), ops: make(chan struct{}, 4)}
	t.target = sshAddress(p) + "\x00" + p.User
	session.Stdout = t
	session.Stderr = t
	t.stdin, e = session.StdinPipe()
	if e == nil {
		e = session.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 14400, ssh.TTY_OP_OSPEED: 14400})
	}
	if e == nil {
		e = session.Shell()
	}
	if e != nil {
		t.close()
		return nil, errors.New("服务器拒绝交互终端，请检查账户是否允许 Shell 登录")
	}
	m.mu.Lock()
	if m.closed || len(m.sessions) >= 128 {
		m.mu.Unlock()
		t.close()
		return nil, errors.New("终端服务正在退出或会话过多")
	}
	m.sessions[t.id] = t
	m.mu.Unlock()
	go func() {
		<-t.done
		m.mu.Lock()
		if m.sessions[t.id] == t {
			delete(m.sessions, t.id)
		}
		m.mu.Unlock()
	}()
	if ctx.Err() != nil {
		m.drop(t)
		return nil, ctx.Err()
	}
	go func() {
		e := session.Wait()
		t.mu.Lock()
		if e != nil {
			t.ended = "终端连接已结束"
		} else {
			t.ended = "Shell 已退出"
		}
		if t.log != nil {
			t.log.close()
		}
		t.mu.Unlock()
		close(t.exited)
		client.Close()
	}()
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-t.done:
				return
			case <-t.exited:
				return
			case <-ticker.C:
				timeout := time.AfterFunc(15*time.Second, func() { m.drop(t) })
				if _, _, e := client.SendRequest("keepalive@openssh.com", true, nil); e != nil {
					timeout.Stop()
					select {
					case <-t.exited:
						return
					default:
					}
					m.drop(t)
					return
				}
				timeout.Stop()
			}
		}
	}()
	return t, nil
}
func (m *serverManager) drop(t *sshTerminal) {
	m.mu.Lock()
	if m.sessions[t.id] == t {
		delete(m.sessions, t.id)
	}
	m.mu.Unlock()
	t.close()
}
func (m *serverManager) terminal(id, owner string) (*sshTerminal, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := m.sessions[id]
	if t == nil || t.owner != owner {
		return nil, errors.New("终端已断开，请重新连接")
	}
	return t, nil
}
func (m *serverManager) stream(w http.ResponseWriter, r *http.Request, t *sshTerminal) {
	f, ok := w.(http.Flusher)
	if !ok {
		fail(w, errors.New("当前服务不支持流式终端"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.WriteHeader(200)
	f.Flush()
	send := func(value any) error {
		data, _ := json.Marshal(value)
		http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Second))
		_, e := fmt.Fprintf(w, "data: %s\n\n", data)
		f.Flush()
		return e
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	var cursor uint64
	for {
		frames, changed, truncated, ended := t.output(cursor)
		if truncated {
			if send(map[string]bool{"HistoryTruncated": true}) != nil {
				return
			}
		}
		for _, frame := range frames {
			if send(struct{ Data []byte }{frame.data}) != nil {
				return
			}
			cursor = frame.seq
		}
		if len(frames) > 0 {
			continue
		}
		if ended != "" {
			send(map[string]string{"Exit": ended})
			return
		}
		select {
		case <-changed:
		case <-t.exited:
		case <-t.done:
			return
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Second))
			if _, e := io.WriteString(w, ": keepalive\n\n"); e != nil {
				return
			}
			f.Flush()
		}
	}
}
