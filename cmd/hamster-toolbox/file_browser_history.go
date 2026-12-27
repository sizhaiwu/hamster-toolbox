package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

const (
	// A full page can generate 1000 independent handles for one move.
	// 2048 hex handles plus JSON framing fit the 128 KiB request limit.
	fileHistoryHandles = 2048
	// Bound both the number of snapshots and the variable-length paths they
	// retain. Deep trees can otherwise multiply a long prefix by every file.
	fileHistorySteps     = 65536
	fileHistoryPathBytes = 64 << 20
	fileHistoryTTL       = time.Hour
)

// The renderer only holds random handles. Both a transfer and a concurrent
// rename can insert an entry. Replay requires the exclusive operations lock.
type fileHistoryEntry struct {
	id        string
	at        time.Time
	move      bool
	steps     []fileHistoryStep
	position  int
	pathBytes int
}
type fileHistoryStep struct {
	toolbox.BrowserTransferChange
	current, original, source *toolbox.BrowserItemRef
	sourceTree, targetTree    string
}

// Root mtime does not reflect edits below a subdirectory. Never recycle a
// copied tree with changed descendants, or replay from a changed source.
func historyTree(ctx context.Context, path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() {
		return "", err
	}
	h := sha256.New()
	err = filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if d.Type()&os.ModeSymlink != 0 || d.IsDir() && !toolbox.BrowserReadableChild(p) {
			return errors.New("目录含链接")
		}
		st, err := d.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%q %d %d %d\n", p, st.Mode(), st.Size(), st.ModTime().UnixNano())
		return nil
	})
	return string(h.Sum(nil)), err
}

func (b *fileBrowser) rememberFileOperation(ctx context.Context, move bool, changes []toolbox.BrowserTransferChange) string {
	if len(changes) == 0 || len(changes) > fileHistorySteps {
		return ""
	}
	entry := &fileHistoryEntry{id: randomID(), move: move, position: len(changes), steps: make([]fileHistoryStep, 0, len(changes))}
	for _, change := range changes {
		step := fileHistoryStep{BrowserTransferChange: change}
		var err error
		if !change.RemovedDir {
			step.current, err = toolbox.CaptureBrowserItem(change.Target)
			if err != nil {
				return ""
			}
		}
		if change.Backup != "" {
			step.original, err = toolbox.CaptureBrowserItem(change.Backup)
			if err != nil {
				return ""
			}
		}
		if !move && !change.CreatedDir {
			step.source, err = toolbox.CaptureBrowserItem(change.Source)
			if err != nil {
				return ""
			}
			step.sourceTree, err = historyTree(ctx, change.Source)
			if err != nil {
				return ""
			}
			step.targetTree, err = historyTree(ctx, change.Target)
			if err != nil {
				return ""
			}
		}
		entry.pathBytes += len(change.Source) + len(change.Target) + len(change.Backup)
		for _, ref := range []*toolbox.BrowserItemRef{step.current, step.source, step.original} {
			if ref != nil {
				entry.pathBytes += len(ref.SnapshotPath())
			}
		}
		if entry.pathBytes > fileHistoryPathBytes {
			return ""
		}
		entry.steps = append(entry.steps, step)
	}
	// Only insert complete entries. An empty handle for a nonempty operation
	// tells the caller that the operation succeeded without an undo record.
	b.fileHistoryMu.Lock()
	defer b.fileHistoryMu.Unlock()
	entry.at = time.Now()
	count, pathBytes := len(entry.steps), entry.pathBytes
	keep := 0
	for _, old := range b.fileHistory {
		count += len(old.steps)
		pathBytes += old.pathBytes
		if keep >= fileHistoryHandles-1 || count > fileHistorySteps || pathBytes > fileHistoryPathBytes || entry.at.Sub(old.at) > fileHistoryTTL {
			break
		}
		keep++
	}
	clear(b.fileHistory[keep:])
	b.fileHistory = append(b.fileHistory[:keep], nil)
	copy(b.fileHistory[1:], b.fileHistory[:keep])
	b.fileHistory[0] = entry
	return entry.id
}

var historyChanged = errors.New("文件已变化或目标被占用，已停止操作")

func (s *fileHistoryStep) apply(ctx context.Context, move, redo bool) error {
	if s.CreatedDir || s.RemovedDir {
		if redo == s.CreatedDir {
			if err := toolbox.BrowserMkdir(s.Target); err != nil {
				return err
			}
			var err error
			s.current, err = toolbox.CaptureBrowserItem(s.Target)
			return err
		}
		return toolbox.BrowserRemoveEmptyDirectory(s.Target, s.current)
	}
	from, to := s.Target, s.Source
	if redo {
		from, to = s.Source, s.Target
	}
	if move || !redo {
		if s.current == nil || s.current.Check(from) != nil {
			return historyChanged
		}
	}
	if !move {
		if s.source.Check(s.Source) != nil {
			return historyChanged
		}
		tree, err := historyTree(ctx, s.Source)
		if err != nil || tree != s.sourceTree {
			return historyChanged
		}
		if !redo {
			tree, err = historyTree(ctx, s.Target)
			if err != nil || tree != s.targetTree {
				return historyChanged
			}
		}
	}
	if s.Backup != "" {
		old := s.Backup
		if redo {
			old = s.Target
		}
		if s.original == nil || s.original.Check(old) != nil {
			return historyChanged
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// Redo a replacement only after staging and verifying the new bytes.
	if redo && s.Backup != "" {
		result, err := toolbox.BrowserMergeChecked(ctx, from, to, move, s.original, func(int64, int64) {})
		if err != nil {
			return err
		}
		if len(result.Changes) != 1 {
			return historyChanged
		}
		s.Backup = result.Changes[0].Backup
		s.original, err = toolbox.CaptureBrowserItem(s.Backup)
		if err != nil {
			return err
		}
	} else {
		var err error
		switch {
		case move:
			err = moveBrowserResource(ctx, from, to, func(int64, int64) {})
		case redo:
			err = toolbox.BrowserCopy(ctx, from, to, false, func(int64, int64) {})
		default:
			err = toolbox.BrowserDelete(ctx, from, false)
		}
		if err != nil {
			return err
		}
		if !redo && s.Backup != "" {
			if err = toolbox.BrowserMove(s.Backup, s.Target); err != nil {
				return fmt.Errorf("原文件仍在备份目录 %s: %w", s.Backup, err)
			}
			s.original, err = toolbox.CaptureBrowserItem(s.Target)
			if err != nil {
				return err
			}
		}
	}
	if move || redo {
		var err error
		s.current, err = toolbox.CaptureBrowserItem(to)
		if err != nil {
			return err
		}
		if !move {
			s.targetTree, err = historyTree(ctx, to)
			return err
		}
	}
	return nil
}

func (entry *fileHistoryEntry) replay(ctx context.Context, redo bool) error {
	end, delta := 0, -1
	if redo {
		end, delta = len(entry.steps), 1
	}
	for entry.position != end {
		if err := ctx.Err(); err != nil {
			return err
		}
		index := entry.position
		if !redo {
			index--
		}
		if err := entry.steps[index].apply(ctx, entry.move, redo); err != nil {
			return err
		}
		entry.position += delta
	}
	return nil
}

// The caller holds operations from preflight through the last step. Resolve
// all handles at the same instant, before changing any files. A later step may
// depend on an earlier move, so its filesystem checks still run at apply time.
func (b *fileBrowser) historyForReplay(ids []string, redo bool) ([]*fileHistoryEntry, error) {
	now := time.Now()
	available := make(map[string]*fileHistoryEntry, len(b.fileHistory))
	for _, entry := range b.fileHistory {
		if now.Sub(entry.at) <= fileHistoryTTL {
			available[entry.id] = entry
		}
	}
	entries := make([]*fileHistoryEntry, 0, len(ids))
	for _, id := range ids {
		entry := available[id]
		if entry == nil {
			return nil, errors.New("文件操作记录已过期")
		}
		if (!redo && entry.position == 0) || (redo && entry.position == len(entry.steps)) {
			return nil, historyChanged
		}
		delete(available, id) // A handle cannot be replayed twice in a batch.
		entries = append(entries, entry)
	}
	return entries, nil
}

func (b *fileBrowser) replayFileOperation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string
		IDs   []string
		Redo  bool
		Apply bool
	}
	body, err := io.ReadAll(r.Body) // dispatch limits this route to 128 KiB.
	if err == nil {
		err = json.Unmarshal(body, &req)
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) || len(req.IDs) > fileHistoryHandles {
		http.Error(w, "文件操作记录超出上限", http.StatusConflict)
		return
	}
	// The original single-handle API executes directly. A batch defaults
	// to read-only preflight and executes in the supplied order with Apply.
	single := req.ID != ""
	if err != nil || (single && (req.IDs != nil || req.Apply)) || (!single && len(req.IDs) == 0) {
		fail(w, historyChanged)
		return
	}
	if single {
		req.IDs = []string{req.ID}
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	entries, err := b.historyForReplay(req.IDs, req.Redo)
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	if !single && !req.Apply {
		send(w, map[string]bool{"OK": true})
		return
	}
	defer b.invalidateDirectoryListings()
	for completed, entry := range entries {
		if err := entry.replay(r.Context(), req.Redo); err != nil {
			if single {
				browserFail(w, true, err)
			} else {
				send(w, map[string]any{"OK": false, "Completed": completed, "Error": err.Error()})
			}
			return
		}
	}
	send(w, map[string]any{"OK": true, "Completed": len(entries)})
}
