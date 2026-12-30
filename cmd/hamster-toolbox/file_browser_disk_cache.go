package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type diskThumbnailEntry struct {
	Size int64
	At   time.Time
}

type diskPreviewIndex struct {
	dir   string
	items map[string]diskThumbnailEntry
	bytes int64
}

const (
	thumbSuffix = ".jpg"
	sheetSuffix = ".frames"
	metaSuffix  = ".media"
)

func validCacheAge(days int) bool { return days == 0 || days == 7 || days == 30 || days == 90 }
func diskMetaName(key string) string {
	sum := sha256.Sum256([]byte("media-v1\x00" + key))
	return hex.EncodeToString(sum[:]) + metaSuffix
}
func (b *fileBrowser) readDiskMetadata(key string) ([]byte, bool) {
	return b.readDiskPreview(diskMetaName(key), metaSuffix)
}
func (b *fileBrowser) writeDiskMetadata(key string, data []byte, generation uint64) {
	if len(data) <= 64<<10 {
		b.writePreviewForSource(diskMetaName(key), metaSuffix, data, generation, cacheSource(key))
	}
}

// All categories share one directory. Rebuild only on startup or explicit refresh.
func (b *fileBrowser) loadDiskIndexes(dir string, refresh bool) error {
	if !refresh && b.diskThumbIndex.dir == dir && b.diskSheetIndex.dir == dir {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	b.diskThumbIndex = diskPreviewIndex{dir: dir, items: make(map[string]diskThumbnailEntry)}
	b.diskSheetIndex = diskPreviewIndex{dir: dir, items: make(map[string]diskThumbnailEntry)}
	b.diskMetaIndex = diskPreviewIndex{dir: dir, items: make(map[string]diskThumbnailEntry)}
	for _, entry := range entries {
		idx := &b.diskThumbIndex
		if isDiskPreview(entry, metaSuffix) {
			idx = &b.diskMetaIndex
		} else if isDiskPreview(entry, sheetSuffix) {
			idx = &b.diskSheetIndex
		} else if !isDiskPreview(entry, thumbSuffix) {
			continue
		}
		st, err := entry.Info()
		if err == nil && st.Mode().IsRegular() {
			idx.record(entry.Name(), st.Size(), st.ModTime())
		}
	}
	return nil
}

func (idx *diskPreviewIndex) record(name string, size int64, at time.Time) {
	idx.bytes += size - idx.items[name].Size
	idx.items[name] = diskThumbnailEntry{size, at}
}

func isDiskPreview(entry os.DirEntry, suffix string) bool {
	name := entry.Name()
	if !entry.Type().IsRegular() || len(name) != 64+len(suffix) || !strings.HasSuffix(name, suffix) {
		return false
	}
	_, err := hex.DecodeString(name[:64])
	return err == nil
}

func (idx *diskPreviewIndex) trim(limit int64) {
	if idx.bytes <= limit && len(idx.items) <= 10000 {
		return
	}
	// Evict a small batch on overflow to avoid sorting thousands of keys per write.
	names := make([]string, 0, len(idx.items))
	for name := range idx.items {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool { return idx.items[names[i]].At.Before(idx.items[names[j]].At) })
	for _, oldest := range names {
		if idx.bytes <= limit && (len(idx.items) <= 1 || (idx.bytes <= limit-limit/50 && len(idx.items) <= 9800)) {
			break
		}
		if err := os.Remove(filepath.Join(idx.dir, oldest)); err != nil && !os.IsNotExist(err) {
			continue
		}
		idx.bytes -= idx.items[oldest].Size
		delete(idx.items, oldest)
	}
}

type browserThumbnailConfig struct {
	limit, sheetLimit     int64
	metaLimit             int64
	retentionDays         int
	root                  string
	sheetMB               int
	magick, ffmpeg, probe []string
}

type browserThumbnailSettings struct {
	mu         sync.Mutex
	info       os.FileInfo
	cache      browserThumbnailConfig
	generation atomic.Uint64
}

// Settings writes atomically replace settings.json. Check its revision rather
// than reading and parsing all workspace preferences per thumbnail. Keep only
// the relevant values and honor a disabled cache even on the very next write.
func (b *fileBrowser) thumbnailConfig() browserThumbnailConfig {
	config := &b.mediaState().thumbnailSettings
	config.mu.Lock()
	defer config.mu.Unlock()
	st, err := os.Stat(filepath.Join(b.dataDir, "settings.json"))
	if os.IsNotExist(err) {
		config.info = nil
		return browserThumbnailConfig{limit: 256 << 20, sheetLimit: 256 << 20, sheetMB: 16, metaLimit: 8 << 20}
	}
	if err != nil {
		return browserThumbnailConfig{}
	}
	if old := config.info; old != nil && old.Size() == st.Size() && old.ModTime().Equal(st.ModTime()) && os.SameFile(old, st) {
		return config.cache
	}
	p, err := (&server{dataDir: b.dataDir}).loadPreferences()
	if err != nil {
		return browserThumbnailConfig{}
	}
	c := browserThumbnailConfig{limit: 256 << 20, root: p.ThumbnailCacheRoot, sheetMB: 16}
	c.retentionDays = p.CacheRetentionDays
	if p.MetadataDiskMB != nil {
		c.metaLimit = int64(max(0, min(128, *p.MetadataDiskMB))) << 20
	}
	if p.SheetDiskMB != nil {
		c.sheetLimit = int64(max(0, min(4096, *p.SheetDiskMB))) << 20
	}
	if p.SheetCacheMB != nil {
		c.sheetMB = max(0, min(256, *p.SheetCacheMB))
	}
	if p.ThumbnailCacheMB != nil {
		c.limit = int64(max(0, min(4096, *p.ThumbnailCacheMB))) << 20
	}
	for _, key := range []string{"image", "pdf", "thumbnail"} {
		if path := p.Workspaces[key].Magick; path != "" {
			c.magick = append(c.magick, path)
		}
	}
	for _, key := range []string{"thumbnail", "video", "exif", "describe"} {
		if path := p.Workspaces[key].FFmpeg; key != "describe" && path != "" {
			c.ffmpeg = append(c.ffmpeg, path)
		}
		if path := p.Workspaces[key].FFprobe; path != "" {
			c.probe = append(c.probe, path)
		}
	}
	config.info, config.cache = st, c
	return c
}
func (b *fileBrowser) thumbnailCacheDirectory() (string, error) {
	return b.resolvePreviewDir(b.thumbnailConfig().root)
}
func (b *fileBrowser) resolvePreviewDir(root string) (string, error) {
	if root != "" {
		return customCacheDirectory(root, false)
	}
	dir := filepath.Join(b.dataDir, "thumbnails")
	st, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		if err = os.MkdirAll(dir, 0700); err != nil {
			return "", err
		}
		st, err = os.Lstat(dir)
	}
	if err != nil {
		return "", err
	}
	if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return "", os.ErrPermission
	}
	return dir, nil
}
func diskThumbnailName(key string) string {
	sum := sha256.Sum256([]byte("thumbnail-v1\x00" + key))
	return hex.EncodeToString(sum[:]) + ".jpg"
}
func (b *fileBrowser) diskThumbnail(key string) ([]byte, bool) {
	return b.readDiskPreview(diskThumbnailName(key), thumbSuffix)
}
func (b *fileBrowser) diskIndex(cfg browserThumbnailConfig, suffix string) (*diskPreviewIndex, int64) {
	if suffix == metaSuffix {
		return &b.diskMetaIndex, cfg.metaLimit
	}
	if suffix == sheetSuffix {
		return &b.diskSheetIndex, cfg.sheetLimit
	}
	return &b.diskThumbIndex, cfg.limit
}
func (b *fileBrowser) readDiskPreview(name, suffix string) ([]byte, bool) {
	data, _ := b.readPreviewCandidates([]string{name}, suffix)
	return data, len(data) > 0
}

// Compatible sheets share the same timing. Prefer the closest size and
// resolve the cache root just once, even on a miss. Atomic file replacement
// lets reads proceed during indexing, eviction and unrelated writes.
func (b *fileBrowser) readPreviewCandidates(names []string, suffix string) ([]byte, int) {
	cfg := b.thumbnailConfig()
	idx, limit := b.diskIndex(cfg, suffix)
	if limit == 0 {
		return nil, -1
	}
	dir, err := b.resolvePreviewDir(cfg.root)
	if err != nil {
		return nil, -1
	}
	for i, name := range names {
		path := filepath.Join(dir, name)
		st, err := os.Lstat(path)
		if err != nil || !st.Mode().IsRegular() || st.Size() > 2<<20 || (suffix == metaSuffix && st.Size() > 64<<10) {
			continue
		}
		if cfg.retentionDays > 0 && st.ModTime().Before(time.Now().AddDate(0, 0, -cfg.retentionDays)) {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil || len(data) < 3 {
			continue
		}
		if suffix == thumbSuffix && (data[0] != 0xff || data[1] != 0xd8) {
			continue
		}
		if suffix == sheetSuffix && !validSheet(data) {
			continue
		}
		now := time.Now()
		if b.diskCacheMu.TryLock() {
			if idx.dir == dir && idx.items != nil {
				if item, ok := idx.items[name]; ok && item.Size == st.Size() {
					idx.record(name, st.Size(), now)
				}
			}
			if now.Sub(st.ModTime()) > 5*time.Minute {
				_ = os.Chtimes(path, now, now)
			}
			b.diskCacheMu.Unlock()
		}
		return data, i
	}
	return nil, -1
}

func (b *fileBrowser) storeDiskThumbnail(key string, data []byte) {
	b.writeDiskThumbnail(key, data, b.mediaState().thumbnailSettings.generation.Load())
}
func (b *fileBrowser) writeDiskThumbnail(key string, data []byte, generation uint64) {
	b.writePreviewForSource(diskThumbnailName(key), thumbSuffix, data, generation, cacheSource(key))
}
func (b *fileBrowser) writeDiskPreview(name, suffix string, data []byte, generation uint64) {
	b.writePreviewForSource(name, suffix, data, generation, "")
}
func (b *fileBrowser) writePreviewForSource(name, suffix string, data []byte, generation uint64, source string) {
	settings := &b.mediaState().thumbnailSettings
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	cfg := b.thumbnailConfig()
	idx, limit := b.diskIndex(cfg, suffix)
	if limit == 0 || len(data) > 2<<20 || int64(len(data)) > limit || settings.generation.Load() != generation {
		return
	}
	dir, err := b.resolvePreviewDir(cfg.root)
	if err != nil || !b.cacheMaintenance.canWrite(dir, len(data)) || b.loadDiskIndexes(dir, false) != nil {
		return
	}
	b.expirePreviews(dir, cfg.retentionDays)
	f, err := os.CreateTemp(dir, ".thumb-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	ce := f.Close()
	if err != nil || ce != nil {
		return
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, name)); err != nil {
		return
	}
	idx.record(name, int64(len(data)), time.Now())
	idx.trim(limit)
	b.indexPreviewSource(dir, name, source)
}
func (b *fileBrowser) clearDiskThumbnails() error {
	return b.clearPreviewFiles(thumbSuffix, true)
}
func (b *fileBrowser) clearPreviewFiles(suffix string, clearMemory bool) error {
	state := b.mediaState()
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	state.thumbnailSettings.generation.Add(1)
	dir, err := b.thumbnailCacheDirectory()
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	b.diskThumbIndex, b.diskSheetIndex = diskPreviewIndex{}, diskPreviewIndex{}
	b.diskMetaIndex = diskPreviewIndex{}
	for _, entry := range entries {
		if (suffix == "" && (isDiskPreview(entry, thumbSuffix) || isDiskPreview(entry, sheetSuffix) || isDiskPreview(entry, metaSuffix))) || (suffix != "" && isDiskPreview(entry, suffix)) {
			if err = os.Remove(filepath.Join(dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	if clearMemory {
		state.thumbnails.clear()
	}
	b.compactPreviewSources(dir, suffix)
	return nil
}
