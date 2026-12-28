package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type browserDirectoryCount struct {
	Files, Directories int
	Preview            []browserChildPreview `json:",omitempty"`
}

type browserChildPreview struct {
	Name, Kind string
	Dir        bool
}

// Count only direct children. A failed or cancelled enumeration is unknown,
// never an empty directory. Only the details pane needs a bounded sample.
func readBrowserCount(ctx context.Context, dir *os.File, scope *toolbox.BrowserScope, req browserListRequest, preview bool) *browserDirectoryCount {
	count := &browserDirectoryCount{}
	for ctx.Err() == nil {
		entries, err := dir.ReadDir(256)
		for _, entry := range entries {
			if ctx.Err() != nil {
				return nil
			}
			name := entry.Name()
			if strings.HasPrefix(name, ".toolbox-") || entry.Type()&os.ModeSymlink != 0 ||
				req.HideHidden && !req.ShowDotfiles && strings.HasPrefix(name, ".") {
				continue
			}
			st, e := entry.Info()
			if e != nil {
				return nil
			}
			if !st.IsDir() && !st.Mode().IsRegular() || req.HideHidden && browserHiddenAttribute(st) || req.HideSystem && browserSystemAttribute(st) {
				continue
			}
			if scope != nil || !browserOrdinaryEntry(st) || !toolbox.BrowserName(name) {
				path := filepath.Join(dir.Name(), name)
				if !toolbox.BrowserReadableChild(path) {
					continue
				}
				if scope != nil {
					rel, e := filepath.Rel(scope.Root, path)
					if e != nil {
						continue
					}
					if _, e = scope.Resolve(filepath.ToSlash(rel), false); e != nil {
						continue
					}
				}
			}
			if st.IsDir() {
				count.Directories++
			} else {
				count.Files++
			}
			if preview && len(count.Preview) < 5 {
				count.Preview = append(count.Preview, browserChildPreview{Name: name, Kind: browserKind(name), Dir: st.IsDir()})
			}
		}
		if err == io.EOF {
			return count
		}
		if err != nil {
			return nil
		}
	}
	return nil
}
