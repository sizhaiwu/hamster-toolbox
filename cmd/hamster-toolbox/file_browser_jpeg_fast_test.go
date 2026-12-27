package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/jpeg"
	"io"
	"os"
	"testing"
)

// Tests run the header read explicitly. The server already has this header.
func fastBrowserJPEG(ctx context.Context, f *os.File, size int64, maxW, maxH int) []byte {
	var header jpegHeader
	cfg, err := jpeg.DecodeConfig(io.TeeReader(io.NewSectionReader(f, 0, min(size, maxPhotoHeader)), &header))
	if err != nil {
		return nil
	}
	return fastBrowserJPEGWithHeader(ctx, f, size, maxW, maxH, cfg, header)
}

func TestMatchingBrowserJPEGPreview(t *testing.T) {
	turn := [2]int{6, 0}
	if _, rotation := matchingJPEGPreview(testBinJPEG(t, 200, 150), turn, 192, 144); rotation != 6 {
		t.Fatal("IFD0 orientation was not inherited")
	}
	// A pre-rotated preview has its own dimensions and orientation.
	if _, rotation := matchingJPEGPreview(testBinJPEG(t, 150, 200), [2]int{6, 1}, 192, 144); rotation != 1 {
		t.Fatal("ignored IFD1 orientation")
	}
	for _, bad := range [][]byte{nil, testBinJPEG(t, 160, 120), testBinJPEG(t, 240, 240), testBinJPEG(t, 1028, 771)} {
		if src, _ := matchingJPEGPreview(bad, turn, 192, 144); src != nil {
			t.Fatal("accepted an undersized, cropped, oversized or damaged preview")
		}
	}
}

func testOrientedJPEG(t *testing.T, preview []byte) (*os.File, int64) {
	t.Helper()
	exif := testBinExif(binary.LittleEndian, preview)
	data := []byte("\xff\xd8\xff\xe1\x00\x00Exif\x00\x00")
	binary.BigEndian.PutUint16(data[4:], uint16(len(exif)+8))
	data = append(data, exif...)
	data = append(data, testBinJPEG(t, 800, 600)[2:]...)
	f, err := os.CreateTemp(t.TempDir(), "embedded-*.jpg")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	if _, err := f.Write(data); err != nil {
		t.Fatal(err)
	}
	return f, int64(len(data))
}

func TestBrowserJPEGEmbeddedOrientation(t *testing.T) {
	f, size := testOrientedJPEG(t, testBinJPEG(t, 240, 180))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := fastBrowserJPEG(ctx, f, size, 192, 192)
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(out))
	if err != nil || cfg.Width != 144 || cfg.Height != 192 || bytes.Contains(out, []byte("Exif")) {
		t.Fatalf("bad oriented preview: %+v %v", cfg, err)
	}
	if pos, err := f.Seek(0, io.SeekCurrent); err != nil || pos != size {
		t.Fatal("thumbnail disturbed the source handle")
	}
	if fastBrowserJPEG(ctx, f, size, 960, 960) != nil || fastBrowserJPEG(ctx, f, 33<<20, 192, 192) != nil {
		t.Fatal("unexpected fast path for an original-sized or oversized file")
	}
	huge := image.Config{Width: 6000, Height: 5000}
	if fastBrowserJPEGWithHeader(ctx, f, size, 192, 192, huge, jpegHeader{0xff, 0xd8}) != nil {
		t.Fatal("oversized image bypassed full decoder limits")
	}
	cancel()
	if fastBrowserJPEG(ctx, f, size, 192, 192) != nil {
		t.Fatal("cancelled read produced a thumbnail")
	}
}
