package main

import (
	"context"
	"testing"
)

func TestNativeCaptionPreferencesPreserveBatch(t *testing.T) {
	s, e := captionExitFixture(t)
	player := &nativePlayback{}
	v := nativePlaybackView{Duration: 3 * captionSeconds}
	var jobs nativeCaptionJobs
	defer jobs.stop()
	defer jobs.endBatch()
	update := func(o captionOptions, action string) {
		// Playback has priority, so the batch is between chunks.
		jobs.update(context.Background(), player, e, v, o, o.nativeJobKey(), 0, "", action, false)
	}
	base := e.config()
	update(base, "generate")
	jobs.finish(player, "", nativeCaptionJobResult{index: 0})
	for name, change := range map[string]func(*captionOptions){
		"auto":     func(o *captionOptions) { o.Auto = !o.Auto },
		"guests":   func(o *captionOptions) { o.Guests = !o.Guests },
		"preload":  func(o *captionOptions) { o.Preload = !o.Preload },
		"idle":     func(o *captionOptions) { o.Idle = 180 },
		"ahead":    func(o *captionOptions) { o.Ahead = 48 },
		"display":  func(o *captionOptions) { o.Display = "both" },
		"position": func(o *captionOptions) { o.Position = "top" },
	} {
		o := base
		change(&o)
		update(o, "")
		if !jobs.status.Running || jobs.status.Done != 1 || jobs.batch == nil || jobs.work != nil {
			t.Fatalf("changing %s interrupted the batch: %+v", name, jobs.status)
		}
		rejectCaptionExit(t, s)
	}
}

func TestNativeCaptionJobKeyTracksInference(t *testing.T) {
	_, e := captionExitFixture(t)
	base := e.config()
	for name, change := range map[string]func(*captionOptions){
		"model":      func(o *captionOptions) { o.Model = "turbo" },
		"language":   func(o *captionOptions) { o.Language = "ja" },
		"target":     func(o *captionOptions) { o.Target = "en" },
		"original":   func(o *captionOptions) { o.Display = "original" },
		"translator": func(o *captionOptions) { o.Translator = "mt7" },
		"cache":      func(o *captionOptions) { o.Cache = false },
	} {
		o := base
		change(&o)
		if o.nativeJobKey() == base.nativeJobKey() {
			t.Errorf("changing %s should invalidate the batch", name)
		}
	}
}
