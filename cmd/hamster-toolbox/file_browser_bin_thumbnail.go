package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/jpeg"
	"os"
)

// Decoders read in chunks. Stop a full image fallback when the corresponding
// list row leaves the viewport and its request is cancelled.
type binImageReader struct {
	ctx  context.Context
	file *os.File
}

func (r binImageReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.file.Read(p)
}

// Inspect only the bounded JPEG header of an already opened file. APP1 holds
// at most 64 KiB. Ignore maker notes, nested IFDs and non-JPEG previews.
func binJPEGPreview(f *os.File, size int64) (image.Image, int) {
	header := make([]byte, min(size, 128<<10))
	n, _ := f.ReadAt(header, 0)
	if n < 2 || header[0] != 0xff || header[1] != 0xd8 {
		return nil, 1
	}
	for p := header[2:n]; len(p) >= 4 && p[0] == 0xff && p[1] != 0xda; {
		end := 2 + int(binary.BigEndian.Uint16(p[2:4]))
		if end < 4 || end > len(p) {
			break
		}
		if p[1] == 0xe1 && bytes.HasPrefix(p[4:end], []byte("Exif\x00\x00")) {
			return binExifPreview(p[10:end])
		}
		p = p[end:]
	}
	return nil, 1
}

func binExifPreview(tiff []byte) (image.Image, int) {
	if len(tiff) < 8 {
		return nil, 1
	}
	var order binary.ByteOrder
	switch string(tiff[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return nil, 1
	}
	// Offsets are relative to the TIFF header, never to the source file.
	offset := int64(order.Uint32(tiff[4:]))
	orientation := [2]int{1, 0}
	var start, length int64
	for i := range 2 {
		if offset < 8 || offset+2 > int64(len(tiff)) {
			return nil, orientation[0]
		}
		count := int64(order.Uint16(tiff[offset:]))
		end := offset + 2 + 12*count
		if end+4 > int64(len(tiff)) {
			return nil, orientation[0]
		}
		for p := offset + 2; p < end; p += 12 {
			entry := tiff[p : p+12]
			if order.Uint32(entry[4:]) != 1 {
				continue
			}
			tag, typ := order.Uint16(entry), order.Uint16(entry[2:])
			switch {
			case tag == 0x112 && typ == 3:
				if value := int(order.Uint16(entry[8:])); value >= 1 && value <= 8 {
					orientation[i] = value
				}
			case i == 1 && tag == 0x201 && typ == 4:
				start = int64(order.Uint32(entry[8:]))
			case i == 1 && tag == 0x202 && typ == 4:
				length = int64(order.Uint32(entry[8:]))
			}
		}
		offset = int64(order.Uint32(tiff[end:]))
	}
	if start < 8 || length == 0 || start+length > int64(len(tiff)) {
		return nil, orientation[0]
	}
	payload := tiff[start : start+length]
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(payload))
	if err != nil || cfg.Width > 512 || cfg.Height > 512 || cfg.Width < 1 || cfg.Height < 1 {
		return nil, orientation[0]
	}
	src, err := jpeg.Decode(bytes.NewReader(payload))
	if err != nil {
		return nil, orientation[0]
	}
	if orientation[1] != 0 {
		return src, orientation[1]
	}
	return src, orientation[0]
}

// Map source pixels into the displayed orientation, including mirrored EXIF
// variants. The caller resamples first so we don't rotate a full-size bitmap.
func binOrientedPoint(x, y, w, h, orientation int) (int, int) {
	if orientation == 2 || orientation == 3 || orientation == 7 || orientation == 8 {
		x = w - 1 - x
	}
	if orientation == 3 || orientation == 4 || orientation == 6 || orientation == 7 {
		y = h - 1 - y
	}
	if orientation >= 5 {
		return y, x
	}
	return x, y
}
