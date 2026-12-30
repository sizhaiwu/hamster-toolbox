package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func testBinJPEG(t testing.TB, width, height int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, width, height)), nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func testBinExif(order binary.ByteOrder, thumb []byte) []byte {
	// TIFF header followed by IFD0 (orientation) and IFD1 (JPEG offset/size).
	data := make([]byte, 56)
	copy(data, "II")
	if order == binary.BigEndian {
		copy(data, "MM")
	}
	order.PutUint16(data[2:], 42)
	order.PutUint32(data[4:], 8)
	order.PutUint16(data[8:], 1)
	order.PutUint16(data[10:], 0x112)
	order.PutUint16(data[12:], 3)
	order.PutUint32(data[14:], 1)
	order.PutUint16(data[18:], 6)
	order.PutUint32(data[22:], 26)
	order.PutUint16(data[26:], 2)
	for i, value := range []int{len(data), len(thumb)} {
		entry := data[28+i*12:]
		order.PutUint16(entry, uint16(0x201+i))
		order.PutUint16(entry[2:], 4)
		order.PutUint32(entry[4:], 1)
		order.PutUint32(entry[8:], uint32(value))
	}
	return append(data, thumb...)
}

func TestBinExifPreview(t *testing.T) {
	thumb := testBinJPEG(t, 160, 80)
	for _, order := range []binary.ByteOrder{binary.LittleEndian, binary.BigEndian} {
		data := testBinExif(order, thumb)
		img, o := binExifPreview(data)
		if img == nil || o != 6 || img.Bounds().Dx() != 160 {
			t.Fatal("missing embedded preview")
		}
		for i := 0; i < len(data); i++ {
			if img, _ := binExifPreview(data[:i]); img != nil {
				t.Fatal("accepted truncated preview", i)
			}
		}
		order.PutUint32(data[36:], 0xffffffff)
		if img, _ := binExifPreview(data); img != nil {
			t.Fatal("accepted invalid offset")
		}
	}
	if img, _ := binExifPreview(testBinExif(binary.BigEndian, testBinJPEG(t, 513, 64))); img != nil {
		t.Fatal("accepted oversized preview")
	}
	for i, point := range []image.Point{{0, 0}, {2, 0}, {2, 1}, {0, 1}, {0, 0}, {1, 0}, {1, 2}, {0, 2}} {
		x, y := binOrientedPoint(0, 0, 3, 2, i+1)
		if point != image.Pt(x, y) {
			t.Fatal("wrong orientation", i+1)
		}
	}
}

func TestBinSmallThumbnail(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows Shell")
	}
	b, err := newFileBrowser(t.TempDir(), "local")
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "$Recycle.Bin", "S-1-test")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "$Rsample.jpg")
	exif := testBinExif(binary.LittleEndian, testBinJPEG(t, 160, 80))
	data := []byte("\xff\xd8\xff\xe1\x00\x00Exif\x00\x00")
	binary.BigEndian.PutUint16(data[4:], uint16(len(exif)+8))
	data = append(data, exif...)
	data = append(data, testBinJPEG(t, 960, 540)[2:]...)
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	b.binMedia = extractBinMedia([]explorerBinItem{{Key: "example", Kind: "image", MediaPath: path}})
	request := func(option string, wantWidth, wantHeight int) {
		t.Helper()
		r := httptest.NewRequest("GET", "/files/bin-thumb?key=example"+option, nil)
		r.RemoteAddr = "127.0.0.1:4567"
		w := httptest.NewRecorder()
		b.dispatch(w, r, true, "bin-thumb")
		cfg, e := jpeg.DecodeConfig(bytes.NewReader(w.Body.Bytes()))
		if e != nil || cfg.Width != wantWidth || cfg.Height != wantHeight || bytes.Contains(w.Body.Bytes(), []byte("Exif")) || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("bad preview %q: %v, %v", option, cfg, e)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequestWithContext(ctx, "GET", "/files/bin-thumb?key=example&small=1", nil)
	r.RemoteAddr = "127.0.0.1:4567"
	w := httptest.NewRecorder()
	b.dispatch(w, r, true, "bin-thumb")
	if w.Body.Len() != 0 || len(b.mediaState().thumbnails.items) != 0 {
		t.Fatal("cancelled preview was rendered")
	}
	request("&small=1", 48, 96)
	request("&small=1", 48, 96)
	request("", 360, 640)
	request("&small=1", 48, 96)
	b.mediaState().thumbnails.clear()
	request("", 360, 640)
	request("&small=1", 360, 640) // Reuse the larger icon already in memory.
}
