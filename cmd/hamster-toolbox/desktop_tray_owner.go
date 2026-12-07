package main

import (
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

const desktopTrayLeaseTime = 12 * time.Second

// The native icon remains available until a live desktop tray claims it.
// Expiring the lease restores the fallback even if Electron crashes.
type desktopTrayOwnership struct {
	mu      sync.Mutex
	client  string
	expires time.Time
	timer   *time.Timer
	wake    func()
}

func validTrayClient(id string) bool {
	if len(id) != 48 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (o *desktopTrayOwnership) claim(id string, now time.Time) error {
	if !validTrayClient(id) {
		return errors.New("托盘连接标识无效")
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.client != "" && o.client != id && now.Before(o.expires) {
		return errors.New("已有桌面窗口接管托盘")
	}
	o.client, o.expires = id, now.Add(desktopTrayLeaseTime)
	if o.timer == nil {
		o.timer = time.AfterFunc(desktopTrayLeaseTime, o.notify)
	} else {
		o.timer.Reset(desktopTrayLeaseTime)
	}
	if o.wake != nil {
		o.wake()
	}
	return nil
}

func (o *desktopTrayOwnership) release(id string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if id != o.client || !validTrayClient(id) {
		return
	}
	o.client, o.expires = "", time.Time{}
	if o.timer != nil {
		o.timer.Stop()
	}
	if o.wake != nil {
		o.wake()
	}
}

func (o *desktopTrayOwnership) active(now time.Time) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.client != "" && now.Before(o.expires)
}

func (o *desktopTrayOwnership) notify() {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.wake != nil {
		o.wake()
	}
}

func (o *desktopTrayOwnership) bind(wake func()) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.wake = wake
}

func (o *desktopTrayOwnership) close() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.wake = nil
	o.client, o.expires = "", time.Time{}
	if o.timer != nil {
		o.timer.Stop()
	}
}
