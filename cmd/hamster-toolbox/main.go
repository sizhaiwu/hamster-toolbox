package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	bundled "github.com/sizhaiwu/hamster-toolbox"
	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var assets = bundled.Web

type state struct {
	UpdateIntent          string         `json:",omitempty"`
	UpdatePrompt          string         `json:",omitempty"`
	UILanguage            nativeLanguage `json:",omitempty"`
	Status                string
	TaskID                string
	Config                *toolbox.Config   `json:",omitempty"`
	Tasks                 []toolTaskSummary `json:",omitempty"`
	Completed             []toolTaskSummary `json:",omitempty"`
	HistoryID, RetryOf    string
	Error                 string
	Total, Done           int
	Logs                  []string
	LogCursor             int `json:",omitempty"`
	LogRetained           int `json:",omitempty"`
	Items                 []toolbox.Item
	Result                toolbox.Result
	PlanID                string
	Tool                  string
	Actionable, Conflicts int
	Operation             *toolbox.OperationProgress `json:",omitempty"`
}
type server struct {
	stopping  atomic.Bool
	dockerMu  sync.Mutex
	docker    *dockerManager
	serversMu sync.Mutex
	servers   *serverManager
	scheduler *scheduleManager

	taskOwner                *server
	tasksMu                  sync.Mutex
	taskDispatchMu           sync.Mutex
	tasks                    map[string]*server
	completedTasks           []toolTaskSummary
	taskExecutor             taskExecutor
	reserved                 *toolbox.Config
	browser                  *fileBrowser
	mu                       sync.Mutex
	state                    state
	plan                     *toolbox.Plan
	cancel                   context.CancelFunc
	token                    string
	dataDir                  string
	settingsMu               sync.Mutex
	passwordsMu              sync.Mutex
	historyMu                sync.Mutex
	desktopClosing           bool
	updateGate               updateActivity
	desktopTray              bool
	nativeLanguage           atomic.Pointer[nativeLanguage]
	desktopTrayOwner         desktopTrayOwnership
	desktopShutdown          func()
	desktopClientMu          sync.Mutex
	desktopClient            *desktopClientManager
	taskWait                 sync.WaitGroup
	autostartMu              sync.Mutex
	autostart                *autostartManager
	updates                  *releaseChecker
	applicationUpdates       *applicationUpdate
	applicationUpdateContext context.Context
	notesInitMu              sync.Mutex
	notes                    *notesMemory
	notesDraftName           string
}

func (s *server) line(m string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lineLocked(m)
}
func (s *server) lineForTask(taskID, m string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.TaskID == taskID {
		s.lineLocked(m)
	}
}
func (s *server) lineLocked(m string) {
	s.state.LogCursor++
	s.state.Logs = append(s.state.Logs, time.Now().Format("15:04:05")+" "+m)
	if len(s.state.Logs) > 3000 {
		s.state.Logs = s.state.Logs[len(s.state.Logs)-3000:]
	}
}
func (s *server) progress(n, total int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Done = n
	s.state.Total = total
	s.state.Operation = nil
}
func (s *server) operationProgress(p toolbox.OperationProgress) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.Status != "running" || s.state.Tool != p.Tool {
		return
	}
	s.state.Operation = &p
}
func (s *server) busy() bool { return s.state.Status == "scanning" || s.state.Status == "running" }
func send(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, e error) { http.Error(w, e.Error(), 400) }
func (s *server) guard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if s.taskRoot().stopping.Load() {
			http.Error(w, "工具箱正在退出，请稍后重新启动", http.StatusServiceUnavailable)
			return
		}
		if s.token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Toolbox-Token")), []byte(s.token)) != 1 || !workspaceSameOrigin(r) {
			http.Error(w, "无效会话，请从启动时的页面打开", 403)
			return
		}
		next(w, r)
	}
}
func (s *server) api(w http.ResponseWriter, r *http.Request) {
	if s.routeToolTask(w, r) {
		return
	}
	if r.Method != "POST" {
		http.Error(w, "POST required", 405)
		return
	}
	if r.URL.Path == "/api/docker" || strings.HasPrefix(r.URL.Path, "/api/docker/") {
		s.dockerAPI(w, r)
		return
	}
	if r.URL.Path == "/api/servers" || strings.HasPrefix(r.URL.Path, "/api/servers/") {
		s.serversAPI(w, r)
		return
	}
	if r.URL.Path == "/api/schedules" {
		s.scheduleAPI(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/notes/") {
		s.notesAPI(w, r)
		return
	}
	switch r.URL.Path {
	case "/api/workspace-security":
		s.workspaceSecurityAPI(w, r)
	case "/api/desktop-client":
		s.desktopClientAPI(w, r)
	case "/api/desktop-subtitles":
		s.desktopSubtitlesAPI(w, r)
	case "/api/autostart":
		s.autostartAPI(w, r)
	case "/api/task-history", "/api/task-history-detail", "/api/task-history-clear":
		s.taskHistoryAPI(w, r)
	case "/api/cli-commands":
		s.cliCommandsAPI(w, r)
	case "/api/dedupe-info", "/api/dedupe-open":
		s.dedupeAPI(w, r)
	case "/api/passwords", "/api/password-get", "/api/password-save", "/api/password-delete":
		s.passwordAPI(w, r)
	case "/api/password-memory", "/api/password-memory-save":
		s.passwordMemoryAPI(w, r)
	case "/api/video-commands", "/api/native-commands":
		s.videoCommands(w, r)
	case "/api/info":
		send(w, appInfo())
	case "/api/version-update":
		s.versionUpdateAPI(w, r)
	case "/api/application-update":
		s.applicationUpdateAPI(w, r)
	case "/api/defaults":
		send(w, struct {
			toolbox.Config
			Platform               string
			PasswordVaultSupported bool
			WorkerSuggestions      map[string]toolbox.WorkerAdvice
		}{toolbox.DefaultConfig(), runtime.GOOS, runtime.GOOS == "windows", toolbox.WorkerSuggestions()})
	case "/api/number-info":
		var c toolbox.Config
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		if e := json.NewDecoder(r.Body).Decode(&c); e != nil {
			fail(w, e)
			return
		}
		info, e := toolbox.InspectNumbering(r.Context(), c)
		if e != nil {
			fail(w, e)
			return
		}
		send(w, info)
	case "/api/captions":
		if s.browser == nil || !explorerLocationsAllowed(r, true) {
			http.NotFound(w, r)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		s.browser.captionAPI(w, r, true)
	case "/api/cache-clear", "/api/cache-info", "/api/cache-location", "/api/cache-open", "/api/cache-prune":
		if s.browser == nil {
			fail(w, fmt.Errorf("资源管理器尚未就绪"))
			return
		}
		s.mediaCacheAPI(w, r)
	case "/api/sharing-status", "/api/sharing-save", "/api/sharing-folders":
		if s.browser == nil {
			fail(w, fmt.Errorf("共享服务尚未就绪"))
			return
		}
		switch r.URL.Path {
		case "/api/sharing-status":
			send(w, s.browser.status())
		case "/api/sharing-save":
			if err := s.browser.saveSharing(r); err != nil {
				fail(w, err)
				return
			}
			send(w, s.browser.status())
		case "/api/sharing-folders":
			s.browser.list(w, r, true)
		}
	case "/api/settings":
		s.settingsMu.Lock()
		p, e := s.loadPreferences()
		s.settingsMu.Unlock()
		if e != nil {
			fail(w, e)
			return
		}
		if p.ListVideoPreview == "" {
			p.ListVideoPreview = "hover"
			// Respect the previous Explorer switch until a general preference is set.
			if s.browser != nil {
				if old, _ := s.browser.loadExplorerPreferences(); old != nil && old.HoverPreview != nil && !*old.HoverPreview {
					p.ListVideoPreview = "off"
				}
			}
		}
		send(w, p)
	case "/api/save-settings":
		var c toolbox.Config
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		if e := json.NewDecoder(r.Body).Decode(&c); e != nil {
			fail(w, e)
			return
		}
		p, e := s.saveWorkspace(c)
		if e != nil {
			fail(w, e)
			return
		}
		send(w, p)
	case "/api/ui-settings":
		var change struct {
			CloseDialogOnBackdrop *bool
			UILanguage            *string
			UITheme               *string
			UIAccent              *string
			UIFont                *string
			BrowserAutoPlay       *bool
			AutoHideMediaBars     *bool
			BrowserMuted          *bool
			RememberPlayback      *bool
			RestoreTabs           *bool
			DefaultPlayer         *string
			TextOpenMode          *string
			ImagePreviewMode      *string
			VideoPreviewMode      *string
			ListVideoPreview      *string
			ListVideoQuality      *string
			ListVideoSeconds      *int
			FontScale             *int
			ThumbnailCacheMB      *int
			SheetCacheMB          *int
			SheetDiskMB           *int
			MetadataDiskMB        *int
			CacheRetentionDays    *int
			SidebarCollapsed      *bool
			ArchiveAdvancedOpen   *bool
			TaskPopup             *bool
			TaskSound             *bool
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if e := decoder.Decode(&change); e != nil {
			fail(w, e)
			return
		}
		if change.DefaultPlayer != nil && *change.DefaultPlayer != "browser" && *change.DefaultPlayer != "mpv" {
			fail(w, fmt.Errorf("默认播放器无效"))
			return
		}
		if change.UILanguage != nil && !validUILanguage(*change.UILanguage) {
			fail(w, fmt.Errorf("界面语言无效"))
			return
		}
		if change.UITheme != nil && !validUITheme(*change.UITheme) {
			fail(w, fmt.Errorf("界面主题无效"))
			return
		}
		if change.UIAccent != nil && !validUIAccent(*change.UIAccent) {
			fail(w, fmt.Errorf("强调色无效"))
			return
		}
		if change.UIFont != nil && !validUIFont(*change.UIFont) {
			fail(w, fmt.Errorf("界面字体无效"))
			return
		}
		if change.TextOpenMode != nil && *change.TextOpenMode != "editor" && *change.TextOpenMode != "system" {
			fail(w, fmt.Errorf("文本打开方式无效"))
			return
		}
		if change.ListVideoSeconds != nil && (*change.ListVideoSeconds < 1 || *change.ListVideoSeconds > 15) {
			fail(w, fmt.Errorf("预览时长须为 1–15 秒"))
			return
		}
		if change.ListVideoQuality != nil && !validListVideoQuality(*change.ListVideoQuality) {
			fail(w, fmt.Errorf("预览尺寸无效"))
			return
		}
		if change.ListVideoPreview != nil && !validListVideoPreview(*change.ListVideoPreview) {
			fail(w, fmt.Errorf("默认预览方式无效"))
			return
		}
		for _, mode := range []*string{change.ImagePreviewMode, change.VideoPreviewMode} {
			if mode != nil && !validMediaPreviewMode(*mode) {
				fail(w, fmt.Errorf("默认预览方式无效"))
				return
			}
		}
		if change.FontScale != nil && !validUIFontScale(*change.FontScale) {
			fail(w, fmt.Errorf("字号无效"))
			return
		}
		if change.SheetCacheMB != nil && (*change.SheetCacheMB < 0 || *change.SheetCacheMB > 256) {
			fail(w, fmt.Errorf("自动预览缓存须为 0–256 MB"))
			return
		}
		if change.MetadataDiskMB != nil && (*change.MetadataDiskMB < 0 || *change.MetadataDiskMB > 128) {
			fail(w, fmt.Errorf("媒体信息缓存须为 0–128 MB"))
			return
		}
		if change.CacheRetentionDays != nil && !validCacheAge(*change.CacheRetentionDays) {
			fail(w, fmt.Errorf("缓存保留天数无效"))
			return
		}
		if change.SheetDiskMB != nil && (*change.SheetDiskMB < 0 || *change.SheetDiskMB > 4096) {
			fail(w, fmt.Errorf("自动预览磁盘缓存上限须为 0–4096 MB"))
			return
		}
		if change.ThumbnailCacheMB != nil && (*change.ThumbnailCacheMB < 0 || *change.ThumbnailCacheMB > 4096) {
			fail(w, fmt.Errorf("缩略图缓存须为 0–4096 MB"))
			return
		}
		s.settingsMu.Lock()
		p, e := s.loadPreferences()
		if e == nil {
			if change.UILanguage != nil {
				p.UILanguage = *change.UILanguage
			}
			if change.UITheme != nil {
				p.UITheme = *change.UITheme
			}
			if change.UIAccent != nil {
				p.UIAccent = *change.UIAccent
			}
			if change.UIFont != nil {
				p.UIFont = *change.UIFont
			}
			if change.SidebarCollapsed != nil {
				p.SidebarCollapsed = *change.SidebarCollapsed
			}
			if change.ArchiveAdvancedOpen != nil {
				p.ArchiveAdvancedOpen = *change.ArchiveAdvancedOpen
			}
			if change.TaskPopup != nil {
				p.TaskPopup = change.TaskPopup
			}
			if change.TaskSound != nil {
				p.TaskSound = change.TaskSound
			}
			if change.CloseDialogOnBackdrop != nil {
				p.CloseDialogOnBackdrop = change.CloseDialogOnBackdrop
			}
			if change.BrowserAutoPlay != nil {
				p.BrowserAutoPlay = change.BrowserAutoPlay
			}
			if change.AutoHideMediaBars != nil {
				p.AutoHideMediaBars = change.AutoHideMediaBars
			}
			if change.BrowserMuted != nil {
				p.BrowserMuted = change.BrowserMuted
			}
			if change.RememberPlayback != nil {
				p.RememberPlayback = change.RememberPlayback
			}
			if change.RestoreTabs != nil {
				p.RestoreTabs = change.RestoreTabs
			}
			if change.DefaultPlayer != nil {
				p.DefaultPlayer = *change.DefaultPlayer
			}
			if change.TextOpenMode != nil {
				p.TextOpenMode = *change.TextOpenMode
			}
			if change.ImagePreviewMode != nil {
				p.ImagePreviewMode = *change.ImagePreviewMode
			}
			if change.VideoPreviewMode != nil {
				p.VideoPreviewMode = *change.VideoPreviewMode
			}
			if change.ListVideoPreview != nil {
				p.ListVideoPreview = *change.ListVideoPreview
			}
			if change.ListVideoQuality != nil {
				p.ListVideoQuality = *change.ListVideoQuality
			}
			if change.ListVideoSeconds != nil {
				p.ListVideoSeconds = *change.ListVideoSeconds
			}
			if change.FontScale != nil {
				p.FontScale = *change.FontScale
			}
			if change.ThumbnailCacheMB != nil {
				p.ThumbnailCacheMB = change.ThumbnailCacheMB
			}
			if change.SheetCacheMB != nil {
				p.SheetCacheMB = change.SheetCacheMB
			}
			if change.SheetDiskMB != nil {
				p.SheetDiskMB = change.SheetDiskMB
			}
			if change.MetadataDiskMB != nil {
				p.MetadataDiskMB = change.MetadataDiskMB
			}
			if change.CacheRetentionDays != nil {
				p.CacheRetentionDays = *change.CacheRetentionDays
			}
			e = s.writePreferences(p)
			if e == nil && change.UILanguage != nil {
				s.setNativeLanguage(nativeLanguageFor(p.UILanguage))
			}
		}
		s.settingsMu.Unlock()
		if e != nil {
			fail(w, e)
			return
		}
		if s.browser != nil {
			if change.SheetCacheMB != nil {
				s.browser.mediaState().sheets.resize(s.browser.thumbnailConfig().sheetMB << 20)
			}
			if change.ThumbnailCacheMB != nil || change.SheetDiskMB != nil || change.MetadataDiskMB != nil || change.CacheRetentionDays != nil {
				s.browser.trimDiskCache()
			}
		}
		send(w, p)
	case "/api/dependencies":
		var req struct {
			Config toolbox.Config
			Verify bool
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		if e := json.NewDecoder(r.Body).Decode(&req); e != nil {
			fail(w, e)
			return
		}
		if !toolbox.ToolExists(req.Config.Tool) {
			fail(w, fmt.Errorf("未知工具"))
			return
		}
		send(w, toolbox.CheckDependencies(r.Context(), req.Config, req.Verify))
	case "/api/state":
		var req struct {
			Summary, OmitLogs, NativeLanguage bool
			LogTaskID                         string
			LogCursor                         int
		}
		if e := json.NewDecoder(r.Body).Decode(&req); e != nil {
			fail(w, e)
			return
		}
		s.mu.Lock()
		snapshot := s.state
		if req.NativeLanguage {
			snapshot.UILanguage = s.nativeLocale()
		}
		if req.Summary {
			snapshot.Items = nil
			// A cursor counts entries since this task started, including
			// entries that have rolled out of the 3000-entry log window.
			// Old clients, new tasks and missed windows get a full snapshot.
			if req.OmitLogs {
				snapshot.Logs = nil
				snapshot.LogCursor = 0
			} else if req.LogTaskID != "" && req.LogTaskID == snapshot.TaskID &&
				req.LogCursor > 0 && req.LogCursor <= snapshot.LogCursor {
				if added := snapshot.LogCursor - req.LogCursor; added < len(snapshot.Logs) {
					snapshot.LogRetained = len(snapshot.Logs) - added
					snapshot.Logs = snapshot.Logs[snapshot.LogRetained:]
				}
			}
		}
		snapshot.Logs = append([]string{}, snapshot.Logs...)
		s.mu.Unlock()
		snapshot.Tasks = s.taskSummaries()
		snapshot.Completed = s.taskCompletions()
		if req.NativeLanguage && s.applicationUpdates != nil && desktopLoopback(r) {
			u := s.applicationUpdates.snapshot()
			snapshot.UpdatePrompt = u.PromptID
			if u.Ready && !u.Busy && u.State == "ready" {
				if u.Scheduled {
					snapshot.UpdateIntent = "scheduled"
				} else if u.Mode == updateIdleMode {
					snapshot.UpdateIntent = "idle"
				}
			}
		}
		send(w, snapshot)
	case "/api/preview":
		s.preview(w, r)
	case "/api/browse":
		var req struct{ Path, Kind string }
		if e := json.NewDecoder(r.Body).Decode(&req); e != nil {
			fail(w, e)
			return
		}
		if req.Path == "" {
			drives := browserLocations()
			send(w, map[string]interface{}{"Path": "", "Parent": "", "Dirs": drives, "Files": []string{}})
			return
		}
		p, e := filepath.Abs(req.Path)
		if e != nil {
			fail(w, e)
			return
		}
		entries, e := os.ReadDir(p)
		if e != nil {
			fail(w, e)
			return
		}
		dirs := []string{}
		files := []string{}
		for _, d := range entries {
			if d.IsDir() && d.Type()&os.ModeSymlink == 0 {
				dirs = append(dirs, filepath.Join(p, d.Name()))
			} else if req.Kind != "directory" && d.Type()&os.ModeSymlink == 0 {
				ext := strings.ToLower(filepath.Ext(d.Name()))
				info, _ := d.Info()
				if req.Kind == "file" || req.Kind == "program" && info != nil && selectableProgram(d.Name(), info) || req.Kind == "font" && (ext == ".ttf" || ext == ".ttc" || ext == ".otf") {
					files = append(files, filepath.Join(p, d.Name()))
				}
			}
		}
		parent := filepath.Dir(p)
		if parent == p {
			parent = ""
		}
		send(w, map[string]interface{}{"Path": p, "Parent": parent, "Dirs": dirs, "Files": files})
	case "/api/plan":
		var req struct {
			toolbox.Config
			RetryTaskID string
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
		if e := json.NewDecoder(r.Body).Decode(&req); e != nil {
			fail(w, e)
			return
		}
		c := req.Config
		s.mu.Lock()
		if s.busy() || s.taskRoot().desktopClosing {
			s.mu.Unlock()
			fail(w, fmt.Errorf("已有任务正在运行"))
			return
		}
		if s.taskOwner != nil && c.Tool != s.state.Tool {
			s.mu.Unlock()
			fail(w, fmt.Errorf("工具与任务入口不一致"))
			return
		}
		if err := s.taskConflict(c); err != nil {
			s.mu.Unlock()
			fail(w, err)
			return
		}
		s.reserved = &c
		ctx, cancel := context.WithCancel(context.Background())
		s.cancel = cancel
		s.plan = nil
		s.state = state{TaskID: randomID(), Config: publicTaskConfig(c), Status: "scanning", Tool: c.Tool, RetryOf: req.RetryTaskID, Logs: []string{}, Items: []toolbox.Item{}}
		taskID := s.state.TaskID
		s.taskRoot().taskWait.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.taskRoot().taskWait.Done()
			defer cancel()
			var p *toolbox.Plan
			var e error
			if req.RetryTaskID != "" {
				var sources []string
				sources, e = s.remainingHistorySources(ctx, req.RetryTaskID, c)
				if e == nil {
					p, e = toolbox.BuildRemainingPlan(ctx, c, sources, s.line)
				}
			} else {
				p, e = toolbox.BuildPlan(ctx, c, s.line)
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if e != nil {
				s.state.Status = "error"
				if ctx.Err() != nil {
					s.state.Status = "cancelled"
				}
				s.state.Error = e.Error()
				return
			}
			s.plan = p
			s.reserved = &p.Config
			s.state.Status = "ready"
			s.state.PlanID = randomID()
			s.state.Total = len(p.Items)
			for _, it := range p.Items {
				if it.Conflict != "" {
					s.state.Conflicts++
				} else {
					s.state.Actionable++
				}
			}
			s.state.Items = p.Items
			if len(s.state.Items) > 1000 {
				s.state.Items = s.state.Items[:1000]
			}
		}()
		send(w, map[string]any{"ok": true, "TaskID": taskID})
	case "/api/execute":
		var req struct{ PlanID string }
		if e := json.NewDecoder(r.Body).Decode(&req); e != nil {
			fail(w, e)
			return
		}
		s.mu.Lock()
		if s.busy() || s.taskRoot().desktopClosing || s.state.Status != "ready" || req.PlanID == "" || req.PlanID != s.state.PlanID {
			s.mu.Unlock()
			fail(w, fmt.Errorf("请先重新预览"))
			return
		}
		p := s.plan
		if err := s.taskConflict(p.Config); err != nil {
			s.mu.Unlock()
			fail(w, err)
			return
		}
		if e := toolbox.CheckReady(p); e != nil {
			s.mu.Unlock()
			fail(w, e)
			return
		}
		journal, historyErr := s.newTaskJournal(p, s.state.PlanID, s.state.RetryOf)
		if historyErr != nil {
			s.mu.Unlock()
			fail(w, fmt.Errorf("无法保存任务记录，请检查数据目录：%w", historyErr))
			return
		}
		if journal != nil {
			s.state.HistoryID = journal.meta.ID
		}
		ctx, cancel := context.WithCancel(context.Background())
		s.cancel = cancel
		s.state.Status = "running"
		s.state.Done = 0
		s.state.Operation = nil
		s.taskRoot().taskWait.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.taskRoot().taskWait.Done()
			defer cancel()
			runCtx := toolbox.WithOperationProgress(ctx, s.operationProgress)
			res := s.runTask(runCtx, p, s.line, s.progress, journal.observe)
			s.mu.Lock()
			s.state.Result = res
			s.state.Operation = nil
			s.state.Status = "finished"
			if ctx.Err() != nil {
				s.state.Status = "cancelled"
			}
			snapshot := s.state
			snapshot.Logs = append([]string{}, s.state.Logs...)
			s.mu.Unlock()
			s.recordTaskCompletion(snapshot)
			if e := journal.finish(snapshot); e != nil {
				s.lineForTask(snapshot.TaskID, "任务历史保存失败："+e.Error())
			}
			if e := s.pruneTaskHistory(false); e != nil {
				s.lineForTask(snapshot.TaskID, "历史记录清理失败："+e.Error())
			}
		}()
		send(w, map[string]bool{"ok": true})
	case "/api/cancel":
		var req struct{ TaskID string }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
			fail(w, err)
			return
		}
		s.mu.Lock()
		if req.TaskID != "" && req.TaskID != s.state.TaskID {
			s.mu.Unlock()
			fail(w, fmt.Errorf("任务已改变，请刷新状态后重试"))
			return
		}
		if s.cancel != nil {
			s.cancel()
		}
		s.mu.Unlock()
		send(w, map[string]bool{"ok": true})
	case "/api/log":
		s.mu.Lock()
		defer s.mu.Unlock()
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, strings.Join(s.state.Logs, "\n"))
	default:
		http.NotFound(w, r)
	}
}
func randomID() string {
	b := make([]byte, 24)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b)
}
func main() {
	if len(os.Args) > 1 && os.Args[1] == "apply-app-update" {
		if err := applyApplicationUpdate(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	if len(os.Args) > 1 && os.Args[1] == "cli" {
		release, _, err := prepareDesktop("", false, true)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		code := cliMain(os.Args[2:])
		release()
		os.Exit(code)
	}
	port := flag.Int("port", 0, "本地监听端口，0 为自动分配")
	container := flag.Bool("container", os.Getenv("HAMSTER_CONTAINER") == "1", "容器模式：监听所有容器网卡；仅将管理端口发布到宿主机回环地址")
	healthcheck := flag.Bool("healthcheck", false, "检查本机 -port 指定的服务健康状态并退出")
	noOpen := flag.Bool("no-open", false, "不自动打开浏览器")
	tray := flag.Bool("tray", desktopMode == "true", "在系统托盘运行（Windows）")
	dataDir := flag.String("data", "", "任务日志目录")
	showVersion := flag.Bool("version", false, "显示版本并退出")
	checkTools := flag.Bool("check-tools", false, "检查随包依赖并输出 JSON")
	selfTest := flag.Bool("self-test", false, "在临时目录测试随包组件，不启动界面")
	flag.Parse()
	if *healthcheck {
		if err := checkServiceHealth(*port); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if *container {
		*noOpen, *tray = true, false
		_ = os.Setenv("HAMSTER_CONTAINER", "1")
	}
	if *showVersion {
		fmt.Printf("Hamster Toolbox %s (%s)\n", appVersion, appInfo()["Platform"])
		return
	}
	if *checkTools || *selfTest {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		deps := toolbox.CheckPortableBundle(ctx)
		ready := true
		warning := toolbox.PortableBundleWarning(toolsManifestSHA256)
		if warning != "" {
			ready = false
		}
		for _, d := range deps {
			if !d.Available {
				ready = false
			}
		}
		if *checkTools {
			json.NewEncoder(os.Stdout).Encode(map[string]any{"Version": appVersion, "Ready": ready, "Warning": warning, "Dependencies": deps})
		}
		if !ready {
			if warning != "" {
				fmt.Fprintln(os.Stderr, warning)
			}
			if *selfTest {
				for _, d := range deps {
					if !d.Available {
						fmt.Fprintln(os.Stderr, d.Name+": "+d.Message)
					}
				}
			}
			os.Exit(1)
		}
		if *selfTest {
			if e := toolbox.SelfTestPortable(ctx, func(s string) { fmt.Println(s) }); e != nil {
				fmt.Fprintln(os.Stderr, e)
				os.Exit(1)
			}
			fmt.Println("PASS: portable bundle self-test")
		}
		return
	}
	exe, _ := os.Executable()
	if *dataDir == "" {
		if userDir, e := os.UserConfigDir(); e == nil {
			*dataDir = filepath.Join(userDir, "hamster-toolbox")
		} else {
			*dataDir = filepath.Join(filepath.Dir(exe), "data")
		}
	}
	lang := readNativeLanguage(*dataDir)
	releaseDesktop, existingDesktop, desktopErr := prepareDesktop(*dataDir, *tray, *noOpen)
	if desktopErr != nil {
		lang.desktopError(lang.failure(desktopErr))
		return
	}
	if existingDesktop {
		return
	}
	defer releaseDesktop()
	releaseData, lockErr := acquireDataDirectory(*dataDir)
	if lockErr != nil {
		if *tray {
			lang.desktopError(lang.failure(lockErr))
			return
		}
		fmt.Fprintln(os.Stderr, lang.failure(lockErr))
		os.Exit(1)
	}
	defer releaseData()
	toolbox.ProtectDataDirectory(*dataDir)
	color, restoreConsole := enableConsoleColor()
	defer restoreConsole()
	console := startupConsole{out: os.Stdout, color: color, language: lang}
	s := &server{token: randomID(), dataDir: *dataDir, desktopTray: *tray, state: state{Status: "idle", Logs: []string{}, Items: []toolbox.Item{}}}
	s.setNativeLanguage(lang)
	browser, e := newFileBrowser(*dataDir, s.token)
	s.browser = browser
	browser.updateGate = &s.updateGate
	sharingErr := e
	mux := s.httpHandler()
	browser.workspace = newRemoteWorkspace(s, mux)
	if sharingErr == nil {
		sharingErr = browser.startSavedSharing()
	}
	listener, e := net.Listen("tcp", managementAddress(*port, *container))
	if e != nil {
		if *tray {
			lang.desktopError(fmt.Sprintf(lang.text("无法开启本机端口 %d：%v"), *port, e))
			return
		}
		failure := startupConsole{out: os.Stderr, language: lang}
		failure.listenFailure(*port, e)
		os.Exit(1)
	}
	s.scheduler = newScheduleManager(s.dataDir)
	defer s.closeServers()
	s.scheduler.start()
	defer s.scheduler.stop()
	url := managementURL(listener.Addr().(*net.TCPAddr).Port, s.token)
	browserMessage := "已跳过自动打开 · 请使用下方链接"
	var browserErr error
	if !*noOpen {
		browserMessage, browserErr = s.openInterface(url)
	}
	console.ready(url, s.dataDir, browserMessage, browserErr, sharingErr, browser)
	if *container {
		console.status("33", "容器模式", "管理接口监听容器网卡；请仅映射到宿主机 127.0.0.1，勿直接公开管理端口或会话链接")
	}
	httpServer := &http.Server{Handler: s.updateGate.track(mux, false), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 * 1024}
	s.desktopShutdown = func() { s.drainHTTP(httpServer) }
	updateContext, cancelUpdates := context.WithCancel(context.Background())
	defer cancelUpdates()
	s.applicationUpdateContext = updateContext
	s.applicationUpdates = newApplicationUpdate(s.dataDir, publicReleaseChecker)
	s.applicationUpdates.downloadIdle = s.desktopCanExit
	go s.applicationUpdates.run(updateContext)
	if *tray {
		if e := runDesktopTray(url, s, httpServer, listener); e != nil {
			s.nativeLocale().desktopError(e.Error())
		}
		s.drainHTTP(httpServer)
		s.finishServiceShutdown()
		return
	}
	interrupt, stopInterrupt := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopInterrupt()
	httpStopped := make(chan struct{})
	go func() { <-interrupt.Done(); s.drainHTTP(httpServer); close(httpStopped) }()
	if e := httpServer.Serve(listener); e != nil && e != http.ErrServerClosed {
		console.status("31", "服务停止", e.Error())
		os.Exit(1)
	}
	if interrupt.Err() != nil {
		<-httpStopped
	} else {
		s.drainHTTP(httpServer)
	}
	s.finishServiceShutdown()
}
