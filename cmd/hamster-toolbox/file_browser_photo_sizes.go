package main

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type photoSize struct{ Width, Height int }

// Only the photo wall requests these headers. Keep directory enumeration and
// full thumbnail decoders independent, including when one of the files is slow.
func (b *fileBrowser) photoSizes(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Items []struct{ Path, Version string }
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || len(req.Items) == 0 || len(req.Items) > 64 {
		http.Error(w, "图片尺寸请求无效", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	slots := b.mediaState().photoSlots
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		http.Error(w, "读取图片尺寸超时", http.StatusServiceUnavailable)
		return
	}
	// Preserve indices. A stale, unreadable or unsupported file only falls
	// back to the thumbnail for that one entry.
	sizes := make([]photoSize, len(req.Items))
	read := func(start, step int) {
		for i := start; i < len(req.Items) && ctx.Err() == nil; i += step {
			item := req.Items[i]
			sizes[i] = b.photoSize(r, local, item.Path, item.Version)
		}
	}
	// Borrow only an idle reader. Two panes and multiple clients still share
	// the same global I/O limit, and neither waits for a second slot.
	step := 1
	var workers sync.WaitGroup
	if local && len(req.Items) >= 8 {
		select {
		case slots <- struct{}{}:
			step = 2
			workers.Go(func() {
				defer func() { <-slots }()
				read(1, 2)
			})
		default:
		}
	}
	read(0, step)
	workers.Wait()
	send(w, sizes)
}

func (b *fileBrowser) photoSize(r *http.Request, local bool, path, version string) photoSize {
	ref, err := b.propertyReference(version)
	if err != nil || ref == nil || browserKind(path) != "image" {
		return photoSize{}
	}
	p, _, err := b.resolve(r, local, false, path)
	if err != nil || ref.CheckReadMetadata(p) != nil {
		return photoSize{}
	}
	f, err := toolbox.BrowseOpen(p)
	if err != nil {
		return photoSize{}
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || !st.ModTime().Equal(ref.SnapshotModified()) {
		return photoSize{}
	}
	width, height := browserPhotoHeader(f, st.Size())
	return photoSize{width, height}
}
