//go:build windows

package toolbox

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var browserLogicalCompare = windows.NewLazySystemDLL("shlwapi.dll").NewProc("StrCmpLogicalW")

// Use the Windows logical comparison for Explorer-style numeric and locale ordering.
func BrowserNameLess(a, b string) bool {
	aa, _ := windows.UTF16PtrFromString(a)
	bb, _ := windows.UTF16PtrFromString(b)
	return logicalNameLess(a, b, aa, bb)
}

// Cache conversions only during this sort. The same name can take part in
// dozens of comparisons, particularly for large, naturally numbered lists.
func NewBrowserNameLess(count int) func(string, string) bool {
	if count < 128 {
		return BrowserNameLess
	}
	cache := make(map[string]*uint16, min(count, 8192))
	encode := func(name string) *uint16 {
		if p, ok := cache[name]; ok {
			return p
		}
		p, _ := windows.UTF16PtrFromString(name)
		cache[name] = p
		return p
	}
	return func(a, b string) bool {
		return logicalNameLess(a, b, encode(a), encode(b))
	}
}

func logicalNameLess(a, b string, aa, bb *uint16) bool {
	if aa == nil || bb == nil || browserLogicalCompare.Find() != nil {
		return naturalLess(a, b)
	}
	result, _, _ := browserLogicalCompare.Call(uintptr(unsafe.Pointer(aa)), uintptr(unsafe.Pointer(bb)))
	if int32(result) != 0 {
		return int32(result) < 0
	}
	return a < b
}
