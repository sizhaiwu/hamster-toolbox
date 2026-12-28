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
	// Resolve the parent once. Aliases, shares and recursive searches keep
	// their per-path validation. A listing never authorizes a later write.
	useIDs := scope == nil && !recursive && directory.Name() == filepath.Clean(path) &&
		!networkSizePath(path) && browserListingIDs(directory)
	needle := strings.ToLower(search)
	ctx := r.Context()
	program := ""
	if metadata == "image-size" || metadata == "count" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if metadata == "image-size" {
			program = b.imageThumbnailProgram()
		}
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
				var st os.FileInfo
				var err error
				ordinary := false
				if useIDs {
					st, err = d.Info()
					if err != nil {
						continue
					}
					ordinary = browserOrdinaryEntry(st) && toolbox.BrowserName(d.Name())
				}
				if !ordinary && !toolbox.BrowserReadableChild(child) {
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
				if hideHidden || req.HideSystem {
					if st == nil {
						st, err = d.Info()
					}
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
				if ordinary {
					entry.listed = st
				}
				if metadata == "count" && st.IsDir() {
					if sub, e := toolbox.BrowseOpen(child); e == nil {
						count := readBrowserCount(ctx, sub, scope, req, false)
						sub.Close()
						if count != nil {
							entry.SortMetadata = &browserSortMetadata{Count: count}
						}
					}
				} else if metadata != "" {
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
	if metadata == "count" && ctx.Err() != nil {
		return nil, ctx.Err()
	}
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

// A known write affects its subtree and every enclosing total, not its
// siblings. Shell commands or history replay may have opaque destinations;
// callers that cannot bound their writes leave paths empty.
func (b *fileBrowser) invalidateDirectoryListings(paths ...string) {
	b.invalidateListingWrites(paths, true)
}

// All destinations in a small-file batch are new regular files in the same
// folder. Invalidate its totals once, without walking the cache per file.
func (b *fileBrowser) invalidateFileParents(parents ...string) {
	b.invalidateListingWrites(parents, false)
}

func (b *fileBrowser) invalidateListingWrites(paths []string, subtrees bool) {
	var physical []string
	b.listingMu.Lock()
	if len(paths) != 0 && len(b.directorySizes) != 0 {
		// Resolve aliases outside listingMu and only when sizes are cached.
		// Removed sources are passed by their pre-write snapshots.
		b.listingMu.Unlock()
		physical = make([]string, 0, len(paths))
		for _, p := range paths {
			if actual, err := toolbox.CanonicalResourcePath(p); err == nil {
				p = actual
			}
			physical = append(physical, filepath.Clean(p))
		}
		b.listingMu.Lock()
	}
	defer b.listingMu.Unlock()
	// Directory timestamps can remain unchanged after rapid mutations.
	// Prevent a pre-write listing or size scan from repopulating the cache.
	b.search.invalidate(paths)
	b.listingEpoch++
	b.listings = nil
	if len(physical) == 0 {
		b.directorySizes = nil
		return
	}
	for _, p := range physical {
		b.forgetSizeAndParents(p)
		if subtrees {
			b.forgetSizeSubtree(p)
		}
	}
}
