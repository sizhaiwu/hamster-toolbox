//go:build windows

package main

import (
	"context"
	"image"
	"image/color"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// WIC interfaces from wincodec.h. Instantiate the Windows JPEG decoder
// explicitly, without selecting third-party codecs by extension or path.
var (
	jpegWICFactoryClass = windows.GUID{Data1: 0xcacaf262, Data2: 0x9370, Data3: 0x4615, Data4: [8]byte{0xa1, 0x3b, 0x9f, 0x55, 0x39, 0xda, 0x4c, 0x0a}}
	jpegWICFactoryIID   = windows.GUID{Data1: 0xec5ec8a9, Data2: 0xc395, Data3: 0x4314, Data4: [8]byte{0x9c, 0x77, 0x54, 0xd7, 0xa9, 0x35, 0xff, 0x70}}
	jpegWICDecoderClass = windows.GUID{Data1: 0x9456a480, Data2: 0xe88b, Data3: 0x43ea, Data4: [8]byte{0x9e, 0x73, 0x0b, 0x2d, 0x9b, 0x71, 0xb1, 0xca}}
	jpegWICDecoderIID   = windows.GUID{Data1: 0x9edde9e7, Data2: 0x8dee, Data3: 0x47ea, Data4: [8]byte{0x99, 0xdf, 0xe6, 0xfa, 0xf2, 0xed, 0x44, 0xbf}}
	jpegWICTransformIID = windows.GUID{Data1: 0x3b16811b, Data2: 0x6a43, Data3: 0x4ec9, Data4: [8]byte{0xb7, 0x13, 0x3d, 0x5a, 0x0c, 0x13, 0xb9, 0x40}}
	jpegWICBGR          = windows.GUID{Data1: 0x6fddc324, Data2: 0x4e03, Data3: 0x4bfe, Data4: [8]byte{0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x0c}}
	jpegWICGray         = windows.GUID{Data1: 0x6fddc324, Data2: 0x4e03, Data3: 0x4bfe, Data4: [8]byte{0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x08}}
)

func jpegWICObject(class, iid *windows.GUID) *shortcutCOM {
	var object *shortcutCOM
	hr, _, _ := shortcutCreate.Call(uintptr(unsafe.Pointer(class)), 0, 1, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&object)))
	if int32(hr) < 0 {
		return nil
	}
	return object
}

// The decoder's reduced image can have a one-pixel rounding difference in
// aspect. Expose the original bounds and sample the reduced pixels directly,
// avoiding a second full-frame allocation just to rearrange BGR channels.
type sampledJPEG struct {
	bounds         image.Rectangle
	pixels         []byte
	w, h, channels int
}

func (s *sampledJPEG) Bounds() image.Rectangle { return s.bounds }
func (s *sampledJPEG) ColorModel() color.Model { return color.RGBAModel }
func (s *sampledJPEG) At(x, y int) color.Color {
	if !image.Pt(x, y).In(s.bounds) {
		return color.RGBA{}
	}
	sx := int(int64(x) * int64(s.w) / int64(s.bounds.Dx()))
	sy := int(int64(y) * int64(s.h) / int64(s.bounds.Dy()))
	i := (sy*s.w + sx) * s.channels
	if s.channels == 1 {
		return color.Gray{Y: s.pixels[i]}
	}
	return color.RGBA{R: s.pixels[i+2], G: s.pixels[i+1], B: s.pixels[i], A: 255}
}

// Preserve both rounding steps in At, but map columns once per thumbnail.
// WIC's BGR and grayscale buffers are opaque, so no alpha blending or
// per-pixel color.Color allocation is needed.
func (s *sampledJPEG) drawThumbnail(dst *image.RGBA, width, height, orientation int) {
	w, h := int64(s.bounds.Dx()), int64(s.bounds.Dy())
	columns := make([]int, width)
	for x := range columns {
		columns[x] = int(int64(x)*w/int64(width)*int64(s.w)/w) * s.channels
	}
	for y := 0; y < height; y++ {
		row := int(int64(y)*h/int64(height)*int64(s.h)/h) * s.w * s.channels
		for x, offset := range columns {
			i := row + offset
			b := s.pixels[i]
			pixel := color.RGBA{R: b, G: b, B: b, A: 255}
			if s.channels == 3 {
				pixel.R, pixel.G = s.pixels[i+2], s.pixels[i+1]
			}
			dx, dy := x, y
			if orientation != 1 {
				dx, dy = binOrientedPoint(x, y, width, height, orientation)
			}
			dst.SetRGBA(dx, dy, pixel)
		}
	}
}

// Map the validated handle read-only. The stream references this memory
// until its last COM release. Never reopen a filename or map remote files.
func scaledBrowserJPEG(ctx context.Context, f *os.File, size int64, width, height, wantW, wantH int) image.Image {
	if ctx.Err() != nil || networkSizePath(f.Name()) {
		return nil
	}
	mapping, err := windows.CreateFileMapping(windows.Handle(f.Fd()), nil, windows.PAGE_READONLY, 0, 0, nil)
	runtime.KeepAlive(f)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(mapping)
	addr, err := windows.MapViewOfFile(mapping, windows.FILE_MAP_READ, 0, 0, uintptr(size))
	if err != nil {
		return nil
	}
	defer windows.UnmapViewOfFile(addr)

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := shortcutInitialize.Call(0, 0)
	if int32(hr) < 0 {
		return nil
	}
	defer shortcutUninitialize.Call()
	factory := jpegWICObject(&jpegWICFactoryClass, &jpegWICFactoryIID)
	if factory == nil {
		return nil
	}
	defer shellRelease(factory)
	var stream, frame, transform *shortcutCOM
	// IWICImagingFactory::CreateStream, IWICStream::InitializeFromMemory
	hr, _, _ = syscall.SyscallN(factory.table[14], uintptr(unsafe.Pointer(factory)), uintptr(unsafe.Pointer(&stream)))
	if int32(hr) < 0 || stream == nil {
		return nil
	}
	defer shellRelease(stream)
	hr, _, _ = syscall.SyscallN(stream.table[16], uintptr(unsafe.Pointer(stream)), addr, uintptr(size))
	if int32(hr) < 0 {
		return nil
	}
	decoder := jpegWICObject(&jpegWICDecoderClass, &jpegWICDecoderIID)
	if decoder == nil {
		return nil
	}
	defer shellRelease(decoder)
	// IWICBitmapDecoder::Initialize (metadata on demand), GetFrame(0)
	hr, _, _ = syscall.SyscallN(decoder.table[4], uintptr(unsafe.Pointer(decoder)), uintptr(unsafe.Pointer(stream)), 0)
	if int32(hr) < 0 {
		return nil
	}
	hr, _, _ = syscall.SyscallN(decoder.table[13], uintptr(unsafe.Pointer(decoder)), 0, uintptr(unsafe.Pointer(&frame)))
	if int32(hr) < 0 || frame == nil {
		return nil
	}
	defer shellRelease(frame)
	var w, h uint32
	hr, _, _ = syscall.SyscallN(frame.table[3], uintptr(unsafe.Pointer(frame)), uintptr(unsafe.Pointer(&w)), uintptr(unsafe.Pointer(&h)))
	if int32(hr) < 0 || int(w) != width || int(h) != height {
		return nil
	}
	hr, _, _ = syscall.SyscallN(frame.table[0], uintptr(unsafe.Pointer(frame)), uintptr(unsafe.Pointer(&jpegWICTransformIID)), uintptr(unsafe.Pointer(&transform)))
	if int32(hr) < 0 || transform == nil {
		return nil
	}
	defer shellRelease(transform)
	// IWICBitmapSourceTransform::GetClosestSize, GetClosestPixelFormat,
	// CopyPixels. Only use reduced decoding with a bounded output buffer.
	w, h = uint32(wantW), uint32(wantH)
	hr, _, _ = syscall.SyscallN(transform.table[4], uintptr(unsafe.Pointer(transform)), uintptr(unsafe.Pointer(&w)), uintptr(unsafe.Pointer(&h)))
	if int32(hr) < 0 || int(w) < wantW || int(h) < wantH || int(w) > width || int(h) > height ||
		(int(w) == width && int(h) == height) || uint64(w)*uint64(h) > 2_000_000 {
		return nil
	}
	format := jpegWICBGR
	hr, _, _ = syscall.SyscallN(transform.table[5], uintptr(unsafe.Pointer(transform)), uintptr(unsafe.Pointer(&format)))
	if int32(hr) < 0 || ctx.Err() != nil {
		return nil
	}
	channels := 3
	if format == jpegWICGray {
		channels = 1
	} else if format != jpegWICBGR {
		return nil
	}
	stride := int(w) * channels
	pixels := make([]byte, stride*int(h))
	hr, _, _ = syscall.SyscallN(transform.table[3], uintptr(unsafe.Pointer(transform)), 0, uintptr(w), uintptr(h), uintptr(unsafe.Pointer(&format)), 0, uintptr(stride), uintptr(len(pixels)), uintptr(unsafe.Pointer(&pixels[0])))
	if int32(hr) < 0 || ctx.Err() != nil {
		return nil
	}
	return &sampledJPEG{image.Rect(0, 0, width, height), pixels, int(w), int(h), channels}
}
