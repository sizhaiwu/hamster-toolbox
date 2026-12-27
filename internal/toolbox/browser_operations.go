package toolbox

import (
	"context"
	"os"
	"path/filepath"
	"sync"
)

// BrowserOperations keeps transfers, history replay and opaque shell actions
// serialized. A transfer lends the edit lock to unrelated short operations
// while retaining the exclusive slot, including during pause and cleanup.
type BrowserOperations struct {
	exclusive sync.Mutex
	edit      sync.Mutex
	paths     map[string]struct{} // guarded by edit
}

func (o *BrowserOperations) Lock() {
	o.exclusive.Lock()
	o.edit.Lock()
}

func (o *BrowserOperations) TryLock() bool {
	if !o.exclusive.TryLock() {
		return false
	}
	if !o.edit.TryLock() {
		o.exclusive.Unlock()
		return false
	}
	return true
}

func (o *BrowserOperations) Unlock() {
	o.edit.Unlock()
	o.exclusive.Unlock()
}

func (o *BrowserOperations) LockEdit()   { o.edit.Lock() }
func (o *BrowserOperations) UnlockEdit() { o.edit.Unlock() }

// Conflicts requires LockEdit. Compare resolved endpoints, never the entire
// containing folder. A write with an unresolved alias cannot safely overlap.
func (o *BrowserOperations) Conflicts(path string) bool {
	if len(o.paths) == 0 {
		return false
	}
	p, err := resolveOrdinaryPath(path, false)
	if err != nil {
		return true
	}
	for held := range o.paths {
		if pathContains(held, p) || pathContains(p, held) {
			return true
		}
	}
	return false
}

type transferPathsKey struct{}

// AllowEdits is called under Lock, after validation and before streaming.
// Reacquire both locks before handing off to the next exclusive operation.
func (o *BrowserOperations) AllowEdits(ctx context.Context, paths ...string) (context.Context, func()) {
	roots := make(map[string]struct{}, len(paths))
	for _, path := range paths {
		p, err := resolveOrdinaryPath(path, false)
		if err != nil {
			// Keep the original exclusive behavior and let the operation
			// report its own access or validation error.
			return ctx, func() {}
		}
		roots[p] = struct{}{}
	}
	o.paths = roots
	o.edit.Unlock()
	return context.WithValue(ctx, transferPathsKey{}, o), func() {
		o.edit.Lock()
		o.paths = nil
	}
}

// Staging folders, backups and keep-both names can be siblings of the
// requested target. Register only the names actually allocated by this job.
func reserveBrowserPath(ctx context.Context, allocate func() (string, error)) (string, error) {
	o, _ := ctx.Value(transferPathsKey{}).(*BrowserOperations)
	if o == nil {
		return allocate()
	}
	o.edit.Lock()
	defer o.edit.Unlock()
	path, err := allocate()
	if err == nil {
		// A directory merge stages each file separately. Descendants
		// are already protected, so retain only new top-level paths.
		for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
			if _, covered := o.paths[dir]; covered {
				return path, nil
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
		o.paths[path] = struct{}{}
	}
	return path, err
}

func browserStageDir(ctx context.Context, parent, prefix string) (string, error) {
	return reserveBrowserPath(ctx, func() (string, error) {
		return os.MkdirTemp(parent, prefix)
	})
}
