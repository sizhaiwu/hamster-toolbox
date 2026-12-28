//go:build !windows && !linux && !darwin

package main

func browserDriveUsage(string) *browserDiskUsage { return nil }
func transferDiskUsage(string) *browserDiskUsage { return nil }
func transferSameVolume(string, string) bool     { return false }
