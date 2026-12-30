package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// A snapshot is immutable once published. Never persist handles, action
// tokens, document text or thumbnails. All actions still capture fresh refs.
type searchNode struct {
	Name                string
	Size, Time          int64
	Dir, Hidden, System bool
}
type searchDir struct {
	Path    string
	Stamp   int64
	Entries []searchNode
	// Directory-only projections are temporary and must never satisfy a file query.
	omittedFiles int
	cacheBytes   int
}
type savedQuery struct {
	Term  string `json:"term"`
	Scope string `json:"scope"`
	Path  string `json:"path"`
}
type searchConfig struct {
	Default        string
	Saved          []savedQuery
	Roots, Exclude []string
	Paused, Rank   bool
	Tags           map[string][]string
	Visits         map[string]int
}
type searchIndex struct {
	mu                       sync.Mutex
	once                     sync.Once
	dir                      string
	config                   searchConfig
	indexed                  map[string]*searchDir
	recent                   map[string]*searchDir
	expires                  time.Time
	recentTimer              *time.Timer
	recentBytes              int
	reads                    map[searchReadKey]*searchRead
	generation               uint64
	cancel                   context.CancelFunc
	pending                  *time.Timer
	building                 bool
	count, progress, skipped int
	last                     time.Time
	problem                  string
}

func searchOwner(r *http.Request, local bool) bool {
	return local && desktopLoopback(r) && r.Context().Value(serverOwnerKey{}) == nil
}
func (s *searchIndex) load(base string) {
	s.once.Do(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.dir = filepath.Join(base, "explorer-search")
		data, err := os.ReadFile(filepath.Join(s.dir, "settings.json"))
		if err != nil || json.Unmarshal(data, &s.config) != nil || len(s.config.Roots) == 0 {
			return
		}
		s.startLocked(false)
	})
}
func searchUnder(path string, roots []string) bool {
	for _, base := range roots {
		rel, err := filepath.Rel(base, path)
		if err == nil && filepath.IsLocal(rel) {
			return true
		}
	}
	return false
}
func skipIndexPath(dir, private string, exclude []string) bool {
	switch strings.ToLower(filepath.Base(dir)) {
	case "$recycle.bin", "system volume information", ".snapshot", "@eadir", "#recycle", ".ssh", ".aws", ".gnupg", "appdata", "node_modules", ".git":
		return true
	}
	return searchUnder(dir, exclude) || private != "" && searchUnder(dir, []string{private})
}

type searchReadOptions struct {
	foldersOnly bool
	listed      map[string]os.FileInfo
}

var nativeSearchRead func(context.Context, *os.File, *searchDir, bool) (bool, error)

func readSearchDir(ctx context.Context, path string, previous *searchDir, opts searchReadOptions) (*searchDir, error) {
	if previous != nil {
		if st, err := os.Lstat(path); err == nil && st.IsDir() && st.ModTime().UnixNano() == previous.Stamp && (browserOrdinaryEntry(st) || toolbox.BrowserReadableChild(path)) {
			return previous, nil
		}
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.IsDir() {
		return nil, errors.New("不是可读取的目录")
	}
	d := &searchDir{Path: path, Stamp: info.ModTime().UnixNano()}
	if opts.listed == nil && nativeSearchRead != nil && !networkSizePath(path) {
		if handled, err := nativeSearchRead(ctx, f, d, opts.foldersOnly); handled {
			if err != nil {
				return nil, err
			}
			d.cacheBytes += cap(d.Entries)*40 + len(path) + 192
			return d, nil
		}
	}
	alias := f.Name() != filepath.Clean(path)
	useIDs := opts.listed != nil && browserParentIDs(f, path)
	for {
		items, e := f.ReadDir(512)
		for _, item := range items {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if item.Type()&os.ModeSymlink != 0 || strings.HasPrefix(item.Name(), ".toolbox-") {
				continue
			}
			if opts.foldersOnly && !item.IsDir() {
				d.omittedFiles++
				continue
			}
			st, err := item.Info()
			if err != nil || !st.IsDir() && !st.Mode().IsRegular() || !browserOrdinaryEntry(st) && !toolbox.BrowserReadableChild(filepath.Join(path, item.Name())) {
				continue
			}
			// Bound the extra ID map even in a flat directory with millions of files.
			// Remaining visible hits use the normal per-path reference check.
			if useIDs && len(opts.listed) < 8192 && browserOrdinaryEntry(st) && toolbox.BrowserName(item.Name()) {
				info := st
				if alias {
					info = toolbox.ListedBrowserAlias(f, st)
				}
				opts.listed[item.Name()] = info
			}
			d.cacheBytes += len(item.Name())
			d.Entries = append(d.Entries, searchNode{item.Name(), st.Size(), st.ModTime().UnixNano(), st.IsDir(), browserHiddenAttribute(st), browserSystemAttribute(st)})
		}
		if e == io.EOF {
			d.cacheBytes += cap(d.Entries)*40 + len(path) + 192
			return d, nil
		}
		if e != nil {
			return nil, e
		}
	}
}
func (s *searchIndex) trimRecent() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if wait := time.Until(s.expires); wait > 0 {
		s.recentTimer.Reset(wait)
		return
	}
	s.recentTimer = nil
	s.recent = nil
	s.recentBytes = 0
}

func (s *searchIndex) get(ctx context.Context, dir string, force, useSnapshot, foldersOnly, scoped bool) (*searchDir, error) {
	s.mu.Lock()
	now := time.Now()
	if s.recent == nil || now.After(s.expires) {
		s.recent = make(map[string]*searchDir)
		s.expires = now.Add(30 * time.Second)
		if s.recentTimer == nil {
			s.recentTimer = time.AfterFunc(30*time.Second, s.trimRecent)
		}
		s.recentBytes = 0
	}
	// Keep the bounded prefix available across query changes during long scans.
	s.expires = now.Add(30 * time.Second)
	d := s.recent[dir]
	if d == nil || d.omittedFiles != 0 && !foldersOnly {
		d = s.indexed[dir]
		// Scoped searches use only a finished, fresh snapshot. Missing and
		// excluded directories still go through normal local enumeration.
		if scoped && d != nil && !s.config.Paused && !s.building && s.pending != nil && s.problem == "" && now.Sub(s.last) < 5*time.Minute {
			useSnapshot = true
		}
	}
	gen := s.generation
	s.mu.Unlock()
	if !force && useSnapshot && d != nil {
		return d, nil
	}
	if force {
		d = nil
	}
	old := d
	d, err := readSearchDir(ctx, dir, old, searchReadOptions{foldersOnly: foldersOnly})
	if err == nil && old != d {
		s.mu.Lock()
		if s.recent != nil && s.generation == gen {
			if existing := s.recent[dir]; existing != nil {
				s.recentBytes -= existing.cacheBytes
				delete(s.recent, dir)
			}
			if s.recentBytes+d.cacheBytes <= 12<<20 {
				s.recent[dir] = d
				s.recentBytes += d.cacheBytes
			}
			// Do not let a stale index shadow the refreshed directory after
			// the short-lived cache expires. The next index pass fills this hole.
			if force && s.indexed[dir] != nil && (!foldersOnly || d.Stamp != s.indexed[dir].Stamp) {
				s.count -= len(s.indexed[dir].Entries)
				delete(s.indexed, dir)
			}
		}
		s.mu.Unlock()
	}
	return d, err
}

// A local write dirties the corresponding directory even when the OS
// coalesces timestamps. Coalesce bursts of transfers into one refresh.
func (s *searchIndex) invalidate(paths []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.generation++
	s.expires = time.Time{}
	if len(s.config.Roots) == 0 {
		return
	}
	if len(paths) > 0 && !slices.ContainsFunc(paths, func(p string) bool {
		return searchUnder(p, s.config.Roots) || slices.ContainsFunc(s.config.Roots, func(root string) bool { return searchUnder(root, []string{p}) })
	}) {
		return
	}
	if s.building && s.cancel != nil {
		s.cancel()
		s.building = false
	}
	if len(paths) == 0 {
		s.indexed = nil
	}
	for _, p := range paths {
		p = filepath.Clean(p)
		delete(s.indexed, p)
		delete(s.indexed, filepath.Dir(p))
	}
	if s.config.Paused {
		return
	}
	if s.pending != nil {
		s.pending.Stop()
	}
	s.pending = time.AfterFunc(1500*time.Millisecond, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.startLocked(false)
	})
}
func (s *searchIndex) startLocked(force bool) {
	if s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
	if s.pending != nil {
		s.pending.Stop()
		s.pending = nil
	}
	s.building = false
	s.progress = 0
	s.problem = ""
	if len(s.config.Roots) == 0 || s.config.Paused {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.building = true
	roots, exclude := s.config.Roots, s.config.Exclude
	prior := make(map[string]*searchDir)
	if !force {
		for k, d := range s.indexed {
			prior[k] = d
		}
	}
	go s.build(ctx, roots, exclude, prior, force)
}
func (s *searchIndex) build(ctx context.Context, roots, exclude []string, prior map[string]*searchDir, force bool) {
	file := filepath.Join(s.dir, "names.jsonl")
	s.mu.Lock()
	first := s.last.IsZero()
	s.mu.Unlock()
	if len(prior) == 0 && !force && first {
		if f, e := os.Open(file); e == nil {
			dec := json.NewDecoder(bufio.NewReader(f))
			for ctx.Err() == nil {
				var d searchDir
				if dec.Decode(&d) != nil {
					break
				}
				if !searchUnder(d.Path, roots) || skipIndexPath(d.Path, s.dir, exclude) {
					continue
				}
				valid := true
				for _, n := range d.Entries {
					if n.Name == "." || n.Name == ".." || n.Name == "" || strings.ContainsAny(n.Name, "/\\:\x00") {
						valid = false
						break
					}
				}
				if valid {
					prior[d.Path] = &d
				}
			}
			f.Close()
		}
	}
	next := map[string]*searchDir{}
	count, skipped := 0, 0
	queue := append([]string(nil), roots...)
	for len(queue) > 0 {
		if ctx.Err() != nil {
			return
		}
		path := queue[0]
		queue = queue[1:]
		if next[path] != nil || skipIndexPath(path, s.dir, exclude) {
			continue
		}
		d, e := readSearchDir(ctx, path, prior[path], searchReadOptions{})
		if e != nil {
			skipped++
			continue
		}
		next[path] = d
		for _, n := range d.Entries {
			if n.Dir {
				queue = append(queue, filepath.Join(path, n.Name))
			}
		}
		count += len(d.Entries)
		if d != prior[path] && len(next)%8 == 0 {
			time.Sleep(8 * time.Millisecond)
		}
		s.mu.Lock()
		if ctx.Err() == nil {
			s.progress = count
		}
		s.mu.Unlock()
	}
	if ctx.Err() != nil {
		return
	}
	var tmp *os.File
	var err error
	if force || len(next) == 0 || !maps.Equal(next, prior) {
		tmp, err = os.CreateTemp(s.dir, ".toolbox-index-")
	}
	if err == nil && tmp != nil {
		defer os.Remove(tmp.Name())
		writer := bufio.NewWriter(tmp)
		enc := json.NewEncoder(writer)
		for _, d := range next {
			if ctx.Err() != nil {
				tmp.Close()
				return
			}
			if err = enc.Encode(d); err != nil {
				break
			}
		}
		if e := writer.Flush(); err == nil {
			err = e
		}
		if e := tmp.Close(); err == nil {
			err = e
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	if err == nil && tmp != nil {
		err = os.Rename(tmp.Name(), file)
	}
	s.generation++
	s.indexed = next
	s.count = count
	s.skipped = skipped
	s.last = time.Now()
	s.building = false
	s.expires = time.Time{}
	if err != nil {
		s.problem = err.Error()
	}
	// Refresh changed directories after external edits, without a permanent
	// filesystem watcher per folder or a service running after exit.
	if s.pending == nil {
		s.pending = time.AfterFunc(5*time.Minute, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.startLocked(false)
		})
	}
}
func (s *searchIndex) save(c searchConfig) error {
	if err := os.MkdirAll(s.dir, 0700); err != nil {
		return err
	}
	tmp, e := os.CreateTemp(s.dir, ".toolbox-search-")
	if e != nil {
		return e
	}
	defer os.Remove(tmp.Name())
	e = json.NewEncoder(tmp).Encode(c)
	if err := tmp.Close(); e == nil {
		e = err
	}
	if e == nil {
		e = os.Rename(tmp.Name(), filepath.Join(s.dir, "settings.json"))
	}
	if e == nil {
		s.config = c
	}
	return e
}
func (b *fileBrowser) searchSettings(w http.ResponseWriter, r *http.Request, local bool) {
	if !searchOwner(r, local) {
		http.NotFound(w, r)
		return
	}
	var req struct {
		Action                      string
		Roots, Exclude, Paths, Tags []string
		Default                     string
		Saved                       []savedQuery
		Rank                        bool
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		fail(w, errors.New("操作参数无效"))
		return
	}
	s := &b.search
	s.load(b.dataDir)
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.config
	bad := errors.New("请填写完整且不重复的索引路径")
	switch req.Action {
	case "status":
	case "tags":
		if len(req.Paths) != 1 {
			fail(w, bad)
			return
		}
		send(w, map[string]any{"Tags": c.Tags[req.Paths[0]]})
		return
	case "favorites":
		if len(req.Saved) > 12 {
			fail(w, bad)
			return
		}
		c.Saved = req.Saved
		if e := s.save(c); e != nil {
			fail(w, e)
			return
		}
	case "save", "pause", "resume", "rebuild":
		reset := req.Action == "rebuild" || req.Action == "save" && (!slices.Equal(c.Roots, req.Roots) || !slices.Equal(c.Exclude, req.Exclude))
		switch req.Action {
		case "save":
			if len(req.Roots) > 64 || len(req.Exclude) > 256 {
				fail(w, bad)
				return
			}
			for _, list := range [][]string{req.Roots, req.Exclude} {
				for i, v := range list {
					p := filepath.Clean(v)
					if !filepath.IsAbs(p) || strings.ContainsAny(p, "\x00*?") || searchUnder(p, list[:i]) || slices.ContainsFunc(list[:i], func(prev string) bool { return searchUnder(prev, []string{p}) }) {
						fail(w, bad)
						return
					}
					list[i] = p
				}
			}
			c.Default = req.Default
			c.Roots, c.Exclude, c.Rank = req.Roots, req.Exclude, req.Rank
			if !c.Rank {
				c.Visits = nil
			}
		case "pause":
			c.Paused = true
		case "resume", "rebuild":
			c.Paused = false
		}
		if e := s.save(c); e != nil {
			fail(w, e)
			return
		}
		if req.Action == "save" && !reset {
			break
		}
		if reset {
			s.generation++
			s.indexed = nil
			s.expires = time.Time{}
			s.count = 0
			s.skipped = 0
			s.last = time.Time{}
			os.Remove(filepath.Join(s.dir, "names.jsonl"))
		}
		s.startLocked(reset)
	case "tag", "visit", "clear":
		if req.Action == "tag" {
			c.Tags = maps.Clone(c.Tags)
		} else if req.Action == "visit" {
			c.Visits = maps.Clone(c.Visits)
		}
		if req.Action == "clear" {
			c.Visits = nil
		}
		for _, p := range req.Paths {
			if !filepath.IsAbs(p) || len(req.Tags) > 32 {
				fail(w, bad)
				return
			}
			if req.Action == "tag" {
				if c.Tags == nil {
					c.Tags = map[string][]string{}
				}
				if len(req.Tags) == 0 {
					delete(c.Tags, p)
				} else {
					c.Tags[p] = req.Tags
				}
			}
			if req.Action == "visit" && c.Rank {
				if c.Visits == nil || len(c.Visits) >= 5000 {
					c.Visits = map[string]int{}
				}
				c.Visits[p]++
			}
		}
		if e := s.save(c); e != nil {
			fail(w, e)
			return
		}
	default:
		fail(w, bad)
		return
	}
	send(w, map[string]any{"Saved": c.Saved, "Default": c.Default, "Roots": c.Roots, "Exclude": c.Exclude, "Paused": c.Paused, "Rank": c.Rank, "Busy": s.building, "Count": s.count, "Progress": s.progress, "Skipped": s.skipped, "Last": s.last, "Problem": s.problem})
}
