//go:build !windows && !linux && !darwin

package main

import (
	"os"
	"time"
)

func browserCreationTime(string, os.FileInfo) time.Time { return time.Time{} }
