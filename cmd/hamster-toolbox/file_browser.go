package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func securityBrowserHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'self'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'")
}

// The login page needs the same public scripts and styles as the authenticated
// Explorer. Keep one exact allowlist so new shared UI modules cannot be missed.
// This includes only embedded UI assets, never configuration or file APIs.
func browserStaticAsset(path string) bool {
	switch path {
	case "ui-actions.js", "ui-actions.css", "workspace-shell.css", "desktop-media.js", "desktop-media.css", "desktop-experience.js", "desktop-experience.css", "", "explorer.html", "file-code-editor.js", "explorer-editor-window.js", "version-info.js", "network-settings.js", "network-settings.css", "general-settings.css", "task-feedback.js", "explorer-operations.js", "explorer-upgrades.js", "explorer.css", "theme.css", "explorer-layout.css", "explorer.js", "explorer-search.js", "explorer-search.css", "explorer-tabs.js", "explorer-panes.js", "explorer-panes.css", "explorer-shortcuts.js", "explorer-shortcuts.css", "explorer-media.js", "explorer-options.js", "explorer-shell.js", "explorer-native.js", "explorer-floating.js", "explorer-floating.css":
		return true
	}
	return workspacePresentationAsset(path) || brandContentType(path) != ""
}
func (b *fileBrowser) static(w http.ResponseWriter, r *http.Request, path string) {
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "GET required", 405)
		return
	}
	if path == "" {
		path = "explorer.html"
	}
	if !browserStaticAsset(path) {
		http.NotFound(w, r)
		return
	}
	if serveCompressedUI(w, r, path) {
		return
	}
	data, e := assets.ReadFile("web/" + path)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	contentType := brandContentType(path)
	if contentType == "" {
		contentType = mime.TypeByExtension(filepath.Ext(path))
	}
	w.Header().Set("Content-Type", contentType)
	if path == "explorer.html" {
		nonce := randomID()
		data = bytes.ReplaceAll(data, []byte("__FILE_EDITOR_NONCE__"), []byte(nonce))
		w.Header().Set("Content-Security-Policy", strings.Replace(w.Header().Get("Content-Security-Policy"), "style-src 'self'", "style-src 'self' 'nonce-"+nonce+"'", 1))
		data = sharedSettingsHTML(data)
		data = workspacePresentationHTML(b.dataDir, data)
		b.mu.Lock()
		enabled := b.config.WorkspaceEnabled
		b.mu.Unlock()
		if enabled {
			data = bytes.Replace(data, []byte(`<button id="login"`), []byte(`<a class="login-nav-link" href="/admin/"><span>管理员工作台</span><span aria-hidden="true">→</span></a><button id="login"`), 1)
		}
	}
	if r.Method != "HEAD" {
		w.Write(data)
	}
}
func (b *fileBrowser) resolve(r *http.Request, local, write bool, path string) (string, *toolbox.BrowserScope, error) {
	if local {
		if !filepath.IsAbs(path) {
			return "", nil, errors.New("请输入完整目录路径")
		}
		return path, nil, nil
	}
	id := r.URL.Query().Get("root")
	b.mu.Lock()
	scope := b.scopes[id]
	writable := false
	for _, root := range b.config.Roots {
		if root.ID == id {
			writable = root.Writable
			break
		}
	}
	b.mu.Unlock()
	if scope == nil {
		return "", nil, errors.New("共享目录不存在或已更新，请返回首页")
	}
	if write && !writable {
		return "", nil, errors.New("此目录为只读共享，不能修改")
	}
	p, e := scope.Resolve(path, write)
	return p, scope, e
}
func browserKind(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if ext == ".lnk" {
		return "shortcut"
	}
	for kind, list := range map[string]string{"image": ".jpg .jpeg .jpe .jfif .png .webp .gif .bmp .avif .heic .heif .tif .tiff", "video": ".mp4 .m4v .mov .mkv .webm .avi .m2ts .mpg .mpeg .mpe .wmv .flv .f4v .3gp .3g2 .vob .m2v .asf .rm .rmvb .ogv .divx .mxf", "audio": ".mp3 .wav .m4a .aac .ogg .flac .opus", "text": ".txt .md .json .csv .log .xml .yaml .yml .ini .srt .ass .vtt .html .htm .svg .css .js .jsx .mjs .cjs .ts .tsx .mts .cts .go .py .ps1 .bat .cmd", "pdf": ".pdf"} {
		if strings.Contains(" "+list+" ", " "+ext+" ") {
			return kind
		}
	}
	if ext != "" && toolbox.IsExtractArchiveName(name) {
		return "archive"
	}
	return "file"
}

type browserEntry struct {
	searchScore      int
	Tags             []string `json:",omitempty"`
	Name, Path, Kind string
	Version          string
	Dir              bool
	Size             int64
	Modified         time.Time
	FolderSize       *listingFolderSize   `json:",omitempty"`
	ManualSize       bool                 `json:",omitempty"`
	Network          bool                 `json:",omitempty"`
	Disk             *browserDiskUsage    `json:",omitempty"`
	SortMetadata     *browserSortMetadata `json:",omitempty"`
	listed           os.FileInfo
}

func (b *fileBrowser) dispatch(w http.ResponseWriter, r *http.Request, local bool, path string) {
	if browserStaticAsset(path) {
		b.static(w, r, path)
		return
	}
	preview := path == "bin-thumb" || path == "thumb" || path == "media-play" || path == "media-play.m3u8" || path == "media-play.ts" || path == "image-preview" || path == "video-preview"
	if preview || path == "raw" || path == "text" {
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "GET required", 405)
			return
		}
		if preview {
			site, origin := r.Header.Get("Sec-Fetch-Site"), r.Header.Get("Origin")
			if site != "" && site != "same-origin" && site != "none" || origin != "" && origin != browserRequestOrigin(r) {
				http.Error(w, "请从工具箱页面预览资源", http.StatusForbidden)
				return
			}
		}
		if path == "bin-thumb" {
			b.binThumbnail(w, r, local)
			return
		}
		b.content(w, r, local, path)
		return
	}
	if !browserPOST(r) {
		http.Error(w, "需要同源POST请求", 403)
		return
	}
	if path == "api/upload-init" || path == "api/upload-chunk" || path == "api/upload-finish" {
		if path == "api/upload-chunk" {
			r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
		} else {
			r.Body = http.MaxBytesReader(w, r.Body, 512<<10)
		}
		b.resumable(w, r, local, path)
		return
	}
	if path == "api/upload" {
		b.upload(w, r, local)
		return
	}
	bodyLimit := int64(128 * 1024)
	if path == "api/preferences" {
		bodyLimit = 512 * 1024
	}
	if path == "api/transfer-preview" {
		bodyLimit = 1 << 20 // up to 64 source/target path pairs
	}
	if local && path == "api/transfer-lease" {
		bodyLimit = 1 << 20
	}
	if path == "api/transfer" {
		bodyLimit = 512 << 10 // includes all conflict decisions for one plan
	}
	if path == "api/rename-batch" && local || (path == "api/explorer-shell" || path == "api/attributes") && explorerLocationsAllowed(r, local) {
		// Local Shell selections include a full path and version for each
		// sibling, which can be much larger than a list of Recycle Bin keys.
		bodyLimit = 8 << 20
	}
	if path == "api/text-save" {
		bodyLimit = 16 << 20
	}
	r.Body = http.MaxBytesReader(w, r.Body, bodyLimit)
	switch path {
	case "api/text-open", "api/text-save":
		b.editText(w, r, local, path == "api/text-save")
	case "api/transfer-control", "api/file-history", "api/transfer-batch", "api/rename-batch":
		if !local {
			http.NotFound(w, r)
			return
		}
		switch path {
		case "api/transfer-control":
			b.controlTransfer(w, r)
		case "api/file-history":
			b.replayFileOperation(w, r)
		case "api/transfer-batch":
			b.copyFileBatch(w, r)
		case "api/rename-batch":
			b.renameBatch(w, r)
		}
	case "api/transfer":
		b.transfer(w, r, local)
	case "api/transfer-lease":
		if !local {
			http.NotFound(w, r)
			return
		}
		b.transferLease(w, r)
	case "api/transfer-preview":
		b.transferPreview(w, r, local)
	case "api/cache-clear":
		if !local {
			http.NotFound(w, r)
			return
		}
		if err := b.clearDiskThumbnails(); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
	case "api/boot":
		if local {
			preferences, err := b.loadExplorerPreferences()
			preferencesError := ""
			if err != nil {
				preferencesError = err.Error()
			}
			if preferences != nil {
				preferences.NetworkLocations = nil
				if !explorerLocationsAllowed(r, local) {
					preferences.ShellPinHints = nil
				}
			}
			boot := map[string]any{"Local": true, "TransferPreview": true, "TransferLeases": true, "WindowsShell": explorerLocationsAllowed(r, local), "Sharing": b.status(), "Platform": runtime.GOOS, "Separator": string(filepath.Separator), "ToolboxURL": "/?session=" + b.ownerToken, "Preferences": preferences, "PreferencesError": preferencesError}
			if explorerLocationsAllowed(r, local) {
				boot["DoubleClickMS"] = explorerDoubleClickMS()
			}
			send(w, boot)
			return
		}
		b.mu.Lock()
		roots := []map[string]any{}
		for _, root := range b.config.Roots {
			if b.scopes[root.ID] == nil {
				continue
			}
			roots = append(roots, map[string]any{"ID": root.ID, "Name": root.Name, "Writable": root.Writable})
		}
		b.mu.Unlock()
		send(w, map[string]any{"Local": false, "TransferPreview": true, "Platform": runtime.GOOS, "Separator": "/", "Roots": roots})
	case "api/preferences":
		if !local {
			http.NotFound(w, r)
			return
		}
		preferences, err := b.saveExplorerPreferences(r)
		if err != nil {
			fail(w, err)
			return
		}
		preferences.NetworkLocations = nil
		if !explorerLocationsAllowed(r, local) {
			preferences.ShellPinHints = nil
		}
		send(w, preferences)
	case "api/windows-locations":
		b.explorerLocationsAPI(w, r, local)
	case "api/recent-files":
		if !explorerLocationsAllowed(r, local) {
			http.NotFound(w, r)
			return
		}
		b.homeRecentAPI(w, r)
	case "api/system-favorites":
		if !local {
			http.NotFound(w, r)
			return
		}
		send(w, explorerSystemFavorites(r.Context()))
	case "api/sharing":
		if !local {
			http.NotFound(w, r)
			return
		}
		if e := b.saveSharing(r); e != nil {
			fail(w, e)
			return
		}
		send(w, b.status())
	case "api/logout":
		if c, e := r.Cookie("hamster_guest_" + b.cookieTag); e == nil {
			b.mu.Lock()
			delete(b.sessions, c.Value)
			b.mu.Unlock()
		}
		http.SetCookie(w, &http.Cookie{Name: "hamster_guest_" + b.cookieTag, Path: "/", MaxAge: -1, HttpOnly: true, Secure: browserRequestSecure(r), SameSite: http.SameSiteStrictMode})
		send(w, map[string]bool{"OK": true})
	case "api/search-settings":
		b.searchSettings(w, r, local)
	case "api/list":
		b.list(w, r, local)
	case "api/drive-space":
		if !explorerLocationsAllowed(r, local) {
			http.NotFound(w, r)
			return
		}
		// Enumerate roots ourselves. A capacity update needs neither volume labels
		// nor a directory walk, and must not probe network shares.
		spaces := make(map[string]*browserDiskUsage)
		for _, drive := range explorerSystemDrives() {
			if r.Context().Err() != nil {
				return
			}
			spaces[drive] = browserDriveUsage(drive)
		}
		send(w, spaces)
	case "api/media-info":
		b.mediaInfo(w, r, local)
	case "api/captions":
		b.captionAPI(w, r, local)
	case "api/shortcut":
		b.directoryShortcut(w, r, local)
	case "api/attributes":
		b.attributesAPI(w, r, local)
	case "api/properties":
		b.resourceProperties(w, r, local)
	case "api/properties-size":
		b.resourceDirectorySize(w, r, local)
	case "api/folder-previews":
		b.folderPreviews(w, r, local)
	case "api/photo-sizes":
		b.photoSizes(w, r, local)
	case "api/native-player":
		if !local {
			http.NotFound(w, r)
			return
		}
		b.nativePlayerAPI(w, r)
	case "api/directory-watch":
		b.watchDirectory(w, r, local)
	case "api/explorer-shell":
		b.explorerShellAPI(w, r, local)
	case "api/open-local":
		if !local {
			http.NotFound(w, r)
			return
		}
		if err := b.openLocalDirectory(r); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
	case "api/open-with":
		if !local {
			http.NotFound(w, r)
			return
		}
		err := b.openLocalFileWith(r)
		if errors.Is(err, errPreviewInstead) {
			send(w, map[string]bool{"Preview": true})
			return
		}
		if errors.Is(err, errOpenWithCancelled) {
			send(w, map[string]bool{"OK": true, "Cancelled": true})
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
	case "api/mutate":
		b.mutate(w, r, local)
	default:
		http.NotFound(w, r)
	}
}

type browserListRequest struct {
	FollowFolder                                              bool
	FolderRef                                                 string
	listingDir                                                *os.File
	Stream, Relevance                                         bool
	ShowAll                                                   bool
	Live                                                      bool
	DetectMedia                                               bool
	ReuseFolderSizes                                          bool
	watchStamp                                                *string
	ShowDotfiles, HideSystem, SkipFolderSizes, MeasureFolders bool
	FolderOrder                                               string
	Path, Search, Sort, Order                                 string
	RevealName, RevealPath                                    string
	DirectoriesOnly, Recursive, Force, HideHidden             bool
	Offset, PageSize                                          int
}

func (b *fileBrowser) list(w http.ResponseWriter, r *http.Request, local bool) {
	if r.Context().Err() != nil {
		return
	}
	var req browserListRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		fail(w, errors.New("目录参数无效"))
		return
	}
	var optionErr error
	req.Sort, req.Order, req.PageSize, optionErr = browserListOptions(req.Sort, req.Order, req.PageSize)
	if optionErr != nil {
		fail(w, optionErr)
		return
	}
	if local && req.Path == "" && (req.Search == "" || !searchOwner(r, local)) {
		drives := []browserEntry{}
		for _, p := range explorerSystemDrives() {
			entry := browserEntry{Name: p, Path: p, Dir: true, Kind: "drive"}
			if !req.DirectoriesOnly {
				entry.Name = explorerDriveName(p)
				entry.Disk = browserDriveUsage(p)
			}
			drives = append(drives, entry)
		}
		sortBrowserEntries(drives, req.Sort, req.Order)
		if req.ShowAll && !req.DirectoriesOnly {
			req.PageSize = max(1, len(drives))
		}
		send(w, map[string]any{"Path": "", "Parent": "", "Entries": drives, "Total": len(drives), "Offset": 0, "PageSize": req.PageSize, "Order": req.Order})
		return
	}
	if local && networkSizePath(req.Path) {
		serveExplorerNetworkRead(w, r, func(w http.ResponseWriter, r *http.Request) { b.listDirectory(w, r, local, req) })
		return
	}
	b.listDirectory(w, r, local, req)
}

func (b *fileBrowser) listDirectory(w http.ResponseWriter, r *http.Request, local bool, req browserListRequest) {
	var server, stamp string
	if req.Live {
		req.watchStamp = &stamp
	}
	if local && runtime.GOOS == "windows" {
		if normalized, parts, err := explorerNetworkPath(req.Path); err == nil && len(parts) == 1 {
			if !explorerLocationsAllowed(r, local) {
				http.NotFound(w, r)
				return
			}
			server, req.Path = parts[0], normalized
		}
	}
	var p string
	var scope *toolbox.BrowserScope
	var items []browserEntry
	var e error
	var progress searchProgress
	advanced := server == "" && searchOwner(r, local) && req.Search != "" && !req.DirectoriesOnly
	var folderRef string
	if req.Live && !req.DirectoriesOnly && explorerLocationsAllowed(r, local) && filepath.IsAbs(req.Path) && !networkSizePath(req.Path) {
		// Identify the same handle that is about to be enumerated. Never keep
		// it alive across requests: even a background tab must allow renames.
		dir, openErr := toolbox.BrowseOpen(req.Path)
		location := trackLocalFolder(req.Path, dir, req.FolderRef, req.FollowFolder)
		if dir != nil {
			if advanced || location.Redirect != "" {
				dir.Close()
			} else {
				req.listingDir = dir // directoryListing closes it.
			}
		}
		if location.Redirect != "" {
			send(w, location)
			return
		}
		if openErr != nil {
			browserFail(w, local, openErr)
			return
		}
		folderRef = location.FolderRef
	}
	if advanced {
		if req.Path != "" {
			p, scope, e = b.resolve(r, local, false, req.Path)
		}
		if e == nil {
			items, e = b.runSearch(w, r, p, req, &progress)
		}
	} else if server != "" {
		p = req.Path
		items, e = explorerWindowsShares(r.Context(), server, req.Search)
	} else {
		p, scope, e = b.resolve(r, local, false, req.Path)
		if e == nil {
			items, e = b.directoryListing(r, p, scope, req)
		}
	}
	if r.Context().Err() != nil {
		return
	}
	if e != nil {
		browserFail(w, local, e)
		return
	}
	// A watcher needs fresh entries even when the parent mtime did not
	// change. Only an explicit refresh also bypasses validated size samples.
	forceSizes := req.Force && !req.ReuseFolderSizes
	truncated := false
	if local && p != "" && (req.Sort == "size" || req.Sort == "total-count") && !req.DirectoriesOnly && !req.SkipFolderSizes && !networkSizePath(p) {
		b.populateSortSizes(r.Context(), items, forceSizes, req)
	}
	if local && (req.Sort == "duration" || req.Sort == "bitrate") {
		if err := b.populateMediaSort(r.Context(), items); err != nil {
			browserFail(w, local, err)
			return
		}
	}
	sortBrowserEntriesWithFolders(items, req.Sort, req.Order, req.FolderOrder)
	if advanced && req.Relevance {
		slices.SortStableFunc(items, func(x, y browserEntry) int { return y.searchScore - x.searchScore })
	}
	current := p
	if !local {
		current = filepath.ToSlash(strings.TrimPrefix(strings.TrimPrefix(p, scope.Root), string(filepath.Separator)))
	}
	total := len(items)
	if advanced {
		total = max(total, progress.resultTotal)
	}
	// Shared links and folder pickers always use a validated page size.
	if local && req.ShowAll && !req.DirectoriesOnly {
		req.Offset, req.PageSize = 0, max(1, total)
	}
	offset := req.Offset
	// Match only entries already in the sorted result. An exact path keeps
	// namesakes in different search subdirectories distinct across pages.
	if (req.RevealPath != "" || req.RevealName != "") && total > req.PageSize && !req.DirectoriesOnly {
		target := req.RevealPath
		if target == "" {
			target = filepath.Join(current, req.RevealName)
			if !local {
				target = filepath.ToSlash(target)
			}
		}
		for i := range items {
			if items[i].Path == target && (req.RevealName == "" || items[i].Name == req.RevealName) {
				offset = i
				break
			}
		}
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= total && total > 0 {
		offset = (total - 1) / req.PageSize * req.PageSize
	}
	if total == 0 {
		offset = 0
	}
	offset = offset / req.PageSize * req.PageSize
	end := offset + req.PageSize
	if end > total {
		end = total
	}
	network := networkSizePath(p)
	manualSize := !local || network
	refreshOrder := false
	refs := make([]pendingBrowserReference, 0, end-offset)
	var snapshots []*toolbox.BrowserItemRef
	if server == "" {
		snapshots = capturePageReferences(r.Context(), items[offset:end], scope)
	}
	for i := offset; server == "" && i < end; i++ {
		if r.Context().Err() != nil {
			return
		}
		ref := snapshots[i-offset]
		if ref == nil {
			continue
		}
		version := randomID()
		refs = append(refs, pendingBrowserReference{version, ref})
		items[i].Version = version
		if advanced && p == "" {
			network = networkSizePath(items[i].Path)
			manualSize = network
		}
		items[i].Network = network
		if items[i].Dir && !req.DirectoriesOnly {
			items[i].ManualSize = manualSize
			// Windows enumeration can lag behind the directory's own metadata.
			// Use the same snapshot as the size cache, without a second stat.
			if req.Live && !manualSize && !items[i].Modified.Equal(ref.SnapshotModified()) {
				items[i].Modified = ref.SnapshotModified()
				refreshOrder = req.Sort == "modified"
			}
			if !manualSize && !forceSizes && items[i].FolderSize == nil && !req.SkipFolderSizes {
				items[i].FolderSize = b.cachedFolderSize(ref)
			}
		}
	}
	if refreshOrder {
		sortBrowserEntriesWithFolders(items[offset:end], req.Sort, req.Order, req.FolderOrder)
	}
	parent := filepath.Dir(p)
	if p == "" || server != "" || parent == p || local && runtime.GOOS == "windows" && strings.TrimRight(parent, "\\/") == strings.TrimRight(p, "\\/") {
		parent = ""
		if _, parts, err := explorerNetworkPath(p); err == nil && len(parts) == 2 && explorerLocationsAllowed(r, local) {
			parent = "\\\\" + parts[0]
		}
	}
	if !local {
		if current == "" {
			parent = ""
		} else {
			parent = filepath.ToSlash(filepath.Dir(current))
			if parent == "." {
				parent = ""
			}
		}
		if _, e = scope.Resolve(req.Path, false); e != nil {
			browserFail(w, false, e)
			return
		}
	}
	if !req.DirectoriesOnly && server == "" && searchOwner(r, local) {
		b.search.load(b.dataDir)
		b.search.mu.Lock()
		tags := b.search.config.Tags // Updates publish a new map, leaving this snapshot immutable.
		b.search.mu.Unlock()
		if len(tags) > 0 {
			for i := offset; i < end; i++ {
				items[i].Tags = tags[items[i].Path]
			}
		}
	}
	response := map[string]any{"WatchStamp": stamp, "Path": current, "Parent": parent, "Entries": items[offset:end], "Total": total, "Offset": offset, "PageSize": req.PageSize, "Order": req.Order, "Truncated": truncated}
	if folderRef != "" {
		response["FolderRef"] = folderRef
	}
	if advanced {
		response["SearchInfo"] = progress
	}
	if req.DetectMedia && req.Search == "" && !req.DirectoriesOnly && server == "" {
		// Use the full filtered listing, including on cache hits. A page can
		// contain only folders even when nearly every file is a photo.
		files, media := 0, 0
		for i := range items {
			if items[i].Dir {
				continue
			}
			files++
			if items[i].Kind == "image" || items[i].Kind == "video" {
				media++
			}
		}
		response["MediaMajority"] = media > files/2
	}
	if r.Context().Err() != nil {
		return
	}
	leaseOwner := ""
	if local {
		leaseOwner = b.transferOwner(r, true).user
	}
	b.publishOwnerReferences(leaseOwner, refs)
	if local && req.Live && len(refs) > 0 {
		response["ReferenceBatch"] = refs[0].version
	}
	if advanced && req.Stream {
		_ = json.NewEncoder(w).Encode(response)
		return
	}
	send(w, response)
}
func browserFail(w http.ResponseWriter, local bool, e error) {
	if local {
		fail(w, e)
	} else {
		http.Error(w, "无法访问或执行操作：请检查权限、名称是否重复、共享是否变化；未授权访问共享外目录", 400)
	}
}

// Call only after resolving the path and its scope. Never enqueue a destructive
// action for later execution if it collides with a running transfer.
func (b *fileBrowser) transferConflict(w http.ResponseWriter, path string) bool {
	if !b.operations.Conflicts(path) {
		return false
	}
	http.Error(w, "此项目正用于传输，请等待传输完成后重试", http.StatusConflict)
	return true
}

func (b *fileBrowser) mutate(w http.ResponseWriter, r *http.Request, local bool) {
	var req struct {
		Action, Path, Target, Name, Version string
		NewType                             string
		Permanent, AutoName                 bool
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		fail(w, errors.New("操作参数无效"))
		return
	}
	var fileType shellNewType
	if req.NewType != "" {
		if !explorerLocationsAllowed(r, local) || req.Action != "create" || !req.AutoName || req.Name != "" {
			http.NotFound(w, r)
			return
		}
		var ok bool
		fileType, ok = b.newFiles.lookup(req.NewType)
		if !ok {
			fail(w, errors.New("新建类型已变化，请重新打开菜单"))
			return
		}
		req.Name = fileType.defaultName()
	}
	b.operations.LockEdit()
	defer b.operations.UnlockEdit()
	if r.Context().Err() != nil {
		return
	}
	// Resolve the selected item for writes except when creating a child inside
	// a shared root, whose identity itself must remain immutable.
	creating := req.Action == "mkdir" || req.Action == "create"
	p, _, e := b.resolve(r, local, !creating, req.Path)
	if e != nil {
		browserFail(w, local, e)
		return
	}
	var source string
	var selectedRef *toolbox.BrowserItemRef
	if !creating {
		if b.transferConflict(w, p) {
			return
		}
		b.mu.Lock()
		ref, ok := b.references[req.Version]
		b.mu.Unlock()
		if !ok || time.Since(ref.At) > 15*time.Minute {
			browserFail(w, local, errors.New("选择已过期，请刷新目录后重新选择"))
			return
		}
		if e := ref.Ref.Check(p); e != nil {
			browserFail(w, local, e)
			return
		}
		source = ref.Ref.SnapshotPath()
		selectedRef = ref.Ref
	}
	var historyID string
	switch req.Action {
	case "mkdir", "create":
		if !toolbox.BrowserName(req.Name) {
			e = errors.New("名称不合法，请不要包含路径或特殊字符")
			break
		}
		// Create before entering inline rename. Check the actual directory, including
		// hidden entries and entries on other pages. Both writes refuse replacement.
		ext := ""
		if req.Action == "create" {
			ext = filepath.Ext(req.Name)
		}
		for n := 1; ; n++ {
			if r.Context().Err() != nil {
				return
			}
			name := req.Name
			if n > 1 {
				name = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(req.Name, ext), n, ext)
			}
			target := filepath.Join(req.Path, name)
			if !local {
				target = strings.TrimPrefix(strings.TrimSuffix(req.Path, "/")+"/"+name, "/")
			}
			dst, _, err := b.resolve(r, local, true, target)
			if err != nil {
				e = err
				break
			}
			if b.transferConflict(w, dst) {
				return
			}
			canRetry := req.AutoName && n < 10000
			if canRetry {
				if _, err := os.Lstat(dst); err == nil {
					continue
				}
			}
			kind := "folder"
			if req.Action == "create" {
				e = fileType.create(r.Context(), dst)
				kind = browserKind(name)
			} else {
				e = toolbox.BrowserMkdir(dst)
			}
			if e != nil {
				if canRetry && errors.Is(e, os.ErrExist) {
					continue
				}
				break
			}
			if req.Action == "create" {
				b.invalidateFileParents(filepath.Dir(dst))
				if fileType.launch != nil {
					send(w, map[string]any{"OK": true, "Launched": true})
					return
				}
			} else {
				b.invalidateDirectoryListings(dst)
			}
			send(w, map[string]any{"OK": true, "Name": name, "Path": target, "Kind": kind})
			return
		}
	case "rename":
		if !toolbox.BrowserName(req.Name) {
			e = errors.New("名称不合法")
			break
		}
		target := filepath.Join(filepath.Dir(req.Path), req.Name)
		dst, _, err := b.resolve(r, local, true, target)
		if err != nil {
			e = err
			break
		}
		if b.transferConflict(w, dst) {
			return
		}
		defer b.invalidateDirectoryListings(source, dst)
		e = renameBrowserItem(r.Context(), selectedRef, p, dst)
		if e == nil && local {
			historyID = b.rememberFileOperation(r.Context(), true, []toolbox.BrowserTransferChange{{Source: p, Target: dst}})
		}
	case "move":
		dst, _, err := b.resolve(r, local, true, req.Target)
		if err != nil {
			e = err
			break
		}
		if b.transferConflict(w, dst) {
			return
		}
		defer b.invalidateDirectoryListings(source, dst)
		e = toolbox.BrowserMove(p, dst)
	case "delete":
		defer b.invalidateDirectoryListings(source)
		e = toolbox.BrowserDelete(r.Context(), p, req.Permanent)
	default:
		e = errors.New("不支持此操作")
	}
	if e != nil {
		browserFail(w, local, e)
		return
	}
	if historyID != "" {
		send(w, map[string]any{"OK": true, "History": historyID})
		return
	}
	send(w, map[string]bool{"OK": true})
}
func (b *fileBrowser) upload(w http.ResponseWriter, r *http.Request, local bool) {
	name := r.URL.Query().Get("name")
	if !toolbox.BrowserName(name) {
		fail(w, errors.New("上传文件名不合法"))
		return
	}
	path := r.URL.Query().Get("path")
	target := filepath.Join(path, name)
	if !local {
		target = strings.TrimPrefix(strings.TrimSuffix(path, "/")+"/"+name, "/")
	}
	b.operations.Lock()
	defer b.operations.Unlock()
	p, _, e := b.resolve(r, local, true, target)
	if e != nil {
		browserFail(w, local, e)
		return
	}
	defer b.invalidateFileParents(filepath.Dir(p))
	r.Body = http.MaxBytesReader(w, r.Body, 32<<30)
	ctx, finish := b.operations.AllowEdits(r.Context(), p)
	defer finish()
	e = toolbox.BrowserUpload(ctx, p, r.Body)
	if e != nil {
		browserFail(w, local, e)
		return
	}
	send(w, map[string]bool{"OK": true})
}
func (b *fileBrowser) content(w http.ResponseWriter, r *http.Request, local bool, action string) {
	path := r.URL.Query().Get("path")
	p, scope, e := b.resolve(r, local, false, path)
	if e != nil {
		browserFail(w, local, e)
		return
	}
	f, e := toolbox.BrowseOpen(p)
	if e != nil {
		browserFail(w, local, e)
		return
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() {
		http.Error(w, "不是普通文件", 400)
		return
	}
	if scope != nil {
		if _, e = scope.Resolve(path, false); e != nil {
			browserFail(w, false, e)
			return
		}
	}
	if action == "thumb" {
		b.thumbnail(w, r, f, st, true, false, explorerLocationsAllowed(r, local))
		return
	}
	if action == "media-play" {
		b.playBrowserMedia(w, r, f, st, local)
		return
	}
	if action == "media-play.m3u8" || action == "media-play.ts" {
		b.playBrowserHLS(w, r, f, st, local, action == "media-play.m3u8")
		return
	}
	if action == "video-preview" {
		b.hoverBrowserVideo(w, r, f, st, local)
		return
	}
	if action == "image-preview" {
		b.previewBrowserImage(w, r, f, st, local)
		return
	}
	if action == "text" {
		if st.Size() > 1<<20 {
			http.Error(w, "文本超过1MiB，请下载查看", 400)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.Copy(w, f)
		return
	}
	head := make([]byte, 512)
	n, _ := f.Read(head)
	f.Seek(0, 0)
	detected := http.DetectContentType(head[:n])
	kind := browserFileKind(f, st)
	contentType := mime.TypeByExtension(filepath.Ext(st.Name()))
	inline := false
	if kind == "image" {
		inline = true
		if !strings.HasPrefix(contentType, "image/") {
			contentType = "image/" + strings.TrimPrefix(strings.ToLower(filepath.Ext(st.Name())), ".")
		}
	}
	if strings.HasPrefix(detected, "image/") && (kind == "image") {
		contentType = detected
		inline = true
	}
	if kind == "video" || kind == "audio" {
		inline = true
		if kind == "video" {
			contentType = browserVideoMIME(st.Name())
		}
		if !strings.HasPrefix(contentType, kind+"/") {
			contentType = "application/octet-stream"
		}
	}
	if kind == "pdf" && bytes.HasPrefix(head[:n], []byte("%PDF-")) {
		contentType = "application/pdf"
		inline = true
	}
	if !inline || r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": st.Name()}))
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	policy := "default-src 'none'; frame-ancestors 'self'"
	if !inline {
		policy += "; sandbox"
	}
	w.Header().Set("Content-Security-Policy", policy)
	if kind == "video" && r.URL.Query().Get("download") != "1" {
		w.Header().Set("ETag", fmt.Sprintf("\"%x-%x\"", st.ModTime().UnixNano(), st.Size()))
		r = fairBrowserVideoRange(r, st.Size(), local)
	}
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}
func (b *fileBrowser) thumbnail(w http.ResponseWriter, r *http.Request, f *os.File, st os.FileInfo, persist, small, allowShell bool) {
	kind := browserFileKind(f, st)
	if kind != "image" && kind != "video" {
		http.Error(w, "无缩略图", http.StatusNotFound)
		return
	}
	key, state := browserMediaKey(f, st), b.mediaState()
	nativeCover := kind == "video" && allowShell && !networkSizePath(f.Name())
	if kind == "video" {
		// Don't reuse old first-second frames or share Shell output with guests.
		if nativeCover {
			key += "\x00video-shell-v1"
		} else {
			key += "\x00video-poster-v2"
		}
	} else {
		// Earlier full-size JPEG thumbnails ignored EXIF orientation.
		switch strings.ToLower(filepath.Ext(st.Name())) {
		case ".jpg", ".jpeg", ".jfif", ".jpe":
			key += "\x00jpeg-oriented-v1"
		}
	}
	iconKey := key
	side := 0
	if small {
		key += "\x00bin-list"
	} else if kind == "image" && persist {
		if raw := r.URL.Query().Get("size"); raw != "" {
			side = browserThumbnailSide(raw)
			if side == 0 {
				http.Error(w, "缩略图尺寸无效", http.StatusBadRequest)
				return
			}
			key = sizedThumbnailKey(key, side)
		}
	}
	// Already-authorized hits need no job, decoder, or disk cache access.
	if r.Context().Err() != nil {
		return
	}
	if cached, ok := state.thumbnails.get(key); ok {
		w.Header().Set("Content-Type", "image/jpeg")
		w.Write(cached)
		return
	}
	generation := state.thumbnailSettings.generation.Load()
	memGeneration := state.thumbnails.revision()
	writeDisk := false
	// A search may surface dozens of unrelated folders at once. A tiny
	// decorative cover must never force full-size decoding or make a normal
	// thumbnail request share a failed speculative job.
	cover := side == 96 && r.URL.Query().Get("cover") == "1"
	jobKey := key
	if cover {
		jobKey += "\x00search-cover"
	}
	data := state.thumbnailJobs.load(r.Context(), jobKey, func(ctx context.Context) []byte {
		// Reuse an existing icon, but a list preview must never replace it.
		cached, ok := state.thumbnails.get(key)
		if !ok && (small || cover) {
			cached, ok = state.thumbnails.get(iconKey)
		}
		if ok {
			return cached
		}
		if persist {
			if cover {
				if cached, ok := b.diskThumbnail(iconKey); ok {
					return cached
				}
			}
			if cached, ok := b.diskThumbnail(key); ok {
				state.thumbnails.store(memGeneration, key, cached, len(cached))
				return cached
			}
		}
		select {
		case b.thumbSlots <- struct{}{}:
			defer func() { <-b.thumbSlots }()
		case <-ctx.Done():
			return nil
		}
		if ctx.Err() != nil {
			return nil
		}
		var result []byte
		if side != 0 {
			result = state.smallerThumbnail(iconKey, side)
		}
		if len(result) == 0 {
			result = b.makeBrowserThumbnail(ctx, f, st, kind, small, nativeCover, side, cover)
		}
		if len(result) > 0 && ctx.Err() == nil && generation == state.thumbnailSettings.generation.Load() {
			state.thumbnails.store(memGeneration, key, result, len(result))
			writeDisk = persist
		}
		return result
	})
	if r.Context().Err() != nil {
		return
	}
	if len(data) == 0 {
		http.Error(w, "无缩略图", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if _, err := w.Write(data); err == nil && writeDisk {
		// Deliver the complete image before disk I/O. No decoder slot or
		// detached write worker is kept alive during cache maintenance.
		_ = http.NewResponseController(w).Flush()
		b.writeDiskThumbnail(key, data, generation)
	}
}

func (b *fileBrowser) makeBrowserThumbnail(ctx context.Context, f *os.File, st os.FileInfo, kind string, small, nativeCover bool, side int, cover bool) []byte {
	state := b.mediaState()
	var data []byte
	if kind == "image" && st.Size() <= 128<<20 {
		maxW, maxH := 640, 480
		if small {
			maxW, maxH = 96, 96
		} else if side != 0 {
			maxW, maxH = side, side
		}
		reader := binImageReader{ctx, f}
		var header jpegHeader
		cfg, encoding, e := image.DecodeConfig(io.TeeReader(reader, &header))
		f.Seek(0, 0)
		var src image.Image
		orientation := 1
		if e == nil && encoding == "jpeg" {
			if small {
				src, orientation = binExifPreview(jpegHeaderTIFF(header))
			} else {
				if data := fastBrowserJPEGWithHeader(ctx, f, st.Size(), maxW, maxH, cfg, header); len(data) != 0 {
					return data
				}
				orientation = jpegHeaderOrientation(header)
			}
		}
		// Reuse cached tiles and scaled JPEGs above. For costly formats try
		// the next cover candidate instead of allocating the original bitmap.
		if cover && (e != nil || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 2_000_000) {
			return nil
		}
		if src == nil && e == nil && st.Size() <= 32<<20 && cfg.Width > 0 && cfg.Height > 0 && int64(cfg.Width)*int64(cfg.Height) <= 24_000_000 {
			src, _, _ = image.Decode(reader)
		}
		if ctx.Err() != nil {
			return nil
		}
		if src != nil {
			data = renderBrowserThumbnailSize(src, maxW, maxH, orientation)
		}
		if !cover && len(data) == 0 && (e != nil || cfg.Width > 0 && cfg.Height > 0 && int64(cfg.Width)*int64(cfg.Height) <= 120_000_000) {
			// Read the real encoding, including WebP stored under a .jpg/.png name.
			format := toolbox.BrowserImageFormat(f)
			if format != "" {
				select {
				case state.imageSlots <- struct{}{}:
				case <-ctx.Done():
					return nil
				}
				ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
				if small {
					data, _ = toolbox.BrowserSmallImageThumbnail(ctx, b.imageThumbnailProgram(), f, format)
				} else if side != 0 {
					data, _ = toolbox.BrowserSizedImageThumbnail(ctx, b.imageThumbnailProgram(), f, format, side)
				} else {
					data, _ = toolbox.BrowserImageThumbnail(ctx, b.imageThumbnailProgram(), f, format)
				}
				cancel()
				<-state.imageSlots
			}
		}
	} else if kind == "video" {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		if nativeCover {
			data = readVideoCover(ctx, f, st)
		}
		if len(data) == 0 && ctx.Err() == nil {
			info, known := state.info.get(browserMediaKey(f, st))
			// Reuse the duration displayed on the card. Keep the fast path
			// for small Recycle Bin rows when duration is not known.
			if !known && !small {
				probeCtx, stop := context.WithTimeout(ctx, 3*time.Second)
				info, _ = b.probeBrowserMedia(probeCtx, f, st)
				stop()
			}
			if ctx.Err() == nil {
				data, _ = toolbox.BrowserVideoPoster(ctx, b.thumbnailProgram(), f, info.Duration, small)
			}
		}
	}
	return data
}

func renderBrowserThumbnail(src image.Image, small bool, orientation int) []byte {
	maxW, maxH := 640, 480
	if small {
		maxW, maxH = 96, 96
	}
	return renderBrowserThumbnailSize(src, maxW, maxH, orientation)
}

func renderBrowserThumbnailSize(src image.Image, maxW, maxH, orientation int) []byte {
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width > maxW || height > maxH {
		ratio := min(float64(maxW)/float64(width), float64(maxH)/float64(height))
		width = max(1, int(float64(width)*ratio))
		height = max(1, int(float64(height)*ratio))
	}
	rect := image.Rect(0, 0, width, height)
	if orientation >= 5 {
		rect = image.Rect(0, 0, height, width)
	}
	dst := image.NewRGBA(rect)
	if reduced, ok := src.(interface {
		drawThumbnail(*image.RGBA, int, int, int)
	}); ok {
		reduced.drawThumbnail(dst, width, height, orientation)
	} else {
		drawBrowserThumbnail(dst, src, width, height, orientation)
	}
	var out bytes.Buffer
	jpeg.Encode(&out, dst, &jpeg.Options{Quality: 78})
	return out.Bytes()
}

func drawBrowserThumbnail(dst *image.RGBA, src image.Image, width, height, orientation int) {
	bounds := src.Bounds()
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			r, g, blue, alpha := src.At(bounds.Min.X+x*bounds.Dx()/width, bounds.Min.Y+y*bounds.Dy()/height).RGBA()
			white := uint32(65535) - alpha
			dx, dy := x, y
			if orientation != 1 {
				dx, dy = binOrientedPoint(x, y, width, height, orientation)
			}
			dst.SetRGBA(dx, dy, color.RGBA{uint8((r + white) >> 8), uint8((g + white) >> 8), uint8((blue + white) >> 8), 255})
		}
	}
}

func (b *fileBrowser) thumbnailProgram() string {
	// Use the user's saved program first; the browser is its own workspace.
	for _, program := range b.thumbnailConfig().ffmpeg {
		if found, e := exec.LookPath(program); e == nil {
			return found
		}
	}
	return toolbox.BrowserFFmpegProgram()
}

func (b *fileBrowser) imageThumbnailProgram() string {
	for _, program := range b.thumbnailConfig().magick {
		if found, err := exec.LookPath(program); err == nil {
			return found
		}
	}
	return toolbox.BrowserImageProgram()
}
