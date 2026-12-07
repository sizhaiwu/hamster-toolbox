package main

// Public catalogue metadata is read independently of the panel implementation.
// Deployment archives are fetched on demand and are never executed on the host.
import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

const dockerBaotaCatalogURL = "https://download.bt.cn/src/dk_app/apps/apps.json"
const dockerBaotaTemplateBase = "https://download.bt.cn/src/dk_app/apps/templates/"

var dockerTemplateSlugRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$`)

type dockerAppTemplate struct {
	Slug         string
	Fields       []dockerAppParameter
	Dependencies []string
}

func dockerValidateTemplate(t *dockerAppTemplate) error {
	if !dockerTemplateSlugRE.MatchString(t.Slug) || len(t.Fields) > 100 || len(t.Dependencies) > 16 {
		return errors.New("应用模板来源无效")
	}
	seen := map[string]bool{}
	for _, f := range t.Fields {
		if !dockerCatalogEnvRE.MatchString(f.Key) || seen[f.Key] || len(f.Label) > 200 || len(f.Default) > 4096 || len(f.Help) > 2000 {
			return errors.New("应用模板字段无效")
		}
		seen[f.Key] = true
	}
	return nil
}
func dockerPublicTemplateURL(address string) bool {
	if address == dockerBaotaCatalogURL {
		return true
	}
	if !strings.HasPrefix(address, dockerBaotaTemplateBase) || !strings.HasSuffix(address, ".zip") {
		return false
	}
	return dockerTemplateSlugRE.MatchString(strings.TrimSuffix(strings.TrimPrefix(address, dockerBaotaTemplateBase), ".zip"))
}

type dockerPublicApp struct {
	Name        string `json:"appname"`
	Title       string `json:"apptitle"`
	Category    string `json:"appTypeCN"`
	Description string `json:"appdesc"`
	Enabled     int    `json:"appstatus"`
	Home        string `json:"home"`
	Help        string `json:"help"`
	Versions    []struct {
		Major string   `json:"m_version"`
		Minor []string `json:"s_version"`
	} `json:"appversion"`
	Fields []struct {
		Key     string `json:"attr"`
		Label   string `json:"name"`
		Type    string `json:"type"`
		Default any    `json:"default"`
		Help    string `json:"suffix"`
	} `json:"field"`
	Dependencies []struct {
		Names []string `json:"appname"`
	} `json:"depend"`
}

func dockerAppNameKey(s string) string {
	return strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' || r == '_' || r == '.' {
			return -1
		}
		return r
	}, strings.ToLower(s))
}
func dockerMergePublicApps(base dockerCatalogDocument, data []byte) (dockerCatalogDocument, error) {
	var source []dockerPublicApp
	if len(data) > 2*1024*1024 || json.Unmarshal(data, &source) != nil || len(source) == 0 || len(source) > 1000 {
		return base, errors.New("公开应用源格式无效")
	}
	// Keep independently maintained recipes; remove stale source entries on refresh.
	apps := []dockerAppDefinition{}
	keys := map[string]int{}
	ids := map[string]bool{}
	for _, app := range base.Apps {
		if app.Guided {
			continue
		}
		n := len(apps)
		apps = append(apps, app)
		ids[app.ID] = true
		for _, name := range append([]string{app.ID, app.Name}, app.Aliases...) {
			keys[dockerAppNameKey(name)] = n
		}
	}
	enabled := 0
	for _, x := range source {
		if x.Enabled != 1 {
			continue
		}
		enabled++
		if !dockerTemplateSlugRE.MatchString(x.Name) || len(x.Title) == 0 || len(x.Title) > 100 {
			return base, errors.New("公开应用名称无效")
		}
		match, found := keys[dockerAppNameKey(x.Title)]
		if !found {
			match, found = keys[dockerAppNameKey(x.Name)]
		}
		if found {
			if !containsString(apps[match].Aliases, x.Title) {
				apps[match].Aliases = append(apps[match].Aliases, x.Title)
			}
			continue
		}
		id := "bt-" + strings.ToLower(x.Name)
		if len(id) > 63 {
			id = id[:63]
		}
		if ids[id] {
			return base, errors.New("公开应用标识重复")
		}
		ids[id] = true
		t := &dockerAppTemplate{Slug: x.Name}
		for _, d := range x.Dependencies {
			t.Dependencies = append(t.Dependencies, d.Names...)
		}
		for _, f := range x.Fields {
			key := strings.ToUpper(f.Key)
			if key == "DOMAIN" || key == "ALLOW_ACCESS" || key == "CPUS" || key == "MEMORY_LIMIT" {
				continue
			}
			if !dockerCatalogEnvRE.MatchString(key) {
				continue
			}
			value := ""
			if f.Default != nil {
				value = fmt.Sprint(f.Default)
			}
			kind := f.Type
			if kind != "number" && kind != "password" && kind != "email" {
				kind = "text"
			}
			t.Fields = append(t.Fields, dockerAppParameter{Key: key, Label: f.Label, Type: kind, Default: value, Help: f.Help})
		}
		tags := []string{}
		for _, v := range x.Versions {
			if len(v.Minor) == 0 {
				tags = append(tags, v.Major)
			}
			for _, minor := range v.Minor {
				tags = append(tags, v.Major+"."+minor)
			}
		}
		doc := x.Home
		if !strings.HasPrefix(doc, "https://") {
			doc = x.Help
		}
		if !strings.HasPrefix(doc, "https://") {
			doc = "https://docs.bt.cn/user-guide/docker/deployment/app"
		}
		apps = append(apps, dockerAppDefinition{dockerAppCatalogItem: dockerAppCatalogItem{ID: id, Name: x.Title, Category: x.Category, Description: x.Description, Documentation: doc, Tags: tags, FirstSteps: "下载公开部署模板后核对端口、密码及配套服务，再部署到所选 Docker 主机。模板由宝塔应用源提供，应用本身遵循各自许可。"}, Guided: true, Template: t})
	}
	if enabled == 0 {
		return base, errors.New("公开应用源没有启用的应用")
	}
	content, err := json.Marshal(apps)
	if err != nil {
		return base, err
	}
	sum := sha256.Sum256(content)
	out := dockerCatalogDocument{FormatVersion: 1, Revision: "community-" + hex.EncodeToString(sum[:6]), Apps: apps}
	b, err := json.Marshal(out)
	if err != nil {
		return base, err
	}
	return dockerParseCatalog(b)
}
func containsString(values []string, value string) bool {
	for _, v := range values {
		if v == value {
			return true
		}
	}
	return false
}

type dockerTemplateBundle struct {
	YAML, Env, SHA string
	Files          map[string][]byte
	Directories    []string
}

func dockerSafeBundlePath(name string) bool {
	if name == "" || len(name) > 512 || strings.ContainsAny(name, "\\:\x00\r\n") || strings.HasPrefix(name, "/") || path.Clean(name) != name {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." || part == "." || strings.TrimRight(part, ". ") != part {
			return false
		}
		v := strings.ToUpper(strings.SplitN(part, ".", 2)[0])
		if v == "CON" || v == "PRN" || v == "AUX" || v == "NUL" || regexp.MustCompile(`^(COM|LPT)[1-9]$`).MatchString(v) {
			return false
		}
	}
	return true
}
func dockerReadTemplate(data []byte, slug string) (dockerTemplateBundle, error) {
	out := dockerTemplateBundle{Files: map[string][]byte{}}
	if len(data) > 64*1024*1024 {
		return out, errors.New("模板压缩包超过 64 MB")
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return out, errors.New("应用模板不是有效 ZIP")
	}
	if len(z.File) > 30000 {
		return out, errors.New("应用模板文件过多")
	}
	seen := map[string]bool{}
	total := 0
	for _, f := range z.File {
		if !strings.HasPrefix(f.Name, slug+"/") {
			return out, errors.New("模板包含应用目录以外的文件")
		}
		name := strings.TrimSuffix(strings.TrimPrefix(f.Name, slug+"/"), "/")
		if name == "" {
			continue
		}
		if !dockerSafeBundlePath(name) || f.Mode()&os.ModeSymlink != 0 || (!f.FileInfo().IsDir() && !f.Mode().IsRegular()) {
			return out, errors.New("模板包含无效路径、链接或特殊文件")
		}
		key := strings.ToLower(name)
		if seen[key] {
			return out, errors.New("模板包含重复路径")
		}
		seen[key] = true
		if f.FileInfo().IsDir() {
			out.Directories = append(out.Directories, name)
			continue
		}
		if f.UncompressedSize64 > 32*1024*1024 {
			return out, errors.New("模板单个文件超过 32 MB")
		}
		total += int(f.UncompressedSize64)
		if total > 96*1024*1024 {
			return out, errors.New("模板解压内容超过限制")
		}
		in, err := f.Open()
		if err != nil {
			return out, err
		}
		b, err := io.ReadAll(io.LimitReader(in, 32*1024*1024+1))
		in.Close()
		if err != nil || len(b) > 32*1024*1024 {
			return out, errors.New("模板文件读取失败或过大")
		}
		switch name {
		case "docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml":
			if out.YAML != "" {
				return out, errors.New("模板存在多个主配置文件")
			}
			out.YAML = string(b)
		case ".env":
			out.Env = string(b)
		default:
			out.Files[name] = b
		}
	}
	if out.YAML == "" {
		return out, errors.New("模板没有 Compose 主配置")
	}
	sum := sha256.Sum256(data)
	out.SHA = hex.EncodeToString(sum[:])
	return out, nil
}
func (m *dockerManager) templateBundle(ctx context.Context, slug string) (dockerTemplateBundle, error) {
	if !dockerTemplateSlugRE.MatchString(slug) {
		return dockerTemplateBundle{}, errors.New("模板名称无效")
	}
	filename := filepath.Join(m.server.dataDir, "docker-app-templates", slug+".zip")
	// One template per catalogue entry, bounded by the 1,000-entry catalogue limit.
	if st, err := os.Stat(filename); err == nil && time.Since(st.ModTime()) < 24*time.Hour {
		if b, err := os.ReadFile(filename); err == nil {
			if v, err := dockerReadTemplate(b, slug); err == nil {
				return v, nil
			}
		}
	}
	b, err := m.publicDownload(ctx, dockerBaotaTemplateBase+slug+".zip", 64*1024*1024)
	if err != nil {
		if b, readErr := os.ReadFile(filename); readErr == nil {
			if v, e := dockerReadTemplate(b, slug); e == nil {
				return v, nil
			}
		}
		return dockerTemplateBundle{}, err
	}
	bundle, err := dockerReadTemplate(b, slug)
	if err != nil {
		return bundle, err
	}
	if err = os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
		return bundle, err
	}
	access := &dockerDaemonFiles{filename: filename}
	if err = access.write(filename, b); err != nil {
		return bundle, err
	}
	return bundle, nil
}

// Escape both dotenv string syntax and Compose interpolation independently.
func dockerDotEnvValue(value string) string {
	return strconv.Quote(strings.ReplaceAll(value, "$", "$$"))
}
func dockerTemplateDefaults(env string) map[string]string {
	values := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(env, "\r\n", "\n"), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok || !dockerCatalogEnvRE.MatchString(key) {
			continue
		}
		value = strings.TrimSpace(value)
		if len(value) >= 2 && ((value[0] == '\'' && value[len(value)-1] == '\'') || (value[0] == '"' && value[len(value)-1] == '"')) {
			value = value[1 : len(value)-1]
		}
		values[key] = value
	}
	return values
}
func dockerTemplateFields(t *dockerAppTemplate, b dockerTemplateBundle) []dockerAppParameter {
	defaults := dockerTemplateDefaults(b.Env)
	fields := []dockerAppParameter{}
	seen := map[string]bool{}
	for _, f := range t.Fields {
		if f.Default == "" {
			f.Default = defaults[f.Key]
		}
		fields = append(fields, f)
		seen[f.Key] = true
	}
	keys := []string{}
	for key := range defaults {
		if !seen[key] && !containsString([]string{"APP_PATH", "HOST_IP", "VERSION", "CONTAINER_NAME", "CPUS", "MEMORY_LIMIT"}, key) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		kind := "text"
		if strings.Contains(key, "PASSWORD") || strings.Contains(key, "SECRET") || strings.Contains(key, "TOKEN") || strings.HasSuffix(key, "_KEY") {
			kind = "password"
		}
		fields = append(fields, dockerAppParameter{Key: key, Label: key, Type: kind, Default: defaults[key], Help: "模板环境变量；保留默认值前请核对应用说明。"})
	}
	for i := range fields {
		key := fields[i].Key
		fields[i].Required = strings.Contains(b.YAML, "${"+key+":?") || strings.Contains(b.YAML, "${"+key+"?")
		if fields[i].Default == "" && strings.Contains(b.YAML, "${"+key+"}:/") {
			fields[i].Required = true
		}
	}
	return fields
}
func dockerYAMLMap(n *yaml.Node, key string) *yaml.Node {
	if n.Kind == yaml.DocumentNode && len(n.Content) > 0 {
		n = n.Content[0]
	}
	if n.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			return n.Content[i+1]
		}
	}
	return nil
}
func dockerYAMLDelete(n *yaml.Node, key string) {
	if n.Kind == yaml.DocumentNode {
		n = n.Content[0]
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			n.Content = append(n.Content[:i], n.Content[i+2:]...)
			return
		}
	}
}

// A default expression such as ${PORT:-8080} contains a colon which is not a
// separator. IPv6 literals likewise must remain a single host component.
func dockerTemplatePortParts(value string) []string {
	parts := []string{}
	start, braces, brackets := 0, 0, 0
	for i, r := range value {
		switch r {
		case '{':
			braces++
		case '}':
			braces--
		case '[':
			brackets++
		case ']':
			brackets--
		case ':':
			if braces == 0 && brackets == 0 {
				parts = append(parts, value[start:i])
				start = i + 1
			}
		}
	}
	return append(parts, value[start:])
}
func dockerAdaptTemplate(b dockerTemplateBundle, options dockerAppOptions) (string, []string, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(b.YAML), &doc); err != nil {
		return "", nil, errors.New("应用模板 YAML 无效")
	}
	services := dockerYAMLMap(&doc, "services")
	if services == nil || services.Kind != yaml.MappingNode || len(services.Content) == 0 {
		return "", nil, errors.New("模板缺少服务")
	}
	dockerYAMLDelete(&doc, "name")
	dockerYAMLDelete(&doc, "version")
	warnings := []string{"第三方模板可能含默认账号或密钥，请核对并修改。工具箱不运行模板中的主机安装脚本。"}
	portValues := dockerTemplateDefaults(b.Env)
	for key, value := range options.Values {
		portValues[key] = value
	}
	portExpr := regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?-([^}]*))?\}`)
	networks := dockerYAMLMap(&doc, "networks")
	if networks != nil {
		for i := 0; i+1 < len(networks.Content); i += 2 {
			if networks.Content[i].Value == "baota_net" {
				networks.Content[i+1] = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
			}
		}
	}
	for i := 1; i < len(services.Content); i += 2 {
		service := services.Content[i]
		if service.Kind != yaml.MappingNode {
			return "", nil, errors.New("模板服务格式无效")
		}
		for _, key := range []string{"privileged", "devices", "cap_add", "network_mode", "pid", "ipc", "build", "container_name"} {
			if n := dockerYAMLMap(service, key); n != nil {
				warnings = append(warnings, "服务 "+services.Content[i-1].Value+" 含 "+key+"："+n.Value+"，请核对权限、平台及多实例限制")
			}
		}
		ports := dockerYAMLMap(service, "ports")
		if ports != nil && ports.Kind == yaml.SequenceNode {
			for _, p := range ports.Content {
				if p.Kind == yaml.ScalarNode {
					p.Value = portExpr.ReplaceAllStringFunc(p.Value, func(text string) string {
						match := portExpr.FindStringSubmatch(text)
						value := portValues[match[1]]
						if value == "" && len(match) > 2 {
							value = match[2]
						}
						return value
					})
					parts := dockerTemplatePortParts(p.Value)
					if len(parts) == 1 {
						p.Value = options.Bind + "::" + p.Value
					} else if len(parts) == 2 {
						p.Value = options.Bind + ":" + p.Value
					} else if len(parts) == 3 {
						p.Value = options.Bind + ":" + strings.Join(parts[1:], ":")
					} else {
						return "", nil, errors.New("模板端口格式需在高级编排中核对")
					}
				} else if p.Kind == yaml.MappingNode {
					dockerYAMLDelete(p, "host_ip")
					p.Content = append(p.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: "host_ip"}, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: options.Bind})
				}
			}
		}
		mounts := dockerYAMLMap(service, "volumes")
		if mounts != nil {
			for _, v := range mounts.Content {
				if v.Kind == yaml.ScalarNode && !strings.HasPrefix(v.Value, "${APP_PATH}") && !strings.HasPrefix(v.Value, "./") {
					warnings = append(warnings, "服务挂载："+v.Value+"，请核对宿主机路径")
				} else if v.Kind == yaml.MappingNode {
					if src := dockerYAMLMap(v, "source"); src != nil {
						warnings = append(warnings, "服务挂载："+src.Value)
					}
				}
			}
		}
	}
	data, err := yaml.Marshal(&doc)
	return string(data), warnings, err
}
func (m *dockerManager) templateAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	doc := m.catalogSnapshot().Document
	app, err := dockerDefinition(doc, q.App.ID)
	if err != nil || app.Template == nil {
		fail(w, errors.New("应用没有可下载的公开模板"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	b, err := m.templateBundle(ctx, app.Template.Slug)
	if err != nil {
		fail(w, fmt.Errorf("模板暂不可用，请使用官方说明或稍后重试：%w", err))
		return
	}
	fields := dockerTemplateFields(app.Template, b)
	if q.Action == "app-template-info" {
		send(w, map[string]any{"Fields": fields, "SHA": b.SHA, "FileCount": len(b.Files), "Source": dockerBaotaTemplateBase + app.Template.Slug + ".zip", "Dependencies": app.Template.Dependencies})
		return
	}
	if q.CatalogRevision != doc.Revision || q.TemplateSHA != b.SHA {
		fail(w, errors.New("应用目录或模板已变化，请重新打开部署窗口并核对"))
		return
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	o := q.App
	if e.os != "linux" || !dockerProjectNameRE.MatchString(o.Name) || (o.Bind != "127.0.0.1" && o.Bind != "0.0.0.0") || !dockerTargetDirectory(e, o.DataDirectory) {
		fail(w, errors.New("请选择 Linux 容器主机、有效名称和访问范围；数据位置使用主机资源子目录"))
		return
	}
	if !containsString(app.Tags, o.Version) {
		fail(w, errors.New("请选择当前模板支持的版本"))
		return
	}
	values := map[string]string{}
	for _, f := range fields {
		value, ok := o.Values[f.Key]
		if !ok {
			value = f.Default
		}
		if len(value) > 8192 || strings.ContainsAny(value, "\x00\r\n") {
			fail(w, fmt.Errorf("%s 不支持换行或超过 8192 字符", f.Label))
			return
		}
		if f.Required && value == "" {
			fail(w, fmt.Errorf("请填写%s", f.Label))
			return
		}
		if f.Type == "number" && value != "" {
			if _, err := strconv.ParseFloat(value, 64); err != nil {
				fail(w, fmt.Errorf("%s 需要是数字", f.Label))
				return
			}
		}
		values[f.Key] = value
	}
	if o.DataDirectory != "" {
		fail(w, errors.New("第三方模板的配套文件保存在工具箱独立项目目录；自定义路径请在部署后的 Compose 配置中调整并迁移文件"))
		return
	}
	values["APP_PATH"] = "."
	values["HOST_IP"], values["CONTAINER_NAME"], values["VERSION"] = o.Bind, o.Name, o.Version
	prefs := m.preferences(q.HostID)
	values["CPUS"] = strconv.FormatFloat(prefs.CPUs, 'f', -1, 64)
	values["MEMORY_LIMIT"] = "0"
	if prefs.MemoryMB > 0 {
		values["MEMORY_LIMIT"] = strconv.FormatInt(prefs.MemoryMB, 10) + "M"
	}
	adaptOptions := o
	adaptOptions.Values = values
	yamlText, warnings, err := dockerAdaptTemplate(b, adaptOptions)
	if err != nil {
		fail(w, err)
		return
	}
	keys := []string{}
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	env := b.Env + "\n# Hamster Toolbox overrides (literal values)\n"
	for _, key := range keys {
		env += key + "=" + dockerDotEnvValue(values[key]) + "\n"
	}
	if len(app.Template.Dependencies) > 0 {
		warnings = append(warnings, "需要可连接的配套服务："+strings.Join(app.Template.Dependencies, ", ")+"。按表单填写数据库主机、账号和密码，必要时在 Compose 中加入同网络的配套服务。")
	}
	if q.Action == "app-template-preview" {
		send(w, map[string]any{"YAML": yamlText, "Warnings": warnings, "FileCount": len(b.Files), "SHA": b.SHA})
		return
	}
	if q.Confirm != "部署第三方模板" || !q.Force {
		fail(w, errors.New("请先核对模板权限、默认密码、配套服务和配置，再确认部署"))
		return
	}
	// Pin the archive independently of catalogue updates and encrypted settings.
	archive, err := os.ReadFile(filepath.Join(m.server.dataDir, "docker-app-templates", app.Template.Slug+".zip"))
	if err != nil {
		fail(w, err)
		return
	}
	sum := sha256.Sum256(archive)
	if hex.EncodeToString(sum[:]) != b.SHA {
		fail(w, errors.New("模板缓存已更新，请重新预览"))
		return
	}
	access := &dockerDaemonFiles{filename: filepath.Join(m.server.dataDir, "docker-app-templates", b.SHA+".zip")}
	if err = access.write(access.filename, archive); err != nil {
		fail(w, err)
		return
	}
	installedInfo := dockerInstalledInfo(app)
	for _, field := range fields {
		key := strings.ToUpper(field.Key)
		if strings.Contains(key, "PORT") && (strings.Contains(key, "HTTP") || strings.Contains(key, "WEB")) {
			if port, err := strconv.Atoi(values[field.Key]); err == nil && port > 0 && port <= 65535 {
				o.Port = port
				installedInfo.NoWeb = false
				if strings.Contains(key, "HTTPS") {
					installedInfo.Scheme = "https"
				}
				break
			}
		}
	}
	p := dockerProject{ID: randomID(), HostID: q.HostID, Name: o.Name, YAML: yamlText, Env: env, ApplicationID: app.ID, Application: o, ApplicationInfo: installedInfo, TemplateSHA: b.SHA, TemplateSlug: app.Template.Slug}
	p.Version = dockerProjectVersion(p)
	m.mu.Lock()
	next := m.store
	next.Projects = append([]dockerProject{}, m.store.Projects...)
	for _, old := range next.Projects {
		if old.HostID == p.HostID && old.Name == p.Name {
			m.mu.Unlock()
			fail(w, errors.New("当前主机已有同名应用，请更换名称"))
			return
		}
	}
	if len(next.Projects) >= 100 {
		m.mu.Unlock()
		fail(w, errors.New("项目配置最多 100 个"))
		return
	}
	next.Projects = append(next.Projects, p)
	err = m.persist(next)
	m.mu.Unlock()
	if err != nil {
		fail(w, err)
		return
	}
	job, err := m.startProjectJob(owner, e, p, "部署应用 · "+p.Name, func(ctx context.Context, j *dockerJob) error {
		return e.runCompose(ctx, m.server.dataDir, p, "compose-up", j)
	})
	if err != nil {
		fail(w, fmt.Errorf("配置已保存，可到已安装应用重试：%w", err))
		return
	}
	send(w, map[string]any{"Job": job, "ProjectID": p.ID})
}
