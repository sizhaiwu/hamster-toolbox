package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	pty "github.com/aymanbagabas/go-pty"
)

type localShellOption struct {
	ID, Name string
}

// The API accepts an installed shell ID, never a caller-supplied executable or arguments.
func localTerminalShells() []localShellOption {
	candidates := []localShellOption{{"bash", "Bash"}, {"zsh", "Zsh"}, {"sh", "Shell"}}
	if runtime.GOOS == "darwin" {
		candidates[0], candidates[1] = candidates[1], candidates[0]
	}
	if runtime.GOOS == "windows" {
		candidates = []localShellOption{{"pwsh", "PowerShell 7"}, {"powershell", "Windows PowerShell"}, {"cmd", "命令提示符 CMD"}}
	}
	options := []localShellOption{}
	for _, option := range candidates {
		if _, e := exec.LookPath(option.ID); e == nil {
			options = append(options, option)
		}
	}
	return options
}

type localTerminalProcess struct {
	mu       sync.Mutex
	once     sync.Once
	closed   bool
	pty      pty.Pty
	cmd      *pty.Cmd
	shell    string
	stopTree func()
}

func (p *localTerminalProcess) close() {
	p.once.Do(func() {
		p.mu.Lock()
		p.closed = true
		if p.stopTree != nil {
			p.stopTree()
		}
		_ = p.pty.Close()
		p.mu.Unlock()
	})
}

func (t *sshTerminal) resize(cols, rows int) error {
	var e error
	if t.local != nil {
		p := t.local
		p.mu.Lock()
		if p.closed {
			e = errors.New("本机终端已结束")
		} else {
			e = p.pty.Resize(cols, rows)
		}
		p.mu.Unlock()
	} else {
		e = t.shell.WindowChange(rows, cols)
	}
	if e == nil {
		t.mu.Lock()
		t.cols, t.rows = cols, rows
		t.mu.Unlock()
	}
	return e
}

// Always drain ConPTY while closing it: ClosePseudoConsole can wait for the reader.
type localTerminalOutput struct{ terminal *sshTerminal }

func (w localTerminalOutput) Write(b []byte) (int, error) {
	_, _ = w.terminal.Write(b)
	return len(b), nil
}

func (m *serverManager) connectLocal(ctx context.Context, owner, shell, directory string, cols, rows int) (*sshTerminal, error) {
	select {
	case m.pending <- struct{}{}:
		defer func() { <-m.pending }()
	default:
		return nil, errors.New("正在建立其他连接，请稍后重试")
	}
	options := localTerminalShells()
	var selected localShellOption
	for _, option := range options {
		if shell == "" || shell == option.ID {
			selected = option
			break
		}
	}
	if selected.ID == "" {
		return nil, errors.New("所选本机 Shell 不可用，请刷新后重新选择")
	}
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	if directory != "" {
		var e error
		directory, e = browseLocalDirectory(directory)
		if e != nil {
			return nil, fmt.Errorf("无法打开终端目录：%w", e)
		}
		if selected.ID == "cmd" && strings.HasPrefix(directory, `\\`) {
			return nil, errors.New("CMD 无法直接在网络共享目录启动，请使用 PowerShell")
		}
	} else {
		directory, _ = os.UserHomeDir()
		if info, err := os.Stat(directory); err != nil || !info.IsDir() {
			directory, _ = os.Getwd()
		}
	}
	if cols < 20 || cols > 500 {
		cols = 100
	}
	if rows < 5 || rows > 200 {
		rows = 30
	}
	p, e := pty.New()
	if e != nil {
		return nil, fmt.Errorf("无法创建本机交互终端（Windows 需要 Windows 10 1809 或更新版本）：%w", e)
	}
	if e = p.Resize(cols, rows); e != nil {
		_ = p.Close()
		return nil, e
	}
	executable, e := exec.LookPath(selected.ID)
	if e != nil {
		_ = p.Close()
		return nil, errors.New("本机 Shell 已不可用")
	}
	args := []string{"-i"}
	if runtime.GOOS == "windows" {
		args = []string{"-NoLogo", "-NoProfile"}
		if selected.ID == "cmd" {
			args = []string{"/D"}
		}
	}
	cmd := p.Command(executable, args...)
	cmd.Dir = directory
	// Do not leak the toolbox API token or inherited terminal identity into the shell.
	for _, value := range os.Environ() {
		key := strings.ToUpper(strings.SplitN(value, "=", 2)[0])
		// PowerShell 5 and 7 must discover their own compatible standard modules,
		// rather than inheriting another host's bundled PSReadLine modules.
		if runtime.GOOS == "windows" && key == "PSMODULEPATH" {
			continue
		}
		if key != "TERM" && key != "COLORTERM" && key != "HAMSTER_TOOLBOX_TOKEN" {
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, "TERM=xterm-256color", "COLORTERM=truecolor")
	if e = cmd.Start(); e != nil {
		_ = p.Close()
		return nil, fmt.Errorf("无法启动本机 Shell：%w", e)
	}
	process := &localTerminalProcess{pty: p, cmd: cmd, shell: selected.ID}
	process.stopTree, e = localTerminalTree(cmd.Process)
	if e != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = p.Close()
		return nil, fmt.Errorf("无法管理本机终端进程：%w", e)
	}
	t := &sshTerminal{id: randomID(), owner: owner, local: process, stdin: p, name: "本机 · " + selected.Name, directory: cmd.Dir, cols: cols, rows: rows, started: time.Now(), changed: make(chan struct{}), done: make(chan struct{}), exited: make(chan struct{}), ops: make(chan struct{}, 4)}
	readDone := make(chan struct{})
	go func() { _, _ = io.Copy(localTerminalOutput{t}, p); close(readDone) }()
	go func() {
		err := cmd.Wait()
		process.close()
		<-readDone
		t.mu.Lock()
		t.ended = "本机 Shell 已退出"
		if err != nil {
			t.ended = "本机 Shell 已结束"
		}
		if t.log != nil {
			t.log.close()
		}
		t.mu.Unlock()
		close(t.exited)
	}()
	m.mu.Lock()
	if m.closed || len(m.sessions) >= 128 {
		m.mu.Unlock()
		t.close()
		return nil, errors.New("终端服务正在退出或会话过多")
	}
	m.sessions[t.id] = t
	m.mu.Unlock()
	go func() {
		<-t.done
		m.mu.Lock()
		if m.sessions[t.id] == t {
			delete(m.sessions, t.id)
		}
		m.mu.Unlock()
	}()
	if e = ctx.Err(); e != nil {
		m.drop(t)
		return nil, e
	}
	return t, nil
}
