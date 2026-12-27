//go:build !windows

package toolbox

func BrowserNameLess(a, b string) bool { return naturalLess(a, b) }

func NewBrowserNameLess(int) func(string, string) bool { return BrowserNameLess }
