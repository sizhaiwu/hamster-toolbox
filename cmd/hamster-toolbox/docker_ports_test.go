package main

import (
	"context"
	"errors"
	"net"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

func TestDockerDaemonCanPublishPrivilegedUnixPorts(t *testing.T) {
	e := &dockerEngine{host: dockerHost{Kind: "local"}, portProbe: func(context.Context, string, string) error { return syscall.EACCES }}
	err := e.checkLocalPorts(context.Background(), []dockerPort{{HostIP: "127.0.0.1", HostPort: "80"}})
	if runtime.GOOS == "windows" && err == nil {
		t.Fatal("Windows access-denied ports require an actionable failure")
	}
	if runtime.GOOS != "windows" && err != nil {
		t.Fatal("Unix daemon permissions must not be inferred from desktop user privileges", err)
	}
}

func TestDockerLocalPortPreflight(t *testing.T) {
	ctx := context.Background()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	port := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
	e := &dockerEngine{host: dockerHost{Kind: "local"}}
	err = e.checkLocalPorts(ctx, []dockerPort{{HostIP: "127.0.0.1", HostPort: port, Protocol: "tcp"}})
	if err == nil || !strings.Contains(err.Error(), port) || !strings.Contains(err.Error(), "无法绑定") {
		t.Fatal("a non-Docker process holding a TCP port must be detected", err)
	}
	packet, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer packet.Close()
	udpPort := strconv.Itoa(packet.LocalAddr().(*net.UDPAddr).Port)
	if err := e.checkLocalPorts(ctx, []dockerPort{{HostIP: "127.0.0.1", HostPort: udpPort, Protocol: "udp"}}); err == nil {
		t.Fatal("UDP collision must be detected")
	}
	e.host.Kind = "ssh"
	if err := e.checkLocalPorts(ctx, []dockerPort{{HostPort: port}}); err != nil {
		t.Fatal("local port state must not block an SSH host", err)
	}
	blocked, cancel := context.WithCancel(ctx)
	cancel()
	e.host.Kind = "local"
	if err := e.checkLocalPorts(blocked, []dockerPort{{HostPort: port}}); !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation must be respected", err)
	}
}

func TestDockerAppPortFailureBeforePersist(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	e.portProbe = func(_ context.Context, protocol, address string) error {
		if strings.HasSuffix(address, ":6380") {
			return errors.New("reserved by operating system")
		}
		return nil
	}
	options := dockerDemoApp(t, "redis")
	options.Port = 6380
	for _, action := range []string{"app-preview", "app-install"} {
		w := dockerTestCall(t, s, dockerRequest{Action: action, HostID: "local", App: options, Confirm: "安装应用"})
		if w.Code == 200 || !strings.Contains(w.Body.String(), "6380") || !strings.Contains(w.Body.String(), "16380") {
			t.Fatal("reserved port must fail early with a tested alternative", w.Code, w.Body.String())
		}
	}
	m := s.dockerManager()
	if len(m.store.Projects) != 0 || len(m.jobs) != 0 {
		t.Fatal("port rejection must not persist an application or queue deployment")
	}
	if _, err := m.mutationJob("local", e, dockerRequest{Action: "create", Container: dockerContainerSpec{Name: "blocked-port", Image: "redis:alpine", Start: true, Ports: []dockerPort{{HostPort: "6380", ContainerPort: "6379"}}}}); err == nil {
		t.Fatal("start-on-create must use the same host-port guard")
	}
}

func TestDockerComposePortFailureGuidance(t *testing.T) {
	original := errors.New("exit status 1")
	if err := dockerComposeFailure(original, []string{"ports are not available: listen tcp4 127.0.0.1:6380: bind forbidden"}); !strings.Contains(err.Error(), "宿主机端口") || !errors.Is(err, original) {
		t.Fatal("failure requires actionable guidance while retaining the original error", err)
	}
	if err := dockerComposeFailure(original, []string{"network timeout"}); err != original {
		t.Fatal("unrelated failures must not be mislabeled as a port collision")
	}
}
