package main

import (
	"bytes"
	"context"
	"image/jpeg"
	"strconv"
	"sync"
)

// Only these physical sizes can create cache entries. No size is the original
// 640 x 480 request, with its own key and orientation rules.
var browserThumbnailSides = [...]int{96, 128, 192, 256, 384, 512}

func browserThumbnailSide(raw string) int {
	n, err := strconv.Atoi(raw)
	if err == nil {
		for _, side := range browserThumbnailSides {
			if n == side {
				return n
			}
		}
	}
	return 0
}

func sizedThumbnailKey(base string, side int) string {
	if side == 0 {
		return base
	}
	return base + "\x00photo-" + strconv.Itoa(side)
}

// On zooming out, reuse the smallest sufficiently large thumbnail already
// in RAM. Never upscale a cached small tile when a larger one is requested.
func (state *browserMediaState) smallerThumbnail(base string, side int) []byte {
	for _, larger := range browserThumbnailSides {
		if larger <= side {
			continue
		}
		data, ok := state.thumbnails.get(sizedThumbnailKey(base, larger))
		if !ok {
			continue
		}
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width > larger || cfg.Height > larger {
			continue
		}
		if cfg.Width <= side && cfg.Height <= side {
			return data
		}
		if src, err := jpeg.Decode(bytes.NewReader(data)); err == nil {
			return renderBrowserThumbnailSize(src, side, side, 1)
		}
	}
	return nil
}

type browserThumbnailJob struct {
	done   chan struct{}
	cancel context.CancelFunc
	users  int
	data   []byte
}

type browserThumbnailJobs struct {
	mu   sync.Mutex
	jobs map[string]*browserThumbnailJob
}

// Each request must have opened and authorized its own source before joining.
// The producer owns its pinned file until work returns. If it scrolls away,
// another visible pane can still use the result. Cancel only the last reader.
func (q *browserThumbnailJobs) load(ctx context.Context, key string, work func(context.Context) []byte) []byte {
	if ctx.Err() != nil {
		return nil
	}
	q.mu.Lock()
	if job := q.jobs[key]; job != nil {
		job.users++
		q.mu.Unlock()
		select {
		case <-ctx.Done():
			q.leave(key, job)
			return nil
		case <-job.done:
			return job.data
		}
	}
	if q.jobs == nil {
		q.jobs = make(map[string]*browserThumbnailJob)
	}
	shared, cancel := context.WithCancel(context.WithoutCancel(ctx))
	job := &browserThumbnailJob{done: make(chan struct{}), cancel: cancel, users: 1}
	q.jobs[key] = job
	q.mu.Unlock()
	stop := context.AfterFunc(ctx, func() { q.leave(key, job) })
	defer func() {
		stop()
		cancel()
		q.mu.Lock()
		if q.jobs[key] == job {
			delete(q.jobs, key)
		}
		close(job.done)
		q.mu.Unlock()
	}()
	job.data = work(shared)
	return job.data
}

func (q *browserThumbnailJobs) leave(key string, job *browserThumbnailJob) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.jobs[key] == job {
		job.users--
		if job.users == 0 {
			delete(q.jobs, key)
			job.cancel()
		}
	}
}
