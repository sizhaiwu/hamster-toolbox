package main

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"os"
)

// Only replace the normal decoder when a smaller source can still fill the
// requested thumbnail. Keep the current file position and the caller's limits.
func fastBrowserJPEGWithHeader(ctx context.Context, f *os.File, size int64, maxW, maxH int, cfg image.Config, header jpegHeader) []byte {
	if ctx.Err() != nil || size < 4 || size > 32<<20 || maxW < 1 || maxH < 1 ||
		cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 24_000_000 ||
		(cfg.Width <= maxW && cfg.Height <= maxH) || len(header) < 2 || len(header) >= maxPhotoHeader ||
		header[0] != 0xff || header[1] != 0xd8 {
		return nil
	}
	ratio := min(float64(maxW)/float64(cfg.Width), float64(maxH)/float64(cfg.Height))
	w, h := max(1, int(float64(cfg.Width)*ratio)), max(1, int(float64(cfg.Height)*ratio))
	orientation, preview := jpegExifInfo(jpegHeaderTIFF(header))
	if len(preview) > 0 {
		if src, turn := matchingJPEGPreview(preview, orientation, w, h); src != nil {
			if (turn >= 5) != (orientation[0] >= 5) {
				maxW, maxH = maxH, maxW
			}
			return renderBrowserThumbnailSize(src, maxW, maxH, turn)
		}
	}
	src := scaledBrowserJPEG(ctx, f, size, cfg.Width, cfg.Height, w, h)
	if src == nil || ctx.Err() != nil {
		return nil
	}
	return renderBrowserThumbnailSize(src, maxW, maxH, orientation[0])
}

// A camera can store a smaller, pre-rotated or cropped picture in IFD1.
// Ignore crops and small previews instead of stretching them to fill a tile.
func matchingJPEGPreview(data []byte, orientation [2]int, w, h int) (image.Image, int) {
	turn := orientation[1]
	if turn == 0 {
		turn = orientation[0]
	}
	if (turn >= 5) != (orientation[0] >= 5) {
		w, h = h, w
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < w || cfg.Height < h || cfg.Width > 1024 || cfg.Height > 1024 {
		return nil, 0
	}
	if delta := cfg.Width*h - cfg.Height*w; delta < -max(cfg.Width, cfg.Height) || delta > max(cfg.Width, cfg.Height) {
		return nil, 0
	}
	src, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, 0
	}
	return src, turn
}
