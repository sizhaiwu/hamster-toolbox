package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// The lock is held by an OS handle, never by a saved PID or mere file existence.
// Keep the file after release: removing it can let Unix processes lock different
// inodes for the same pathname. Process death releases the handle automatically.
func acquireDataDirectory(data string) (func(), error) {
	if err := os.MkdirAll(data, 0700); err != nil {
		return nil, fmt.Errorf("无法创建工具箱数据目录：%w", err)
	}
	file, err := os.OpenFile(filepath.Join(data, ".toolbox.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, fmt.Errorf("无法打开工具箱数据目录锁：%w", err)
	}
	if err := lockTaskRecord(file); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("数据目录正在被另一个工具箱使用，或文件系统不支持独占锁。请退出原实例，或用 -data 指定其他目录：%w", err)
	}
	var once sync.Once
	return func() { once.Do(func() { unlockTaskRecord(file); _ = file.Close() }) }, nil
}
