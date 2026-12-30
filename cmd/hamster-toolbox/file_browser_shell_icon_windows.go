//go:build windows

package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"unsafe"

	"golang.org/x/sys/windows"
)

var explorerGDI = windows.NewLazySystemDLL("gdi32.dll")

// Menu bitmaps are borrowed from the extension. Do not delete the handles.
// Ignore pseudo-handles and owner-drawn entries; the UI has fallback icons.
func shellMenuIcon(bitmap uintptr) string {
	if bitmap <= 12 || bitmap == ^uintptr(0) {
		return ""
	}
	icon := shellBitmap(bitmap, 64, true)
	return shellPNG(icon)
}

func shellPNG(icon *image.RGBA) string {
	if icon == nil {
		return ""
	}
	var data bytes.Buffer
	if png.Encode(&data, icon) != nil {
		return ""
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes())
}

// The caller retains ownership of the HBITMAP. GetDIBits may return a
// reserved (zero) fourth byte for an opaque video frame.
func shellBitmap(bitmap uintptr, maxEdge int32, useAlpha bool) *image.RGBA {
	var object struct {
		Kind, Width, Height, Stride int32
		Planes, Bits                uint16
		Pixels                      uintptr
	}
	n, _, _ := explorerGDI.NewProc("GetObjectW").Call(bitmap, unsafe.Sizeof(object), uintptr(unsafe.Pointer(&object)))
	if n == 0 || object.Width < 1 || object.Height < 1 || object.Width > maxEdge || object.Height > maxEdge {
		return nil
	}
	dc, _, _ := shellUser.NewProc("GetDC").Call(0)
	if dc == 0 {
		return nil
	}
	defer shellUser.NewProc("ReleaseDC").Call(0, dc)
	info := [11]uint32{40, uint32(object.Width), uint32(-object.Height), 1 | 32<<16}
	icon := image.NewRGBA(image.Rect(0, 0, int(object.Width), int(object.Height)))
	n, _, _ = explorerGDI.NewProc("GetDIBits").Call(dc, bitmap, 0, uintptr(object.Height), uintptr(unsafe.Pointer(&icon.Pix[0])), uintptr(unsafe.Pointer(&info[0])), 0)
	if n != uintptr(object.Height) {
		return nil
	}
	alpha := false
	for i := 0; i < len(icon.Pix); i += 4 {
		icon.Pix[i], icon.Pix[i+2] = icon.Pix[i+2], icon.Pix[i]
		if !useAlpha {
			icon.Pix[i+3] = 255
		}
		alpha = alpha || icon.Pix[i+3] != 0
	}
	if !alpha {
		return nil
	}
	return icon
}
