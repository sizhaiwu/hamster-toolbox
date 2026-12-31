package main

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	loopbackOLE        = windows.NewLazySystemDLL("ole32.dll")
	loopbackCreate     = loopbackOLE.NewProc("CoCreateInstance")
	loopbackClear      = loopbackOLE.NewProc("PropVariantClear")
	loopbackClass      = windows.GUID{Data1: 0xbcde0395, Data2: 0xe52f, Data3: 0x467c, Data4: [8]byte{0x8e, 0x3d, 0xc4, 0x57, 0x92, 0x91, 0x69, 0x2e}}
	loopbackEnumerator = windows.GUID{Data1: 0xa95664d2, Data2: 0x9614, Data3: 0x4f35, Data4: [8]byte{0xa7, 0x46, 0xde, 0x8d, 0xb6, 0x36, 0x17, 0xe6}}
	loopbackClient     = windows.GUID{Data1: 0x1cb9ad4c, Data2: 0xdbfa, Data3: 0x4c32, Data4: [8]byte{0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2}}
	loopbackCapture    = windows.GUID{Data1: 0xc8adbd64, Data2: 0xe71e, Data3: 0x48a0, Data4: [8]byte{0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17}}
	loopbackNameKey    = struct {
		Format windows.GUID
		ID     uint32
	}{
		windows.GUID{Data1: 0xa45c254e, Data2: 0xdf1c, Data3: 0x4efd, Data4: [8]byte{0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0}}, 14,
	}
)

type loopbackCOM struct{ table *[15]uintptr }

func (c *loopbackCOM) release() { syscall.SyscallN(c.table[2], uintptr(unsafe.Pointer(c))) }

func loopbackError(hr uintptr) error {
	if int32(hr) < 0 {
		return fmt.Errorf("播放设备不可用（WASAPI 0x%08X）", uint32(hr))
	}
	return nil
}

// Keep the COM apartment, packet reads and all Release calls on one thread.
func withLoopbackEnumerator(fn func(*loopbackCOM) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		return fmt.Errorf("无法初始化系统音频：%w", err)
	}
	defer windows.CoUninitialize()
	var enumerator *loopbackCOM
	hr, _, _ := loopbackCreate.Call(uintptr(unsafe.Pointer(&loopbackClass)), 0, 1, uintptr(unsafe.Pointer(&loopbackEnumerator)), uintptr(unsafe.Pointer(&enumerator)))
	if err := loopbackError(hr); err != nil {
		return err
	}
	defer enumerator.release()
	return fn(enumerator)
}

func loopbackName(device *loopbackCOM) string {
	var store *loopbackCOM
	// IMMDevice::OpenPropertyStore(STGM_READ)
	hr, _, _ := syscall.SyscallN(device.table[4], uintptr(unsafe.Pointer(device)), 0, uintptr(unsafe.Pointer(&store)))
	if int32(hr) < 0 {
		return ""
	}
	defer store.release()
	var value struct {
		Type     uint16
		Reserved [3]uint16
		Text     *uint16
		Padding  uintptr
	}
	// IPropertyStore::GetValue(PKEY_Device_FriendlyName)
	hr, _, _ = syscall.SyscallN(store.table[5], uintptr(unsafe.Pointer(store)), uintptr(unsafe.Pointer(&loopbackNameKey)), uintptr(unsafe.Pointer(&value)))
	if int32(hr) < 0 {
		return ""
	}
	defer loopbackClear.Call(uintptr(unsafe.Pointer(&value)))
	if value.Type != 31 || value.Text == nil {
		return ""
	} // VT_LPWSTR
	return windows.UTF16PtrToString(value.Text)
}

// Even explicit IDs must match an active render endpoint. Never select an
// input device, including when an old device ID no longer exists.
func visitLoopbackDevices(enum *loopbackCOM, visit func(*loopbackCOM, string) bool) error {
	var list *loopbackCOM
	// IMMDeviceEnumerator::EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
	hr, _, _ := syscall.SyscallN(enum.table[3], uintptr(unsafe.Pointer(enum)), 0, 1, uintptr(unsafe.Pointer(&list)))
	if err := loopbackError(hr); err != nil {
		return err
	}
	defer list.release()
	var count uint32
	hr, _, _ = syscall.SyscallN(list.table[3], uintptr(unsafe.Pointer(list)), uintptr(unsafe.Pointer(&count)))
	if err := loopbackError(hr); err != nil {
		return err
	}
	for i := range count {
		var device *loopbackCOM
		hr, _, _ = syscall.SyscallN(list.table[4], uintptr(unsafe.Pointer(list)), uintptr(i), uintptr(unsafe.Pointer(&device)))
		if int32(hr) < 0 {
			continue
		}
		var text *uint16
		hr, _, _ = syscall.SyscallN(device.table[5], uintptr(unsafe.Pointer(device)), uintptr(unsafe.Pointer(&text)))
		if int32(hr) < 0 || text == nil {
			device.release()
			continue
		}
		id := windows.UTF16PtrToString(text)
		windows.CoTaskMemFree(unsafe.Pointer(text))
		stop := visit(device, id)
		device.release()
		if stop {
			break
		}
	}
	return nil
}

func desktopAudioDevices() ([]desktopAudioDevice, error) {
	devices := []desktopAudioDevice{}
	err := withLoopbackEnumerator(func(enum *loopbackCOM) error {
		return visitLoopbackDevices(enum, func(device *loopbackCOM, id string) bool {
			name := loopbackName(device)
			if name == "" {
				name = id
			}
			devices = append(devices, desktopAudioDevice{ID: id, Name: name})
			return false
		})
	})
	return devices, err
}

func captureDesktopAudio(ctx context.Context, deviceID string, onPCM func([]byte)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if onPCM == nil {
		return errors.New("缺少音频处理器")
	}
	return withLoopbackEnumerator(func(enum *loopbackCOM) error {
		if deviceID == "" {
			// IMMDeviceEnumerator::GetDefaultAudioEndpoint(eRender, eMultimedia)
			var device *loopbackCOM
			hr, _, _ := syscall.SyscallN(enum.table[4], uintptr(unsafe.Pointer(enum)), 0, 1, uintptr(unsafe.Pointer(&device)))
			if err := loopbackError(hr); err != nil {
				return err
			}
			defer device.release()
			return runLoopback(ctx, device, onPCM)
		}
		result := errors.New("所选播放设备已不可用，请重新选择")
		err := visitLoopbackDevices(enum, func(device *loopbackCOM, id string) bool {
			if id != deviceID {
				return false
			}
			result = runLoopback(ctx, device, onPCM)
			return true
		})
		if err != nil {
			return err
		}
		return result
	})
}

// WAVEFORMATEX followed by the optional WAVEFORMATEXTENSIBLE fields.
type loopbackWaveFormat struct {
	Tag, Channels                 uint16
	Rate, BytesPerSecond          uint32
	Align, Bits, Extra, ValidBits uint16
	Mask                          uint32
	Subformat                     windows.GUID
}

func (f *loopbackWaveFormat) converter() (*loopbackPCM, error) {
	tag := uint32(f.Tag)
	if tag == 0xfffe {
		if f.Extra < 22 || f.Subformat.Data2 != 0 || f.Subformat.Data3 != 0x10 || f.Subformat.Data4 != [8]byte{0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71} {
			return nil, errLoopbackFormat
		}
		tag = f.Subformat.Data1
	}
	if (tag != 1 && tag != 3) || int(f.Align) != int(f.Channels)*int(f.Bits)/8 {
		return nil, errLoopbackFormat
	}
	p, err := newLoopbackPCM(int(f.Rate), int(f.Channels), int(f.Bits), tag == 3)
	if err == nil && f.Tag == 0xfffe {
		p.speakers(f.Mask)
	}
	return p, err
}

// Shared WASAPI loopback reads the output mix without changing volume,
// opening a microphone or attaching to any individual application.
func runLoopback(ctx context.Context, device *loopbackCOM, onPCM func([]byte)) error {
	var client *loopbackCOM
	hr, _, _ := syscall.SyscallN(device.table[3], uintptr(unsafe.Pointer(device)), uintptr(unsafe.Pointer(&loopbackClient)), 1, 0, uintptr(unsafe.Pointer(&client)))
	if err := loopbackError(hr); err != nil {
		return err
	}
	defer client.release()
	var mix *loopbackWaveFormat
	hr, _, _ = syscall.SyscallN(client.table[8], uintptr(unsafe.Pointer(client)), uintptr(unsafe.Pointer(&mix)))
	if err := loopbackError(hr); err != nil {
		return err
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(mix))
	pcm, err := mix.converter()
	if err != nil {
		return err
	}

	const loopbackFlag = 0x20000
	const bufferDuration = 2000000 // 200ms, in 100ns units
	// IAudioClient::Initialize in shared mode. Both time arguments are 64-bit.
	if unsafe.Sizeof(uintptr(0)) == 4 {
		hr, _, _ = syscall.SyscallN(client.table[3], uintptr(unsafe.Pointer(client)), 0, loopbackFlag, bufferDuration, 0, 0, 0, uintptr(unsafe.Pointer(mix)), 0)
	} else {
		hr, _, _ = syscall.SyscallN(client.table[3], uintptr(unsafe.Pointer(client)), 0, loopbackFlag, bufferDuration, 0, uintptr(unsafe.Pointer(mix)), 0)
	}
	if err = loopbackError(hr); err != nil {
		return err
	}
	var capture *loopbackCOM
	hr, _, _ = syscall.SyscallN(client.table[14], uintptr(unsafe.Pointer(client)), uintptr(unsafe.Pointer(&loopbackCapture)), uintptr(unsafe.Pointer(&capture)))
	if err = loopbackError(hr); err != nil {
		return err
	}
	defer capture.release()
	if err = ctx.Err(); err != nil {
		return err
	}
	hr, _, _ = syscall.SyscallN(client.table[10], uintptr(unsafe.Pointer(client))) // Start
	if err = loopbackError(hr); err != nil {
		return err
	}
	defer syscall.SyscallN(client.table[11], uintptr(unsafe.Pointer(client))) // Stop
	var packet loopbackPacket
	var pinned runtime.Pinner
	pinned.Pin(&packet)
	defer pinned.Unpin()
	ticker := time.NewTicker(loopbackPeriod)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		if err = pcm.drain(ctx, capture, &packet, onPCM); err != nil {
			return err
		}
	}
}

// Stable addresses for GetBuffer's out parameters across native calls.
type loopbackPacket struct {
	data         *byte
	count, flags uint32
}

// Drain all currently available packets. Release each driver buffer before
// calling application code, including when the packet only represents silence.
func (p *loopbackPCM) drain(ctx context.Context, capture *loopbackCOM, out *loopbackPacket, onPCM func([]byte)) error {
	received := false
	for ctx.Err() == nil {
		hr, _, _ := syscall.SyscallN(capture.table[3], uintptr(unsafe.Pointer(capture)), uintptr(unsafe.Pointer(&out.data)), uintptr(unsafe.Pointer(&out.count)), uintptr(unsafe.Pointer(&out.flags)), 0, 0)
		data, count, flags := out.data, out.count, out.flags
		*out = loopbackPacket{}
		if err := loopbackError(hr); err != nil {
			return err
		}
		if count == 0 { // AUDCLNT_S_BUFFER_EMPTY
			p.emit(received, onPCM)
			return nil
		}
		received = true
		silent := flags&2 != 0 // AUDCLNT_BUFFERFLAGS_SILENT may leave data unset
		if count > uint32(p.rate) || !silent && data == nil {
			syscall.SyscallN(capture.table[4], uintptr(unsafe.Pointer(capture)), uintptr(count))
			return errLoopbackFormat
		}
		var packet []byte
		if !silent {
			packet = unsafe.Slice(data, int(count)*p.channels*p.sampleBytes)
		}
		p.convert(packet, int(count), flags&1 != 0)
		hr, _, _ = syscall.SyscallN(capture.table[4], uintptr(unsafe.Pointer(capture)), uintptr(count))
		if err := loopbackError(hr); err != nil {
			return err
		}
	}
	return ctx.Err()
}
