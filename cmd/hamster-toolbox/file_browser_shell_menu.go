package main

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"sync"
	"time"
)

const shellMenuReadLimit = 12

// Reuse loaded extension DLLs only. Each call still creates and releases its
// own COM apartment and menu. A menu worker must never execute a command.
func serveShellMenus(input explorerShellInput, in *json.Decoder, out *json.Encoder, handle func(explorerShellInput, func()) (explorerShellResult, error)) {
	for n := 1; input.Action == "menu"; n++ {
		result, err := handle(input, nil)
		if err != nil {
			result.Error = err.Error()
		}
		if out.Encode(result) != nil || result.Error != "" || n == shellMenuReadLimit {
			return
		}
		input = explorerShellInput{}
		if in.Decode(&input) != nil {
			return
		}
	}
}

type shellMenuWorker struct {
	cmd   *exec.Cmd
	in    *json.Encoder
	out   *json.Decoder
	reads int
	timer *time.Timer
}

type shellMenuPool struct {
	mu   sync.Mutex
	idle *shellMenuWorker
	ttl  time.Duration
}

var shellMenuWorkers = shellMenuPool{ttl: 20 * time.Second}

func startShellMenuWorker(cmd *exec.Cmd) (*shellMenuWorker, error) {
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
	return &shellMenuWorker{cmd: cmd, in: json.NewEncoder(in), out: json.NewDecoder(out)}, nil
}

func (w *shellMenuWorker) stop() {
	_ = w.cmd.Process.Kill()
	_ = w.cmd.Wait()
}

func (p *shellMenuPool) take() *shellMenuWorker {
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

func (p *shellMenuPool) keep(w *shellMenuWorker) {
	p.mu.Lock()
	if p.idle != nil || w.reads >= shellMenuReadLimit {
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

func (p *shellMenuPool) read(ctx context.Context, fresh *exec.Cmd, paths []string) (explorerShellResult, error) {
	var empty explorerShellResult
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	w := p.take()
	for {
		if w == nil {
			var err error
			w, err = startShellMenuWorker(fresh)
			if err != nil {
				return empty, errShellRead
			}
		}
		var result explorerShellResult
		process := w.cmd.Process
		stop := context.AfterFunc(ctx, func() { _ = process.Kill() })
		err := w.in.Encode(explorerShellInput{Action: "menu", Paths: paths})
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
