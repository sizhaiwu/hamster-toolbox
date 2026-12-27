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
