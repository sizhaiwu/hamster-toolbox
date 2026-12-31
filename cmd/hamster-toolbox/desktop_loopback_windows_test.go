package main

import (
	"context"
	"errors"
	"os"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Fake IAudioCaptureClient. No system audio is opened, even on Windows.
func TestDesktopLoopbackPacketLifetime(t *testing.T) {
	p, _ := newLoopbackPCM(16000, 1, 16, false)
	device := &loopbackCOM{table: &[15]uintptr{}}
	frames := make([]byte, 320)
	frames[1] = 64
	call, releases := 0, 0
	device.table[3] = syscall.NewCallback(func(_ uintptr, out **byte, n, flags *uint32, _, _ uintptr) uintptr {
		call++
		switch call {
		case 1:
			*out, *n = &frames[0], 160
		case 2:
			*n, *flags = 160, 2
		case 3:
			return 0x08890001 // AUDCLNT_S_BUFFER_EMPTY
		default:
			return 0x88890004 // AUDCLNT_E_DEVICE_INVALIDATED
		}
		return 0
	})
	device.table[4] = syscall.NewCallback(func(_ uintptr, n uintptr) uintptr {
		if n != 160 {
			return 0x80070057
		}
		releases++
		clear(frames)
		return 0
	})
	var blocks int
	output := func(data []byte) {
		if releases != 2 || len(data) != 640 || data[1] != 64 || data[321] != 0 {
			t.Fatal("did not copy data before driver released its packet")
		}
		blocks++
	}
	var packet loopbackPacket
	var pinned runtime.Pinner
	pinned.Pin(&packet)
	defer pinned.Unpin()
	if err := p.drain(t.Context(), device, &packet, output); err != nil || blocks != 1 {
		t.Fatal(err, blocks, call, releases, p.emptyTicks, len(p.pending))
	}
	if err := p.drain(t.Context(), device, &packet, output); err == nil || !strings.Contains(err.Error(), "88890004") || releases != 2 {
		t.Fatal("invalidated endpoint not handled", err, releases)
	}
}

func TestDesktopLoopbackDevices(t *testing.T) {
	if os.Getenv("TOOLBOX_LOOPBACK_ENUM") != "1" {
		t.Skip("opt-in endpoint enumeration; does not open any audio stream")
	}
	devices, err := desktopAudioDevices()
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	named := 0
	for _, d := range devices {
		if d.ID == "" || d.Name == "" || seen[d.ID] {
			t.Fatal("missing device details or duplicate ID")
		}
		seen[d.ID] = true
		if d.ID != d.Name {
			named++
		}
	}
	t.Logf("active render endpoints: %d, friendly names: %d", len(devices), named)
}

func TestDesktopLoopbackMixFormat(t *testing.T) {
	f := loopbackWaveFormat{Tag: 0xfffe, Rate: 48000, Bits: 32, Channels: 2, Align: 8, Extra: 22, Subformat: windows.GUID{Data1: 3, Data3: 0x10, Data4: [8]byte{0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71}}}
	if unsafe.Sizeof(f) != 40 || unsafe.Offsetof(f.Subformat) != 24 {
		t.Fatal("invalid WAVEFORMATEXTENSIBLE layout")
	}
	p, err := f.converter()
	if err != nil || !p.float || p.rate != 48000 || p.channels != 2 {
		t.Fatal("unsupported stereo float mix")
	}
	for _, bad := range []func(*loopbackWaveFormat){
		func(f *loopbackWaveFormat) { f.Subformat.Data1 = 2 },
		func(f *loopbackWaveFormat) { f.Subformat.Data4[0] = 1 },
		func(f *loopbackWaveFormat) { f.Extra = 0 },
		func(f *loopbackWaveFormat) { f.Align = 3 },
	} {
		other := f
		bad(&other)
		if _, err := other.converter(); !errors.Is(err, errLoopbackFormat) {
			t.Fatal("invalid mix accepted")
		}
	}
}

func TestDesktopLoopbackCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := captureDesktopAudio(ctx, "", func([]byte) { t.Fatal("unexpected output") }); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
