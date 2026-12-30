package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The selected directory is a parent, never a cache itself. Do not adopt a
// pre-existing folder with user files, or follow links during cache clearing.
func customCacheDirectory(root string, create bool) (string, error) {
	if !filepath.IsAbs(root) {
		return "", errors.New("请选择已有的绝对目录")
	}
	dir := filepath.Join(root, "HamsterToolbox-Cache")
	const signature = "hamster-toolbox thumbnails v1\n"
	marker := filepath.Join(dir, ".hamster-cache")
	if create {
		if err := os.Mkdir(dir, 0700); err == nil {
			f, err := os.OpenFile(marker, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return "", err
			}
			_, err = f.WriteString(signature)
			closeErr := f.Close()
			if err != nil {
				return "", err
			}
			if closeErr != nil {
				return "", closeErr
			}
		} else if !os.IsExist(err) {
			return "", err
		}
	}
	st, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return "", os.ErrPermission
	}
	st, err = os.Lstat(marker)
	if err != nil || !st.Mode().IsRegular() || st.Size() != int64(len(signature)) {
		return "", errors.New("缓存目录已被占用，请选择其他位置")
	}
	buf, err := os.ReadFile(marker)
	if err != nil || string(buf) != signature {
		return "", errors.New("缓存目录已被占用，请选择其他位置")
	}
	if create {
		test, err := os.CreateTemp(dir, ".write-test-*")
		if err != nil {
			return "", err
		}
		_ = test.Close()
		if err = os.Remove(test.Name()); err != nil {
			return "", err
		}
	}
	return dir, nil
}

type mediaCacheUsage struct {
	Kind         string
	Count        int
	Bytes, Limit int64
}

func (c *browserMediaCache[T]) usage(kind string) mediaCacheUsage {
	c.mu.Lock()
	defer c.mu.Unlock()
	if kind == "metadata" {
		return mediaCacheUsage{Kind: kind, Count: len(c.items), Bytes: -1}
	}
	return mediaCacheUsage{kind, len(c.items), int64(c.bytes), int64(c.limit)}
}
func (c *browserMediaCache[T]) resize(limit int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.limit = limit
	c.trimLocked(c.count, limit)
}
func (c *browserMediaCache[T]) revision() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.generation
}
func (c *browserMediaCache[T]) store(revision uint64, key string, value T, size int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if revision == c.generation {
		c.putLocked(key, value, size)
	}
}

func (b *fileBrowser) trimDiskCache() {
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	cfg := b.thumbnailConfig()
	dir, err := b.resolvePreviewDir(cfg.root)
	if err != nil {
		return
	}
	if b.loadDiskIndexes(dir, false) != nil {
		return
	}
	b.expirePreviews(dir, cfg.retentionDays)
	for _, suffix := range []string{thumbSuffix, sheetSuffix, metaSuffix} {
		idx, limit := b.diskIndex(cfg, suffix)
		if limit > 0 {
			idx.trim(limit)
		}
	}
}

func (b *fileBrowser) cacheInfo() map[string]any {
	return b.previewCacheInfo(false)
}
func (b *fileBrowser) previewCacheInfo(refresh bool) map[string]any {
	b.diskCacheMu.Lock()
	cfg := b.thumbnailConfig()
	dir, err := b.resolvePreviewDir(cfg.root)
	disk := mediaCacheUsage{Kind: "disk", Limit: cfg.limit}
	sheets := mediaCacheUsage{Kind: "diskSheets", Limit: cfg.sheetLimit}
	meta := mediaCacheUsage{Kind: "diskMetadata", Limit: cfg.metaLimit}
	low := false
	if err == nil {
		err = b.loadDiskIndexes(dir, refresh)
	}
	if err == nil {
		b.expirePreviews(dir, cfg.retentionDays)
		low = !b.cacheMaintenance.canWrite(dir, 0)
		disk.Bytes, disk.Count = b.diskThumbIndex.bytes, len(b.diskThumbIndex.items)
		sheets.Bytes, sheets.Count = b.diskSheetIndex.bytes, len(b.diskSheetIndex.items)
		meta.Bytes, meta.Count = b.diskMetaIndex.bytes, len(b.diskMetaIndex.items)
	}
	b.diskCacheMu.Unlock()
	state := b.mediaState()
	state.sheets.resize(cfg.sheetMB << 20)
	result := map[string]any{"Root": cfg.root, "Directory": dir, "Disk": disk, "DiskSheets": sheets, "Memory": []mediaCacheUsage{
		state.thumbnails.usage("thumbnails"), state.sheets.usage("sheets"), state.hover.usage("hover"),
		state.images.usage("images"), state.hls.usage("segments"), state.info.usage("metadata"),
	}}
	result["DiskMetadata"] = meta
	result["LowSpace"] = low
	result["PreviewStats"] = map[string]uint64{"Memory": b.previewStats.memory.Load(), "Disk": b.previewStats.disk.Load(), "Generated": b.previewStats.generated.Load()}
	if err != nil {
		result["Error"] = err.Error()
	}
	return result
}

func (b *fileBrowser) clearCacheKind(kind string) error {
	state := b.mediaState()
	switch kind {
	case "":
		return b.clearDiskThumbnails() // previous clients
	case "disk":
		return b.clearPreviewFiles(thumbSuffix, false)
	case "diskSheets":
		return b.clearPreviewFiles(sheetSuffix, false)
	case "diskMetadata":
		return b.clearPreviewFiles(metaSuffix, false)
	case "thumbnails":
		state.thumbnails.clear()
	case "sheets":
		state.sheets.clear()
	case "hover":
		state.hover.clear()
	case "images":
		state.images.clear()
	case "segments":
		state.hls.clear()
	case "metadata":
		state.info.clear()
	case "memory", "all":
		if kind == "all" {
			if err := b.clearPreviewFiles("", false); err != nil {
				return err
			}
		}
		state.thumbnails.clear()
		state.sheets.clear()
		state.hover.clear()
		state.images.clear()
		state.hls.clear()
		state.info.clear()
	default:
		return errors.New("缓存类型无效")
	}
	return nil
}

func (s *server) setCacheLocation(root string) error {
	if root != "" {
		if !filepath.IsAbs(root) {
			return errors.New("请选择已有的绝对目录")
		}
		resolved, err := filepath.EvalSymlinks(root)
		if err != nil {
			return err
		}
		root = filepath.Clean(resolved)
		if _, err := customCacheDirectory(root, true); err != nil {
			return err
		}
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	p, err := s.loadPreferences()
	if err != nil {
		return err
	}
	b := s.browser
	b.diskCacheMu.Lock()
	defer b.diskCacheMu.Unlock()
	p.ThumbnailCacheRoot = root
	if err = s.writePreferences(p); err != nil {
		return err
	}
	b.mediaState().thumbnailSettings.generation.Add(1)
	b.diskThumbIndex, b.diskSheetIndex = diskPreviewIndex{}, diskPreviewIndex{}
	b.diskMetaIndex = diskPreviewIndex{}
	b.cacheMaintenance = previewMaintenance{}
	return nil
}

func (s *server) mediaCacheAPI(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind, Root string
		Refresh    bool
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil && !(err == io.EOF && r.URL.Path != "/api/cache-location") {
		fail(w, err)
		return
	}
	switch r.URL.Path {
	case "/api/cache-open", "/api/cache-prune":
		if !desktopLoopback(r) {
			http.Error(w, "请从本机工具箱打开设置", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/api/cache-open" {
			dir, err := s.browser.thumbnailCacheDirectory()
			if err == nil {
				err = s.browser.openDirectory(dir)
			}
			if err != nil {
				fail(w, err)
				return
			}
			send(w, map[string]bool{"OK": true})
		} else {
			n, err := s.browser.pruneMissingPreviews(r.Context())
			if err != nil {
				fail(w, err)
				return
			}
			send(w, map[string]int{"Removed": n})
		}
		return
	case "/api/cache-location":
		if !desktopLoopback(r) {
			http.Error(w, "请从本机工具箱打开设置", http.StatusForbidden)
			return
		}
		if err := s.setCacheLocation(strings.TrimSpace(req.Root)); err != nil {
			fail(w, err)
			return
		}
	case "/api/cache-clear":
		if err := s.browser.clearCacheKind(req.Kind); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
		return
	}
	info := s.browser.previewCacheInfo(req.Refresh)
	info["Local"] = desktopLoopback(r)
	send(w, info)
}
