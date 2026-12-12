//go:build linux || darwin

package main

import (
	"math"

	"golang.org/x/sys/unix"
)

func browserDriveUsage(path string) *browserDiskUsage {
	var stat unix.Statfs_t
	if unix.Statfs(path, &stat) != nil || stat.Bsize <= 0 {
		return nil
	}
	block := uint64(stat.Bsize)
	total, free := uint64(stat.Blocks), uint64(stat.Bavail)
	if total > math.MaxUint64/block || free > total {
		return nil
	}
	return availableBrowserDiskUsage(total*block, free*block)
}
