package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// A crashed window must never leave system audio running. Only the main
// desktop process gets the stream ID. Web pages can enumerate devices but
// cannot start a stream or retrieve any of its transcript.
const desktopCaptionLease = 6 * time.Second

type desktopSubtitleCommand struct {
	Action, ID, DeviceID string
}

type desktopSubtitleState struct {
	ID, DeviceID, Status, Error string
	Main, Secondary             string
	Running                     bool
	View                        captionView
	UILanguage                  nativeLanguage
}

type desktopSubtitles struct {
	mu             sync.Mutex
	state          desktopSubtitleState
	cancel         context.CancelFunc
	epoch          uint64
	lease          *time.Timer
	until, clearAt time.Time
}

func (s *server) desktopSubtitlesAPI(w http.ResponseWriter, r *http.Request) {
	if s.browser == nil || !explorerLocationsAllowed(r, true) {
		http.NotFound(w, r)
		return
	}
	var cmd desktopSubtitleCommand
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	if d.Decode(&cmd) != nil || d.Decode(new(any)) != io.EOF || len(cmd.DeviceID) > 1024 || strings.ContainsRune(cmd.DeviceID, 0) {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if cmd.Action != "devices" && (r.Header.Get("X-Hamster-Desktop") != "subtitles" ||
		r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" || r.Header.Get("Referer") != "") {
		http.Error(w, "desktop only", http.StatusForbidden)
		return
	}
	e := s.browser.nativePlayer().captions
	if cmd.Action == "devices" {
		devices, err := desktopAudioDevices()
		if devices == nil {
			devices = []desktopAudioDevice{}
		}
		e.desktop.mu.Lock()
		state := e.desktop.state
		e.desktop.mu.Unlock()
		send(w, map[string]any{"Devices": devices, "Ready": e.ready(e.config()), "Running": state.Running, "DeviceID": state.DeviceID, "Unavailable": err != nil})
		return
	}
	state := e.desktop.control(e, cmd, captureDesktopAudio)
	state.UILanguage = s.nativeLocale()
	send(w, state)
}

type desktopCapture func(context.Context, string, func([]byte)) error

func (d *desktopSubtitles) control(e *captionEngine, cmd desktopSubtitleCommand, capture desktopCapture) desktopSubtitleState {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	if d.state.Running && !now.Before(d.until) {
		d.close(e, "expired")
	}
	failed := func(code string) desktopSubtitleState {
		return desktopSubtitleState{Status: "error", Error: code}
	}
	o := e.config()
	if cmd.Action == "start" {
		if d.state.Running || !e.assets.mu.TryLock() {
			return failed("busy")
		}
		defer e.assets.mu.Unlock()
		if e.assets.progress.Running {
			return failed("busy")
		}
		if !e.ready(o) {
			return failed("models")
		}
		if !e.activity.begin() {
			return failed("busy")
		}
		d.state = desktopSubtitleState{ID: randomID(), DeviceID: cmd.DeviceID, Running: true, View: o.captionView}
		d.start(e, capture)
		d.until = now.Add(desktopCaptionLease)
		id := d.state.ID
		d.lease = time.AfterFunc(desktopCaptionLease, func() { d.expire(e, id) })
		return d.state
	}
	if cmd.ID == "" || cmd.ID != d.state.ID {
		return failed("expired")
	}
	if !d.state.Running {
		return d.state
	}
	switch cmd.Action {
	case "poll":
		d.until = now.Add(desktopCaptionLease)
		d.state.View = o.captionView
		if !now.Before(d.clearAt) {
			d.state.Main, d.state.Secondary = "", ""
		}
	case "pause":
		d.stopCapture()
		d.state.Status = "paused"
	case "resume":
		if d.state.Status == "paused" {
			d.start(e, capture)
		}
	case "stop":
		d.close(e, "")
	default:
		return failed("expired")
	}
	return d.state
}

func (d *desktopSubtitles) expire(e *captionEngine, id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.state.Running || d.state.ID != id {
		return
	}
	if left := time.Until(d.until); left > 0 {
		d.lease.Reset(left)
	} else {
		d.close(e, "expired")
	}
}

// Caller holds d.mu. Invalidate old callbacks even across a rapid pause/resume.
func (d *desktopSubtitles) stopCapture() {
	d.epoch++
	if d.cancel != nil {
		d.cancel()
		d.cancel = nil
	}
	d.state.Main, d.state.Secondary = "", ""
}

func (d *desktopSubtitles) close(e *captionEngine, code string) {
	d.stopCapture()
	d.lease.Stop()
	d.state = desktopSubtitleState{ID: d.state.ID, Status: "stopped", Error: code}
	if code != "" {
		d.state.Status = "error"
	}
	e.activity.end()
}

// A warm model can finish two buffered utterances between window polls.
// Keep short adjacent lines together instead of hiding the first one.
func (d *desktopSubtitles) show(now time.Time, main, secondary string) {
	if d.state.Main != "" && now.Before(d.clearAt.Add(400*time.Millisecond-desktopTextLifetime)) &&
		(d.state.Secondary == "") == (secondary == "") && len([]rune(d.state.Main+main)) <= 64 &&
		len([]rune(d.state.Secondary+secondary)) <= 80 {
		main = d.state.Main + " " + main
		if secondary != "" {
			secondary = d.state.Secondary + " " + secondary
		}
	}
	d.state.Main, d.state.Secondary = main, secondary
	d.clearAt = now.Add(desktopTextLifetime)
}

func (d *desktopSubtitles) start(e *captionEngine, capture desktopCapture) {
	ctx, cancel := context.WithCancel(context.Background())
	d.cancel = cancel
	d.state.Status = "loading"
	epoch, device := d.epoch, d.state.DeviceID
	update := func(status, main, secondary string) {
		d.mu.Lock()
		defer d.mu.Unlock()
		if d.epoch != epoch {
			return
		}
		if status == "device" || status == "recognition" || status == "models" {
			d.close(e, status)
			return
		}
		d.state.Status = status
		if main != "" {
			d.show(time.Now(), main, secondary)
		}
	}
	chunks := make(chan desktopUtterance, 2)
	go func() {
		var stream desktopSpeechBuffer
		_ = capture(ctx, device, func(pcm []byte) {
			if ctx.Err() == nil {
				stream.write(pcm, chunks)
			}
		})
		if ctx.Err() == nil {
			update("device", "", "")
		}
	}()
	go e.transcribeDesktop(ctx, chunks, update)
}
