package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"sync"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Only the display metadata and an opaque selection key cross the HTTP boundary.
// Templates, initial bytes and the registered program stay in the local service.
type shellNewType struct {
	Key, Label, Extension string
	Application           bool `json:",omitempty"`
	template              string
	data                  []byte
	launch                func(string) error
}

var readShellNewTypes = func() []shellNewType { return nil }

type shellNewCatalog struct {
	mu      sync.Mutex
	refresh time.Time
	types   []shellNewType
}

func (c *shellNewCatalog) list() []shellNewType {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Now().After(c.refresh) {
		c.types = readShellNewTypes()
		c.refresh = time.Now().Add(10 * time.Minute)
	}
	return c.types
}

func (c *shellNewCatalog) lookup(key string) (shellNewType, bool) {
	for _, item := range c.list() {
		if item.Key == key {
			return item, true
		}
	}
	return shellNewType{}, false
}

func (t shellNewType) defaultName() string {
	name := "新建 " + t.Label + t.Extension
	if !toolbox.BrowserName(name) {
		return "新建文件" + t.Extension
	}
	return name
}

func (t shellNewType) create(ctx context.Context, dst string) error {
	if t.launch != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
		return t.launch(dst)
	}
	if t.template == "" {
		return toolbox.BrowserUpload(ctx, dst, bytes.NewReader(t.data))
	}
	if !toolbox.BrowserReadableChild(t.template) {
		return errors.New("新建模板不可用，请检查应用安装")
	}
	f, err := os.Open(t.template)
	if err != nil {
		return err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return errors.New("新建模板不可用，请检查应用安装")
	}
	return toolbox.BrowserUpload(ctx, dst, f)
}
