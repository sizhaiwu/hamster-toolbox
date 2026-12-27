package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func testPhotoJPEG(t *testing.T, order binary.ByteOrder, orientation uint16) []byte {
	t.Helper()
	exif := testBinExif(order, testBinJPEG(t, 12, 8))
	order.PutUint16(exif[18:], orientation)
	data := []byte("\xff\xd8\xff\xe1\x00\x00Exif\x00\x00")
	binary.BigEndian.PutUint16(data[4:], uint16(len(exif)+8))
	data = append(data, exif...)
	return append(data, testBinJPEG(t, 600, 320)[2:]...)
}

func TestBrowserPhotoHeader(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "header")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	check := func(data []byte, w, h int) {
		t.Helper()
		if _, err := f.WriteAt(data, 0); err != nil {
			t.Fatal(err)
		}
		if x, y := browserPhotoHeader(f, int64(len(data))); x != w || y != h {
			t.Fatalf("got %dx%d, want %dx%d", x, y, w, h)
		}
		if offset, err := f.Seek(0, 1); err != nil || offset != 0 {
			t.Fatalf("file offset changed: %d, %v", offset, err)
		}
	}
	src := image.NewGray(image.Rect(0, 0, 57, 32))
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}
	check(buf.Bytes(), 57, 32)
	check(buf.Bytes()[:18], 0, 0)
	buf.Reset()
	if err := gif.Encode(&buf, src, nil); err != nil {
		t.Fatal(err)
	}
	check(buf.Bytes(), 57, 32)
	check(testBinJPEG(t, 42, 31), 42, 31)
	for _, order := range []binary.ByteOrder{binary.LittleEndian, binary.BigEndian} {
		check(testPhotoJPEG(t, order, 3), 600, 320)
		for _, o := range []uint16{5, 6, 7, 8} {
			check(testPhotoJPEG(t, order, o), 320, 600)
		}
	}
	// With SOF beyond the header limit, even a valid JPEG must fall back.
	block := append([]byte{0xff, 0xe2, 0xff, 0xfe}, make([]byte, 65532)...)
	j := append([]byte{0xff, 0xd8}, bytes.Repeat(block, 2)...)
	check(append(j, testBinJPEG(t, 32, 24)[2:]...), 0, 0)
	check(nil, 0, 0)
	check([]byte("not an image header"), 0, 0)

	le := binary.LittleEndian
	wp := make([]byte, 30)
	copy(wp, "RIFF")
	le.PutUint32(wp[4:], 22)
	copy(wp[8:], "WEBPVP8X")
	le.PutUint32(wp[16:], 10)
	le.PutUint32(wp[24:], 799)
	le.PutUint16(wp[27:], 599)
	check(wp, 800, 600)
	check(wp[:29], 0, 0)
	copy(wp[12:], "VP8L")
	wp[20] = 0x2f
	le.PutUint32(wp[21:], 799|599<<14)
	check(wp, 800, 600)
	copy(wp[12:], "VP8 ")
	wp[20] = 0
	copy(wp[23:], "\x9d\x01\x2a")
	le.PutUint16(wp[26:], 800)
	le.PutUint16(wp[28:], 600)
	check(wp, 800, 600)
	wp[23] = 0
	check(wp, 0, 0)
	bmp := make([]byte, 54)
	copy(bmp, "BM")
	le.PutUint32(bmp[14:], 40)
	le.PutUint32(bmp[18:], 200)
	le.PutUint32(bmp[22:], 128)
	le.PutUint16(bmp[26:], 1)
	check(bmp, 200, 128)
	le.PutUint32(bmp[22:], 1<<32-128)
	check(bmp, 200, 128)
	check(bmp[:30], 0, 0)
}

func TestBrowserPhotoHeaderMatchesOrientedThumbnail(t *testing.T) {
	dir := t.TempDir()
	b, err := newFileBrowser(dir, "photos")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "rotated.JPG")
	if err := os.WriteFile(path, testPhotoJPEG(t, binary.BigEndian, 6), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	key := browserMediaKey(f, st)
	b.storeDiskThumbnail(key, testBinJPEG(t, 600, 320))
	w, h := browserPhotoHeader(f, st.Size())
	rec := httptest.NewRecorder()
	b.thumbnail(rec, httptest.NewRequest("GET", "/files/thumb", nil), f, st, true, false, false)
	cfg, err := jpeg.DecodeConfig(rec.Body)
	if err != nil || cfg.Width != w || cfg.Height != h || w != 320 || h != 600 {
		t.Fatalf("full thumbnail %dx%d, header %dx%d: %v", cfg.Width, cfg.Height, w, h, err)
	}
}
