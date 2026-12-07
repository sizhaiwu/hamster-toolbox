package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/pkg/sftp"
)

// Seed supporting files only once. A later start/update must not overwrite an
// application's data or a configuration edited on the Docker host.
func (e *dockerEngine) writeProjectBundle(ctx context.Context, dir string, p dockerProject) error {
	if len(p.Bundle) == 0 && len(p.BundleDirectories) == 0 {
		return nil
	}
	if p.External {
		return errors.New("不能向接管项目写入应用模板")
	}
	var sc *sftp.Client
	if e.ssh != nil {
		var err error
		sc, err = sftp.NewClient(e.ssh)
		if err != nil {
			return err
		}
		defer sc.Close()
		stop := context.AfterFunc(ctx, func() { sc.Close() })
		defer stop()
	}
	mkdir := func(name string) error {
		if !dockerSafeBundlePath(name) {
			return errors.New("应用文件路径无效")
		}
		current := dir
		for _, part := range strings.Split(name, "/") {
			if err := ctx.Err(); err != nil {
				return err
			}
			var st os.FileInfo
			var err error
			if sc == nil {
				current = filepath.Join(current, part)
				st, err = os.Lstat(current)
			} else {
				current = path.Join(current, part)
				st, err = sc.Lstat(current)
			}
			if os.IsNotExist(err) {
				if sc == nil {
					err = os.Mkdir(current, 0755)
				} else {
					err = sc.Mkdir(current)
				}
				if err == nil {
					continue
				}
			}
			if err != nil {
				return err
			}
			if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
				return errors.New("应用目录中存在链接或非目录文件，停止写入模板")
			}
		}
		return nil
	}
	for _, name := range p.BundleDirectories {
		if err := mkdir(name); err != nil {
			return err
		}
	}
	for name, data := range p.Bundle {
		if !dockerSafeBundlePath(name) || name == ".env" || name == "compose.yaml" {
			return errors.New("应用模板文件路径无效")
		}
		if parent := path.Dir(name); parent != "." {
			if err := mkdir(parent); err != nil {
				return err
			}
		}
		mode := os.FileMode(0644)
		if strings.HasSuffix(name, ".sh") {
			mode = 0755
		}
		filename := joinDockerPath(e, dir, name)
		if sc == nil {
			st, err := os.Lstat(filename)
			if err == nil {
				if !st.Mode().IsRegular() {
					return errors.New("模板目标不是普通文件")
				}
				continue
			}
			if !os.IsNotExist(err) {
				return err
			}
			f, err := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			_, err = f.Write(data)
			ce := f.Close()
			if err != nil {
				return err
			}
			if ce != nil {
				return ce
			}
		} else {
			st, err := sc.Lstat(filename)
			if err == nil {
				if !st.Mode().IsRegular() {
					return errors.New("远程模板目标不是普通文件")
				}
				continue
			}
			if !os.IsNotExist(err) {
				return err
			}
			f, err := sc.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
			if err != nil {
				return err
			}
			_ = f.Chmod(mode)
			_, err = io.Copy(f, strings.NewReader(string(data)))
			ce := f.Close()
			if err != nil {
				return err
			}
			if ce != nil {
				return ce
			}
		}
	}
	return nil
}
