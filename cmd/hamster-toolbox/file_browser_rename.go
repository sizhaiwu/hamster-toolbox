package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// A thumbnail or media probe may briefly hold the file without delete sharing.
// Recheck identity on every attempt and never retry an overwrite or ACL error.
func renameBrowserItem(ctx context.Context, ref *toolbox.BrowserItemRef, src, dst string) error {
	// Windows cover extraction can take up to six seconds under load. Poll
	// frequently enough to resume promptly once the reader releases the file.
	deadline := time.Now().Add(6500 * time.Millisecond)
	for delay := 40 * time.Millisecond; ; delay = min(delay*2, 200*time.Millisecond) {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := ref.Check(src); err != nil {
			return err
		}
		err := toolbox.BrowserMove(src, dst)
		if !fileBusyError(err) {
			return err
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(min(delay, remaining)):
		}
	}
}

type renameItem struct {
	Path, Version string
	ref           *toolbox.BrowserItemRef
	ext           string
}

// Number in display order, never in click order. A cursor per extension
// keeps large batches linear. Check the disk too, including hidden siblings
// and items on other pages. BrowserMove still refuses any late collision.
func planRename(r *http.Request, stem string, items []renameItem) ([]string, error) {
	next := make(map[string]int)
	numbered := false
	for _, it := range items {
		key := strings.ToLower(it.ext)
		if next[key] != 0 {
			numbered = true
		}
		next[key] = 1
	}
	paths := make([]string, len(items))
	for i, it := range items {
		key := strings.ToLower(it.ext)
		dir, own := filepath.Split(it.Path)
		number := 0
		if numbered {
			number = next[key]
			// Keep an earlier number that was skipped because this item held it.
			base := strings.TrimSuffix(own, it.ext)
			if n, ok := strings.CutPrefix(strings.TrimSuffix(base, ")"), stem+" ("); ok {
				if prior, err := strconv.Atoi(n); err == nil && prior > 0 && prior < number && base == fmt.Sprintf("%s (%d)", stem, prior) {
					paths[i] = it.Path
					continue
				}
			}
		}
		for {
			if err := r.Context().Err(); err != nil {
				return nil, err
			}
			name := stem + it.ext
			if number > 0 {
				name = fmt.Sprintf("%s (%d)%s", stem, number, it.ext)
			}
			if !toolbox.BrowserName(name) {
				return nil, errors.New("名称不合法或过长")
			}
			dst := filepath.Join(dir, name)
			if strings.EqualFold(own, name) {
				paths[i] = it.Path
			} else if _, err := os.Lstat(dst); os.IsNotExist(err) {
				paths[i] = dst
			} else if err != nil {
				return nil, err
			} else {
				if number == 0 {
					number = 2
				} else {
					number++
				}
				continue
			}
			if numbered {
				next[key] = number + 1
			}
			break
		}
	}
	return paths, nil
}

func (b *fileBrowser) renameBatch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name  string
		Items []renameItem
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || len(req.Items) < 2 || len(req.Items) > fileHistorySteps || !toolbox.BrowserName(req.Name) {
		fail(w, errors.New("请检查名称和选中项目"))
		return
	}
	b.operations.LockEdit()
	defer b.operations.UnlockEdit()
	// Validate the entire selection before performing the first write.
	sources := make(map[string]bool, len(req.Items))
	for i := range req.Items {
		if r.Context().Err() != nil {
			return
		}
		it := &req.Items[i]
		ref, err := b.propertyReference(it.Version)
		if err != nil {
			fail(w, err)
			return
		}
		if ref == nil || !filepath.IsAbs(it.Path) || filepath.Clean(it.Path) != it.Path || ref.Check(it.Path) != nil {
			fail(w, historyChanged)
			return
		}
		if b.transferConflict(w, it.Path) {
			return
		}
		key := strings.ToLower(ref.SnapshotPath())
		if sources[key] {
			fail(w, errors.New("选中项目重复"))
			return
		}
		sources[key] = true
		info, err := os.Lstat(it.Path)
		if err != nil {
			fail(w, err)
			return
		}
		if !info.IsDir() {
			if ext := filepath.Ext(info.Name()); ext != info.Name() {
				it.ext = ext
			}
		}
		it.ref = ref
	}
	for _, it := range req.Items {
		for p := filepath.Dir(it.ref.SnapshotPath()); p != filepath.Dir(p); p = filepath.Dir(p) {
			if sources[strings.ToLower(p)] {
				fail(w, errors.New("不能同时重命名文件夹及其内部项目"))
				return
			}
		}
	}
	paths, err := planRename(r, req.Name, req.Items)
	if err != nil {
		fail(w, err)
		return
	}
	for _, p := range paths {
		if b.transferConflict(w, p) {
			return
		}
	}
	var changes []toolbox.BrowserTransferChange
	var invalidate []string
	var partial string
	for i, it := range req.Items {
		if it.Path == paths[i] {
			continue
		}
		err = renameBrowserItem(r.Context(), it.ref, it.Path, paths[i])
		if err != nil {
			if len(changes) == 0 {
				fail(w, err)
				return
			}
			partial = fmt.Sprintf("%s：%v", filepath.Base(it.Path), err)
			for j := i; j < len(paths); j++ {
				paths[j] = req.Items[j].Path
			}
			break
		}
		changes = append(changes, toolbox.BrowserTransferChange{Source: it.Path, Target: paths[i]})
		invalidate = append(invalidate, it.ref.SnapshotPath(), paths[i])
	}
	if len(changes) > 0 {
		b.invalidateDirectoryListings(invalidate...)
	}
	history := b.rememberFileOperation(r.Context(), true, changes)
	send(w, map[string]any{"Paths": paths, "Changed": len(changes), "History": history, "PartialError": partial})
}
