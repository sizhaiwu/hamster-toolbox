package main

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

type nativeDisplay struct {
	name          string
	index, dpi    int
	width, height int // usable area, excluding the taskbar
}

func (d nativeDisplay) memoryKey(kind string) string {
	if d.name == "" {
		return kind
	}
	return fmt.Sprintf("%s@%s/%d", kind, d.name, d.dpi)
}

func validNativeMemoryKey(key string) bool {
	kind, profile, hasProfile := strings.Cut(key, "@")
	return (kind == "image" || kind == "video") && (!hasProfile || (len(profile) > 0 && len(profile) <= 64))
}

func scaleNativeSize(size nativeWindowMemory, from, to int) nativeWindowMemory {
	if from <= 0 || to <= 0 || from == to {
		return size
	}
	return nativeWindowMemory{(size.Width*to + from/2) / from, (size.Height*to + from/2) / from}
}

func (d nativeDisplay) remembered(memory map[string]nativeWindowMemory, kind string) nativeWindowMemory {
	if size := memory[d.memoryKey(kind)]; validNativeWindowMemory(size) {
		return size
	}
	// A change to Windows scaling should still use this monitor's last size,
	// even if the most recent manual resize was on another monitor.
	if d.name != "" {
		prefix := kind + "@" + d.name + "/"
		for key, size := range memory {
			if suffix, ok := strings.CutPrefix(key, prefix); ok {
				if dpi, err := strconv.Atoi(suffix); err == nil && dpi >= 48 && dpi <= 960 {
					return scaleNativeSize(size, dpi, d.dpi)
				}
			}
		}
	}
	// Unqualified entries are the portable 96-DPI fallback, including old settings.
	return scaleNativeSize(memory[kind], 96, d.dpi)
}

func (d nativeDisplay) storeSize(memory map[string]nativeWindowMemory, kind string, size nativeWindowMemory) {
	if d.name != "" {
		// Keep a single exact pixel size and the associated DPI per monitor.
		prefix := kind + "@" + d.name + "/"
		for key := range memory {
			if strings.HasPrefix(key, prefix) {
				delete(memory, key)
			}
		}
		memory[d.memoryKey(kind)] = size
	}
	memory[kind] = scaleNativeSize(size, d.dpi, 96)
}

func (d nativeDisplay) launchArgs(args []string, preset string, index int) []string {
	if d.name == "" {
		return args
	}
	if preset != "large" && d.dpi != 96 {
		size := nativeWindowMemory{800, 600}
		if preset == "medium" {
			size = nativeWindowMemory{1100, 825}
		}
		replaceNativeFit(args, scaleNativeSize(size, 96, d.dpi))
	}
	for i, arg := range args {
		if strings.HasPrefix(arg, "--geometry=") {
			// mpv percentages refer to the space left after fitting the window.
			offset := 10 + index%5*12
			args[i] = fmt.Sprintf("--geometry=+%d%%+%d%%", offset, offset)
		}
	}
	if d.index >= 0 && d.index <= 32 {
		file := args[len(args)-1]
		args = append(args[:len(args)-2], fmt.Sprintf("--screen=%d", d.index), "--", file)
	}
	return args
}

// mpv reports the associated monitor first, including for straddling windows.
// A DPI transition can also report a resize. Don't store it as a manual edit.
func (s *nativePlayback) changeDisplay(d nativeDisplay) {
	if s.display.name != d.name || s.display.dpi != d.dpi {
		s.windowDirty = false
		if s.memoryTimer != nil {
			s.memoryTimer.Stop()
		}
		until := time.Now().Add(450 * time.Millisecond)
		if until.After(s.memorySuppressedUntil) {
			s.memorySuppressedUntil = until
		}
	}
	s.display = d
}

type nativePlacement struct {
	count, index int
	portrait     bool
}

func nativePlacements(sessions []*nativePlayback, displays []nativeDisplay) []nativePlacement {
	available := make(map[string]nativeDisplay, len(displays))
	for _, d := range displays {
		available[d.name] = d
	}
	names := make([]string, len(sessions))
	counts := make(map[string]int)
	places := make([]nativePlacement, len(sessions))
	for i, s := range sessions {
		s.mu.Lock()
		d := available[s.display.name]
		s.mu.Unlock()
		if d.name == "" && len(displays) > 0 {
			d = displays[0]
		}
		names[i] = d.name
		places[i] = nativePlacement{index: counts[d.name], portrait: d.height > d.width}
		counts[d.name]++
	}
	for i, name := range names {
		places[i].count = counts[name]
	}
	return places
}
