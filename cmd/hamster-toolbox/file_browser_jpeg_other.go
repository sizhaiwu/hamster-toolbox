//go:build !windows

package main

import (
	"context"
	"image"
	"os"
)

func scaledBrowserJPEG(context.Context, *os.File, int64, int, int, int, int) image.Image {
	return nil
}
