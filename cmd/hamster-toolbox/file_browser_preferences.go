package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Explorer settings belong to the local owner, never to a shared-folder guest.
// They live alongside the other settings, independently of the browser's port.
type explorerBinLayout struct {
	View, Sort, Order string
	Size              int
	Widths            map[string]int `json:"Widths,omitempty"`
	Columns           []string       `json:"Columns,omitempty"`
}

type explorerPreferences struct {
	BinLayout        *explorerBinLayout      `json:"binLayout,omitempty"`
	ShellPins        []string                `json:"shellPins,omitempty"`
	ShellPinHints    explorerShellPinHints   `json:"shellPinHints,omitempty"`
	Display          map[string]string       `json:"display,omitempty"`
	Workspace        *explorerSavedWorkspace `json:"workspace,omitempty"`
	DetachedTabs     *explorerSavedWorkspace `json:"detachedWorkspace,omitempty"`
	FolderLayouts    []explorerFolderLayout  `json:"folderLayouts,omitempty"`
	RememberLayouts  *bool                   `json:"rememberLayouts,omitempty"`
	AutoPhotoFolders bool                    `json:"autoPhotoFolders,omitempty"`
	Version          int                     `json:"version"`
	View             string                  `json:"view"`
	TileSize         int                     `json:"tileSize"`
	TileGap          *int                    `json:"tileGap,omitempty"`
	PhotoGap         *int                    `json:"photoGap,omitempty"`
	ListDensity      string                  `json:"listDensity,omitempty"`
	GroupEntries     *bool                   `json:"groupEntries,omitempty"`
	InlineFolders    bool                    `json:"inlineFolders,omitempty"`
	ShowHidden       *bool                   `json:"showHidden,omitempty"`
	ShowExtensions   *bool                   `json:"showExtensions,omitempty"`
	ShowThumbnails   *bool                   `json:"showThumbnails,omitempty"`
	DoubleClickUp    bool                    `json:"doubleClickUp,omitempty"`
	ListColumns      *[]string               `json:"listColumns,omitempty"`
	ListColumnWidths map[string]int          `json:"listColumnWidths,omitempty"`
	Shortcuts        map[string][]string     `json:"shortcuts,omitempty"`
	Favorites        []string                `json:"favorites"`
	NetworkLocations []string                `json:"networkLocations,omitempty"`
	PageSize         int                     `json:"pageSize"`
	ShowAll          bool                    `json:"showAll,omitempty"`
	Sort             string                  `json:"sort"`
	Order            string                  `json:"order"`
	SidebarCollapsed bool                    `json:"sidebarCollapsed"`
	SidebarGroups    map[string]bool         `json:"sidebarGroups,omitempty"`
	DetailsPane      bool                    `json:"detailsPane,omitempty"`
	DetailsWidth     int                     `json:"detailsWidth,omitempty"`
	DetailsHeight    int                     `json:"detailsHeight,omitempty"`
	PreviewHeight    int                     `json:"previewHeight,omitempty"`
	HoverPreview     *bool                   `json:"hoverPreview,omitempty"`
}

type explorerPreferenceChange struct {
	BinLayout        *explorerBinLayout      `json:"binLayout"`
	ShellPins        *[]string               `json:"shellPins"`
	ShellPinHints    *explorerShellPinHints  `json:"shellPinHints"`
	Display          map[string]string       `json:"display"`
	ForgetLayouts    bool                    `json:"forgetLayouts"`
	Workspace        *explorerSavedWorkspace `json:"workspace"`
	DetachedTabs     *explorerSavedWorkspace `json:"detachedWorkspace"`
	FolderLayout     *explorerFolderLayout   `json:"folderLayout"`
	RememberLayouts  *bool                   `json:"rememberLayouts"`
	AutoPhotoFolders *bool                   `json:"autoPhotoFolders"`
	View             *string                 `json:"view"`
	TileSize         *int                    `json:"tileSize"`
	TileGap          *int                    `json:"tileGap"`
	PhotoGap         *int                    `json:"photoGap"`
	ListDensity      *string                 `json:"listDensity"`
	GroupEntries     *bool                   `json:"groupEntries"`
	InlineFolders    *bool                   `json:"inlineFolders"`
	ShowHidden       *bool                   `json:"showHidden"`
	ShowExtensions   *bool                   `json:"showExtensions"`
	ShowThumbnails   *bool                   `json:"showThumbnails"`
	DoubleClickUp    *bool                   `json:"doubleClickUp"`
	ListColumns      *[]string               `json:"listColumns"`
	ListColumnWidths *map[string]int         `json:"listColumnWidths"`
	Shortcuts        map[string][]string     `json:"shortcuts"`
	Favorites        *[]string               `json:"favorites"`
	PageSize         *int                    `json:"pageSize"`
	ShowAll          *bool                   `json:"showAll"`
	Sort             *string                 `json:"sort"`
	Order            *string                 `json:"order"`
	SidebarCollapsed *bool                   `json:"sidebarCollapsed"`
	SidebarGroups    map[string]bool         `json:"sidebarGroups"`
	DetailsPane      *bool                   `json:"detailsPane"`
	DetailsWidth     *int                    `json:"detailsWidth"`
	DetailsHeight    *int                    `json:"detailsHeight"`
	PreviewHeight    *int                    `json:"previewHeight"`
	HoverPreview     *bool                   `json:"hoverPreview"`
}

const maxExplorerFolderLayouts = 200

// Presentation only. The Shell worker resolves commands against the full
// current selection and never accepts these cached labels or command IDs.
type explorerShellPinHint struct {
	Key, Type, Label, Parent, ParentKey string
	Deferred                            bool
}

type explorerShellPinHints []explorerShellPinHint

const maxShellPinHints = 32

// Discard malformed cache entries without losing preferences or new pins.
func (h *explorerShellPinHints) UnmarshalJSON(data []byte) error {
	var rows []json.RawMessage
	*h = nil
	// Even 32 fully escaped pairs of 80-character labels fit below 96 KiB.
	if len(data) > 96<<10 || json.Unmarshal(data, &rows) != nil {
		return nil
	}
	for _, row := range rows[max(0, len(rows)-maxShellPinHints):] {
		var entry explorerShellPinHint
		d := json.NewDecoder(bytes.NewReader(row))
		d.DisallowUnknownFields()
		if d.Decode(&entry) == nil {
			*h = append(*h, entry)
		}
	}
	return nil
}

var shellPinType = regexp.MustCompile(`^\.[a-z0-9_-]{1,16}$`)

func validShellPinLabel(s string) bool {
	return s != "" && s == strings.TrimSpace(s) && utf8.RuneCountInString(s) <= 80 &&
		!strings.ContainsAny(s, "\\/:\"'“”‘’«»「」『』") && strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) == -1
}

func (p *explorerPreferences) filterShellPinHints() {
	var kept explorerShellPinHints
	seen := make(map[[2]string]bool)
	// Newer hints win. A stale update from another window cannot restore an
	// unpinned command or discard the cache for a different file type.
	for _, h := range slices.Backward(p.ShellPinHints) {
		if !shellPinType.MatchString(h.Type) || !validShellPinLabel(h.Label) {
			continue
		}
		prefix := ""
		h.ParentKey = ""
		if h.Parent != "" {
			if h.Deferred || !validShellPinLabel(h.Parent) {
				continue
			}
			prefix = "\x00" + h.Parent
			h.ParentKey = fmt.Sprintf("%x", sha256.Sum256([]byte(prefix)))
		}
		if !slices.Contains(p.ShellPins, h.Key) && (h.ParentKey == "" || !slices.Contains(p.ShellPins, h.ParentKey)) {
			continue
		}
		id := [2]string{h.Type, h.Key}
		if seen[id] || h.Key != fmt.Sprintf("%x", sha256.Sum256([]byte(prefix+"\x00"+h.Label))) {
			continue
		}
		seen[id] = true
		kept = append(kept, h)
		if len(kept) == maxShellPinHints {
			break
		}
	}
	slices.Reverse(kept)
	p.ShellPinHints = kept
}

// Store individual changes so concurrent windows do not replace unrelated
// preferences. Values used in styles are limited to known choices or #RRGGBB.
func validDisplaySetting(key, value string) bool {
	switch key {
	case "font":
		if len([]rune(value)) > 64 {
			return false
		}
		for _, r := range value {
			if !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r) && !strings.ContainsRune(" ._-", r) {
				return false
			}
		}
		return true
	case "darkStyle":
		return value == "gray" || value == "black"
	case "material":
		return value == "solid" || value == "soft" || value == "glass" || value == "gradient"
	case "accent":
		if value == "default" || value == "system" {
			return true
		}
		_, err := strconv.ParseUint(strings.TrimPrefix(value, "#"), 16, 24)
		return len(value) == 7 && value[0] == '#' && err == nil
	case "tint", "opacity":
		n, err := strconv.Atoi(value)
		return err == nil && n >= 0 && n <= 100 && strconv.Itoa(n) == value
	case "scale":
		return value == "90" || value == "100" || value == "110" || value == "125"
	case "folders":
		return value == "first" || value == "always" || value == "mixed"
	case "dates":
		return value == "short" || value == "full"
	case "units":
		return value == "binary" || value == "decimal"
	case "dotfiles", "protected", "network", "sizes", "single", "hover", "checks", "status", "across", "swipe", "tabs", "tools", "toolsFirst", "recent":
		return value == "on" || value == "off"
	}
	return false
}

type explorerFolderLayout struct {
	Path   string                  `json:"path"`
	Layout *explorerLayoutSnapshot `json:"layout"` // nil removes the saved entry.
}

type explorerLayoutSnapshot struct {
	SortGroup    string `json:"sortGroup,omitempty"`
	SortFolders  string `json:"sortFolders,omitempty"`
	SortChildren bool   `json:"sortChildren,omitempty"`
	View         string `json:"view"`
	Sort         string `json:"sort"`
	Order        string `json:"order"`
	TileSize     int    `json:"tileSize"`
	TileGap      int    `json:"tileGap"`
	PhotoGap     int    `json:"photoGap"`
	ListDensity  string `json:"listDensity,omitempty"`
}

// Store overrides only. The UI owns the command catalog and default bindings.
// An empty array deliberately disables a command; an empty map resets all.
var explorerActionID = regexp.MustCompile(`^[a-z][a-zA-Z0-9]{0,31}$`)
var explorerKeyChord = regexp.MustCompile(`^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|F[1-9]|F1[0-2]|Arrow(Up|Down|Left|Right)|PageUp|PageDown|Tab|Home|End|Insert|Delete|Backspace|Enter)$`)

func validExplorerShortcuts(overrides map[string][]string) bool {
	if len(overrides) > 64 {
		return false
	}
	seen := make(map[string]bool)
	for id, keys := range overrides {
		if !explorerActionID.MatchString(id) || keys == nil || len(keys) > 3 {
			return false
		}
		for _, key := range keys {
			if !explorerKeyChord.MatchString(key) || seen[key] {
				return false
			}
			seen[key] = true
		}
	}
	return true
}

func updateExplorerFolderLayout(p *explorerPreferences, change explorerFolderLayout) error {
	if len(change.Path) > 4*4096 || !filepath.IsAbs(change.Path) || strings.ContainsFunc(change.Path, unicode.IsControl) {
		return errors.New("目录布局需要完整的目录路径")
	}
	change.Path = filepath.Clean(change.Path)
	if layout := change.Layout; layout != nil {
		switch layout.SortGroup {
		case "", "none", "sort", "name", "type", "modified", "size", "extension":
		default:
			return errors.New("分组依据无效")
		}
		switch layout.SortFolders {
		case "", "first", "always", "mixed":
		default:
			return errors.New("文件夹顺序无效")
		}
		if _, _, _, err := browserListOptions(layout.Sort, layout.Order, 0); err != nil {
			return err
		}
		if layout.Sort == "" || layout.Order == "" || !validExplorerLayout(layout.View) || layout.TileSize < 140 || layout.TileSize > 420 || layout.TileGap < 0 || layout.TileGap > 32 || layout.PhotoGap < 0 || layout.PhotoGap > 32 || !validExplorerListDensity(layout.ListDensity) {
			return errors.New("目录布局设置无效")
		}
	}
	kept := p.FolderLayouts[:0]
	for _, saved := range p.FolderLayouts {
		if saved.Path != change.Path && (runtime.GOOS != "windows" || !strings.EqualFold(saved.Path, change.Path)) {
			kept = append(kept, saved)
		}
	}
	if change.Layout != nil {
		kept = append(kept, change)
	}
	if len(kept) > maxExplorerFolderLayouts {
		kept = kept[len(kept)-maxExplorerFolderLayouts:]
	}
	p.FolderLayouts = kept
	return nil
}

func (b *fileBrowser) readExplorerPreferences() (*explorerPreferences, error) {
	data, err := os.ReadFile(filepath.Join(b.dataDir, "explorer.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取资源管理器设置失败：%w", err)
	}
	var p explorerPreferences
	if err = json.Unmarshal(data, &p); err != nil || p.Version != 1 {
		return nil, errors.New("资源管理器设置文件损坏或版本不支持，已保留原文件")
	}
	if err = validateExplorerPreferences(&p); err != nil {
		return nil, fmt.Errorf("资源管理器设置无效，已保留原文件：%w", err)
	}
	return &p, nil
}

func (b *fileBrowser) loadExplorerPreferences() (*explorerPreferences, error) {
	b.explorerSettings.Lock()
	defer b.explorerSettings.Unlock()
	return b.readExplorerPreferences()
}

func validExplorerLayout(view string) bool {
	switch view {
	case "grid", "list", "compact", "columns", "photos":
		return true
	default:
		return false
	}
}

func validExplorerListDensity(density string) bool {
	return density == "" || density == "compact" || density == "standard" || density == "spacious"
}

func validExplorerColumn(column string) bool {
	switch column {
	case "duration", "size", "modified", "created", "type", "extension", "attributes", "target", "image-size", "count", "total-count", "location":
		return true
	}
	return false
}

func validateExplorerPreferences(p *explorerPreferences) error {
	p.filterShellPinHints()
	for key, value := range p.Display {
		if !validDisplaySetting(key, value) {
			return errors.New("目录布局设置无效")
		}
	}
	// Version 1 files created before these controls used the defaults below.
	var err error
	p.Sort, p.Order, p.PageSize, err = browserListOptions(p.Sort, p.Order, p.PageSize)
	if err != nil {
		return err
	}
	if !validExplorerLayout(p.View) {
		return errors.New("资源管理器布局无效")
	}
	if !validExplorerListDensity(p.ListDensity) {
		return errors.New("列表密度设置无效")
	}
	if p.TileSize < 140 || p.TileSize > 420 {
		return errors.New("图标大小应在 140 到 420 之间")
	}
	// Shares of the available width or viewport height, in basis points.
	// Zero restores automatic sizing without clearing the other dimensions.
	if p.DetailsWidth < 0 || p.DetailsWidth > 10000 || p.DetailsHeight < 0 || p.DetailsHeight > 5500 || p.PreviewHeight < 0 || p.PreviewHeight > 7000 {
		return errors.New("预览与详情尺寸无效")
	}
	if p.TileGap != nil && (*p.TileGap < 0 || *p.TileGap > 32) {
		return errors.New("图标间距应在 0 到 32 之间")
	}
	if p.PhotoGap != nil && (*p.PhotoGap < 0 || *p.PhotoGap > 32) {
		return errors.New("照片间距应在 0 到 32 之间")
	}
	if p.ListColumns != nil {
		seen := map[string]bool{}
		for _, column := range *p.ListColumns {
			if !validExplorerColumn(column) {
				return errors.New("详细列表列设置无效")
			}
			if seen[column] {
				return errors.New("详细列表列设置重复")
			}
			seen[column] = true
		}
	}
	for column, width := range p.ListColumnWidths {
		minWidth := 52
		if column == "name" {
			minWidth = 116
		} else if !validExplorerColumn(column) {
			return errors.New("详细列表列名无效")
		}
		if width < minWidth || width > 1200 {
			return errors.New("详细列表列宽超出范围")
		}
	}
	if len(p.Favorites) > 20 {
		return errors.New("快速访问最多添加 20 个目录")
	}
	seen := map[string]bool{}
	favorites := []string{}
	for _, path := range p.Favorites {
		if len(path) > 32768 || !filepath.IsAbs(path) || strings.ContainsFunc(path, unicode.IsControl) {
			return errors.New("快速访问目录需要完整的本机路径")
		}
		// Do not stat: an unplugged disk or temporarily offline share is still a favorite.
		path = filepath.Clean(path)
		key := path
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if !seen[key] {
			seen[key] = true
			favorites = append(favorites, path)
		}
	}
	p.Favorites = favorites
	return nil
}

func (b *fileBrowser) saveExplorerPreferences(r *http.Request) (*explorerPreferences, error) {
	var change explorerPreferenceChange
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&change); err != nil {
		return nil, errors.New("资源管理器设置格式不正确")
	}
	b.explorerSettings.Lock()
	defer b.explorerSettings.Unlock()
	p, err := b.readExplorerPreferences()
	if err != nil {
		return nil, err // Never overwrite a damaged settings file with empty favorites.
	}
	if p == nil {
		p = &explorerPreferences{Version: 1, View: "grid", TileSize: 180, Favorites: []string{}}
	}
	// Partial updates prevent a view change in another tab from clearing favorites.
	if change.Workspace != nil {
		if err = validateSavedWorkspace(change.Workspace); err != nil {
			return nil, err
		}
		p.Workspace = change.Workspace
	}
	if change.DetachedTabs != nil {
		if err = validateSavedWorkspace(change.DetachedTabs); err != nil {
			return nil, err
		}
		p.DetachedTabs = change.DetachedTabs
	}
	if layout := change.BinLayout; layout != nil {
		if !explorerLocationsAllowed(r, true) || layout.View != "icons" && layout.View != "details" || layout.Size < 1 || layout.Size > 4 || layout.Order != "asc" && layout.Order != "desc" {
			return nil, errors.New("操作参数无效")
		}
		minimum := map[string]int{"Name": 116, "Location": 90, "DeletedAt": 96, "Bytes": 64}
		for column, width := range layout.Widths {
			if minWidth, ok := minimum[column]; !ok || width < minWidth || width > 1200 {
				return nil, errors.New("操作参数无效")
			}
		}
		if _, ok := minimum[layout.Sort]; !ok {
			return nil, errors.New("操作参数无效")
		}
		if layout.Columns != nil {
			seen := map[string]bool{"Name": true}
			for _, column := range layout.Columns {
				if seen[column] || minimum[column] == 0 {
					return nil, errors.New("回收站列设置无效")
				}
				seen[column] = true
			}
			if len(seen) != len(minimum) {
				return nil, errors.New("回收站列设置无效")
			}
		}
		p.BinLayout = layout
	}
	if change.ShellPins != nil {
		if !explorerLocationsAllowed(r, true) || len(*change.ShellPins) > 12 {
			return nil, errors.New("操作参数无效")
		}
		for _, key := range *change.ShellPins {
			if len(key) != 64 || strings.Trim(key, "0123456789abcdef") != "" {
				return nil, errors.New("操作参数无效")
			}
		}
		p.ShellPins = *change.ShellPins
	}
	if change.ShellPinHints != nil {
		if !explorerLocationsAllowed(r, true) {
			return nil, errors.New("操作参数无效")
		}
		p.ShellPinHints = append(p.ShellPinHints, (*change.ShellPinHints)...)
	}
	if change.Display != nil {
		if p.Display == nil {
			p.Display = make(map[string]string)
		}
		for key, value := range change.Display {
			p.Display[key] = value
		}
	}
	if change.ForgetLayouts {
		p.FolderLayouts = nil
	}
	if change.FolderLayout != nil {
		if err = updateExplorerFolderLayout(p, *change.FolderLayout); err != nil {
			return nil, err
		}
	}
	if change.RememberLayouts != nil {
		p.RememberLayouts = change.RememberLayouts
	}
	if change.AutoPhotoFolders != nil {
		p.AutoPhotoFolders = *change.AutoPhotoFolders
	}
	if change.View != nil {
		p.View = *change.View
	}
	if change.TileSize != nil {
		p.TileSize = *change.TileSize
	}
	if change.TileGap != nil {
		p.TileGap = change.TileGap
	}
	if change.PhotoGap != nil {
		p.PhotoGap = change.PhotoGap
	}
	if change.ListDensity != nil {
		p.ListDensity = *change.ListDensity
	}
	if change.GroupEntries != nil {
		p.GroupEntries = change.GroupEntries
	}
	if change.InlineFolders != nil {
		p.InlineFolders = *change.InlineFolders
	}
	if change.ShowHidden != nil {
		p.ShowHidden = change.ShowHidden
	}
	if change.ShowExtensions != nil {
		p.ShowExtensions = change.ShowExtensions
	}
	if change.ShowThumbnails != nil {
		p.ShowThumbnails = change.ShowThumbnails
	}
	if change.DoubleClickUp != nil {
		p.DoubleClickUp = *change.DoubleClickUp
	}
	if change.ListColumns != nil {
		p.ListColumns = change.ListColumns
	}
	if change.ListColumnWidths != nil {
		p.ListColumnWidths = *change.ListColumnWidths
	}
	if change.Shortcuts != nil {
		if !validExplorerShortcuts(change.Shortcuts) {
			return nil, errors.New("快捷键设置无效")
		}
		p.Shortcuts = change.Shortcuts
	}
	if change.Favorites != nil {
		p.Favorites = *change.Favorites
	}
	if change.PageSize != nil {
		if !browserPageSizeValid(*change.PageSize) {
			return nil, errors.New("每页条数无效")
		}
		p.PageSize = *change.PageSize
	}
	if change.ShowAll != nil {
		p.ShowAll = *change.ShowAll
	}
	if change.Sort != nil {
		p.Sort = *change.Sort
	}
	if change.Order != nil {
		p.Order = *change.Order
	}
	if change.SidebarCollapsed != nil {
		p.SidebarCollapsed = *change.SidebarCollapsed
	}
	for group, expanded := range change.SidebarGroups {
		switch group {
		case "roots", "system", "quickAccess", "wsl", "network":
		default:
			return nil, errors.New("侧栏分组无效")
		}
		if p.SidebarGroups == nil {
			p.SidebarGroups = make(map[string]bool)
		}
		p.SidebarGroups[group] = expanded
	}
	if change.DetailsPane != nil {
		p.DetailsPane = *change.DetailsPane
	}
	if change.DetailsWidth != nil {
		p.DetailsWidth = *change.DetailsWidth
	}
	if change.DetailsHeight != nil {
		p.DetailsHeight = *change.DetailsHeight
	}
	if change.PreviewHeight != nil {
		p.PreviewHeight = *change.PreviewHeight
	}
	if change.HoverPreview != nil {
		p.HoverPreview = change.HoverPreview
	}
	if err = validateExplorerPreferences(p); err != nil {
		return nil, err
	}
	return b.writeExplorerPreferences(p)
}

func (b *fileBrowser) writeExplorerPreferences(p *explorerPreferences) (*explorerPreferences, error) {
	if err := os.MkdirAll(b.dataDir, 0700); err != nil {
		return nil, fmt.Errorf("保存资源管理器设置失败：%w", err)
	}
	f, err := os.CreateTemp(b.dataDir, ".explorer-*.tmp")
	if err != nil {
		return nil, fmt.Errorf("保存资源管理器设置失败：%w", err)
	}
	defer os.Remove(f.Name())
	data, err := json.MarshalIndent(p, "", "  ")
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(f.Name(), filepath.Join(b.dataDir, "explorer.json"))
	}
	if err != nil {
		return nil, fmt.Errorf("保存资源管理器设置失败：%w", err)
	}
	return p, nil
}
