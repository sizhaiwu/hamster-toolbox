package main

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type browserSortMetadata struct {
	Count      *browserDirectoryCount `json:",omitempty"`
	Created    *time.Time             `json:",omitempty"`
	Attributes uint8                  `json:",omitempty"`
	Width      int                    `json:",omitempty"`
	Height     int                    `json:",omitempty"`
}

const (
	browserAttributeReadOnly = 1 << iota
	browserAttributeHidden
	browserAttributeSystem
	browserAttributeArchive
	browserAttributeExecutable
)

func browserMetadataSort(key string) string {
	switch key {
	case "created", "attributes", "image-size", "count":
		return key
	}
	return ""
}

func (b *fileBrowser) listingSortMetadata(ctx context.Context, key, path, kind, program string, info os.FileInfo) *browserSortMetadata {
	switch key {
	case "created":
		if created := browserCreationTime(path, info); !created.IsZero() {
			return &browserSortMetadata{Created: &created}
		}
	case "attributes":
		flags := browserPlatformSortAttributes(info)
		if info.Mode().Perm()&0222 == 0 {
			flags |= browserAttributeReadOnly
		}
		if strings.HasPrefix(info.Name(), ".") {
			flags |= browserAttributeHidden
		}
		return &browserSortMetadata{Attributes: flags}
	case "image-size":
		if kind != "image" || !info.Mode().IsRegular() {
			return nil
		}
		slots := b.mediaState().imageSlots
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		case <-ctx.Done():
			return nil
		}
		f, err := toolbox.BrowseOpen(path)
		if err != nil {
			return nil
		}
		defer f.Close()
		if current, err := f.Stat(); err != nil || !os.SameFile(info, current) {
			return nil
		}
		width, height, _, err := toolbox.BrowserImageDimensions(ctx, program, f)
		if err == nil && width > 0 && height > 0 && width <= 1<<24 && height <= 1<<24 {
			return &browserSortMetadata{Width: width, Height: height}
		}
	}
	return nil
}
