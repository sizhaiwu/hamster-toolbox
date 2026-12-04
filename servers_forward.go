package main

import (
	"context"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

type sshForwardSpec struct {
	ID, Kind, TargetHost, Listen string
	ListenPort, TargetPort       int
}
type sshForward struct {
	spec     sshForwardSpec
	listener net.Listener
	abort    func()
	mu       sync.Mutex
	conns    map[net.Conn]bool
	done     chan struct{}
	closed   bool
}

func (f *sshForward) close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return
	}
	f.closed = true
	close(f.done)
	// A remote listener waits for the server's cancel-tcpip-forward reply.
	// Bound that wait so an unresponsive peer cannot hang session cleanup.
	if f.abort != nil {
		timer := time.AfterFunc(15*time.Second, f.abort)
		defer timer.Stop()
	}
	f.listener.Close()
	for c := range f.conns {
		c.Close()
	}
}
func (t *sshTerminal) addForward(spec sshForwardSpec) (sshForwardSpec, error) {
	if spec.Kind != "local" && spec.Kind != "remote" || spec.ListenPort < 0 || spec.ListenPort > 65535 || spec.TargetPort < 1 || spec.TargetPort > 65535 || spec.TargetHost == "" || strings.ContainsAny(spec.TargetHost, "/\\ \x00\r\n") {
		return spec, errors.New("转发参数无效")
	}
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(spec.ListenPort))
	var l net.Listener
	var e error
	if spec.Kind == "local" {
		l, e = net.Listen("tcp", address)
	} else {
		timer := time.AfterFunc(15*time.Second, func() { t.close() })
		l, e = t.client.Listen("tcp", address)
		timer.Stop()
	}
	if e != nil {
		return spec, errors.New("无法开启转发端口，请检查端口占用及 SSH 转发权限")
	}
	spec.ID = randomID()
	spec.Listen = l.Addr().String()
	f := &sshForward{spec: spec, listener: l, done: make(chan struct{}), conns: map[net.Conn]bool{}}
	if spec.Kind == "remote" {
		f.abort = func() { t.client.Close() }
	}
	t.mu.Lock()
	if t.forwards == nil {
		t.forwards = map[string]*sshForward{}
	}
	if len(t.forwards) >= 32 {
		t.mu.Unlock()
		l.Close()
		return spec, errors.New("此连接的转发规则已满")
	}
	t.forwards[spec.ID] = f
	t.mu.Unlock()
	go func() {
		select {
		case <-t.done:
		case <-t.exited:
		case <-f.done:
			return
		}
		f.close()
	}()
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			f.mu.Lock()
			if f.closed || len(f.conns) >= 128 {
				f.mu.Unlock()
				c.Close()
				continue
			}
			f.conns[c] = true
			f.mu.Unlock()
			go func() {
				defer c.Close()
				defer func() { f.mu.Lock(); delete(f.conns, c); f.mu.Unlock() }()
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				target := net.JoinHostPort(spec.TargetHost, strconv.Itoa(spec.TargetPort))
				var out net.Conn
				var e error
				if spec.Kind == "local" {
					out, e = t.client.DialContext(ctx, "tcp", target)
				} else {
					out, e = (&net.Dialer{}).DialContext(ctx, "tcp", target)
				}
				if e != nil {
					return
				}
				defer out.Close()
				f.mu.Lock()
				if f.closed {
					f.mu.Unlock()
					return
				}
				f.conns[out] = true
				f.mu.Unlock()
				defer func() { f.mu.Lock(); delete(f.conns, out); f.mu.Unlock() }()
				done := make(chan struct{})
				go func() {
					io.Copy(out, c)
					if x, ok := out.(interface{ CloseWrite() error }); ok {
						x.CloseWrite()
					}
					close(done)
				}()
				io.Copy(c, out)
				c.Close()
				out.Close()
				<-done
			}()
		}
	}()
	return spec, nil
}
