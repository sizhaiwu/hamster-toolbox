package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestUpdateBufferedBrowserPlayback(t *testing.T) {
	s := &server{token: "owner", applicationUpdates: &applicationUpdate{}}
	h := s.updateGate.track(s.guard(s.api), false)
	post := func(id string, end bool, code int) string {
		t.Helper()
		action := "playback"
		if end {
			action = "playback-end"
		}
		body, _ := json.Marshal(map[string]string{"Action": action, "PlaybackID": id})
		r := httptest.NewRequest("POST", "/api/application-update", strings.NewReader(string(body)))
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("X-Toolbox-Token", s.token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: got %d, want %d: %s", action, w.Code, code, w.Body)
		}
		var v struct{ PlaybackID string }
		if code == 200 && (json.Unmarshal(w.Body.Bytes(), &v) != nil || v.PlaybackID == "") {
			t.Fatal("missing playback lease")
		}
		return v.PlaybackID
	}
	a, b := post("", false, 200), post("", false, 200)
	s.updateGate.quietUntil = time.Now().Add(-time.Minute)
	if a == b || !s.desktopCanExit() || s.canUpdateNow() || s.reserveUpgrade() != "" {
		t.Fatal("buffered playback should veto upgrades only")
	}
	post(a, true, 204)
	post(a, false, 404)
	s.updateGate.playback[b] = time.Now().Add(time.Second)
	if post(b, false, 200) != b || time.Until(s.updateGate.playback[b]) < time.Minute || s.canUpdateNow() {
		t.Fatal("second player should retain its own lease")
	}
	s.updateGate.playback[b] = time.Now().Add(-time.Second)
	if !s.canUpdateNow() || len(s.updateGate.playback) != 0 {
		t.Fatal("a crashed browser must not block updates forever")
	}
	post(b, false, 404)
	lease := s.reserveUpgrade()
	if lease == "" {
		t.Fatal("upgrade not admitted after expiry")
	}
	post("", false, 503)
	if !s.finishReservation(lease, false) {
		t.Fatal("failed to release upgrade")
	}
	post(post("", false, 200), true, 204)
	if !s.canUpdateNow() {
		t.Fatal("ending playback should release the hold immediately")
	}
	post("", false, 200)
	if !s.beginDesktopExit() {
		t.Fatal("browser playback must not veto a normal manual exit")
	}
}

func TestUpdateBrowserPlaybackRequiresOwner(t *testing.T) {
	s := &server{token: "owner", applicationUpdates: &applicationUpdate{}}
	for _, v := range []struct{ token, addr, origin string }{
		{"", "127.0.0.1:1", ""},
		{"owner", "192.0.2.1:1", ""},
		{"owner", "127.0.0.1:1", "https://other.example"},
	} {
		r := httptest.NewRequest("POST", "/api/application-update", strings.NewReader(`{"Action":"playback"}`))
		r.RemoteAddr = v.addr
		r.Header.Set("X-Toolbox-Token", v.token)
		r.Header.Set("Origin", v.origin)
		w := httptest.NewRecorder()
		s.guard(s.api).ServeHTTP(w, r)
		if w.Code != 403 || !s.canUpdateNow() {
			t.Fatal("accepted invalid playback request", v, w.Code)
		}
	}
}
