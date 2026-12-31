package main

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

var (
	errCaptionSpace   = errors.New("可用磁盘空间不足，请清理空间或更换安装目录")
	errCaptionFAT32   = errors.New("FAT32 不支持此文件大小，请改用 NTFS 或 exFAT 磁盘")
	errCaptionOffline = errors.New("离线目录缺少文件或文件大小不符")
	errCaptionBusy    = errors.New("字幕正在使用，请稍后重试")
	errCaptionNetwork = errors.New("下载失败")
)

func captionErrorCode(err error) string {
	switch {
	case errors.Is(err, errCaptionSpace):
		return "space"
	case errors.Is(err, errCaptionFAT32):
		return "fat32"
	case errors.Is(err, errCaptionOffline):
		return "offline"
	case errors.Is(err, errCaptionHash):
		return "hash"
	case errors.Is(err, errCaptionBusy):
		return "busy"
	case errors.Is(err, errCaptionNetwork):
		return "network"
	}
	return "io"
}

// On first use the directory may not exist yet. Query the nearest existing
// parent, preserving mount points instead of assuming the drive letter.
func captionDisk(root string) (int64, bool) {
	for {
		if _, err := os.Stat(root); !os.IsNotExist(err) || filepath.Dir(root) == root {
			break
		}
		root = filepath.Dir(root)
	}
	free := int64(-1)
	if usage := transferDiskUsage(root); usage != nil && usage.Free <= math.MaxInt64 {
		free = int64(usage.Free)
	}
	return free, captionFAT32(root)
}

func (c captionComponent) model() bool {
	return slices.ContainsFunc(c.Files, func(f captionAsset) bool { return !f.archive() })
}

func (c captionComponent) present(root string) bool {
	dir := filepath.Join(root, c.ID)
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() {
		return false
	}
	if !c.model() {
		return true
	}
	for _, f := range c.Files {
		if !f.archive() && captionFileSize(filepath.Join(dir, f.Name)) >= 0 {
			return true
		}
	}
	return false
}

func captionFileSize(name string) int64 {
	if st, err := os.Lstat(name); err == nil && st.Mode().IsRegular() {
		return st.Size()
	}
	return -1
}

// Cheap presence checks for settings. The installer checks every hash before
// publishing, even if a complete file was already in the download cache.
func (c captionComponent) offlineMissing(root string) []string {
	missing := []string{}
	for _, f := range c.Files {
		if captionFileSize(filepath.Join(root, "offline", c.ID, f.Name)) != f.Size &&
			captionFileSize(filepath.Join(root, ".downloads", c.ID, f.Name+".part")) != f.Size {
			missing = append(missing, f.Name)
		}
	}
	return missing
}

// A download and its verified staging copy coexist until the component is
// published. Wheels expand on disk. Allow for the largest pinned expansions,
// and don't charge for bytes already present in a resumable download.
func (c captionComponent) space(root string, offline bool) (peak, installed int64) {
	for _, f := range c.Files {
		size := f.Size
		if f.archive() {
			switch c.ID {
			case "gpu":
				size *= 2
			case "mt", "mt7", "mtcpu":
				size *= 6
			default:
				size *= 4
			}
		}
		installed += size
		if !offline {
			have := captionFileSize(filepath.Join(root, ".downloads", c.ID, f.Name+".part"))
			if have < 0 || have > f.Size {
				have = 0
			}
			peak += f.Size - have
		}
	}
	return peak + installed, installed
}

func captionPreflight(root string, queue []captionComponent, offline bool, free int64, fat32 bool) error {
	var required, installed int64
	for _, c := range queue {
		if fat32 {
			for _, f := range c.Files {
				if f.Size > math.MaxUint32 {
					return fmt.Errorf("%w · %s", errCaptionFAT32, f.Name)
				}
			}
		}
		if offline {
			if missing := c.offlineMissing(root); len(missing) > 0 {
				return fmt.Errorf("%w · %s · %s", errCaptionOffline, c.ID, strings.Join(missing, ", "))
			}
		}
		peak, size := c.space(root, offline)
		required = max(required, installed+peak)
		installed += size
	}
	if free >= 0 && free < required {
		return fmt.Errorf("%w · %d MiB / %d MiB", errCaptionSpace, free>>20, (required+(1<<20)-1)>>20)
	}
	return nil
}
