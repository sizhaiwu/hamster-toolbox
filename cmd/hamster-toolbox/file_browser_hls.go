package main

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

const browserHLSSegmentSeconds = 6
const browserHLSMaxTime = 7 * 24 * 3600

func (b *fileBrowser) playBrowserHLS(w http.ResponseWriter, r *http.Request, f *os.File, st os.FileInfo, local, playlist bool) {
	query := r.URL.Query()
	mode := toolbox.BrowserPlaybackMode(query.Get("mode"))
	start, err := strconv.ParseFloat(query.Get("start"), 64)
	if !mode.LowBandwidth() || err != nil || !(start >= 0 && start < browserHLSMaxTime) || browserFileKind(f, st) != "video" {
		http.Error(w, "低带宽播放参数无效", http.StatusBadRequest)
		return
	}
	info, err := b.probeBrowserMedia(r.Context(), f, st)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	if info.Duration <= start || info.Duration > browserHLSMaxTime {
		http.Error(w, "无法获取有效的播放时长", http.StatusUnprocessableEntity)
		return
	}
	remaining := info.Duration - start
	segments := int(math.Ceil(remaining / browserHLSSegmentSeconds))
	// Avoid a tiny tail segment with too little data for an independent frame.
	if segments > 1 && remaining-float64((segments-1)*browserHLSSegmentSeconds) < .25 {
		segments--
	}
	segmentDuration := func(index int) float64 {
		if index == segments-1 {
			return remaining - float64(index*browserHLSSegmentSeconds)
		}
		return browserHLSSegmentSeconds
	}
	w.Header().Set("Cache-Control", "no-store")
	if playlist {
		segmentQuery := url.Values{
			"path":  {query.Get("path")},
			"mode":  {string(mode)},
			"start": {strconv.FormatFloat(start, 'f', 3, 64)},
		}
		if root := query.Get("root"); root != "" {
			segmentQuery.Set("root", root)
		}
		// Bound the manifest even for unusually long paths or recordings.
		if segments*(len(segmentQuery.Encode())+80) > 8<<20 {
			http.Error(w, "播放清单过大", http.StatusUnprocessableEntity)
			return
		}
		var body strings.Builder
		body.WriteString("#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n")
		for segment := 0; segment < segments; segment++ {
			if segment > 0 {
				// Each independently encoded segment starts a fresh timestamp sequence.
				body.WriteString("#EXT-X-DISCONTINUITY\n")
			}
			segmentQuery.Set("segment", strconv.Itoa(segment))
			fmt.Fprintf(&body, "#EXTINF:%.6f,\nmedia-play.ts?%s\n", segmentDuration(segment), segmentQuery.Encode())
		}
		body.WriteString("#EXT-X-ENDLIST\n")
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("X-Accel-Buffering", "no")
		http.ServeContent(w, r, "preview.m3u8", time.Time{}, strings.NewReader(body.String()))
		return
	}

	segment, err := strconv.Atoi(query.Get("segment"))
	if err != nil || segment < 0 || segment >= segments {
		http.Error(w, "播放分段无效", http.StatusBadRequest)
		return
	}
	segmentStart := start + float64(segment*browserHLSSegmentSeconds)
	duration := segmentDuration(segment)
	state := b.mediaState()
	program := b.thumbnailProgram()
	key := fmt.Sprintf("%s\x00%s\x00%s\x00%.3f\x00%.3f", browserMediaKey(f, st), program, mode, segmentStart, duration)
	revision := state.hls.revision()
	data, ok := state.hls.get(key)
	if !ok {
		wait, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		defer cancel()
		select {
		case state.playSlots <- struct{}{}:
			defer func() { <-state.playSlots }()
		case <-wait.Done():
			if r.Context().Err() == nil {
				http.Error(w, "转码已达到 2 路，请关闭其他兼容或低带宽预览后重试", http.StatusTooManyRequests)
			}
			return
		}
		if data, ok = state.hls.get(key); !ok {
			ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
			defer cancel()
			data, err = toolbox.BrowserHLSSegment(ctx, program, f, segmentStart, duration, mode)
			if err != nil {
				browserFail(w, local, err)
				return
			}
			state.hls.store(revision, key, data, len(data))
		}
	}
	w.Header().Set("Content-Type", "video/mp2t")
	http.ServeContent(w, r, "preview.ts", time.Time{}, bytes.NewReader(data))
}
