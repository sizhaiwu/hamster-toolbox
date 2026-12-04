package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/coder/websocket"
)

func (m *serverManager) socketTicket(t *sshTerminal) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, ticket := range m.tickets {
		if time.Now().After(ticket.expires) {
			delete(m.tickets, id)
		}
	}
	id := randomID()
	m.tickets[id] = sshDownloadTicket{owner: t.owner, id: t.id, path: "", expires: time.Now().Add(time.Minute)}
	return "/server-terminal?ticket=" + id
}
func (s *server) serverSocket(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "GET" || !workspaceSameOrigin(r) {
		http.Error(w, "终端请求验证失败", 403)
		return
	}
	m := s.serverManager()
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	id := r.URL.Query().Get("ticket")
	m.mu.Lock()
	ticket, ok := m.tickets[id]
	if ok && ticket.owner == owner && ticket.path == "" {
		delete(m.tickets, id)
	}
	m.mu.Unlock()
	if !ok || ticket.owner != owner || ticket.path != "" || time.Now().After(ticket.expires) {
		http.Error(w, "终端凭证已过期，请重新连接", 403)
		return
	}
	t, e := m.terminal(ticket.id, owner)
	if e != nil {
		fail(w, e)
		return
	}
	// The existing sharing adapter validates trusted reverse-proxy origins.
	// Verify against that effective host rather than a proxy's backend Host.
	origin, e := url.Parse(browserRequestOrigin(r))
	if e != nil || origin.Host == "" {
		http.Error(w, "终端来源无效", 403)
		return
	}
	acceptRequest := r.Clone(r.Context())
	acceptRequest.Host = origin.Host
	conn, e := websocket.Accept(w, acceptRequest, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if e != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(256 * 1024)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	activity, _ := r.Context().Value(serverActivityKey{}).(func() bool)
	credits := make(chan struct{}, 32)
	for i := 0; i < cap(credits); i++ {
		credits <- struct{}{}
	}
	go func() {
		defer cancel()
		for {
			kind, b, e := conn.Read(ctx)
			if e != nil {
				return
			}
			if kind != websocket.MessageText {
				return
			}
			var q sshRequest
			if json.Unmarshal(b, &q) != nil {
				return
			}
			switch q.Action {
			case "ack":
				select {
				case credits <- struct{}{}:
				default:
				}
			case "input":
				if activity != nil && !activity() {
					return
				}
				data := []byte(q.Data)
				if q.Binary != nil {
					data = q.Binary
				}
				if len(data) > 64*1024 {
					return
				}
				t.inputMu.Lock()
				timer := time.AfterFunc(15*time.Second, func() { m.drop(t) })
				_, e = t.stdin.Write(data)
				timer.Stop()
				t.inputMu.Unlock()
				if e != nil {
					return
				}
			case "resize":
				if activity != nil && !activity() {
					return
				}
				if q.Cols < 20 || q.Cols > 500 || q.Rows < 5 || q.Rows > 200 {
					return
				}
				timer := time.AfterFunc(15*time.Second, func() { m.drop(t) })
				e = t.shell.WindowChange(q.Rows, q.Cols)
				if e == nil {
					t.mu.Lock()
					t.cols = q.Cols
					t.rows = q.Rows
					t.mu.Unlock()
				}
				timer.Stop()
				if e != nil {
					return
				}
			default:
				return
			}
		}
	}()
	write := func(kind websocket.MessageType, b []byte) error {
		if kind == websocket.MessageBinary {
			select {
			case <-credits:
			case <-ctx.Done():
				return ctx.Err()
			case <-t.done:
				return errors.New("连接已断开")
			}
		}
		writeCtx, stop := context.WithTimeout(ctx, 20*time.Second)
		defer stop()
		return conn.Write(writeCtx, kind, b)
	}
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	var cursor uint64
	for {
		frames, changed, truncated, ended := t.output(cursor)
		if truncated {
			b, _ := json.Marshal(map[string]bool{"HistoryTruncated": true})
			if write(websocket.MessageText, b) != nil {
				return
			}
		}
		for _, frame := range frames {
			if write(websocket.MessageBinary, frame.data) != nil {
				return
			}
			cursor = frame.seq
		}
		if len(frames) > 0 {
			continue
		}
		if ended != "" {
			b, _ := json.Marshal(map[string]string{"Exit": ended})
			write(websocket.MessageText, b)
			return
		}
		select {
		case <-changed:
		case <-t.exited:
		case <-t.done:
			return
		case <-ctx.Done():
			return
		case <-ping.C:
			pingCtx, stop := context.WithTimeout(ctx, 10*time.Second)
			e := conn.Ping(pingCtx)
			stop()
			if e != nil {
				return
			}
		}
	}
}
