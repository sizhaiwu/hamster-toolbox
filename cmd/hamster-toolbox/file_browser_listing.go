package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type directoryListingSnapshot struct {
	Items    []browserEntry
	At       time.Time
	Modified time.Time
}

func (b *fileBrowser) readDirectoryListing(r *http.Request, path string, scope *toolbox.BrowserScope, search string, dirs, recursive, force, hideHidden bool, sortKey string) ([]browserEntry, error) {
	return b.directoryListing(r, path, scope, browserListRequest{Search: search, DirectoriesOnly: dirs, Recursive: recursive, Force: force, HideHidden: hideHidden, Sort: sortKey})
}

func (b *fileBrowser) directoryListing(r *http.Request, path string, scope *toolbox.BrowserScope, req browserListRequest) ([]browserEntry, error) {
	search, dirs, recursive, force, hideHidden, sortKey := req.Search, req.DirectoriesOnly, req.Recursive && req.Search != "", req.Force, req.HideHidden, req.Sort
	directory, err := toolbox.BrowseOpen(path)
	if err != nil {
		return nil, err
	}
	defer directory.Close()
	info, err := directory.Stat()
	if err != nil || !info.IsDir() {
		return nil, errors.New("不是可读取的目录")
	}
	if req.watchStamp != nil {
		*req.watchStamp = strconv.FormatInt(info.ModTime().UnixNano(), 10)
	}
	b.mu.Lock()
	revision := b.revision
	b.mu.Unlock()
	scopeKey := "local"
	if scope != nil {
		scopeKey = scope.Root
	}
	b.listingMu.Lock()
	epoch := b.listingEpoch
	metadata := browserMetadataSort(sortKey)
	key := fmt.Sprintf("%s|%s|%s|%t|%t|%t|%t|%t|%s|%d|%d", scopeKey, path, search, dirs, recursive, hideHidden, req.ShowDotfiles, req.HideSystem, metadata, revision, epoch)
	cached, ok := b.listings[key]
	b.listingMu.Unlock()
	if !force && ok && time.Since(cached.At) < 5*time.Second && cached.Modified.Equal(info.ModTime()) {
		return append([]browserEntry(nil), cached.Items...), nil
	}
	items := []browserEntry{}
	needle := strings.ToLower(search)
	ctx := r.Context()
	program := ""
	if metadata == "image-size" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		program = b.imageThumbnailProgram()
	}
	var scan func(string, int) error
	scan = func(dir string, depth int) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if depth > 128 {
			return nil
		}
		f := directory
		if depth != 0 {
			var err error
			f, err = toolbox.BrowseOpen(dir)
			if err != nil {
				return nil
			}
			defer f.Close()
		}
		for {
			entries, readErr := f.ReadDir(256)
			for _, d := range entries {
				if err := ctx.Err(); err != nil {
					return err
				}
				if strings.HasPrefix(d.Name(), ".toolbox-") || d.Type()&os.ModeSymlink != 0 {
					continue
				}
				if hideHidden && !req.ShowDotfiles && strings.HasPrefix(d.Name(), ".") {
					continue
				}
				// Reject entries we won't use before doing per-path filesystem I/O.
				// Nonmatching directories may contain hits. Every returned entry
				// and every directory we descend into still passes all checks below.
				matches := needle == "" || strings.Contains(strings.ToLower(d.Name()), needle)
				descend := recursive && d.IsDir()
				if (!matches && !descend) || (dirs && !d.IsDir()) {
					continue
				}
				child := filepath.Join(dir, d.Name())
				if !toolbox.BrowserReadableChild(child) {
					continue
				}
				display := child
				if scope != nil {
					rel, err := filepath.Rel(scope.Root, child)
					if err != nil {
						continue
					}
					display = filepath.ToSlash(rel)
					if _, err = scope.Resolve(display, false); err != nil {
						continue
					}
				}
				var st os.FileInfo
				var err error
				if hideHidden || req.HideSystem {
					st, err = d.Info()
					if err != nil || hideHidden && browserHiddenAttribute(st) || req.HideSystem && browserSystemAttribute(st) {
						continue
					}
				}
				if descend {
					if err := scan(child, depth+1); err != nil {
						return err
					}
				}
				if !matches {
					continue
				}
				if st == nil {
					st, err = d.Info()
				}
				if err != nil || (!st.IsDir() && !st.Mode().IsRegular()) || dirs && !st.IsDir() {
					continue
				}
				kind := browserPathKind(child, st)
				entry := browserEntry{Name: d.Name(), Path: display, Dir: st.IsDir(), Kind: kind, Size: st.Size(), Modified: st.ModTime()}
				if metadata != "" {
					entry.SortMetadata = b.listingSortMetadata(ctx, metadata, child, kind, program, st)
				}
				items = append(items, entry)
			}
			if readErr == io.EOF {
				break
			}
			if readErr != nil {
				return readErr
			}
		}
		return nil
	}
	err = scan(path, 0)
	if metadata == "image-size" && errors.Is(ctx.Err(), context.DeadlineExceeded) && r.Context().Err() == nil {
		return nil, errors.New("读取图像尺寸超时，请缩小搜索范围或进入更小的目录后重试")
	}
	if err != nil {
		return nil, err
	}
	b.listingMu.Lock()
	if epoch != b.listingEpoch {
		b.listingMu.Unlock()
		return items, nil
	}
	if b.listings == nil {
		b.listings = map[string]directoryListingSnapshot{}
	}
	if len(items) <= 100000 {
		count := len(items)
		for _, v := range b.listings {
			count += len(v.Items)
		}
		if len(b.listings) >= 8 || count > 200000 {
			b.listings = map[string]directoryListingSnapshot{}
		}
		b.listings[key] = directoryListingSnapshot{append([]browserEntry(nil), items...), time.Now(), info.ModTime()}
	}
	b.listingMu.Unlock()
	return items, nil
}

// Filesystem directory timestamps may remain unchanged after rapid mutations.
// Advance the epoch so an older in-flight scan cannot repopulate stale entries.
func (b *fileBrowser) invalidateDirectoryListings() {
	b.listingMu.Lock()
	b.listingEpoch++
	b.listings = nil
	b.directorySizes = nil
	b.listingMu.Unlock()
}
