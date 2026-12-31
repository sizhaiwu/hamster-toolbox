package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	bundled "github.com/sizhaiwu/hamster-toolbox"
	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

const captionSeconds = 12

type captionOptions struct {
	Auto, Cache, Guests, Preload bool
	captionView
	Model, Device, Engine, Translator string
	Budget                            int
	Ahead, Idle                       int
}

func (o captionOptions) valid() bool {
	return (o.Translator == "" || o.Translator == "mt7") && slices.Contains([]string{"", "quality", "gpu", "lite"}, o.Engine) &&
		slices.Contains([]int{0, 1024, 2048, 4096, 8192}, o.Budget) &&
		slices.Contains([]string{"base", "small", "medium", "turbo", "kotoba", "qwen06", "qwen17"}, o.Model) &&
		slices.Contains([]string{"auto", "cpu", "cuda"}, o.Device) &&
		o.captionView.valid() &&
		slices.Contains([]int{12, 24, 48}, o.Ahead) && slices.Contains([]int{15, 60, 180}, o.Idle)
}

type captionLine struct {
	Start, End    float64
	Text, Chinese string // Chinese holds the requested translation (v5 JSON field).
}
type captionResult struct {
	Lines                                                 []captionLine
	Language, Device, Error, Context, Translation, Target string
	RequestedEngine, DiagnosticTranscript                 string `json:",omitempty"`
	ASRReady, TranslationFallback                         bool   `json:",omitempty"`
	RecheckLanguage                                       bool   `json:",omitempty"`
	Cached                                                bool
	CacheFailed                                           bool `json:",omitempty"`
}
type captionInput struct {
	Warm, Diagnostic, Live                  bool
	Hint                                    string
	Recent                                  []string
	KeepLanguage                            bool   `json:",omitempty"`
	ConfirmSwitch                           bool   `json:",omitempty"`
	Lead                                    []byte `json:",omitempty"`
	Pipeline                                bool   `json:",omitempty"`
	Follow                                  bool   `json:",omitempty"`
	pair                                    *desktopPair
	Model, Device, Language, Engine, Target string
	Translate                               bool
	Left, Right                             int
	Audio                                   []byte
	Source                                  *captionResult
}
type captionWorker struct {
	cmd                   *exec.Cmd
	stdin                 io.WriteCloser
	out                   *json.Decoder
	model, device, engine string
	idle                  *time.Timer
}
type captionEngine struct {
	desktop    desktopSubtitles
	assets     captionInstaller
	activity   captionActivity
	customRoot atomic.Pointer[string]
	// Keep only two adjacent chunks for the last source. Cache hits use
	// this short lock too, independently of model startup and inference.
	historyMu                sync.Mutex
	recent                   [2][]string
	lastSource, lastLanguage string
	lastIndex                int
	root, cache, settings    string
	mu                       sync.Mutex
	options                  captionOptions
	downloads                captionDownloadOptions
	// Workers are shared by all players. Queue at most one segment per client.
	slot          chan struct{}
	worker        *captionWorker
	resident      atomic.Pointer[captionWorker]
	cleared       atomic.Uint64
	fallbackUntil atomic.Int64
	cacheMu       sync.Mutex
	writes        int
}

func newCaptionEngine(data string) *captionEngine {
	exe, _ := os.Executable()
	e := &captionEngine{root: filepath.Join(filepath.Dir(exe), "ai-subtitles"), cache: filepath.Join(data, "caption-cache"), settings: filepath.Join(data, "captions.json"), slot: make(chan struct{}, 1)}
	e.initLocation(data)
	e.downloads = loadCaptionDownloadOptions(data)
	p, _ := os.ReadFile(e.settings)
	err := json.Unmarshal(p, &e.options)
	e.options.defaults()
	if err != nil || !e.options.valid() {
		e.options = captionOptions{Cache: true, Model: "small", Device: "auto", captionView: captionView{Display: "chinese"}, Ahead: 24, Idle: 60}
	}
	e.options.defaults()
	if e.options.Engine == "" {
		e.options.Engine = "quality"
	}
	return e
}

func (e *captionEngine) hasTranslationModel() bool {
	return captionInstalled(e.location(), "mt")
}

// Soft limits use conservative allowances, not a hard driver allocation cap.
func (o captionOptions) plan(available bool) (string, string) {
	device, engine := o.Device, o.Engine
	if !available {
		engine = "lite"
	} else if engine == "" {
		engine = "quality"
	}
	need := 1024
	if o.Model == "turbo" || o.Model == "medium" || o.Model == "kotoba" {
		need = 2048
	}
	if o.qwen() {
		need = 0
	} // These ONNX weights run on CPU even when translation uses the GPU.
	mtNeed := 2048
	if o.Translator == "mt7" {
		mtNeed = 6144
	}
	if o.Budget > 0 && o.Budget < need {
		device = "cpu"
	}
	if engine == "gpu" && (device == "cpu" || o.Budget > 0 && o.Budget < need+mtNeed) {
		engine = "quality"
	}
	if engine != "lite" && o.Translator == "mt7" {
		engine += "7"
	}
	return device, engine
}

// Caller holds e.mu, including for the read-modify-write after a download.
func (e *captionEngine) saveOptionsLocked(o captionOptions) error {
	if !o.valid() {
		return errors.New("字幕设置无效")
	}
	data, _ := json.Marshal(o)
	if err := writeUpdateFile(e.settings, data); err != nil {
		return err
	}
	e.options = o
	return nil
}
func (e *captionEngine) config() captionOptions { e.mu.Lock(); defer e.mu.Unlock(); return e.options }
func (o captionOptions) qwen() bool             { return o.Model == "qwen06" || o.Model == "qwen17" }
func (e *captionEngine) ready(o captionOptions) bool {
	if o.qwen() && !captionInstalled(e.location(), "sherpa") {
		return false
	}
	return captionInstalled(e.location(), "py") && captionInstalled(e.location(), o.Model) &&
		(o.Display == "original" || captionInstalled(e.location(), "m2m"))
}
func (e *captionEngine) release() {
	if w := e.worker; w != nil {
		e.resident.Store(nil)
		e.worker = nil
		if w.idle != nil {
			w.idle.Stop()
		}
		w.stdin.Close()
		_ = w.cmd.Process.Kill()
		_ = w.cmd.Wait()
	}
}

// Only call with the slot held. A hung inference never blocks mpv's IPC reader.
func (e *captionEngine) infer(req captionInput, idle int) (captionResult, error) {
	return e.inferContext(context.Background(), req, idle)
}

func (e *captionEngine) inferContext(ctx context.Context, req captionInput, idle int) (captionResult, error) {
	var res captionResult
	if ctx.Err() != nil {
		return res, ctx.Err()
	}
	// Avoid retrying a broken CUDA runtime (and reloading two models)
	// on every chunk, including jobs queued before the failure.
	if time.Now().Unix() < e.fallbackUntil.Load() {
		req.Device = "cpu"
		req.Engine = strings.Replace(req.Engine, "gpu", "quality", 1)
	}
	w := e.worker
	if w == nil || w.model != req.Model || w.device != req.Device || w.engine != req.Engine {
		e.release()
		cmd := exec.Command(filepath.Join(e.location(), "py", "python.exe"), "-I", "-B", "-u", "-X", "utf8", "-c", bundled.CaptionWorker)
		cmd.Dir = e.location()
		prepareCaptionWorkerPath(cmd)
		prepareNativePlayerCommand(cmd)
		codes := make([]string, 0, len(captionLanguages))
		for _, c := range captionLanguages {
			codes = append(codes, c[0])
		}
		cmd.Env = append(cmd.Environ(), "HAMSTER_CAPTION_LANGUAGES="+strings.Join(codes, " "))
		in, err := cmd.StdinPipe()
		if err != nil {
			return res, err
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			in.Close()
			return res, err
		}
		if err = cmd.Start(); err != nil {
			return res, errors.New("AI 字幕组件无法启动，请检查组件安装")
		}
		w = &captionWorker{cmd: cmd, stdin: in, out: json.NewDecoder(bufio.NewReader(out)), model: req.Model, device: req.Device, engine: req.Engine}
		e.worker = w
	}
	if w.idle != nil {
		w.idle.Stop()
	}
	deadline := 90 * time.Second
	if p := req.pair; p != nil && p.second && p.sentTo == w {
		deadline -= time.Since(p.sentAt)
	}
	watchdog := time.AfterFunc(deadline, func() { _ = w.cmd.Process.Kill() })
	// A live desktop stream can be stopped during model loading. The shared
	// inference slot is held here, so cancellation cannot kill another job.
	stop := context.AfterFunc(ctx, func() { _ = w.cmd.Process.Kill() })
	err := w.exchange(req, &res)
	timedOut := !watchdog.Stop()
	if !stop() || ctx.Err() != nil {
		e.release()
		return res, ctx.Err()
	}
	if err != nil || res.Error != "" || timedOut {
		e.release()
		if req.Device == "auto" || req.Device == "cuda" {
			e.fallbackUntil.Store(time.Now().Add(5 * time.Minute).Unix())
			if p := req.pair; p != nil && p.second && p.stale() {
				// The old worker is gone. Don't re-run stale audio on CPU.
				return captionResult{}, nil
			}
			req.Device = "cpu"
			req.Engine = strings.Replace(req.Engine, "gpu", "quality", 1)
			return e.inferContext(ctx, req, idle)
		}
		return res, errors.New("本地字幕识别失败，请检查模型和语言设置")
	}
	var timer *time.Timer
	timer = time.AfterFunc(time.Duration(idle)*time.Second, func() {
		e.slot <- struct{}{}
		if e.worker == w && w.idle == timer {
			e.release()
		}
		<-e.slot
	})
	w.idle = timer
	if res.ASRReady {
		e.resident.Store(w)
	}
	return res, nil
}

func (e *captionEngine) maintain(clear bool) int64 {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	entries, _ := os.ReadDir(e.cache)
	type file struct{ os.FileInfo }
	var files []file
	var size int64
	for _, entry := range entries {
		name := entry.Name()
		if len(name) != 69 || !strings.HasSuffix(name, ".json") || strings.Trim(name[:64], "0123456789abcdef") != "" || !entry.Type().IsRegular() {
			continue
		}
		st, err := entry.Info()
		if err != nil {
			continue
		}
		size += st.Size()
		files = append(files, file{st})
	}
	limit := int64(128 << 20)
	if clear {
		defer e.cleared.Add(1)
		limit = 0
	}
	if size > limit {
		slices.SortFunc(files, func(a, b file) int { return a.ModTime().Compare(b.ModTime()) })
		for _, f := range files {
			if !clear && size <= limit {
				break
			}
			if os.Remove(filepath.Join(e.cache, f.Name())) == nil {
				size -= f.Size()
			}
		}
	}
	return size
}

// A manual CC toggle can reuse the models without decoding a frame of audio.
// Never queue background loads behind interactive work or reload an idle player.
func (e *captionEngine) preparePlayback() {
	o := e.config()
	if !o.Preload || o.Auto || !e.ready(o) {
		return
	}
	select {
	case e.slot <- struct{}{}:
	default:
		return
	}
	if e.worker != nil {
		<-e.slot
		return
	}
	go func() {
		defer func() { <-e.slot }()
		plan := e.devicePlan(o)
		device, engine := plan.Device, plan.Engine
		_, _ = e.infer(captionInput{Warm: true, Model: o.Model, Device: device, Engine: engine, Language: o.Language, Target: o.Target, Translate: o.Display != "original"}, o.Idle)
	}()
}

func (e *captionEngine) remember(source string, index int, r captionResult) {
	e.historyMu.Lock()
	defer e.historyMu.Unlock()
	if source != e.lastSource || r.Language != e.lastLanguage || (index != e.lastIndex && index != e.lastIndex+1) {
		e.recent = [2][]string{}
	} else if index == e.lastIndex+1 {
		e.recent[0] = e.recent[1]
	}
	e.recent[1] = nil
	if r.Language == "ja" {
		for _, line := range r.Lines {
			if len(line.Text) <= 384 && len(e.recent[1]) < 24 {
				e.recent[1] = append(e.recent[1], line.Text)
			}
		}
	}
	e.lastSource, e.lastIndex, e.lastLanguage = source, index, r.Language
}

func (e *captionEngine) segment(ctx context.Context, f *os.File, track, index int, o captionOptions) (captionResult, error) {
	var result captionResult
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	source, err := captionSource(f, track, o)
	if err != nil {
		return result, err
	}
	plan := e.devicePlan(o)
	device, engine := plan.Device, plan.Engine
	name := e.cacheFile(source, index)
	start := index * captionSeconds
	pad := min(2, start)
	if o.Model == "turbo" && (o.Language == "ja" || o.Language == "") {
		pad = min(8, start)
	}
	req := captionInput{Model: o.Model, Device: device, Engine: engine, Language: o.Language, Target: o.Target, Translate: o.Display != "original", Left: pad, Right: pad + captionSeconds}
	reuse := func() bool {
		if !o.Cache {
			return false
		}
		req.Source = readCaptionCache(name, o, engine)
		if req.Source == nil || !req.Source.Cached {
			return false
		}
		result = *req.Source
		if ctx.Err() == nil {
			e.remember(source, index, result)
		}
		return true
	}
	if reuse() {
		return result, nil
	}
	select {
	case e.slot <- struct{}{}:
		defer func() { <-e.slot }()
	case <-ctx.Done():
		return captionResult{}, ctx.Err()
	}
	if ctx.Err() != nil {
		return captionResult{}, ctx.Err()
	}
	// A parallel player or batch may have finished the same chunk while we waited.
	if reuse() {
		return result, nil
	}
	e.historyMu.Lock()
	if source == e.lastSource && index == e.lastIndex+1 {
		req.Hint = e.lastLanguage
		if req.Hint == "ja" && req.Target == "zh" && req.Translate && req.Engine != "lite" {
			req.Recent = append(req.Recent, e.recent[0]...)
			req.Recent = append(req.Recent, e.recent[1]...)
		}
	}
	e.historyMu.Unlock()
	if !e.ready(o) {
		return captionResult{}, errors.New("请到「通用设置 → 媒体预览」下载所需字幕模型")
	}
	if req.Source == nil {
		readCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		req.Audio, err = toolbox.BrowserCaptionAudio(readCtx, f, track, start-pad, captionSeconds+pad+2)
		cancel()
		if err != nil {
			return captionResult{}, err
		}
	}
	if ctx.Err() != nil {
		return captionResult{}, ctx.Err()
	}
	// Finish a single in-flight chunk even on seek, then release the shared slot.
	if req.Source != nil || len(req.Audio) >= 640 {
		result, err = e.infer(req, o.Idle)
	} else {
		// The final fractional segment may be shorter than one audio frame.
		result = captionResult{Lines: []captionLine{}}
	}
	if err != nil {
		return captionResult{}, err
	}
	if req.Source == nil {
		for i := range result.Lines {
			line := &result.Lines[i]
			line.Start = max(0, line.Start+float64(start-pad))
			line.End += float64(start - pad)
		}
	}
	if req.Translate && result.Translation != "" && result.Translation != engine {
		result.RequestedEngine = engine
	}
	if o.Cache && ctx.Err() == nil {
		result.CacheFailed = !e.config().Cache || e.saveSegment(name, result) != nil
	}
	if ctx.Err() == nil {
		e.remember(source, index, result)
	}
	return result, nil
}

func (b *fileBrowser) captionAPI(w http.ResponseWriter, r *http.Request, local bool) {
	var q struct {
		Action, Path, Component, File, Batch string
		Components                           []string
		Index, Count                         int
		Options                              captionOptions
		Download                             *captionDownloadOptions
		View                                 *captionView
		Guests                               *bool
		KeepGuests                           bool
	}
	if json.NewDecoder(r.Body).Decode(&q) != nil {
		fail(w, errors.New("字幕请求无效"))
		return
	}
	admin := explorerLocationsAllowed(r, local)
	e := b.nativePlayer().captions
	o := e.config()
	w.Header().Set("Cache-Control", "no-store")
	if q.Action == "download-settings" || q.Action == "download-test" {
		if !admin {
			http.NotFound(w, r)
			return
		}
		e.downloadSettingsAPI(w, r, q.Action, q.Download)
		return
	}
	if e.handleBatch(w, r, admin, q.Action, q.Batch) {
		return
	}
	if admin && q.Action == "segment" && q.Batch != "" {
		defer e.activity.touchBatch(q.Batch)
	}
	if q.Action == "guest-access" {
		if !admin {
			http.NotFound(w, r)
			return
		}
		// Change just the permission. Another window may have changed the model.
		if q.Guests != nil {
			e.mu.Lock()
			o = e.options
			o.Guests = *q.Guests
			err := e.saveOptionsLocked(o)
			e.mu.Unlock()
			if err != nil {
				fail(w, err)
				return
			}
		}
		send(w, map[string]bool{"Guests": o.Guests, "Ready": e.ready(o)})
		return
	}
	if q.Action == "location" || q.Action == "diagnose" || q.Action == "vc-help" {
		if !admin {
			http.NotFound(w, r)
			return
		}
		if q.Action == "vc-help" {
			cmd := openBrowserCommand("https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170")
			prepareNativePlayerCommand(cmd)
			if err := cmd.Start(); err != nil {
				fail(w, err)
				return
			}
			go cmd.Wait()
			send(w, map[string]bool{"OK": true})
			return
		}
		if q.Action == "diagnose" {
			send(w, e.diagnose(r.Context(), o))
			return
		}
		if err := b.setCaptionLocation(e, q.Path); err != nil {
			fail(w, err)
			return
		}
		q.Action = "settings"
	}
	if strings.HasPrefix(q.Action, "assets-") {
		if !admin {
			http.NotFound(w, r)
			return
		}
		if err := b.captionAssets(e, q.Action, q.Component, q.File, q.Components); err != nil {
			fail(w, err)
			return
		}
		send(w, e.assets.state(e.location()))
		return
	}
	if q.Action == "cache-folder" || q.Action == "warm-player" || q.Action == "model-status" {
		if !admin {
			http.NotFound(w, r)
			return
		}
		switch q.Action {
		case "cache-folder":
			if err := os.MkdirAll(e.cache, 0700); err != nil {
				fail(w, err)
				return
			}
			dir, err := browseLocalDirectory(e.cache)
			if err == nil {
				err = b.openDirectory(dir)
			}
			if err != nil {
				fail(w, err)
				return
			}
		case "warm-player":
			if _, err := e.warm(o); err != nil {
				fail(w, err)
				return
			}
		}
		send(w, map[string]any{"Resident": e.warmed(o), "Cache": o.Cache, "Cleared": e.cleared.Load()})
		return
	}
	if q.Action == "warm" || q.Action == "settings" || q.Action == "save" || q.Action == "clear" || q.Action == "release" {
		if !admin {
			http.NotFound(w, r)
			return
		}
		if q.Action == "save" {
			q.Options.defaults()
			e.mu.Lock()
			if q.KeepGuests {
				q.Options.Guests = e.options.Guests
			}
			err := e.saveOptionsLocked(q.Options)
			e.mu.Unlock()
			if err != nil {
				fail(w, err)
				return
			}
			o = q.Options
		}
		var warmed string
		if q.Action == "warm" {
			var err error
			warmed, err = e.warm(o)
			if err != nil {
				fail(w, err)
				return
			}
		}
		if q.Action == "release" || q.Action == "clear" {
			select {
			case e.slot <- struct{}{}:
			case <-r.Context().Done():
				return
			}
			e.release()
			e.historyMu.Lock()
			e.recent = [2][]string{}
			e.lastSource, e.lastLanguage = "", ""
			e.historyMu.Unlock()
			e.fallbackUntil.Store(0)
			if q.Action == "clear" {
				e.maintain(true)
			}
			<-e.slot
		}
		send(w, map[string]any{"Fields": captionFields, "Quality": e.hasTranslator(o), "Options": o, "Ready": e.ready(o), "Cache": e.cache, "Bytes": e.maintain(false), "Root": e.location(), "Assets": e.assets.state(e.location()), "Hardware": e.devicePlan(o), "Warmed": warmed, "Resident": e.warmed(o)})
		return
	}
	allowed := local || o.Guests
	if q.Action == "prepare" && admin {
		e.preparePlayback()
		send(w, map[string]bool{"OK": true})
		return
	}
	if q.Action == "options" {
		if !allowed {
			send(w, map[string]bool{"Allowed": false, "Available": false, "Auto": false, "Export": false})
			return
		}
		// Allow playback on read-only shares, but let each guest opt in explicitly.
		send(w, map[string]any{"View": o.captionView, "Fields": captionFields, "Preload": admin && o.Preload && !o.Auto, "Export": admin, "Resident": admin && e.warmed(o), "Cache": o.Cache, "Available": e.ready(o), "Allowed": true, "Auto": local && o.Auto, "Ahead": o.Ahead, "Display": o.Display, "Seconds": captionSeconds})
		return
	}
	if !allowed || (q.Action != "segment" && !(admin && q.Action == "coverage")) || q.Index < 0 || q.Index > 100000 {
		http.NotFound(w, r)
		return
	}
	if q.View != nil {
		if !q.View.valid() {
			fail(w, errors.New("字幕语言或样式无效"))
			return
		}
		o.captionView = *q.View
	}
	p, scope, err := b.resolve(r, local, false, q.Path)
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
		if _, err = scope.Resolve(q.Path, false); err != nil {
			browserFail(w, false, err)
			return
		}
	}
	if q.Action == "coverage" {
		indexes, err := e.cachedIndexes(r.Context(), f, 0, q.Count, o)
		if err != nil {
			browserFail(w, local, err)
			return
		}
		send(w, map[string]any{"Indexes": indexes, "Cache": o.Cache, "Resident": e.warmed(o), "Cleared": e.cleared.Load()})
		return
	}
	result, err := e.segment(r.Context(), f, 0, q.Index, o)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	send(w, result)
}
