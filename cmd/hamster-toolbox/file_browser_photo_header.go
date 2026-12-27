package main

import (
	"bufio"
	"encoding/binary"
	"image"
	"io"
	"os"
)

const maxPhotoHeader = 128 << 10

// Capture only the JPEG prefix read by DecodeConfig. Most photos need just
// one read. Keep the thumbnail decoder free to read past a long metadata block.
type jpegHeader []byte

func (h *jpegHeader) Write(p []byte) (int, error) {
	if len(*h) < 2 || (*h)[0] == 0xff && (*h)[1] == 0xd8 {
		*h = append(*h, p[:min(len(p), maxPhotoHeader-len(*h))]...)
	}
	return len(p), nil
}

// browserPhotoHeader reads dimensions for layout without decoding pixels,
// running external tools or disturbing the offset of the verified handle.
func browserPhotoHeader(f *os.File, size int64) (width, height int) {
	if size < 12 {
		return 0, 0
	}
	r := bufio.NewReader(io.NewSectionReader(f, 0, min(size, maxPhotoHeader)))
	p, _ := r.Peek(30)
	if len(p) < 12 {
		return 0, 0
	}
	switch {
	case string(p[:4]) == "RIFF" && string(p[8:12]) == "WEBP":
		return webpPhotoHeader(p, size)
	case string(p[:2]) == "BM":
		return bmpPhotoHeader(p, size)
	}
	var header jpegHeader
	var reader io.Reader = r
	if p[0] == 0xff && p[1] == 0xd8 {
		reader = io.TeeReader(r, &header)
	}
	cfg, _, err := image.DecodeConfig(reader)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0
	}
	if jpegHeaderOrientation(header) >= 5 {
		return cfg.Height, cfg.Width
	}
	return cfg.Width, cfg.Height
}

func webpPhotoHeader(p []byte, size int64) (int, int) {
	if len(p) < 25 {
		return 0, 0
	}
	le := binary.LittleEndian
	riff := 8 + int64(le.Uint32(p[4:]))
	chunk := int64(le.Uint32(p[16:]))
	if riff > size || 20+chunk > riff {
		return 0, 0
	}
	switch string(p[12:16]) {
	case "VP8X":
		if len(p) >= 30 && chunk == 10 {
			// Canvas size minus one, two little-endian 24-bit integers.
			return 1 + int(le.Uint32(p[24:])&0xffffff), 1 + int(le.Uint32(p[26:])>>8)
		}
	case "VP8L":
		if chunk >= 5 && p[20] == 0x2f && p[24]>>5 == 0 {
			dims := le.Uint32(p[21:])
			return 1 + int(dims&0x3fff), 1 + int(dims>>14&0x3fff)
		}
	case "VP8 ":
		if len(p) >= 30 && chunk >= 10 && p[20]&1 == 0 && string(p[23:26]) == "\x9d\x01\x2a" {
			w, h := le.Uint16(p[26:])&0x3fff, le.Uint16(p[28:])&0x3fff
			if w > 0 && h > 0 {
				return int(w), int(h)
			}
		}
	}
	return 0, 0
}

func bmpPhotoHeader(p []byte, size int64) (int, int) {
	if len(p) < 26 {
		return 0, 0
	}
	le := binary.LittleEndian
	dib := le.Uint32(p[14:])
	if 14+int64(dib) > size {
		return 0, 0
	}
	switch dib {
	case 12: // BITMAPCOREHEADER
		w, h := le.Uint16(p[18:]), le.Uint16(p[20:])
		if w > 0 && h > 0 && le.Uint16(p[22:]) == 1 {
			return int(w), int(h)
		}
	case 40, 52, 56, 108, 124:
		w, h := int32(le.Uint32(p[18:])), int32(le.Uint32(p[22:]))
		if h < 0 { // top-down bitmap
			h = -h
		}
		if w > 0 && h > 0 && len(p) >= 30 && le.Uint16(p[26:]) == 1 {
			return int(w), int(h)
		}
	}
	return 0, 0
}
