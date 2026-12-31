package main

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func (s *nativePlayback) toggleCaptions() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.captionWake == nil {
		return false
	}
	s.view.Captions = !s.view.Captions
	select {
	case s.captionWake <- struct{}{}:
	default:
	}
	return true
}

func captionAudio(tracks []nativeMediaTrack) int {
	n := 0
	for _, t := range tracks {
		if t.Type != "audio" {
			continue
		}
		if t.Selected {
			if t.External {
				return -1
			}
			return n
		}
		if !t.External {
			n++
		}
	}
	return -1
}

func (r captionResult) at(pos float64, display string) (string, string) {
	for _, line := range r.Lines {
		if line.Start <= pos && pos < line.End {
			if line.Chinese == "" || display == "original" {
				return line.Text, ""
			}
			if display == "both" {
				return line.Chinese, line.Text
			}
			return line.Chinese, ""
		}
	}
	return "", ""
}

func (lang nativeLanguage) captionCopy() map[string]string {
	out := map[string]string{}
	for _, label := range []string{
		"AI 字幕", "开关字幕", "字幕设置", "播放速度", "全屏", "预热模型", "预热中…", "模型已就绪",
		"预生成全片", "全片已缓存", "检查缓存…", "取消生成", "缓存已关闭",
	} {
		out[label] = lang.text(label)
	}
	for _, field := range captionFields {
		out[field.Label] = lang.text(field.Label)
		for _, choice := range field.Choices {
			out[choice[1]] = lang.text(choice[1])
		}
	}
	return out
}

// Only changes to the inference plan, requested text or cache policy should
// discard live chunks and cancel an in-progress whole-file job. Scheduling,
// access and presentation preferences still apply through the full options.
func (o captionOptions) nativeJobKey() captionOptions {
	key := captionOptions{
		Cache: o.Cache, Model: o.Model, Device: o.Device, Budget: o.Budget,
		Engine: o.Engine, Translator: o.Translator,
		captionView: captionView{Language: o.Language, Target: o.Target},
	}
	if o.Display == "original" {
		key.Target = ""
	}
	return key
}

// playCaptions owns both the renderer and the CC menu state. A seek only
// invalidates the renderer. Audio and language changes invalidate both.
func (s *nativePlayback) playCaptions(ctx context.Context, manager *nativePlayerManager) {
	e := manager.captions
	var sentLanguage nativeLanguage
	if e.activity.begin() {
		e.preparePlayback()
		e.activity.end() // The background loader now owns the model slot.
	}
	type completion struct {
		index  int
		result captionResult
		err    error
	}
	type screen struct {
		enabled      bool
		line, second string
	}
	var last screen
	show := func(next screen) {
		if next == last {
			return
		}
		last = next
		flag := "off"
		if next.enabled {
			flag = "on"
		}
		_ = s.send([]any{"script-message", "hamster-cc", flag, next.line, next.second})
	}
	var pending chan completion
	var cancel context.CancelFunc
	reset := func() {
		if cancel != nil {
			cancel()
			cancel = nil
		}
		pending = nil
	}
	defer reset()
	var options captionOptions
	var sent captionView
	var chunks map[int]captionResult
	track, previous := -1, -1
	var tick <-chan time.Time
	var jobs nativeCaptionJobs
	defer jobs.stop()
	defer jobs.endBatch()
	var action string
	for {
		s.mu.Lock()
		v := s.view
		override := s.captionOverride
		s.mu.Unlock()
		manager.mu.Lock()
		lang := manager.language
		manager.mu.Unlock()
		if lang != sentLanguage {
			payload, _ := json.Marshal(lang.captionCopy())
			_ = s.send([]any{"script-message", "hamster-cc-language", string(payload)})
			sentLanguage = lang
		}
		o := e.config()
		if override != nil {
			o.captionView = *override
		}
		// The Lua menu has already applied local changes. Echoing them back
		// could overwrite a second selection made while IPC is in flight.
		if override == nil && sent != o.captionView {
			payload, _ := json.Marshal(map[string]any{"View": o.captionView, "Fields": captionFields})
			_ = s.send([]any{"script-message", "hamster-cc-settings", string(payload)})
			sent = o.captionView
		}
		audio := captionAudio(v.Tracks)
		key := o.nativeJobKey()
		if !v.Captions {
			reset()
			chunks = nil
			tick = nil
			show(screen{})
		} else {
			index := max(0, int(v.Time)/captionSeconds)
			// Styling and bilingual layout do not change recognition.
			if chunks == nil || key != options || audio != track || index < previous || index > previous+1 {
				reset()
				chunks = map[int]captionResult{}
				track, options = audio, key
			}
			previous = index
			end := index + o.Ahead/captionSeconds
			for n := range chunks {
				if n < index-1 || n > end {
					delete(chunks, n)
				}
			}
			primary, second := "", ""
			if audio < 0 {
				if len(v.Tracks) > 0 {
					primary = lang.text("请先选择视频内的音轨")
				}
			} else {
				if data, ok := chunks[index]; ok {
					primary, second = data.at(v.Time, o.Display)
					// A sentence can extend across a chunk boundary into a short pause.
					if primary == "" {
						primary, second = chunks[index-1].at(v.Time, o.Display)
					}
					if primary == "" {
						primary, second = chunks[index+1].at(v.Time, o.Display)
					}
				} else {
					primary = lang.text("正在生成字幕…")
				}
				if pending == nil {
					for n := index; n <= end; n++ {
						if _, ok := chunks[n]; ok {
							continue
						}
						if n > index && (v.Paused || v.Duration <= float64(n*captionSeconds)) {
							break
						}
						if !e.activity.begin() {
							break
						}
						task, finish := context.WithCancel(ctx)
						cancel = finish
						pending = make(chan completion, 1)
						go func(queue chan completion, i int) {
							defer finish()
							defer e.activity.end()
							c := completion{index: i}
							f, err := toolbox.BrowseOpen(v.Path)
							if err == nil {
								defer f.Close()
								c.result, c.err = e.segment(task, f, audio, i, o)
							} else {
								c.err = errors.New("无法读取字幕音频")
							}
							queue <- c
						}(pending, n)
						break
					}
				}
			}
			show(screen{true, primary, second})
			tick = time.After(120 * time.Millisecond)
		}
		jobs.update(ctx, s, e, v, o, key, audio, lang, action, pending == nil)
		action = ""
		if tick == nil && (jobs.menu || jobs.status.Running) {
			tick = time.After(time.Second)
		}
		select {
		case <-ctx.Done():
			return
		case <-s.captionWake:
		case <-tick:
		case action = <-s.captionActions:
		case result := <-jobs.work:
			jobs.finish(s, lang, result)
		case err := <-jobs.warming:
			jobs.warming = nil
			if err != nil {
				_ = s.send([]any{"show-text", lang.text(err.Error()), 3500})
			}
		case c := <-pending:
			reset()
			if c.err != nil {
				s.mu.Lock()
				s.view.Captions = false
				s.mu.Unlock()
				_ = s.send([]any{"show-text", lang.text(c.err.Error()), 3500})
			} else {
				chunks[c.index] = c.result
				if !c.result.CacheFailed && o.Cache {
					jobs.cached(c.index)
				}
			}
		}
	}
}

type nativeCaptionJobStatus struct {
	Cache, Checking, Running, Warming, Warmed bool
	Done, Total                               int
}

type nativeCaptionJobResult struct {
	covered []int
	index   int
	err     error
}

// Never hold the model slot or the source file across segments. Each
// background step yields to the playback window, even when the menu is closed.
type nativeCaptionJobs struct {
	menu, check, verify bool
	key                 captionOptions
	audio, next         int
	covered             []bool
	cleared             uint64
	status, sent        nativeCaptionJobStatus
	work                <-chan nativeCaptionJobResult
	cancel              context.CancelFunc
	warming             <-chan error
	batch               *captionActivity
}

func (j *nativeCaptionJobs) endBatch() {
	if j.batch != nil {
		j.batch.end()
		j.batch = nil
	}
}

func (j *nativeCaptionJobs) stop() {
	if j.cancel != nil {
		j.cancel()
		j.cancel = nil
	}
	j.work = nil
}

func (j *nativeCaptionJobs) cached(index int) {
	if index >= 0 && index < len(j.covered) && !j.covered[index] {
		j.covered[index] = true
		j.status.Done++
	}
}

func (j *nativeCaptionJobs) update(ctx context.Context, s *nativePlayback, e *captionEngine, v nativePlaybackView, o, key captionOptions, audio int, lang nativeLanguage, action string, idle bool) {
	if action == "open" {
		j.menu, j.check = true, true
	} else if action == "close" {
		j.menu = false
	}
	st := &j.status
	if !j.menu && !st.Running && !j.verify && !j.sent.Running && !j.sent.Checking && action == "" {
		return
	}
	total := int(math.Ceil(v.Duration / captionSeconds))
	if total < 0 || total > 100001 {
		total = 0
	}
	cleared := e.cleared.Load()
	if j.key != key || j.audio != audio || st.Total != total || j.cleared != cleared {
		j.stop()
		j.endBatch()
		j.key, j.audio, j.cleared = key, audio, cleared
		*st = nativeCaptionJobStatus{Cache: o.Cache, Total: total}
		j.check, j.verify, j.covered = true, false, nil
	}
	notice := func(text string) { _ = s.send([]any{"show-text", lang.text(text), 3500}) }
	switch action {
	case "warm":
		if j.warming == nil && !st.Running && !e.warmed(o) && e.activity.begin() {
			done := make(chan error, 1)
			j.warming = done
			go func() {
				defer e.activity.end()
				_, err := e.warm(o)
				done <- err
			}()
		}
	case "cancel":
		if st.Running {
			j.stop()
			j.endBatch()
			st.Running, j.check = false, true
			notice("已取消生成")
		}
	case "generate":
		switch {
		case !o.Cache:
			notice("请先在媒体预览设置中开启字幕缓存")
		case audio < 0:
			notice("请先选择视频内的音轨")
		case total == 0:
			notice("请等视频时长加载完成")
		case !st.Running && !st.Checking && j.warming == nil && st.Done < total && e.activity.begin():
			j.batch = &e.activity
			if len(j.covered) != total {
				j.covered = make([]bool, total)
			}
			st.Running, j.next = true, 0
		}
	}
	if st.Running && j.work == nil {
		for j.next < total && j.covered[j.next] {
			j.next++
		}
		if j.next == total {
			st.Running, j.check, j.verify = false, true, true
		}
	}
	if j.work == nil && audio >= 0 && total > 0 && o.Cache && (st.Running && idle || !st.Running && j.check) && e.activity.begin() {
		j.check = false
		st.Checking = !st.Running
		check, index := st.Checking, j.next
		task, cancel := context.WithCancel(ctx)
		done := make(chan nativeCaptionJobResult, 1)
		j.cancel, j.work = cancel, done
		go func() {
			defer e.activity.end()
			result := nativeCaptionJobResult{index: index}
			f, err := toolbox.BrowseOpen(v.Path)
			if err != nil {
				result.err = errors.New("无法读取字幕音频")
			} else {
				defer f.Close()
				if check {
					result.covered, result.err = e.cachedIndexes(task, f, audio, total, o)
				} else {
					part, err := e.segment(task, f, audio, index, o)
					result.err = err
					if part.CacheFailed {
						result.err = errors.New("字幕缓存写入失败，请检查磁盘空间和目录权限")
					}
				}
			}
			done <- result
		}()
	}
	st.Warming, st.Warmed = j.warming != nil, e.warmed(o)
	if j.sent != *st {
		payload, _ := json.Marshal(st)
		_ = s.send([]any{"script-message", "hamster-cc-jobs", string(payload)})
		j.sent = *st
	}
}

func (j *nativeCaptionJobs) finish(s *nativePlayback, lang nativeLanguage, result nativeCaptionJobResult) {
	j.stop()
	st := &j.status
	if result.err != nil {
		j.endBatch()
		st.Running, st.Checking, j.verify = false, false, false
		if st.Done == st.Total {
			st.Done, j.covered = 0, nil
		}
		_ = s.send([]any{"show-text", lang.text(result.err.Error()), 3500})
	} else if st.Checking {
		st.Checking, st.Done = false, 0
		j.covered = make([]bool, st.Total)
		for _, i := range result.covered {
			j.cached(i)
		}
		if j.verify {
			j.endBatch()
			j.verify = false
			message := "全片已缓存"
			if st.Done != st.Total {
				message = "字幕缓存不完整，请重新生成"
			}
			_ = s.send([]any{"show-text", lang.text(message), 2400})
		}
	} else {
		j.cached(result.index)
	}
}
