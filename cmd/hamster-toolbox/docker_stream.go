package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
)

func (m *dockerManager) execTicket(ctx context.Context, e *dockerEngine, owner string, q dockerRequest) (any, error) {
	if err := dockerResourceID(q.ID); err != nil {
		return nil, err
	}
	if q.Shell == "" {
		q.Shell = "sh"
		if e.os == "windows" {
			q.Shell = "cmd"
		}
	}
	if q.Shell != "sh" && q.Shell != "bash" && q.Shell != "powershell" && q.Shell != "cmd" {
		return nil, errors.New("请选择 sh、bash、PowerShell 或 cmd")
	}
	var created struct{ ID string }
	if err := e.json(ctx, "POST", "/containers/"+q.ID+"/exec", map[string]any{"AttachStdin": true, "AttachStdout": true, "AttachStderr": true, "Tty": true, "Cmd": []string{q.Shell}}, &created, true); err != nil {
		return nil, err
	}
	if err := dockerResourceID(created.ID); err != nil {
		return nil, errors.New("Docker 返回无效的终端 ID")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.checkEngineLocked(owner, e); err != nil {
		return nil, err
	}
	for id, t := range m.tickets {
		if time.Now().After(t.Expires) {
			delete(m.tickets, id)
		}
	}
	if len(m.tickets) >= 200 {
		return nil, errors.New("待连接的终端或下载过多，请稍后重试")
	}
	id := randomID()
	m.tickets[id] = dockerTicket{Owner: owner, HostID: e.host.ID, ExecID: created.ID, Expires: time.Now().Add(time.Minute), engine: e}
	return map[string]string{"URL": "/docker-terminal?ticket=" + id}, nil
}
func (m *dockerManager) consumeTicket(r *http.Request, terminal bool) (dockerTicket, error) {
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	id := r.URL.Query().Get("ticket")
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tickets[id]
	if !ok || t.Owner != owner || time.Now().After(t.Expires) || (t.ExecID != "") != terminal {
		return t, errors.New("凭证无效或已过期，请重新打开")
	}
	if t.engine != nil && m.clients[owner+"\x00"+t.HostID] != t.engine {
		delete(m.tickets, id)
		return t, errors.New("Docker 连接已更换，请重新打开终端或下载")
	}
	delete(m.tickets, id)
	return t, nil
}
func (s *server) dockerSocket(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "GET" || !workspaceSameOrigin(r) {
		http.Error(w, "终端请求验证失败", 403)
		return
	}
	m := s.dockerManager()
	ticket, err := m.consumeTicket(r, true)
	if err != nil {
		http.Error(w, err.Error(), 403)
		return
	}
	e, err := m.engine(ticket.Owner, ticket.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	if ticket.engine != nil && ticket.engine != e {
		fail(w, errors.New("Docker 连接已变化，请重新打开终端"))
		return
	}
	activityCtx, done, err := m.beginStream(r.Context(), ticket.Owner, e, "terminal", "")
	if err != nil {
		fail(w, err)
		return
	}
	defer done()
	ctx, cancel := context.WithCancel(activityCtx)
	defer cancel()
	startBody, _ := json.Marshal(map[string]any{"Detach": false, "Tty": true})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://docker/"+e.apiVersion+"/exec/"+ticket.ExecID+"/start", bytes.NewReader(startBody))
	if err != nil {
		fail(w, err)
		return
	}
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "tcp")
	req.Header.Set("Content-Type", "application/json")
	response, err := e.streamingClient().Do(req)
	if err != nil {
		fail(w, err)
		return
	}
	defer response.Body.Close()
	stream, ok := response.Body.(io.ReadWriteCloser)
	if response.StatusCode != 101 || !ok {
		fail(w, errors.New("Docker 无法创建交互式终端，请检查容器状态、Shell 和 Docker 版本"))
		return
	}
	origin, err := url.Parse(browserRequestOrigin(r))
	if err != nil || origin.Host == "" {
		http.Error(w, "终端来源无效", 403)
		return
	}
	accept := r.Clone(r.Context())
	accept.Host = origin.Host
	conn, err := websocket.Accept(w, accept, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(128 * 1024)
	activity, _ := r.Context().Value(serverActivityKey{}).(func() bool)
	credits := make(chan struct{}, 32)
	for i := 0; i < 32; i++ {
		credits <- struct{}{}
	}
	go func() {
		defer cancel()
		defer stream.Close()
		for {
			kind, data, err := conn.Read(ctx)
			if err != nil || kind != websocket.MessageText {
				return
			}
			var q dockerRequest
			if json.Unmarshal(data, &q) != nil {
				return
			}
			if q.Action == "ack" {
				select {
				case credits <- struct{}{}:
				default:
				}
				continue
			}
			if activity != nil && !activity() {
				return
			}
			if q.Action == "input" {
				if len(q.Name) > 64*1024 {
					return
				}
				if _, err = io.WriteString(stream, q.Name); err != nil {
					return
				}
			} else if q.Action == "resize" {
				if q.Cols < 20 || q.Cols > 500 || q.Rows < 5 || q.Rows > 200 {
					return
				}
				resizeCtx, stop := context.WithTimeout(ctx, 5*time.Second)
				err = e.json(resizeCtx, "POST", "/exec/"+ticket.ExecID+"/resize?h="+strconv.Itoa(q.Rows)+"&w="+strconv.Itoa(q.Cols), nil, nil, true)
				stop()
				if err != nil {
					return
				}
			} else {
				return
			}
		}
	}()
	buffer := make([]byte, 32*1024)
	for {
		n, err := stream.Read(buffer)
		if n > 0 {
			select {
			case <-credits:
			case <-ctx.Done():
				return
			}
			writeCtx, stop := context.WithTimeout(ctx, 15*time.Second)
			writeErr := conn.Write(writeCtx, websocket.MessageBinary, buffer[:n])
			stop()
			if writeErr != nil {
				return
			}
		}
		if err != nil {
			_ = conn.Close(websocket.StatusNormalClosure, "容器终端已结束")
			return
		}
	}
}
func (s *server) dockerDownload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != "GET" || !workspaceSameOrigin(r) {
		http.Error(w, "下载请求验证失败", 403)
		return
	}
	m := s.dockerManager()
	t, err := m.consumeTicket(r, false)
	if err != nil {
		http.Error(w, err.Error(), 403)
		return
	}
	e, err := m.engine(t.Owner, t.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	if t.engine != nil && t.engine != e {
		fail(w, errors.New("Docker 连接已变化，请重新下载"))
		return
	}
	ctx, done, err := m.beginStream(r.Context(), t.Owner, e, "export", "image-id:"+t.ImageID)
	if err != nil {
		fail(w, err)
		return
	}
	defer done()
	response, err := e.request(ctx, "GET", "/images/"+url.PathEscape(t.ImageID)+"/get", nil, true)
	if err != nil {
		fail(w, err)
		return
	}
	defer response.Body.Close()
	w.Header().Set("Content-Type", "application/x-tar")
	id := strings.TrimPrefix(t.ImageID, "sha256:")
	w.Header().Set("Content-Disposition", `attachment; filename="docker-image-`+id[:min(12, len(id))]+`.tar"`)
	_, _ = io.Copy(w, response.Body)
}
func (s *server) dockerUpload(w http.ResponseWriter, r *http.Request) {
	m := s.dockerManager()
	owner := serverOwner(r.Context().Value(serverOwnerKey{}))
	host := r.URL.Query().Get("host")
	e, err := m.engine(owner, host)
	if err != nil {
		fail(w, err)
		return
	}
	if r.ContentLength < 0 || r.ContentLength > 32*1024*1024*1024 {
		fail(w, errors.New("镜像归档最大 32 GB，需要浏览器提供有效的文件大小"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Hour)
	defer cancel()
	release, err := m.beginActivity()
	if err != nil {
		fail(w, err)
		return
	}
	// A streaming request stays tied to the uploading browser; no giant temporary copy.
	m.mu.Lock()
	busy := m.closed || m.checkEngineLocked(owner, e) != nil
	for _, stream := range m.streams {
		if stream.HostID == host && stream.Kind == "export" {
			busy = true
		}
	}
	for _, j := range m.jobs {
		if j.HostID == host && j.info().Status == "running" {
			busy = true
		}
	}
	for _, u := range m.uploads {
		if u.HostID == host {
			busy = true
		}
	}
	id := randomID()
	if !busy {
		if m.uploads == nil {
			m.uploads = map[string]dockerUploadTransfer{}
		}
		m.uploads[id] = dockerUploadTransfer{Owner: owner, HostID: host, cancel: cancel}
	}
	m.mu.Unlock()
	release()
	if busy {
		fail(w, errors.New("此主机仍有后台任务，请等待完成后导入"))
		return
	}
	defer func() { m.mu.Lock(); delete(m.uploads, id); m.mu.Unlock() }()
	body := http.MaxBytesReader(w, r.Body, 32*1024*1024*1024)
	req, err := http.NewRequestWithContext(ctx, "POST", "http://docker/"+e.apiVersion+"/images/load?quiet=0", body)
	if err != nil {
		fail(w, err)
		return
	}
	req.Header.Set("Content-Type", "application/x-tar")
	req.ContentLength = r.ContentLength
	response, err := e.streamingClient().Do(req)
	if err != nil {
		fail(w, err)
		return
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		fail(w, fmt.Errorf("镜像导入失败（HTTP %d），请检查归档格式、磁盘空间和权限", response.StatusCode))
		return
	}
	j := &dockerJob{Logs: []string{}}
	if err = dockerProgress(response.Body, j); err != nil {
		fail(w, err)
		return
	}
	send(w, map[string]any{"OK": true, "Logs": j.info().Logs})
}
