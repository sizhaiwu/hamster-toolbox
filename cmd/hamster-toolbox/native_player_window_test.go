package main

import (
	"encoding/json"
	"errors"
	"net"
	"strings"
	"testing"
	"time"
)

func TestNativeMixedDisplays(t *testing.T) {
	main := nativeDisplay{name: "DISPLAY1", width: 1920, height: 1040, dpi: 96}
	uhd := nativeDisplay{name: "DISPLAY3", index: 1, width: 3840, height: 2100, dpi: 144}
	portrait := nativeDisplay{name: "DISPLAY2", index: 2, width: 1440, height: 2510, dpi: 120}
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	m := b.nativePlayer()
	s := &nativePlayback{view: nativePlaybackView{Kind: "video", Width: 900, Height: 600}, display: main, windowDirty: true}
	m.rememberWindow(s)
	if got := uhd.remembered(m.windowMemory, "video"); got != (nativeWindowMemory{1350, 900}) {
		t.Fatal("150% first open", got)
	}
	s.windowDirty = true
	s.view.Width, s.view.Height = 1350, 900
	s.changeDisplay(uhd)
	m.rememberWindow(s)
	if s.windowDirty || !s.memorySuppressedUntil.After(time.Now()) || len(m.windowMemory) != 2 {
		t.Fatal("DPI transition changed memory", m.windowMemory)
	}
	s.view.Width, s.view.Height, s.windowDirty = 1800, 1200, true
	m.rememberWindow(s)
	again, _ := newFileBrowser(dir, "owner")
	m = again.nativePlayer()
	for display, want := range map[nativeDisplay]nativeWindowMemory{main: {900, 600}, uhd: {1800, 1200}, portrait: {1500, 1000}} {
		if got := display.remembered(m.windowMemory, "video"); got != want {
			t.Fatalf("%s size=%v want=%v", display.name, got, want)
		}
		if got := display.remembered(m.windowMemory, "image"); got != (nativeWindowMemory{}) {
			t.Fatal("video memory applied to image")
		}
	}
	rescaled := main
	rescaled.dpi = 120
	if got := rescaled.remembered(m.windowMemory, "video"); got != (nativeWindowMemory{1125, 750}) {
		t.Fatalf("changing main DPI picked up the secondary size: %v", got)
	}
	if err := m.setWindowSize("medium"); err != nil || len(m.windowMemory) != 0 {
		t.Fatal("preset did not clear screen-specific settings", err)
	}
	for preset, fit := range map[string]string{"compact": "1200x900", "medium": "1650x1238", "large": "75%x80%"} {
		args := uhd.launchArgs(nativePlayerArgs("a b.mp4", "ipc", 4, preset), preset, 4)
		joined := strings.Join(args, "\n")
		for _, expected := range []string{"--screen=1\n--\na b.mp4", "--geometry=+58%+58%", "--autofit=" + fit, "--autofit-larger=90%x90%"} {
			if !strings.Contains(joined, expected) {
				t.Fatalf("missing %s in %v", expected, args)
			}
		}
	}
	sessions := []*nativePlayback{{display: main}, {display: portrait}, {display: main}, {display: portrait}, {display: uhd}}
	places := nativePlacements(sessions, []nativeDisplay{main, uhd, portrait})
	for i, want := range []nativePlacement{{2, 0, false}, {2, 0, true}, {2, 1, false}, {2, 1, true}, {1, 0, false}} {
		if places[i] != want {
			t.Fatal("wrong screen grouping", places)
		}
	}
	if !strings.HasPrefix(places[0].geometry(true), "43%x82%") || !strings.HasPrefix(places[1].geometry(true), "88%x40%") {
		t.Fatal("portrait and landscape layout", places)
	}
	for _, p := range nativePlacements(sessions, []nativeDisplay{main}) {
		if p.count != 5 {
			t.Fatal("unplug left a gap", p)
		}
	}
}

func TestNativeWindowMemoryPersistenceAndPresetReset(t *testing.T) {
	dir := t.TempDir()
	b, _ := newFileBrowser(dir, "owner")
	m := b.nativePlayer()
	s := &nativePlayback{view: nativePlaybackView{Kind: "image", Width: 920, Height: 680}, windowDirty: true}
	m.rememberWindow(s)
	restarted, _ := newFileBrowser(dir, "owner")
	if got := restarted.nativePlayer().windowMemory["image"]; got != (nativeWindowMemory{920, 680}) {
		t.Fatal("image window not remembered", got)
	}
	if got := restarted.nativePlayer().windowMemory["video"]; got != (nativeWindowMemory{}) {
		t.Fatal("image size leaked into video preset")
	}
	if err := m.setRememberWindows(false); err != nil {
		t.Fatal(err)
	}
	s.view.Width = 1000
	s.windowDirty = true
	m.rememberWindow(s)
	if m.windowMemory["image"].Width != 920 {
		t.Fatal("disabled memory still changed")
	}
	if err := m.setRememberWindows(true); err != nil {
		t.Fatal(err)
	}
	s.fullscreen = true
	m.rememberWindow(s)
	if m.windowMemory["image"].Width != 920 {
		t.Fatal("fullscreen overwrote normal size")
	}
	s.fullscreen = false
	s.maximized = true
	m.rememberWindow(s)
	if m.windowMemory["image"].Width != 920 {
		t.Fatal("maximized size remembered")
	}
	s.maximized = false
	if err := m.setWindowSize("medium"); err != nil {
		t.Fatal(err)
	}
	m.rememberWindow(s)
	if len(m.windowMemory) != 0 {
		t.Fatal("old session overwrote preset reset")
	}
	s.memoryEpoch = m.memoryEpoch
	m.rememberWindow(s)
	if m.windowMemory["image"].Width != 1000 {
		t.Fatal("new session cannot remember size")
	}
	if err := m.configure(""); err != nil {
		t.Fatal(err)
	}
	if m.windowMemory["image"].Width != 1000 {
		t.Fatal("program detection lost memory")
	}
	args := strings.Join(replaceNativeFit(nativePlayerArgs("photo.jpg", "ipc", 0, "compact"), nativeWindowMemory{1000, 680}), "\n")
	if !strings.Contains(args, "--autofit=1000x680\n") || !strings.Contains(args, "--autofit-larger=90%x90%") {
		t.Fatal("remembered size lost screen cap", args)
	}
}

func nativeAcknowledgingSession(t *testing.T, id string, reject bool) *nativePlayback {
	t.Helper()
	client, server := net.Pipe()
	t.Cleanup(func() { client.Close(); server.Close() })
	s := &nativePlayback{conn: client, view: nativePlaybackView{ID: id, Connected: true, Kind: "video"}}
	go func() {
		decoder := json.NewDecoder(server)
		for {
			var command struct {
				Command   []any
				RequestID int `json:"request_id"`
			}
			if decoder.Decode(&command) != nil {
				return
			}
			s.mu.Lock()
			ch := s.pending[command.RequestID]
			s.mu.Unlock()
			if ch != nil {
				if reject {
					ch <- errors.New("test rejected")
				} else {
					ch <- nil
				}
			}
		}
	}()
	return s
}
func TestNativeWindowLayoutAcknowledgmentAndIsolation(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	m := b.nativePlayer()
	for _, action := range []string{"tile", "cascade", "pause-all", "mute-all"} {
		if err := m.controlWindows(action); err == nil {
			t.Fatal("empty layout falsely succeeded")
		}
	}
	m.sessions["one"] = nativeAcknowledgingSession(t, "one", false)
	m.sessions["two"] = nativeAcknowledgingSession(t, "two", false)
	for _, action := range []string{"tile", "cascade", "pause-all", "mute-all"} {
		if err := m.controlWindows(action); err != nil {
			t.Fatal(action, err)
		}
	}
	m.sessions["two"] = nativeAcknowledgingSession(t, "two", true)
	if err := m.controlWindows("tile"); err == nil || !strings.Contains(err.Error(), "已完成 1 个窗口，1 个未完成") {
		t.Fatal("partial failure hidden", err)
	}
	for _, count := range []int{1, 2, 6, 30, 100} {
		for index := 0; index < count; index++ {
			g := nativeLayoutGeometry(count, index, true)
			if strings.Contains(g, "0%x") || strings.Contains(g, "x0%") {
				t.Fatal("zero-size tile", g)
			}
		}
	}
	if g := nativeLayoutGeometry(4, 3, false); strings.Contains(g, "x") {
		t.Fatal("cascade must not resize", g)
	}
}

func TestNativeWindowExtendedActionsRejectInvalidValues(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	m := b.nativePlayer()
	m.sessions["video"] = &nativePlayback{view: nativePlaybackView{ID: "video", Kind: "video"}}
	for _, body := range []string{`{"Action":"volume","ID":"video","Value":-1}`, `{"Action":"volume","ID":"video","Value":101}`, `{"Action":"zoom-in","ID":"video"}`, `{"Action":"tile","Command":"run"}`} {
		if w := nativeRequest(b, body, true); w.Code != 400 {
			t.Fatal("unsafe action accepted", body, w.Code)
		}
	}
}
