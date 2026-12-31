//go:build !windows

package main

import "os"

func captionFAT32(string) bool { return false }

func captionCanResume(*os.File) bool { return true }
