package main

import (
	"context"
	"errors"
	"fmt"
)

// Uninstall is one persistent background operation: only remove the saved app
// after Compose down succeeds. Named volumes and host directories are retained.
func (m *dockerManager) uninstallApp(owner string, e *dockerEngine, q dockerRequest) (dockerJobInfo, error) {
	p, err := m.project(q.ID)
	if err != nil || p.HostID != e.host.ID || p.ApplicationID == "" || p.External {
		return dockerJobInfo{}, errors.New("应用不存在或不属于当前主机，请刷新后重试")
	}
	if q.Confirm != "卸载应用" {
		return dockerJobInfo{}, errors.New("请输入“卸载应用”确认；将停止并移除应用容器和配置，保留数据卷及主机目录")
	}
	if q.ConfigVersion != "" && q.ConfigVersion != p.Version {
		return dockerJobInfo{}, errors.New("应用配置已变化，请刷新后重新确认卸载")
	}
	return m.startProjectJob(owner, e, p, "卸载应用 · "+p.Name, func(ctx context.Context, j *dockerJob) error {
		j.line("正在卸载应用；保留 Docker 数据卷和主机目录中的数据")
		if err := e.runCompose(ctx, m.server.dataDir, p, "app-uninstall", j); err != nil {
			return fmt.Errorf("卸载未完成，应用配置已保留，请查看日志后重试：%w", err)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := m.removeUninstalledApp(p); err != nil {
			return fmt.Errorf("容器已移除，但应用配置未能移除；请使用“移除配置”重试：%w", err)
		}
		j.line("应用已卸载并从已安装列表移除；原数据卷和主机目录保留")
		return nil
	})
}

func (m *dockerManager) removeUninstalledApp(p dockerProject) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.store
	next.Projects = make([]dockerProject, 0, len(m.store.Projects))
	found := false
	for _, current := range m.store.Projects {
		if current.ID != p.ID {
			next.Projects = append(next.Projects, current)
			continue
		}
		if current.HostID != p.HostID || current.Version != p.Version || current.ApplicationID != p.ApplicationID || current.External {
			return errors.New("应用配置已变化，请刷新后重新确认")
		}
		found = true
	}
	if !found {
		return errors.New("应用配置已被移除，请刷新列表")
	}
	return m.persist(next)
}
