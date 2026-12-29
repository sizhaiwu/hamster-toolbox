package main

import (
	"cmp"
	"errors"
	"path/filepath"
	"sort"
	"strings"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func validBrowserSort(key string) bool {
	switch key {
	case "name", "modified", "type", "size", "created", "extension", "attributes", "image-size", "count", "total-count", "duration", "bitrate":
		return true
	}
	return false
}

func browserPageSizeValid(size int) bool {
	switch size {
	case 50, 100, 200, 500, 1000:
		return true
	}
	return false
}
func browserListOptions(key, order string, size int) (string, string, int, error) {
	if key == "" {
		key = "name"
	}
	if !validBrowserSort(key) {
		return "", "", 0, errors.New("排序方式无效")
	}
	if order == "" {
		order = "asc"
		if key == "modified" || key == "created" || key == "size" || key == "image-size" || key == "count" || key == "total-count" || key == "duration" || key == "bitrate" {
			order = "desc"
		}
	}
	if order != "asc" && order != "desc" {
		return "", "", 0, errors.New("排序方向无效")
	}
	if size == 0 {
		size = 200
	}
	if !browserPageSizeValid(size) {
		return "", "", 0, errors.New("每页条数请选择 50、100、200、500 或 1000")
	}
	return key, order, size, nil
}
func sortBrowserEntries(items []browserEntry, key, order string) {
	sortBrowserEntriesWithFolders(items, key, order, "always")
}

func sortBrowserEntriesWithFolders(items []browserEntry, key, order, folders string) {
	less := browserEntryLess(key, order, folders, toolbox.NewBrowserNameLess(len(items)))
	sort.Slice(items, func(i, j int) bool { return less(items[i], items[j]) })
}

func browserEntryLess(key, order, folders string, nameLess func(string, string) bool) func(browserEntry, browserEntry) bool {
	return func(a, b browserEntry) bool {
		if a.Dir != b.Dir && folders != "mixed" {
			if folders == "first" && order == "desc" {
				return b.Dir
			}
			return a.Dir
		}
		if key == "size" || key == "total-count" {
			_, knownA := browserSortMeasure(a, key)
			_, knownB := browserSortMeasure(b, key)
			if knownA != knownB {
				return knownA
			}
		}
		if key == "created" || key == "image-size" || key == "count" || key == "duration" || key == "bitrate" {
			if (a.SortMetadata == nil) != (b.SortMetadata == nil) {
				return a.SortMetadata != nil
			}
		}
		compare := compareBrowserSortMetadata(a, b, key)
		if compare == 0 {
			// Only identical names need a path tiebreaker.
			left, right := a.sortName(key), b.sortName(key)
			if left != right {
				if order == "desc" {
					return nameLess(right, left)
				}
				return nameLess(left, right)
			}
			compare = strings.Compare(a.Path, b.Path)
		}
		if order == "desc" {
			return compare > 0
		}
		return compare < 0
	}
}

func (item *browserEntry) sortName(key string) string {
	// In This PC the volume label is for display only. Compare the root
	// paths so renaming a volume never changes the drive-letter order.
	if key == "name" && item.Kind == "drive" {
		return item.Path
	}
	return item.Name
}

func compareBrowserSortMetadata(a, b browserEntry, key string) int {
	switch key {
	case "size", "total-count":
		x, _ := browserSortMeasure(a, key)
		y, _ := browserSortMeasure(b, key)
		return cmp.Compare(x, y)
	case "modified":
		return a.Modified.Compare(b.Modified)
	case "type":
		if a.Dir != b.Dir {
			if a.Dir {
				return -1
			}
			return 1
		}
		if !a.Dir {
			return strings.Compare(a.Kind, b.Kind)
		}
	case "extension":
		return strings.Compare(browserSortExtension(a), browserSortExtension(b))
	case "created", "attributes", "image-size", "count", "duration", "bitrate":
		if a.SortMetadata == nil || b.SortMetadata == nil {
			return 0
		}
		left, right := a.SortMetadata, b.SortMetadata
		switch key {
		case "duration":
			return cmp.Compare(left.Duration, right.Duration)
		case "bitrate":
			return cmp.Compare(left.Bitrate, right.Bitrate)
		case "created":
			return left.Created.Compare(*right.Created)
		case "attributes":
			return cmp.Compare(left.Attributes, right.Attributes)
		case "count":
			return cmp.Compare(left.Count.Files, right.Count.Files)
		case "image-size":
			areaA, areaB := int64(left.Width)*int64(left.Height), int64(right.Width)*int64(right.Height)
			return cmp.Or(cmp.Compare(areaA, areaB), cmp.Compare(left.Width, right.Width))
		}
	}
	return 0
}

func browserSortExtension(item browserEntry) string {
	if item.Dir {
		return ""
	}
	ext := filepath.Ext(item.Name)
	if ext == item.Name || ext == "." {
		return ""
	}
	return strings.ToLower(ext)
}

func browserSortMeasure(item browserEntry, key string) (int64, bool) {
	if key == "total-count" {
		if stat := item.FolderSize; item.Dir && stat != nil && stat.Complete && stat.Skipped == 0 {
			return stat.Files, true
		}
		return 0, false
	}
	return browserSortSize(item)
}

func browserSortSize(item browserEntry) (int64, bool) {
	if !item.Dir {
		return item.Size, true
	}
	if stat := item.FolderSize; stat != nil && stat.Complete && stat.Skipped == 0 {
		return stat.Size, true
	}
	return 0, false
}
