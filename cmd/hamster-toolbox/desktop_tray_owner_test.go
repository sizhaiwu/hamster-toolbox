package main

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDesktopTrayOwnership(t *testing.T) {
	var owner desktopTrayOwnership
	defer owner.close()
	now := time.Now()
	a, b := strings.Repeat("a", 48), strings.Repeat("b", 48)
	wake := make(chan struct{}, 8)
	owner.bind(func() { wake <- struct{}{} })
	if owner.active(now) || owner.claim("invalid", now) == nil {
		t.Fatal("invalid ownership accepted")
	}
	if err := owner.claim(a, now); err != nil || !owner.active(now) {
		t.Fatal("desktop did not claim native tray", err)
	}
	if owner.claim(b, now) == nil {
		t.Fatal("second client replaced active owner")
	}
	owner.release(b)
	if !owner.active(now) {
		t.Fatal("stale release restored duplicate native icon")
	}
	if err := owner.claim(a, now.Add(3*time.Second)); err != nil || !owner.active(now.Add(desktopTrayLeaseTime+time.Second)) {
		t.Fatal("heartbeat did not extend ownership", err)
	}
	if owner.active(now.Add(2 * desktopTrayLeaseTime)) {
		t.Fatal("crashed client kept native tray hidden")
	}
	if err := owner.claim(b, now.Add(2*desktopTrayLeaseTime)); err != nil {
		t.Fatal("expired owner blocked replacement", err)
	}
	owner.release(a)
	if !owner.active(now.Add(2 * desktopTrayLeaseTime)) {
		t.Fatal("old client released new owner's icon")
	}
	owner.release(b)
	if owner.active(now.Add(2 * desktopTrayLeaseTime)) {
		t.Fatal("explicit release failed")
	}
	if len(wake) != 4 {
		t.Fatalf("native icon not notified of ownership changes: %d", len(wake))
	}
}

func TestDesktopTrayOwnershipExpiryWake(t *testing.T) {
	var owner desktopTrayOwnership
	defer owner.close()
	if err := owner.claim(strings.Repeat("a", 48), time.Now()); err != nil {
		t.Fatal(err)
	}
	wake := make(chan struct{}, 1)
	owner.bind(func() {
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	owner.mu.Lock()
	owner.expires = time.Now().Add(-time.Second)
	owner.timer.Reset(time.Millisecond)
	owner.mu.Unlock()
	select {
	case <-wake:
		if owner.active(time.Now()) {
			t.Fatal("expired owner is still active")
		}
	case <-time.After(time.Second):
		t.Fatal("native tray was not woken after desktop crash")
	}
}

func TestDesktopTrayOwnershipAPI(t *testing.T) {
	s := &server{desktopTray: true}
	defer s.desktopTrayOwner.close()
	id := strings.Repeat("c", 48)
	call := func(action, client, remote string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/desktop-client", strings.NewReader(`{"Action":"`+action+`","ClientID":"`+client+`"}`))
		r.RemoteAddr = remote
		w := httptest.NewRecorder()
		s.desktopClientAPI(w, r)
		return w
	}
	if call("tray-claim", id, "192.168.1.5:2345").Code != 403 || s.desktopTrayOwner.active(time.Now()) {
		t.Fatal("remote request can hide native tray")
	}
	if w := call("tray-claim", id, "127.0.0.1:2345"); w.Code != 200 || !strings.Contains(w.Body.String(), `"Owned":true`) {
		t.Fatal(w.Code, w.Body.String())
	}
	call("tray-release", strings.Repeat("d", 48), "127.0.0.1:2345")
	if !s.desktopTrayOwner.active(time.Now()) {
		t.Fatal("wrong client released tray")
	}
	call("tray-release", id, "127.0.0.1:2345")
	if s.desktopTrayOwner.active(time.Now()) {
		t.Fatal("release did not restore tray")
	}
	s.desktopTray = false
	if call("tray-claim", id, "127.0.0.1:2345").Code == 200 {
		t.Fatal("console backend accepted native tray claim")
	}
}
