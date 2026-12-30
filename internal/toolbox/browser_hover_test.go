package toolbox

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBrowserSheetHardwareEligibility(t *testing.T) {
	info := BrowserMediaInfo{Width: 3840, Height: 2160, Duration: 6, VideoCodec: "hevc", PixelFormat: "yuv420p"}
	if previewD3D11Surface(info, 6) != "nv12" || previewD3D11Surface(info, 2) != "" {
		t.Fatal("unexpected 4K HEVC policy")
	}
	info.PixelFormat = "yuv420p10le"
	info.VideoCodec = "av1"
	if previewD3D11Surface(info, 6) != "p010le" {
		t.Fatal("unexpected 10-bit AV1 format")
	}
	info.Width, info.Height = 1920, 1080
	if previewD3D11Surface(info, 6) != "" {
		t.Fatal("short low-resolution work should stay on CPU")
	}
	info.Width, info.Height = 3840, 2160
	info.VideoCodec = "h264"
	if previewD3D11Surface(info, 6) != "" {
		t.Fatal("unsupported codec selected")
	}
}

func TestBrowserSheetHardwareFallbackAndCooldown(t *testing.T) {
	var d BrowserSheetDecoder
	var calls []bool
	run := func(_ context.Context, hw bool) ([]byte, error) {
		calls = append(calls, hw)
		if hw {
			return nil, errors.New("driver unavailable")
		}
		return []byte("sheet"), nil
	}
	for _, tc := range []struct {
		program, profile string
		wantHW           bool
	}{
		{"ffmpeg", "hevc", true}, {"ffmpeg", "hevc", false}, {"ffmpeg", "av1", true}, {"other", "hevc", true},
	} {
		calls = nil
		data, err := d.decode(context.Background(), tc.program, tc.profile, run)
		wantCalls := 1
		if tc.wantHW {
			wantCalls++
		}
		if err != nil || string(data) != "sheet" || len(calls) != wantCalls || calls[0] != tc.wantHW || calls[len(calls)-1] {
			t.Fatalf("%+v got %v, %v", tc, calls, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_, err := d.decode(ctx, "other", "av1", func(ctx context.Context, hw bool) ([]byte, error) {
		if !hw {
			t.Fatal("started software after cancellation")
		}
		cancel()
		return nil, ctx.Err()
	})
	if !errors.Is(err, context.Canceled) || !d.retry["av1"].IsZero() {
		t.Fatal("scroll cancellation disabled the device", err)
	}
}

func TestBrowserSheetD3D11Integration(t *testing.T) {
	if os.Getenv("TOOLBOX_TEST_D3D11") != "1" {
		t.Skip("requires AV1 D3D11 decoding and NVENC on Windows")
	}
	c := integrationConfig(t)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	path := filepath.Join(t.TempDir(), "4k.mp4")
	if _, err := run(ctx, c.FFmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=3840x2160:rate=24:duration=4", "-an", "-c:v", "av1_nvenc", "-preset", "p3", path); err != nil {
		t.Fatal(err)
	}
	f, err := BrowseOpen(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	info, err := ProbeBrowserMedia(ctx, c.FFprobe, f)
	if err != nil {
		t.Fatal(err)
	}
	if previewD3D11Surface(info, 3) != "nv12" {
		t.Fatal("unexpected sample metadata", info)
	}
	var decoder BrowserSheetDecoder
	data, err := decoder.Sheet(ctx, c.FFmpeg, f, info, 128, 3, 4)
	if err != nil || len(decoder.retry) != 0 {
		t.Fatal("device failed", err, decoder.retry)
	}
	image, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil || image.Bounds().Dx() != 768 || image.Bounds().Dy() != 288 {
		t.Fatal("unexpected 4K sheet", err)
	}
}

func TestBrowserVideoHoverIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires FFmpeg and FFprobe")
	}
	c := integrationConfig(t)
	cases := []struct {
		name     string
		args     []string
		duration string
	}{
		{"sample.mp4", []string{"-c:v", "libx264", "-c:a", "aac"}, "8"},
		{"sample.mkv", []string{"-c:v", "libx265", "-x265-params", "pools=1:frame-threads=1:log-level=error", "-c:a", "aac"}, "1"},
		{"sample.avi", []string{"-c:v", "mpeg4", "-c:a", "libmp3lame"}, "1"},
		{"sample.ts", []string{"-c:v", "libx264", "-c:a", "aac"}, "1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			path := filepath.Join(t.TempDir(), tc.name)
			args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=15", "-f", "lavfi", "-i", "sine=frequency=440", "-t", tc.duration, "-threads", "1"}
			args = append(args, tc.args...)
			args = append(args, path)
			if _, err := run(ctx, c.FFmpeg, args...); err != nil {
				t.Fatal(err)
			}
			before, _ := os.ReadFile(path)
			f, err := BrowseOpen(path)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			data, err := BrowserVideoHover(ctx, c.FFmpeg, f, 6)
			if err != nil {
				t.Fatal(err)
			}
			output := filepath.Join(t.TempDir(), "preview.mp4")
			if err = os.WriteFile(output, data, 0600); err != nil {
				t.Fatal(err)
			}
			clip, err := os.Open(output)
			if err != nil {
				t.Fatal(err)
			}
			defer clip.Close()
			info, err := ProbeBrowserMedia(ctx, c.FFprobe, clip)
			if err != nil {
				t.Fatal(err)
			}
			if info.VideoCodec != "h264" || info.AudioCodec != "" || info.Width > 480 || info.Height > 360 || info.Duration > 6.1 || info.Duration <= 0 || len(data) >= 2<<20 {
				t.Fatal("clip not bounded/silent/browser compatible", info, len(data))
			}
			for _, edge := range []int{64, 96, 128, 160, 224, 320} {
				sheet, err := BrowserVideoSheet(ctx, c.FFmpeg, f, info.Duration, edge, 3, 4)
				if err != nil {
					t.Fatal(err)
				}
				im, err := jpeg.Decode(bytes.NewReader(sheet))
				if err != nil {
					t.Fatal(err)
				}
				if im.Bounds().Dx() != 6*edge || im.Bounds().Dy() != 4*(edge*9/16) {
					t.Fatal("unexpected sheet dimensions", im.Bounds())
				}
			}
			after, _ := os.ReadFile(path)
			if sha256.Sum256(before) != sha256.Sum256(after) {
				t.Fatal("source changed")
			}
			cancelled, stop := context.WithCancel(ctx)
			stop()
			if _, err = BrowserVideoHover(cancelled, c.FFmpeg, f, 6); err == nil {
				t.Fatal("cancelled hover continued")
			}
		})
	}
}
