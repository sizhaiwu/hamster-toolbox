package main

import (
	"context"
	"errors"
)

// Streams own a cancellable lifetime, just like jobs, without buffering media or
// image archives. Registration and desktop idle checks share the same lock.
func (m *dockerManager) beginStream(parent context.Context, owner string, e *dockerEngine, kind, resource string) (context.Context, func(), error) {
	release, err := m.beginActivity()
	if err != nil {
		return nil, nil, err
	}
	defer release()
	m.mu.Lock()
	defer m.mu.Unlock()
	if err = m.checkEngineLocked(owner, e); err != nil {
		return nil, nil, err
	}
	if m.closed || len(m.streams) >= 64 {
		return nil, nil, errors.New("活动终端或下载过多，请关闭不用的连接后重试")
	}
	for _, u := range m.uploads {
		if u.HostID == e.host.ID {
			return nil, nil, errors.New("此主机正在导入镜像，请等待完成")
		}
	}
	for _, j := range m.jobs {
		if j.HostID != e.host.ID || j.summary().Status != "running" {
			continue
		}
		for _, key := range j.resources {
			if key == "*" || key == resource {
				return nil, nil, errors.New("所选资源有任务运行中，请等待完成后打开")
			}
		}
	}
	ctx, cancel := context.WithCancel(parent)
	id := randomID()
	if m.streams == nil {
		m.streams = map[string]dockerStreamActivity{}
	}
	m.streams[id] = dockerStreamActivity{Owner: owner, HostID: e.host.ID, Kind: kind, Resource: resource, cancel: cancel}
	return ctx, func() { cancel(); m.mu.Lock(); delete(m.streams, id); m.mu.Unlock() }, nil
}
