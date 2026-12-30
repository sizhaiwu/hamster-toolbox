package main

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"sync"
	"time"
)

const shellReadLimit = 12

// Reuse loaded extension DLLs only. Each call still creates and releases its
// own COM apartment. A read worker never changes roles or executes a command.
func serveShellReads(input explorerShellInput, in *json.Decoder, out *json.Encoder, handle func(explorerShellInput, func()) (explorerShellResult, error)) {
	action := input.Action
	if action != "menu" && action != "video-cover" && action != "shortcut-icons" {
		return
	}
	for n := 1; input.Action == action; n++ {
		result, err := handle(input, nil)
		if err != nil {
			result.Error = err.Error()
		}
		if out.Encode(result) != nil || result.Error != "" || n == shellReadLimit {
			return
		}
		input = explorerShellInput{}
		if in.Decode(&input) != nil {
			return
		}
	}
}

type shellReadWorker struct {
	cmd   *exec.Cmd
	in    *json.Encoder
	out   *json.Decoder
	reads int
	timer *time.Timer
}

type shellReadPool struct {
	mu     sync.Mutex
	idle   *shellReadWorker
	ttl    time.Duration
	action string
}

var shellMenuWorkers = shellReadPool{ttl: 20 * time.Second, action: "menu"}
var shortcutIconWorkers = shellReadPool{ttl: 10 * time.Second, action: "shortcut-icons"}

func startShellReadWorker(cmd *exec.Cmd) (*shellReadWorker, error) {
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &shellReadWorker{cmd: cmd, in: json.NewEncoder(in), out: json.NewDecoder(out)}, nil
}

func (w *shellReadWorker) stop() {
	_ = w.cmd.Process.Kill()
	_ = w.cmd.Wait()
}

func (p *shellReadPool) take() *shellReadWorker {
	p.mu.Lock()
	defer p.mu.Unlock()
	w := p.idle
	p.idle = nil
	// If Stop loses the race, the expiry callback owns the process.
	if w != nil && w.timer.Stop() {
		return w
	}
	return nil
}

func (p *shellReadPool) keep(w *shellReadWorker) {
	p.mu.Lock()
	if p.idle != nil || w.reads >= shellReadLimit {
		p.mu.Unlock()
		w.stop()
		return
	}
	p.idle = w
	w.timer = time.AfterFunc(p.ttl, func() {
		p.mu.Lock()
		if p.idle == w {
			p.idle = nil
		}
		p.mu.Unlock()
		w.stop()
	})
	p.mu.Unlock()
}

func (p *shellReadPool) read(ctx context.Context, fresh *exec.Cmd, paths []string) (explorerShellResult, error) {
	return p.readBranch(ctx, fresh, paths, "")
}

func (p *shellReadPool) readBranch(ctx context.Context, fresh *exec.Cmd, paths []string, key string) (explorerShellResult, error) {
	var empty explorerShellResult
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	w := p.take()
	for {
		if w == nil {
			var err error
			w, err = startShellReadWorker(fresh)
			if err != nil {
				return empty, errShellRead
			}
		}
		var result explorerShellResult
		process := w.cmd.Process
		stop := context.AfterFunc(ctx, func() { _ = process.Kill() })
		err := w.in.Encode(explorerShellInput{Action: p.action, Paths: paths, Key: key})
		if err == nil {
			err = w.out.Decode(&result)
		}
		if !stop() || ctx.Err() != nil {
			w.stop()
			return empty, ctx.Err()
		}
		if err == nil && result.Error == "" {
			w.reads++
			p.keep(w)
			return result, nil
		}
		w.stop()
		if err == nil {
			return result, errors.New(result.Error)
		}
		// An extension may have crashed while idle. Retry a read once in a
		// clean process, within the original request deadline.
		if w.reads == 0 {
			return empty, errShellRead
		}
		w = nil
	}
}
