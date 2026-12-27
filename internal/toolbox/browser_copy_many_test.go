package toolbox

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func BenchmarkBrowserCopySmall(b *testing.B) {
	root := b.TempDir()
	src := filepath.Join(root, "source")
	if err := os.Mkdir(src, 0700); err != nil {
		b.Fatal(err)
	}
	data := make([]byte, 4096)
	for i := range 1000 {
		if err := os.WriteFile(filepath.Join(src, fmt.Sprint(i)), data, 0600); err != nil {
			b.Fatal(err)
		}
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := range b.N {
		if err := BrowserCopy(context.Background(), src, filepath.Join(root, fmt.Sprint(i)), false, func(int64, int64) {}); err != nil {
			b.Fatal(err)
		}
	}
}

func TestBrowserCopyPauseCancelAndProgress(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "src"), filepath.Join(root, "dst")
	if err := os.Mkdir(src, 0700); err != nil {
		t.Fatal(err)
	}
	for i := range 32 {
		if err := os.WriteFile(filepath.Join(src, fmt.Sprint(i)), []byte("123"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, stop := range []bool{true, false} {
		ctrl := new(BrowserTransferControl)
		ctx, cancel := context.WithCancel(ctrl.Context(context.Background()))
		var processed int64
		ctx = WithBrowserTransferPhase(ctx, func(phase string, n, total int64) {
			if phase == "files" {
				if n != processed+1 || total != 32 {
					t.Errorf("invalid completed file count %d -> %d/%d", processed, n, total)
				}
				processed = n
			}
		})
		paused, done := make(chan struct{}), make(chan error, 1)
		go func() {
			var prev int64
			done <- BrowserCopy(ctx, src, dst, false, func(n, total int64) {
				if n < prev || n > total || total != 96 {
					t.Errorf("invalid progress %d %d %d", prev, n, total)
				}
				if n > 0 && prev == 0 {
					ctrl.Pause(true)
					close(paused)
				}
				prev = n
			})
		}()
		select {
		case <-paused:
		case err := <-done:
			t.Fatal(err)
		case <-time.After(10 * time.Second):
			t.Fatal("pause unreachable")
		}
		select {
		case <-done:
			t.Fatal("pause ignored")
		case <-time.After(35 * time.Millisecond):
		}
		if stop {
			cancel()
		} else {
			ctrl.Pause(false)
		}
		select {
		case err := <-done:
			if (err != nil) != stop {
				t.Fatal(err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("blocked workers")
		}
		cancel()
		if !stop && processed != 32 {
			t.Fatalf("reported %d of 32 files", processed)
		}
		if _, err := os.Stat(dst); os.IsNotExist(err) != stop {
			t.Fatal(err)
		}
		if leftovers, _ := filepath.Glob(filepath.Join(root, ".toolbox-copy-*")); len(leftovers) > 0 {
			t.Fatal(leftovers)
		}
	}
}
