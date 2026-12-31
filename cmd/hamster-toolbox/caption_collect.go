package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sync"
)

// Network I/O runs in parallel, but wheel extraction is strictly in catalogue
// order. Wheels may contain members with identical names.
func (a *captionInstaller) collect(ctx context.Context, root string, c captionComponent, offline, pack bool) ([]string, error) {
	cache := filepath.Join(root, ".downloads", c.ID)
	manual := filepath.Join(root, "offline", c.ID)
	dirs := []string{root, filepath.Dir(cache), cache}
	if pack {
		dirs = append(dirs, filepath.Dir(manual), manual)
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		if st, err := os.Lstat(dir); err != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("安装目录不可用：%s", dir)
		}
	}
	files := make([]string, len(c.Files))
	get := func(ctx context.Context, i int) error {
		f := c.Files[i]
		dst := filepath.Join(manual, f.Name)
		part := filepath.Join(cache, f.Name+".part")
		if captionFileSize(dst) == f.Size {
			// Offline import verifies while copying into the staging tree.
			// Only pre-check when there is a complete cache to fall back to.
			if offline && captionFileSize(part) != f.Size {
				files[i] = dst
				return nil
			}
			err := captionCheckRaw(ctx, dst, f)
			if err == nil {
				files[i] = dst
				a.mu.Lock()
				if !offline {
					a.progress.Done += f.Size
				}
				a.mu.Unlock()
				return nil
			}
			if pack || (offline && captionFileSize(part) != f.Size) {
				return err
			}
		}
		if pack {
			if _, err := os.Lstat(dst); !os.IsNotExist(err) {
				return errors.New("离线目录中存在同名文件，请先核对")
			}
			// Model weights are installed verbatim. Export an independent
			// copy via the same cache and digest checks as a network file.
			// Unpacked wheels cannot reproduce the original signed bytes.
			if !f.archive() && captionFileSize(part) < 0 {
				src := filepath.Join(root, c.ID, f.Name)
				if captionFileSize(src) == f.Size {
					if err := copyCaptionFile(ctx, src, part); err != nil {
						return err
					}
				}
			}
		}
		if offline {
			if captionFileSize(part) != f.Size {
				return errCaptionOffline
			}
		} else if err := a.download(ctx, part, f); err != nil {
			return err
		}
		files[i] = part
		if pack {
			return storeCaptionOffline(ctx, part, dst)
		}
		return nil
	}
	parallel := 1
	if a.transfer != nil {
		parallel = a.transfer.opts.Parallel
	}
	group, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	jobs := make(chan int)
	for range min(parallel, len(files)) {
		wg.Go(func() {
			for i := range jobs {
				if group.Err() != nil {
					return
				}
				if err := get(group, i); err != nil {
					cancel(fmt.Errorf("%s：%w", c.Files[i].Name, err))
					return
				}
			}
		})
	}
enqueue:
	for i := range files {
		select {
		case jobs <- i:
		case <-group.Done():
			break enqueue
		}
	}
	close(jobs)
	wg.Wait()
	a.mu.Lock()
	if t := a.transfer; t != nil && t.resume != nil {
		close(t.resume)
		t.resume = nil
	}
	a.progress.CanPause, a.progress.CanSwitch, a.progress.Paused = false, false, false
	a.progress.Speed = 0
	a.mu.Unlock()
	return files, context.Cause(group)
}

func captionPackSpace(root string, queue []captionComponent, free int64, fat bool) error {
	var need int64
	for _, c := range queue {
		for _, f := range c.Files {
			if fat && f.Size > math.MaxUint32 {
				return fmt.Errorf("%w · %s", errCaptionFAT32, f.Name)
			}
			if captionFileSize(filepath.Join(root, "offline", c.ID, f.Name)) == f.Size {
				continue
			}
			have := captionFileSize(filepath.Join(root, ".downloads", c.ID, f.Name+".part"))
			if have < 0 || have > f.Size {
				have = 0
			}
			need += f.Size - have
		}
	}
	if free >= 0 && need > free {
		return errCaptionSpace
	}
	return nil
}

func (a *captionInstaller) saveOffline(ctx context.Context, root string, c captionComponent) error {
	_, err := a.collect(ctx, root, c, false, true)
	return err
}

// Publish only a verified file. Existing offline files belong to the user.
// Link first to avoid another multi-GB copy on NTFS. Never append to a link.
func storeCaptionOffline(ctx context.Context, part, dst string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.Link(part, dst); err == nil {
		return os.Remove(part)
	}
	if err := copyCaptionFile(ctx, part, dst); err != nil {
		return err
	}
	return os.Remove(part)
}

func copyCaptionFile(ctx context.Context, src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, captionReader{ctx, in})
	if err = errors.Join(err, out.Close()); err != nil {
		_ = os.Remove(dst)
		return err
	}
	return nil
}
