package toolbox

import (
	"bytes"
	"context"
	"image/jpeg"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestBrowserVideoPosterSeeks(t *testing.T) {
	for _, duration := range []float64{math.NaN(), math.Inf(1), math.Inf(-1), -1, 0, 0.15, 2, 5} {
		if got := browserFrameSeeks(duration, false); !slices.Equal(got, []string{"1", "0"}) {
			t.Fatalf("normal fallback for duration %v: %q", duration, got)
		}
		if got := browserFrameSeeks(duration, true); !slices.Equal(got, []string{"", "0"}) {
			t.Fatalf("small fallback for duration %v: %q", duration, got)
		}
	}
	if got := browserFrameSeeks(12.45, false); !slices.Equal(got, []string{"2.490", "1", "0"}) {
		t.Fatalf("20%% seek: %q", got)
	}
	if got := browserFrameSeeks(3600, true); !slices.Equal(got, []string{"300.000", "", "0"}) {
		t.Fatalf("capped seek: %q", got)
	}
}

func TestBrowserVideoPosterIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires FFmpeg")
	}
	c := integrationConfig(t)
	t.Setenv("http_proxy", "http://127.0.0.1:1")
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	path := filepath.Join(t.TempDir(), "片头与正文.mp4")
	const colors = "color=c=red:s=160x90:r=10:d=2[intro];color=c=blue:s=160x90:r=10:d=10[body];[intro][body]concat=n=2:v=1:a=0"
	if _, err := run(ctx, c.FFmpeg, "-v", "error", "-nostdin", "-f", "lavfi", "-i", colors, "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", path); err != nil {
		t.Fatal(err)
	}
	f, err := BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	check := func(t *testing.T, data []byte, err error, blue, small bool) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		img, err := jpeg.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		w, h := img.Bounds().Dx(), img.Bounds().Dy()
		if small && (w > 96 || h > 96) || w > 640 || h > 480 {
			t.Fatalf("unexpected thumbnail size %dx%d", w, h)
		}
		r, _, b, _ := img.At(w/2, h/2).RGBA()
		if blue && b <= r || !blue && r <= b {
			t.Fatalf("expected blue body=%t, got red=%d blue=%d", blue, r, b)
		}
	}
	for _, tc := range []struct {
		name  string
		small bool
	}{{"normal", false}, {"small", true}} {
		t.Run(tc.name, func(t *testing.T) {
			data, err := BrowserVideoPoster(ctx, c.FFmpeg, f, 12, tc.small)
			check(t, data, err, true, tc.small)
			// Exercise the legacy transport even when the bundled FFmpeg supports fd:.
			data, err = browserVideoFrameHTTP(ctx, c.FFmpeg, f, tc.small, browserFrameSeeks(12, tc.small))
			check(t, data, err, true, tc.small)
			// A stale duration seeks past EOF. The normal and small fallbacks
			// must still return the red intro from this same open file.
			data, err = BrowserVideoPoster(ctx, c.FFmpeg, f, 3600, tc.small)
			check(t, data, err, false, tc.small)
		})
	}
}

func TestBrowserVideoThumbnailSeekableAndShortIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires FFmpeg")
	}
	c := integrationConfig(t)
	t.Setenv("http_proxy", "http://127.0.0.1:1")
	for _, duration := range []string{"0.15", "2"} {
		t.Run(duration, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			path := filepath.Join(t.TempDir(), "视频 with spaces.mp4")
			if _, e := run(ctx, c.FFmpeg, "-v", "error", "-nostdin", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24", "-t", duration, "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", path); e != nil {
				t.Fatal(e)
			}
			f, e := BrowseOpen(path)
			if e != nil {
				t.Fatal(e)
			}
			defer f.Close()
			f.Seek(7, 0)
			data, e := BrowserVideoThumbnail(ctx, c.FFmpeg, f)
			if e != nil {
				t.Fatal(e)
			}
			cfg, e := jpeg.DecodeConfig(bytes.NewReader(data))
			if e != nil || cfg.Width < 1 || cfg.Height < 1 {
				t.Fatal("invalid thumbnail", e)
			}
		})
	}
}
