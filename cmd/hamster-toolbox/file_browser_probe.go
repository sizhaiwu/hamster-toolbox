package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type browserProbeResult struct {
	info toolbox.BrowserMediaInfo
	err  error
}

// Bind the record to this file revision and probe format without storing
// plaintext paths. A damaged or misplaced cache file is just a cache miss.
const browserProbeHeader = "HTM1"

func browserProbeDigest(key string, payload []byte) []byte {
	sum := sha256.New()
	sum.Write([]byte(key))
	sum.Write(payload)
	return sum.Sum(nil)
}

func encodeBrowserProbe(key string, info toolbox.BrowserMediaInfo) []byte {
	payload, err := json.Marshal(info)
	if err != nil || len(payload)+len(browserProbeHeader)+sha256.Size > 64<<10 {
		return nil
	}
	record := append([]byte(browserProbeHeader), browserProbeDigest(key, payload)...)
	return append(record, payload...)
}

func decodeBrowserProbe(key string, record []byte) (toolbox.BrowserMediaInfo, bool) {
	var info toolbox.BrowserMediaInfo
	const offset = len(browserProbeHeader) + sha256.Size
	if len(record) <= offset || len(record) > 64<<10 || string(record[:len(browserProbeHeader)]) != browserProbeHeader {
		return info, false
	}
	payload := record[offset:]
	if !bytes.Equal(record[len(browserProbeHeader):offset], browserProbeDigest(key, payload)) ||
		json.Unmarshal(payload, &info) != nil || info.Validate() != nil {
		return toolbox.BrowserMediaInfo{}, false
	}
	return info, true
}

func (b *fileBrowser) cachedBrowserProbe(ctx context.Context, key string, probe func(context.Context) (toolbox.BrowserMediaInfo, error)) (toolbox.BrowserMediaInfo, error) {
	state := b.mediaState()
	if info, ok := state.info.get(key); ok {
		return info, nil
	}
	revision := state.info.revision()
	generation := state.thumbnailSettings.generation.Load()
	result := state.probeJobs.load(ctx, key, func(work context.Context) browserProbeResult {
		// Other readers may have finished between the fast path and joining.
		if info, ok := state.info.get(key); ok {
			return browserProbeResult{info: info}
		}
		if data, ok := b.readDiskMetadata(key); ok {
			if info, valid := decodeBrowserProbe(key, data); valid {
				state.info.store(revision, key, info, 1)
				return browserProbeResult{info: info}
			}
		}
		select {
		case state.probeSlots <- struct{}{}:
		case <-work.Done():
			return browserProbeResult{err: work.Err()}
		}
		probeCtx, cancel := context.WithTimeout(work, 12*time.Second)
		info, err := probe(probeCtx)
		cancel()
		<-state.probeSlots
		if err != nil {
			return browserProbeResult{err: err}
		}
		if work.Err() == nil {
			state.info.store(revision, key, info, 1)
			if data := encodeBrowserProbe(key, info); data != nil {
				b.writeDiskMetadata(key, data, generation)
			}
		}
		return browserProbeResult{info: info}
	})
	if ctx.Err() != nil {
		return toolbox.BrowserMediaInfo{}, ctx.Err()
	}
	return result.info, result.err
}
