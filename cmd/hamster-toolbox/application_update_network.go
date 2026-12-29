package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
)

type updatePreferences struct {
	Channel, Route string
	AllowMetered   bool
}

func (p updatePreferences) validate() error {
	if p.Channel != "stable" && p.Channel != "rc" && p.Channel != "nightly" {
		return errors.New("未知更新渠道")
	}
	if p.Route == "" {
		return nil
	}
	invalid := errors.New("下载线路应为 HTTPS 镜像前缀或 HTTP 代理地址（主机:端口），不能包含账号和密码")
	if len(p.Route) > 400 || strings.ContainsAny(p.Route, " \t\r\n?#@\\") {
		return invalid
	}
	if strings.HasPrefix(p.Route, "https://") {
		v, e := url.Parse(p.Route)
		if e != nil || v.Hostname() == "" || v.User != nil {
			return invalid
		}
		return nil
	}
	host, port, err := net.SplitHostPort(p.Route)
	n, e := strconv.Atoi(port)
	if err != nil || host == "" || e != nil || n < 1 || n > 65535 || strings.Contains(host, "/") {
		return invalid
	}
	return nil
}
func (u *applicationUpdate) preferences(p updatePreferences) error {
	p.Route = strings.TrimSpace(p.Route)
	if err := p.validate(); err != nil {
		return err
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if !u.state.Supported || u.state.Busy || u.installing || u.reserved {
		return errors.New("当前无法修改升级设置")
	}
	raw, _ := json.Marshal(p)
	if err := writeUpdateFile(filepath.Join(u.directory, "preferences.json"), raw); err != nil {
		return err
	}
	if p.Channel != u.state.Channel {
		u.state.Ready = false
		u.state.Scheduled = false
		u.state.Version = ""
		u.state.Notes = ""
		u.prepared = appupdate.Manifest{}
	}
	u.state.updatePreferences = p
	u.resetRetry()
	return nil
}

// A route only handles fixed public release URLs. The installer and the notes
// must pass the same pinned signature checks even after a successful HTTP 200.
func (u *applicationUpdate) fetch(ctx context.Context, location string, offset int64) (*http.Response, error) {
	route := u.snapshot().Route
	if route != "" {
		res, e := u.get(ctx, location, offset, route)
		if e == nil && res.StatusCode >= 200 && res.StatusCode < 300 {
			return res, nil
		}
		if res != nil {
			res.Body.Close()
		}
		u.mu.Lock()
		u.state.Fallback = true
		u.mu.Unlock()
	}
	return u.get(ctx, location, offset, "")
}
func updateTransport() *http.Transport {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.ResponseHeaderTimeout = 15 * time.Second
	return tr
}
func (u *applicationUpdate) get(ctx context.Context, location string, offset int64, route string) (*http.Response, error) {
	c := *u.client
	if strings.HasPrefix(route, "https://") {
		location = strings.TrimRight(route, "/") + "/" + location
	} else if route != "" {
		proxy, err := url.Parse("http://" + route)
		if err != nil {
			return nil, err
		}
		tr := updateTransport()
		tr.Proxy = http.ProxyURL(proxy)
		tr.DisableKeepAlives = true
		c.Transport = tr
	}
	r, err := http.NewRequestWithContext(ctx, "GET", location, nil)
	if err != nil {
		return nil, err
	}
	r.Header.Set("User-Agent", "HamsterToolbox-Update")
	r.Header.Set("Accept-Encoding", "identity")
	if offset > 0 {
		r.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	return c.Do(r)
}
func (u *applicationUpdate) latest(ctx context.Context, manual bool) (versionUpdate, error) {
	state := u.snapshot()
	if state.Channel == "stable" && state.Route == "" && appupdate.StableVersion(u.current) {
		v, e := u.checker.check(ctx, u.current, manual)
		if e != nil || v.State != "unavailable" {
			return v, e
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	var tags []string
	res, err := u.fetch(ctx, strings.TrimSuffix(latestReleaseAPI, "/latest")+"?per_page=30", 0)
	if err != nil {
		return versionUpdate{}, errors.New("暂时无法检查更新")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 403, 429:
		feed, e := u.fetch(ctx, releasePageURL+".atom", 0)
		if e != nil {
			return versionUpdate{}, errors.New("暂时无法获取更新订阅")
		}
		defer feed.Body.Close()
		if feed.StatusCode != 200 {
			return versionUpdate{}, errors.New("无法读取更新订阅")
		}
		var atom struct {
			Entries []struct {
				ID string `xml:"id"`
			} `xml:"entry"`
		}
		if err = xml.NewDecoder(io.LimitReader(feed.Body, 2<<20)).Decode(&atom); err != nil {
			return versionUpdate{}, err
		}
		for _, item := range atom.Entries {
			if _, tag, ok := strings.Cut(item.ID, "/"); ok {
				tags = append(tags, tag[strings.LastIndex(tag, "/")+1:])
			}
		}
	case 200:
		var releases []struct {
			Tag               string `json:"tag_name"`
			Draft, Prerelease bool
		}
		if err = json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&releases); err != nil {
			return versionUpdate{}, err
		}
		for _, r := range releases {
			if !r.Draft && !(r.Prerelease && appupdate.StableVersion(strings.TrimPrefix(r.Tag, "v"))) {
				tags = append(tags, r.Tag)
			}
		}
	default:
		return versionUpdate{}, fmt.Errorf("检查更新失败（HTTP %d）", res.StatusCode)
	}
	return chooseRelease(tags, state.Channel, u.current)
}
func chooseRelease(tags []string, channel, current string) (versionUpdate, error) {
	latest, tag := "", ""
	for _, t := range tags {
		v := strings.TrimPrefix(t, "v")
		if appupdate.Allowed(channel, v) && (latest == "" || appupdate.Compare(v, latest) > 0) {
			latest = v
			tag = t
		}
	}
	if latest == "" {
		return versionUpdate{}, errors.New("未找到符合渠道的发布版本")
	}
	return versionUpdate{Latest: tag, Available: appupdate.Compare(latest, current) > 0, State: "current", Message: "当前渠道没有更高版本。"}, nil
}

func (u *applicationUpdate) receivePackage(ctx context.Context, location string, m appupdate.Manifest, idle func() bool) error {
	if err := os.MkdirAll(u.directory, 0700); err != nil {
		return err
	}
	part := filepath.Join(u.directory, ".partial-"+m.SHA256)
	if files, e := os.ReadDir(u.directory); e == nil {
		for _, f := range files {
			if !f.IsDir() && strings.HasPrefix(f.Name(), ".partial-") && f.Name() != filepath.Base(part) {
				_ = os.Remove(filepath.Join(u.directory, f.Name()))
			}
		}
	}
	n := int64(0)
	if info, err := os.Lstat(part); err == nil {
		if !info.Mode().IsRegular() {
			return errors.New("下载临时文件异常")
		}
		n = info.Size()
		if n >= m.Size {
			if err = os.Remove(part); err != nil {
				return err
			}
			n = 0
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	res, err := u.fetch(ctx, location, n)
	if err != nil {
		return errors.New("连接升级附件服务失败")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		n = 0
	case http.StatusPartialContent:
		if n == 0 || res.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", n, m.Size-1, m.Size) {
			os.Remove(part)
			return errors.New("续传范围不匹配，将重新下载")
		}
	default:
		if res.StatusCode == 416 {
			os.Remove(part)
		}
		return fmt.Errorf("下载升级附件失败（HTTP %d）", res.StatusCode)
	}
	if disk := browserDriveUsage(filepath.VolumeName(u.directory) + string(filepath.Separator)); disk != nil && disk.Free < uint64(m.Size-n) {
		return errors.New("升级缓存所在磁盘的可用空间不足")
	}
	f, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	if err = f.Truncate(n); err != nil {
		f.Close()
		return err
	}
	h := sha256.New()
	if _, err = io.CopyN(h, f, n); err != nil {
		f.Close()
		return err
	}
	u.mu.Lock()
	u.state.Received = n
	u.mu.Unlock()
	got, err := io.Copy(io.MultiWriter(f, h, &updateProgress{u: u, idle: idle, remaining: m.Size - n}), io.LimitReader(res.Body, m.Size-n+1))
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	if n+got < m.Size {
		return errors.New("下载中断，下次将继续下载")
	}
	if n+got != m.Size || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		os.Remove(part)
		return errors.New("安装包大小或 SHA-256 校验不匹配")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return os.Rename(part, filepath.Join(u.directory, packageFilename(m)))
}
func packageFilename(m appupdate.Manifest) string {
	if m.Schema >= 2 {
		return "components.zip"
	}
	return updateInstallerName
}
