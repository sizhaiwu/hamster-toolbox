package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestSSHDetachedOutputIsBounded(t *testing.T) {
	terminal := &sshTerminal{done: make(chan struct{}), changed: make(chan struct{})}
	done := make(chan struct{})
	go func() { defer close(done); terminal.Write(bytes.Repeat([]byte("x"), sshOutputLimit*2)) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("a detached viewer blocked the remote command")
	}
	if terminal.historyBytes > sshOutputLimit || len(terminal.history) > 4096 {
		t.Fatal("unbounded detached history")
	}
	frames, _, truncated, _ := terminal.output(0)
	if !truncated || len(frames) == 0 {
		t.Fatal("missing bounded replay")
	}
	for i := 0; i < 10000; i++ {
		terminal.Write([]byte("a"))
	}
	if len(terminal.history) > 4096 {
		t.Fatal("small output chunks retained unbounded metadata")
	}
}

func TestSSHMultipleViewsAndPageRecovery(t *testing.T) {
	p, _ := sshFixture(t)
	owner := &server{dataDir: t.TempDir(), token: randomID()}
	defer owner.closeServers()
	m := owner.serverManager()
	terminal, e := m.connect(context.Background(), "local", p, 80, 24)
	if e != nil {
		t.Fatal(e)
	}
	server := httptest.NewServer(owner.httpHandler())
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	open := func() *websocket.Conn {
		t.Helper()
		c, _, e := websocket.Dial(ctx, server.URL+m.socketTicket(terminal), nil)
		if e != nil {
			t.Fatal(e)
		}
		return c
	}
	read := func(c *websocket.Conn) []byte {
		t.Helper()
		kind, data, e := c.Read(ctx)
		if e != nil || kind != websocket.MessageBinary {
			t.Fatal("view output", kind, e, string(data))
		}
		c.Write(ctx, websocket.MessageText, []byte(`{"Action":"ack"}`))
		return data
	}
	first, second := open(), open()
	defer first.CloseNow()
	defer second.CloseNow()
	a, b := read(first), read(second)
	if !bytes.Equal(a, b) {
		t.Fatal("two views did not replay the same shell")
	}
	payload, _ := json.Marshal(sshRequest{Action: "input", Data: "same shell 中文\r"})
	if e = first.Write(ctx, websocket.MessageText, payload); e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(read(first), read(second)) {
		t.Fatal("viewers split rather than shared terminal output")
	}
	first.CloseNow()
	second.CloseNow()
	time.Sleep(20 * time.Millisecond)
	w := sshAPICall(t, owner, "local", sshRequest{Action: "input", ID: terminal.id, Data: "while away\r"})
	if w.Code != 200 {
		t.Fatal("SSH did not survive navigation", w.Body.String())
	}
	list := sshAPICall(t, owner, "local", sshRequest{Action: "sessions"})
	var sessions []sshSessionInfo
	json.Unmarshal(list.Body.Bytes(), &sessions)
	if len(sessions) != 1 || sessions[0].ID != terminal.id {
		t.Fatal("a return to the manager must reuse the existing SSH session")
	}
	attached := sshAPICall(t, owner, "local", sshRequest{Action: "attach", ID: terminal.id})
	var info sshSessionInfo
	json.Unmarshal(attached.Body.Bytes(), &info)
	reopened, _, e := websocket.Dial(ctx, server.URL+info.StreamURL, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer reopened.CloseNow()
	var replay []byte
	for !bytes.Contains(replay, []byte("while away\r")) {
		replay = append(replay, read(reopened)...)
	}
	if !bytes.Contains(replay, []byte("same shell 中文")) {
		t.Fatal("previous output lost on return")
	}
	// Multiple readers and a writer may race with a toolbar/page being closed.
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				terminal.output(0)
				terminal.info()
			}
		}()
	}
	for i := 0; i < 100; i++ {
		terminal.Write([]byte("bounded output\n"))
	}
	wg.Wait()
	m.closeOwner("local")
	select {
	case <-terminal.done:
	case <-time.After(time.Second):
		t.Fatal("explicit owner shutdown failed")
	}
}
