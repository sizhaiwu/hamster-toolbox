package main

import (
	"encoding/json"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Uses mpv's internal mouse input and a silent video with three distinct scenes.
func TestNativeHoverPreview(t *testing.T) {
	if os.Getenv("TOOLBOX_NATIVE_HOVER_INTEGRATION") != "1" {
		t.Skip("set TOOLBOX_NATIVE_HOVER_INTEGRATION=1 with mpv and ffmpeg on PATH")
	}
	program, err := exec.LookPath("mpv")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	clip := filepath.Join(dir, "进度预览 [RGB].mp4")
	graph := "color=red:s=640x360:r=12:d=4[r];color=lime:s=640x360:r=12:d=4[g];color=blue:s=640x360:r=12:d=4[b];[r][g][b]concat=n=3:v=1:a=0"
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", graph, "-an", "-c:v", "libx264", "-g", "12", "-preset", "ultrafast", clip).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	t.Run("landscape", func(t *testing.T) { checkNativeHover(t, program, clip, false) })
	portrait := filepath.Join(dir, "portrait.mp4")
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-display_rotation", "90", "-i", clip, "-c", "copy", portrait).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	t.Run("rotated", func(t *testing.T) { checkNativeHover(t, program, portrait, true) })
}

func checkNativeHover(t *testing.T, program, clip string, portrait bool) {
	dir := t.TempDir()
	m := &nativePlayerManager{program: program, dataDir: dir, windowSize: "compact", sessions: map[string]*nativePlayback{}}
	if err := m.open(clip, "video"); err != nil {
		t.Fatal(err)
	}
	s := m.mediaSessions()[0]
	t.Cleanup(func() {
		_ = s.send([]any{"quit"})
		nativeMediaWait(t, "player session closed", func() bool { return len(m.mediaSessions()) == 0 })
		if _, err := os.Stat(s.tempDir); !os.IsNotExist(err) {
			t.Errorf("preview temporary directory not cleaned up: %q (%v)", s.tempDir, err)
		}
	})
	command := func(args ...any) {
		t.Helper()
		if err := s.request(args); err != nil {
			t.Fatal(args, err)
		}
	}
	nativeMediaWait(t, "video loaded", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.view.Connected && s.view.Duration > 11
	})
	command("set_property", "pause", true)
	command("seek", 6, "absolute+exact")
	command("script-message", "hamster-controls-show", "yes")
	var seek nativeControlRect
	nativeMediaWait(t, "paused on green scene with seek bar", func() bool {
		var layout nativeControlLayout
		data, err := nativeTestProperty(s, "user-data/hamster-controls")
		if err != nil || json.Unmarshal(data, &layout) != nil {
			return false
		}
		for _, c := range layout.Controls {
			if c.ID == "seek" {
				seek = c
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		return seek.W > 0 && s.view.Paused && math.Abs(s.view.Time-6) < 0.1
	})
	var frame struct {
		Visible    bool
		Time       float64
		X, Y, W, H int
	}
	read := func() bool {
		data, err := nativeTestProperty(s, "user-data/hamster-preview")
		return err == nil && json.Unmarshal(data, &frame) == nil
	}
	bounds := nativeTestVideoBounds(t, s)
	for i, fraction := range []float64{0.03, 0.97, 0.03} {
		started := time.Now()
		command("mouse", int(seek.X+seek.W*fraction), int(seek.Y+seek.H/2))
		nativeMediaWait(t, "show preview at pointer", func() bool {
			return read() && frame.Visible && math.Abs(frame.Time-12*fraction) < 0.6
		})
		t.Logf("hover %.2fs, %dx%d after %s", frame.Time, frame.W, frame.H, time.Since(started))
		if (frame.W < frame.H) != portrait || math.Abs(float64(max(frame.W, frame.H))/float64(min(frame.W, frame.H))-16.0/9.0) > 0.04 {
			t.Fatalf("wrong orientation: %+v, params=%s", frame, nativeMediaProperty(t, s, "video-params"))
		}
		if i == 2 {
			files, err := filepath.Glob(filepath.Join(s.tempDir, "seek-*.bgra"))
			if err != nil || len(files) != 2 {
				t.Fatalf("preview cache reuse: files=%v err=%v", files, err)
			}
		}
		if frame.W < 1 || frame.H < 1 || frame.X < 0 || frame.Y < 0 || float64(frame.X+frame.W) > bounds.W || float64(frame.Y+frame.H) > seek.Y {
			t.Fatalf("preview outside player or covering seek bar: %+v", frame)
		}
		// Sample the rendered thumbnail, so a timestamp-only popup cannot pass.
		file := filepath.Join(dir, "window.png")
		command("screenshot-to-file", file, "window")
		f, err := os.Open(file)
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		r, g, b, _ := img.At(frame.X+frame.W/2, frame.Y+frame.H/2).RGBA()
		if fraction < 0.5 && r <= 2*max(g, b) || fraction > 0.5 && b <= 2*max(g, r) {
			t.Fatalf("wrong preview scene at %.2fs, RGB=%d/%d/%d", frame.Time, r, g, b)
		}
	}
	// Jump across the bar faster than a single decode. Only the final
	// position should be visible once the decoder catches up.
	for _, fraction := range []float64{0.5, 0.2, 0.8, 0.4, 0.1, 0.75} {
		command("mouse", int(seek.X+seek.W*fraction), int(seek.Y+seek.H/2))
		time.Sleep(23 * time.Millisecond)
	}
	nativeMediaWait(t, "last hovered position", func() bool {
		return read() && frame.Visible && math.Abs(frame.Time-9) < 0.4
	})
	command("mouse", int(seek.W/2), int(seek.Y+seek.H/2))
	time.Sleep(75 * time.Millisecond)
	command("mouse", int(bounds.W/2), int(bounds.H/2))
	nativeMediaWait(t, "preview hidden on leave", func() bool { return read() && !frame.Visible })
	time.Sleep(300 * time.Millisecond)
	if !read() || frame.Visible {
		t.Fatal("late frame visible after pointer left seek bar")
	}
	var position float64
	if json.Unmarshal(nativeMediaProperty(t, s, "time-pos"), &position) != nil || math.Abs(position-6) > 0.1 || string(nativeMediaProperty(t, s, "pause")) != "true" || nativeTestVideoBounds(t, s) != bounds {
		t.Fatal("hover changed playback position, pause or video geometry")
	}
	command("set_property", "pause", false)
	command("mouse", int(seek.W*0.15), int(seek.Y+seek.H/2))
	nativeMediaWait(t, "playback continues under preview", func() bool {
		if !read() || !frame.Visible || math.Abs(frame.Time-1.8) > 0.4 {
			return false
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		return !s.view.Paused && s.view.Time > 6.1 && s.view.Time < 9
	})
}
