package main

import (
	"context"
	"encoding/json"
	"net/http"
	"runtime"
	"strings"
	"testing"
	"time"
)

func localTerminalWait(t *testing.T, terminal *sshTerminal, expected string) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	answered := false
	for time.Now().Before(deadline) {
		terminal.mu.Lock()
		var output strings.Builder
		for _, frame := range terminal.history {
			output.Write(frame.data)
		}
		terminal.mu.Unlock()
		if strings.Contains(output.String(), expected) {
			return
		}
		if !answered && strings.Contains(output.String(), "\x1b[6n") {
			_, _ = terminal.stdin.Write([]byte("\x1b[1;1R"))
			answered = true
		}
		time.Sleep(20 * time.Millisecond)
	}
	terminal.mu.Lock()
	var diagnostic strings.Builder
	for _, frame := range terminal.history {
		diagnostic.Write(frame.data)
	}
	terminal.mu.Unlock()
	t.Fatalf("local %s did not produce %q; output %q", terminal.local.shell, expected, diagnostic.String())
}

// Real, isolated PTYs, running only harmless output/exit commands. No SSH server
// or Docker is needed. These sessions use the testing account and are closed.
func TestLocalTerminalShellsAndLifecycle(t *testing.T) {
	options := localTerminalShells()
	if len(options) == 0 {
		t.Skip("no interactive shell installed")
	}
	for _, option := range options {
		t.Run(option.ID, func(t *testing.T) {
			m := newServerManager(t.TempDir())
			defer m.closeOwner("")
			session, e := m.connectLocal(context.Background(), "local-qa", option.ID, 100, 30)
			if e != nil {
				t.Fatal(e)
			}
			defer m.drop(session)
			if e = session.resize(120, 40); e != nil {
				t.Fatal(e)
			}
			info := session.info()
			if !info.Local || info.Shell != option.ID || info.Cols != 120 || info.Rows != 40 {
				t.Fatal(info)
			}
			if _, e = m.terminal(session.id, "other-owner"); e == nil {
				t.Fatal("cross-owner access")
			}
			time.Sleep(800 * time.Millisecond)
			command := "printf 'LOCAL_%s\\n' 'QA_OK_中文'\r"
			if runtime.GOOS == "windows" {
				command = "Write-Output ('LOCAL_'+'QA_OK_中文')\r"
				if option.ID == "cmd" {
					command = "set \"qa=LOCAL_\"\recho %qa%QA_OK_中文\r"
				}
			}
			if _, e = session.stdin.Write([]byte(command)); e != nil {
				t.Fatal(e)
			}
			localTerminalWait(t, session, "LOCAL_QA_OK_中文")
			if _, e = session.stdin.Write([]byte("exit\r")); e != nil {
				t.Fatal(e)
			}
			select {
			case <-session.exited:
			case <-time.After(10 * time.Second):
				t.Fatal("shell did not exit / PTY close blocked")
			}
			if !session.info().Ended {
				t.Fatal("missing ended state")
			}
			if _, e = m.terminal(session.id, "local-qa"); e != nil {
				t.Fatal("ended history should remain attachable")
			}
		})
	}
}

func TestLocalTerminalAPIAndOwnerCleanup(t *testing.T) {
	s := &server{token: "synthetic-local-shell-owner", dataDir: t.TempDir()}
	defer s.closeServers()
	w := sshAPICall(t, s, "local-qa", sshRequest{Action: "local-connect", Shell: "arbitrary.exe -command injected"})
	if w.Code == http.StatusOK {
		t.Fatal("accepted caller-supplied executable")
	}
	w = sshAPICall(t, s, "local-qa", sshRequest{Action: "local-connect", Cols: 100, Rows: 30})
	if w.Code != http.StatusOK {
		t.Fatal(w.Body.String())
	}
	var info sshSessionInfo
	if e := json.Unmarshal(w.Body.Bytes(), &info); e != nil || !info.Local || info.StreamURL == "" {
		t.Fatal(w.Body.String())
	}
	m := s.serverManager()
	terminal, e := m.terminal(info.ID, "local-qa")
	if e != nil {
		t.Fatal(e)
	}
	for _, action := range []string{"files", "download", "forward-add", "forward-list"} {
		w = sshAPICall(t, s, "local-qa", sshRequest{Action: action, ID: info.ID, Path: "/"})
		if w.Code == http.StatusOK {
			t.Fatalf("local terminal accepted SSH-only action %s", action)
		}
	}
	w = sshAPICall(t, s, "local-qa", sshRequest{Action: "attach", ID: info.ID})
	if w.Code != http.StatusOK {
		t.Fatal("persistent attach", w.Body.String())
	}
	w = sshAPICall(t, s, "another-admin", sshRequest{Action: "attach", ID: info.ID})
	if w.Code == http.StatusOK {
		t.Fatal("other admin attached")
	}
	m.closeOwner("local-qa")
	select {
	case <-terminal.exited:
	case <-time.After(10 * time.Second):
		t.Fatal("owner cleanup did not stop shell")
	}
	if _, e = m.terminal(info.ID, "local-qa"); e == nil {
		t.Fatal("session not removed")
	}
}
