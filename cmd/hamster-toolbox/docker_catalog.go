package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	bundled "github.com/sizhaiwu/hamster-toolbox"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const dockerCatalogURL = "https://raw.githubusercontent.com/sizhaiwu/hamster-toolbox/main/catalog/docker-apps.json"

var dockerCatalogSeed = bundled.DockerCatalog

type dockerAppVolume struct {
	Name, Target string
	Owner        string `json:",omitempty"`
}
type dockerAppParameter struct {
	Key, Label, Type, Default, Help string
	Required                        bool
}
type dockerAppPortSpec struct {
	Key, Label, Service, Protocol string
	Default, Target               int
}
type dockerAppService struct {
	Image       string
	Environment map[string]string
	Command     []string
	Volumes     []dockerAppVolume
}
type dockerAppRecipe struct {
	ImageParameter string
	TargetPort     int
	Volumes        []dockerAppVolume
	Environment    map[string]string
	Command        []string
	Entrypoint     []string
	NoWeb          bool
	WebPath        string
	Parameters     []dockerAppParameter
	Ports          []dockerAppPortSpec
	Services       map[string]dockerAppService
	Config         map[string]string
	ConfigTarget   string
	MediaTarget    string
}
type dockerAppDefinition struct {
	dockerAppCatalogItem
	Template      *dockerAppTemplate `json:",omitempty"`
	Recipe        *dockerAppRecipe   `json:",omitempty"`
	Guided        bool               `json:",omitempty"`
	Requirements  []string           `json:",omitempty"`
	Aliases       []string           `json:",omitempty"`
	Architectures []string           `json:",omitempty"`
}
type dockerCatalogDocument struct {
	FormatVersion int
	Revision      string
	Apps          []dockerAppDefinition
}
type dockerCatalogCache struct {
	Document           dockerCatalogDocument
	Source             string
	Updated, LastCheck time.Time
	Error              string
}

var dockerCatalogEnvRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
var dockerDataOwnerRE = regexp.MustCompile(`^[0-9]{1,9}:[0-9]{1,9}$`)
var dockerCatalogTokenRE = regexp.MustCompile(`\{\{[^}]*\}\}`)
var dockerBundledCatalog = func() dockerCatalogDocument {
	doc, err := dockerParseCatalog(dockerCatalogSeed)
	if err != nil {
		panic(err)
	}
	return doc
}()

func dockerDefinition(doc dockerCatalogDocument, id string) (dockerAppDefinition, error) {
	for _, app := range doc.Apps {

		if app.ID == id {
			return app, nil
		}
	}
	return dockerAppDefinition{}, errors.New("应用不在当前目录中，请刷新应用商店")
}
func dockerParseCatalog(data []byte) (dockerCatalogDocument, error) {
	var doc dockerCatalogDocument
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if len(data) > 2*1024*1024 || decoder.Decode(&doc) != nil || decoder.Decode(new(any)) != io.EOF || doc.FormatVersion != 1 || len(doc.Revision) == 0 || len(doc.Revision) > 80 || len(doc.Apps) == 0 || len(doc.Apps) > 1000 {
		return doc, errors.New("应用目录格式无效、版本不支持或超过 2 MB")
	}
	seen := map[string]bool{}
	for i := range doc.Apps {
		category := doc.Apps[i].Category
		if normalized, ok := map[string]string{"Nas": "NAS 与存储", "NaS": "NAS 与存储", "NAS": "NAS 与存储", "建站": "网站服务", "存储/网盘": "文件与网盘", "多媒体": "影音与下载", "下载与媒体": "影音与下载", "影音媒体": "影音与下载", "DevOps": "开发与运维", "开发协作": "开发与运维"}[category]; ok {
			doc.Apps[i].Category = normalized
		}
		app := doc.Apps[i]
		if len(app.Architectures) > 4 {
			return doc, errors.New("应用镜像架构列表无效")
		}
		architectures := map[string]bool{}
		for _, arch := range app.Architectures {
			if (arch != "amd64" && arch != "arm64" && arch != "arm" && arch != "386") || architectures[arch] {
				return doc, errors.New("应用镜像架构列表无效或重复")
			}
			architectures[arch] = true
		}
		if app.Template != nil {
			if err := dockerValidateTemplate(app.Template); err != nil {
				return doc, err
			}
			if !app.Guided {
				return doc, errors.New("外部模板必须使用部署向导")
			}
		}
		if app.Guided {
			if !dockerProjectNameRE.MatchString(app.ID) || seen[app.ID] || app.Name == "" || len(app.Name) > 100 || len(app.Description) > 2000 || len(app.Category) > 80 || len(app.FirstSteps) > 5000 || len(app.Requirements) > 16 {
				return doc, errors.New("部署向导定义无效")
			}
			link, err := url.Parse(app.Documentation)
			if err != nil || link.Scheme != "https" || link.Hostname() == "" || link.User != nil {
				return doc, errors.New("部署向导需要有效的官方 HTTPS 说明地址")
			}
			seen[app.ID] = true
			continue
		}
		if !dockerProjectNameRE.MatchString(app.ID) || seen[app.ID] || app.Name == "" || len(app.Name) > 100 || len(app.Category) > 80 || len(app.Description) > 2000 || len(app.FirstSteps) > 4000 || app.Port < 1 || app.Port > 65535 || app.MemoryMB < 0 || app.MemoryMB > 1024*1024 || len(app.Tags) == 0 || len(app.Tags) > 30 {
			return doc, fmt.Errorf("应用 %q 的名称、端口或版本字段无效", app.ID)
		}
		seen[app.ID] = true
		link, err := url.Parse(app.Documentation)
		if err != nil || link.Scheme != "https" || link.Hostname() == "" || link.User != nil {
			return doc, errors.New("应用说明链接必须为不含凭据的 HTTPS 地址")
		}
		image := app.Image
		if host := dockerImageHost(image); host != "docker.io" {
			image = strings.TrimPrefix(image, host+"/")
		}
		if len(app.Image) > 255 || !dockerRepositoryRE.MatchString(image) || strings.ContainsAny(app.Image, "\x00\r\n ") {
			return doc, errors.New("应用镜像地址无效")
		}
		for _, tag := range app.Tags {
			if !dockerTagRE.MatchString(tag) {
				return doc, errors.New("应用镜像标签无效")
			}
		}
		builtin := false
		for _, item := range dockerAppCatalog {
			builtin = builtin || item.ID == app.ID
		}
		if app.Recipe == nil {
			if !builtin {
				return doc, fmt.Errorf("应用 %s 缺少可用的安装配方", app.ID)
			}
			continue
		}
		r := app.Recipe
		if builtin || (app.Media && (!strings.HasPrefix(r.MediaTarget, "/") || path.Clean(r.MediaTarget) == "/")) || r.TargetPort < 1 || r.TargetPort > 65535 || len(r.Volumes) > 12 || len(r.Environment) > 100 || len(r.Command) > 100 || len(r.Parameters) > 30 || len(r.Ports) > 16 || len(r.Services) > 8 || len(r.Config) > 1 {
			return doc, fmt.Errorf("应用 %s 的安装配方不受支持", app.ID)
		}
		volumes := map[string]bool{}
		for _, v := range r.Volumes {
			if v.Owner != "" && !dockerDataOwnerRE.MatchString(v.Owner) {
				return doc, errors.New("应用数据卷所有者需要为数字 UID:GID")
			}
			if !dockerProjectNameRE.MatchString(v.Name) || volumes[v.Name] || !strings.HasPrefix(v.Target, "/") || path.Clean(v.Target) == "/" || strings.ContainsAny(v.Target, "\x00\r\n") || strings.Contains(v.Target, "$") {
				return doc, errors.New("应用数据卷定义无效")
			}
			volumes[v.Name] = true
		}
		if len(r.Entrypoint) > 20 {
			return doc, errors.New("应用入口参数过多")
		}
		values := append(append([]string{}, r.Command...), r.Entrypoint...)
		keys := map[string]bool{"password": true, "name": true}
		for _, p := range r.Parameters {
			if !dockerProjectNameRE.MatchString(p.Key) || keys[p.Key] || p.Label == "" || len(p.Label) > 100 || len(p.Default) > 2048 || (p.Type != "text" && p.Type != "password" && p.Type != "email" && p.Type != "number") {
				return doc, errors.New("应用表单参数无效")
			}
			keys[p.Key] = true
		}
		for _, p := range r.Ports {
			if !dockerProjectNameRE.MatchString(p.Key) || p.Default < 1 || p.Default > 65535 || p.Target < 1 || p.Target > 65535 || (p.Protocol != "tcp" && p.Protocol != "udp") {
				return doc, errors.New("附加端口无效")
			}
			if p.Service != "" {
				if _, ok := r.Services[p.Service]; !ok {
					return doc, errors.New("端口指向未知服务")
				}
			}
		}
		if r.ImageParameter != "" && !keys[r.ImageParameter] {
			return doc, errors.New("自定义镜像参数不存在")
		}
		for name, service := range r.Services {
			if !dockerProjectNameRE.MatchString(name) || name == "app" || name == "toolbox-init-data" || len(service.Image) > 255 || strings.ContainsAny(service.Image, "\x00\r\n $") || service.Image == "" || len(service.Volumes) > 12 {
				return doc, errors.New("配套服务定义无效")
			}
			for key, value := range service.Environment {
				if !dockerCatalogEnvRE.MatchString(key) {
					return doc, errors.New("配套服务环境变量无效")
				}
				values = append(values, value)
			}
			values = append(values, service.Command...)
			for _, v := range service.Volumes {
				if v.Owner != "" {
					return doc, errors.New("配套服务暂不支持声明数据目录所有者，请使用主服务或官方入口处理权限")
				}
				if !dockerProjectNameRE.MatchString(v.Name) || !strings.HasPrefix(v.Target, "/") || path.Clean(v.Target) == "/" || strings.ContainsAny(v.Target, "\x00\r\n$") {
					return doc, errors.New("配套服务数据卷无效")
				}
			}
		}
		for name, value := range r.Config {
			if !dockerProjectNameRE.MatchString(name) || !strings.HasPrefix(r.ConfigTarget, "/") || strings.ContainsAny(r.ConfigTarget, "\x00\r\n$") {
				return doc, errors.New("配置文件目标无效")
			}
			values = append(values, value)
		}
		for key, value := range r.Environment {
			if !dockerCatalogEnvRE.MatchString(key) {
				return doc, errors.New("环境变量名称无效")
			}
			values = append(values, value)
		}
		for _, value := range values {
			if len(value) > 16384 || strings.ContainsRune(value, 0) {
				return doc, errors.New("安装参数无效")
			}
			for _, token := range dockerCatalogTokenRE.FindAllString(value, -1) {
				if !keys[strings.TrimSuffix(strings.TrimPrefix(token, "{{"), "}}")] {
					return doc, errors.New("配方使用了未知参数")
				}
			}
		}
	}
	return doc, nil
}

// Keep new bundled recipes discoverable when upgrading with an older online
// cache. Explicitly imported catalogues are left untouched by the caller.
func dockerCatalogWithBundledAdditions(doc dockerCatalogDocument) dockerCatalogDocument {
	seen := make(map[string]bool, len(doc.Apps))
	for _, a := range doc.Apps {
		seen[a.ID] = true
	}
	apps := append([]dockerAppDefinition{}, doc.Apps...)
	for _, a := range dockerBundledCatalog.Apps {
		if !a.Guided && !seen[a.ID] && len(apps) < 1000 {
			apps = append(apps, a)
			seen[a.ID] = true
		}
	}
	if len(apps) == len(doc.Apps) {
		return doc
	}
	doc.Apps = apps
	b, _ := json.Marshal(doc)
	sum := sha256.Sum256(b)
	doc.Revision = "bundle-" + hex.EncodeToString(sum[:6])
	return doc
}

func (m *dockerManager) catalogSnapshot() dockerCatalogCache {
	m.catalogMu.Lock()
	defer m.catalogMu.Unlock()
	if m.catalogCache == nil {
		cache := dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin"}
		if b, err := os.ReadFile(filepath.Join(m.server.dataDir, "docker-app-catalog.json")); err == nil && len(b) <= 3*1024*1024 {
			var saved dockerCatalogCache
			if json.Unmarshal(b, &saved) == nil {
				if raw, err := json.Marshal(saved.Document); err == nil {
					if doc, err := dockerParseCatalog(raw); err == nil {
						saved.Document = doc
						if saved.Source == "builtin" {
							saved.Document = dockerBundledCatalog
						} else if saved.Source != "imported" {
							saved.Document = dockerCatalogWithBundledAdditions(doc)
						}
						cache = saved
					}
				}
			}
		}
		m.catalogCache = &cache
	}
	return *m.catalogCache
}
func (m *dockerManager) saveCatalog(cache dockerCatalogCache) error {
	b, err := json.Marshal(cache)
	if err != nil {
		return err
	}
	access := dockerDaemonFiles{filename: filepath.Join(m.server.dataDir, "docker-app-catalog.json")}
	if err = access.write(access.filename, b); err != nil {
		return err
	}
	m.catalogMu.Lock()
	m.catalogCache = &cache
	m.catalogMu.Unlock()
	return nil
}
func (m *dockerManager) catalogInfo() map[string]any {
	cache := m.catalogSnapshot()
	m.catalogMu.Lock()
	busy := m.catalogRefreshing
	m.catalogMu.Unlock()
	return map[string]any{"Revision": cache.Document.Revision, "Count": len(cache.Document.Apps), "Source": cache.Source, "Updated": cache.Updated, "LastCheck": cache.LastCheck, "Error": cache.Error, "URL": dockerCatalogURL, "Refreshing": busy, "AutoCheck": cache.Source != "imported" && time.Since(cache.LastCheck) > 24*time.Hour}
}
func (m *dockerManager) catalogAPI(w http.ResponseWriter, r *http.Request, q dockerRequest) {
	if q.Action == "catalog-export" {
		send(w, m.catalogSnapshot().Document)
		return
	}
	if q.Action == "catalog-info" {
		send(w, m.catalogInfo())
		return
	}
	m.catalogMu.Lock()
	if m.catalogRefreshing {
		m.catalogMu.Unlock()
		send(w, map[string]any{"Refreshing": true, "Message": "应用目录正在更新，请稍后刷新"})
		return
	}
	m.catalogRefreshing = true
	m.catalogMu.Unlock()
	defer func() { m.catalogMu.Lock(); m.catalogRefreshing = false; m.catalogMu.Unlock() }()
	cache := m.catalogSnapshot()
	switch q.Action {
	case "catalog-reset":
		if q.Confirm != "恢复内置目录" {
			fail(w, errors.New("请确认恢复内置应用目录；已安装应用不受影响"))
			return
		}
		cache = dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin"}
	case "catalog-import":
		if q.Confirm != "导入应用目录" {
			fail(w, errors.New("请先核对来源再导入应用目录；不会自动安装应用"))
			return
		}
		doc, err := dockerParseCatalog(q.Catalog)
		if err != nil {
			fail(w, err)
			return
		}
		cache = dockerCatalogCache{Document: doc, Source: "imported", Updated: time.Now()}
	case "catalog-refresh":
		ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
		defer cancel()
		cache.LastCheck = time.Now()
		base := cache.Document
		if b, err := m.publicJSON(ctx, dockerCatalogURL, 2*1024*1024); err == nil {
			if doc, err := dockerParseCatalog(b); err == nil {
				base = dockerCatalogWithBundledAdditions(doc)
			}
		}
		b, err := m.publicJSON(ctx, dockerBaotaCatalogURL, 2*1024*1024)
		if err == nil {
			cache.Document, err = dockerMergePublicApps(base, b)
		}
		if err != nil {
			cache.Error = "应用源暂不可用，已保留当前列表和已安装应用；可稍后重试。"
		} else {
			cache.Source, cache.Updated, cache.Error = "online", time.Now(), ""
		}
	default:
		fail(w, errors.New("未知应用目录操作"))
		return
	}
	if err := m.saveCatalog(cache); err != nil {
		fail(w, err)
		return
	}
	info := m.catalogInfo()
	info["Refreshing"] = false
	send(w, info)
}
