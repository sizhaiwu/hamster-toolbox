package main

import (
	"context"
	"os"
	"strconv"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Keep hover decodes independent of the player, including when multiple
// native windows are open. Only the monitor goroutine submits requests.
var nativeHoverSlots = make(chan struct{}, 2)

type nativeHoverRequest struct {
	Seq, MS, W, H int
}

type nativeHoverJob struct {
	nativeHoverRequest
	ctx context.Context
}

type nativeHover struct {
	parent context.Context
	ctx    context.Context
	cancel context.CancelFunc
	queue  chan nativeHoverJob
	done   chan struct{}
}

func (p *nativeHover) offer(r nativeHoverRequest) {
	if r.Seq <= 0 {
		if p.cancel != nil {
			p.cancel()
			p.cancel = nil
		}
		return
	}
	if p.cancel == nil {
		p.ctx, p.cancel = context.WithCancel(p.parent)
	}
	// Discard any pending position instead of backpressuring the IPC reader.
	select {
	case <-p.queue:
	default:
	}
	p.queue <- nativeHoverJob{r, p.ctx}
}

func (p *nativeHover) close() {
	p.offer(nativeHoverRequest{})
	close(p.queue)
	<-p.done
}

func (s *nativePlayback) startHover(parent context.Context) *nativeHover {
	p := &nativeHover{parent: parent, queue: make(chan nativeHoverJob, 1), done: make(chan struct{})}
	go func() {
		defer close(p.done)
		// Files live only in this player's private controller directory.
		// Cap the cache at 12 frames (at most 4.22 MiB even at high DPI).
		type frameKey struct{ ms, w, h int }
		cache := make(map[frameKey]string)
		var order []frameKey
		defer func() {
			for _, name := range cache {
				_ = os.Remove(name)
			}
		}()
		for job := range p.queue {
			if job.ctx.Err() != nil {
				continue
			}
			key := frameKey{job.MS, job.W, job.H}
			name := cache[key]
			if name == "" {
				name = s.extractHover(job)
				if name != "" {
					if len(order) == 12 {
						_ = os.Remove(cache[order[0]])
						delete(cache, order[0])
						order = order[1:]
					}
					cache[key] = name
					order = append(order, key)
				}
			}
			if job.ctx.Err() == nil {
				// An empty filename lets the controller keep just the time hint.
				_ = s.send([]any{"script-message", "hamster-preview-frame", strconv.Itoa(job.Seq), name})
			}
		}
	}()
	return p
}

func (s *nativePlayback) extractHover(job nativeHoverJob) string {
	ctx, cancel := context.WithTimeout(job.ctx, 3*time.Second)
	defer cancel()
	select {
	case nativeHoverSlots <- struct{}{}:
		defer func() { <-nativeHoverSlots }()
	case <-ctx.Done():
		return ""
	}
	input, err := toolbox.BrowseOpen(s.view.Path)
	if err != nil {
		return ""
	}
	defer input.Close()
	pixels, err := toolbox.BrowserSeekPreview(ctx, input, job.MS, job.W, job.H)
	if err != nil || ctx.Err() != nil {
		return ""
	}
	f, err := os.CreateTemp(s.tempDir, "seek-*.bgra")
	if err != nil {
		return ""
	}
	_, err = f.Write(pixels)
	if closeErr := f.Close(); err != nil || closeErr != nil {
		_ = os.Remove(f.Name())
		return ""
	}
	return f.Name()
}
