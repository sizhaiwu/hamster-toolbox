package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type diskThumbnailEntry struct {
	Size int64
	At   time.Time
}

func (b *fileBrowser) loadThumbnailIndex(dir string) {
	if b.diskThumbIndex != nil {
		return
	}
	b.diskThumbIndex = map[string]diskThumbnailEntry{}
	b.diskThumbBytes = 0
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if len(entry.Name()) != 68 || !strings.HasSuffix(entry.Name(), ".jpg") {
			continue
		}
		st, err := entry.Info()
		if err != nil || !st.Mode().IsRegular() {
			continue
		}
		b.diskThumbIndex[entry.Name()] = diskThumbnailEntry{st.Size(), st.ModTime()}
		b.diskThumbBytes += st.Size()
	}
}
func (b *fileBrowser) trimThumbnailIndex(dir string, limit int64) {
	for b.diskThumbBytes > limit || len(b.diskThumbIndex) > 10000 {
		var oldest string
		var at time.Time
		for name, entry := range b.diskThumbIndex {
			if oldest == "" || entry.At.Before(at) {
				oldest, at = name, entry.At
			}
		}
		if oldest == "" {
			break
		}
		entry := b.diskThumbIndex[oldest]
		if err := os.Remove(filepath.Join(dir, oldest)); err != nil && !os.IsNotExist(err) {
			break
		}
		delete(b.diskThumbIndex, oldest)
		b.diskThumbBytes -= entry.Size
	}
}

type browserThumbnailConfig struct {
	limit                 int64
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
		return browserThumbnailConfig{limit: 256 << 20}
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
	c := browserThumbnailConfig{limit: 256 << 20}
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
	dir := filepath.Join(b.dataDir, "thumbnails")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	st, err := os.Lstat(dir)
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
	if b.thumbnailConfig().limit == 0 {
		return nil, false
	}
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	dir, err := b.thumbnailCacheDirectory()
	if err != nil {
		return nil, false
	}
	path := filepath.Join(dir, diskThumbnailName(key))
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() || st.Size() > 2<<20 {
		return nil, false
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) < 3 || data[0] != 0xff || data[1] != 0xd8 {
		return nil, false
	}
	now := time.Now()
	if now.Sub(st.ModTime()) > 5*time.Minute {
		os.Chtimes(path, now, now)
	}
	b.loadThumbnailIndex(dir)
	name := diskThumbnailName(key)
	b.diskThumbIndex[name] = diskThumbnailEntry{st.Size(), now}
	return data, true
}
func (b *fileBrowser) storeDiskThumbnail(key string, data []byte) {
	b.writeDiskThumbnail(key, data, b.mediaState().thumbnailSettings.generation.Load())
}
func (b *fileBrowser) writeDiskThumbnail(key string, data []byte, generation uint64) {
	limit := b.thumbnailConfig().limit
	if limit == 0 || len(data) > 2<<20 || int64(len(data)) > limit {
		return
	}
	settings := &b.mediaState().thumbnailSettings
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	if settings.generation.Load() != generation {
		return
	}
	dir, err := b.thumbnailCacheDirectory()
	if err != nil {
		return
	}
	b.loadThumbnailIndex(dir)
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
	if err = os.Rename(f.Name(), filepath.Join(dir, diskThumbnailName(key))); err != nil {
		return
	}
	name := diskThumbnailName(key)
	if previous, ok := b.diskThumbIndex[name]; ok {
		b.diskThumbBytes -= previous.Size
	}
	b.diskThumbIndex[name] = diskThumbnailEntry{int64(len(data)), time.Now()}
	b.diskThumbBytes += int64(len(data))
	b.trimThumbnailIndex(dir, limit)
}
func (b *fileBrowser) clearDiskThumbnails() error {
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
	for _, entry := range entries {
		if len(entry.Name()) == 68 && strings.HasSuffix(entry.Name(), ".jpg") {
			if err = os.Remove(filepath.Join(dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	b.diskThumbIndex = nil
	b.diskThumbBytes = 0
	state.thumbnails.clear()
	return nil
}
