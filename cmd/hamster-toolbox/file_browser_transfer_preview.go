package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

const (
	transferPlanTTL       = 10 * time.Minute
	transferPreviewItems  = 64
	transferPreviewLimit  = 4096
	transferPlanLimit     = 4096
	transferConflictLimit = 16384
	transferPlanPathLimit = 64 << 20
)

type transferItem struct{ Path, Version, Target string }

type transferRequest struct {
	transferItem
	Action, Conflict, Expected, Plan string
	Policies                         []string
}

type transferOwner struct {
	local bool
	user  string
}

func (b *fileBrowser) transferOwner(r *http.Request, local bool) transferOwner {
	if local {
		return transferOwner{true, serverOwner(r.Context().Value(serverOwnerKey{}))}
	}
	if c, err := r.Cookie("hamster_guest_" + b.cookieTag); err == nil {
		return transferOwner{false, c.Value}
	}
	return transferOwner{}
}

// Only random IDs and relative conflict descriptions go to the renderer.
// Re-resolve both endpoints on execution; the plan never grants write access.
type transferPlan struct {
	duplicate bool // Another source in this selection has claimed the same name.
	owner     transferOwner
	lease     string
	action    string
	item      transferItem
	root      string
	scope     *toolbox.BrowserScope
	target    *toolbox.BrowserItemRef
	conflicts []toolbox.BrowserMergeConflict
	names     *transferNames
	expires   time.Time
	pathBytes int
}

// All previews in one selection share this index until the last plan is
// consumed, released or expired. Only numbered candidates can be taken by
// keep-both. Never hold the full request or a path to an unrelated source.
type transferNames struct {
	numbered map[string]bool
	bytes    int
}

func transferNameKey(name string) string {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.ToUpper(name)
	}
	return name
}

func (n *transferNames) reserved(name string) bool {
	return n.numbered[transferNameKey(name)]
}

type transferPreviewResult struct {
	Index     int
	ID        string `json:",omitempty"`
	Error     string `json:",omitempty"`
	Merge     bool
	Conflicts []toolbox.BrowserMergeConflict
}

func decodeTransferRequest(r *http.Request, value any) bool {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	return d.Decode(value) == nil && d.Decode(new(any)) == io.EOF
}

func (b *fileBrowser) transferSource(r *http.Request, local bool, action string, item transferItem, scope *toolbox.BrowserScope) (string, *toolbox.BrowserItemRef, error) {
	src, srcScope, err := b.resolve(r, local, action == "move", item.Path)
	if err != nil {
		return "", nil, err
	}
	ref, err := b.propertyReference(item.Version)
	if err != nil || ref == nil || srcScope != scope {
		return "", nil, errors.New("选择已过期，请刷新")
	}
	return src, ref, nil
}

func (b *fileBrowser) previewTransferItem(r *http.Request, owner transferOwner, action string, item transferItem, limit int, duplicate bool) (*transferPlan, bool, error) {
	dst, scope, err := b.resolve(r, owner.local, true, item.Target)
	if err != nil {
		return nil, false, err
	}
	src, ref, err := b.transferSource(r, owner.local, action, item, scope)
	if err != nil {
		return nil, false, err
	}
	if duplicate {
		// No snapshot of the first item's future output can authorize replacing it.
		if err := ref.Check(src); err != nil {
			return nil, false, err
		}
		p := &transferPlan{owner: owner, action: action, item: item, scope: scope, duplicate: true,
			conflicts: []toolbox.BrowserMergeConflict{{Rel: "."}}}
		if !owner.local {
			p.root = r.URL.Query().Get("root")
		}
		p.pathBytes = len(item.Path) + len(item.Target) + len(p.root) + len(owner.user)
		return p, false, nil
	}
	dstInfo, statErr := os.Lstat(dst)
	// A missing destination needs no plan. Avoid reading the source twice
	// for ordinary local files; transfer and copyFileBatch still pin and
	// validate the source before writing, with no replacement allowed.
	if os.IsNotExist(statErr) {
		if !sameSharedPath(ref.SnapshotPath(), src) {
			// An alias may resolve to the same physical path.
			return nil, false, ref.Check(src)
		}
		return nil, false, nil
	}
	if statErr != nil {
		return nil, false, statErr
	}
	if err := ref.Check(src); err != nil {
		return nil, false, err
	}
	target, err := toolbox.CaptureBrowserItem(dst)
	if err != nil {
		return nil, false, err
	}
	ctx, finish := b.operations.AllowEdits(r.Context(), src, dst)
	defer finish()
	conflicts, err := toolbox.BrowserMergeConflicts(ctx, src, dst, limit)
	if err != nil {
		return nil, false, err
	}
	if ref.Check(src) != nil || target.Check(dst) != nil {
		return nil, false, historyChanged
	}
	if conflicts == nil {
		conflicts = []toolbox.BrowserMergeConflict{}
	}
	merge := dstInfo.IsDir() && (len(conflicts) == 0 || conflicts[0].Rel != ".")
	p := &transferPlan{owner: owner, action: action, item: item, scope: scope, target: target, conflicts: conflicts}
	if !owner.local {
		p.root = r.URL.Query().Get("root")
	}
	// Include the source/target snapshots held for each relative conflict.
	p.pathBytes = len(item.Path) + len(item.Target) + len(dst) + len(p.root) + len(owner.user)
	for _, conflict := range conflicts {
		p.pathBytes += len(src) + len(dst) + 3*len(conflict.Rel)
	}
	return p, merge, nil
}

func (b *fileBrowser) transferPreview(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Action     string
		Continue   string
		Lease      string
		Items      []transferItem
		Duplicates []int
		Release    []string
	}
	if !decodeTransferRequest(r, &req) || req.Lease != "" && (!local || len(req.Lease) != 48 || req.Release != nil) ||
		(req.Release != nil && (len(req.Release) > transferPlanLimit || req.Items != nil || req.Action != "" || req.Continue != "")) ||
		(req.Release == nil && (len(req.Items) == 0 || len(req.Items) > transferPreviewItems || req.Action != "copy" && req.Action != "move")) {
		fail(w, errors.New("传输参数无效"))
		return
	}
	duplicates := make([]bool, len(req.Items))
	for _, i := range req.Duplicates {
		if i < 0 || i >= len(duplicates) || duplicates[i] {
			fail(w, errors.New("传输参数无效"))
			return
		}
		duplicates[i] = true
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	owner := b.transferOwner(r, local)
	now := time.Now()
	pathBytes, stored := 0, 0
	counted := make(map[*transferNames]bool)
	for id, p := range b.transferPlans {
		if !b.transferPlanLive(p, now) {
			delete(b.transferPlans, id)
			continue
		}
		pathBytes += p.pathBytes
		if p.names != nil && !counted[p.names] {
			pathBytes += p.names.bytes
			counted[p.names] = true
		}
		stored += len(p.conflicts)
	}
	if req.Release != nil {
		for _, id := range req.Release {
			if p := b.transferPlans[id]; p != nil && p.owner == owner {
				delete(b.transferPlans, id)
			}
		}
		send(w, map[string]bool{"OK": true})
		return
	}
	if b.transferPlans == nil {
		b.transferPlans = make(map[string]*transferPlan)
	}
	names := &transferNames{numbered: make(map[string]bool)}
	if req.Continue != "" {
		p := b.transferPlans[req.Continue]
		if p == nil || p.names == nil || p.owner != owner || p.action != req.Action || !local && p.root != r.URL.Query().Get("root") {
			fail(w, errors.New("传输计划已变化，请重新选择"))
			return
		}
		names = p.names
	}
	// Include names with no existing target, even in subsequent batches.
	// Commit the additions only once the entire request fits the plan budget.
	added := make(map[string]bool)
	for _, item := range req.Items {
		name := filepath.Base(item.Target)
		if !strings.Contains(name, " (") {
			continue
		}
		key := transferNameKey(name)
		if !names.numbered[key] && !added[key] {
			pathBytes += len(key) + 64
			if pathBytes > transferPlanPathLimit {
				fail(w, errors.New("同名项目过多，请分批处理"))
				return
			}
			added[key] = true
		}
	}
	for key := range added {
		names.numbered[strings.Clone(key)] = true
		names.bytes += len(key) + 64
	}
	plans := make([]transferPreviewResult, 0, len(req.Items))
	remaining := transferPreviewLimit
	for i, item := range req.Items {
		p, merge, err := b.previewTransferItem(r, owner, req.Action, item, remaining, duplicates[i])
		if r.Context().Err() != nil {
			for _, plan := range plans {
				delete(b.transferPlans, plan.ID)
			}
			return
		}
		if err != nil {
			message := "无法检查同名项目，请确认权限与共享目录是否已变化"
			if local {
				message = err.Error()
			}
			plans = append(plans, transferPreviewResult{Index: i, Error: message})
			continue
		}
		if p == nil {
			continue
		}
		if len(b.transferPlans) >= transferPlanLimit || stored+len(p.conflicts) > transferConflictLimit || pathBytes+p.pathBytes > transferPlanPathLimit {
			plans = append(plans, transferPreviewResult{Index: i, Error: "同名项目过多，请分批处理"})
			continue
		}
		id := randomID()
		p.names = names
		p.lease = req.Lease
		p.expires = time.Now().Add(transferPlanTTL)
		b.transferPlans[id] = p
		stored += len(p.conflicts)
		remaining -= len(p.conflicts)
		pathBytes += p.pathBytes
		plans = append(plans, transferPreviewResult{Index: i, ID: id, Merge: merge, Conflicts: p.conflicts})
	}
	send(w, map[string]any{"Plans": plans})
}

// Called under operations. A failed or stale planned transfer must never
// downgrade to an unchecked merge, nor leave its decisions available for replay.
func (b *fileBrowser) consumeTransferPlan(r *http.Request, local bool, req transferRequest, scope *toolbox.BrowserScope, dst string) ([]toolbox.BrowserMergeDecision, error) {
	p := b.transferPlans[req.Plan]
	if p == nil || p.owner != b.transferOwner(r, local) {
		return nil, errors.New("传输计划已过期，请重新选择")
	}
	delete(b.transferPlans, req.Plan)
	if !b.transferPlanLive(p, time.Now()) || p.scope != scope || !local && p.root != r.URL.Query().Get("root") ||
		p.item != req.transferItem || p.action != req.Action ||
		len(req.Policies) != len(p.conflicts) || !p.duplicate && p.target.Check(dst) != nil {
		return nil, errors.New("传输计划已变化，请重新选择")
	}
	decisions := make([]toolbox.BrowserMergeDecision, len(p.conflicts))
	for i, c := range p.conflicts {
		policy := req.Policies[i]
		// Only the local comparison dialog may explicitly forgo the undo
		// backup. Existing clients and shared folders keep overwrite semantics.
		replace := policy == "overwrite" || (local && policy == "replace")
		if policy != "rename" && policy != "skip" && (p.duplicate || !replace || c.Same || c.Dir || c.ExistingDir) {
			return nil, errors.New("同名项目处理方式无效")
		}
		if c.Rel == "." && policy == "rename" {
			c.ReservedName = p.names.reserved
		}
		decisions[i] = toolbox.BrowserMergeDecision{Conflict: c, Policy: policy}
	}
	return decisions, nil
}
