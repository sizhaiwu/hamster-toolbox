package main

import (
	"os"
	"runtime"
	"strings"

	"golang.org/x/sys/windows"
)

func captionFAT32(dir string) bool {
	f, err := os.Open(dir)
	if err != nil {
		return false
	}
	defer f.Close()
	var fs [32]uint16
	err = windows.GetVolumeInformationByHandle(windows.Handle(f.Fd()), nil, 0, nil, nil, nil, &fs[0], uint32(len(fs)))
	runtime.KeepAlive(f)
	return err == nil && strings.EqualFold(windows.UTF16ToString(fs[:]), "FAT32")
}

func captionCanResume(f *os.File) bool {
	var info windows.ByHandleFileInformation
	err := windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &info)
	runtime.KeepAlive(f)
	return err == nil && info.NumberOfLinks == 1 && info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0
}
