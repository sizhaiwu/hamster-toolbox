//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// CreateProcessW still rejects a long working directory, even with a
// verbatim prefix. Start with a fully qualified executable and have the
// worker enter its own component root once the interpreter is running.
func prepareCaptionWorkerPath(cmd *exec.Cmd) {
	if len(utf16.Encode([]rune(cmd.Path))) >= 240 && filepath.IsAbs(cmd.Path) && !strings.HasPrefix(cmd.Path, "\\\\") {
		cmd.Path = "\\\\?\\" + cmd.Path
		cmd.Args = append(cmd.Args, cmd.Dir)
		cmd.Dir = ""
	}
}

func checkCaptionRuntime(h *captionHardware, root string) {
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return
	}
	checkCaptionDLLs(h, sys, filepath.Join(root, "py"))
}

// Inspect only the loader's trusted system directory and the embedded
// interpreter, never arbitrary directories on PATH. Do not load user DLLs
// into the host process. Python itself supplies the two VCRUNTIME libraries.
func checkCaptionDLLs(h *captionHardware, system, py string) {
	present := func(dir, name string) bool {
		st, err := os.Stat(filepath.Join(dir, name))
		return err == nil && st.Mode().IsRegular() && st.Size() > 0
	}
	h.VCRuntimeMissing = nil
	for _, name := range []string{"msvcp140.dll", "msvcp140_1.dll"} {
		if !present(system, name) && !present(py, name) {
			h.VCRuntimeMissing = append(h.VCRuntimeMissing, name)
		}
	}
	h.OpenMPMissing = !present(system, "vcomp140.dll") && !present(py, "vcomp140.dll")
	h.VulkanMissing = !present(system, "vulkan-1.dll")
}

func (h *captionHardware) nvidiaMemory(line string) {
	fields := strings.Split(line, ",")
	if len(fields) != 3 || strings.TrimSpace(fields[0]) == "" {
		return
	}
	h.Adapter = strings.TrimSpace(fields[0])
	if total, err := strconv.Atoi(strings.TrimSpace(fields[1])); err == nil && total > 0 {
		h.VRAM = total
	}
	if free, err := strconv.Atoi(strings.TrimSpace(fields[2])); err == nil && free >= 0 {
		h.FreeVRAM, h.VRAMMeasured = free, true
	}
}

func readCaptionHardware() captionHardware {
	var h captionHardware
	var mem struct {
		Size, Load       uint32
		Total, Available uint64
		Other            [5]uint64
	}
	mem.Size = uint32(unsafe.Sizeof(mem))
	if ok, _, _ := windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx").Call(uintptr(unsafe.Pointer(&mem))); ok != 0 {
		h.RAM = int(mem.Total >> 20)
		h.AvailableRAM = int(mem.Available >> 20)
	}
	enum := windows.NewLazySystemDLL("user32.dll").NewProc("EnumDisplayDevicesW")
	for index := uintptr(0); index < 32; index++ {
		var d struct {
			Size        uint32
			Name        [32]uint16
			Description [128]uint16
			Flags       uint32
			ID, Key     [128]uint16
		}
		d.Size = uint32(unsafe.Sizeof(d))
		ok, _, _ := enum.Call(0, index, uintptr(unsafe.Pointer(&d)), 0)
		if ok == 0 {
			break
		}
		if d.Flags&1 != 0 && h.Adapter == "" {
			h.Adapter = windows.UTF16ToString(d.Description[:])
		}
	}
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return h
	}
	if _, err = os.Stat(filepath.Join(sys, "nvcuda.dll")); err != nil {
		return h
	}
	gpu := 0
	if devices, ok := os.LookupEnv("CUDA_VISIBLE_DEVICES"); ok {
		first, _, _ := strings.Cut(strings.TrimSpace(devices), ",")
		if first == "" || first == "-1" {
			return h
		}
		if index, err := strconv.Atoi(first); err == nil && index >= 0 {
			gpu = index
		}
	}
	// A missing diagnostic utility doesn't rule out a CUDA-capable driver.
	// The actual compute type is checked by CTranslate2 when the worker starts.
	h.CUDA = true
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(sys, "nvidia-smi.exe"), "--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits")
	prepareNativePlayerCommand(cmd)
	cmd.WaitDelay = time.Second
	data, err := cmd.Output()
	if err != nil {
		return h
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if gpu < len(lines) {
		h.nvidiaMemory(lines[gpu])
	}
	return h
}
