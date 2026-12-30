package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserSheetQueueKeepsSmallWorkerFree(t *testing.T) {
	f, err := os.Create(filepath.Join(t.TempDir(), "large.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		b := &fileBrowser{}
		state := b.mediaState()
		state.info.put(browserMediaKey(f, st), toolbox.BrowserMediaInfo{Width: 3840, Height: 2160}, 1)
		state.sheetSlots = make(chan struct{}, 2)
		state.largeSheetSlots = make(chan struct{}, 1)
		state.largeSheetSlots <- struct{}{}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		done := make(chan struct{})
		go func() {
			defer close(done)
			b.generateBrowserSheet(ctx, f, st, 128, 6, 6)
		}()
		synctest.Wait()
		if len(state.sheetSlots) != 0 {
			t.Error("a queued 4K request held an ordinary decode slot")
		}
		cancel()
		<-done
		if len(state.sheetSlots) != 0 || len(state.largeSheetSlots) != 1 {
			t.Fatal("cancellation changed another job's slots")
		}
	})
}
