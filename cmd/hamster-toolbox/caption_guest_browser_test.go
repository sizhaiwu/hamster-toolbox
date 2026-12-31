package main

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Opt in with CAPTION_GUEST_TEST=1 and CAPTION_TEST_VIDEO pointing to the
// synthetic school/window fixture. Requires Chrome, Playwright and FFmpeg.
func TestCaptionGuestBrowser(t *testing.T) {
	if os.Getenv("CAPTION_GUEST_TEST") != "1" {
		t.Skip("set CAPTION_GUEST_TEST=1 to exercise the shared video player")
	}
	base, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	video, err := os.ReadFile(os.Getenv("CAPTION_TEST_VIDEO"))
	if err != nil {
		t.Fatal(err)
	}
	b := guestLoginFixture(t)
	if err := os.WriteFile(filepath.Join(b.config.Roots[0].Path, "speech.mp4"), video, 0600); err != nil {
		t.Fatal(err)
	}
	e := b.nativePlayer().captions
	e.root = filepath.Join(base, "ai-subtitles")
	e.options.Model, e.options.Device, e.options.Engine = "small", "cpu", "lite"
	e.options.Display, e.options.Auto = "both", true
	if !e.ready(e.options) {
		t.Fatal("install Whisper Small and M2M-100 for this test")
	}
	defer e.release()
	srv := httptest.NewServer(http.HandlerFunc(b.remote))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join(base, "tests", "caption-guest-browser.cjs"), srv.URL)
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// Change the isolated host preference out of band. The guest web server
	// has the exact production routes and cannot grant its own permission.
	lines := bufio.NewScanner(out)
	for lines.Scan() {
		action := lines.Text()
		if action != "grant" && action != "revoke" {
			t.Log(action)
			continue
		}
		e.mu.Lock()
		e.options.Guests = action == "grant"
		e.mu.Unlock()
		if _, err := fmt.Fprintln(in, "ok"); err != nil {
			t.Error(err)
		}
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if err := lines.Err(); err != nil {
		t.Fatal(err)
	}
}
