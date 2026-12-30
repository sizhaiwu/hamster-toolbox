//go:build windows

package main

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"os"
	"testing"
)

func TestBrowserJPEGWindowsSampling(t *testing.T) {
	for _, channels := range []int{1, 3} {
		s := &sampledJPEG{image.Rect(0, 0, 719, 481), make([]byte, 180*121*channels), 180, 121, channels}
		for i := range s.pixels {
			s.pixels[i] = byte(i*7 + i/128)
		}
		for turn := 1; turn <= 8; turn++ {
			original := renderBrowserThumbnailSize(struct{ image.Image }{s}, 128, 128, turn)
			if got := renderBrowserThumbnailSize(s, 128, 128, turn); len(got) == 0 || !bytes.Equal(got, original) {
				t.Fatalf("sampling differs with %d channels and orientation %d", channels, turn)
			}
		}
	}
}

func BenchmarkBrowserJPEGWindowsTile(b *testing.B) {
	s := &sampledJPEG{image.Rect(0, 0, 3000, 2000), make([]byte, 375*250*3), 375, 250, 3}
	for name, src := range map[string]image.Image{"generic": struct{ image.Image }{s}, "reduced": s} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				renderBrowserThumbnailSize(src, 256, 256, 1)
			}
		})
	}
}

func TestBrowserJPEGWindowsReducedDecode(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "scaled-*.jpg")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	src := image.NewRGBA(image.Rect(0, 0, 2000, 1500))
	draw.Draw(src, src.Bounds(), image.NewUniform(color.RGBA{R: 245, A: 255}), image.Point{}, draw.Src)
	if err := jpeg.Encode(f, src, nil); err != nil {
		t.Fatal(err)
	}
	st, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	sample, ok := scaledBrowserJPEG(ctx, f, st.Size(), 2000, 1500, 192, 144).(*sampledJPEG)
	if !ok {
		t.Fatal("WIC native JPEG downscaling unavailable")
	}
	t.Logf("WIC reduced 2000x1500 to %dx%d, %d channels", sample.w, sample.h, sample.channels)
	if sample.w < 192 || sample.h < 144 || sample.w >= 2000 || sample.h >= 1500 {
		t.Fatalf("unexpected reduced dimensions %dx%d", sample.w, sample.h)
	}
	data := fastBrowserJPEG(ctx, f, st.Size(), 192, 192)
	out, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil || out.Bounds().Size() != image.Pt(192, 144) {
		t.Fatalf("unexpected JPEG output, %d bytes: %v", len(data), err)
	}
	r, g, b, _ := out.At(96, 72).RGBA()
	if r < 55000 || g > 3000 || b > 3000 {
		t.Fatalf("incorrect RGB (%d,%d,%d)", r, g, b)
	}
}

func TestBrowserJPEGWindowsOrientation(t *testing.T) {
	// The embedded image is too small. Decode the grayscale original with WIC
	// and apply IFD0 orientation to the reduced image.
	f, size := testOrientedJPEG(t, testBinJPEG(t, 160, 120))
	out := fastBrowserJPEG(context.Background(), f, size, 192, 192)
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(out))
	if err != nil || cfg.Width != 144 || cfg.Height != 192 || bytes.Contains(out, []byte("Exif")) {
		t.Fatalf("bad oriented native JPEG: %+v %v", cfg, err)
	}
}
