package main

import (
	"context"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type browserSortMetadata struct {
	Count      *browserDirectoryCount `json:",omitempty"`
	Created    *time.Time             `json:",omitempty"`
	Attributes uint8                  `json:",omitempty"`
	Width      int                    `json:",omitempty"`
	Height     int                    `json:",omitempty"`
	Duration   float64                `json:",omitempty"`
	Bitrate    float64                `json:",omitempty"`
}

// Probe only when explicitly sorting by media properties. Reuse the preview
// cache and its two probe slots. Never launch a subprocess per row concurrently.
func (b *fileBrowser) populateMediaSort(ctx context.Context, items []browserEntry) error {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	jobs := make(chan *browserEntry)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				if ctx.Err() != nil {
					return
				}
				f, err := toolbox.BrowseOpen(item.Path)
				if err != nil {
					continue
				}
				st, err := f.Stat()
				if err == nil && st.Mode().IsRegular() && st.Size() == item.Size && st.ModTime().Equal(item.Modified) {
					info, err := b.probeBrowserMedia(ctx, f, st)
					if err == nil && info.Duration > 0 {
						item.SortMetadata = &browserSortMetadata{Duration: info.Duration, Bitrate: float64(st.Size()) * 8 / info.Duration}
					}
				}
				f.Close()
			}
		}()
	}
dispatch:
	for i := range items {
		item := &items[i]
		if item.SortMetadata != nil && item.SortMetadata.Duration > 0 {
			continue // Already measured by this request's media filter.
		}
		item.SortMetadata = nil
		if item.Dir || item.Kind != "video" && item.Kind != "audio" {
			continue
		}
		select {
		case jobs <- item:
		case <-ctx.Done():
			break dispatch
		}
	}
	close(jobs)
	wg.Wait()
	return ctx.Err()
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
