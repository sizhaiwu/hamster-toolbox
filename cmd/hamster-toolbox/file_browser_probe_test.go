package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserProbeDiskReuse(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(t.TempDir(), "test.mp4")
	writeKey := func(content string) string {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		f, err := toolbox.BrowseOpen(path)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			t.Fatal(err)
		}
		return browserMediaKey(f, st)
	}
	open := func() *fileBrowser {
		t.Helper()
		b, err := newFileBrowser(dir, "owner")
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	expected := toolbox.BrowserMediaInfo{Duration: 1.75, Container: "mov,mp4", VideoCodec: "h264", Width: 1920, Height: 1080, AudioCodec: "aac", AudioChannels: 2}
	probes := 0
	check := func(b *fileBrowser, key string, want int) {
		t.Helper()
		info, err := b.cachedBrowserProbe(t.Context(), key, func(context.Context) (toolbox.BrowserMediaInfo, error) {
			probes++
			return expected, nil
		})
		if err != nil || info != expected || probes != want {
			t.Fatalf("expected %d probes, got %d, info %+v, err %v", want, probes, info, err)
		}
	}
	key := writeKey("original")
	b := open()
	check(b, key, 1)
	check(b, key, 1)
	check(open(), key, 1)
	data, ok := b.readDiskMetadata(key)
	if !ok || bytes.Contains(data, []byte("test.mp4")) {
		t.Fatal("missing record or leaked source path")
	}
	data[len(data)-2] ^= 1
	b.writeDiskMetadata(key, data, b.mediaState().thumbnailSettings.generation.Load())
	check(open(), key, 2)
	newKey := writeKey("changed size")
	check(open(), newKey, 3)
	if _, ok := decodeBrowserProbe(newKey, encodeBrowserProbe(key, expected)); ok {
		t.Fatal("record belongs to a different revision")
	}
	expected.Width = 20_000
	if _, ok := decodeBrowserProbe(key, encodeBrowserProbe(key, expected)); ok {
		t.Fatal("oversized video accepted from disk")
	}
}

func TestBrowserProbeCoalescing(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	state := b.mediaState()
	ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
	defer stop()
	parent, cancel := context.WithCancel(ctx)
	defer cancel()
	const key = "test-clip"
	var probes atomic.Int32
	release := make(chan struct{})
	want := toolbox.BrowserMediaInfo{Duration: 42, VideoCodec: "hevc", Width: 3840, Height: 2160}
	probe := func(work context.Context) (toolbox.BrowserMediaInfo, error) {
		probes.Add(1)
		select {
		case <-work.Done():
			return toolbox.BrowserMediaInfo{}, work.Err()
		case <-release:
			return want, nil
		}
	}
	call := func(reader context.Context) <-chan browserProbeResult {
		out := make(chan browserProbeResult, 1)
		go func() {
			info, err := b.cachedBrowserProbe(reader, key, probe)
			out <- browserProbeResult{info, err}
		}()
		return out
	}
	waitReaders := func(n int) {
		t.Helper()
		for {
			state.probeJobs.mu.Lock()
			job := state.probeJobs.jobs[key]
			ok := job != nil && job.users == n
			state.probeJobs.mu.Unlock()
			if ok {
				return
			}
			if ctx.Err() != nil {
				t.Fatalf("timed out waiting for %d readers", n)
			}
			time.Sleep(time.Millisecond)
		}
	}
	leader := call(parent)
	waitReaders(1)
	follower := call(ctx)
	waitReaders(2)
	cancel()
	waitReaders(1)
	close(release)
	if result := <-leader; !errors.Is(result.err, context.Canceled) {
		t.Fatal("canceled reader was not canceled", result)
	}
	if result := <-follower; result.err != nil || result.info != want || probes.Load() != 1 {
		t.Fatal("remaining reader lost the shared result", result, probes.Load())
	}
	only, cancelOnly := context.WithCancel(ctx)
	defer cancelOnly()
	_, err = b.cachedBrowserProbe(only, "second", func(work context.Context) (toolbox.BrowserMediaInfo, error) {
		cancelOnly()
		<-work.Done()
		return toolbox.BrowserMediaInfo{}, work.Err()
	})
	if !errors.Is(err, context.Canceled) || len(state.probeSlots) != 0 {
		t.Fatal("canceled probe retained a slot", err)
	}
	if _, ok := state.info.get("second"); ok {
		t.Fatal("canceled probe populated the cache")
	}
}
