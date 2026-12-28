package main

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func transferSameVolume(src, dst string) bool {
	volume := filepath.VolumeName(src)
	return volume != "" && strings.EqualFold(volume, filepath.VolumeName(dst))
}

func browserDriveUsage(path string) *browserDiskUsage {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil || windows.GetDriveType(name) != windows.DRIVE_FIXED {
		return nil
	}
	return transferDiskUsage(path)
}

func transferDiskUsage(path string) *browserDiskUsage {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil
	}
	var total, free uint64
	if windows.GetDiskFreeSpaceEx(name, &free, &total, nil) != nil {
		return nil
	}
	return availableBrowserDiskUsage(total, free)
}
