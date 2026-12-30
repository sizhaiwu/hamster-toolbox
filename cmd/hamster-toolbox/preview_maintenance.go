package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

type previewCacheStats struct {
	memory, disk, generated atomic.Uint64
}

// Guarded by diskCacheMu. Recheck the drive periodically, and debit our
// own writes between checks so a burst of previews cannot exhaust it.
type previewMaintenance struct {
	dir                        string
	available                  uint64
	nextSpaceCheck, nextExpiry time.Time
	retention                  int
	journalFullUntil           time.Time
}

const previewSpaceReserve = 512 << 20

func (m *previewMaintenance) canWrite(dir string, size int) bool {
	now := time.Now()
	if m.dir != dir || now.After(m.nextSpaceCheck) {
		m.dir = dir
		m.nextSpaceCheck = now.Add(3 * time.Second)
		m.available = ^uint64(0)
		if usage := transferDiskUsage(dir); usage != nil {
			m.available = usage.Free
		}
	}
	if m.available < previewSpaceReserve+uint64(size) {
		return false
	}
	m.available -= uint64(size)
	return true
}

func (b *fileBrowser) previewIndexes() []*diskPreviewIndex {
	return []*diskPreviewIndex{&b.diskThumbIndex, &b.diskSheetIndex, &b.diskMetaIndex}
}

func (idx *diskPreviewIndex) remove(name string) bool {
	entry, ok := idx.items[name]
	if !ok {
		return false
	}
	if err := os.Remove(filepath.Join(idx.dir, name)); err != nil && !os.IsNotExist(err) {
		return false
	}
	delete(idx.items, name)
	idx.bytes -= entry.Size
	return true
}

// Use last disk use, never the source's modification date.
func (b *fileBrowser) expirePreviews(dir string, days int) {
	m := &b.cacheMaintenance
	now := time.Now()
	if days == m.retention && now.Before(m.nextExpiry) {
		return
	}
	m.retention = days
	m.nextExpiry = now.Add(12 * time.Hour)
	if days <= 0 {
		return
	}
	cutoff := now.AddDate(0, 0, -days)
	changed := false
	for _, idx := range b.previewIndexes() {
		for name, item := range idx.items {
			if item.At.Before(cutoff) && idx.remove(name) {
				changed = true
			}
		}
	}
	if changed {
		b.compactPreviewSources(dir, "-")
	}
}

// Keep the source index in the private application data directory, even
// when the user selects a shared cache folder. File names are hashed.
type previewSource struct {
	Name string
	Dir  string
	File string
}

func cacheSource(key string) string {
	path, _, ok := strings.Cut(key, "\x00")
	if !ok || !filepath.IsAbs(path) {
		return ""
	}
	return path
}
func sourceHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:16])
}
func (b *fileBrowser) sourceJournal(dir string) string {
	return filepath.Join(b.dataDir, "preview-sources-"+sourceHash(dir)+".jsonl")
}

const maxSourceJournal = 12 << 20

func (b *fileBrowser) indexPreviewSource(dir, name, source string) {
	if source == "" || !filepath.IsAbs(source) || time.Now().Before(b.cacheMaintenance.journalFullUntil) || networkSizePath(source) {
		return
	}
	rec := previewSource{name, filepath.Dir(source), sourceHash(filepath.Base(source))}
	path := b.sourceJournal(dir)
	st, err := os.Lstat(path)
	if err == nil {
		if !st.Mode().IsRegular() {
			return
		}
		if st.Size() >= maxSourceJournal {
			b.compactPreviewSources(dir, "-")
			if st, err = os.Lstat(path); err == nil && st.Size() >= maxSourceJournal {
				b.cacheMaintenance.journalFullUntil = time.Now().Add(time.Hour)
				return
			}
		}
	} else if !os.IsNotExist(err) {
		return
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return
	}
	_ = json.NewEncoder(f).Encode(rec)
	_ = f.Close()
}

func (b *fileBrowser) readPreviewSources(dir string) map[string]previewSource {
	path := b.sourceJournal(dir)
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	scan := bufio.NewScanner(io.LimitReader(f, maxSourceJournal+65536))
	out := make(map[string]previewSource)
	for scan.Scan() {
		var rec previewSource
		if json.Unmarshal(scan.Bytes(), &rec) == nil && filepath.IsAbs(rec.Dir) && len(rec.File) == 32 {
			out[rec.Name] = rec
		}
	}
	return out
}

// Compact only after eviction, explicit cleanup or a full journal. Always
// derive deletion targets from the validated cache index, never this log.
func (b *fileBrowser) compactPreviewSources(dir, cleared string) {
	b.cacheMaintenance.journalFullUntil = time.Time{}
	path := b.sourceJournal(dir)
	if cleared == "" {
		_ = os.Remove(path)
		return
	}
	items := b.readPreviewSources(dir)
	if len(items) == 0 {
		return
	}
	f, err := os.CreateTemp(b.dataDir, ".preview-index-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	buf := bufio.NewWriter(f)
	encoder := json.NewEncoder(buf)
	for name, rec := range items {
		if strings.HasSuffix(name, cleared) {
			continue
		}
		if b.diskThumbIndex.dir == dir && !b.hasPreview(name) {
			continue
		}
		if err = encoder.Encode(rec); err != nil {
			break
		}
	}
	if err == nil {
		err = buf.Flush()
	}
	if e := f.Close(); e == nil && err == nil {
		_ = os.Rename(f.Name(), path)
	}
}

func (b *fileBrowser) hasPreview(name string) bool {
	for _, idx := range b.previewIndexes() {
		if _, ok := idx.items[name]; ok {
			return true
		}
	}
	return false
}

// Enumerate each source folder once without holding the disk cache lock.
// An unavailable folder or disconnected drive is not evidence of deletion.
func (b *fileBrowser) pruneMissingPreviews(ctx context.Context) (int, error) {
	b.diskCacheMu.Lock()
	dir, err := b.thumbnailCacheDirectory()
	if err == nil {
		err = b.loadDiskIndexes(dir, false)
	}
	if err != nil {
		b.diskCacheMu.Unlock()
		return 0, err
	}
	generation := b.mediaState().thumbnailSettings.generation.Load()
	items := b.readPreviewSources(dir)
	groups := map[string][]previewSource{}
	for name, rec := range items {
		if b.hasPreview(name) {
			groups[rec.Dir] = append(groups[rec.Dir], rec)
		}
	}
	b.diskCacheMu.Unlock()
	var stale []string
	for parent, records := range groups {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if networkSizePath(parent) {
			continue
		}
		f, err := os.Open(parent)
		if err != nil {
			continue
		}
		// Check only the names we track. Keep peak memory bounded in large
		// folders, and skip this folder entirely on partial read failures.
		missing := make(map[string]bool, len(records))
		for _, rec := range records {
			missing[rec.File] = true
		}
		for len(missing) > 0 && ctx.Err() == nil {
			var names []string
			names, err = f.Readdirnames(512)
			for _, name := range names {
				delete(missing, sourceHash(name))
			}
			if err != nil {
				break
			}
		}
		f.Close()
		if err != io.EOF {
			continue
		}
		for _, rec := range records {
			if missing[rec.File] {
				stale = append(stale, rec.Name)
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	if current, err := b.thumbnailCacheDirectory(); err != nil || current != dir || generation != b.mediaState().thumbnailSettings.generation.Load() {
		return 0, fmt.Errorf("缓存位置已变化，请刷新后重试")
	}
	removed := 0
	for _, name := range stale {
		for _, idx := range b.previewIndexes() {
			if idx.remove(name) {
				removed++
				break
			}
		}
	}
	b.compactPreviewSources(dir, "-")
	return removed, nil
}
