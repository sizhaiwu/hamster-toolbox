package main

import "golang.org/x/sys/windows"

func browserDriveUsage(path string) *browserDiskUsage {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil || windows.GetDriveType(name) != windows.DRIVE_FIXED {
		return nil
	}
	var total, free uint64
	if windows.GetDiskFreeSpaceEx(name, &free, &total, nil) != nil {
		return nil
	}
	return availableBrowserDiskUsage(total, free)
}
