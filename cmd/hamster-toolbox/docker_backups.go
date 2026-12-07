package main

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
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

type dockerMountBackup struct {
	ID, Owner, HostID, Container, Destination, Image, SHA256 string
	Created                                                  time.Time
	Bytes                                                    int64
}

var dockerBackupIDRE = regexp.MustCompile(`^[a-f0-9]{16,64}$`)

const dockerBackupMax = int64(32) << 30

func (m *dockerManager) backupDir() string { return filepath.Join(m.server.dataDir, "docker-backups") }

// Normalize one selected mount to an archive rooted at '.', refusing links or
// special files that could escape the restored volume. Nothing is extracted locally.
func dockerBackupTar(input io.Reader, output io.Writer) error {
	tr := tar.NewReader(io.LimitReader(input, dockerBackupMax+1))
	tw := tar.NewWriter(output)
	defer tw.Close()
	root := ""
	var total int64
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return tw.Close()
		}
		if err != nil {
			return err
		}
		name := path.Clean(h.Name)
		if strings.HasPrefix(name, "/") || strings.ContainsAny(name, "\\:\x00") || name == ".." || strings.HasPrefix(name, "../") {
			return errors.New("归档含不安全路径")
		}
		parts := strings.SplitN(name, "/", 2)
		if root == "" {
			root = parts[0]
		}
		if parts[0] != root {
			return errors.New("归档需要包含单个挂载根目录")
		}
		if len(parts) == 1 {
			if h.Typeflag != tar.TypeDir {
				return errors.New("请选择目录挂载进行备份")
			}
			continue
		}
		h.Name = parts[1]
		if h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeDir {
			return errors.New("当前备份仅支持普通文件与目录，含链接、设备或特殊文件时请使用应用自己的备份工具")
		}
		total += h.Size
		if total > dockerBackupMax {
			return errors.New("单份备份最多 32 GB")
		}
		if err = tw.WriteHeader(h); err != nil {
			return err
		}
		if _, err = io.Copy(tw, tr); err != nil {
			return err
		}
	}
}
func (m *dockerManager) backupAPI(w http.ResponseWriter, r *http.Request, owner string, e *dockerEngine, q dockerRequest) {
	if e.os != "linux" {
		fail(w, errors.New("目录备份与新卷恢复暂支持 Linux 容器（包括 Windows/macOS Docker Desktop 的 Linux 引擎）"))
		return
	}
	if q.Action == "backups-list" {
		out := []dockerMountBackup{}
		entries, _ := os.ReadDir(m.backupDir())
		for _, entry := range entries {
			if strings.HasSuffix(entry.Name(), ".json") {
				b, err := os.ReadFile(filepath.Join(m.backupDir(), entry.Name()))
				var v dockerMountBackup
				if err == nil && json.Unmarshal(b, &v) == nil && v.Owner == owner && v.HostID == q.HostID {
					v.Owner = ""
					out = append(out, v)
				}
			}
		}
		send(w, out)
		return
	}
	if q.Action == "mount-backup" {
		if err := dockerResourceID(q.ID); err != nil {
			fail(w, err)
			return
		}
		var c dockerContainerInspection
		if err := e.json(r.Context(), "GET", "/containers/"+q.ID+"/json", nil, &c, true); err != nil {
			fail(w, err)
			return
		}
		if c.State.Status != "exited" {
			fail(w, errors.New("请先停止容器，并确认没有其他服务写入同一挂载目录，再创建一致性备份"))
			return
		}
		found := false
		for _, mt := range c.Mounts {
			if mt.Destination == q.MountPath && (mt.Type == "volume" || mt.Type == "bind") {
				found = true
			}
		}
		name := strings.TrimPrefix(c.Name, "/")
		if !found || q.Confirm != name {
			fail(w, errors.New("请选择此容器的目录挂载，并输入容器名称确认备份"))
			return
		}
		job, err := m.startEngineJob(owner, e, "备份目录 · "+name, []string{"*"}, func(ctx context.Context, j *dockerJob) error {
			var latest dockerContainerInspection
			if err := e.json(ctx, "GET", "/containers/"+q.ID+"/json", nil, &latest, true); err != nil {
				return err
			}
			if latest.State.Status != "exited" {
				return errors.New("容器状态已变化，请停止后重试")
			}
			if err := os.MkdirAll(m.backupDir(), 0700); err != nil {
				return err
			}
			id := randomID()
			file := filepath.Join(m.backupDir(), id+".tar")
			f, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return err
			}
			complete := false
			defer func() {
				f.Close()
				if !complete {
					os.Remove(file)
				}
			}()
			response, err := e.request(ctx, "GET", "/containers/"+q.ID+"/archive?path="+url.QueryEscape(q.MountPath), nil, true)
			if err != nil {
				return err
			}
			defer response.Body.Close()
			hash := sha256.New()
			j.line("备份保存到工具箱电脑的数据目录；内容未加密，可能包含私密文件。请确保同一卷没有其他写入者。")
			if err = dockerBackupTar(response.Body, io.MultiWriter(f, hash)); err != nil {
				return err
			}
			if err = f.Sync(); err != nil {
				return err
			}
			info, err := f.Stat()
			if err != nil {
				return err
			}
			if err = f.Close(); err != nil {
				return err
			}
			v := dockerMountBackup{ID: id, Owner: owner, HostID: q.HostID, Container: name, Destination: q.MountPath, Image: c.Image, SHA256: hex.EncodeToString(hash.Sum(nil)), Created: time.Now(), Bytes: info.Size()}
			data, _ := json.Marshal(v)
			if err = os.WriteFile(filepath.Join(m.backupDir(), id+".json"), data, 0600); err != nil {
				return err
			}
			complete = true
			j.line("目录备份完成：" + id + "；恢复会创建新数据卷，不覆盖现有卷。")
			return nil
		})
		if err != nil {
			fail(w, err)
		} else {
			send(w, job)
		}
		return
	}
	if !dockerBackupIDRE.MatchString(q.BackupID) || !dockerNameRE.MatchString(q.Name) || q.Confirm != q.Name {
		fail(w, errors.New("请选择备份，并输入新数据卷名称确认"))
		return
	}
	data, err := os.ReadFile(filepath.Join(m.backupDir(), q.BackupID+".json"))
	var v dockerMountBackup
	if err != nil || json.Unmarshal(data, &v) != nil || v.ID != q.BackupID || v.Bytes <= 0 || v.Bytes > dockerBackupMax || v.Owner != owner || v.HostID != q.HostID {
		fail(w, errors.New("备份不存在或不属于当前主机与会话"))
		return
	}
	job, err := m.startEngineJob(owner, e, "恢复至新卷 · "+q.Name, []string{"*"}, func(ctx context.Context, j *dockerJob) error {
		var exists any
		if err := e.json(ctx, "GET", "/volumes/"+url.PathEscape(q.Name), nil, &exists, true); err == nil {
			return errors.New("数据卷名称已存在，请使用新名称，避免覆盖数据")
		} else {
			var api *dockerAPIError
			if !errors.As(err, &api) || api.Status != 404 {
				return err
			}
		}
		f, err := os.Open(filepath.Join(m.backupDir(), v.ID+".tar"))
		if err != nil {
			return err
		}
		defer f.Close()
		hash := sha256.New()
		n, err := io.Copy(hash, io.LimitReader(f, dockerBackupMax+1))
		if err != nil || n != v.Bytes || hex.EncodeToString(hash.Sum(nil)) != v.SHA256 {
			return errors.New("备份校验失败，拒绝恢复")
		}
		if _, err = f.Seek(0, 0); err != nil {
			return err
		}
		var image any
		if err = e.json(ctx, "GET", "/images/"+url.PathEscape(v.Image)+"/json", nil, &image, true); err != nil {
			return errors.New("原容器镜像已不在目标主机，请先恢复该镜像后再恢复目录")
		}
		if err = e.json(ctx, "POST", "/volumes/create", map[string]any{"Name": q.Name, "Labels": map[string]string{"io.hamster.toolbox.restore": v.ID}}, nil, true); err != nil {
			return err
		}
		j.line("已创建新卷 " + q.Name + "；若中途失败，新卷中的部分内容会保留，重试请换新名称。")
		var helper struct{ ID string }
		body := map[string]any{"Image": v.Image, "Cmd": []string{"/bin/true"}, "HostConfig": map[string]any{"NetworkMode": "none", "Mounts": []any{map[string]any{"Type": "volume", "Source": q.Name, "Target": "/hamster-restore", "VolumeOptions": map[string]bool{"NoCopy": true}}}}, "Labels": map[string]string{"io.hamster.toolbox.restore": v.ID}}
		if err = e.json(ctx, "POST", "/containers/create?name=hamster-restore-"+strings.ToLower(randomID())[:12], body, &helper, true); err != nil {
			return err
		}
		defer func() {
			cleanup, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			// v=true removes only helper-created anonymous image volumes; the
			// explicitly named restore volume is preserved by Docker.
			if err := e.json(cleanup, "DELETE", "/containers/"+helper.ID+"?force=true&v=true", nil, nil, true); err != nil {
				j.line("临时容器清理失败，请检查：" + helper.ID)
			}
		}()
		// The helper never starts: no image command is executed, only archive transfer.
		req, err := http.NewRequestWithContext(ctx, "PUT", "http://docker/"+e.apiVersion+"/containers/"+helper.ID+"/archive?path=/hamster-restore&noOverwriteDirNonDir=true", f)
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/x-tar")
		res, err := e.streamingClient().Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
			return fmt.Errorf("恢复失败 HTTP %d：%s", res.StatusCode, b)
		}
		j.line("恢复完成：" + q.Name + "；请在应用配置中明确选择此卷后再部署。原卷未覆盖，容器未自动启动。")
		return nil
	})
	if err != nil {
		fail(w, err)
	} else {
		send(w, job)
	}
}
