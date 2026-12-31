package main

import (
	"net/http"
	"sync"
	"time"
)

// The inference slot alone cannot describe a whole-file job. Both players
// deliberately yield the slot between chunks. Native jobs can release their
// own references, while a crashed web renderer must expire automatically.
type captionActivity struct {
	mu      sync.Mutex
	held    bool
	native  int
	batches map[string]time.Time
}

const captionBatchTTL = 2 * time.Minute

func (a *captionActivity) begin() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.held {
		return false
	}
	a.native++
	return true
}

func (a *captionActivity) end() {
	a.mu.Lock()
	a.native--
	a.mu.Unlock()
}

func (a *captionActivity) resume() {
	a.mu.Lock()
	a.held = false
	a.mu.Unlock()
}

func (a *captionActivity) busy() bool { return !a.idle(false, nil) }

func (a *captionActivity) idle(commit bool, slot chan struct{}) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	// Inspect the slot under the native admission lock. An automatic
	// warm-up can hand off to that slot and finish its synchronous part.
	if a.held || a.native != 0 || len(slot) > 0 {
		return false
	}
	now := time.Now()
	for token, expires := range a.batches {
		if expires.After(now) {
			return false
		}
		delete(a.batches, token)
	}
	a.held = commit
	return true
}

func (a *captionActivity) startBatch() string {
	token := randomID()
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.held {
		return ""
	}
	if a.batches == nil {
		a.batches = make(map[string]time.Time)
	}
	a.batches[token] = time.Now().Add(captionBatchTTL)
	return token
}

func (a *captionActivity) touchBatch(token string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, ok := a.batches[token]; !ok {
		return false // A late segment or heartbeat cannot revive a cancelled job.
	}
	a.batches[token] = time.Now().Add(captionBatchTTL)
	return true
}

func (e *captionEngine) handleBatch(w http.ResponseWriter, r *http.Request, admin bool, action, token string) bool {
	if action != "batch-start" && action != "batch-ping" && action != "batch-end" && !(action == "segment" && token != "") {
		return false
	}
	if !admin {
		http.NotFound(w, r)
		return true
	}
	a := &e.activity
	switch action {
	case "batch-start":
		token = a.startBatch()
		if token == "" {
			http.Error(w, "工具箱即将退出", http.StatusServiceUnavailable)
			return true
		}
	case "batch-end":
		a.mu.Lock()
		delete(a.batches, token)
		a.mu.Unlock()
	default:
		if !a.touchBatch(token) {
			http.NotFound(w, r)
			return true
		}
		if action == "segment" {
			return false
		}
	}
	send(w, map[string]string{"Batch": token})
	return true
}

// Don't create the player, probe hardware or read preferences during exit.
func (s *server) existingCaptionEngine() *captionEngine {
	b := s.browser
	if b == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.native == nil {
		return nil
	}
	return b.native.captions
}

// The caller holds updateGate.mu. The installer may be doing disk IO while
// holding its mutex; never wait for it or acquire the inference slot here.
func (s *server) captionsIdle(commit bool) bool {
	e := s.existingCaptionEngine()
	if e == nil {
		return true
	}
	if !e.assets.mu.TryLock() {
		return false
	}
	running := e.assets.progress.Running
	e.assets.mu.Unlock()
	return !running && e.activity.idle(commit, e.slot)
}

// Ordinary exit still allows the existing explicit stop of LAN playback.
// Only upgrades require the full remote-session and transfer quiet period.
func (s *server) captionExitIdle(commit bool) bool {
	g := &s.updateGate
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.held || g.captionRequests != 0 || !s.captionsIdle(commit) {
		return false
	}
	if commit {
		g.held = true
	}
	return true
}
