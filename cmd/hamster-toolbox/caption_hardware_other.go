//go:build !windows

package main

import "os/exec"

func prepareCaptionWorkerPath(*exec.Cmd) {}

func readCaptionHardware() captionHardware         { return captionHardware{} }
func checkCaptionRuntime(*captionHardware, string) {}
