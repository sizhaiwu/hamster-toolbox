package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
)

func TestApplicationUpdateRequiresMatchingSignedInstaller(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	payload := "synthetic installer fixture"
	digest := sha256.Sum256([]byte(payload))
	m := appupdate.Manifest{Schema: 1, Version: "0.3.1", Platform: appupdate.Platform, Asset: "hamster-toolbox-0.3.1-windows-x64-20261211-120000-setup.exe", Size: int64(len(payload)), SHA256: hex.EncodeToString(digest[:])}
	raw, _ := json.Marshal(m)
	signed := base64.StdEncoding.EncodeToString(ed25519.Sign(key, raw))
	for _, test := range []struct {
		name, signature, installer string
		want                       string
	}{
		{"verified", signed, payload, ""},
		{"wrong signer", base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)), payload, "签名"},
		{"corrupt installer", signed, payload + "x", "SHA-256"},
		{"mirror stale signature", signed, payload, ""},
		{"mirror and origin wrong signer", base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)), payload, "签名"},
	} {
		t.Run(test.name, func(t *testing.T) {
			installerCalls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch filepath.Base(r.URL.Path) {
				case appupdate.ManifestName(m.Version):
					w.Write(raw)
				case appupdate.ManifestName(m.Version) + ".sig":
					w.Write([]byte(test.signature))
				case m.Asset:
					installerCalls++
					w.Write([]byte(test.installer))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			u := applicationUpdate{directory: t.TempDir(), current: "0.3.0", client: srv.Client(), assetBase: srv.URL, key: pub}
			u.state.Supported = true
			if strings.HasPrefix(test.name, "mirror") {
				mirror := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch filepath.Base(r.URL.Path) {
					case appupdate.ManifestName(m.Version):
						w.Write(raw)
					case appupdate.ManifestName(m.Version) + ".sig":
						w.Write([]byte(base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize))))
					default:
						http.NotFound(w, r)
					}
				}))
				defer mirror.Close()
				u.client, u.state.Route = mirror.Client(), mirror.URL
			}
			checked := versionUpdate{Available: true, Latest: "v0.3.1"}
			if test.want == "" {
				u.state.Mode = updateNotify
				err := u.checkRelease(context.Background(), checked, false, true)
				if err != nil || u.state.State != "available" || u.state.Ready || installerCalls != 0 {
					t.Fatal(err, u.state)
				}
			}
			u.state.Mode = updateDownload
			u.state.AllowMetered = true // Keep test results independent of the host's network cost.
			err := u.checkRelease(context.Background(), checked, false, true)
			if u.state.Route != "" && !u.snapshot().Fallback {
				t.Fatal("invalid mirror signature did not cause a fresh check against the origin")
			}
			if test.want != "" {
				if err == nil || !strings.Contains(err.Error(), test.want) || u.state.Ready {
					t.Fatal(err, u.state)
				}
				if test.want == "签名" && installerCalls != 0 {
					t.Fatal("unsigned installer downloaded")
				}
				if _, err := os.Stat(filepath.Join(u.directory, updatePreparedName)); !os.IsNotExist(err) {
					t.Fatal("invalid package marked ready", err)
				}
				return
			}
			if err != nil || !u.state.Ready || u.state.Received != m.Size || installerCalls != 1 {
				t.Fatal(err, u.state)
			}
			got, err := u.readPrepared()
			if err != nil || got != m {
				t.Fatal(got, err)
			}
			u.current = m.Version
			if _, err := u.readPrepared(); err == nil {
				t.Fatal("accepted reinstall or downgrade")
			}
		})
	}
}

func TestUpdateReminder(t *testing.T) {
	ready := applicationUpdateState{Supported: true, Version: "0.4.0", Revision: "20261230-123000", Ready: true, Mode: updateDownload, State: "ready"}
	if ready.promptID() != "0.4.0/20261230-123000/ready" {
		t.Fatal("missing verified reminder")
	}
	for _, change := range []func(*applicationUpdateState){
		func(s *applicationUpdateState) { s.Ready = false },
		func(s *applicationUpdateState) { s.Busy = true },
		func(s *applicationUpdateState) { s.State = "error" },
		func(s *applicationUpdateState) { s.Mode = updateOnExit },
		func(s *applicationUpdateState) { s.Mode = updateIdleMode },
		func(s *applicationUpdateState) { s.Scheduled = true },
		func(s *applicationUpdateState) { s.Supported = false },
	} {
		state := ready
		change(&state)
		if state.promptID() != "" {
			t.Fatal("unexpected prompt", state)
		}
	}
	manual := ready
	manual.Ready, manual.State, manual.Mode = false, "available", updateNotify
	if manual.promptID() == "" || manual.promptID() == ready.promptID() {
		t.Fatal("download and install prompts must be distinct")
	}
	u := &applicationUpdate{state: ready}
	s := &server{applicationUpdates: u}
	for _, id := range []string{"stale", ready.promptID()} {
		body, _ := json.Marshal(map[string]string{"Action": "schedule", "PromptID": id})
		req := httptest.NewRequest("POST", "/api/application-update", strings.NewReader(string(body)))
		req.RemoteAddr = "127.0.0.1:12345"
		rec := httptest.NewRecorder()
		s.applicationUpdateAPI(rec, req)
		if (rec.Code == 200) != (id == ready.promptID()) || u.snapshot().Scheduled != (id == ready.promptID()) {
			t.Fatal(id, rec.Code, rec.Body.String())
		}
	}
}

func TestApplicationUpdateDoesNotAcceptGuestOrRemoteRequests(t *testing.T) {
	s := &server{token: "owner"}
	r := httptest.NewRequest("POST", "/api/application-update", strings.NewReader(`{"Action":"mode","Mode":"on-exit"}`))
	r.RemoteAddr = "192.168.1.9:9876"
	w := httptest.NewRecorder()
	s.applicationUpdateAPI(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatal(w.Code)
	}
	b, _ := newFileBrowser(t.TempDir(), "owner")
	w = httptest.NewRecorder()
	if !b.remoteWorkspace(w, r, sharingConfig{}) || w.Code != http.StatusForbidden {
		t.Fatal(w.Code)
	}
}
