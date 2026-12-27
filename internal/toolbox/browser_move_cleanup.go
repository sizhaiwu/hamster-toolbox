package toolbox

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

// Captured during the verified copy, before either the copy or merge is
// published. A replacement with the same size and timestamp is not sufficient.
type moveProof struct {
	targetID fileIdentity
	sum      [sha256.Size]byte
	streams  map[string][sha256.Size]byte
}

// The original walk is the entire deletion allowance. Never discover more
// files to delete after publication. Reverse walk order leaves parents until
// last, when the OS can check that they really are empty.
func cleanupMovedSource(ctx context.Context, src, dst string, snapshots []copySnapshot) error {
	if len(snapshots) == 0 || snapshots[0].rel != "." {
		return errors.New("源目录已变化")
	}
	var total, largest int64
	for _, item := range snapshots {
		units := cleanupUnits(item)
		total += units
		largest = max(largest, units-1)
	}
	buf := make([]byte, min(128*1024, max(2, largest)))
	var done int64
	reportTransferPhase(ctx, "cleanup", 0, total)
	for i := len(snapshots) - 1; i >= 0; i-- {
		item := snapshots[i]
		if !filepath.IsLocal(item.rel) {
			return errors.New("文件路径已变化，请刷新")
		}
		in, out := filepath.Join(src, item.rel), filepath.Join(dst, item.rel)
		if err := removeMovedEntryAt(ctx, in, out, item, buf, done, total); err != nil {
			if moveReport(ctx) != nil {
				if item.info != nil && item.info.IsDir() {
					recordMovePending(ctx, in, out)
				}
				for _, pending := range snapshots[:i+1] {
					if pending.info != nil && !pending.info.IsDir() && filepath.IsLocal(pending.rel) {
						recordMovePending(ctx, filepath.Join(src, pending.rel), filepath.Join(dst, pending.rel))
					}
				}
			}
			return err
		}
		if item.info.IsDir() {
			recordMoveCleanup(ctx, BrowserTransferChange{Target: in, RemovedDir: true})
		} else {
			recordMoveCleanup(ctx, BrowserTransferChange{Source: in, Target: out})
		}
		done += cleanupUnits(item)
		reportTransferPhase(ctx, "cleanup", done, total)
	}
	return nil
}

// One unit per entry for removal, even for empty files and directories.
func cleanupUnits(item copySnapshot) int64 {
	if item.info != nil && !item.info.IsDir() {
		return 2*item.info.Size() + 1
	}
	return 1
}

// Merges publish each item independently.
func removeMovedEntry(ctx context.Context, in, out string, item copySnapshot, buf []byte) error {
	total := cleanupUnits(item)
	reportTransferPhase(ctx, "cleanup", 0, total)
	if err := removeMovedEntryAt(ctx, in, out, item, buf, 0, total); err != nil {
		return err
	}
	reportTransferPhase(ctx, "cleanup", total, total)
	return nil
}

func removeMovedEntryAt(ctx context.Context, in, out string, item copySnapshot, buf []byte, done, total int64) error {
	var high int64
	err := transferStep(ctx, func() error {
		return removePinnedEntry(ctx, in, out, item, buf, func(n int64) {
			if n > high {
				high = n
				reportTransferPhase(ctx, "cleanup", done+2*n, total)
			}
		})
	})
	if err != nil {
		// A failed comparison or unreadable target is a hard stop. Only
		// source open/removal errors below can be classified as blocked.
		recordMoveFailure(ctx, in, "verify", item.info != nil && item.info.IsDir())
	}
	return err
}

func removePinnedEntry(ctx context.Context, in, out string, item copySnapshot, buf []byte, checked func(int64)) error {
	if item.proof == nil || item.info == nil {
		return errors.New("文件已变化，请刷新后重新选择")
	}
	in, err := safePath(in)
	if err != nil {
		return err
	}
	out, err = safePath(out)
	if err != nil {
		return err
	}
	dir := item.info.IsDir()
	target, err := openMoveItem(out, item.proof.targetID, dir, false)
	if err != nil {
		return err
	}
	defer target.Close()
	source, err := openMoveItem(in, item.identity, dir, true)
	if err != nil {
		recordMoveFailure(ctx, in, "cleanup", dir)
		return err
	}
	defer source.Close()

	// Keep both objects open through removal. Removing children changes the
	// parent timestamp, so only files are checked against the original times.
	if !dir {
		for _, f := range []*os.File{target, source} {
			st, err := f.Stat()
			if err != nil {
				return err
			}
			if !st.Mode().IsRegular() || st.Size() != item.info.Size() || (f == source && !st.ModTime().Equal(item.info.ModTime())) {
				return errors.New("文件已变化，请刷新后重新选择")
			}
		}
		if err := verifyMoveContents(ctx, source, target, item.proof.sum, buf, checked); err != nil {
			return err
		}
	}
	closeStreams, err := verifyMoveStreams(ctx, source, target, item)
	if err != nil {
		return err
	}
	if closeStreams != nil {
		defer closeStreams()
	}
	if err := transferInterrupt(ctx); err != nil {
		return err
	}
	err = removeMoveItem(ctx, source, target, dir)
	// A wrapped restoration error (e.g. an isolated Unix source that
	// could not be put back) must keep its full diagnostic and stop.
	switch err.(type) {
	case syscall.Errno, *os.PathError:
		recordMoveFailure(ctx, in, "cleanup", dir)
	}
	return err
}

// Before publication hash the staged copy. During cleanup additionally compare
// both pinned files byte for byte, hashing their common content only once.
func verifyMoveContents(ctx context.Context, f, peer *os.File, want [sha256.Size]byte, buf []byte, checked func(int64)) error {
	var other []byte
	if peer != nil {
		if len(buf) < 2 {
			return io.ErrShortBuffer
		}
		buf, other = buf[:len(buf)/2], buf[len(buf)/2:]
	}
	h := sha256.New()
	var done int64
	for {
		if err := transferInterrupt(ctx); err != nil {
			return err
		}
		n, err := f.Read(buf)
		if n > 0 {
			if peer != nil {
				if _, e := io.ReadFull(peer, other[:n]); e != nil {
					return e
				}
				if !bytes.Equal(buf[:n], other[:n]) {
					return errors.New("复制内容校验失败，保留源文件")
				}
			}
			h.Write(buf[:n])
			done += int64(n)
			checked(done)
		}
		if err == io.EOF {
			if peer != nil {
				if n, e := peer.Read(other[:1]); n != 0 || e != io.EOF {
					return errors.New("复制内容校验失败，保留源文件")
				}
			}
			break
		}
		if err != nil {
			return err
		}
	}
	var got [sha256.Size]byte
	h.Sum(got[:0])
	if got != want {
		return errors.New("复制内容校验失败，保留源文件")
	}
	return nil
}
