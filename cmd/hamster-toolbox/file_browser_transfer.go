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
	var req transferRequest
	if !decodeTransferRequest(r, &req) || (req.Action != "copy" && req.Action != "move") ||
		(req.Conflict == "planned" && (req.Plan == "" || req.Policies == nil || len(req.Policies) > transferPreviewLimit || req.Expected != "")) ||
		(req.Conflict != "planned" && (req.Plan != "" || req.Policies != nil || req.Conflict != "" && req.Conflict != "skip" && req.Conflict != "rename" && req.Conflict != "overwrite")) {
		fail(w, errors.New("传输参数无效"))
		return
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	if r.Context().Err() != nil {
		return
	}
	dst, scope, err := b.resolve(r, local, true, req.Target)
	if err != nil {
		browserFail(w, local, err)
		return
	}
	src, reference, err := b.transferSource(r, local, req.Action, req.transferItem, scope)
	if err == nil {
		err = reference.Check(src)
	}
	if err != nil {
		browserFail(w, local, err)
		return
	}
	var decisions []toolbox.BrowserMergeDecision
	if req.Conflict == "planned" {
		plan := b.transferPlans[req.Plan]
		decisions, err = b.consumeTransferPlan(r, local, req, scope, dst)
		if err != nil {
			browserFail(w, local, err)
			return
		}
		if plan.duplicate {
			if decisions[0].Policy == "skip" {
				send(w, map[string]any{"Finished": true, "Skipped": 1})
				return
			}
			info, err := os.Lstat(src)
			if err == nil {
				dst, err = toolbox.BrowserAlternateName(r.Context(), dst, info.IsDir(), plan.names.reserved)
			}
			if err == nil && !local {
				var relative string
				if relative, err = filepath.Rel(scope.Root, dst); err == nil {
					dst, err = scope.Resolve(filepath.ToSlash(relative), true)
				}
			}
			if err != nil {
				browserFail(w, local, err)
				return
			}
			// Always publish the new sibling via the no-replace path.
			req.Conflict = ""
		}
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
				version = randomID()
				b.publishBrowserReferences([]pendingBrowserReference{{version, ref}})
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
	var filesDone, filesTotal, copyTotal int64
	reportProgress := func(phase string, done, total int64) {
		if phase == "copy" {
			copyTotal = total
		}
		if phase == "files" {
			filesDone, filesTotal = done, total
			// Piggyback the latest file count on the byte stream. A competing
			// event here can consume every throttled update on small files.
			if copyTotal > 0 {
				return
			}
		}
		if seenPhase[phase] && time.Since(last) < 150*time.Millisecond && !(phase == "copy" && done == total && total > 0) {
			return
		}
		seenPhase[phase] = true
		last = time.Now()
		event := map[string]any{"Phase": phase, "Done": done, "Total": total}
		if filesTotal > 0 {
			event["FilesDone"], event["FilesTotal"] = filesDone, filesTotal
		}
		emit(event)
	}
	progress := func(done, total int64) { reportProgress("copy", done, total) }
	ctx, finish := b.operations.AllowEdits(r.Context(), src, dst)
	defer finish()
	var report toolbox.BrowserMoveReport
	if local {
		var release func()
		ctx, release = b.beginTransfer(ctx, emit)
		defer release()
		ctx = toolbox.WithBrowserMoveReport(ctx, &report)
	}
	ctx = toolbox.WithBrowserTransferPhase(ctx, reportProgress)
	ctx = toolbox.WithBrowserSpaceCheck(ctx, func(required, largest int64) error {
		if required <= 0 {
			return nil
		}
		parent := filepath.Dir(dst)
		if req.Action == "move" && largest < required && transferSameVolume(src, parent) {
			required = largest
		}
		return checkTransferSpace(transferDiskUsage(parent), required)
	})
	var result toolbox.BrowserTransferResult
	if req.Conflict == "planned" {
		result, err = toolbox.BrowserMergePlanned(ctx, src, dst, req.Action == "move", decisions, progress)
	} else if local && req.Conflict == "overwrite" && req.Expected != "" {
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
	// A cancelled merge or interrupted move can have published a partial
	// tree. Invalidate the actual target and backup, even without history.
	changed := []string{dst}
	if result.Target != "" {
		changed[0] = result.Target
	}
	if result.Backup != "" {
		changed = append(changed, result.Backup)
	}
	if req.Action == "move" {
		changed = append(changed, reference.SnapshotPath())
	}
	b.invalidateDirectoryListings(changed...)
	response := map[string]any{"Finished": true, "Copied": result.Copied, "Skipped": result.Skipped}
	if err != nil {
		message := transferFailureMessage(response, err)
		if !local {
			delete(response, "SpaceRequired")
			delete(response, "SpaceFree")
			message = "传输未完成，请检查权限、目标冲突、源文件变化或剩余空间；已发布的副本请核对"
		}
		if errors.Is(err, context.Canceled) {
			response["Cancelled"] = true
		}
		response["Error"] = message
	} else if req.Action == "move" && result.Skipped == 0 && ctx.Err() == nil {
		// Keep-both may allocate a new name. A merge's individual changes
		// belong to the requested top-level destination, not to the selection.
		// Shared clients must never receive the host's absolute path.
		target := result.Target
		if target == "" {
			target = dst
		}
		response["TargetName"] = filepath.Base(target)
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
			if result.Target != "" && len(result.Changes) == 0 {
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
			if req.Action == "move" && ctx.Err() == nil && !errors.Is(err, context.Canceled) {
				describeMoveFailure(response, err, report, src, dst, req.Conflict != "", reference)
				var shortage *transferShortage
				if errors.As(err, &shortage) && len(result.Changes) == 0 && result.Backup == "" {
					response["CanRetry"] = true
				}
			}
		}
		response["SkippedPaths"] = report.Skipped
		if result.Replaced != 0 {
			// A partial undo would delete the new version without restoring the old one.
			response["Replaced"] = result.Replaced
		} else {
			recordTransferHistory(b, r.Context(), response, req.Action == "move", result.Changes)
		}
	}
	emit(response)
}

func fileBusyError(err error) bool {
	return errors.Is(err, syscall.EBUSY) || runtime.GOOS == "windows" && (errors.Is(err, syscall.Errno(32)) || errors.Is(err, syscall.Errno(33)))
}

// A move can have committed files without a history token. Only retry an
// uncommitted rename or a source read that failed before publication.
func describeMoveFailure(response map[string]any, err error, report toolbox.BrowserMoveReport, src, dst string, conflict bool, ref *toolbox.BrowserItemRef) {
	path, phase := report.FailedPath, report.FailedPhase
	if phase == "" {
		path, phase = src, "rename"
		if conflict {
			phase = "merge"
		}
	}
	response["FailedPath"], response["FailedPhase"], response["FailedDir"] = path, phase, report.FailedDir
	kind := ""
	switch {
	case errors.Is(err, os.ErrPermission):
		kind = "access"
	case fileBusyError(err):
		kind = "busy"
	case errors.Is(err, syscall.ENOTEMPTY) || runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(145)):
		kind = "not-empty"
	default:
		return
	}
	// Keep validation failures, ambiguous publication/rollback errors and
	// target-wide failures as hard stops, including their original messages.
	switch phase {
	case "rename":
		if _, direct := err.(syscall.Errno); !direct || ref == nil || ref.Check(src) != nil {
			return
		}
		if _, statErr := os.Lstat(dst); !os.IsNotExist(statErr) {
			return
		}
		response["CanRetry"] = true
	case "copy", "merge":
		pe, ok := err.(*os.PathError)
		if !ok || pe.Path != path || (pe.Op != "open" && pe.Op != "read" && pe.Op != "readdir") {
			return
		}
		// A merge publishes files one by one, so even a read error in a
		// later file is not evidence that the selection is untouched.
		if phase == "copy" && !conflict && ref != nil && ref.Check(src) == nil {
			if _, statErr := os.Lstat(dst); os.IsNotExist(statErr) {
				response["CanRetry"] = true
			}
		}
	case "cleanup":
		// Source open/removal failed after publication. Never re-copy it.
	default:
		return
	}
	response["FailureKind"], response["CanContinue"] = kind, true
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

// operations serializes transfers. The pause endpoint only takes mu so it can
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
