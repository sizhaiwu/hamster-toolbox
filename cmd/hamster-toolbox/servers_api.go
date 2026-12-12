package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

type sshRequest struct {
	Binary                                              []byte
	Values                                              []string
	IncludeSecrets                                      bool
	Transfer                                            sshStore
	Forward                                             sshForwardSpec
	Enabled                                             bool
	Action, ID, Path, Name, Text, Version, Target, Data string
	Shell                                               string
	Profile                                             sshProfile
	ClearCredentials                                    bool
	Cols, Rows                                          int
	Commands                                            []sshCommand
}

func (s *server) serversAPI(w http.ResponseWriter, r *http.Request) {
	if !workspaceSameOrigin(r) {
		http.Error(w, "请从工具箱页面操作", 403)
		return
	}
	m := s.serverManager()
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	if r.URL.Path == "/api/servers/upload" {
		m.upload(w, r, owner)
		return
	}
	var q sshRequest
	if e := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24*1024*1024)).Decode(&q); e != nil {
		fail(w, errors.New("服务器请求无效或内容过大"))
		return
	}
	if r.URL.Path == "/api/servers/stream" {
		t, e := m.terminal(q.ID, owner)
		if e != nil {
			fail(w, e)
			return
		}
		m.stream(w, r, t)
		return
	}
	if r.URL.Path != "/api/servers" {
		http.NotFound(w, r)
		return
	}
	if m.advancedAPI(w, r, owner, q) {
		return
	}
	switch q.Action {
	case "list":
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.loadErr != nil {
			fail(w, m.loadErr)
			return
		}
		profiles := []sshProfile{}
		for _, p := range m.store.Profiles {
			profiles = append(profiles, publicProfile(p))
		}
		send(w, map[string]any{"LocalShells": localTerminalShells(), "Profiles": profiles, "Commands": m.store.Commands, "Sessions": m.sessionInfos(owner)})
	case "sessions":
		m.mu.Lock()
		defer m.mu.Unlock()
		send(w, m.sessionInfos(owner))
	case "attach":
		t, e := m.terminal(q.ID, owner)
		if e != nil {
			fail(w, e)
			return
		}
		info := t.info()
		info.StreamURL = m.socketTicket(t)
		send(w, info)
	case "save":
		p, e := m.saveProfile(q.Profile, q.ClearCredentials)
		if e != nil {
			fail(w, e)
			return
		}
		send(w, p)
	case "delete":
		m.mu.Lock()
		defer m.mu.Unlock()
		next := m.store
		next.Profiles = []sshProfile{}
		for _, p := range m.store.Profiles {
			if p.ID != q.ID {
				next.Profiles = append(next.Profiles, p)
			}
		}
		if e := m.persist(next); e != nil {
			fail(w, e)
			return
		}
		send(w, map[string]bool{"OK": true})
	case "commands":
		if len(q.Commands) > 200 {
			fail(w, errors.New("常用命令最多 200 条"))
			return
		}
		for i := range q.Commands {
			c := &q.Commands[i]
			c.Name = strings.TrimSpace(c.Name)
			if c.Name == "" || len(c.Name) > 200 || len(c.Text) > 16384 || strings.ContainsRune(c.Text, 0) {
				fail(w, errors.New("常用命令名称或内容无效"))
				return
			}
			c.ID = randomID()
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		next := m.store
		next.Commands = q.Commands
		if e := m.persist(next); e != nil {
			fail(w, e)
			return
		}
		send(w, map[string]bool{"OK": true})
	case "probe":
		p := q.Profile
		if e := validateSSHProfile(&p); e != nil {
			fail(w, e)
			return
		}
		select {
		case m.pending <- struct{}{}:
			defer func() { <-m.pending }()
		default:
			fail(w, errors.New("正在检查其他连接，请稍后重试"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()
		_, fingerprint, e := m.dialProfile(ctx, p, true, nil)
		if e != nil {
			fail(w, e)
			return
		}
		send(w, map[string]string{"Fingerprint": fingerprint})
	case "local-connect":
		if q.Path != "" && (!desktopLoopback(r) || r.Context().Value(serverOwnerKey{}) != nil) {
			http.Error(w, "仅限工具箱所在电脑在指定目录打开终端", http.StatusForbidden)
			return
		}
		t, e := m.connectLocal(r.Context(), owner, q.Shell, q.Path, q.Cols, q.Rows)
		if e != nil {
			fail(w, e)
			return
		}
		info := t.info()
		info.StreamURL = m.socketTicket(t)
		send(w, info)
	case "connect":
		p, e := m.profile(q.ID)
		if e != nil {
			fail(w, e)
			return
		}
		if q.Profile.ProxyPassword != "" {
			p.ProxyPassword = q.Profile.ProxyPassword
		}
		if q.Profile.Password != "" {
			p.Password = q.Profile.Password
		}
		if q.Profile.PrivateKey != "" {
			p.PrivateKey = q.Profile.PrivateKey
			p.Passphrase = q.Profile.Passphrase
		}
		if e = validateSSHProfile(&p); e != nil {
			fail(w, e)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		t, e := m.connect(ctx, owner, p, q.Cols, q.Rows)
		if e != nil {
			fail(w, e)
			return
		}
		send(w, map[string]string{"ID": t.id, "Name": p.Name, "Directory": p.Directory, "StreamURL": m.socketTicket(t)})
	case "input", "resize", "disconnect", "files", "read", "write", "mkdir", "rename", "remove", "download":
		t, e := m.terminal(q.ID, owner)
		if e != nil {
			fail(w, e)
			return
		}
		if q.Action == "disconnect" {
			m.drop(t)
			send(w, map[string]bool{"OK": true})
			return
		}
		if q.Action == "input" {
			data := []byte(q.Data)
			if q.Binary != nil {
				data = q.Binary
			}
			if len(data) > 64*1024 {
				fail(w, errors.New("一次输入内容过大，请分批粘贴"))
				return
			}
			t.inputMu.Lock()
			timer := time.AfterFunc(15*time.Second, func() { m.drop(t) })
			_, e = t.stdin.Write(data)
			timer.Stop()
			t.inputMu.Unlock()
			if e != nil {
				fail(w, errors.New("终端输入失败，请重新连接"))
				return
			}
			send(w, map[string]bool{"OK": true})
			return
		}
		if q.Action == "resize" {
			if q.Cols < 20 || q.Cols > 500 || q.Rows < 5 || q.Rows > 200 {
				fail(w, errors.New("终端尺寸无效"))
				return
			}
			timer := time.AfterFunc(15*time.Second, func() { m.drop(t) })
			e = t.resize(q.Cols, q.Rows)
			timer.Stop()
			if e != nil {
				fail(w, errors.New("无法调整终端尺寸"))
				return
			}
			send(w, map[string]bool{"OK": true})
			return
		}
		m.fileAction(w, r, t, q)
	default:
		fail(w, errors.New("未知服务器操作"))
	}
}
func (s *server) serverDownload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != "GET" {
		http.Error(w, "GET required", 405)
		return
	}
	m := s.serverManager()
	id := r.URL.Query().Get("ticket")
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	m.mu.Lock()
	ticket, ok := m.tickets[id]
	if ok && ticket.owner == owner && ticket.path != "" {
		delete(m.tickets, id)
	}
	m.mu.Unlock()
	if !ok || ticket.owner != owner || ticket.path == "" || time.Now().After(ticket.expires) {
		http.Error(w, "下载链接已失效，请重新下载", 403)
		return
	}
	t, e := m.terminal(ticket.id, owner)
	if e != nil {
		fail(w, e)
		return
	}
	m.download(w, r, t, ticket.path)
}
