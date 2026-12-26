//go:build !windows

package toolbox

import "os"

func lowerDirectoryScanPriority() func() { return func() {} }

// DirEntry.Info may resolve a path again on these systems.
func enumeratedFileSize(os.DirEntry) (int64, bool) { return 0, false }
