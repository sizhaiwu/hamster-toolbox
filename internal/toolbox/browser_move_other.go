//go:build !windows

package toolbox

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

func openMoveItem(path string, expected fileIdentity, dir, _ bool) (*os.File, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if expected.info == nil || !os.SameFile(st, expected.info) || st.IsDir() != dir || (!dir && !st.Mode().IsRegular()) {
		return nil, errors.New("文件已变化，请刷新后重新选择")
	}
	f, err := openResolvedBrowserPath(path)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !os.SameFile(info, st) {
		f.Close()
		return nil, errors.New("文件已变化，请刷新后重新选择")
	}
	return f, nil
}

func matchesMoveHandle(path string, file *os.File) bool {
	st, err := os.Lstat(path)
	if err != nil {
		return false
	}
	info, err := file.Stat()
	return err == nil && os.SameFile(st, info)
}

// Unix unlink is path-based. Isolate a single entry in a private directory
// and recheck both names before unlinking. Never recursively remove the stage.
func removeMoveItem(ctx context.Context, source, target *os.File, dir bool) error {
	if dir {
		if _, err := source.ReadDir(1); err != io.EOF {
			if err != nil {
				return err
			}
			return errors.New("源目录已变化")
		}
	}
	path := source.Name()
	stage, err := browserStageDir(ctx, filepath.Dir(path), ".toolbox-move-")
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	isolated := filepath.Join(stage, "item")
	if err = browserMoveNoReplace(path, isolated); err != nil {
		return err
	}
	if !matchesMoveHandle(isolated, source) || !matchesMoveHandle(target.Name(), target) {
		err = errors.New("文件已变化，请刷新后重新选择")
	} else {
		err = os.Remove(isolated)
	}
	if err != nil {
		if restoreErr := browserMoveNoReplace(isolated, path); restoreErr != nil {
			return fmt.Errorf("源文件保留在 %s：%w", isolated, restoreErr)
		}
	}
	return err
}
