//go:build !windows

package main

import "context"

func windowsExplorerPlaces() explorerWindowsPlaces                   { return explorerWindowsPlaces{} }
func windowsNetworkProvider() explorerNetworkProvider                { return nil }
func windowsNetworkShares(context.Context, string) ([]string, error) { return nil, nil }
func explorerNetworkDrive(string) bool                               { return false }
func explorerSystemDrives() []string                                 { return browserLocations() }
func explorerDriveName(path string) string                           { return path }

func explorerDriveAvailability(string) string { return "unknown" }
