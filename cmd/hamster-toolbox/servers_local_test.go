package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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

func assertLocalTerminalDirectory(t *testing.T, actual, expected string) {
	t.Helper()
	actualInfo, actualErr := os.Stat(actual)
	expectedInfo, expectedErr := os.Stat(expected)
	if actualErr != nil || expectedErr != nil || !os.SameFile(actualInfo, expectedInfo) {
		t.Fatalf("terminal directory = %q, want %q", actual, expected)
	}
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
			directory := filepath.Join(t.TempDir(), "终端 测试")
			if e := os.Mkdir(directory, 0700); e != nil {
				t.Fatal(e)
			}
			if e := os.WriteFile(filepath.Join(directory, "terminal-cwd-check.txt"), nil, 0600); e != nil {
				t.Fatal(e)
			}
			session, e := m.connectLocal(context.Background(), "local-qa", option.ID, directory, 100, 30)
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
			assertLocalTerminalDirectory(t, info.Directory, directory)
			if _, e = m.terminal(session.id, "other-owner"); e == nil {
				t.Fatal("cross-owner access")
			}
			time.Sleep(800 * time.Millisecond)
			command := "test -f terminal-cwd-check.txt && printf 'LOCAL_%s\\n' 'QA_OK_中文'\r"
			if runtime.GOOS == "windows" {
				command = "if (Test-Path -LiteralPath terminal-cwd-check.txt) { Write-Output ('LOCAL_'+'QA_OK_中文') }\r"
				if option.ID == "cmd" {
					command = "set \"qa=LOCAL_\"\rif exist terminal-cwd-check.txt echo %qa%QA_OK_中文\r"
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

func TestLocalTerminalAPIDirectory(t *testing.T) {
	directory := t.TempDir()
	file := filepath.Join(directory, "file.txt")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	s := &server{token: "synthetic-local-shell-directory", dataDir: t.TempDir()}
	defer s.closeServers()
	for _, tc := range []struct {
		name, address, owner, directory string
		status                          int
	}{
		{"local", "127.0.0.1:1234", "", directory, http.StatusOK},
		{"relative", "127.0.0.1:1234", "", "relative", http.StatusBadRequest},
		{"file", "127.0.0.1:1234", "", file, http.StatusBadRequest},
		{"missing", "127.0.0.1:1234", "", filepath.Join(directory, "missing"), http.StatusBadRequest},
		{"remote-workspace", "127.0.0.1:1234", "remote-admin", directory, http.StatusForbidden},
		{"non-loopback", "192.0.2.1:1234", "", directory, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, _ := json.Marshal(sshRequest{Action: "local-connect", Path: tc.directory})
			r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/servers", bytes.NewReader(body))
			r.RemoteAddr = tc.address
			r.Header.Set("X-Toolbox-Token", s.token)
			if tc.owner != "" {
				r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, tc.owner))
			}
			w := httptest.NewRecorder()
			s.guard(s.api)(w, r)
			if w.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", w.Code, tc.status, w.Body)
			}
			if tc.status == http.StatusOK {
				var info sshSessionInfo
				if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || !info.Local || info.StreamURL == "" {
					t.Fatal(w.Body.String())
				}
				assertLocalTerminalDirectory(t, info.Directory, directory)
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
