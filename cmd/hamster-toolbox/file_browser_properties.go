package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func (b *fileBrowser) checkPropertyReference(path, version string) error {
	ref, err := b.propertyReference(version)
	if err != nil || ref == nil {
		return err
	}
	return ref.Check(path)
}

func (b *fileBrowser) propertyReference(version string) (*toolbox.BrowserItemRef, error) {
	if version == "" {
		return nil, nil
	}
	b.mu.Lock()
	ref, ok := b.references[version]
	b.mu.Unlock()
	if !ok || time.Since(ref.At) > 15*time.Minute {
		return nil, errors.New("选择已过期，请刷新目录后重新选择")
	}
	return ref.Ref, nil
}

type backgroundSizeScan struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// All clients share one traversal slot. An explicit request may interrupt
// speculative work, but must wait until that walk actually exits.
func (b *fileBrowser) startSizeScan(ctx context.Context, auto bool) (context.Context, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if active := b.directorySizeBackground; active != nil && !auto {
		active.cancel()
		b.mu.Unlock()
		select {
		case <-active.done:
		case <-ctx.Done():
		case <-time.After(time.Second):
		}
		b.mu.Lock()
	}
	if b.directorySizeRunning || ctx.Err() != nil {
		return nil, nil
	}
	b.directorySizeRunning = true
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	if auto {
		b.directorySizeBackground = &backgroundSizeScan{cancel, make(chan struct{})}
	}
	return ctx, func() {
		cancel()
		b.mu.Lock()
		defer b.mu.Unlock()
		b.directorySizeRunning = false
		if auto {
			close(b.directorySizeBackground.done)
			b.directorySizeBackground = nil
		}
	}
}

type directorySizeTarget struct {
	Path, Version string
}

func (b *fileBrowser) resourceDirectorySize(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Path, Version string
		Auto, Full    bool
		More          []directorySizeTarget
	}
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || (req.Auto && (!local || req.Version == "" || networkSizePath(req.Path))) ||
		len(req.More) > 0 && (!req.Auto || req.Full || len(req.More) > 15) {
		browserFail(w, local, errors.New("目录统计请求无效"))
		return
	}
	p, scope, err := b.resolve(r, local, false, req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	ref, err := b.propertyReference(req.Version)
	if err == nil && ref != nil {
		err = ref.CheckReadMetadata(p)
	}
	if err != nil {
		browserFail(w, local, err)
		return
	}
	ctx, finish := b.startSizeScan(r.Context(), req.Auto)
	if finish == nil {
		if req.Auto {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		browserFail(w, local, errors.New("已有目录正在计算大小，请稍后重试"))
		return
	}
	defer finish()
	// A short first pass lets small siblings finish before a large folder.
	// Both passes have the same background priority and can be preempted.
	if req.Auto && !req.Full {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
	}
	started := time.Now()
	result, err := b.measureDirectorySize(ctx, p, ref, scope, local, req.Auto)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	if len(req.More) == 0 {
		send(w, result)
		return
	}
	// Amortize requests for a large selection without starting parallel walks.
	// Stop at the first slow, stale or ineligible sibling. The caller moves
	// the unreturned suffix to the normal per-item validation and retry path.
	quick, stop := context.WithDeadline(ctx, started.Add(80*time.Millisecond))
	defer stop()
	var more []toolbox.DirectorySize
	for _, target := range req.More {
		if quick.Err() != nil || target.Version == "" || networkSizePath(target.Path) {
			break
		}
		path, _, e := b.resolve(r, true, false, target.Path)
		if e != nil {
			break
		}
		next, e := b.propertyReference(target.Version)
		if e != nil || next == nil || next.CheckReadMetadata(path) != nil {
			break
		}
		size, e := b.measureDirectorySize(quick, path, next, nil, true, true)
		if e != nil || quick.Err() != nil || size.TimedOut {
			break
		}
		more = append(more, size)
	}
	send(w, struct {
		toolbox.DirectorySize
		More []toolbox.DirectorySize
	}{result, more})
}

func (b *fileBrowser) measureDirectorySize(ctx context.Context, p string, ref *toolbox.BrowserItemRef, scope *toolbox.BrowserScope, local, auto bool) (toolbox.DirectorySize, error) {
	var result toolbox.DirectorySize
	var samples map[string]toolbox.DirectorySizeSample
	var epoch uint64
	var err error
	started := time.Now()
	if local && ref != nil && !networkSizePath(p) {
		b.listingMu.Lock()
		epoch = b.listingEpoch
		b.listingMu.Unlock()
		result, samples, err = toolbox.LocalDirectorySizes(ctx, p, auto)
	} else {
		result, err = toolbox.BrowserDirectorySize(ctx, p, scope)
	}
	if err != nil && !errors.Is(err, os.ErrDeadlineExceeded) && !errors.Is(err, context.DeadlineExceeded) {
		return result, err
	}
	if ref != nil {
		if err := ref.CheckReadMetadata(p); err != nil {
			return result, err
		}
	}
	if samples != nil && !errors.Is(ctx.Err(), context.Canceled) {
		b.cacheFolderSizes(ref.SnapshotPath(), samples, epoch, time.Since(started))
	}
	return result, nil
}

func (b *fileBrowser) resourceProperties(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Path, Version                                         string
		Columns                                               []string
		IncludeContents, HideHidden, HideSystem, ShowDotfiles bool
	}
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil {
		browserFail(w, local, errors.New("属性请求无效"))
		return
	}
	p, scope, err := b.resolve(r, local, false, req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	ref, err := b.propertyReference(req.Version)
	if err == nil && ref != nil {
		err = ref.CheckReadMetadata(p)
	}
	if err != nil {
		browserFail(w, local, err)
		return
	}
	f, err := toolbox.BrowseOpen(p)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		browserFail(w, local, err)
		return
	}
	// Directory metadata only: never recursively walk a disk just to open a dialog.
	display := req.Path
	if local {
		display = f.Name()
	} else {
		display = filepath.ToSlash(filepath.Clean(filepath.FromSlash(req.Path)))
		if display == "." {
			display = ""
		}
	}
	name := st.Name()
	if !local && display == "" {
		name = "共享根目录"
	}
	kind := browserFileKind(f, st)
	countOptions := browserListRequest{HideHidden: req.HideHidden, HideSystem: req.HideSystem, ShowDotfiles: req.ShowDotfiles}
	if len(req.Columns) != 0 {
		if len(req.Columns) > 4 {
			browserFail(w, local, errors.New("列信息请求无效"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		metadata := map[string]any{}
		for _, column := range req.Columns {
			switch column {
			case "count":
				if st.IsDir() && metadata["Count"] == nil {
					metadata["Count"] = readBrowserCount(ctx, f, scope, countOptions, false)
				}
				continue
			case "created", "attributes", "image-size":
			default:
				browserFail(w, local, errors.New("列信息请求无效"))
				return
			}
			program := ""
			if column == "image-size" && kind == "image" {
				program = b.imageThumbnailProgram()
			}
			value := b.listingSortMetadata(ctx, column, p, kind, program, st)
			if value == nil {
				continue
			}
			switch column {
			case "created":
				metadata["Created"] = value.Created
			case "attributes":
				metadata["Attributes"] = value.Attributes
			case "image-size":
				metadata["Width"], metadata["Height"] = value.Width, value.Height
			}
		}
		send(w, metadata)
		return
	}
	result := map[string]any{"Name": name, "Path": display, "Kind": kind, "Dir": st.IsDir(), "Size": st.Size(), "Modified": st.ModTime(), "Permissions": st.Mode().String()}
	addNativeFileProperties(f, result)
	// The current directory and drive roots do not come from a listing row.
	// Give them the same identity check as ordinary files before opening a sheet.
	if req.Version == "" && st.IsDir() && explorerLocationsAllowed(r, local) && !networkSizePath(p) {
		if snapshot, e := toolbox.CaptureBrowserItem(p); e == nil {
			if current, e := os.Stat(snapshot.SnapshotPath()); e == nil && os.SameFile(st, current) {
				version := randomID()
				b.publishBrowserReferences([]pendingBrowserReference{{version, snapshot}})
				result["NativeVersion"] = version
			}
		}
	}
	if req.IncludeContents && st.IsDir() {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		result["Count"] = readBrowserCount(ctx, f, scope, countOptions, true)
	}
	if st.Mode().IsRegular() {
		switch kind {
		case "image":
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			state := b.mediaState()
			select {
			case state.imageSlots <- struct{}{}:
				width, height, format, e := toolbox.BrowserImageDimensions(ctx, b.imageThumbnailProgram(), f)
				<-state.imageSlots
				if e == nil {
					result["Width"], result["Height"], result["ImageFormat"] = width, height, format
				} else {
					result["MediaError"] = "无法读取图片尺寸，请检查图片或 ImageMagick 组件"
				}
			case <-ctx.Done():
				result["MediaError"] = "读取图片信息超时，请稍后重试"
			}
		case "video", "audio":
			info, e := b.probeBrowserMedia(r.Context(), f, st)
			if e == nil {
				result["Width"], result["Height"], result["Duration"] = info.Width, info.Height, info.Duration
				result["VideoCodec"], result["AudioCodec"], result["Container"] = info.VideoCodec, info.AudioCodec, info.Container
			} else {
				result["MediaError"] = "无法读取媒体信息，请检查文件或 FFprobe 组件"
			}
		}
	}
	send(w, result)
}
