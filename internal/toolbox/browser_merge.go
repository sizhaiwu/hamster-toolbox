package toolbox

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type BrowserTransferResult struct {
	Copied, Skipped int
	Replaced        int // committed replacements without an undo backup
	Backup          string
	Target          string
	Changes         []BrowserTransferChange
}

type BrowserTransferChange struct {
	Source, Target, Backup string
	CreatedDir, RemovedDir bool
}

// BrowserMergeConflict describes a leaf of the comparison. The two private
// references must stay on the host. A JSON round trip is not authorization
// to replace a file.
type BrowserMergeConflict struct {
	Rel                        string
	Size, ExistingSize         int64
	Modified, ExistingModified time.Time
	Dir, ExistingDir, Same     bool
	source, existing           *BrowserItemRef
	// A batch may span multiple source folders and preview requests.
	// This filter can only exclude names, never grant write access.
	ReservedName func(string) bool `json:"-"`
}

type BrowserMergeDecision struct {
	Conflict BrowserMergeConflict
	Policy   string
}

var errMergeChanged = errors.New("同名项目已变化，请重新检查冲突")

// BrowserMergeConflicts descends only through pairs of existing directories.
// An absent target has no conflicts. Never return a truncated comparison.
func BrowserMergeConflicts(ctx context.Context, source, target string, limit int) ([]BrowserMergeConflict, error) {
	src, err := safePath(source)
	if err != nil {
		return nil, err
	}
	dst, err := safePath(target)
	if err != nil {
		return nil, err
	}
	if !sameExtractPath(src, dst) && pathContains(src, dst) {
		return nil, errors.New("目标不能是源目录或位于源目录内部")
	}
	var conflicts []BrowserMergeConflict
	err = filepath.WalkDir(src, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if e := transferCheckpoint(ctx); e != nil {
			return e
		}
		if unsafeEntry(path, d) {
			return errors.New("源资源含链接或受保护内容，停止合并")
		}
		rel, e := filepath.Rel(src, path)
		if e != nil {
			return e
		}
		out := filepath.Join(dst, rel)
		if rel != "." && pathContains(src, out) {
			return errors.New("合并目标会写入源目录内部，请先把处理结果移到原目录外")
		}
		st, e := os.Lstat(out)
		if os.IsNotExist(e) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if e != nil {
			return e
		}
		if !BrowserReadableChild(out) || (!st.IsDir() && !st.Mode().IsRegular()) {
			return errors.New("目标是链接，不能合并或替换")
		}
		if !d.IsDir() && !d.Type().IsRegular() {
			return errors.New("不能合并设备或特殊文件")
		}
		if _, e = safePath(path); e != nil {
			return e
		}
		if _, e = safePath(out); e != nil {
			return e
		}
		inRef, e := CaptureBrowserItem(path)
		if e != nil {
			return e
		}
		outRef, e := CaptureBrowserItem(out)
		if e != nil {
			return e
		}
		same := sameExtractPath(path, out) || sameFileIdentity(inRef.id, outRef.id)
		if d.IsDir() && st.IsDir() && !same {
			return nil
		}
		if len(conflicts) >= limit {
			return errors.New("同名项目过多，请分批处理")
		}
		conflicts = append(conflicts, BrowserMergeConflict{
			Rel: filepath.ToSlash(rel), Dir: d.IsDir(), ExistingDir: st.IsDir(), Same: same,
			Size: inRef.size, ExistingSize: outRef.size, Modified: inRef.modified, ExistingModified: outRef.modified,
			source: inRef, existing: outRef,
		})
		if d.IsDir() {
			return filepath.SkipDir
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return conflicts, nil
}

// BrowserMergePlanned permits only the specific collisions approved by the
// caller. An empty decision list allows a directory union, never overwrite.
func BrowserMergePlanned(ctx context.Context, source, target string, move bool, decisions []BrowserMergeDecision, progress func(int64, int64)) (BrowserTransferResult, error) {
	if err := transferCheckpoint(ctx); err != nil {
		return BrowserTransferResult{}, err
	}
	plan := make(map[string]BrowserMergeDecision, len(decisions))
	policy := "overwrite"
	retention := ""
	var expected *BrowserItemRef
	for _, decision := range decisions {
		c := decision.Conflict
		if _, duplicate := plan[c.Rel]; duplicate || c.source == nil || c.existing == nil {
			return BrowserTransferResult{}, errMergeChanged
		}
		switch decision.Policy {
		case "skip", "rename":
		case "overwrite", "replace":
			// One plan has a single rollback location and retention policy.
			if retention != "" && retention != decision.Policy {
				return BrowserTransferResult{}, errMergeChanged
			}
			retention = decision.Policy
			if sameFileIdentity(c.source.id, c.existing.id) {
				return BrowserTransferResult{}, errors.New("目标不能是源目录或位于源目录内部")
			}
			if c.Dir || c.ExistingDir {
				return BrowserTransferResult{}, errors.New("同名文件与文件夹类型不同，请选择保留两份")
			}
		default:
			return BrowserTransferResult{}, errors.New("请选择同名文件处理方式")
		}
		if c.Rel == "." {
			if len(decisions) != 1 || c.source.Check(source) != nil || c.existing.Check(target) != nil {
				return BrowserTransferResult{}, errMergeChanged
			}
			policy, expected = decision.Policy, c.existing
			if policy == "replace" {
				policy = "overwrite" // retention is decided only by the checked leaf below
			}
			if policy == "skip" {
				if report := moveReport(ctx); report != nil {
					report.Skipped = append(report.Skipped, c.source.path)
				}
				return BrowserTransferResult{Skipped: 1}, nil
			}
		}
		plan[c.Rel] = decision
	}
	return browserMerge(ctx, source, target, move, policy, expected, plan, progress)
}

// Explicit conflict handling is separate from ordinary no-overwrite copying.
// Replaced originals are retained in a sibling backup directory. A move only
// removes each verified source file, and removes source folders if empty.
func BrowserMerge(ctx context.Context, source, target string, move bool, policy string, progress func(int64, int64)) (BrowserTransferResult, error) {
	return browserMerge(ctx, source, target, move, policy, nil, nil, progress)
}

// BrowserMergeChecked pins the item displayed by the conflict dialog.
func BrowserMergeChecked(ctx context.Context, source, target string, move bool, expected *BrowserItemRef, progress func(int64, int64)) (BrowserTransferResult, error) {
	return browserMerge(ctx, source, target, move, "overwrite", expected, nil, progress)
}

// BrowserAlternateName finds a free sibling for an incoming duplicate. The
// caller must still publish without replacement in case another writer races.
func BrowserAlternateName(ctx context.Context, dst string, dir bool, reserved func(string) bool) (string, error) {
	return mergeAlternateName(ctx, dst, dir, "", reserved)
}

// For a renamed child, reserve the original names of every incoming sibling.
// Otherwise keeping "a.txt" could consume the destination of "a (2).txt".
func mergeAlternateName(ctx context.Context, dst string, dir bool, siblings string, reserved func(string) bool) (string, error) {
	base, extension := filepath.Base(dst), ""
	if !dir {
		extension = filepath.Ext(base)
		base = base[:len(base)-len(extension)]
	}
	for i := 2; i < 10000; i++ {
		if err := transferCheckpoint(ctx); err != nil {
			return "", err
		}
		name := fmt.Sprintf("%s (%d)%s", base, i, extension)
		if reserved != nil && reserved(name) {
			continue
		}
		candidate := filepath.Join(filepath.Dir(dst), name)
		if _, err := os.Lstat(candidate); !os.IsNotExist(err) {
			if err != nil {
				return "", err
			}
			continue
		}
		if siblings != "" {
			if _, err := os.Lstat(filepath.Join(siblings, name)); !os.IsNotExist(err) {
				if err != nil {
					return "", err
				}
				continue
			}
		}
		return candidate, nil
	}
	return "", errors.New("无法分配新的名称")
}

type mergeEntry struct {
	copySnapshot
	out             string
	existing        *BrowserItemRef
	discardOriginal bool
}

// Resolve every decision during the source walk, before the first write.
// Destination names come only from the walk and internally allocated names.
func (item *mergeEntry) prepare(ctx context.Context, in string, plan map[string]BrowserMergeDecision) (bool, error) {
	rel := filepath.ToSlash(item.rel)
	decision, chosen := plan[rel]
	st, err := os.Lstat(item.out)
	if os.IsNotExist(err) && !chosen {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err = safePath(item.out); err != nil {
		return false, err
	}
	if !chosen {
		if !item.info.IsDir() || !st.IsDir() {
			return false, errMergeChanged
		}
		item.existing, err = CaptureBrowserItem(item.out)
		if err == nil && sameFileIdentity(item.identity, item.existing.id) {
			return false, errMergeChanged
		}
		return false, err
	}
	delete(plan, rel)
	c := decision.Conflict
	if item.info.IsDir() != c.Dir || st.IsDir() != c.ExistingDir || !sameFileIdentity(item.identity, c.source.id) ||
		c.source.Check(in) != nil || c.existing.Check(item.out) != nil {
		return false, errMergeChanged
	}
	switch decision.Policy {
	case "skip":
		return true, nil
	case "rename":
		item.out, err = mergeAlternateName(ctx, item.out, item.info.IsDir(), filepath.Dir(in), nil)
	case "overwrite", "replace":
		item.existing = c.existing
		item.discardOriginal = decision.Policy == "replace"
	}
	return false, err
}

func browserMerge(ctx context.Context, source, target string, move bool, policy string, expected *BrowserItemRef, plan map[string]BrowserMergeDecision, progress func(int64, int64)) (BrowserTransferResult, error) {
	result := BrowserTransferResult{}
	if progress == nil {
		progress = func(int64, int64) {}
	}
	if policy != "overwrite" && policy != "skip" && policy != "rename" {
		return result, errors.New("请选择同名文件处理方式")
	}
	src, err := safePath(source)
	if err != nil {
		return result, err
	}
	dst, err := safePath(target)
	if err != nil {
		return result, err
	}
	if sameExtractPath(src, dst) && policy == "skip" {
		result.Skipped = 1
		return result, nil
	}
	if pathContains(src, dst) && !(sameExtractPath(src, dst) && policy == "rename" && !move) {
		return result, errors.New("目标不能是源目录或位于源目录内部")
	}
	sourceInfo, err := os.Stat(src)
	if err != nil {
		return result, err
	}
	if expected != nil {
		if err = expected.Check(dst); err != nil {
			return result, err
		}
	}
	targetInfo, err := os.Lstat(dst)
	if os.IsNotExist(err) {
		if len(plan) > 0 {
			return result, errMergeChanged
		}
		if expected != nil {
			return result, err
		}
		result.Target = dst
		err = BrowserCopy(ctx, src, dst, move, progress)
		return result, err
	}
	if err != nil {
		return result, err
	}
	if policy == "rename" {
		reserved := plan["."].Conflict.ReservedName
		siblings := ""
		if plan != nil && reserved == nil {
			// A caller without a batch index may transfer the source's
			// siblings next. Keep their original names available.
			siblings = filepath.Dir(src)
		}
		candidate, e := mergeAlternateName(ctx, dst, sourceInfo.IsDir(), siblings, reserved)
		if e != nil {
			return result, e
		}
		// Never hold the edit lock over the pause checkpoints in the
		// name search. Recheck and reserve the chosen sibling together.
		result.Target, e = reserveBrowserPath(ctx, func() (string, error) {
			if _, err := os.Lstat(candidate); !os.IsNotExist(err) {
				return "", errMergeChanged
			}
			return candidate, nil
		})
		if e != nil {
			return result, e
		}
		return result, BrowserCopy(ctx, src, candidate, move, progress)
	}
	if !BrowserReadableChild(dst) || targetInfo.Mode()&os.ModeSymlink != 0 {
		return result, errors.New("目标是链接，不能合并或替换")
	}
	if sourceInfo.IsDir() != targetInfo.IsDir() {
		if policy == "skip" {
			result.Skipped = 1
			return result, nil
		}
		return result, errors.New("同名文件与文件夹类型不同，请选择保留两份")
	}
	if !sourceInfo.IsDir() && policy == "skip" {
		result.Skipped = 1
		return result, nil
	}
	// Never try to remove an ancestor of a deliberately skipped item.
	retained := make(map[string]bool)
	skip := func(rel string) {
		result.Skipped++
		if report := moveReport(ctx); report != nil {
			report.Skipped = append(report.Skipped, filepath.Join(src, rel))
		}
		for dir := filepath.Dir(rel); !retained[dir]; dir = filepath.Dir(dir) {
			retained[dir] = true
		}
	}
	var items []mergeEntry
	var outputs map[string]string
	if plan != nil {
		outputs = make(map[string]string)
	}
	var total, required, largest, occupied int64
	err = filepath.WalkDir(src, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := transferCheckpoint(ctx); err != nil {
			return err
		}
		if unsafeEntry(path, d) {
			return errors.New("源资源含链接或受保护内容，停止合并")
		}
		if _, err := safePath(path); err != nil {
			return err
		}
		info, err := copyEntryInfo(path, d)
		if err != nil {
			return err
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return errors.New("不能合并设备或特殊文件")
		}
		identity, err := snapshotFileIdentity(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		out := dst
		if rel != "." {
			out = filepath.Join(dst, rel)
			if plan != nil {
				out = filepath.Join(outputs[filepath.Dir(rel)], filepath.Base(rel))
			}
		}
		if pathContains(src, out) {
			return errors.New("合并目标会写入源目录内部，请先把处理结果移到原目录外")
		}
		// A type collision skips that subtree only. Never enumerate children
		// through a destination that is a link or a regular file.
		alreadyPresent := false
		if policy == "skip" && rel != "." {
			st, e := os.Lstat(out)
			alreadyPresent = e == nil
			if alreadyPresent && st.IsDir() != info.IsDir() {
				skip(rel)
				if info.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
		}
		entry := mergeEntry{copySnapshot: copySnapshot{rel: rel, info: info, identity: identity}, out: out}
		if plan != nil {
			skipped, e := entry.prepare(ctx, path, plan)
			if e != nil {
				return e
			}
			if skipped {
				skip(rel)
				if info.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if entry.out != out && pathContains(src, entry.out) {
				return errors.New("合并目标会写入源目录内部，请先把处理结果移到原目录外")
			}
			if info.IsDir() {
				outputs[rel] = entry.out
			}
		}
		if info.IsDir() {
			if err := checkMergeDirectoryStreams(path, identity); err != nil {
				return err
			}
		}
		items = append(items, entry)
		if info.Mode().IsRegular() {
			total += info.Size()
			// Stage the entire incoming file before crediting any space
			// reclaimed by this replacement. Retained originals never count.
			if !alreadyPresent {
				occupied += info.Size()
				required = max(required, occupied)
				largest = max(largest, info.Size())
				if entry.discardOriginal {
					occupied = max(0, occupied-entry.existing.size)
				}
			}
		}
		return nil
	})
	if err == nil && len(plan) != 0 {
		err = errMergeChanged
	}
	if check := browserSpaceCheck(ctx); err == nil && check != nil {
		err = check(required, largest)
	}
	if err != nil {
		if move {
			recordCopyFailure(ctx, src, err)
		}
		return result, err
	}
	// Pin existing destination directories. Recheck their identities before
	// every publication so a replaced directory cannot redirect later writes.
	directories := map[string]fileIdentity{}
	checkParents := func(out string) error {
		if _, err := safePath(out); err != nil {
			return err
		}
		for dir := filepath.Dir(out); pathContains(dst, dir); dir = filepath.Dir(dir) {
			if id, ok := directories[dir]; ok {
				current, e := snapshotFileIdentity(dir)
				if e != nil || !sameFileIdentity(current, id) {
					return errors.New("目标目录已变化，停止合并")
				}
			}
			if sameExtractPath(dir, dst) {
				break
			}
		}
		return nil
	}
	var done int64
	progress(0, total)
	var cleanupBuffer []byte
	if move {
		cleanupBuffer = make([]byte, 128*1024)
	}
	// Keep a cursor into the original walk. Do not rescan on failure: it
	// would include unrelated files created while the merge was running.
	next := 0
	if report := moveReport(ctx); report != nil {
		defer func() {
			if move && next < len(items) {
				recordMoveFailure(ctx, filepath.Join(src, items[next].rel), "merge", items[next].info.IsDir())
			}
			for _, item := range items[next:] {
				if !item.info.IsDir() {
					report.Pending = append(report.Pending, filepath.Join(src, item.rel))
				}
			}
		}()
	}
	for ; next < len(items); next++ {
		item := items[next]
		if err = transferCheckpoint(ctx); err != nil {
			return result, err
		}
		in, out := src, item.out
		if item.rel != "." {
			in = filepath.Join(src, item.rel)
		}
		if err = checkParents(out); err != nil {
			return result, err
		}
		if item.info.IsDir() {
			if plan != nil {
				current, e := snapshotFileIdentity(in)
				if e != nil || !sameFileIdentity(current, item.identity) || !BrowserReadableChild(in) {
					return result, errMergeChanged
				}
			}
			if item.rel == "." && expected != nil {
				if err = expected.Check(out); err != nil {
					return result, err
				}
			}
			if item.existing != nil {
				if err = item.existing.CheckReadMetadata(out); err != nil {
					return result, err
				}
			} else if err = os.Mkdir(out, item.info.Mode().Perm()); err == nil {
				result.Changes = append(result.Changes, BrowserTransferChange{Target: out, CreatedDir: true})
			} else if plan != nil || !os.IsExist(err) {
				return result, err
			}
			st, e := os.Lstat(out)
			if e != nil || !st.IsDir() || !BrowserReadableChild(out) {
				return result, errors.New("目标目录存在类型冲突或链接")
			}
			directories[out], err = snapshotFileIdentity(out)
			if err != nil {
				return result, err
			}
			if item.existing != nil && !sameFileIdentity(item.existing.id, directories[out]) {
				return result, errMergeChanged
			}
			continue
		}
		current, e := os.Stat(in)
		identity, identityErr := snapshotFileIdentity(in)
		if e != nil || identityErr != nil || !sameFileIdentity(identity, item.identity) || current.Size() != item.info.Size() || !current.ModTime().Equal(item.info.ModTime()) {
			return result, errors.New("源文件已变化，停止合并")
		}
		var existing *BrowserItemRef
		if plan != nil {
			existing = item.existing
			if existing != nil {
				if e = existing.Check(out); e != nil {
					return result, e
				}
			} else if _, e = os.Lstat(out); !os.IsNotExist(e) {
				return result, errMergeChanged
			}
		} else if st, e := os.Lstat(out); e == nil {
			if !st.Mode().IsRegular() || !BrowserReadableChild(out) {
				return result, errors.New("同名目标不是普通文件，请选择保留两份")
			}
			if policy == "skip" {
				skip(item.rel)
				done += item.info.Size()
				progress(done, total)
				continue
			}
			if expected != nil && item.rel == "." {
				existing = expected
				e = existing.Check(out)
			} else {
				existing, e = CaptureBrowserItem(out)
			}
			if e != nil {
				return result, e
			}
		} else if !os.IsNotExist(e) {
			return result, e
		}
		// Copy and hash-verify first. No existing destination is touched until
		// the replacement is ready, and no source is removed before publication.
		stage, e := browserStageDir(ctx, filepath.Dir(out), ".toolbox-merge-")
		if e != nil {
			return result, e
		}
		staged := filepath.Join(stage, "verified")
		if strings.EqualFold(filepath.Base(out), "verified") {
			staged += "-incoming"
		}
		if move || item.discardOriginal {
			item.proof = new(moveProof)
		}
		err = browserCopy(ctx, in, staged, false, func(n, _ int64) { progress(done+n, total) }, item.proof, nil)
		if err != nil {
			os.RemoveAll(stage)
			return result, err
		}
		if err = transferCheckpoint(ctx); err != nil {
			os.RemoveAll(stage)
			return result, err
		}
		backup := ""
		saved := false
		if existing != nil {
			if err = existing.Check(out); err == nil {
				err = checkParents(out)
			}
			if err == nil && !item.discardOriginal && result.Backup == "" {
				result.Backup, err = browserStageDir(ctx, filepath.Dir(dst), ".toolbox-replaced-")
			}
			if item.discardOriginal {
				backup = filepath.Join(stage, filepath.Base(out))
			} else if err == nil {
				backup = filepath.Join(result.Backup, item.rel)
				if item.rel == "." {
					backup = filepath.Join(result.Backup, filepath.Base(dst))
				}
				err = os.MkdirAll(filepath.Dir(backup), 0700)
			}
			if err == nil {
				err = browserMoveNoReplace(out, backup)
				saved = err == nil
			}
		}
		if err == nil {
			err = ctx.Err()
		}
		if err == nil {
			err = checkParents(out)
		}
		if err == nil {
			err = browserMoveNoReplace(staged, out)
		}
		if err != nil && saved {
			if restoreErr := browserMoveNoReplace(backup, out); restoreErr != nil {
				err = fmt.Errorf("替换失败，原文件保留在备份目录：%w", err)
				if item.discardOriginal {
					result.Backup = stage
				}
			}
		}
		if err != nil {
			os.Remove(staged)
			os.Remove(stage) // never recursively remove a possible rollback file
			return result, err
		}
		if item.discardOriginal {
			// Until both publication and source cleanup succeed the rollback
			// file must remain accessible, including on cancellation.
			result.Backup = stage
		} else {
			os.Remove(stage)
		}
		done += item.info.Size()
		progress(done, total)
		if move {
			if err = removeMovedEntry(ctx, in, out, item.copySnapshot, cleanupBuffer); err != nil {
				// The published but unconfirmed file must not be moved back
				// over its source, nor its parent removed during partial undo.
				kept := result.Changes[:0]
				for _, change := range result.Changes {
					if !change.CreatedDir || !pathContains(change.Target, out) {
						kept = append(kept, change)
					}
				}
				result.Changes = kept
				return result, fmt.Errorf("副本已保存，源文件未全部移除，请核对：%w", err)
			}
		}
		if item.discardOriginal {
			if err = releaseReplacedFile(ctx, backup, out, existing, item); err != nil {
				return result, fmt.Errorf("新文件已写入，旧文件已保留，请核对备份位置：%w", err)
			}
			os.Remove(stage)
			result.Backup, backup = "", ""
			result.Replaced++
		}
		result.Copied++
		result.Changes = append(result.Changes, BrowserTransferChange{Source: in, Target: out, Backup: backup})
	}
	if move && sourceInfo.IsDir() {
		for i := len(items) - 1; i >= 0; i-- {
			item := items[i]
			if !item.info.IsDir() || retained[item.rel] {
				continue
			}
			p := src
			if item.rel != "." {
				p = filepath.Join(src, item.rel)
			}
			out := item.out
			item.proof = &moveProof{targetID: directories[out]}
			if err := removeMovedEntry(ctx, p, out, item.copySnapshot, nil); err != nil {
				recordMovePending(ctx, p, out)
				return result, fmt.Errorf("副本已保存，源文件未全部移除，请核对：%w", err)
			}
			result.Changes = append(result.Changes, BrowserTransferChange{Target: p, RemovedDir: true})
		}
	}
	return result, nil
}

// Remove only the original named in this plan, with both the published
// replacement and the old file pinned. Never sweep a directory by prefix.
func releaseReplacedFile(ctx context.Context, backup, out string, old *BrowserItemRef, item mergeEntry) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err := openMoveItem(out, item.proof.targetID, false, false)
	if err != nil {
		return err
	}
	defer target.Close()
	st, err := target.Stat()
	if err != nil || st.Size() != item.info.Size() || !st.ModTime().Equal(item.info.ModTime()) {
		return errMergeChanged
	}
	previous, err := openMoveItem(backup, old.id, false, true)
	if err != nil {
		return err
	}
	defer previous.Close()
	st, err = previous.Stat()
	if err != nil || st.Size() != old.size || !st.ModTime().Equal(old.modified) {
		return errMergeChanged
	}
	return removeMoveItem(ctx, previous, target, false)
}

// Only remove a directory this operation created, and only while empty.
func BrowserRemoveEmptyDirectory(path string, ref *BrowserItemRef) error {
	p, err := safePath(path)
	if err != nil {
		return err
	}
	info, err := os.Lstat(p)
	if err != nil || !info.IsDir() || ref == nil || ref.CheckReadMetadata(p) != nil {
		return errors.New("目录已变化")
	}
	return removeEmptyBrowserDir(p, ref.id)
}
