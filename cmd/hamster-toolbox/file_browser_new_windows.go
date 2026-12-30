package main

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"unsafe"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func init() { readShellNewTypes = windowsNewTypes }

func newRegText(key registry.Key, value string) string {
	s, _, _ := key.GetStringValue(value)
	return strings.TrimSpace(s)
}
func newRegDefault(path string) string {
	k, err := registry.OpenKey(registry.CLASSES_ROOT, path, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	return newRegText(k, "")
}
func newExpand(path string) string {
	if strings.Contains(path, "%") {
		if expanded, err := registry.ExpandString(path); err == nil {
			return expanded
		}
	}
	return path
}

var newIndirectString = windows.NewLazySystemDLL("shlwapi.dll").NewProc("SHLoadIndirectString")

func newDisplayText(s string) string {
	if strings.HasPrefix(s, "@") {
		src, err := windows.UTF16PtrFromString(s)
		if err != nil {
			return ""
		}
		var buf [512]uint16
		hr, _, _ := newIndirectString.Call(uintptr(unsafe.Pointer(src)), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0)
		if hr != 0 {
			return ""
		}
		s = windows.UTF16ToString(buf[:])
	}
	return strings.TrimSpace(shellLabel.Replace(s))
}

func newExtensionOK(ext string) bool {
	return len(ext) > 1 && len(ext) <= 64 && ext[0] == '.' && ext != ".library-ms" && ext != ".url" && toolbox.BrowserName("file"+ext)
}

func newLocalFile(path string) bool {
	if !filepath.IsAbs(path) || networkSizePath(path) {
		return false
	}
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && toolbox.BrowserReadableChild(path)
}

func newTemplate(file string) string {
	file = strings.Trim(newExpand(file), "\"")
	if filepath.IsAbs(file) {
		return filepath.Clean(file)
	}
	if !filepath.IsLocal(file) {
		return ""
	}
	for _, base := range []string{`%APPDATA%\Microsoft\Windows\Templates`, `%ProgramData%\Microsoft\Windows\Templates`, `%SystemRoot%\ShellNew`} {
		if candidate := filepath.Join(newExpand(base), file); newLocalFile(candidate) {
			return candidate
		}
	}
	return ""
}

// Some application updates move a whole template directory to another
// drive but leave a few old registrations behind. Only use a unique,
// matching directory containing another working registered template.
func resolveNewTemplates(items map[string]shellNewType) {
	dirs := map[string]string{}
	unresolved := map[string]string{}
	for ext, item := range items {
		if item.template == "" {
			continue
		}
		dir := filepath.Dir(item.template)
		if networkSizePath(dir) {
			delete(items, ext)
			continue
		}
		if len(dir) <= 3 {
			if !newLocalFile(item.template) {
				delete(items, ext)
			}
			continue
		}
		key := strings.ToLower(dir[2:])
		if !newLocalFile(item.template) {
			unresolved[ext] = key
			continue
		}
		if prior, ok := dirs[key]; ok && !strings.EqualFold(prior, dir) {
			dirs[key] = ""
		} else {
			dirs[key] = dir
		}
	}
	for ext, key := range unresolved {
		item := items[ext]
		candidate := filepath.Join(dirs[key], filepath.Base(item.template))
		if dirs[key] == "" || !newLocalFile(candidate) {
			delete(items, ext)
			continue
		}
		item.template = candidate
		item.Key = shellKey(item.Key + candidate)
		items[ext] = item
	}
}

// Parse a registered application command into separate arguments before
// inserting the destination. Never evaluate a command supplied by the page.
func newApplication(command string) ([]string, bool) {
	if strings.TrimSpace(command) == "" {
		return nil, false
	}
	args, err := windows.DecomposeCommandLine(newExpand(command))
	if err != nil || len(args) == 0 || !strings.EqualFold(filepath.Ext(args[0]), ".exe") || networkSizePath(args[0]) {
		return nil, false
	}
	if !newLocalFile(args[0]) {
		base := filepath.Base(args[0])
		alternative := newRegDefault(`Applications\` + base + `\shell\open\command`)
		if alternative == "" {
			return nil, false
		}
		fields, err := windows.DecomposeCommandLine(newExpand(alternative))
		if err != nil || len(fields) == 0 || !strings.EqualFold(filepath.Base(fields[0]), base) || !newLocalFile(fields[0]) {
			return nil, false
		}
		args[0] = fields[0]
	}
	if shellScriptHost(args[0]) {
		return nil, false
	}
	return args, true
}

func shellScriptHost(path string) bool {
	switch strings.ToLower(filepath.Base(path)) {
	case "cmd.exe", "powershell.exe", "pwsh.exe", "wscript.exe", "cscript.exe", "mshta.exe", "rundll32.exe":
		return true
	}
	return false
}

func newShellCommand(args []string, dst string) *exec.Cmd {
	// Replace in a single pass so a literal %1 or %L in a folder name survives.
	replace := strings.NewReplacer("%1", dst, "%L", dst, "%l", dst)
	params := make([]string, len(args)-1)
	hasPath := false
	for i, arg := range args[1:] {
		params[i] = replace.Replace(arg)
		hasPath = hasPath || params[i] != arg
	}
	cmd := exec.Command(args[0], params...)
	cmd.Dir = filepath.Dir(args[0])
	// Some registered applications accept only a document type and use the
	// working directory as their destination. The wizard gets an absolute path.
	if !hasPath && !networkSizePath(dst) {
		cmd.Dir = filepath.Dir(dst)
	}
	return cmd
}

func newLauncher(args []string) func(string) error {
	return func(dst string) error {
		if !newLocalFile(args[0]) {
			return errors.New("应用程序不可用，请检查安装位置")
		}
		if dir, err := os.Stat(filepath.Dir(dst)); err != nil || !dir.IsDir() {
			return errors.New("新建位置不可用，请刷新目录")
		}
		cmd := newShellCommand(args, dst)
		if err := cmd.Start(); err != nil {
			return err
		}
		go cmd.Wait()
		return nil
	}
}

func newRegistration(ext string) (shellNewType, bool) {
	var item shellNewType
	prog := newRegDefault(ext)
	if prog == "" || strings.ContainsAny(prog, `\/`) {
		return item, false
	}
	k, err := registry.OpenKey(registry.CLASSES_ROOT, ext+`\`+prog+`\ShellNew`, registry.READ)
	if err != nil {
		k, err = registry.OpenKey(registry.CLASSES_ROOT, ext+`\ShellNew`, registry.READ)
	}
	if err != nil {
		return item, false
	}
	defer k.Close()
	if cfg, err := registry.OpenKey(k, "Config", registry.QUERY_VALUE); err == nil {
		_, _, flag := cfg.GetValue("IsFolder", nil)
		cfg.Close()
		if flag == nil {
			return item, false
		}
	}
	item.Extension = ext
	item.Label = newDisplayText(newRegText(k, "MenuText"))
	if item.Label == "" {
		item.Label = newDisplayText(newRegDefault(prog))
	}
	if item.Label == "" {
		item.Label = newDisplayText(newRegText(k, ""))
	}
	if item.Label == "" {
		item.Label = strings.ToUpper(ext[1:]) + " 文件"
	}
	_, kind, dataErr := k.GetValue("Data", nil)
	command := newRegText(k, "Command")
	template := newRegText(k, "FileName")
	var identity string
	switch {
	case command != "":
		args, ok := newApplication(command)
		if !ok {
			return item, false
		}
		item.launch = newLauncher(args)
		item.Application = true
		identity = strings.Join(args, "\x00")
	case dataErr == nil:
		switch kind {
		case registry.BINARY:
			item.data, _, err = k.GetBinaryValue("Data")
		case registry.SZ, registry.EXPAND_SZ:
			var data string
			data, _, err = k.GetStringValue("Data")
			item.data = []byte(data)
		default:
			return item, false
		}
		if err != nil {
			return item, false
		}
		identity = shellKey(string(item.data))
	case template != "":
		item.template = newTemplate(template)
		if item.template == "" {
			return item, false
		}
		identity = item.template
	default:
		if _, _, err = k.GetValue("NullFile", nil); err != nil {
			return item, false
		}
	}
	item.Key = shellKey(ext + "\x00" + prog + "\x00" + identity)
	return item, true
}

func addPackageNewTypes(items map[string]shellNewType, root, pkg string, manifest []byte) {
	if !bytes.Contains(manifest, []byte("ShellNewFileName")) {
		return
	}
	dec := xml.NewDecoder(bytes.NewReader(manifest))
	for {
		token, err := dec.Token()
		if err != nil {
			return
		}
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "FileType" {
			continue
		}
		var spec struct {
			Template  string `xml:"ShellNewFileName,attr"`
			Display   string `xml:"ShellNewDisplayName,attr"`
			Extension string `xml:",chardata"`
		}
		if dec.DecodeElement(&spec, &start) != nil {
			return
		}
		ext := strings.ToLower(strings.TrimSpace(spec.Extension))
		if !newExtensionOK(ext) || ext == ".lnk" || !filepath.IsLocal(spec.Template) {
			continue
		}
		if _, exists := items[ext]; exists {
			continue
		}
		file := filepath.Join(root, spec.Template)
		if !newLocalFile(file) {
			continue
		}
		name := spec.Display
		if strings.HasPrefix(name, "ms-resource:") {
			name = "@{" + pkg + "?" + name + "}"
		}
		label := newDisplayText(name)
		if label == "" {
			label = newDisplayText(newRegDefault(newRegDefault(ext)))
		}
		if label == "" {
			label = strings.ToUpper(ext[1:]) + " 文件"
		}
		items[ext] = shellNewType{Key: shellKey(ext + "\x00" + file), Extension: ext, Label: label, template: file}
	}
}

func readPackageNewTypes(items map[string]shellNewType) {
	k, err := registry.OpenKey(registry.CLASSES_ROOT, `Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages`, registry.READ)
	if err != nil {
		return
	}
	defer k.Close()
	packages, _ := k.ReadSubKeyNames(-1)
	for _, pkg := range packages {
		sub, err := registry.OpenKey(k, pkg, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		root := newRegText(sub, "PackageRootFolder")
		sub.Close()
		if !filepath.IsAbs(root) || networkSizePath(root) {
			continue
		}
		f, err := os.Open(filepath.Join(root, "AppxManifest.xml"))
		if err != nil {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(f, 4<<20))
		f.Close()
		if err == nil && len(data) < 4<<20 {
			addPackageNewTypes(items, root, pkg, data)
		}
	}
}

func windowsNewTypes() []shellNewType {
	byExt := make(map[string]shellNewType)
	names, _ := registry.CLASSES_ROOT.ReadSubKeyNames(-1)
	for _, name := range names {
		ext := strings.ToLower(name)
		if !newExtensionOK(ext) || ext == ".lnk" || ext == ".txt" {
			continue
		}
		if item, ok := newRegistration(ext); ok {
			byExt[ext] = item
		}
	}
	resolveNewTemplates(byExt)
	readPackageNewTypes(byExt)
	// Text uses the existing empty-document action, even without Notepad.
	delete(byExt, ".txt")
	result := make([]shellNewType, 0, len(byExt)+1)
	for _, item := range byExt {
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Extension < result[j].Extension })
	if system, err := windows.GetSystemDirectory(); err == nil {
		args := []string{filepath.Join(system, "rundll32.exe"), filepath.Join(system, "appwiz.cpl") + ",NewLinkHere", "%1"}
		result = append(result, shellNewType{Key: shellKey("shortcut-wizard"), Label: "快捷方式", Extension: ".lnk", Application: true, launch: newLauncher(args)})
	}
	return result
}
