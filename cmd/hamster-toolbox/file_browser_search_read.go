package main

import (
	"context"
	"time"
)

// Share only the directory enumeration. Each consumer still applies its own
// visibility, matching, ranking and pagination rules.
type searchReadKey struct {
	path        string
	foldersOnly bool
	generation  uint64
}

type searchRead struct {
	key    searchReadKey
	done   chan struct{}
	dir    *searchDir
	err    error
	cancel context.CancelFunc
	users  int
	idle   *time.Timer
}

func (s *searchIndex) startRead(path string, foldersOnly bool) *searchRead {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := searchReadKey{path, foldersOnly, s.generation}
	if r := s.reads[key]; r != nil {
		r.users++
		if r.idle != nil {
			r.idle.Stop()
			r.idle = nil
		}
		return r
	}
	// Limit speculative I/O across all panes, including abandoned requests.
	if len(s.reads) >= 2 {
		return nil
	}
	if s.reads == nil {
		s.reads = make(map[searchReadKey]*searchRead)
	}
	ctx, cancel := context.WithCancel(context.Background())
	r := &searchRead{key: key, done: make(chan struct{}), users: 1, cancel: cancel}
	s.reads[key] = r
	go func() {
		defer cancel()
		r.dir, r.err = s.get(ctx, path, false, false, foldersOnly, true)
		s.mu.Lock()
		if s.reads[key] == r {
			delete(s.reads, key)
		}
		if r.idle != nil {
			r.idle.Stop()
		}
		close(r.done)
		s.mu.Unlock()
	}()
	return r
}

func (s *searchIndex) releaseRead(r *searchRead) {
	if r == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r.users--
	if r.users == 0 && s.reads[r.key] == r {
		// A replacement query normally arrives after a short typing debounce.
		// Never start more disk reads while waiting for it.
		r.idle = time.AfterFunc(750*time.Millisecond, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if r.users == 0 && s.reads[r.key] == r {
				delete(s.reads, r.key)
				r.cancel()
			}
		})
	}
}

func (s *searchIndex) awaitRead(ctx context.Context, r *searchRead) (*searchDir, error) {
	defer s.releaseRead(r)
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-r.done:
		s.mu.Lock()
		changed := r.key.generation != s.generation
		s.mu.Unlock()
		if changed {
			return s.get(ctx, r.key.path, false, false, r.key.foldersOnly, true)
		}
		return r.dir, r.err
	}
}
