//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCaptionAvailableMemory(t *testing.T) {
	o := captionOptions{Model: "turbo", Engine: "gpu", Device: "auto"}
	for _, tc := range []struct {
		free, device, engine string
		budget               int
	}{
		{"[N/A]", "cuda", "gpu", 0},
		{"0", "cpu", "quality", 0},
		{"1600", "cpu", "quality", 0},
		{"3000", "cuda", "quality", 0},
		{"8000", "cuda", "gpu", 0},
		{"8000", "cpu", "quality", 1024},
	} {
		h := captionHardware{CUDA: true}
		h.nvidiaMemory("NVIDIA, 16384, " + tc.free + "\r\n")
		o.Budget = tc.budget
		p := o.resolve(h, true, true, false)
		if p.Device != tc.device || p.Engine != tc.engine {
			t.Fatalf("free %s budget %d: %+v", tc.free, tc.budget, p)
		}
	}
	o.Budget = 0
	h := captionHardware{CUDA: true, VulkanMissing: true, VRAM: 16384}
	if p := o.resolve(h, true, true, false); p.Device != "cuda" || p.Engine != "quality" || p.Reason != "vulkan" {
		t.Fatalf("Vulkan must not disable CUDA recognition: %+v", p)
	}
}

func TestCaptionDLLRequirements(t *testing.T) {
	system, py := t.TempDir(), t.TempDir()
	var h captionHardware
	checkCaptionDLLs(&h, system, py)
	if !slices.Equal(h.VCRuntimeMissing, []string{"msvcp140.dll", "msvcp140_1.dll"}) || !h.OpenMPMissing || !h.VulkanMissing {
		t.Fatal(h)
	}
	for _, file := range []string{filepath.Join(system, "msvcp140.dll"), filepath.Join(py, "msvcp140_1.dll"), filepath.Join(py, "vcomp140.dll")} {
		if err := os.WriteFile(file, []byte("present"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	checkCaptionDLLs(&h, system, py)
	if len(h.VCRuntimeMissing) != 0 || h.OpenMPMissing || !h.VulkanMissing {
		t.Fatal(h)
	}
}

func TestCaptionWorkerLongPath(t *testing.T) {
	root := filepath.Join("C:\\", strings.Repeat("用户 かな\\", 45), "ai-subtitles")
	cmd := exec.Command(filepath.Join(root, "py", "python.exe"), "-c", "pass")
	cmd.Dir = root
	prepareCaptionWorkerPath(cmd)
	if cmd.Dir != "" || cmd.Args[len(cmd.Args)-1] != root || !strings.HasPrefix(cmd.Path, "\\\\?\\") {
		t.Fatalf("%q %q %q", cmd.Path, cmd.Dir, cmd.Args)
	}
}

// Opt in with a separately staged directory containing Base, Small, M2M,
// HY-MT 1.8B, and the standalone CPU wheel. Never fetch or install in tests.
func TestCaptionStagedRuntime(t *testing.T) {
	root := os.Getenv("CAPTION_TEST_STAGED_ROOT")
	if root == "" {
		t.Skip("requires staged CPU caption components")
	}
	t.Setenv("CUDA_PATH", filepath.Join(t.TempDir(), "removed"))
	t.Setenv("HIP_PATH", filepath.Join(t.TempDir(), "removed"))
	e := newCaptionEngine(t.TempDir())
	e.root = root
	defer e.release()
	for _, tc := range []struct{ model, engine string }{{"base", "lite"}, {"small", "quality"}} {
		o := e.config()
		o.Model, o.Device, o.Engine = tc.model, "cpu", tc.engine
		r, err := e.infer(captionInput{Model: o.Model, Device: o.Device, Engine: o.Engine, Language: "ja",
			Target: "zh", Translate: true, Audio: make([]byte, 32000), Right: 1}, 15)
		if err != nil || r.ASRReady || e.warmed(o) || len(r.Lines) > 0 {
			t.Fatalf("silence must not warm %s: %+v %v", o.Model, r, err)
		}
		d := e.diagnose(context.Background(), o)
		if d.Code != "ok" || d.Device != "cpu" || d.TranslationFallback || d.Translation != tc.engine || d.Transcript == "" || d.Chinese == "" {
			t.Fatalf("diagnosis %s: %+v", o.Model, d)
		}
		t.Log(tc.model, d)
		e.release()
	}
}
