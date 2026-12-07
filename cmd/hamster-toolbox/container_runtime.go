package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Stop new mutations first, then give accepted HTTP writes a bounded chance to
// finish. Shutdown does not wait for hijacked WebSockets; finishServiceShutdown
// closes those explicitly through the terminal managers.
func (s *server) drainHTTP(local *http.Server) {
	r := s.taskRoot()
	r.taskDispatchMu.Lock()
	r.stopping.Store(true)
	r.taskDispatchMu.Unlock()
	servers := []*http.Server{local}
	if r.browser != nil {
		r.browser.mu.Lock()
		shared := r.browser.server
		r.browser.mu.Unlock()
		if shared != nil && shared != local {
			servers = append(servers, shared)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var waiting sync.WaitGroup
	for _, server := range servers {
		if server == nil {
			continue
		}
		waiting.Add(1)
		go func() {
			defer waiting.Done()
			if err := server.Shutdown(ctx); err != nil {
				_ = server.Close()
			}
		}()
	}
	waiting.Wait()
}

func managementAddress(port int, container bool) string {
	host := "127.0.0.1"
	if container {
		host = "0.0.0.0"
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}

func managementURL(port int, token string) string {
	return "http://" + managementAddress(port, false) + "/?session=" + token
}

func serviceHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "GET required", http.StatusMethodNotAllowed)
		return
	}
	if r.Method == "GET" {
		_, _ = io.WriteString(w, "ok\n")
	}
}

func checkServiceHealth(port int) error {
	if port < 1 || port > 65535 {
		return errors.New("健康检查需要有效的固定端口")
	}
	// Never send an authentication token or consult HTTP proxy environment variables.
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	response, err := client.Get("http://" + managementAddress(port, false) + "/healthz")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 32))
	if err != nil || response.StatusCode != http.StatusOK || string(data) != "ok\n" {
		return fmt.Errorf("服务健康检查失败：HTTP %d", response.StatusCode)
	}
	return nil
}

// SIGTERM in a container must cancel subprocesses and finish task journals,
// just as an interactive exit does. The caller closes HTTP first.
func (s *server) finishServiceShutdown() {
	for _, slot := range s.taskSlots() {
		slot.mu.Lock()
		if slot.cancel != nil {
			slot.cancel()
		}
		slot.mu.Unlock()
	}
	if s.browser != nil {
		if s.browser.workspace != nil {
			s.browser.workspace.revokeAll()
		}
		s.browser.mu.Lock()
		shared := s.browser.server
		s.browser.mu.Unlock()
		if shared != nil {
			_ = shared.Close()
		}
	}
	s.closeServers()
	if s.scheduler != nil {
		s.scheduler.stop()
	}
	s.taskWait.Wait()
	s.notesInitMu.Lock()
	notes := s.notes
	s.notesInitMu.Unlock()
	if notes != nil {
		notes.mu.Lock()
		notes.lock() // Flush a pending encrypted backup and clear session keys.
		notes.mu.Unlock()
	}
	if s.browser != nil {
		s.browser.operations.Lock()
		s.browser.operations.Unlock()
	}
}
