package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	bundled "github.com/sizhaiwu/hamster-toolbox"
	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Only the authenticated local settings API may select a component directory.
// Keeping it separate from the playback options prevents a stale player save
// from reverting it. Retain a configured location even if the disk is offline.
func (e *captionEngine) location() string {
	if p := e.customRoot.Load(); p != nil {
		return *p
	}
	return e.root
}

func captionLocalPath(p string) bool {
	return filepath.IsAbs(p) && !strings.HasPrefix(filepath.ToSlash(p), "//")
}

// Switching locations never moves or removes existing runtimes. Keep their
// paths private after switching back to the default and across restarts.
type captionLocations struct {
	Current  string
	Previous []string `json:",omitempty"`
}

func loadCaptionLocations(data string) captionLocations {
	var locations captionLocations
	p, err := os.ReadFile(filepath.Join(data, "caption-location.json"))
	if err != nil {
		return locations
	}
	if json.Unmarshal(p, &locations) != nil {
		// Earlier builds stored the selected directory as a single string.
		locations = captionLocations{}
		if json.Unmarshal(p, &locations.Current) != nil {
			return captionLocations{}
		}
	}
	invalid := func(dir string) bool {
		return !captionLocalPath(dir) || filepath.Base(filepath.Clean(dir)) != "ai-subtitles"
	}
	if invalid(locations.Current) {
		locations.Current = ""
	}
	locations.Previous = slices.DeleteFunc(locations.Previous, invalid)
	return locations
}

func protectCaptionLocations(data string) {
	locations := loadCaptionLocations(data)
	if locations.Current != "" {
		toolbox.ProtectDataDirectory(locations.Current)
	}
	for _, dir := range locations.Previous {
		toolbox.ProtectDataDirectory(dir)
	}
}

// These application trees are replaced as a unit during an upgrade. Do
// not put independently downloaded models inside either of them.
func managedCaptionParent(app, parent string) bool {
	path, err := filepath.Rel(app, parent)
	if err != nil || !filepath.IsLocal(path) {
		return false
	}
	first, _, _ := strings.Cut(path, string(filepath.Separator))
	return strings.EqualFold(first, "desktop-runtime") || strings.EqualFold(first, "tools")
}

func (e *captionEngine) initLocation(data string) {
	if chosen := loadCaptionLocations(data).Current; chosen != "" {
		e.customRoot.Store(&chosen)
	}
	// An empty program-side directory can be left behind by an installer.
	// Prefer a usable runtime, otherwise install under the user's profile.
	user := filepath.Join(data, "ai-subtitles")
	if !captionInstalled(e.root, "py") {
		e.root = user
	}
}

// Serialize location changes with sharing configuration and file edits. A
// mounted share may already point directly into the selected component tree.
func (b *fileBrowser) setCaptionLocation(e *captionEngine, path string) error {
	b.configuration.Lock()
	defer b.configuration.Unlock()
	b.operations.LockEdit()
	defer b.operations.UnlockEdit()
	if dir := strings.TrimSpace(path); captionLocalPath(dir) {
		if !strings.EqualFold(filepath.Base(dir), "ai-subtitles") {
			dir = filepath.Join(dir, "ai-subtitles")
		}
		if b.operations.Conflicts(dir) {
			return errors.New("此目录正在传输，请稍后再试")
		}
	}
	if err := e.setLocation(path); err != nil {
		return err
	}
	if root := e.customRoot.Load(); root != nil {
		b.mu.Lock()
		for id, scope := range b.scopes {
			if rel, err := filepath.Rel(*root, scope.Root); err == nil && filepath.IsLocal(rel) {
				delete(b.scopes, id)
				if b.unavailable == nil {
					b.unavailable = make(map[string]string)
				}
				b.unavailable[id] = "字幕组件目录不可共享"
			}
		}
		b.mu.Unlock()
		b.invalidateDirectoryListings(*root)
	}
	return nil
}

func (e *captionEngine) setLocation(path string) error {
	a := &e.assets
	a.mu.Lock()
	defer a.mu.Unlock()
	busy := errors.New("字幕处理中，请稍后再试")
	if a.progress.Running || e.activity.busy() {
		return busy
	}
	select {
	case e.slot <- struct{}{}:
		defer func() { <-e.slot }()
	default:
		return busy
	}
	path = strings.TrimSpace(path)
	var dir string
	if path != "" {
		if !captionLocalPath(path) {
			return errors.New("请选择本机已有的文件夹")
		}
		base, err := browseLocalDirectory(filepath.Clean(path))
		if err != nil || !captionLocalPath(base) {
			return errors.New("请选择本机已有的文件夹")
		}
		if strings.EqualFold(filepath.Base(base), "ai-subtitles") {
			base = filepath.Dir(base)
		}
		program, err := os.Executable()
		if err != nil {
			return err
		}
		app, err := filepath.EvalSymlinks(filepath.Dir(program))
		if err != nil {
			return err
		}
		if managedCaptionParent(app, base) {
			return errors.New("请选择工具箱运行组件目录以外的位置")
		}
		dir = filepath.Join(base, "ai-subtitles")
		if err = os.MkdirAll(dir, 0700); err != nil {
			return errors.New("无法写入模型目录，请更换位置")
		}
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return errors.New("请选择本机已有的文件夹")
		}
		test, err := os.CreateTemp(dir, ".probe-")
		if err != nil {
			return errors.New("无法写入模型目录，请更换位置")
		}
		test.Close()
		if err = os.Remove(test.Name()); err != nil {
			return errors.New("无法写入模型目录，请更换位置")
		}
	}
	data := filepath.Dir(e.settings)
	locations := loadCaptionLocations(data)
	if old := e.customRoot.Load(); old != nil && !slices.Contains(locations.Previous, *old) {
		locations.Previous = append(locations.Previous, *old)
	}
	locations.Current = dir
	locations.Previous = slices.DeleteFunc(locations.Previous, func(p string) bool { return sameSharedPath(p, dir) })
	p, _ := json.Marshal(locations)
	if err := writeUpdateFile(filepath.Join(data, "caption-location.json"), p); err != nil {
		return err
	}
	if dir != "" {
		toolbox.ProtectDataDirectory(dir)
	}
	e.release()
	e.fallbackUntil.Store(0)
	if dir == "" {
		e.customRoot.Store(nil)
	} else {
		e.customRoot.Store(&dir)
	}
	a.progress = captionInstallProgress{}
	return nil
}

type captionDiagnosis struct {
	Code, Device, Translation, Transcript, Chinese string
	TranslationFallback                            bool
}

// Exercise the same decoder, speech and translation worker as playback.
// Do not read user media, update playback history, or populate the cache.
func (e *captionEngine) diagnose(ctx context.Context, o captionOptions) captionDiagnosis {
	fail := func(code string) captionDiagnosis { return captionDiagnosis{Code: code} }
	select {
	case e.slot <- struct{}{}:
		defer func() { <-e.slot }()
	default:
		return fail("busy")
	}
	plan := e.devicePlan(o)
	if len(plan.VCRuntimeMissing) > 0 {
		return fail("vc")
	}
	if !e.ready(o) {
		return fail("missing")
	}
	if err := os.MkdirAll(filepath.Dir(e.settings), 0700); err != nil {
		return fail("io")
	}
	f, err := os.CreateTemp(filepath.Dir(e.settings), ".caption-test-*.flac")
	if err != nil {
		return fail("io")
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err = f.Write(bundled.CaptionCheck); err != nil {
		return fail("io")
	}
	timeout, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	audio, err := toolbox.BrowserCaptionAudio(timeout, f, 0, 0, 6)
	if err != nil || len(audio) < 32000 {
		return fail("ffmpeg")
	}
	if ctx.Err() != nil {
		return fail("cancelled")
	}
	translate := o.Display != "original"
	res, err := e.infer(captionInput{Diagnostic: true, Model: o.Model, Device: plan.Device, Engine: plan.Engine, Language: "en", Target: "zh", Translate: translate, Audio: audio, Right: 6}, o.Idle)
	if err != nil || !res.ASRReady || (o.Model != "kotoba" && strings.TrimSpace(res.DiagnosticTranscript) == "") {
		return fail("inference")
	}
	out := captionDiagnosis{Code: "ok", Device: res.Device, TranslationFallback: res.TranslationFallback, Transcript: res.DiagnosticTranscript}
	if translate {
		if len(res.Lines) == 0 || strings.TrimSpace(res.Lines[0].Chinese) == "" {
			return fail("translation")
		}
		out.Translation = res.Translation
		out.Chinese = res.Lines[0].Chinese
	}
	return out
}
