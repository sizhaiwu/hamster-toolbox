package main

import (
	"context"
	"os"
	"time"
)

// Large frames must wait for their own budget before competing for a worker.
// Neither probing, waiting for the large-frame budget nor disk writes occupy
// decoder slots. The decode timeout only starts once a worker is available.
func (b *fileBrowser) generateBrowserSheet(ctx context.Context, f *os.File, st os.FileInfo, edge, seconds, rows int) []byte {
	info, err := b.probeBrowserMedia(ctx, f, st)
	if err != nil || ctx.Err() != nil {
		return nil
	}
	state := b.mediaState()
	if int64(info.Width)*int64(info.Height) > 1920*1080 {
		select {
		case state.largeSheetSlots <- struct{}{}:
			defer func() { <-state.largeSheetSlots }()
		case <-ctx.Done():
			return nil
		}
	}
	select {
	case state.sheetSlots <- struct{}{}:
		defer func() { <-state.sheetSlots }()
	case <-ctx.Done():
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	result, err := state.sheetDecoder.Sheet(ctx, b.thumbnailProgram(), f, info, edge, seconds, rows)
	if err != nil || ctx.Err() != nil {
		return nil
	}
	return packSheet(result, min(float64(seconds), info.Duration))
}
