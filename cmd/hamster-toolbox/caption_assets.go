package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	bundled "github.com/sizhaiwu/hamster-toolbox"
)

// Only resources in the embedded catalogue can be installed or opened.
// Neither download addresses nor filesystem paths come from the web view.
type captionAsset struct {
	Name, URL, Hash string
	Size            int64
}
type captionComponent struct {
	ID, Label, Folder  string
	Files              []captionAsset
	Size               int64
	Installed          bool
	Present, CanRemove bool
	Missing            []string
	Required           int64
}

var captionCatalog = func() map[string]captionComponent {
	var wheels map[string][]captionAsset
	var models []struct {
		Name, Repo, Revision string
		Files                map[string]string
		Sizes                map[string]int64
	}
	read := func(name string, out any) {
		data, err := bundled.CaptionAssets.ReadFile("captions/" + name + ".json")
		if err != nil || json.Unmarshal(data, out) != nil {
			panic("invalid caption manifest: " + name)
		}
	}
	read("runtime", &wheels)
	read("models", &models)
	labels := map[string]string{"kotoba": "Kotoba Whisper v2.0", "qwen06": "Qwen3-ASR 0.6B", "qwen17": "Qwen3-ASR 1.7B", "sherpa": "Qwen3-ASR · Sherpa ONNX", "mt7": "HY-MT 1.5 7B Q4", "base": "Whisper Base", "small": "Whisper Small", "medium": "Whisper Medium", "turbo": "Whisper Large V3 Turbo", "py": "本地识别环境", "gpu": "NVIDIA 加速组件", "mt": "日语增强翻译 · HY-MT 1.5 1.8B", "m2m": "多语言翻译 · M2M-100"}
	labels["mtcpu"] = "HY-MT CPU"
	// The two HY variants use the same pinned runtime, never require the other weights.
	for _, f := range wheels["mt"] {
		if strings.HasSuffix(f.URL, ".whl") {
			wheels["mt7"] = append(wheels["mt7"], f)
		}
	}
	for _, m := range models {
		for name, hash := range m.Files {
			wheels[m.Name] = append(wheels[m.Name], captionAsset{Name: name, Hash: hash, Size: m.Sizes[name], URL: "https://huggingface.co/" + m.Repo + "/resolve/" + m.Revision + "/" + name})
		}
		slices.SortFunc(wheels[m.Name], func(a, b captionAsset) int { return strings.Compare(a.Name, b.Name) })
	}
	all := map[string]captionComponent{}
	for id, files := range wheels {
		c := captionComponent{ID: id, Label: labels[id], Files: files}
		for i, f := range files {
			c.Files[i].Name = path.Base(f.URL)
			c.Size += f.Size
		}
		all[id] = c
	}
	return all
}()

func captionInstalled(root, id string) bool {
	c, ok := captionCatalog[id]
	if !ok {
		return false
	}
	dir := filepath.Join(root, id)
	check := func(name string, size int64) bool {
		st, err := os.Stat(filepath.Join(dir, name))
		return err == nil && st.Mode().IsRegular() && st.Size() > 0 && (size == 0 || st.Size() == size)
	}
	// Legacy installations use pip and have no installer marker.
	switch id {
	case "py":
		return check("python.exe", 0) && check("python312.zip", 0) && check("python312.dll", 0) &&
			check("faster_whisper/__init__.py", 0) && check("faster_whisper/assets/silero_vad_v6.onnx", 0) &&
			check("ctranslate2/ctranslate2.dll", 0) && check("ctranslate2/_ext.cp312-win_amd64.pyd", 0) &&
			check("onnxruntime/capi/onnxruntime_pybind11_state.pyd", 0) && check("sentencepiece/_sentencepiece.cp312-win_amd64.pyd", 0)
	case "gpu":
		return check("nvidia/cublas/bin/cublas64_12.dll", 0) && check("nvidia/cudnn/bin/cudnn64_9.dll", 0) &&
			check("nvidia/cuda_runtime/bin/cudart64_12.dll", 0) && check("nvidia/cudnn/bin/cudnn_ops64_9.dll", 0) &&
			check("nvidia/cublas/bin/cublasLt64_12.dll", 0)
	case "mtcpu":
		return check("llama_cpp/__init__.py", 0) && check("llama_cpp/lib/llama.dll", 0) &&
			check("llama_cpp/lib/ggml-cpu.dll", 0) && !check("llama_cpp/lib/ggml-vulkan.dll", 0)
	case "sherpa":
		if !check("sherpa_onnx/lib/_sherpa_onnx.cp312-win_amd64.pyd", 0) || !check("sherpa_onnx/lib/onnxruntime.dll", 0) || !check("py3langid/__init__.py", 0) {
			return false
		}
	case "mt", "mt7":
		if !check("llama_cpp/lib/llama.dll", 0) {
			return false
		}
	}
	for _, a := range c.Files {
		if !a.archive() && !check(a.Name, a.Size) {
			return false
		}
	}
	return true
}
func (a captionAsset) archive() bool {
	return strings.HasSuffix(a.Name, ".whl") || strings.HasSuffix(a.Name, ".zip")
}

type captionInstallProgress struct {
	Running                       bool
	Component, File, Phase, Error string
	Action, Code, Backup          string
	Done, Total                   int64
	Source                        string
	Speed, Resumed                int64
	Switches                      int
	Paused, CanPause, CanSwitch   bool
}
type captionInstaller struct {
	mu       sync.Mutex
	progress captionInstallProgress
	cancel   context.CancelFunc
	transfer *captionTransfer
}

func (a *captionInstaller) state(root string) any {
	a.mu.Lock()
	progress := a.progress
	a.mu.Unlock()
	list := make([]captionComponent, 0, len(captionCatalog))
	for _, id := range []string{"py", "base", "small", "medium", "turbo", "kotoba", "qwen06", "qwen17", "sherpa", "m2m", "mt", "mt7", "gpu", "mtcpu"} {
		c, ok := captionCatalog[id]
		if !ok {
			continue
		}
		c.Installed = captionInstalled(root, id)
		c.Folder = filepath.Join(root, "offline", id)
		c.Present = c.Installed || c.present(root)
		c.CanRemove = c.Present && c.model()
		c.Missing = c.offlineMissing(root)
		c.Required, _ = c.space(root, false)
		list = append(list, c)
	}
	free, fat32 := captionDisk(root)
	return struct {
		Components []captionComponent
		Job        captionInstallProgress
		Free       int64
		FAT32      bool
	}{list, progress, free, fat32}
}

func (b *fileBrowser) captionAssets(e *captionEngine, action, id, file string, ids []string) error {
	a := &e.assets
	switch action {
	case "assets-status":
		return nil
	case "assets-pause", "assets-resume", "assets-switch":
		return a.controlDownload(action)
	case "assets-cancel":
		a.mu.Lock()
		if a.cancel != nil {
			a.cancel()
		}
		a.mu.Unlock()
		return nil
	case "assets-download", "assets-import":
		return a.start(e, ids, action == "assets-import", id)
	case "assets-offline-pack":
		return a.run(e, action, ids, "")
	case "assets-check", "assets-repair", "assets-remove":
		return a.run(e, action, []string{id}, "")
	case "assets-folder", "assets-link":
		if action == "assets-folder" && id == "offline" {
			dir := filepath.Join(e.location(), "offline")
			if err := os.MkdirAll(dir, 0700); err != nil {
				return err
			}
			return b.openDirectory(dir)
		}
		c, ok := captionCatalog[id]
		if !ok {
			return errors.New("未知字幕组件")
		}
		if action == "assets-folder" {
			folder := filepath.Join(e.location(), "offline", id)
			if err := os.MkdirAll(folder, 0700); err != nil {
				return err
			}
			dir, err := browseLocalDirectory(folder)
			if err != nil {
				return err
			}
			return b.openDirectory(dir)
		}
		for _, f := range c.Files {
			if f.Name == file {
				cmd := openBrowserCommand(f.URL)
				prepareNativePlayerCommand(cmd)
				if err := cmd.Start(); err != nil {
					return err
				}
				go cmd.Wait()
				return nil
			}
		}
	}
	return errors.New("无效的组件操作")
}

func (a *captionInstaller) start(e *captionEngine, ids []string, offline bool, activate string) error {
	action := "assets-download"
	if offline {
		action = "assets-import"
	}
	return a.run(e, action, ids, activate)
}

func (a *captionInstaller) run(e *captionEngine, action string, ids []string, activate string) error {
	before := e.config()
	var transfer *captionTransfer
	if action == "assets-download" || action == "assets-repair" || action == "assets-offline-pack" {
		transfer = newCaptionTransfer(e.downloadOptions())
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.progress.Running {
		return errors.New("已有字幕组件正在安装")
	}
	preset := strings.HasPrefix(activate, "preset-")
	if (len(ids) == 0 && !preset) || len(ids) > len(captionCatalog) {
		return errors.New("请选择字幕组件")
	}
	root := e.location()
	requested := before
	if preset {
		model := strings.TrimPrefix(activate, "preset-")
		if !slices.Contains([]string{"base", "small", "turbo"}, model) {
			return errors.New("无效的字幕模型")
		}
		requested.Model, requested.Device, requested.Engine, requested.Budget = model, "cpu", "lite", 0
		if model == "turbo" {
			requested.Device = "auto"
		}
		if requested.Display == "original" {
			requested.Display = "chinese"
		}
	} else if activate == "mt" || activate == "mt7" {
		requested.Translator = "" // The default 1.8B model is stored as an empty preference.
		if activate == "mt7" {
			requested.Translator = activate
		}
	} else if activate == "cuda" {
		requested.Device = "cuda"
	} else if activate != "" {
		requested.Model = activate
	}
	if !requested.valid() {
		return errors.New("无效的字幕模型")
	}
	var queue []captionComponent
	p := captionInstallProgress{Running: true, Action: action, Phase: "准备安装"}
	switch action {
	case "assets-check":
		p.Phase = "正在校验"
	case "assets-remove":
		p.Phase = "正在移除"
	case "assets-repair":
		p.Phase = "正在修复"
	}
	seen := map[string]bool{}
	for _, id := range ids {
		c, ok := captionCatalog[id]
		if !ok || seen[id] || (action == "assets-remove" && !c.model()) {
			return errors.New("无效的字幕组件")
		}
		seen[id] = true
		if (action == "assets-download" || action == "assets-import") && captionInstalled(root, id) {
			continue
		}
		// Installed files are measured on disk, since wheels are unpacked
		// and model removal leaves shared runtimes intact.
		if action != "assets-check" && action != "assets-remove" {
			p.Total += c.Size
		}
		queue = append(queue, c)
	}
	if len(queue) == 0 && activate == "" {
		a.progress = captionInstallProgress{Phase: "已安装"}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.cancel = cancel
	a.transfer = transfer
	p.Component = requested.Model
	if len(ids) > 0 {
		p.Component = ids[0]
	}
	if len(queue) > 0 {
		p.Component = queue[0].ID
	}
	a.progress = p
	go func() {
		defer cancel()
		offline := action == "assets-import"
		var err error
		phase := "安装完成"
		if len(queue) > 0 && action != "assets-remove" && action != "assets-check" {
			free, fat32 := captionDisk(root)
			if action == "assets-offline-pack" {
				err = captionPackSpace(root, queue, free, fat32)
			} else {
				err = captionPreflight(root, queue, offline, free, fat32)
			}
		}
		for _, c := range queue {
			if err != nil {
				break
			}
			a.mu.Lock()
			a.progress.Component = c.ID
			a.progress.File = ""
			a.mu.Unlock()
			switch action {
			case "assets-offline-pack":
				phase = "离线文件已就绪"
				err = a.saveOffline(ctx, root, c)
			case "assets-check":
				phase, err = a.verify(ctx, root, c)
			case "assets-remove":
				phase = "已移除"
				err = a.remove(ctx, e, root, c)
			default:
				if action == "assets-repair" {
					phase = "已修复"
				}
				err = a.installComponent(ctx, e, root, c, offline)
			}
		}
		// Complete a requested switch even when the settings panel has closed.
		// Don't undo a later selection made in another window.
		if err == nil && ctx.Err() == nil && activate != "" {
			e.mu.Lock()
			next := e.options
			if preset {
				if !e.ready(requested) || (requested.Model == "turbo" && !captionInstalled(root, "gpu")) {
					err = errors.New("组件解包后缺少必要文件")
				} else if next == before {
					next = requested
				}
			} else if activate == "mt" || activate == "mt7" {
				if next.Translator == before.Translator && captionInstalled(root, activate) {
					next.Translator = requested.Translator
				}
			} else if activate == "cuda" && next.Device == before.Device && captionInstalled(root, "gpu") {
				next.Device = "cuda"
			} else if activate != "cuda" && next.Model == before.Model {
				next.Model = activate
				if !e.ready(next) {
					next.Model = before.Model
				}
			}
			if next != e.options {
				err = e.saveOptionsLocked(next)
			}
			e.mu.Unlock()
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		a.progress.Running = false
		a.progress.Paused, a.progress.CanSwitch, a.progress.CanPause = false, false, false
		a.progress.Speed = 0
		a.transfer = nil
		a.cancel = nil
		switch {
		case err == nil:
			a.progress.Phase = phase
			a.progress.Done = a.progress.Total
		case ctx.Err() != nil:
			a.progress.Code = "cancelled"
			a.progress.Phase = "已取消"
			if transfer != nil {
				a.progress.Phase = "已取消，可继续下载"
			}
		default:
			a.progress.Code = captionErrorCode(err)
			a.progress.Phase = "操作未完成"
			a.progress.Error = fmt.Sprintf("%s · %v", captionCatalog[a.progress.Component].Label, err)
		}
	}()
	return nil
}
