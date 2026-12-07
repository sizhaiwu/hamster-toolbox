package main

import (
	"context"
	"errors"
	"time"
)

// Only successful engine checks resolve pending setup. The original reason and
// completion time remain in history; a later readiness line records recovery.
func (m *dockerManager) resolveSetupLocked(owner, hostID string) {
	for _, j := range m.jobs {
		j.mu.Lock()
		resolve := j.Owner == owner && j.HostID == hostID && j.Status == "attention" && (j.Name == "setup-install" || j.Name == "setup-start")
		previous := ""
		if resolve {
			previous = j.Error
			j.Status = "done"
			j.Error = ""
		}
		j.mu.Unlock()
		if resolve {
			j.line("后续检测确认 Docker 引擎已就绪，已自动连接。先前等待原因：" + previous)
		}
	}
}
func (m *dockerManager) resolveSetup(owner, hostID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.resolveSetupLocked(owner, hostID)
}

func (m *dockerManager) acceptSetupEngine(owner string, h dockerHost, e *dockerEngine) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	valid := false
	for _, current := range m.store.Hosts {
		if current == h {
			valid = true
			break
		}
	}
	if m.closed || !valid || m.setupPaused[h.ID] {
		e.close()
		return errors.New("检测期间主机配置已更改或工具箱正在退出，请重新检测")
	}
	key := owner + "\x00" + h.ID
	if old := m.clients[key]; old == nil {
		m.clients[key] = e
	} else if old != e {
		e.close()
	}
	m.resolveSetupLocked(owner, h.ID)
	return nil
}

// Polls only probe pending local setup, once per host per 10 seconds. No native
// installer, system service, SSH authentication or privilege prompt is launched.
func (m *dockerManager) checkSetupReadiness(owner string) {
	if owner != "local" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	if m.setupChecking == nil {
		m.setupChecking = map[string]bool{}
		m.setupCheckAfter = map[string]time.Time{}
	}
	for _, h := range m.store.Hosts {
		if h.Kind != "local" || m.setupPaused[h.ID] || m.setupChecking[h.ID] || time.Now().Before(m.setupCheckAfter[h.ID]) {
			continue
		}
		pending, running := false, false
		for _, j := range m.jobs {
			v := j.summary()
			if j.Owner == owner && v.HostID == h.ID && (v.Name == "setup-install" || v.Name == "setup-start") {
				pending = pending || v.Status == "attention"
				running = running || v.Status == "running"
			}
		}
		if !pending || running {
			continue
		}
		m.setupChecking[h.ID] = true
		m.setupCheckAfter[h.ID] = time.Now().Add(10 * time.Second)
		go func(h dockerHost) {
			defer func() { m.mu.Lock(); delete(m.setupChecking, h.ID); m.mu.Unlock() }()
			ctx, stop := context.WithTimeout(context.Background(), 4*time.Second)
			defer stop()
			engine, err := newDockerEngine(ctx, h, nil)
			if err != nil {
				return
			}
			if ctx.Err() != nil {
				engine.close()
				return
			}
			_ = m.acceptSetupEngine(owner, h, engine)
		}(h)
	}
}
