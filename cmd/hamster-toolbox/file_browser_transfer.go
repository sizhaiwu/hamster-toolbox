package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func (b *fileBrowser) transfer(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct{ Action, Path, Target, Version, Conflict, Expected string }
	if json.NewDecoder(r.Body).Decode(&req) != nil || (req.Action != "copy" && req.Action != "move") || (req.Conflict != "" && req.Conflict != "skip" && req.Conflict != "rename" && req.Conflict != "overwrite") {
		fail(w, errors.New("传输参数无效"))
		return
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	defer b.invalidateDirectoryListings()
	if r.Context().Err() != nil {
		return
	}
	src, _, err := b.resolve(r, local, req.Action == "move", req.Path)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	dst, _, err := b.resolve(r, local, true, req.Target)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	b.mu.Lock()
	reference, ok := b.references[req.Version]
	b.mu.Unlock()
	if !ok || time.Since(reference.At) > 15*time.Minute {
		browserFail(w, local, errors.New("选择已过期，请刷新"))
		return
	}
	if err = reference.Ref.Check(src); err != nil {
		browserFail(w, local, err)
		return
	}
	if st, e := os.Lstat(dst); e == nil && req.Conflict == "" {
		sourceStat, statErr := os.Stat(src)
		if statErr != nil {
			browserFail(w, local, statErr)
			return
		}
		version := ""
		if local {
			if ref, e := toolbox.CaptureBrowserItem(dst); e == nil {
				b.mu.Lock()
				if len(b.references) < 8192 {
					version = randomID()
					b.references[version] = browserReference{ref, time.Now()}
				}
				b.mu.Unlock()
			}
		}
		w.WriteHeader(http.StatusConflict)
		send(w, map[string]any{"Conflict": true, "Expected": version, "Dir": st.IsDir(), "Size": st.Size(), "Modified": st.ModTime(), "Same": os.SameFile(st, sourceStat), "Message": "目标已有同名项目，请选择合并、替换或保留两份"})
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-Accel-Buffering", "no")
	encoder := json.NewEncoder(w)
	last := time.Time{}
	emit := func(value any) {
		encoder.Encode(value)
		if flush, ok := w.(http.Flusher); ok {
			flush.Flush()
		}
	}
	// Many small files alternate between writing and verifying. Throttle
	// across phases as well as within one phase to avoid flooding the UI.
	seenPhase := make(map[string]bool, 3)
	reportProgress := func(phase string, done, total int64) {
		if seenPhase[phase] && time.Since(last) < 150*time.Millisecond && !(phase == "copy" && done == total && total > 0) {
			return
		}
		seenPhase[phase] = true
		last = time.Now()
		emit(map[string]any{"Phase": phase, "Done": done, "Total": total})
	}
	progress := func(done, total int64) { reportProgress("copy", done, total) }
	ctx := r.Context()
	var report toolbox.BrowserMoveReport
	if local {
		var release func()
		ctx, release = b.beginTransfer(ctx, emit)
		defer release()
		ctx = toolbox.WithBrowserMoveReport(ctx, &report)
	}
	ctx = toolbox.WithBrowserTransferPhase(ctx, reportProgress)
	var result toolbox.BrowserTransferResult
	if local && req.Conflict == "overwrite" && req.Expected != "" {
		ref, e := b.propertyReference(req.Expected)
		if e != nil || ref == nil {
			err = historyChanged
		} else {
			result, err = toolbox.BrowserMergeChecked(ctx, src, dst, req.Action == "move", ref, progress)
		}
	} else if req.Conflict != "" {
		result, err = toolbox.BrowserMerge(ctx, src, dst, req.Action == "move", req.Conflict, progress)
	} else if req.Action == "move" {
		err = moveBrowserResource(ctx, src, dst, progress)
	} else {
		err = toolbox.BrowserCopy(ctx, src, dst, false, progress)
	}
	response := map[string]any{"Finished": true, "Copied": result.Copied, "Skipped": result.Skipped}
	if err != nil {
		message := err.Error()
		if !local {
			message = "传输未完成，请检查权限、目标冲突、源文件变化或剩余空间；已发布的副本请核对"
		}
		if errors.Is(err, context.Canceled) {
			response["Cancelled"] = true
		}
		response["Error"] = message
	}
	backup := result.Backup
	if backup != "" && !local {
		if _, scope, e := b.resolve(r, false, false, req.Target); e == nil && scope != nil {
			if rel, e := filepath.Rel(scope.Root, backup); e == nil {
				backup = filepath.ToSlash(rel)
			} else {
				backup = "共享目录内的备份文件夹"
			}
		} else {
			backup = "共享目录内的备份文件夹"
		}
	}
	response["Backup"] = backup
	if local {
		if err == nil {
			if req.Conflict == "" {
				result.Target = dst
			}
			if result.Target != "" {
				result.Changes = []toolbox.BrowserTransferChange{{Source: src, Target: result.Target}}
			}
		} else {
			// Failed publication has no history. If cleanup was interrupted,
			// only files already removed from the source are reversible moves.
			result.Changes = append(result.Changes, report.Removed...)
			var completed []string
			for _, step := range result.Changes {
				if step.Source != "" {
					completed = append(completed, step.Source)
				}
			}
			response["CompletedPaths"] = completed
			response["PendingPaths"] = report.Pending
		}
		response["SkippedPaths"] = report.Skipped
		recordTransferHistory(b, r.Context(), response, req.Action == "move", result.Changes)
	}
	emit(response)
}

// User cancellation stops the workers, not the bookkeeping for committed
// changes. A disconnected request, however, does not need a response.
func recordTransferHistory(b *fileBrowser, ctx context.Context, response map[string]any, move bool, changes []toolbox.BrowserTransferChange) {
	id := b.rememberFileOperation(ctx, move, changes)
	response["History"] = id
	if len(changes) != 0 && id == "" {
		response["HistoryUnavailable"] = true
	}
}

func moveBrowserResource(ctx context.Context, src, dst string, progress func(int64, int64)) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	err := toolbox.BrowserMove(src, dst)
	if err != nil && (errors.Is(err, syscall.EXDEV) || strings.Contains(err.Error(), "跨磁盘") || runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(17))) {
		return toolbox.BrowserCopy(ctx, src, dst, true, progress)
	}
	return err
}

// operations serializes writes. The pause endpoint only takes mu so it can
// resume the owner of operations without racing a second transfer.
func (b *fileBrowser) beginTransfer(ctx context.Context, emit func(any)) (context.Context, func()) {
	id := randomID()
	control := new(toolbox.BrowserTransferControl)
	ctx = control.Context(ctx)
	b.mu.Lock()
	b.transferID, b.transferControl = id, control
	b.mu.Unlock()
	emit(map[string]string{"Control": id})
	return ctx, func() {
		control.Cancel()
		b.mu.Lock()
		b.transferID, b.transferControl = "", nil
		b.mu.Unlock()
	}
}
func (b *fileBrowser) controlTransfer(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID     string
		Paused bool
		Cancel bool
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		fail(w, historyChanged)
		return
	}
	b.mu.Lock()
	id, control := b.transferID, b.transferControl
	b.mu.Unlock()
	if control == nil || req.ID != id {
		http.NotFound(w, r)
		return
	}
	if req.Cancel {
		control.Cancel()
		send(w, map[string]bool{"Cancelled": true})
		return
	}
	control.Pause(req.Paused)
	send(w, map[string]bool{"Paused": req.Paused})
}
