package main

import (
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type browserCacheEntry[T any] struct {
	Value   T
	Bytes   int
	recency *list.Element
}

func browserVideoMIME(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4", ".m4v", ".f4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".mkv":
		return "video/x-matroska"
	case ".webm":
		return "video/webm"
	case ".avi", ".divx":
		return "video/x-msvideo"
	case ".ts", ".mts", ".m2ts":
		return "video/mp2t"
	case ".mpg", ".mpeg", ".mpe", ".vob", ".m2v":
		return "video/mpeg"
	case ".wmv", ".asf":
		return "video/x-ms-asf"
	case ".flv":
		return "video/x-flv"
	case ".3gp":
		return "video/3gpp"
	case ".3g2":
		return "video/3gpp2"
	case ".ogv":
		return "video/ogg"
	default:
		return "application/octet-stream"
	}
}

type browserMediaCache[T any] struct {
	mu                  sync.Mutex
	generation          uint64
	items               map[string]browserCacheEntry[T]
	bytes, limit, count int
	recency             list.List
}

func newBrowserMediaCache[T any](count, limit int) *browserMediaCache[T] {
	return &browserMediaCache[T]{items: map[string]browserCacheEntry[T]{}, count: count, limit: limit}
}
func (c *browserMediaCache[T]) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.generation++
	c.items = map[string]browserCacheEntry[T]{}
	c.recency.Init()
	c.bytes = 0
}
func (c *browserMediaCache[T]) get(key string) (T, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.items[key]
	if ok {
		c.recency.MoveToFront(item.recency)
	}
	return item.Value, ok
}
func (c *browserMediaCache[T]) put(key string, value T, size int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.putLocked(key, value, size)
}
func (c *browserMediaCache[T]) putLocked(key string, value T, size int) {
	if size > c.limit {
		return
	}
	if old, ok := c.items[key]; ok {
		c.bytes -= old.Bytes
		c.recency.Remove(old.recency)
		delete(c.items, key)
	}
	c.trimLocked(c.count-1, c.limit-size)
	c.items[key] = browserCacheEntry[T]{value, size, c.recency.PushFront(key)}
	c.bytes += size
}
func (c *browserMediaCache[T]) trimLocked(count, limit int) {
	for len(c.items) > count || c.bytes > limit {
		oldest := c.recency.Remove(c.recency.Back()).(string)
		c.bytes -= c.items[oldest].Bytes
		delete(c.items, oldest)
	}
}

type browserMediaState struct {
	thumbnailJobs                     browserThumbnailJobs
	sheetJobs                         browserThumbnailJobs
	probeJobs                         browserMediaJobs[browserProbeResult]
	sheetDecoder                      toolbox.BrowserSheetDecoder
	sheetSlots, largeSheetSlots       chan struct{}
	thumbnailSettings                 browserThumbnailSettings
	probeSlots, playSlots, imageSlots chan struct{}
	hoverSlots, photoSlots            chan struct{}
	info                              *browserMediaCache[toolbox.BrowserMediaInfo]
	thumbnails, images                *browserMediaCache[[]byte]
	hover, sheets                     *browserMediaCache[[]byte]
	hls                               *browserMediaCache[[]byte]
}

func (b *fileBrowser) mediaState() *browserMediaState {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.media == nil {
		b.media = &browserMediaState{probeSlots: make(chan struct{}, 2), playSlots: make(chan struct{}, 2), imageSlots: make(chan struct{}, 2), info: newBrowserMediaCache[toolbox.BrowserMediaInfo](1024, 1024), thumbnails: newBrowserMediaCache[[]byte](4096, 16<<20), images: newBrowserMediaCache[[]byte](12, 32<<20)}
		b.media.hoverSlots = make(chan struct{}, 1)
		// Each sheet runs a two-thread decoder. Leave capacity for the
		// foreground player, thumbnails and other toolbox tasks.
		workers := min(4, max(1, runtime.GOMAXPROCS(0)/3))
		b.media.sheetSlots = make(chan struct{}, workers)
		b.media.largeSheetSlots = make(chan struct{}, max(1, workers/2))
		b.media.photoSlots = make(chan struct{}, 2)
		b.media.hover = newBrowserMediaCache[[]byte](24, 16<<20)
		b.media.sheets = newBrowserMediaCache[[]byte](256, 16<<20)
		b.media.hls = newBrowserMediaCache[[]byte](48, 24<<20)
	}
	return b.media
}
func browserMediaKey(f *os.File, st os.FileInfo) string {
	return fmt.Sprintf("%s\x00%d\x00%d", f.Name(), st.Size(), st.ModTime().UnixNano())
}
func (b *fileBrowser) browserProbeProgram() string {
	for _, program := range b.thumbnailConfig().probe {
		if found, err := exec.LookPath(program); err == nil {
			return found
		}
	}
	return toolbox.DefaultConfig().FFprobe
}
func (b *fileBrowser) probeBrowserMedia(ctx context.Context, f *os.File, st os.FileInfo) (toolbox.BrowserMediaInfo, error) {
	// Only join after the route has authorized and pinned this request's file.
	return b.cachedBrowserProbe(ctx, browserMediaKey(f, st), func(work context.Context) (toolbox.BrowserMediaInfo, error) {
		return toolbox.ProbeBrowserMedia(work, b.browserProbeProgram(), f)
	})
}
func (b *fileBrowser) mediaInfo(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Path        string
		Lightweight bool
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		fail(w, errors.New("媒体路径无效"))
		return
	}
	p, scope, err := b.resolve(r, local, false, req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	f, err := toolbox.BrowseOpen(p)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || browserFileKind(f, st) != "video" {
		fail(w, errors.New("请选择视频文件"))
		return
	}
	if scope != nil {
		if _, err = scope.Resolve(req.Path, false); err != nil {
			browserFail(w, false, err)
			return
		}
	}
	if req.Lightweight {
		send(w, map[string]bool{"Fragmented": toolbox.BrowserFragmentedMP4(f)})
		return
	}
	info, err := b.probeBrowserMedia(r.Context(), f, st)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	send(w, info)
}

type browserStreamWriter struct {
	w       http.ResponseWriter
	started bool
}

func (s *browserStreamWriter) Write(data []byte) (int, error) {
	if !s.started {
		s.w.Header().Set("Content-Type", "video/mp4")
		s.w.Header().Set("Accept-Ranges", "none")
		s.w.Header().Set("X-Accel-Buffering", "no")
		s.w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'")
		s.started = true
	}
	_ = http.NewResponseController(s.w).SetWriteDeadline(time.Now().Add(30 * time.Second))
	n, err := s.w.Write(data)
	if flush, ok := s.w.(http.Flusher); ok {
		flush.Flush()
	}
	return n, err
}
func (b *fileBrowser) playBrowserMedia(w http.ResponseWriter, r *http.Request, f *os.File, st os.FileInfo, local bool) {
	mode := toolbox.BrowserPlaybackMode(r.URL.Query().Get("mode"))
	if !mode.Valid() {
		fail(w, errors.New("播放模式无效"))
		return
	}
	start := 0.0
	if value := r.URL.Query().Get("start"); value != "" {
		var err error
		start, err = strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(start) || math.IsInf(start, 0) || start < 0 || start > 7*24*3600 {
			fail(w, errors.New("播放时间无效"))
			return
		}
	}
	if browserFileKind(f, st) != "video" {
		fail(w, errors.New("请选择视频文件"))
		return
	}
	state := b.mediaState()
	if r.Method == "HEAD" {
		if mode.LowBandwidth() && len(state.playSlots) == cap(state.playSlots) {
			http.Error(w, "转码繁忙，请关闭其他兼容或低带宽预览后重试", http.StatusTooManyRequests)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Accept-Ranges", "none")
		return
	}
	select {
	case state.playSlots <- struct{}{}:
		defer func() { <-state.playSlots }()
	default:
		http.Error(w, "转码已达到 2 路，请关闭其他兼容或低带宽预览后重试", http.StatusTooManyRequests)
		return
	}
	info, err := b.probeBrowserMedia(r.Context(), f, st)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	if info.Duration > 0 && start >= info.Duration {
		fail(w, errors.New("播放时间已超过视频长度"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Hour)
	defer cancel()
	stream := &browserStreamWriter{w: w}
	err = toolbox.StreamBrowserMedia(ctx, b.thumbnailProgram(), f, info, start, mode, stream)
	if err != nil && !stream.started {
		browserFail(w, local, err)
	}
}

func (b *fileBrowser) previewBrowserImage(w http.ResponseWriter, r *http.Request, f *os.File, st os.FileInfo, local bool) {
	if browserFileKind(f, st) != "image" || st.Size() > 128<<20 {
		fail(w, errors.New("图片过大或格式不支持，请下载原图查看"))
		return
	}
	state, key := b.mediaState(), browserMediaKey(f, st)
	serve := func(data []byte) {
		w.Header().Set("Content-Type", "image/jpeg")
		if r.Method != "HEAD" {
			w.Write(data)
		}
	}
	revision := state.images.revision()
	if data, ok := state.images.get(key); ok {
		serve(data)
		return
	}
	select {
	case state.imageSlots <- struct{}{}:
		defer func() { <-state.imageSlots }()
	case <-r.Context().Done():
		return
	}
	if data, ok := state.images.get(key); ok {
		serve(data)
		return
	}
	format := toolbox.BrowserImageFormat(f)
	if format == "" {
		fail(w, errors.New("此图片格式暂不支持兼容预览"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	data, err := toolbox.BrowserImagePreview(ctx, b.imageThumbnailProgram(), f, format)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	state.images.store(revision, key, data, len(data))
	serve(data)
}
