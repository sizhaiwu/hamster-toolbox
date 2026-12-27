package toolbox

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
)

type DirectorySize struct {
	Size                        int64
	Files, Directories, Skipped int64
	Complete                    bool
	TimedOut                    bool `json:",omitempty"`
	Note                        string
}

// BrowserDirectorySize reads metadata in bounded batches, never file contents.
// The original guest scope is retained; links and protected paths are excluded.
func BrowserDirectorySize(ctx context.Context, path string, scope *BrowserScope) (DirectorySize, error) {
	return walkDirectorySize(ctx, path, scope, nil)
}

// A sample is reusable only for the same physical directory and metadata.
type DirectorySizeSample struct {
	ref   *BrowserItemRef
	Total DirectorySize
}

func (s DirectorySizeSample) Matches(ref *BrowserItemRef) bool {
	if s.ref == nil || ref == nil || !sameExtractPath(s.ref.path, ref.path) ||
		!s.ref.modified.Equal(ref.modified) || s.ref.size != ref.size {
		return false
	}
	if ref.listed != nil {
		return os.SameFile(s.ref.listed, ref.listed)
	}
	return sameFileIdentity(s.ref.id, ref.id)
}

// LocalDirectorySizes saves shallow subtotals from the same traversal. Do not
// share these with guests, whose permitted files depend on the active scope.
func LocalDirectorySizes(ctx context.Context, path string, background bool) (DirectorySize, map[string]DirectorySizeSample, error) {
	if background {
		restore := lowerDirectoryScanPriority()
		defer restore()
	}
	samples := make(map[string]DirectorySizeSample)
	total, err := walkDirectorySize(ctx, path, nil, samples)
	return total, samples, err
}

func walkDirectorySize(ctx context.Context, path string, scope *BrowserScope, samples map[string]DirectorySizeSample) (DirectorySize, error) {
	result := DirectorySize{Complete: true}
	// Compare physical paths consistently, including Windows 8.3 aliases and
	// macOS's temporary-directory aliases, without accepting directory links.
	var err error
	path, err = resolveOrdinaryPath(path, true)
	if err != nil {
		return result, err
	}
	// A local non-root selection goes through safePath in NewBrowserScope,
	// which rejects both protected paths and their ancestors. Never use the
	// shortcut for shared roots or drives, which can contain protected files.
	localSubtree := scope == nil && filepath.Dir(path) != path
	if scope == nil {
		scope, err = NewBrowserScope(path)
		if err != nil {
			return result, err
		}
	}
	var visited int64
	var walk func(string, int) error
	walk = func(dir string, depth int) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if depth > 128 {
			result.Skipped++
			result.Complete = false
			return nil
		}
		rel, err := filepath.Rel(scope.Root, dir)
		if err != nil {
			return err
		}
		resolved, err := scope.Resolve(rel, false)
		if err != nil {
			return err
		}
		if !sameExtractPath(resolved, dir) {
			return errors.New("文件路径已变化，请刷新")
		}
		f, err := openResolvedBrowserPath(resolved)
		if err != nil {
			return err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return err
		}
		if !st.IsDir() {
			return errors.New("请选择文件夹计算大小")
		}
		before := result
		var ref *BrowserItemRef
		if samples != nil && localSubtree && depth <= 2 && (depth == 0 || len(samples) < 256) {
			if id, err := snapshotFileIdentity(dir); err == nil {
				ref = &BrowserItemRef{path: dir, id: id, size: st.Size(), modified: st.ModTime(), listed: st}
			}
		}
		for {
			entries, readErr := f.ReadDir(128)
			for _, entry := range entries {
				if err := ctx.Err(); err != nil {
					return err
				}
				visited++
				if visited > 2000000 {
					return errors.New("目录项目过多，已停止统计")
				}
				if localSubtree && entry.Type().IsRegular() {
					if size, ok := enumeratedFileSize(entry); ok {
						result.Files++
						result.Size += size
						continue
					}
				}
				child := filepath.Join(dir, entry.Name())
				if entry.Type()&os.ModeSymlink != 0 || !BrowserReadableChild(child) {
					result.Skipped++
					continue
				}
				if entry.IsDir() {
					// walk validates every directory against the pinned scope.
					if err = walk(child, depth+1); err != nil {
						if ctx.Err() != nil || visited > 2000000 {
							return err
						}
						result.Skipped++
						result.Complete = false
					} else {
						result.Directories++
					}
				} else {
					rel, err := filepath.Rel(scope.Root, child)
					if err == nil {
						_, err = scope.Resolve(rel, false)
					}
					if err != nil {
						result.Skipped++
						continue
					}
					info, err := entry.Info()
					if err != nil || !info.Mode().IsRegular() {
						result.Skipped++
						continue
					}
					result.Files++
					result.Size += info.Size()
				}
			}
			if readErr == io.EOF {
				if ref != nil && before.Skipped == result.Skipped {
					samples[dir] = DirectorySizeSample{ref, DirectorySize{
						Size: result.Size - before.Size, Files: result.Files - before.Files,
						Directories: result.Directories - before.Directories, Complete: true,
					}}
				}
				return nil
			}
			if readErr != nil {
				return readErr
			}
		}
	}
	err = walk(path, 0)
	if err != nil {
		result.Complete = false
		if ctx.Err() != nil {
			result.TimedOut = errors.Is(ctx.Err(), context.DeadlineExceeded)
			result.Note = "统计超时或已取消，显示已读部分"
		} else {
			result.Note = "部分目录无法统计，显示已读部分"
		}
	}
	if result.Skipped > 0 {
		result.Complete = false
		if result.Note == "" {
			result.Note = "部分链接、受保护或不可读取的项目已跳过"
		}
	}
	// Descendant read failures produce a clearly marked partial result. Failure
	// to open the requested root, and explicit cancellation, remain errors.
	if err != nil && (visited == 0 || errors.Is(err, context.Canceled)) {
		return result, err
	}
	return result, nil
}
