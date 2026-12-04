//go:build !windows && !linux

package toolbox

// Use conservative CPU recommendations when free-memory detection is unavailable.
func availableWorkerMemory() uint64 { return 0 }
