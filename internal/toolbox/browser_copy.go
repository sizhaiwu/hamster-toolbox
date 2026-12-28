package toolbox

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type copySnapshot struct {
	rel      string
	info     os.FileInfo
	identity fileIdentity
	proof    *moveProof // only needed if a source may be removed
}

// Publish a complete, verified copy before removing any source of a cross-volume move.
func BrowserCopy(ctx context.Context, source, target string, move bool, progress func(int64, int64)) error {
	if progress == nil {
		progress = func(int64, int64) {}
	}
	err := browserCopy(ctx, source, target, move, progress, nil, browserSpaceCheck(ctx))
	if move && err != nil {
		// Only the owner writes the report, after copy workers have joined.
		recordCopyFailure(ctx, source, err)
	}
	return err
}

func recordCopyFailure(ctx context.Context, source string, err error) {
	if pe, ok := err.(*os.PathError); ok && pathContains(source, pe.Path) {
		source = pe.Path
	}
	recordMoveFailure(ctx, source, "copy", false)
}

// On Windows a parent's directory listing can still contain an old write
// time for a recently populated child directory. Read that directory itself
// on both passes. Keep exact time and identity comparisons and avoid extra
// metadata calls for every ordinary file in large trees.
func copyEntryInfo(path string, d fs.DirEntry) (fs.FileInfo, error) {
	if runtime.GOOS == "windows" && d.IsDir() {
		st, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("源目录内容已变化")
		}
		return st, nil
	}
	return d.Info()
}

type browserSpaceKey struct{}

// BrowserSpaceCheck receives the bytes to write and the largest staged write.
type BrowserSpaceCheck func(required, largest int64) error

// WithBrowserSpaceCheck runs the host's capacity check after the source walk
// and before publishing anything. Only merges can free source space per file.
func WithBrowserSpaceCheck(ctx context.Context, check BrowserSpaceCheck) context.Context {
	return context.WithValue(ctx, browserSpaceKey{}, check)
}

func browserSpaceCheck(ctx context.Context) BrowserSpaceCheck {
	check, _ := ctx.Value(browserSpaceKey{}).(BrowserSpaceCheck)
	return check
}

// A merge stages one file at a time. Keep its proof across the final rename.
func browserCopy(ctx context.Context, source, target string, move bool, progress func(int64, int64), staged *moveProof, check BrowserSpaceCheck) error {
	src, err := safePath(source)
	if err != nil {
		return err
	}
	dst, err := safePath(target)
	if err != nil {
		return err
	}
	if pathContains(src, dst) || !validName(filepath.Base(dst)) {
		return errors.New("目标不能位于源目录中")
	}
	if _, err = os.Lstat(dst); !os.IsNotExist(err) {
		return errors.New("目标已存在，不会覆盖")
	}
	var snapshots []copySnapshot
	var total int64
	err = filepath.WalkDir(src, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if e = transferCheckpoint(ctx); e != nil {
			return e
		}
		if unsafeEntry(path, d) {
			return errors.New("资源含链接或受保护内容，停止复制")
		}
		if _, e = safePath(path); e != nil {
			return e
		}
		st, e := copyEntryInfo(path, d)
		if e != nil {
			return e
		}
		if !st.IsDir() && !st.Mode().IsRegular() {
			return errors.New("不支持复制设备或特殊文件")
		}
		id, e := snapshotFileIdentity(path)
		if e != nil {
			return e
		}
		rel, _ := filepath.Rel(src, path)
		if staged != nil && !st.Mode().IsRegular() {
			return errors.New("源文件已变化，停止合并")
		}
		proof := staged
		if move {
			proof = new(moveProof)
		}
		snapshots = append(snapshots, copySnapshot{rel: rel, info: st, identity: id, proof: proof})
		if st.Mode().IsRegular() {
			total += st.Size()
		}
		return nil
	})
	if err != nil {
		return err
	}
	if check != nil {
		if err := check(total, total); err != nil {
			return err
		}
	}
	parent, err := browserStageDir(ctx, filepath.Dir(dst), ".toolbox-copy-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(parent)
	tmp := filepath.Join(parent, "resource")
	progress(0, total)
	if err = copySnapshotFiles(ctx, src, tmp, snapshots, total, progress); err != nil {
		return err
	}
	// Check the complete source tree again, including newly added or removed entries.
	index := 0
	err = filepath.WalkDir(src, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if index >= len(snapshots) {
			return errors.New("源目录已变化")
		}
		it := snapshots[index]
		index++
		rel, _ := filepath.Rel(src, path)
		st, e := copyEntryInfo(path, d)
		if e != nil {
			return e
		}
		id, e := snapshotFileIdentity(path)
		if e != nil || rel != it.rel || !sameFileIdentity(id, it.identity) ||
			st.Mode().Type() != it.info.Mode().Type() || !st.ModTime().Equal(it.info.ModTime()) ||
			(!st.IsDir() && st.Size() != it.info.Size()) {
			return errors.New("源目录内容已变化")
		}
		return transferCheckpoint(ctx)
	})
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("源目录已变化，保留源文件：%w", err)
	}
	if index != len(snapshots) {
		return errors.New("源目录已变化，保留源文件")
	}
	for i := len(snapshots) - 1; i >= 0; i-- {
		it := snapshots[i]
		if it.info.IsDir() {
			if err := transferCheckpoint(ctx); err != nil {
				return err
			}
			out := tmp
			if it.rel != "." {
				out = filepath.Join(tmp, it.rel)
			}
			os.Chtimes(out, time.Now(), it.info.ModTime())
		}
	}
	if err = transferCheckpoint(ctx); err != nil {
		return err
	}
	if _, err = safePath(dst); err != nil {
		return err
	}
	if err = browserMoveNoReplace(tmp, dst); err != nil {
		return err
	}
	if move {
		if err = cleanupMovedSource(ctx, src, dst, snapshots); err != nil {
			return fmt.Errorf("副本已保存，源文件未全部移除，请核对：%w", err)
		}
	}
	progress(total, total)
	return nil
}

// A small-file tree benefits from overlapping metadata, writeback and reads.
// Avoid competing sequential streams for large files and cap remote I/O.
func copySnapshotFiles(ctx context.Context, src, tmp string, snapshots []copySnapshot, total int64, progress func(int64, int64)) error {
	files := 0
	for _, it := range snapshots {
		if !it.info.IsDir() {
			files++
			continue
		}
		if err := transferCheckpoint(ctx); err != nil {
			return err
		}
		dir := filepath.Join(tmp, it.rel)
		if err := os.Mkdir(dir, 0755); err != nil {
			return err
		}
		if err := copyDirectoryStreams(ctx, filepath.Join(src, it.rel), dir, it); err != nil {
			return err
		}
		if it.proof != nil {
			id, err := snapshotFileIdentity(dir)
			if err != nil {
				return err
			}
			it.proof.targetID = id
		}
	}
	if files == 0 {
		return nil
	}
	workers := 1
	if files >= 8 && total <= int64(files)*(1<<20) {
		workers = min(runtime.GOMAXPROCS(0), 8)
		if strings.HasPrefix(src, "\\\\") || strings.HasPrefix(tmp, "\\\\") {
			workers = min(workers, 4)
		}
	}
	var mu sync.Mutex
	// Workers verify each file while it is still hot. Publish the aggregate
	// verification phase only once the last copy has finished writing.
	var done, checked int64
	var completed int64
	reportFile := func() {
		if files > 1 {
			mu.Lock()
			completed++
			reportTransferPhase(ctx, "files", completed, int64(files))
			mu.Unlock()
		}
	}
	advance := func(n int64) {
		mu.Lock()
		defer mu.Unlock()
		done += n
		progress(done, total)
	}
	verified := func(n int64) {
		mu.Lock()
		defer mu.Unlock()
		checked += n
		if done == total {
			reportTransferPhase(ctx, "verify", checked, total)
		}
	}
	size := 1024 * 1024
	if total <= int64(files)*65536 {
		size = 65536
	}
	if workers == 1 {
		buf := make([]byte, size)
		for _, it := range snapshots {
			if !it.info.IsDir() {
				if err := copySnapshotFile(ctx, src, tmp, it, buf, advance, verified); err != nil {
					return err
				}
				reportFile()
			}
		}
		return nil
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	jobs := make(chan copySnapshot)
	var group sync.WaitGroup
	for range workers {
		group.Go(func() {
			buf := make([]byte, size)
			for it := range jobs {
				if err := copySnapshotFile(ctx, src, tmp, it, buf, advance, verified); err != nil {
					cancel(err)
					return
				}
				reportFile()
			}
		})
	}
dispatch:
	for _, it := range snapshots {
		if it.info.IsDir() {
			continue
		}
		select {
		case jobs <- it:
		case <-ctx.Done():
			break dispatch
		}
	}
	close(jobs)
	group.Wait()
	return context.Cause(ctx)
}

func copySnapshotFile(ctx context.Context, src, tmp string, it copySnapshot, buffer []byte, advance, verified func(int64)) error {
	out := filepath.Join(tmp, it.rel)
	inPath := src
	if it.rel != "." {
		inPath = filepath.Join(src, it.rel)
	}
	hash := sha256.New()
	// Close both handles on pause. Only append to the same temporary file at
	// its previous length; the full verification below includes its prefix.
	var resume os.FileInfo
	var streams []string
	e := transferStep(ctx, func() (err error) {
		in, err := BrowseOpen(inPath)
		if err != nil {
			return err
		}
		defer in.Close()
		if resume == nil {
			streams, err = namedStreams(in)
			if err != nil {
				return err
			}
		}
		flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
		if resume != nil {
			id, e := snapshotFileIdentity(inPath)
			if e != nil || !sameFileIdentity(id, it.identity) {
				return errors.New("源文件已变化，未发布副本")
			}
			if _, err = in.Seek(resume.Size(), io.SeekStart); err != nil {
				return err
			}
			flags = os.O_WRONLY | os.O_APPEND
		}
		outFile, err := os.OpenFile(out, flags, 0600)
		if err != nil {
			return err
		}
		defer func() {
			if e := outFile.Close(); e != nil && (err == nil || err == errTransferPaused) {
				err = e
			}
		}()
		if resume != nil {
			st, e := outFile.Stat()
			if e != nil || !os.SameFile(st, resume) || st.Size() != resume.Size() {
				return errors.New("复制内容校验失败，保留源文件")
			}
		}
		for {
			if e := transferInterrupt(ctx); e != nil {
				if e == errTransferPaused {
					if resume, err = outFile.Stat(); err != nil {
						return err
					}
				}
				return e
			}
			n, e := in.Read(buffer)
			if n > 0 {
				if _, err := outFile.Write(buffer[:n]); err != nil {
					return err
				}
				hash.Write(buffer[:n])
				advance(int64(n))
			}
			if e == io.EOF {
				return outFile.Sync()
			}
			if e != nil {
				return e
			}
		}
	})
	if e != nil {
		return e
	}
	st, e := os.Stat(inPath)
	id, ie := snapshotFileIdentity(inPath)
	if e != nil || ie != nil || !sameFileIdentity(id, it.identity) || st.Size() != it.info.Size() || !st.ModTime().Equal(it.info.ModTime()) {
		return errors.New("源文件已变化，未发布副本")
	}
	var sum [sha256.Size]byte
	hash.Sum(sum[:0])
	if it.proof != nil {
		it.proof.targetID, e = snapshotFileIdentity(out)
		if e != nil {
			return e
		}
		it.proof.sum = sum
	}
	verified(0)
	var high int64
	var pinned os.FileInfo
	e = transferStep(ctx, func() error {
		verify, err := os.Open(out)
		if err != nil {
			return err
		}
		defer verify.Close()
		if pinned != nil {
			st, err := verify.Stat()
			if err != nil || !os.SameFile(st, pinned) {
				return errors.New("复制内容校验失败，保留源文件")
			}
		}
		// A pause releases the file. Re-read it from byte zero on resume,
		// never credit the same bytes twice or trust a stale prefix.
		err = verifyMoveContents(ctx, verify, nil, sum, buffer, func(n int64) {
			if n > high {
				verified(n - high)
				high = n
			}
		})
		if err == errTransferPaused && pinned == nil {
			var e error
			if pinned, e = verify.Stat(); e != nil {
				return e
			}
		}
		return err
	})
	if e != nil {
		return e
	}
	if len(streams) != 0 {
		if e = copyNamedStreams(ctx, inPath, out, it, streams, buffer); e != nil {
			return e
		}
	}
	if e = os.Chmod(out, it.info.Mode().Perm()); e != nil {
		return e
	}
	if e = os.Chtimes(out, time.Now(), it.info.ModTime()); e != nil {
		return e
	}

	return nil
}
