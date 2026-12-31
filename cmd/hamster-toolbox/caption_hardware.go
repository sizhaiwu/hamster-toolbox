package main

import (
	"sync"
	"time"
)

// Probe on demand, never on the application's startup path. Keep the same
// budget while a model is resident: counting its allocations against its
// own budget would cause repeated CPU/GPU switches between adjacent chunks.
var captionProbe struct {
	sync.Mutex
	hardware captionHardware
	checked  time.Time
}

func captionMachine(resident bool) captionHardware {
	captionProbe.Lock()
	defer captionProbe.Unlock()
	if captionProbe.checked.IsZero() || (!resident && time.Since(captionProbe.checked) >= 30*time.Second) {
		captionProbe.hardware = readCaptionHardware()
		captionProbe.checked = time.Now()
	}
	return captionProbe.hardware
}

type captionHardware struct {
	Adapter                           string
	RAM, VRAM, AvailableRAM, FreeVRAM int // MiB
	CUDA, VRAMMeasured                bool
	VCRuntimeMissing                  []string
	OpenMPMissing, VulkanMissing      bool
}
type captionPlan struct {
	captionHardware
	Device, Engine, Reason string
}

func (o captionOptions) resolve(h captionHardware, gpu, quality, fallback bool) captionPlan {
	p := captionPlan{captionHardware: h}
	switch {
	case o.Device == "cpu":
		p.Reason = "cpu"
	case !h.CUDA:
		p.Reason = "driver"
	case !gpu:
		p.Reason = "component"
	case fallback:
		p.Reason = "fallback"
	}
	if p.Reason != "" {
		o.Device = "cpu"
	}
	// A reported zero means exhausted, whereas zero in the user's budget
	// means automatic. A missing free-memory reading falls back to total.
	limit := h.VRAM
	if h.VRAMMeasured || h.FreeVRAM > 0 {
		if limit == 0 || h.FreeVRAM < limit {
			limit = max(1, h.FreeVRAM)
		}
	}
	if limit > 0 && (o.Budget == 0 || limit < o.Budget) {
		o.Budget = limit
	}
	if p.Reason == "" && h.VulkanMissing && quality && o.Engine == "gpu" {
		// Only the HY backend requires Vulkan. CUDA recognition is independent.
		o.Engine = "quality"
		p.Reason = "vulkan"
	}
	p.Device, p.Engine = o.plan(quality)
	if p.Reason == "" && (p.Device == "cpu" || quality && o.Engine == "gpu" && p.Engine != "gpu" && p.Engine != "gpu7") {
		p.Reason = "budget"
	}
	if p.Device == "auto" {
		p.Device = "cuda"
	}
	return p
}
func (e *captionEngine) hasTranslator(o captionOptions) bool {
	if o.Translator == "mt7" {
		return captionInstalled(e.location(), "mt7")
	}
	return e.hasTranslationModel()
}
func (e *captionEngine) devicePlan(o captionOptions) captionPlan {
	root := e.location()
	h := captionMachine(e.resident.Load() != nil)
	checkCaptionRuntime(&h, root)
	return o.resolve(h, captionInstalled(root, "gpu"), e.hasTranslator(o), time.Now().Unix() < e.fallbackUntil.Load())
}
