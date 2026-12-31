package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

func (e *captionEngine) warm(o captionOptions) (string, error) {
	if !e.ready(o) {
		return "", errors.New("未安装字幕组件")
	}
	select {
	case e.slot <- struct{}{}:
		defer func() { <-e.slot }()
	default:
		return "", errors.New("字幕处理中，请稍后再试")
	}
	plan := e.devicePlan(o)
	result, err := e.infer(captionInput{Warm: true, Model: o.Model, Device: plan.Device, Engine: plan.Engine, Language: o.Language, Target: o.Target, Translate: o.Display != "original"}, o.Idle)
	return result.Device, err
}

// The resident pointer is published after recognition or explicit warm-up.
// Retranslating cached text alone doesn't load the speech model.
func (e *captionEngine) warmed(o captionOptions) bool {
	w := e.resident.Load()
	return w != nil && w.model == o.Model && (o.Device != "cpu" || w.device == "cpu")
}

func captionSource(f *os.File, track int, o captionOptions) (string, error) {
	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	version := "v5"
	if o.Language == "ja" || o.Language == "" {
		version = "v6"
	}
	return fmt.Sprintf("%s/%d/%d/%d/%s/%s/%s", version, st.Size(), st.ModTime().UnixNano(), track, o.Model, o.Language, f.Name()), nil
}

func (e *captionEngine) cacheFile(source string, index int) string {
	key := fmt.Sprintf("%d/%s", index, source)
	return filepath.Join(e.cache, fmt.Sprintf("%x.json", sha256.Sum256([]byte(key))))
}

// Playback and completion indicators must agree on exactly what is reusable.
// A mismatched translation can still supply the timed source text.
func readCaptionCache(name string, o captionOptions, engine string) *captionResult {
	data, err := os.ReadFile(name)
	var result captionResult
	if err != nil || json.Unmarshal(data, &result) != nil || result.Error != "" || result.Lines == nil {
		return nil
	}
	if result.Target == "" {
		result.Target = "zh"
	}
	translate := o.Display != "original" && result.Language != o.Target && len(result.Lines) > 0
	// A fallback remains valid on replay of the same request. An explicit
	// translator change must not reuse a result from another configuration.
	requested := result.RequestedEngine
	if requested == "" {
		requested = result.Translation
	}
	translated := translate && result.Target == o.Target && requested == engine && result.Translation != ""
	if !translated {
		for i := range result.Lines {
			result.Lines[i].Chinese = ""
		}
		result.Translation, result.RequestedEngine, result.TranslationFallback = "", "", false
	}
	result.Target = o.Target
	result.Cached = !translate || translated
	return &result
}

func (e *captionEngine) cachedIndexes(ctx context.Context, f *os.File, track, count int, o captionOptions) ([]int, error) {
	if count <= 0 || count > 100001 || track < 0 {
		return nil, errors.New("字幕请求无效")
	}
	if !o.Cache {
		return nil, nil
	}
	source, err := captionSource(f, track, o)
	if err != nil {
		return nil, err
	}
	engine := e.devicePlan(o).Engine
	revision := e.cleared.Load()
	var indexes []int
	for i := 0; i < count; i++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if r := readCaptionCache(e.cacheFile(source, i), o, engine); r != nil && r.Cached {
			indexes = append(indexes, i)
		}
	}
	if revision != e.cleared.Load() {
		return nil, nil
	}
	return indexes, nil
}

func (e *captionEngine) saveSegment(name string, result captionResult) error {
	if result.Lines == nil {
		result.Lines = []captionLine{}
	}
	data, err := json.Marshal(result)
	if err != nil {
		return err
	}
	e.cacheMu.Lock()
	err = writeUpdateFile(name, data)
	if err == nil {
		e.writes++
	}
	trim := err == nil && e.writes%128 == 0
	e.cacheMu.Unlock()
	if trim {
		e.maintain(false)
	}
	return err
}
