package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image/jpeg"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestVideoCoverWorkerOnlyReadsCovers(t *testing.T) {
	for _, action := range []string{"menu", "invoke", "bin-delete", "restore"} {
		var stream, response bytes.Buffer
		enc := json.NewEncoder(&stream)
		start := explorerShellInput{Action: "video-cover"}
		_ = enc.Encode(start)
		_ = enc.Encode(explorerShellInput{Action: action})
		reads := 0
		serveShellReads(start, json.NewDecoder(&stream), json.NewEncoder(&response), func(input explorerShellInput, invoke func()) (explorerShellResult, error) {
			if input.Action != start.Action || invoke != nil {
				t.Fatal("unexpected action", input.Action)
			}
			reads++
			return explorerShellResult{}, nil
		})
		if reads != 2 {
			t.Fatalf("expected 2 reads before %s, got %d", action, reads)
		}
	}
	for _, path := range []string{`\\server\share\clip.mp4`, `clip.mp4`, `C:\test.lnk`} {
		if windowsVideoCover(path) != nil {
			t.Fatalf("accepted %s", path)
		}
	}
}

func TestWindowsVideoCoverIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires Windows video thumbnails and FFmpeg")
	}
	// A synthetic two-colour clip makes the old 1 s frame distinguishable
	// from the fallback position. No access to user media is required.
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	path := filepath.Join(t.TempDir(), "本地视频 clip.mp4")
	cmd := exec.CommandContext(ctx, toolbox.BrowserFFmpegProgram(), "-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=12:d=2", "-f", "lavfi", "-i", "color=blue:s=320x180:r=12:d=13", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", path)
	if data, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	b, err := newFileBrowser(t.TempDir(), "covers")
	if err != nil {
		t.Fatal(err)
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if w := videoCoverWorkers.take(); w != nil {
			w.stop()
		}
	})
	// Compare the HTTP response with a direct call to the Shell, including
	// a stale first-frame cache entry and an independent guest cache entry.
	system, err := handleExplorerShell(explorerShellInput{Action: "video-cover", Paths: []string{f.Name()}}, nil)
	if err != nil || len(system.Cover) == 0 {
		t.Fatalf("Windows provider returned no MP4 thumbnail: %v", err)
	}
	old := browserMediaKey(f, st)
	b.storeDiskThumbnail(old, system.Cover[:min(32, len(system.Cover))])
	b.mediaState().thumbnails.put(old, []byte("old poster"), 10)
	get := func(addr string) []byte {
		r := httptest.NewRequestWithContext(ctx, "GET", "/files/thumb?path="+url.QueryEscape(path), nil)
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		b.content(w, r, true, "thumb")
		if w.Code != 200 || w.Header().Get("Content-Type") != "image/jpeg" {
			t.Fatal("cover response", w.Code)
		}
		return w.Body.Bytes()
	}
	local := get("127.0.0.1:19990")
	if !bytes.Equal(local, system.Cover) {
		t.Fatalf("local cover does not match the Windows bitmap, got %d vs %d bytes", len(local), len(system.Cover))
	}
	if cached, ok := b.diskThumbnail(old + "\x00video-shell-v1"); !ok || !bytes.Equal(local, cached) {
		t.Fatal("native poster not cached")
	}
	remote := get("192.0.2.3:20000")
	image, err := jpeg.Decode(bytes.NewReader(remote))
	if err != nil {
		t.Fatal(err)
	}
	red, _, blue, _ := image.At(20, 20).RGBA()
	if blue <= red || bytes.Equal(local, remote) {
		t.Fatal("non-loopback request must use the handle-based body frame")
	}
	if again := get("127.0.0.1:19990"); !bytes.Equal(local, again) {
		t.Fatal("request polluted the native cover")
	}
	t.Logf("shell JPEG matched (%d bytes), non-loopback fallback found the blue video body (%d bytes)", len(local), len(remote))
}
