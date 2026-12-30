//go:build !windows

package main

import "os"

func browserListingIDs(*os.File) bool        { return false }
func browserParentIDs(*os.File, string) bool { return false }
func browserOrdinaryEntry(os.FileInfo) bool  { return false }

func browserHiddenAttribute(os.FileInfo) bool { return false }
func browserSystemAttribute(os.FileInfo) bool { return false }

func browserPlatformSortAttributes(info os.FileInfo) uint8 {
	if info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0 {
		return browserAttributeExecutable
	}
	return 0
}
