package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserMediaCacheBoundsAndRecency(t *testing.T) {
	cache := newBrowserMediaCache[[]byte](2, 6)
	cache.put("a", []byte("aaa"), 3)
	cache.put("b", []byte("bb"), 2)
	cache.get("a")
	cache.put("c", []byte("ccc"), 3)
	if _, ok := cache.get("b"); ok {
		t.Fatal("least recently used data retained")
	}
	if _, ok := cache.get("a"); !ok {
		t.Fatal("recently used data evicted")
	}
	cache.put("huge", make([]byte, 7), 7)
	if _, ok := cache.get("huge"); ok {
		t.Fatal("cache exceeded byte limit")
	}
	cache.clear()
	if _, ok := cache.get("a"); ok {
		t.Fatal("cache not cleared")
	}
}
func TestBrowserMediaRoutesRequireOwnerAuthenticationAndValidInput(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	dir := t.TempDir()
	path := filepath.Join(dir, "video.mp4")
	if err := os.WriteFile(path, []byte("invalid media"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"media-play", "media-play.m3u8", "media-play.ts", "image-preview", "video-preview"} {
		r := httptest.NewRequest("GET", "/files/"+action+"?path="+url.QueryEscape(path)+"&mode=auto", nil)
		w := httptest.NewRecorder()
		b.local(w, r)
		if w.Code != 403 {
			t.Fatal("owner authentication missing", action, w.Code)
		}
	}
	for _, action := range []string{"thumb", "media-play", "media-play.m3u8", "media-play.ts", "image-preview", "video-preview"} {
		r := httptest.NewRequest("GET", "/files/"+action+"?path="+url.QueryEscape(path)+"&mode=auto", nil)
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		r.Header.Set("Sec-Fetch-Site", "same-site")
		w := httptest.NewRecorder()
		b.local(w, r)
		if w.Code != 403 {
			t.Fatal("cross-origin preview started expensive processing", action, w.Code)
		}
	}
	for _, query := range []string{"mode=unsafe", "mode=auto&start=NaN", "mode=low&start=-1", "mode=auto&start=Inf", "mode=auto&start=999999999"} {
		r := httptest.NewRequest("GET", "/files/media-play?path="+url.QueryEscape(path)+"&"+query, nil)
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		w := httptest.NewRecorder()
		b.local(w, r)
		if w.Code != 400 {
			t.Fatal("invalid streaming input accepted", query, w.Code)
		}
	}
	// Read permission is checked before media probing, even when the caller guesses an absolute path.
	for _, action := range []string{"media-play", "media-play.m3u8", "media-play.ts", "image-preview", "video-preview"} {
		r := httptest.NewRequest("GET", "/"+action+"?root=missing&path="+url.QueryEscape(path)+"&mode=auto", nil)
		w := httptest.NewRecorder()
		b.dispatch(w, r, false, action)
		if w.Code == 200 {
			t.Fatal("shared scope bypass", action)
		}
	}
}

func TestSharedLowBandwidthHLSIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires FFmpeg and FFprobe")
	}
	b := guestLoginFixture(t)
	root := b.config.Roots[0]
	name := "演示 & 低带宽.mp4"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	program := b.thumbnailProgram()
	cmd := exec.CommandContext(ctx, program, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30",
		"-f", "lavfi", "-i", "sine=440", "-t", "14", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2",
		"-c:a", "aac", filepath.Join(root.Path, name))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate HLS source: %v %s", err, output)
	}
	login := httptest.NewRequest("POST", "http://host/api/login", strings.NewReader(`{"Password":"Public-Test-Only!"}`))
	login.RemoteAddr = "127.0.0.1:1234"
	login.Header.Set("Content-Type", "application/json")
	login.Header.Set("X-Hamster-Browser", "1")
	w := httptest.NewRecorder()
	b.remote(w, login)
	cookies := w.Result().Cookies()
	if w.Code != http.StatusOK || len(cookies) != 1 {
		t.Fatal("guest login failed", w.Code)
	}
	request := func(target string, ranges string, signedIn bool) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "http://host/"+target, nil).WithContext(ctx)
		r.RemoteAddr = "127.0.0.1:1234"
		if signedIn {
			r.AddCookie(cookies[0])
		}
		if ranges != "" {
			r.Header.Set("Range", ranges)
		}
		w := httptest.NewRecorder()
		b.remote(w, r)
		return w
	}
	query := url.Values{"root": {root.ID}, "path": {name}}
	if w := request("raw?"+query.Encode(), "bytes=0-1", true); w.Code != http.StatusPartialContent {
		t.Fatal("original file lost range playback", w.Code)
	}
	query.Set("start", "3.000")
	for _, mode := range []string{"low-360", "low", "low-720"} {
		t.Run(mode, func(t *testing.T) {
			query.Set("mode", mode)
			w := request("media-play.m3u8?"+query.Encode(), "", true)
			manifest := w.Body.String()
			if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/vnd.apple.mpegurl" ||
				!strings.HasPrefix(manifest, "#EXTM3U\n") || !strings.Contains(manifest, "#EXT-X-DISCONTINUITY\n") ||
				!strings.HasSuffix(manifest, "#EXT-X-ENDLIST\n") || strings.Contains(manifest, root.Path) {
				t.Fatalf("unexpected HLS playlist: %d %s", w.Code, manifest)
			}
			count := 0
			for _, line := range strings.Split(manifest, "\n") {
				if !strings.HasPrefix(line, "media-play.ts?") {
					continue
				}
				count++
				if w := request(line, "", false); w.Code != http.StatusUnauthorized {
					t.Fatal("segment accepted without guest session", w.Code)
				}
				ranged := request(line, "bytes=0-1", true)
				if ranged.Code != http.StatusPartialContent || ranged.Body.Len() != 2 || ranged.Body.Bytes()[0] != 0x47 {
					t.Fatal("iOS range request did not receive MPEG-TS", ranged.Code, ranged.Header())
				}
				full := request(line, "", true)
				if full.Code != http.StatusOK || full.Body.Len()%188 != 0 || full.Header().Get("Content-Type") != "video/mp2t" {
					t.Fatal("invalid MPEG-TS segment", full.Code, full.Header())
				}
				f, err := os.CreateTemp(t.TempDir(), "*.ts")
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				if _, err := f.Write(full.Body.Bytes()); err != nil {
					t.Fatal(err)
				}
				info, err := toolbox.ProbeBrowserMedia(ctx, b.browserProbeProgram(), f)
				if err != nil || info.VideoCodec != "h264" || info.AudioCodec != "aac" || info.Duration < 4 || info.Duration > 6.5 {
					t.Fatal("segment codecs or duration", info, err)
				}
			}
			if count != 2 {
				t.Fatal("playlist should cover the remaining 11 seconds in two segments", count)
			}
		})
	}
}

func TestLowBandwidthPlaybackSharesCompatibilitySlots(t *testing.T) {
	b, _ := newFileBrowser(t.TempDir(), "owner")
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(path, []byte("synthetic fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	request := func(method, mode string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/files/media-play?path="+url.QueryEscape(path)+"&mode="+mode, nil)
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		w := httptest.NewRecorder()
		b.local(w, r)
		return w
	}
	if w := request("HEAD", "low"); w.Code != 200 || w.Header().Get("Content-Type") != "video/mp4" || w.Body.Len() != 0 {
		t.Fatalf("low bandwidth HEAD: %d %s", w.Code, w.Body.String())
	}
	slots := b.mediaState().playSlots
	for i := 0; i < cap(slots); i++ {
		slots <- struct{}{}
	}
	for _, mode := range []string{"low-360", "low", "low-720", "auto", "convert"} {
		if w := request("GET", mode); w.Code != http.StatusTooManyRequests {
			t.Fatalf("mode %s did not share stream slots: %d", mode, w.Code)
		}
	}
	if w := request("HEAD", "low"); w.Code != http.StatusTooManyRequests {
		t.Fatalf("low bandwidth status did not report busy: %d", w.Code)
	}
	<-slots
	if w := request("HEAD", "low"); w.Code != 200 || len(slots) != 1 {
		t.Fatalf("low bandwidth status check consumed a slot or stayed busy: %d", w.Code)
	}
}
