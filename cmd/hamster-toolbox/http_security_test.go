package main

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadlines []time.Time
}

func (w *deadlineRecorder) SetReadDeadline(at time.Time) error {
	w.deadlines = append(w.deadlines, at)
	return nil
}

func TestLoginBodyDeadlinesAndOrigin(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	for _, path := range []string{"/api/login", "/admin/login"} {
		r := httptest.NewRequest("POST", "http://workspace.test"+path, strings.NewReader("{"))
		r.Header.Set("X-Hamster-Browser", "1")
		r.RemoteAddr = "192.168.10.12:1234"
		w := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
		b.remote(w, r)
		if len(w.deadlines) != 2 || time.Until(w.deadlines[0]) < 9*time.Second || !w.deadlines[1].IsZero() {
			t.Fatalf("%s did not set/reset bounded login read deadline: %v", path, w.deadlines)
		}
	}
	r := httptest.NewRequest("POST", "http://localhost/api/defaults", strings.NewReader("{}"))
	r.Header.Set("X-Toolbox-Token", s.token)
	r.Header.Set("Origin", "https://untrusted.example")
	w := httptest.NewRecorder()
	s.httpHandler().ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatal("cross-origin local owner request accepted", w.Code)
	}
	w = httptest.NewRecorder()
	(&server{}).guard(func(http.ResponseWriter, *http.Request) { t.Error("empty owner token authorized") })(w, httptest.NewRequest("POST", "http://localhost/api/defaults", nil))
	if w.Code != http.StatusForbidden {
		t.Fatal("empty owner credentials accepted")
	}
}

func TestSlowAuthenticationBodyIsReleased(t *testing.T) {
	// Real TCP proves the response-controller deadline bounds a truncated body,
	// rather than only checking a size limit or a mocked decoder.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer requestReadDeadline(w, r, 100*time.Millisecond)()
		if _, err := io.ReadAll(r.Body); err == nil {
			t.Error("unfinished body read unexpectedly completed")
		}
		http.Error(w, "request timed out", http.StatusRequestTimeout)
	}))
	defer srv.Close()
	conn, err := net.DialTimeout("tcp", srv.Listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	_, _ = io.WriteString(conn, "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{")
	response, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal("slow body did not receive a bounded response:", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusRequestTimeout {
		t.Fatal(response.StatusCode)
	}
}

func TestManagementHealthAndShutdown(t *testing.T) {
	if managementAddress(8790, false) != "127.0.0.1:8790" || managementAddress(8790, true) != "0.0.0.0:8790" || managementURL(8790, "fixture") != "http://127.0.0.1:8790/?session=fixture" {
		t.Fatal("unexpected management address")
	}
	srv := httptest.NewServer(http.HandlerFunc(serviceHealth))
	defer srv.Close()
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	if err := checkServiceHealth(port); err != nil {
		t.Fatal(err)
	}
	if checkServiceHealth(0) == nil {
		t.Fatal("invalid health port accepted")
	}
	w := httptest.NewRecorder()
	serviceHealth(w, httptest.NewRequest("POST", "http://localhost/healthz", nil))
	if w.Code != 405 {
		t.Fatal(w.Code)
	}
	s := &server{}
	slot := s.toolTask("video")
	ctx, cancel := context.WithCancel(context.Background())
	slot.cancel = cancel
	s.taskWait.Add(1)
	go func() { defer s.taskWait.Done(); <-ctx.Done() }()
	s.finishServiceShutdown()
	if ctx.Err() == nil {
		t.Fatal("shutdown left an active task uncancelled")
	}
}

func TestContainerDockerInstallIsDisabled(t *testing.T) {
	t.Setenv("HAMSTER_CONTAINER", "1")
	p := dockerSetupEnvironment("local", dockerHost{Kind: "local"})
	if p.CanInstall || p.CanStart || p.NeedsGroup || !strings.Contains(p.Notice, "容器") {
		t.Fatal("container offered host service setup", p)
	}
}
