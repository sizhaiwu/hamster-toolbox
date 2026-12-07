package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

var dockerProjectNameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)

func dockerProjectVersion(p dockerProject) string {
	sum := sha256.Sum256([]byte(p.YAML + "\x00" + p.Env + "\x00" + p.TemplateSHA))
	return hex.EncodeToString(sum[:])
}
func (m *dockerManager) project(id string) (dockerProject, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.loadErr != nil {
		return dockerProject{}, m.loadErr
	}
	for _, p := range m.store.Projects {
		if p.ID == id {
			return p, nil
		}
	}
	return dockerProject{}, errors.New("Compose 项目不存在")
}
func (m *dockerManager) projectAPI(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	importing := q.Action == "project-import"
	if q.Action == "project-read" {
		p, err := m.project(q.ID)
		if err != nil || p.HostID != q.HostID {
			if err == nil {
				err = errors.New("项目不属于当前主机")
			}
			fail(w, err)
			return
		}
		p.Bundle = nil
		p.BundleDirectories = nil
		send(w, p)
		return
	}
	if q.Action == "project-import" {
		e, err := m.engine(owner, q.HostID)
		if err != nil {
			fail(w, err)
			return
		}
		p := q.Project
		p.HostID = q.HostID
		p.External = true
		if !dockerProjectNameRE.MatchString(p.Name) || !dockerProjectDirectory(e, p.Directory) {
			fail(w, errors.New("请输入有效的项目名称及目标主机上的绝对目录"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()
		p, err = e.readProjectFiles(ctx, p)
		if err != nil {
			fail(w, err)
			return
		}
		p.ID = ""
		p.Version = ""
		m.mu.Lock()
		for _, old := range m.store.Projects {
			if old.External && old.HostID == p.HostID && old.Name == p.Name && old.Directory == p.Directory {
				p.ID, p.Version = old.ID, old.Version
			}
		}
		m.mu.Unlock()
		q.Project = p
		q.Action = "project-save"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.store
	next.Projects = append([]dockerProject{}, m.store.Projects...)
	if q.Action == "project-delete" {
		if q.Confirm != "移除" {
			fail(w, errors.New("请输入“移除”确认，只移除工具箱配置，不删除容器、主机文件或存储卷"))
			return
		}
		for _, p := range m.store.Projects {
			if p.ID == q.ID && p.HostID != q.HostID {
				fail(w, errors.New("项目不属于当前主机"))
				return
			}
			if p.ID == q.ID && q.ConfigVersion != "" && q.ConfigVersion != p.Version {
				fail(w, errors.New("项目配置已变化，请刷新后重新确认"))
				return
			}
			if p.ID == q.ID && m.projectBusyLocked(p) {
				fail(w, errors.New("项目有任务运行中，请完成或取消后再移除配置"))
				return
			}
		}
		next.Projects = []dockerProject{}
		for _, p := range m.store.Projects {
			if p.ID != q.ID {
				next.Projects = append(next.Projects, p)
			}
		}
		if err := m.persist(next); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]bool{"OK": true})
		return
	}
	p := q.Project
	p.Bundle, p.BundleDirectories, p.TemplateSHA, p.TemplateSlug = nil, nil, "", ""
	if !dockerProjectNameRE.MatchString(p.Name) || len(p.YAML) == 0 || len(p.YAML) > 1024*1024 || len(p.Env) > 128*1024 || strings.ContainsRune(p.YAML+p.Env, 0) {
		fail(w, errors.New("项目名称使用小写字母、数字、短横线或下划线；YAML 最多 1 MB，环境文件最多 128 KB"))
		return
	}
	validHost := false
	for _, h := range m.store.Hosts {
		if h.ID == p.HostID {
			validHost = true
		}
	}
	if !validHost {
		fail(w, errors.New("请选择已有 Docker 主机"))
		return
	}
	found := false
	for i, old := range next.Projects {
		if old.HostID == p.HostID && old.Name == p.Name && old.ID != p.ID {
			fail(w, errors.New("此主机已有同名项目，请使用其他项目名称"))
			return
		}
		if old.ID == p.ID {
			if m.projectBusyLocked(old) {
				fail(w, errors.New("项目正在执行任务，完成或取消后再编辑配置"))
				return
			}
			p.ApplicationID, p.Application = old.ApplicationID, old.Application
			p.ApplicationInfo = old.ApplicationInfo
			p.Bundle, p.BundleDirectories, p.TemplateSHA = old.Bundle, old.BundleDirectories, old.TemplateSHA
			p.TemplateSlug = old.TemplateSlug
			if old.Name != p.Name {
				fail(w, errors.New("已有项目不能直接更换名称，否则会创建另一套容器；请保持原名称，或新建独立项目"))
				return
			}
			if old.External && !importing && (old.YAML != p.YAML || old.Env != p.Env) {
				fail(w, errors.New("接管的项目请在原目录编辑，然后重新导入；工具箱不覆盖原文件"))
				return
			}
			if old.HostID != p.HostID || old.External != p.External || old.Directory != p.Directory {
				fail(w, errors.New("已有项目不能更换主机或工作目录，请新建项目"))
				return
			}
			if old.Version != p.Version {
				fail(w, errors.New("项目已在其他页面修改，请重新读取后合并"))
				return
			}
			found = true
			p.Version = dockerProjectVersion(p)
			next.Projects[i] = p
		}
	}
	if !found {
		if p.External && !importing {
			fail(w, errors.New("已有目录请通过“接管已有目录”导入"))
			return
		}
		p.ApplicationID, p.Application = "", dockerAppOptions{}
		p.ApplicationInfo = dockerInstalledAppInfo{}
		if p.ID != "" {
			fail(w, errors.New("项目已被移除"))
			return
		}
		if len(next.Projects) >= 100 {
			fail(w, errors.New("最多保存 100 个 Compose 项目"))
			return
		}
		p.ID = randomID()
		p.Version = dockerProjectVersion(p)
		next.Projects = append(next.Projects, p)
	}
	if err := m.persist(next); err != nil {
		fail(w, err)
		return
	}
	p.Bundle, p.BundleDirectories = nil, nil
	send(w, p)
}
func dockerProjectDirectory(e *dockerEngine, dir string) bool {
	if strings.ContainsAny(dir, "\x00\r\n") || len(dir) > 2048 {
		return false
	}
	if e.ssh != nil {
		return strings.HasPrefix(dir, "/") && path.Clean(dir) != "/"
	}
	return filepath.IsAbs(dir) && filepath.Clean(dir) != filepath.VolumeName(dir)+string(filepath.Separator)
}
func (e *dockerEngine) readProjectFiles(ctx context.Context, p dockerProject) (dockerProject, error) {
	read := func(name string) ([]byte, error) {
		filename := filepath.Join(p.Directory, name)
		st, err := os.Stat(filename)
		if err != nil {
			return nil, err
		}
		if !st.Mode().IsRegular() {
			return nil, errors.New("项目配置需要是普通文件")
		}
		f, err := os.Open(filename)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		return io.ReadAll(io.LimitReader(f, 1024*1024+1))
	}
	if e.ssh != nil {
		sc, err := sftp.NewClient(e.ssh)
		if err != nil {
			return p, err
		}
		defer sc.Close()
		stop := context.AfterFunc(ctx, func() { sc.Close() })
		defer stop()
		read = func(name string) ([]byte, error) {
			f, err := sc.Open(path.Join(p.Directory, name))
			if err != nil {
				return nil, err
			}
			defer f.Close()
			return io.ReadAll(io.LimitReader(f, 1024*1024+1))
		}
	}
	var data []byte
	var err error
	for _, name := range []string{"compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"} {
		data, err = read(name)
		if err == nil {
			break
		}
	}
	if err != nil {
		return p, errors.New("目录中没有可读取的 compose.yaml / docker-compose.yml，请检查目录、文件和 SFTP 权限")
	}
	if len(data) > 1024*1024 {
		return p, errors.New("Compose 文件超过 1 MB")
	}
	p.YAML = string(data)
	p.Env = ""
	data, err = read(".env")
	if err == nil {
		if len(data) > 128*1024 {
			return p, errors.New("环境文件超过 128 KB")
		}
		p.Env = string(data)
	} else if !os.IsNotExist(err) {
		return p, errors.New("无法读取项目 .env 文件，请检查权限")
	}
	p.Version = dockerProjectVersion(p)
	return p, nil
}

func (m *dockerManager) composeJob(owner string, e *dockerEngine, q dockerRequest) (dockerJobInfo, error) {
	p, err := m.project(q.ID)
	if err != nil {
		return dockerJobInfo{}, err
	}
	if p.HostID != e.host.ID {
		return dockerJobInfo{}, errors.New("项目不属于当前主机")
	}
	if q.Action == "compose-down" && q.Confirm != "停止并移除" {
		return dockerJobInfo{}, errors.New("请输入“停止并移除”确认；保留存储卷和主机目录")
	}
	if e.ssh != nil && e.os == "windows" {
		return dockerJobInfo{}, errors.New("Windows 远程 Docker 可管理容器和镜像；Compose 请在目标电脑本地使用，或连接 Linux Docker 主机")
	}
	return m.startProjectJob(owner, e, p, q.Action+" · "+p.Name, func(ctx context.Context, j *dockerJob) error {
		return e.runCompose(ctx, m.server.dataDir, p, q.Action, j)
	})
}

func (e *dockerEngine) runCompose(ctx context.Context, dataDir string, p dockerProject, action string, j *dockerJob) error {
	ctx, cleanup, err := e.composeAuthentication(ctx)
	if err != nil {
		return err
	}
	defer cleanup()
	ctx = context.WithValue(ctx, dockerComposeEnvKey{}, dockerComposeUnsetKeys(p.Env))
	if p.TemplateSHA != "" {
		if !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(p.TemplateSHA) || !dockerTemplateSlugRE.MatchString(p.TemplateSlug) {
			return errors.New("安装模板记录无效")
		}
		data, err := os.ReadFile(filepath.Join(dataDir, "docker-app-templates", p.TemplateSHA+".zip"))
		if err != nil {
			return errors.New("此应用的模板文件丢失，请从数据目录备份恢复 docker-app-templates")
		}
		b, err := dockerReadTemplate(data, p.TemplateSlug)
		if err != nil || b.SHA != p.TemplateSHA {
			return errors.New("模板文件校验失败，请从备份恢复")
		}
		p.Bundle, p.BundleDirectories = b.Files, b.Directories
	}

	dir := p.Directory
	if e.ssh == nil {
		if !p.External {
			dir = dockerLocalProjectDir(dataDir, p.ID)
			if err := os.MkdirAll(dir, 0700); err != nil {
				return err
			}
		}
	} else {
		sc, err := sftp.NewClient(e.ssh)
		if err != nil {
			return err
		}
		defer sc.Close()
		stop := context.AfterFunc(ctx, func() { sc.Close() })
		defer stop()
		if !p.External {
			home, err := sc.Getwd()
			if err != nil || !strings.HasPrefix(home, "/") {
				return errors.New("远程 Compose 需要 POSIX / Linux SSH 主机")
			}
			dir = path.Join(home, ".local/share/hamster-toolbox/docker-projects", p.ID)
			if err = sc.MkdirAll(dir); err != nil {
				return err
			}
			_ = sc.Chmod(dir, 0700)
		}
	}
	// External projects keep their original files and relative paths. Read-only adoption
	// deliberately avoids rewriting .env or taking ownership of unrelated files.
	if p.External {
		current, err := e.readProjectFiles(ctx, p)
		if err != nil {
			return err
		}
		if dockerProjectVersion(current) != p.Version {
			return errors.New("主机上的 Compose 文件已变化，请重新导入该目录后再操作")
		}
	}
	filename := "compose.yaml"
	if p.External {
		filename = ""
	} // Let Compose choose the original supported filename.
	args := []string{"compose", "--project-name", p.Name, "--project-directory", dir}
	if filename != "" {
		if err := e.writeProjectBundle(ctx, dir, p); err != nil {
			return err
		}
		if e.ssh == nil {
			for name, text := range map[string]string{"compose.yaml": p.YAML, ".env": p.Env} {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
					return err
				}
				_ = os.Chmod(filepath.Join(dir, name), 0600)
			}
		} else {
			sc, err := sftp.NewClient(e.ssh)
			if err != nil {
				return err
			}
			defer sc.Close()
			for name, text := range map[string]string{"compose.yaml": p.YAML, ".env": p.Env} {
				f, err := sc.OpenFile(path.Join(dir, name), os.O_CREATE|os.O_WRONLY|os.O_TRUNC)
				if err != nil {
					return err
				}
				_ = f.Chmod(0600)
				_, err = io.WriteString(f, text)
				ce := f.Close()
				if err != nil {
					return err
				}
				if ce != nil {
					return ce
				}
			}
		}
		args = append(args, "--file", joinDockerPath(e, dir, filename))
	}
	commands := map[string][]string{"compose-check": {"config", "--quiet"}, "compose-up": {"up", "--detach"}, "compose-pull": {"pull"}, "compose-stop": {"stop", "--timeout", "10"}, "compose-start": {"start"}, "compose-restart": {"restart", "--timeout", "10"}, "compose-down": {"down", "--timeout", "10"}, "app-uninstall": {"down", "--timeout", "10", "--remove-orphans"}, "compose-logs": {"logs", "--no-color", "--tail", "300"}}
	operation, ok := commands[action]
	if !ok {
		return errors.New("Compose 操作无效")
	}
	if err := e.composeCommand(ctx, dir, append(append([]string{}, args...), "version"), io.Discard); err != nil {
		return errors.New("未检测到可用的 Docker Compose 插件，请先安装 Compose；Docker Desktop 通常已包含")
	}
	if action != "compose-check" && action != "compose-logs" {
		j.line("正在检查 Compose 配置")
		if err := e.composeCommand(ctx, dir, append(append([]string{}, args...), "config", "--quiet"), &dockerJobWriter{job: j}); err != nil {
			return fmt.Errorf("配置校验失败：%w", err)
		}
	}
	j.line("正在执行：" + action + " · " + p.Name)
	err = e.composeCommand(ctx, dir, append(args, operation...), &dockerJobWriter{job: j})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if action == "compose-logs" {
		return err
	}
	return dockerComposeFailure(err, j.info().Logs)
}
func joinDockerPath(e *dockerEngine, dir, name string) string {
	if e.ssh != nil {
		return path.Join(dir, name)
	}
	return filepath.Join(dir, name)
}
func (e *dockerEngine) composeCommand(ctx context.Context, dir string, args []string, output io.Writer) error {
	if config, _ := ctx.Value(dockerComposeConfigKey{}).(string); config != "" {
		args = append([]string{"--config", config}, args...)
	}
	unset, _ := ctx.Value(dockerComposeEnvKey{}).([]string)
	if e.ssh == nil {
		program, err := dockerProgram()
		if err != nil {
			return errors.New("没有找到 Docker CLI，请安装 Docker Desktop 或 Docker CLI 与 Compose 插件")
		}
		cmd := exec.CommandContext(ctx, program, args...)
		prepareDockerCommand(cmd)
		cmd.Dir = dir
		cmd.Env = dockerFilterComposeEnvironment(dockerCLIEnvironmentForProgram(e.endpoint, program), unset)
		cmd.Stdout = output
		cmd.Stderr = output
		cmd.WaitDelay = 3 * time.Second
		return cmd.Run()
	}
	session, err := e.ssh.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	stop := context.AfterFunc(ctx, func() { session.Close() })
	defer stop()
	session.Stdout = output
	session.Stderr = output
	if e.endpoint != "" {
		args = append([]string{"--host", e.endpoint}, args...)
	}
	prefix := ""
	if len(unset) > 0 {
		prefix = "env "
		for _, key := range unset {
			prefix += "-u " + dockerQuote(key) + " "
		}
	}
	return session.Run("cd " + dockerQuote(dir) + " && " + prefix + dockerRemoteCommand(args))
}

type dockerJobWriter struct {
	job *dockerJob
}

func (w *dockerJobWriter) Write(b []byte) (int, error) {
	// stdout and stderr may call Write concurrently; logging itself owns the lock.
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if line != "" {
			w.job.line(line)
		}
	}
	return len(b), nil
}
