package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

var previewSizes = [...]struct {
	mode string
	edge int
}{{"small", 64}, {"dense", 96}, {"medium", 128}, {"grid", 160}, {"large", 224}, {"retina", 320}}

func sheetCacheKey(mode string, rows int, key string) string {
	return "sheet:" + mode + ":" + strconv.Itoa(rows) + ":" + key
}

func diskSheetName(key string) string {
	sum := sha256.Sum256([]byte("frames-v1\x00" + key))
	return hex.EncodeToString(sum[:]) + sheetSuffix
}

// Keep the duration with the sheet so a warm hit on a short video never
// requires another media probe. Strip the private header before serving.
func packSheet(jpeg []byte, span float64) []byte {
	data := make([]byte, 8+len(jpeg))
	copy(data, "HTS1")
	binary.LittleEndian.PutUint32(data[4:], uint32(span*1000))
	copy(data[8:], jpeg)
	return data
}
func validSheet(data []byte) bool {
	return len(data) > 11 && string(data[:4]) == "HTS1" && data[8] == 0xff && data[9] == 0xd8 && data[len(data)-2] == 0xff && data[len(data)-1] == 0xd9
}

func (b *fileBrowser) hoverBrowserVideo(w http.ResponseWriter, r *http.Request, f *os.File, st os.FileInfo, local bool) {
	if browserFileKind(f, st) != "video" {
		fail(w, errors.New("请选择视频文件"))
		return
	}
	mode := r.URL.Query().Get("sheet")
	seconds := 6
	if raw := r.URL.Query().Get("seconds"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 15 {
			http.Error(w, "预览时长须为 1–15 秒", http.StatusBadRequest)
			return
		}
		seconds = n
	}
	edge, first := 0, 0
	if mode != "" {
		for i, size := range previewSizes {
			if size.mode == mode {
				edge, first = size.edge, i
				break
			}
		}
		if edge == 0 {
			http.Error(w, "预览尺寸无效", http.StatusBadRequest)
			return
		}
	}
	sheet := edge > 0
	rows := min(6, seconds+1)
	if raw := r.URL.Query().Get("rows"); sheet && raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 2 || n > 6 {
			http.Error(w, "预览尺寸无效", http.StatusBadRequest)
			return
		}
		rows = n
	}
	mime, name := "video/mp4", "preview.mp4"
	if sheet {
		mime, name = "image/jpeg", "frames.jpg"
	}
	w.Header().Set("Content-Type", mime)
	if r.Method == http.MethodHead {
		return // Probing headers must not launch FFmpeg.
	}
	state, key := b.mediaState(), browserMediaKey(f, st)
	cache := state.hover
	if seconds != 6 {
		key = strconv.Itoa(seconds) + ":" + key
	}
	if sheet {
		cache = state.sheets
		cache.resize(b.thumbnailConfig().sheetMB << 20)
		// The frame count and duration must match. Larger sheets can be downscaled by the client.
	}
	serve := func(data []byte) {
		if sheet {
			if span := binary.LittleEndian.Uint32(data[4:8]); span > 0 && span < uint32(seconds*1000) {
				w.Header().Set("X-Preview-Duration", strconv.FormatFloat(float64(span)/1000, 'f', 3, 64))
			}
			data = data[8:]
		}
		http.ServeContent(w, r, name, st.ModTime(), bytes.NewReader(data))
	}
	revision := cache.revision()
	if sheet {
		hit := func(data []byte, actual int, kind string) {
			w.Header().Set("X-Preview-Edge", strconv.Itoa(actual))
			w.Header().Set("X-Preview-Cache", kind)
			switch kind {
			case "memory":
				b.previewStats.memory.Add(1)
			case "disk":
				b.previewStats.disk.Add(1)
			case "generated":
				b.previewStats.generated.Add(1)
			}
			serve(data)
		}
		sizes := previewSizes[first:]
		keys := make([]string, len(sizes))
		for i, size := range sizes {
			keys[i] = sheetCacheKey(size.mode, rows, key)
			if data, ok := cache.get(keys[i]); ok {
				hit(data, size.edge, "memory")
				return
			}
		}
		names := make([]string, len(keys))
		for i, k := range keys {
			names[i] = diskSheetName(k)
		}
		generation := state.thumbnailSettings.generation.Load()
		if data, i := b.readPreviewCandidates(names, sheetSuffix); i >= 0 {
			cache.store(revision, keys[i], data, len(data))
			hit(data, sizes[i].edge, "disk")
			return
		}
		// Equal requests from different panes share one decoder. The owner
		// writes the result after sending the response, outside decoder slots.
		produced := false
		data := state.sheetJobs.load(r.Context(), keys[0], func(ctx context.Context) []byte {
			if cached, ok := cache.get(keys[0]); ok {
				return cached
			}
			if ctx.Err() != nil {
				return nil
			}
			result := b.generateBrowserSheet(ctx, f, st, edge, seconds, rows)
			if len(result) == 0 || ctx.Err() != nil {
				return nil
			}
			produced = true
			cache.store(revision, keys[0], result, len(result))
			return result
		})
		if r.Context().Err() == nil {
			if len(data) == 0 {
				http.Error(w, "无法生成视频预览", http.StatusUnprocessableEntity)
				return
			}
			if produced {
				hit(data, edge, "generated")
				_ = http.NewResponseController(w).Flush()
			} else {
				hit(data, edge, "shared")
			}
		}
		if produced {
			b.writePreviewForSource(names[0], sheetSuffix, data, generation, f.Name())
		}
		return
	}
	if data, ok := cache.get(key); ok {
		serve(data)
		return
	}
	// A separate single slot keeps hovering from occupying full-video playback slots.
	select {
	case state.hoverSlots <- struct{}{}:
		defer func() { <-state.hoverSlots }()
	default:
		http.Error(w, "正在生成其他悬停预览，请稍后重试", http.StatusTooManyRequests)
		return
	}
	if data, ok := state.hover.get(key); ok {
		serve(data)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if _, err := b.probeBrowserMedia(ctx, f, st); err != nil {
		browserFail(w, local, err)
		return
	}
	data, err := toolbox.BrowserVideoHover(ctx, b.thumbnailProgram(), f, seconds)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	cache.store(revision, key, data, len(data))
	serve(data)
}
