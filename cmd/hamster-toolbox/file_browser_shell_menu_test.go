package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Run the actual read-only protocol against a fake handler. Never load a
// shell extension or invoke the user's installed programs in these tests.
func TestExplorerShellMenuHelper(t *testing.T) {
	if os.Getenv("HAMSTER_TEST_MENU_WORKER") != "1" {
		return
	}
	decoder := json.NewDecoder(os.Stdin)
	var first explorerShellInput
	if decoder.Decode(&first) != nil {
		os.Exit(2)
	}
	serveShellReads(first, decoder, json.NewEncoder(os.Stdout), func(input explorerShellInput, invoke func()) (explorerShellResult, error) {
		if input.Action != "menu" || invoke != nil {
			os.Exit(3)
		}
		path := input.Paths[0]
		switch path {
		case "block":
			time.Sleep(15 * time.Second)
		case "crash":
			os.Exit(4)
		case "error":
			return explorerShellResult{}, errors.New("fake menu error")
		}
		return explorerShellResult{Menu: []explorerShellItem{{Label: path + input.Key, Key: strconv.Itoa(os.Getpid())}}}, nil
	})
	os.Exit(0)
}

func fakeMenuCommand(t *testing.T) *exec.Cmd {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestExplorerShellMenuHelper$")
	cmd.Env = append(os.Environ(), "HAMSTER_TEST_MENU_WORKER=1")
	configureExplorerShell(cmd)
	return cmd
}

func TestExplorerShellMenuProtocol(t *testing.T) {
	in := json.NewDecoder(strings.NewReader(`{"Action":"open-shortcut"}`))
	serveShellReads(explorerShellInput{Action: "shortcut-icons"}, in, json.NewEncoder(io.Discard), func(input explorerShellInput, invoke func()) (explorerShellResult, error) {
		if input.Action != "shortcut-icons" {
			t.Fatal("read worker launched an application")
		}
		return explorerShellResult{}, nil
	})
	for _, next := range []string{"", `{"Action":"video-cover"}`, `{"Action":"invoke"}`, `{"Action":"bin-delete"}`, `{"Action":"drive-unlock"}`} {
		calls := 0
		in := json.NewDecoder(strings.NewReader(`{"Action":"menu"}` + next))
		serveShellReads(explorerShellInput{Action: "menu"}, in, json.NewEncoder(io.Discard),
			func(input explorerShellInput, invoke func()) (explorerShellResult, error) {
				calls++
				return explorerShellResult{}, nil
			})
		if calls != 2 {
			t.Fatalf("worker handled %d commands for two menu reads followed by %q", calls, next)
		}
	}
}

func TestExplorerShellMenuPool(t *testing.T) {
	p := &shellReadPool{ttl: time.Minute, action: "menu"}
	t.Cleanup(func() {
		if w := p.take(); w != nil {
			w.stop()
		}
	})
	read := func(path string) string {
		t.Helper()
		result, err := p.read(t.Context(), fakeMenuCommand(t), []string{path})
		if err != nil || len(result.Menu) != 1 || result.Menu[0].Label != path {
			t.Fatal("unexpected response", path, result, err)
		}
		return result.Menu[0].Key
	}
	pid := read("one")
	key := strings.Repeat("a", 64)
	branch, err := p.readBranch(t.Context(), fakeMenuCommand(t), []string{"branch", "two"}, key)
	if err != nil || len(branch.Menu) != 1 || branch.Menu[0].Key != pid || branch.Menu[0].Label != "branch"+key {
		t.Fatal("worker lost requested submenu", branch, err)
	}
	for n := 2; n < shellReadLimit; n++ {
		if read("two") != pid {
			t.Fatal("worker was not reused")
		}
	}
	if p.take() != nil {
		t.Fatal("worker retained past its request limit")
	}
	read("after limit")
	busy := p.take()
	read("concurrent")
	p.keep(busy)
	if busy.cmd.ProcessState == nil {
		t.Fatal("kept more than one idle worker")
	}
	dead := p.take()
	if err := dead.cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	p.keep(dead)
	read("recover from idle crash")
	for _, path := range []string{"error", "crash", "block"} {
		timeout := 5 * time.Second
		if path == "block" {
			timeout = 150 * time.Millisecond
		}
		ctx, cancel := context.WithTimeout(t.Context(), timeout)
		_, err := p.read(ctx, fakeMenuCommand(t), []string{path})
		cancel()
		if err == nil || path == "error" && err.Error() != "fake menu error" || path == "block" && !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("%s: %v", path, err)
		}
		if p.take() != nil {
			t.Fatalf("reused failed worker after %s", path)
		}
		read("recover after " + path)
	}
	p.ttl = 50 * time.Millisecond
	read("expire")
	deadline := time.Now().Add(3 * time.Second)
	for {
		p.mu.Lock()
		expired := p.idle == nil
		p.mu.Unlock()
		if expired {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("idle worker did not expire")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
