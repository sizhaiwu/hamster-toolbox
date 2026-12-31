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

// Check the content, not just the HTTP status. A mirror may serve an HTML
// page for the release list or an out-of-sync manifest and signature.
func (u *applicationUpdate) readUpdateMetadata(ctx context.Context, read func(context.Context, string) error) error {
	attempt := func(route string) error {
		bounded, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		return read(bounded, route)
	}
	if route := u.snapshot().Route; route != "" {
		if err := attempt(route); err == nil || ctx.Err() != nil {
			return err
		}
		u.markRouteFallback()
	}
	return attempt("")
}

func (u *applicationUpdate) markRouteFallback() {
	u.mu.Lock()
	u.state.Fallback = true
	u.mu.Unlock()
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
	var result versionUpdate
	err := u.readUpdateMetadata(ctx, func(ctx context.Context, route string) error {
		var err error
		result, err = u.releaseList(ctx, state.Channel, route)
		return err
	})
	return result, err
}

func (u *applicationUpdate) releaseList(ctx context.Context, channel, route string) (versionUpdate, error) {
	var tags []string
	res, err := u.get(ctx, strings.TrimSuffix(latestReleaseAPI, "/latest")+"?per_page=30", 0, route)
	if err != nil {
		return versionUpdate{}, errors.New("暂时无法检查更新")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 403, 429:
		// A proxy rate limit is not necessarily a GitHub rate limit. Prefer
		// the origin release list with its draft and prerelease flags.
		if route != "" {
			return versionUpdate{}, fmt.Errorf("检查更新失败（HTTP %d）", res.StatusCode)
		}
		feed, e := u.get(ctx, releasePageURL+".atom", 0, "")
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
	return chooseRelease(tags, channel, u.current)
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
	// A mirror can return successful headers and then stall, truncate a
	// download or serve a stale file. Retry the signed asset at its origin
	// exactly once. Never retry a local write error or a yield to active work.
	if route := u.snapshot().Route; route != "" {
		retry, err := u.receivePackageFrom(ctx, location, m, idle, part, route)
		if !retry {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if idle != nil && !idle() {
			return errYieldDownload
		}
		u.markRouteFallback()
	}
	_, err := u.receivePackageFrom(ctx, location, m, idle, part, "")
	return err
}

func (u *applicationUpdate) receivePackageFrom(ctx context.Context, location string, m appupdate.Manifest, idle func() bool, part, route string) (retry bool, err error) {
	n := int64(0)
	if info, err := os.Lstat(part); err == nil {
		if !info.Mode().IsRegular() {
			return false, errors.New("下载临时文件异常")
		}
		n = info.Size()
		if n >= m.Size {
			if err = os.Remove(part); err != nil {
				return false, err
			}
			n = 0
		}
	} else if !os.IsNotExist(err) {
		return false, err
	}
	var cancel context.CancelFunc
	if route != "" {
		ctx, cancel = context.WithCancel(ctx)
		defer cancel()
	}
	res, err := u.get(ctx, location, n, route)
	if err != nil {
		return true, errors.New("连接升级附件服务失败")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		n = 0
	case http.StatusPartialContent:
		if n == 0 || res.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", n, m.Size-1, m.Size) {
			if route == "" {
				os.Remove(part)
			}
			return true, errors.New("续传范围不匹配，将重新下载")
		}
	default:
		if res.StatusCode == 416 && route == "" {
			os.Remove(part)
		}
		return true, fmt.Errorf("下载升级附件失败（HTTP %d）", res.StatusCode)
	}
	if route != "" && ((res.ContentLength > 0 && res.ContentLength != m.Size-n) ||
		strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "text/html")) {
		return true, errors.New("镜像返回的安装包与清单不匹配")
	}
	if disk := browserDriveUsage(filepath.VolumeName(u.directory) + string(filepath.Separator)); disk != nil && disk.Free < uint64(m.Size-n) {
		return false, errors.New("升级缓存所在磁盘的可用空间不足")
	}
	f, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return false, err
	}
	if err = f.Truncate(n); err != nil {
		f.Close()
		return false, err
	}
	h := sha256.New()
	if _, err = io.CopyN(h, f, n); err != nil {
		f.Close()
		return false, err
	}
	u.mu.Lock()
	u.state.Received = n
	u.mu.Unlock()
	progress := &updateProgress{u: u, idle: idle, remaining: m.Size - n}
	if route != "" {
		progress.stall = time.AfterFunc(updateMirrorStall, cancel)
	}
	got, err := io.Copy(io.MultiWriter(f, h, progress), io.LimitReader(res.Body, m.Size-n+1))
	if progress.stall != nil {
		progress.stall.Stop()
	}
	if localErr := errors.Join(f.Sync(), f.Close()); localErr != nil {
		return false, errors.Join(err, localErr)
	}
	if err != nil {
		var pathError *os.PathError
		return !errors.Is(err, errYieldDownload) && !errors.Is(err, io.ErrShortWrite) && !errors.As(err, &pathError), err
	}
	if n+got < m.Size {
		return true, errors.New("下载中断，下次将继续下载")
	}
	if n+got != m.Size || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		os.Remove(part)
		return true, errors.New("安装包大小或 SHA-256 校验不匹配")
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	return false, os.Rename(part, filepath.Join(u.directory, packageFilename(m)))
}
func packageFilename(m appupdate.Manifest) string {
	if m.Schema >= 2 {
		return "components.zip"
	}
	return updateInstallerName
}
