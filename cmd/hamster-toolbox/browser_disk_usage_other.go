//go:build !windows && !linux && !darwin

package main

func browserDriveUsage(string) *browserDiskUsage { return nil }
