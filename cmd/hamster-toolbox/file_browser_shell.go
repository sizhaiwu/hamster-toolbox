package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

type explorerShellTarget struct{ Path, Version string }
type explorerShellRequest struct {
	Action, Key, Group string
	Confirmed          bool
	Keys               []string
	Items              []explorerShellTarget
}
type explorerShellInput struct {
	Action, Key string
	Group       string `json:",omitempty"`
	Confirmed   bool
	Keys        []string
	Paths       []string
}
type explorerShellItem struct {
	Key, Label string
	Icon       string              `json:",omitempty"`
	Children   []explorerShellItem `json:",omitempty"`
	Deferred   bool                `json:",omitempty"`
	Disabled   bool                `json:",omitempty"`
}
type explorerBinItem struct {
	MediaPath                                string `json:",omitempty"` // Worker only. Stripped before returning the listing.
	Key, Name, Location, Deleted, Size, Kind string
	Bytes, DeletedAt                         *int64
	Dir                                      bool
}
type explorerDriveStatus struct {
	Path, State string
}

func validExplorerDriveRoot(path string) bool {
	return len(path) == 3 && path[0] >= 'A' && path[0] <= 'Z' && path[1:] == ":\\"
}

const (
	maxBinSelection   = 20000
	maxShellSelection = 20000
)

// Menu lookup and invocation must both use the complete selection. Splitting
// it changes the commands offered by extensions and can run a command twice.
func (b *fileBrowser) shellSelectionPaths(ctx context.Context, items []explorerShellTarget) ([]string, error) {
	if len(items) == 0 || len(items) > maxShellSelection {
		return nil, errors.New("操作参数无效")
	}
	paths := make([]string, len(items))
	parent := filepath.Dir(items[0].Path)
	for i, item := range items {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		dir := filepath.Dir(item.Path)
		if !filepath.IsAbs(item.Path) || networkSizePath(item.Path) || dir == item.Path || !strings.EqualFold(dir, parent) {
			return nil, errors.New("请选择同一目录下的本机项目")
		}
		ref, err := b.propertyReference(item.Version)
		if err != nil || ref == nil || ref.Check(item.Path) != nil || !toolbox.BrowserReadableChild(item.Path) {
			return nil, historyChanged
		}
		paths[i] = ref.SnapshotPath()
	}
	return paths, nil
}

// Never infer a selection from "all" in the worker. Items deleted after the
// user confirmed the displayed list must stay in the Recycle Bin.
func binKeyIndex(keys []string) (map[string]int, error) {
	if len(keys) == 0 || len(keys) > maxBinSelection {
		return nil, errors.New("操作参数无效")
	}
	index := make(map[string]int, len(keys))
	for i, key := range keys {
		if _, duplicate := index[key]; duplicate || len(key) != 64 || strings.Trim(key, "0123456789abcdef") != "" {
			return nil, errors.New("操作参数无效")
		}
		index[key] = i
	}
	return index, nil
}

type explorerShellResult struct {
	Preview bool                  `json:",omitempty"`
	Cover   []byte                `json:",omitempty"` // Private response from the read-only thumbnail worker.
	Icons   []string              `json:",omitempty"`
	Drives  []explorerDriveStatus `json:",omitempty"`
	Menu    []explorerShellItem   `json:",omitempty"`
	Bin     []explorerBinItem     `json:",omitempty"`
	BinKeys []string              `json:",omitempty"`
	Error   string                `json:",omitempty"`
}

// Property sheets can modify the selected item. Accept only one locally
// verified snapshot, never a page title or shell verb supplied by the client.
func (b *fileBrowser) propertySheetPath(req explorerShellRequest) (string, error) {
	if len(req.Items) != 1 || req.Key != "" || req.Group != "" || req.Keys != nil || req.Confirmed {
		return "", errors.New("操作参数无效")
	}
	item := req.Items[0]
	if !filepath.IsAbs(item.Path) || networkSizePath(item.Path) {
		return "", errors.New("请选择同一目录下的本机项目")
	}
	ref, err := b.propertyReference(item.Version)
	if err != nil || ref == nil || ref.CheckReadMetadata(item.Path) != nil || !toolbox.BrowserReadableChild(item.Path) {
		return "", historyChanged
	}
	return ref.SnapshotPath(), nil
}

// No registry commands, executable paths or command lines are accepted from
// the web UI. The worker resolves a selected key against a fresh Shell menu.
func (b *fileBrowser) explorerShellAPI(w http.ResponseWriter, r *http.Request, local bool) {
	if !explorerLocationsAllowed(r, local) {
		http.NotFound(w, r)
		return
	}
	var req explorerShellRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF || req.Keys != nil && req.Action != "restore" && req.Action != "bin-delete" {
		fail(w, errors.New("操作参数无效"))
		return
	}
	if req.Confirmed != (req.Action == "bin-delete") {
		fail(w, errors.New("操作参数无效"))
		return
	}
	// Only opaque identifiers are accepted, never a verb or command line.
	validKey := func(key string) bool {
		return len(key) == 64 && strings.Trim(key, "0123456789abcdef") == ""
	}
	if req.Group != "" && (req.Action != "invoke" || !validKey(req.Group)) ||
		req.Action == "menu" && req.Key != "" && !validKey(req.Key) ||
		req.Action == "invoke" && !validKey(req.Key) {
		fail(w, errors.New("操作参数无效"))
		return
	}
	input := explorerShellInput{Action: req.Action, Key: req.Key, Group: req.Group, Confirmed: req.Confirmed}
	switch req.Action {
	case "new-types":
		if req.Items != nil || req.Key != "" {
			fail(w, errors.New("操作参数无效"))
			return
		}
		send(w, map[string]any{"Types": b.newFiles.list()})
		return
	case "drive-check", "drive-status", "drive-unlock":
		if req.Key != "" || len(req.Items) < 1 || len(req.Items) > 26 || req.Action != "drive-status" && len(req.Items) != 1 {
			fail(w, errors.New("操作参数无效"))
			return
		}
		for _, item := range req.Items {
			if !validExplorerDriveRoot(item.Path) || item.Version != "" {
				fail(w, errors.New("操作参数无效"))
				return
			}
			input.Paths = append(input.Paths, item.Path)
		}
		// During the bounded unlock wait, probe availability without starting a
		// new COM process or invoking another Shell command on every tick.
		if req.Action == "drive-check" {
			path := input.Paths[0]
			send(w, explorerShellResult{Drives: []explorerDriveStatus{{Path: path, State: explorerDriveAvailability(path)}}})
			return
		}
	case "properties", "permissions":
		path, err := b.propertySheetPath(req)
		if err != nil {
			fail(w, err)
			return
		}
		input.Paths = []string{path}
	case "shortcut-icons":
		if len(req.Items) == 0 || len(req.Items) > 16 || req.Key != "" {
			fail(w, errors.New("操作参数无效"))
			return
		}
		// Search results can span folders. Skip individual stale entries
		// instead of losing the icons for the rest of the visible batch.
		for _, item := range req.Items {
			path := ""
			if ext := strings.ToLower(filepath.Ext(item.Path)); ext == ".lnk" || ext == ".url" {
				if paths, err := b.shellSelectionPaths(r.Context(), []explorerShellTarget{item}); err == nil {
					path = paths[0]
				}
			}
			input.Paths = append(input.Paths, path)
		}
	case "menu", "invoke":
		paths, err := b.shellSelectionPaths(r.Context(), req.Items)
		if err != nil {
			fail(w, err)
			return
		}
		input.Paths = paths
	case "restore", "bin-delete":
		if len(req.Items) != 0 || req.Key != "" && req.Keys != nil {
			fail(w, errors.New("操作参数无效"))
			return
		}
		input.Keys = req.Keys
		if req.Key != "" {
			input.Keys = []string{req.Key}
			input.Key = ""
		}
		if _, err := binKeyIndex(input.Keys); err != nil {
			fail(w, err)
			return
		}
	case "bin", "bin-snapshot", "open-bin":
		if req.Key != "" || len(req.Items) != 0 {
			fail(w, errors.New("操作参数无效"))
			return
		}
	default:
		fail(w, errors.New("操作参数无效"))
		return
	}
	if req.Action == "bin-delete" || req.Action == "restore" || req.Action == "invoke" {
		if !b.operations.TryLock() {
			fail(w, errors.New("请等待当前文件操作结束"))
			return
		}
		defer b.operations.Unlock()
		defer b.invalidateDirectoryListings()
	}
	if req.Action == "bin" {
		result, err := b.readExplorerBin(r.Context(), runExplorerShell)
		if err != nil {
			fail(w, err)
			return
		}
		send(w, result)
		return
	}
	result, err := runExplorerShell(r.Context(), input)
	if req.Action == "bin-delete" || req.Action == "restore" {
		// Even a failed batch can have changed the bin. Do not let a read
		// started before it repopulate the thumbnail index afterwards.
		b.invalidateBinRead(input.Keys, req.Action == "bin-delete" && err == nil)
	}
	if err != nil {
		fail(w, err)
		return
	}
	send(w, result)
}

// Shell extensions run third-party native code. Keep their COM apartment,
// faults and potentially slow menu construction outside the toolbox server.
var shellWorkerSlots = make(chan struct{}, 3)
var errShellRead = errors.New("无法读取 Windows 系统选项")

func runExplorerShell(ctx context.Context, input explorerShellInput) (explorerShellResult, error) {
	var result explorerShellResult
	select {
	case shellWorkerSlots <- struct{}{}:
		defer func() { <-shellWorkerSlots }()
	case <-ctx.Done():
		return result, ctx.Err()
	}
	exe, err := os.Executable()
	if err != nil {
		return result, err
	}
	if input.Action == "shortcut-icons" {
		ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		cmd := exec.Command(exe, "explorer-shell-worker")
		configureExplorerShell(cmd)
		return shortcutIconWorkers.read(ctx, cmd, input.Paths)
	}
	if input.Action == "menu" || input.Action == "bin" || input.Action == "bin-snapshot" || input.Action == "drive-status" || input.Action == "drive-unlock" {
		timeout := 15 * time.Second
		// Large bins span all local volumes, including sleeping disks.
		if input.Action == "bin" || input.Action == "bin-snapshot" {
			timeout = 90 * time.Second
		}
		if input.Action == "menu" && len(input.Paths) > 1 {
			// Archive extensions can inspect each file while building their
			// submenus. Allow extra time, but keep a hung worker bounded.
			timeout += min(75*time.Second, time.Duration(len(input.Paths)-1)*100*time.Millisecond)
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	} else {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		// A native confirmation may outlive the page. Never interrupt an
		// already confirmed Shell operation on a tab switch.
		ctx = context.Background()
	}
	if input.Action == "menu" {
		// A read-only worker can outlive this request. Its current exchange,
		// rather than the entire process lifetime, is bound to ctx.
		cmd := exec.Command(exe, "explorer-shell-worker")
		configureExplorerShell(cmd)
		return shellMenuWorkers.readBranch(ctx, cmd, input.Paths, input.Key)
	}
	cmd := exec.CommandContext(ctx, exe, "explorer-shell-worker")
	configureExplorerShell(cmd)
	data, err := json.Marshal(input)
	if err != nil {
		return result, err
	}
	cmd.Stdin = bytes.NewReader(data)
	cmd.WaitDelay = 2 * time.Second
	if input.Action == "invoke" || input.Action == "properties" || input.Action == "permissions" {
		// The worker replies once InvokeCommand succeeds, but can keep hosting
		// a native dialog. Don't hold the operation lock or a worker slot for
		// as long as the user leaves that window open.
		stdout, pipeErr := cmd.StdoutPipe()
		if pipeErr != nil || cmd.Start() != nil {
			return result, errShellRead
		}
		err = json.NewDecoder(stdout).Decode(&result)
		go cmd.Wait()
	} else {
		var output []byte
		output, err = cmd.Output()
		if err == nil {
			err = json.Unmarshal(output, &result)
		}
	}
	if err != nil {
		return result, errShellRead
	}
	if result.Error != "" {
		return result, errors.New(result.Error)
	}
	return result, nil
}

var configureExplorerShell = func(*exec.Cmd) {}
var explorerDoubleClickMS = func() uint32 { return 500 }

// A read-only enumeration can be shared across panes. Never share the
// confirmation snapshot or a write. The last reader leaving stops the worker.
type explorerBinRead struct {
	done   chan struct{}
	cancel context.CancelFunc
	users  int
	result explorerShellResult
	err    error
}

func (b *fileBrowser) readExplorerBin(ctx context.Context, run func(context.Context, explorerShellInput) (explorerShellResult, error)) (explorerShellResult, error) {
	if err := ctx.Err(); err != nil {
		return explorerShellResult{}, err
	}
	b.listingMu.Lock()
	read := b.binRead
	if read == nil {
		worker, cancel := context.WithCancel(context.Background())
		read = &explorerBinRead{done: make(chan struct{}), cancel: cancel}
		b.binRead = read
		go func() {
			defer cancel()
			result, err := run(worker, explorerShellInput{Action: "bin"})
			var media map[string]string
			if err == nil {
				media = extractBinMedia(result.Bin)
			}
			b.listingMu.Lock()
			if b.binRead == read {
				b.binRead = nil
				if err == nil {
					b.binMedia = media
					read.result = result
				}
				read.err = err
			} else {
				read.err = errShellRead
			}
			b.listingMu.Unlock()
			close(read.done)
		}()
	}
	read.users++
	b.listingMu.Unlock()
	select {
	case <-read.done:
		return read.result, read.err
	case <-ctx.Done():
		b.listingMu.Lock()
		read.users--
		if read.users == 0 && b.binRead == read {
			b.binRead = nil
			read.cancel()
		}
		b.listingMu.Unlock()
		return explorerShellResult{}, ctx.Err()
	}
}

func (b *fileBrowser) invalidateBinRead(keys []string, deleted bool) {
	b.listingMu.Lock()
	defer b.listingMu.Unlock()
	if b.binRead != nil {
		b.binRead.cancel()
		b.binRead = nil
	}
	if deleted {
		for _, key := range keys {
			delete(b.binMedia, key)
		}
	}
}

// Use only Shell-enumerated media. The browser cannot submit a path or read
// original files. Replace the whole index when the user refreshes the bin.
func extractBinMedia(items []explorerBinItem) map[string]string {
	media := make(map[string]string)
	for i := range items {
		entry := &items[i]
		path := entry.MediaPath
		entry.MediaPath = ""
		if entry.Key != "" && !entry.Dir && (entry.Kind == "image" || entry.Kind == "video") && filepath.IsAbs(path) && !networkSizePath(path) && strings.EqualFold(filepath.Base(filepath.Dir(filepath.Dir(path))), "$Recycle.Bin") && strings.HasPrefix(strings.ToUpper(filepath.Base(path)), "$R") {
			media[entry.Key] = path
		}
	}
	return media
}

func (b *fileBrowser) binThumbnail(w http.ResponseWriter, r *http.Request, local bool) {
	if !explorerLocationsAllowed(r, local) {
		http.NotFound(w, r)
		return
	}
	key := r.URL.Query().Get("key")
	b.listingMu.Lock()
	path := b.binMedia[key]
	b.listingMu.Unlock()
	if path == "" {
		http.NotFound(w, r)
		return
	}
	f, err := toolbox.BrowseOpen(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	b.thumbnail(w, r, f, st, false, r.URL.Query().Get("small") == "1", false)
}
