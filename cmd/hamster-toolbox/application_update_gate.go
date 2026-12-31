package main

import (
	"net/http"
	"strings"
	"sync"
	"time"
)

// Cover the complete request lifetime, including waits for a file lock, streaming
// responses, terminals and remote operations on the separate sharing listener.
type updateActivity struct {
	leaseMu         sync.Mutex
	lease           string
	mu              sync.Mutex
	active          int
	captionRequests int
	held            bool
	quietUntil      time.Time
	playback        map[string]time.Time
}

// Browser playback can continue from buffered bytes long after the last Range
// request. Only upgrades consult these leases. A normal manual exit can proceed.
func (g *updateActivity) playbackIdle(now time.Time) bool {
	for id, expires := range g.playback {
		if !expires.After(now) {
			delete(g.playback, id)
		}
	}
	return len(g.playback) == 0
}

func (g *updateActivity) trackPlayback(id string, end bool) (string, int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if end {
		delete(g.playback, id)
		return "", http.StatusNoContent
	}
	if g.held {
		return "", http.StatusServiceUnavailable
	}
	now := time.Now()
	g.playbackIdle(now)
	if id == "" {
		id = randomID()
		if g.playback == nil {
			g.playback = make(map[string]time.Time)
		}
	} else if _, ok := g.playback[id]; !ok {
		// A delayed heartbeat cannot revive a closed player.
		return "", http.StatusNotFound
	}
	g.playback[id] = now.Add(2 * time.Minute)
	return id, http.StatusOK
}

func (g *updateActivity) track(next http.Handler, remote bool) http.Handler {
	if g == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		// The local Explorer continuously long-polls for directory changes.
		// That passive watch ends with the window and must not veto its own exit.
		if !remote && (p == "/api/desktop-client" || p == "/api/application-update" || p == "/healthz" || p == "/files/api/directory-watch") {
			next.ServeHTTP(w, r)
			return
		}
		g.mu.Lock()
		if g.held {
			g.mu.Unlock()
			http.Error(w, "升级即将开始，请稍后重试", http.StatusServiceUnavailable)
			return
		}
		g.active++
		// An HTTP call can hand off to the background installer, an mpv
		// session or an automatic warm-up before it sends its response.
		captionRequest := p == "/api/captions" || p == "/files/api/captions" || p == "/files/api/native-player" || p == "/api/desktop-subtitles"
		if captionRequest {
			g.captionRequests++
		}
		g.mu.Unlock()
		defer func() {
			g.mu.Lock()
			g.active--
			if captionRequest {
				g.captionRequests--
			}
			// Chunked uploads and range playback are idle between HTTP requests.
			if strings.Contains(p, "upload") || r.Header.Get("Range") != "" || remote {
				g.quietUntil = time.Now().Add(time.Minute)
			}
			g.mu.Unlock()
		}()
		next.ServeHTTP(w, r)
	})
}
func (s *server) updateSessionsIdle() bool {
	s.serversMu.Lock()
	m := s.servers
	s.serversMu.Unlock()
	if m != nil {
		m.mu.Lock()
		busy := len(m.sessions) > 0 || len(m.jobs) > 0 || len(m.pending) > 0
		m.mu.Unlock()
		if busy {
			return false
		}
	}
	if b := s.browser; b != nil {
		b.mu.Lock()
		player := b.native
		b.mu.Unlock()
		if player != nil {
			player.mu.Lock()
			busy := len(player.sessions) > 0
			player.mu.Unlock()
			if busy {
				return false
			}
		}
	}
	return true
}

// Called under taskDispatchMu on commit. Do not wait for a task while holding
// the gate. The scheduler also runs independently of any HTTP request.
func (s *server) updateIdle(commit bool) bool {
	g := &s.updateGate
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	if g.held || g.active != 0 || now.Before(g.quietUntil) || !g.playbackIdle(now) || !s.updateSessionsIdle() {
		return false
	}
	m := s.scheduler
	if m != nil {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.closed || m.updateHold || len(m.active) > 0 || len(m.queue) > 0 {
			return false
		}
		for _, j := range m.store.Jobs {
			if j.Enabled && !j.Next.IsZero() && j.Next.Before(time.Now().Add(2*time.Minute)) {
				return false
			}
		}
	}
	// Recheck asynchronous work under the same lock as HTTP admission.
	// A request could have both started and returned since desktopCanExit.
	if !s.captionsIdle(commit) {
		return false
	}
	if commit {
		if m != nil {
			m.updateHold = true
		}
		g.held = true
	}
	return true
}
func (s *server) holdForUpdate() bool { return s.updateIdle(true) }
func (s *server) releaseUpdateHold() {
	g := &s.updateGate
	g.mu.Lock()
	defer g.mu.Unlock()
	if m := s.scheduler; m != nil {
		m.mu.Lock()
		m.updateHold = false
		m.mu.Unlock()
	}
	if e := s.existingCaptionEngine(); e != nil {
		e.activity.resume()
	}
	g.held = false
}
func (s *server) canUpdateNow() bool { return s.desktopCanExit() && s.updateIdle(false) }

// Reserve only after the renderer has saved its workspace. The process may
// crash or an editor may veto the close, so the lease must expire by itself.
func (s *server) reserveUpgrade() string {
	g := &s.updateGate
	g.leaseMu.Lock()
	defer g.leaseMu.Unlock()
	if g.lease != "" || !s.commitExit(true) {
		return ""
	}
	id := randomID()
	g.lease = id
	time.AfterFunc(20*time.Second, func() { s.finishReservation(id, false) })
	return id
}
func (s *server) finishReservation(id string, consume bool) bool {
	g := &s.updateGate
	g.leaseMu.Lock()
	defer g.leaseMu.Unlock()
	if id == "" || id != g.lease {
		return false
	}
	g.lease = ""
	if !consume {
		s.abortUpgrade()
	}
	return true
}

// Pin the verified build for the short interval between preflight and quit.
func (u *applicationUpdate) reserve(intent string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	state := u.state
	if !state.Ready || state.Busy || u.installing || u.reserved {
		return false
	}
	switch intent {
	case "scheduled":
		if !state.Scheduled || state.State != "ready" {
			return false
		}
	case "idle":
		if state.Mode != updateIdleMode || state.State != "ready" {
			return false
		}
	case "":
	default:
		return false
	}
	u.reserved = true
	return true
}
func (u *applicationUpdate) unreserve() {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.reserved = false
}
func (s *server) abortUpgrade() {
	s.mu.Lock()
	s.desktopClosing = false
	s.mu.Unlock()
	s.releaseUpdateHold()
	if u := s.applicationUpdates; u != nil {
		u.unreserve()
	}
}
