package main

import (
	"bytes"
	"context"
	"image/jpeg"
	"os"
	"os/exec"
	"time"
)

// Keep video providers separate from interactive context menus. Concurrency
// is already bounded by thumbSlots. A stuck provider only loses its worker.
var videoCoverWorkers = shellReadPool{ttl: 10 * time.Second, action: "video-cover"}

func readVideoCover(ctx context.Context, f *os.File, st os.FileInfo) []byte {
	// Windows Shell accepts a path, not a file descriptor. Never associate
	// a replacement's thumbnail with the original file's cache key.
	unchanged := func() bool {
		current, err := os.Lstat(f.Name())
		return err == nil && current.Mode().IsRegular() && current.Size() == st.Size() &&
			current.ModTime().Equal(st.ModTime()) && os.SameFile(current, st)
	}
	exe, err := os.Executable()
	if err != nil || ctx.Err() != nil || !unchanged() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	cmd := exec.Command(exe, "explorer-shell-worker")
	configureExplorerShell(cmd)
	result, err := videoCoverWorkers.read(ctx, cmd, []string{f.Name()})
	if err != nil || len(result.Cover) == 0 || len(result.Cover) > 2<<20 || !unchanged() {
		return nil
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(result.Cover))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 640 || cfg.Height > 480 {
		return nil
	}
	return result.Cover
}
