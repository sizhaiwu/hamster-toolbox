package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type searchProgress struct {
	resultTotal                        int
	Indexed                            int
	Scanned, Matched, Similar, Skipped int
	Preview                            []string
}

func (q fileQuery) readsFiles() bool {
	return len(q.content) > 0 || q.width != nil || q.height != nil || q.duration != nil || q.archive == "encrypted" || q.folderSize != nil || q.total != nil || q.count != nil
}
func (q fileQuery) matchesTags(tags []string) bool {
	for _, group := range q.tags {
		found := false
		for _, tag := range strings.Split(group, ",") {
			if slices.Contains(tags, tag) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}
func (b *fileBrowser) searchDetails(ctx context.Context, q fileQuery, e *browserEntry, req browserListRequest, totals map[string]toolbox.DirectorySizeSample) bool {
	if !q.readsFiles() {
		return true
	}
	if len(q.content) > 0 && e.Kind != "text" && e.Kind != "pdf" && !strings.Contains(" .docx .xlsx .pptx .odt ", " "+strings.ToLower(filepath.Ext(e.Name))+" ") {
		return false
	}
	f, err := toolbox.BrowseOpen(e.Path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() != e.Dir {
		return false
	}
	if q.count != nil {
		count := readBrowserCount(ctx, f, nil, req, false)
		if count == nil || !q.count(float64(count.Directories+count.Files)) {
			return false
		}
		e.SortMetadata = &browserSortMetadata{Count: count}
	}
	if q.folderSize != nil || q.total != nil {
		sample, known := totals[e.Path]
		sum := sample.Total
		if !known {
			var found map[string]toolbox.DirectorySizeSample
			sum, found, err = toolbox.LocalDirectorySizes(ctx, e.Path, true)
			for path, d := range found {
				totals[path] = d
			}
		}
		if err != nil || !sum.Complete || q.folderSize != nil && !q.folderSize(float64(sum.Size)) || q.total != nil && !q.total(float64(sum.Files)) {
			return false
		}
		e.FolderSize = &listingFolderSize{DirectorySize: sum}
	}
	if q.archive == "encrypted" && !toolbox.BrowserArchiveEncrypted(ctx, f, st.Size()) {
		return false
	}
	if len(q.content) > 0 {
		text := strings.ToLower(toolbox.BrowserSearchText(ctx, f, st.Size()))
		for _, needle := range q.content {
			if !strings.Contains(text, needle) {
				return false
			}
		}
	}
	if q.width != nil || q.height != nil || q.duration != nil {
		var w, h int
		var duration float64
		if e.Kind == "image" {
			w, h, _, err = toolbox.BrowserImageDimensions(ctx, b.imageThumbnailProgram(), f)
		} else {
			var m toolbox.BrowserMediaInfo
			m, err = b.probeBrowserMedia(ctx, f, st)
			w, h = m.Width, m.Height
			duration = m.Duration
			if q.duration != nil && (m.Duration <= 0 || !q.duration(m.Duration)) {
				return false
			}
		}
		if err != nil || q.width != nil && !q.width(float64(w)) || q.height != nil && !q.height(float64(h)) {
			return false
		}
		e.SortMetadata = &browserSortMetadata{Width: w, Height: h}
		if (req.Sort == "duration" || req.Sort == "bitrate") && duration > 0 && st.Size() == e.Size && st.ModTime().Equal(e.Modified) {
			e.SortMetadata.Duration = duration
			e.SortMetadata.Bitrate = float64(st.Size()) * 8 / duration
		}
	}
	return true
}

func (b *fileBrowser) findFiles(ctx context.Context, path string, req browserListRequest, progress *searchProgress, emit func()) ([]browserEntry, error) {
	q, err := parseFileQuery(req.Search)
	if err != nil {
		return nil, err
	}
	global := path == ""
	if q.readsFiles() && (global || networkSizePath(path)) {
		return nil, errors.New("请在本机文件夹内搜索正文、媒体、压缩包加密状态或文件夹统计")
	}
	s := &b.search
	s.load(b.dataDir)
	s.mu.Lock()
	roots, excluded := s.config.Roots, s.config.Exclude
	tags := map[string][]string{}
	visits := map[string]int{}
	if len(q.tags) > 0 {
		for k, v := range s.config.Tags {
			tags[k] = v
		}
	}
	if s.config.Rank {
		for k, v := range s.config.Visits {
			visits[k] = v
		}
	}
	s.mu.Unlock()
	configuredRoots := roots
	hasIndex := len(roots) > 0
	if !global {
		f, e := toolbox.BrowseOpen(path)
		if e != nil {
			return nil, e
		}
		st, e := f.Stat()
		f.Close()
		if e != nil || !st.IsDir() {
			return nil, errors.New("不是可读取的目录")
		}
		roots = []string{filepath.Clean(path)}
		excluded = nil
	} else if len(roots) == 0 {
		for _, root := range explorerSystemDrives() {
			if !networkSizePath(root) {
				roots = append(roots, root)
			}
		}
	}
	foldersOnly := req.DirectoriesOnly || q.onlyDirs || len(q.types) == 1 && q.types[0] == "folder" || q.count != nil || q.total != nil || q.folderSize != nil
	pathTerm := slices.ContainsFunc(q.terms, func(term string) bool { return strings.ContainsAny(term, "/\\") })
	totals := make(map[string]toolbox.DirectorySizeSample)
	matches := newSearchMatches(req)
	similar := matches
	seen := map[string]bool{}
	type visit struct {
		path  string
		depth int
	}
	var queue []visit
	for _, root := range roots {
		queue = append(queue, visit{root, 0})
	}
	scoped := !global && req.Recursive && !networkSizePath(path) && !q.readsFiles()
	prefetch := scoped && !req.Force && req.Stream && (!hasIndex || !searchUnder(path, configuredRoots))
	var next *searchRead
	defer func() { s.releaseRead(next) }()
	// Keep the first preview quick, but avoid repainting the same results
	// eight times per second while a long search is still walking the disk.
	last := time.Now()
	interval := 120 * time.Millisecond
	report := func() {
		if time.Since(last) >= interval {
			emit()
			last = time.Now()
			interval = 400 * time.Millisecond
		}
	}
	for len(queue) > 0 {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if emit != nil {
			report()
		}
		cur := queue[0]
		queue[0] = visit{}
		queue = queue[1:]
		dir := cur.path
		if cur.depth > 128 || seen[dir] || global && skipIndexPath(dir, s.dir, excluded) {
			continue
		}
		seen[dir] = true
		var snapshot *searchDir
		var listed map[string]os.FileInfo
		var e error
		if !global && !req.Recursive && !networkSizePath(dir) {
			// Reuse native enumeration IDs for action refs, just like a normal
			// listing. Never retain these identifiers in a search cache.
			listed = make(map[string]os.FileInfo)
			snapshot, e = readSearchDir(ctx, dir, nil, searchReadOptions{foldersOnly: foldersOnly, listed: listed})
		} else {
			if prefetch {
				if next != nil && next.key.path != dir {
					s.releaseRead(next)
					next = nil
				}
				if next == nil {
					next = s.startRead(dir, foldersOnly)
				}
			}
			current := next
			next = nil
			if prefetch && len(queue) > 0 && queue[0].depth <= 128 && !seen[queue[0].path] {
				next = s.startRead(queue[0].path, foldersOnly)
			}
			if current != nil {
				snapshot, e = s.awaitRead(ctx, current)
			} else {
				snapshot, e = s.get(ctx, dir, req.Force, global && hasIndex, foldersOnly, scoped)
			}
		}
		if e != nil {
			if !global && cur.depth == 0 {
				return nil, e
			}
			progress.Skipped++
			continue
		}
		if hasIndex {
			s.mu.Lock()
			if snapshot == s.indexed[dir] {
				progress.Indexed += len(snapshot.Entries)
			}
			s.mu.Unlock()
		}
		progress.Scanned += snapshot.omittedFiles
		for _, node := range snapshot.Entries {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if emit != nil && (q.readsFiles() || progress.Scanned%256 == 0) {
				report()
			}
			progress.Scanned++
			if req.HideHidden && (node.Hidden || !req.ShowDotfiles && strings.HasPrefix(node.Name, ".")) || req.HideSystem && node.System {
				continue
			}
			if foldersOnly && !node.Dir {
				continue
			}
			child := ""
			if node.Dir || pathTerm || len(q.tags) > 0 {
				child = filepath.Join(dir, node.Name)
			}
			if global && node.Dir && skipIndexPath(child, s.dir, excluded) {
				continue
			}
			if node.Dir && (global || req.Recursive) {
				queue = append(queue, visit{child, cur.depth + 1})
			}
			item := browserEntry{Name: node.Name, Path: child, Dir: node.Dir, Size: node.Size, Modified: time.Unix(0, node.Time)}
			if len(q.types) > 0 || q.readsFiles() {
				item.Kind = browserKind(item.Name)
			}
			if !q.basic(item) || len(q.tags) > 0 && !q.matchesTags(tags[child]) {
				continue
			}
			score, fuzzy := q.score(item)
			if score < 0 {
				continue
			}
			if child == "" {
				child = filepath.Join(dir, node.Name)
				item.Path = child
			}
			item.listed = listed[node.Name]
			if item.Kind == "" {
				item.Kind = browserKind(item.Name)
			}
			if !b.searchDetails(ctx, q, &item, req, totals) {
				continue
			}
			item.searchScore = score + min(visits[child], 8)
			if fuzzy {
				item.searchScore -= 100000
				if q.similar {
					matches.add(item)
				} else if progress.Matched == 0 {
					similar.add(item)
				}
				progress.Similar++
				continue
			}
			matches.add(item)
			similar.items = nil
			progress.Matched++
			if len(progress.Preview) < 40 {
				progress.Preview = append(progress.Preview, child)
			}
		}
	}
	hits := matches.items
	progress.resultTotal = progress.Matched
	if q.similar || progress.Matched == 0 {
		progress.resultTotal += progress.Similar
	}
	if !q.similar && progress.Matched == 0 {
		hits = similar.items
	}
	if meta := browserMetadataSort(req.Sort); meta != "" {
		program := ""
		if meta == "image-size" {
			program = b.imageThumbnailProgram()
		}
		for i := range hits {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			hits[i].SortMetadata = b.searchSortMetadata(ctx, &hits[i], req, meta, program)
		}
	}
	if hits == nil {
		hits = []browserEntry{}
	}
	return hits, ctx.Err()
}

// Prefer the sample that actually satisfied the filter. Only a complete
// value for this sort key may be marked known (e.g. count on directories).
func (b *fileBrowser) searchSortMetadata(ctx context.Context, hit *browserEntry, req browserListRequest, meta, program string) *browserSortMetadata {
	detail := hit.SortMetadata
	switch meta {
	case "count":
		if !hit.Dir {
			return nil
		}
		if detail != nil && detail.Count != nil {
			return detail
		}
		f, err := toolbox.BrowseOpen(hit.Path)
		if err != nil {
			return nil
		}
		defer f.Close()
		if count := readBrowserCount(ctx, f, nil, req, false); count != nil {
			return &browserSortMetadata{Count: count}
		}
		return nil
	case "image-size":
		if hit.Dir || hit.Kind != "image" {
			return nil
		}
		if detail != nil && detail.Width > 0 && detail.Height > 0 && detail.Width <= 1<<24 && detail.Height <= 1<<24 {
			return detail
		}
	}
	if st, err := os.Lstat(hit.Path); err == nil {
		return b.listingSortMetadata(ctx, meta, hit.Path, hit.Kind, program, st)
	}
	return nil
}

func (b *fileBrowser) runSearch(w http.ResponseWriter, r *http.Request, p string, req browserListRequest, progress *searchProgress) ([]browserEntry, error) {
	var emit func()
	if req.Stream {
		w.Header().Set("Content-Type", "application/x-ndjson")
		encoder := json.NewEncoder(w)
		sent := 0
		emit = func() {
			update := *progress
			update.Preview = progress.Preview[sent:]
			_ = encoder.Encode(map[string]any{"Progress": update, "PreviewOffset": sent})
			sent = len(progress.Preview)
			_ = http.NewResponseController(w).Flush()
		}
	}
	return b.findFiles(r.Context(), p, req, progress, emit)
}
