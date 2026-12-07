package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type dockerAppCatalogItem struct {
	ID, Name, Category, Description, Documentation, Image, FirstSteps string
	Tags                                                              []string
	Port                                                              int
	Password, Media                                                   bool
	MemoryMB                                                          int64
}
type dockerAppOptions struct {
	ID, Name, Version, Bind, DataDirectory, Password, MediaDirectory string
	Port                                                             int
	Values                                                           map[string]string
	Ports                                                            map[string]int
}
type dockerInstalledAppInfo struct {
	Name, Instructions, Documentation, WebPath, Scheme string
	NoWeb                                              bool
	TargetPort                                         int `json:",omitempty"`
}

func dockerInstalledInfo(definition dockerAppDefinition) dockerInstalledAppInfo {
	item := definition.dockerAppCatalogItem
	info := dockerInstalledAppInfo{Name: item.Name, Instructions: item.FirstSteps, Documentation: item.Documentation, Scheme: "http"}
	info.NoWeb = item.ID == "redis" || item.ID == "postgres" || item.ID == "mysql" || item.ID == "mariadb" || definition.Template != nil
	if definition.Recipe != nil {
		info.NoWeb = definition.Recipe.NoWeb
		info.WebPath = definition.Recipe.WebPath
	}
	return info
}

var dockerAppCatalog = []dockerAppCatalogItem{
	{"nginx", "Nginx", "网站服务", "轻量网页服务器，可托管静态网站。", "https://hub.docker.com/_/nginx", "nginx", "打开应用可看到欢迎页；主机目录模式需要自行放入网页文件。", []string{"stable-alpine", "alpine"}, 8080, false, false, 128},
	{"caddy", "Caddy", "网站服务", "轻量网页服务器，适合静态内容与后续反向代理配置。", "https://hub.docker.com/_/caddy", "caddy", "默认展示欢迎页；高级配置可从 Compose 项目查看。", []string{"2-alpine"}, 8081, false, false, 128},
	{"wordpress", "WordPress", "网站服务", "博客与网站，自动配套独立 MariaDB，无需先配置数据库。", "https://hub.docker.com/_/wordpress", "wordpress", "打开应用完成语言、站点名称与管理员账号设置；数据库已自动连接。", []string{"php8.3-apache", "php8.4-apache"}, 8082, false, false, 1024},
	{"nextcloud", "Nextcloud", "文件与网盘", "个人文件云盘，自动配套 MariaDB，支持电脑和手机访问。", "https://hub.docker.com/_/nextcloud", "nextcloud", "首次打开创建管理员；数据库已自动配置。初始化可能需要几分钟。", []string{"stable-apache"}, 8083, false, false, 2048},
	{"jellyfin", "Jellyfin", "影音媒体", "管理影视、音乐与照片，媒体目录以只读方式挂载。", "https://jellyfin.org/docs/general/installation/container/", "jellyfin/jellyfin", "首次打开按向导创建账号，媒体目录在容器内显示为 /media。本模板不自动配置显卡直通。", []string{"10", "latest"}, 8096, false, true, 1024},
	{"navidrome", "Navidrome", "影音媒体", "轻量音乐库与播放器，音乐目录只读挂载。", "https://www.navidrome.org/docs/installation/docker/", "deluan/navidrome", "首次打开创建管理员，并等待扫描音乐库；音乐目录在容器内为 /music。", []string{"latest"}, 4533, false, true, 256},
	{"uptime-kuma", "Uptime Kuma", "实用工具", "网站与服务在线监测，安装后通过网页添加监控项。", "https://github.com/louislam/uptime-kuma/wiki/How-to-Install", "louislam/uptime-kuma", "首次打开创建管理员，再添加需要监控的网站或服务。", []string{"2"}, 3001, false, false, 512},
	{"freshrss", "FreshRSS", "实用工具", "RSS 订阅阅读器，集中阅读网站更新。", "https://github.com/FreshRSS/FreshRSS/tree/edge/Docker", "freshrss/freshrss", "打开安装向导，个人使用可选择内置 SQLite 数据库，再设置管理员。", []string{"latest"}, 8084, false, false, 256},
	{"redis", "Redis", "数据库", "缓存与键值存储，默认启用密码和 AOF 持久化。", "https://hub.docker.com/_/redis", "redis", "使用 Redis 客户端连接所选主机和端口，密码为安装时填写的密码；此应用没有网页。", []string{"8-alpine", "7-alpine"}, 6379, true, false, 256},
	{"postgres", "PostgreSQL", "数据库", "通用关系数据库，默认账号 postgres，初始数据库 app。", "https://hub.docker.com/_/postgres", "postgres", "使用数据库客户端连接，用户 postgres，数据库 app；密码为安装时填写的密码。此应用没有网页。", []string{"17-alpine", "16-alpine"}, 5432, true, false, 512},
	{"mysql", "MySQL", "数据库", "MySQL 数据库，选择 8.4 版本系列，默认数据库 app。", "https://hub.docker.com/_/mysql", "mysql", "使用数据库客户端以 root 登录；密码为安装时填写的密码，初始数据库 app。此应用没有网页。", []string{"8.4"}, 3306, true, false, 1024},
	{"mariadb", "MariaDB", "数据库", "兼容 MySQL 的关系数据库，默认数据库 app。", "https://hub.docker.com/_/mariadb", "mariadb", "使用数据库客户端以 root 登录；密码为安装时填写的密码，初始数据库 app。此应用没有网页。", []string{"11.4", "11.8"}, 3307, true, false, 512},
}

func dockerCatalogItem(id string) (dockerAppCatalogItem, error) {
	for _, definition := range dockerBundledCatalog.Apps {
		if definition.ID == id {
			return definition.dockerAppCatalogItem, nil
		}
	}
	return dockerAppCatalogItem{}, errors.New("应用不在当前应用商店中，请刷新列表")
}
func dockerComposeString(value string) string { return strings.ReplaceAll(value, "$", "$$") }
func dockerTargetDirectory(e *dockerEngine, dir string) bool {
	if dir == "" {
		return true
	}
	if strings.ContainsAny(dir, "\x00\r\n") || len(dir) > 2048 {
		return false
	}
	if e.ssh != nil || e.host.Kind == "ssh" {
		return strings.HasPrefix(dir, "/") && path.Clean(dir) != "/"
	}
	return filepath.IsAbs(dir) && filepath.Clean(dir) != filepath.VolumeName(dir)+string(filepath.Separator)
}
func dockerTargetJoin(e *dockerEngine, parts ...string) string {
	if e.ssh != nil || e.host.Kind == "ssh" {
		return path.Join(parts...)
	}
	return filepath.Join(parts...)
}
func dockerBuildApp(e *dockerEngine, options dockerAppOptions, prefs dockerPreferences, preview bool) (dockerProject, error) {
	definition, err := dockerDefinition(dockerBundledCatalog, options.ID)
	if err != nil {
		return dockerProject{}, err
	}
	return dockerBuildAppDefinition(e, options, prefs, preview, definition)
}
func dockerBuildAppDefinition(e *dockerEngine, options dockerAppOptions, prefs dockerPreferences, preview bool, definition dockerAppDefinition) (dockerProject, error) {
	if definition.Guided {
		return dockerProject{}, errors.New("此应用请先打开部署向导，完成其配套服务、授权或硬件配置，再导入官方 Compose 方案")
	}
	item := definition.dockerAppCatalogItem
	if e.os != "linux" {
		return dockerProject{}, errors.New("应用商店适用于 Linux 容器，请在 Docker Desktop 选择 Linux 容器模式，或连接 Linux Docker 主机")
	}
	if err := dockerCheckAppArchitecture(e.arch, definition); err != nil {
		return dockerProject{}, err
	}
	if !dockerProjectNameRE.MatchString(options.Name) {
		return dockerProject{}, errors.New("应用名称使用小写字母、数字、短横线或下划线，最多 63 个字符")
	}
	if options.Version == "" {
		options.Version = item.Tags[0]
	}
	valid := false
	for _, tag := range item.Tags {
		valid = valid || tag == options.Version
	}
	if !valid {
		return dockerProject{}, errors.New("请选择应用支持的版本，跨大版本升级请先备份数据")
	}
	if options.Port < 1 || options.Port > 65535 {
		return dockerProject{}, errors.New("访问端口需为 1–65535")
	}
	if options.Bind == "" {
		options.Bind = prefs.DefaultBind
	}
	if options.Bind == "" {
		options.Bind = "127.0.0.1"
	}
	if net.ParseIP(options.Bind) == nil {
		return dockerProject{}, errors.New("绑定地址需要是有效 IP")
	}
	if !dockerTargetDirectory(e, options.DataDirectory) || !dockerTargetDirectory(e, options.MediaDirectory) {
		return dockerProject{}, errors.New("请填写 Docker 主机上的绝对资源子目录，不使用磁盘或文件系统根目录")
	}
	if item.Media && options.MediaDirectory == "" {
		return dockerProject{}, errors.New("请填写 Docker 主机上的媒体目录，此目录仅以只读方式提供给应用")
	}
	if item.Password && (options.Password == "" || len(options.Password) > 512 || strings.ContainsAny(options.Password, "\x00\r\n")) {
		return dockerProject{}, errors.New("请填写数据库密码，支持特殊字符，最多 512 个字符")
	}
	if !item.Password {
		options.Password = ""
	}
	if preview && item.Password {
		options.Password = "********"
	}
	values := map[string]string{"password": options.Password, "name": options.Name}
	if definition.Recipe != nil {
		stored := map[string]string{}
		for _, field := range definition.Recipe.Parameters {
			value, ok := options.Values[field.Key]
			if !ok {
				value = field.Default
			}
			if len(value) > 8192 || strings.ContainsRune(value, 0) || (field.Required && strings.TrimSpace(value) == "") {
				return dockerProject{}, fmt.Errorf("请填写有效的%s", field.Label)
			}
			if field.Type == "number" && value != "" {
				if _, err := strconv.ParseFloat(value, 64); err != nil {
					return dockerProject{}, fmt.Errorf("%s需要是数字", field.Label)
				}
			}
			if preview && field.Type == "password" && value != "" {
				value = "********"
			}
			values[field.Key] = value
			stored[field.Key] = value
		}
		options.Values = stored
	}
	services := map[string]any{}
	volumes := map[string]any{}
	mount := func(label, target string, readOnly bool) map[string]any {
		v := map[string]any{"target": target, "read_only": readOnly}
		if options.DataDirectory == "" {
			v["type"] = "volume"
			v["source"] = label
			volumes[label] = map[string]any{}
		} else {
			v["type"] = "bind"
			v["source"] = dockerComposeString(dockerTargetJoin(e, options.DataDirectory, options.Name, label))
		}
		return v
	}
	app := map[string]any{"image": item.Image + ":" + options.Version, "restart": prefs.DefaultRestart, "labels": map[string]string{"io.hamster.toolbox.app": item.ID}}
	if definition.Recipe != nil && definition.Recipe.ImageParameter != "" {
		image := values[definition.Recipe.ImageParameter]
		if image == "" || len(image) > 255 || strings.ContainsAny(image, " \t\r\n\x00$\\") || strings.HasPrefix(image, "-") {
			return dockerProject{}, errors.New("请填写已构建或可信仓库中的完整镜像名与标签")
		}
		app["image"] = image
	}
	if prefs.DefaultRestart == "" {
		app["restart"] = "unless-stopped"
	}
	if prefs.MemoryMB > 0 {
		app["mem_limit"] = fmt.Sprintf("%dm", prefs.MemoryMB)
	}
	if prefs.CPUs > 0 {
		app["cpus"] = prefs.CPUs
	}
	if prefs.LogMaxMB > 0 {
		app["logging"] = map[string]any{"driver": "json-file", "options": map[string]string{"max-size": fmt.Sprintf("%dm", prefs.LogMaxMB), "max-file": strconv.Itoa(prefs.LogFiles)}}
	}
	targetPort := 80
	mounts := []map[string]any{}
	environment := map[string]string{}
	switch item.ID {
	case "nginx":
		mounts = append(mounts, mount("web-data", "/usr/share/nginx/html", false))
	case "caddy":
		mounts = append(mounts, mount("web-data", "/usr/share/caddy", false), mount("caddy-data", "/data", false), mount("caddy-config", "/config", false))
	case "jellyfin":
		targetPort = 8096
		mounts = append(mounts, mount("config-data", "/config", false), mount("cache-data", "/cache", false), map[string]any{"type": "bind", "source": dockerComposeString(options.MediaDirectory), "target": "/media", "read_only": true})
	case "navidrome":
		targetPort = 4533
		mounts = append(mounts, mount("app-data", "/data", false), map[string]any{"type": "bind", "source": dockerComposeString(options.MediaDirectory), "target": "/music", "read_only": true})
	case "uptime-kuma":
		targetPort = 3001
		mounts = append(mounts, mount("app-data", "/app/data", false))
	case "freshrss":
		mounts = append(mounts, mount("app-data", "/var/www/FreshRSS/data", false), mount("extensions-data", "/var/www/FreshRSS/extensions", false))
		environment["CRON_MIN"] = "1,31"
	case "redis":
		targetPort = 6379
		app["command"] = []string{"redis-server", "--appendonly", "yes", "--requirepass", dockerComposeString(options.Password)}
		mounts = append(mounts, mount("database-data", "/data", false))
	case "postgres":
		targetPort = 5432
		environment = map[string]string{"POSTGRES_PASSWORD": dockerComposeString(options.Password), "POSTGRES_DB": "app"}
		mounts = append(mounts, mount("database-data", "/var/lib/postgresql/data", false))
	case "mysql":
		targetPort = 3306
		environment = map[string]string{"MYSQL_ROOT_PASSWORD": dockerComposeString(options.Password), "MYSQL_DATABASE": "app", "MYSQL_ROOT_HOST": "%"}
		mounts = append(mounts, mount("database-data", "/var/lib/mysql", false))
	case "mariadb":
		targetPort = 3306
		environment = map[string]string{"MARIADB_ROOT_PASSWORD": dockerComposeString(options.Password), "MARIADB_DATABASE": "app"}
		mounts = append(mounts, mount("database-data", "/var/lib/mysql", false))
	case "wordpress", "nextcloud":
		secret := randomID()
		rootSecret := randomID()
		if preview {
			secret = "********"
			rootSecret = "********"
		}
		services["database"] = map[string]any{"image": "mariadb:11.4", "restart": app["restart"], "environment": map[string]string{"MARIADB_ROOT_PASSWORD": rootSecret, "MARIADB_DATABASE": "app", "MARIADB_USER": "app", "MARIADB_PASSWORD": secret}, "volumes": []map[string]any{mount("database-data", "/var/lib/mysql", false)}}
		app["depends_on"] = []string{"database"}
		mounts = append(mounts, mount("app-data", "/var/www/html", false))
		if item.ID == "wordpress" {
			environment = map[string]string{"WORDPRESS_DB_HOST": "database", "WORDPRESS_DB_NAME": "app", "WORDPRESS_DB_USER": "app", "WORDPRESS_DB_PASSWORD": secret}
		} else {
			environment = map[string]string{"MYSQL_HOST": "database", "MYSQL_DATABASE": "app", "MYSQL_USER": "app", "MYSQL_PASSWORD": secret}
		}
	}
	if recipe := definition.Recipe; recipe != nil {
		targetPort = recipe.TargetPort
		mounts = nil
		for _, volume := range recipe.Volumes {
			mounts = append(mounts, mount(volume.Name, volume.Target, false))
		}
		if item.Media {
			mounts = append(mounts, map[string]any{"type": "bind", "source": dockerComposeString(options.MediaDirectory), "target": recipe.MediaTarget, "read_only": true})
		}
		environment = map[string]string{}
		replace := func(value string) string {
			pairs := []string{}
			for key, text := range values {
				pairs = append(pairs, "{{"+key+"}}", text)
			}
			return dockerComposeString(strings.NewReplacer(pairs...).Replace(value))
		}
		for key, value := range recipe.Environment {
			environment[key] = replace(value)
		}
		if len(recipe.Command) > 0 {
			command := []string{}
			for _, value := range recipe.Command {
				command = append(command, replace(value))
			}
			app["command"] = command
		}
		if len(recipe.Entrypoint) > 0 {
			app["entrypoint"] = recipe.Entrypoint
		}
		for name, spec := range recipe.Services {
			service := map[string]any{"image": spec.Image, "restart": app["restart"]}
			env := map[string]string{}
			for key, value := range spec.Environment {
				env[key] = replace(value)
			}
			if len(env) > 0 {
				service["environment"] = env
			}
			v := []map[string]any{}
			for _, volume := range spec.Volumes {
				v = append(v, mount(volume.Name, volume.Target, false))
			}
			if len(v) > 0 {
				service["volumes"] = v
			}
			cmd := []string{}
			for _, value := range spec.Command {
				cmd = append(cmd, replace(value))
			}
			if len(cmd) > 0 {
				service["command"] = cmd
			}
			if logging, ok := app["logging"]; ok {
				service["logging"] = logging
			}
			services[name] = service
		}
		if len(recipe.Config) > 0 {
			configs := []map[string]string{}
			for name := range recipe.Config {
				configs = append(configs, map[string]string{"source": name, "target": recipe.ConfigTarget})
			}
			app["configs"] = configs
		}
	}
	app["ports"] = []map[string]any{{"target": targetPort, "published": strconv.Itoa(options.Port), "host_ip": options.Bind, "protocol": "tcp"}}
	if len(mounts) > 0 {
		app["volumes"] = mounts
	}
	if len(environment) > 0 {
		app["environment"] = environment
	}
	dockerConfigureOpenList(item, app, mounts)
	if err := dockerConfigureAppData(definition, options, app, services); err != nil {
		return dockerProject{}, err
	}
	services["app"] = app
	// Ask Compose for the target Engine's native variant explicitly. Otherwise a
	// cached image of the same tag from another CPU can be reused and fail create.
	if arch := dockerCanonicalArchitecture(e.arch); arch == "amd64" || arch == "arm64" {
		for _, service := range services {
			service.(map[string]any)["platform"] = "linux/" + arch
		}
	}
	document := map[string]any{"services": services}
	if recipe := definition.Recipe; recipe != nil {
		for _, spec := range recipe.Ports {
			port := spec.Default
			if v, ok := options.Ports[spec.Key]; ok {
				port = v
			}
			if port < 1 || port > 65535 {
				return dockerProject{}, fmt.Errorf("%s端口需要为 1–65535", spec.Label)
			}
			service := app
			if spec.Service != "" {
				service = services[spec.Service].(map[string]any)
			}
			ports, _ := service["ports"].([]map[string]any)
			service["ports"] = append(ports, map[string]any{"target": spec.Target, "published": strconv.Itoa(port), "host_ip": options.Bind, "protocol": spec.Protocol})
		}
		if len(recipe.Config) > 0 {
			configs := map[string]any{}
			for name, content := range recipe.Config {
				pairs := []string{}
				for key, text := range values {
					pairs = append(pairs, "{{"+key+"}}", text)
				}
				content = strings.NewReplacer(pairs...).Replace(content)
				configs[name] = map[string]string{"content": dockerComposeString(content)}
			}
			document["configs"] = configs
		}
	}
	if len(volumes) > 0 {
		document["volumes"] = volumes
	}
	data, err := json.MarshalIndent(document, "", "  ")
	if err != nil {
		return dockerProject{}, err
	}
	installedInfo := dockerInstalledInfo(definition)
	installedInfo.TargetPort = targetPort
	return dockerProject{Name: options.Name, YAML: string(data), ApplicationID: item.ID, Application: options, ApplicationInfo: installedInfo}, nil
}
func (m *dockerManager) appsAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	if q.Action == "app-catalog" {
		doc := m.catalogSnapshot().Document
		apps := append([]dockerAppDefinition{}, doc.Apps...)
		for i := range apps {
			apps[i].Architectures = dockerSupportedAppArchitectures(apps[i])
		}
		send(w, apps)
		return
	}
	if q.Action == "apps-list" {
		m.listApps(w, r, owner, q)
		return
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	if q.Action == "app-uninstall" {
		job, err := m.uninstallApp(owner, e, q)
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	prefs := m.preferences(q.HostID)
	if q.Action == "app-update" {
		p, err := m.project(q.ID)
		if err != nil || p.HostID != q.HostID || p.ApplicationID == "" {
			fail(w, errors.New("应用不属于当前主机"))
			return
		}
		if q.Confirm != "更新应用" {
			fail(w, errors.New("请先确认备份数据，再更新当前版本系列的镜像"))
			return
		}
		job, err := m.startProjectJob(owner, e, p, "更新应用 · "+p.Name, func(ctx context.Context, j *dockerJob) error {
			if err := e.runCompose(ctx, m.server.dataDir, p, "compose-pull", j); err != nil {
				return err
			}
			return e.runCompose(ctx, m.server.dataDir, p, "compose-up", j)
		})
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	if q.Action == "app-reconfigure" {
		fail(w, errors.New("已安装应用可从 Compose 项目编辑配置；数据库密码修改还需应用自身同步，不会自动改写数据库已有密码"))
		return
	}
	doc := m.catalogSnapshot().Document
	if q.CatalogRevision != "" && q.CatalogRevision != doc.Revision {
		fail(w, errors.New("应用目录已更新，请重新打开安装窗口并核对参数"))
		return
	}
	definition, err := dockerDefinition(doc, q.App.ID)
	if err != nil {
		fail(w, err)
		return
	}
	p, err := dockerBuildAppDefinition(e, q.App, prefs, q.Action == "app-preview", definition)
	if err != nil {
		fail(w, err)
		return
	}
	p.HostID = q.HostID
	p.ID = randomID()
	p.Version = dockerProjectVersion(p)
	ctx, stop := context.WithTimeout(r.Context(), 15*time.Second)
	defer stop()
	var containers []struct {
		Names []string
		Ports []struct {
			PublicPort uint16
			IP         string
			Type       string
		}
	}
	if err = e.json(ctx, "GET", "/containers/json?all=1", nil, &containers, true); err != nil {
		fail(w, err)
		return
	}
	var rawPlan struct {
		Services map[string]struct {
			Ports []struct {
				Published string `json:"published"`
				Bind      string `json:"host_ip"`
				Protocol  string `json:"protocol"`
			}
		}
	}
	_ = json.Unmarshal([]byte(p.YAML), &rawPlan)
	for _, container := range containers {
		for _, port := range container.Ports {
			for _, service := range rawPlan.Services {
				for _, wanted := range service.Ports {
					protocol := port.Type
					if protocol == "" {
						protocol = "tcp"
					}
					if strconv.Itoa(int(port.PublicPort)) == wanted.Published && protocol == wanted.Protocol && (port.IP == wanted.Bind || port.IP == "" || port.IP == "0.0.0.0" || port.IP == "::" || wanted.Bind == "0.0.0.0" || wanted.Bind == "::") {
						fail(w, fmt.Errorf("端口 %d/%s 已被 Docker 容器使用，请更换端口", port.PublicPort, protocol))
						return
					}
				}
			}
		}
	}
	localPorts := []dockerPort{}
	for _, service := range rawPlan.Services {
		for _, port := range service.Ports {
			localPorts = append(localPorts, dockerPort{HostIP: port.Bind, HostPort: port.Published, Protocol: port.Protocol})
		}
	}
	if err = e.checkLocalPorts(ctx, localPorts); err != nil {
		fail(w, err)
		return
	}
	m.mu.Lock()
	duplicate := false
	for _, old := range m.store.Projects {
		duplicate = duplicate || old.HostID == p.HostID && old.Name == p.Name
	}
	m.mu.Unlock()
	if duplicate {
		fail(w, errors.New("当前主机已有同名应用或项目，请使用其他名称"))
		return
	}
	if q.Action == "app-preview" {
		var imagesDoc struct {
			Services map[string]struct{ Image string }
		}
		_ = json.Unmarshal([]byte(p.YAML), &imagesDoc)
		images := []string{}
		for _, service := range imagesDoc.Services {
			images = append(images, service.Image)
		}
		send(w, map[string]any{"YAML": p.YAML, "Images": images, "Options": p.Application, "CatalogRevision": doc.Revision, "Notice": "确认后会下载镜像并创建应用；默认使用持久化数据卷，删除应用容器时保留数据。"})
		return
	}
	if q.Confirm != "安装应用" {
		fail(w, errors.New("请先查看安装参数，再确认安装应用"))
		return
	}
	if e.ssh != nil && e.os == "windows" {
		fail(w, errors.New("远程 Windows 主机暂不支持 Compose 应用安装，请在该电脑本机操作"))
		return
	}
	m.mu.Lock()
	next := m.store
	next.Projects = append([]dockerProject{}, m.store.Projects...)
	for _, old := range next.Projects {
		if old.HostID == p.HostID && old.Name == p.Name {
			m.mu.Unlock()
			fail(w, errors.New("应用名称已被其他页面使用"))
			return
		}
	}
	if len(next.Projects) >= 100 {
		m.mu.Unlock()
		fail(w, errors.New("已达到项目配置数量上限"))
		return
	}
	next.Projects = append(next.Projects, p)
	err = m.persist(next)
	m.mu.Unlock()
	if err != nil {
		fail(w, err)
		return
	}
	job, err := m.startProjectJob(owner, e, p, "安装应用 · "+p.Name, func(ctx context.Context, j *dockerJob) error {
		j.line("开始安装应用，首次下载可能需要较长时间；可切换页面，配置已加密保存")
		if err := e.runCompose(ctx, m.server.dataDir, p, "compose-up", j); err != nil {
			return err
		}
		j.line("应用容器部署完成。首次初始化可能仍需等待，请到“已安装应用”查看状态和访问方式")
		return nil
	})
	if err != nil {
		fail(w, fmt.Errorf("配置已保存，请到已安装应用重试启动：%w", err))
		return
	}
	send(w, map[string]any{"Job": job, "ProjectID": p.ID})
}
func (m *dockerManager) listApps(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	doc := m.catalogSnapshot().Document
	m.mu.Lock()
	projects := []dockerProject{}
	for _, p := range m.store.Projects {
		if p.HostID == q.HostID && p.ApplicationID != "" {
			p.Bundle = nil
			p.BundleDirectories = nil
			p.YAML = ""
			p.Env = ""
			p.Application.Password = ""
			p.Application.Values = nil
			projects = append(projects, p)
		}
	}
	m.mu.Unlock()
	type entry struct {
		Project                          dockerProject
		State, URL, Access, Instructions string
		Running, Total                   int
		Name                             string
		Endpoints                        []string
		RuntimeState                     string
		Operation                        *dockerAppOperation `json:",omitempty"`
	}
	out := []entry{}
	containers := []struct {
		State, Status string
		Labels        map[string]string
		Ports         []struct {
			PublicPort, PrivatePort int
			Type, IP                string
		}
	}{}
	engine, err := m.engine(owner, q.HostID)
	if err == nil {
		ctx, stop := context.WithTimeout(r.Context(), 15*time.Second)
		defer stop()
		err = engine.json(ctx, "GET", "/containers/json?all=1", nil, &containers, true)
	}
	for _, p := range projects {
		row := entry{Project: p, State: "not-created"}
		info := p.ApplicationInfo
		candidates := []dockerAppEndpoint{}
		states := []dockerStateSummary{}
		if item, ie := dockerDefinition(doc, p.ApplicationID); ie == nil {
			if info.Name == "" {
				info = dockerInstalledInfo(item)
			}
			if info.TargetPort == 0 && item.Template == nil {
				info.TargetPort = 80
				if item.Recipe != nil {
					info.TargetPort = item.Recipe.TargetPort
				} else if port := map[string]int{"jellyfin": 8096, "navidrome": 4533, "uptime-kuma": 3001, "redis": 6379, "postgres": 5432, "mysql": 3306, "mariadb": 3306}[item.ID]; port > 0 {
					info.TargetPort = port
				}
			}
		}
		row.Name, row.Instructions = info.Name, info.Instructions
		for _, c := range containers {
			if c.Labels["com.docker.compose.project"] == p.Name {
				if c.Labels["io.hamster.toolbox.init-data"] == "true" {
					continue
				}
				row.Total++
				states = append(states, dockerStateSummary{c.State, c.Status})
				if c.State == "running" {
					row.Running++
				}
				for _, port := range c.Ports {
					if port.PublicPort > 0 {
						if c.State == "running" && (port.Type == "tcp" || port.Type == "") {
							candidates = append(candidates, dockerAppEndpoint{port.IP, port.PublicPort, port.PrivatePort})
						}
						address := net.JoinHostPort(port.IP, strconv.Itoa(port.PublicPort)) + "/" + port.Type
						if !containsString(row.Endpoints, address) {
							row.Endpoints = append(row.Endpoints, address)
						}
					}
				}
			}
		}
		row.State = dockerAppState(states)
		if err != nil {
			row.State = "unknown"
		}
		row.RuntimeState = row.State
		row.Operation = m.appOperation(owner, p, row.Total)
		if row.Operation != nil {
			if row.Operation.Status == "running" {
				row.State = row.Operation.State
			} else if row.Total == 0 && (row.Operation.Status == "failed" || row.Operation.Status == "cancelled") {
				row.State = "install-failed"
				if row.Operation.State == "uninstalling" {
					row.State = "uninstall-failed"
				}
			}
		}
		host := ""
		endpoint, available := dockerChooseAppEndpoint(candidates, info.TargetPort, p.Application.Port)
		h, he := m.host(p.HostID)
		if he == nil {
			if h.Kind == "local" && owner == "local" {
				host = endpoint.Bind
				if host == "0.0.0.0" || host == "" {
					host = "127.0.0.1"
				}
				if host == "::" {
					host = "::1"
				}
			} else if h.Kind == "ssh" && !dockerLoopbackBind(endpoint.Bind) {
				profile, pe := m.server.serverManager().profile(h.SSHProfileID)
				if pe == nil {
					host = profile.Host
				}
			}
		}
		row.Access = "仅 Docker 主机本机访问；远程访问需端口转发，或在配置中明确更改绑定地址并配置防火墙"
		if available && host == "" && !dockerLoopbackBind(endpoint.Bind) {
			row.Access = fmt.Sprintf("已允许其他设备访问；请使用 Docker 主机的可达 IP:%d，并确认端口已放行", endpoint.Port)
		}
		if available && host != "" {
			row.Access = net.JoinHostPort(host, strconv.Itoa(endpoint.Port))
			if info.Name != "" && !info.NoWeb {
				scheme := info.Scheme
				if scheme == "" {
					scheme = "http"
				}
				row.URL = scheme + "://" + row.Access + info.WebPath
			}
		}
		if !available {
			row.Access = "尚未确认运行中的应用访问端口，请查看容器状态和实际端口映射"
		}
		out = append(out, row)
	}
	send(w, out)
}
