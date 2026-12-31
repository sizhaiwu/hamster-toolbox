package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Separate from playback options and application updates. Saving a player
// settings form must not overwrite the route chosen by another window.
type captionDownloadOptions struct {
	Mode, Proxy, Mirror string
	Parallel, Limit     int
	Fallback            *bool
}

func (o captionDownloadOptions) normalized() captionDownloadOptions {
	if o.Mode == "" {
		o.Mode = "auto"
	}
	if o.Parallel == 0 {
		o.Parallel = 3
	}
	o.Proxy = strings.TrimSpace(o.Proxy)
	o.Mirror = strings.TrimRight(strings.TrimSpace(o.Mirror), "/")
	allow := o.Fallback == nil || *o.Fallback
	o.Fallback = &allow
	return o
}

func validCaptionMirror(prefix string) bool {
	if len(prefix) > 400 || !strings.HasPrefix(prefix, "https://") ||
		strings.ContainsAny(prefix, "@?#\\") || strings.IndexFunc(prefix, unicode.IsSpace) >= 0 {
		return false
	}
	u, err := url.Parse(prefix)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return false
		}
	}
	return true
}

// raw always comes from the pinned catalogue, never from an API parameter.
func captionCustomURL(prefix, raw string) string {
	if !validCaptionMirror(prefix) || !strings.HasPrefix(raw, "https://") {
		return ""
	}
	return strings.TrimRight(prefix, "/") + "/" + raw
}

func (o captionDownloadOptions) validate() error {
	if !slices.Contains([]string{"auto", "domestic", "official", "custom"}, o.Mode) ||
		o.Parallel < 1 || o.Parallel > 4 || o.Limit < 0 || o.Limit > 1024 {
		return errors.New("字幕下载设置无效")
	}
	if (o.Mode == "custom" || o.Mirror != "") && !validCaptionMirror(o.Mirror) {
		return errors.New("请输入有效的 HTTPS 镜像前缀，不能包含账号、密码或查询参数")
	}
	if o.Proxy != "" && o.Proxy != "direct" {
		host, port, err := net.SplitHostPort(o.Proxy)
		n, parseErr := strconv.ParseUint(port, 10, 16)
		if err != nil || host == "" || n == 0 || parseErr != nil || len(o.Proxy) > 300 ||
			strings.ContainsAny(host, "/@?#\\%") || strings.IndexFunc(host, unicode.IsSpace) >= 0 ||
			strings.IndexFunc(host, unicode.IsControl) >= 0 || strings.Contains(host, ":") && net.ParseIP(host) == nil {
			return errors.New("HTTP 代理请填写主机和端口，不含账号或密码")
		}
	}
	return nil
}

const captionDownloadSettings = "caption-downloads.json"

func loadCaptionDownloadOptions(data string) captionDownloadOptions {
	var o captionDownloadOptions
	if raw, err := readUpdateFile(filepath.Join(data, captionDownloadSettings), 8192); err == nil && json.Unmarshal(raw, &o) == nil {
		o = o.normalized()
		if o.validate() == nil {
			return o
		}
	}
	return captionDownloadOptions{}.normalized()
}

func (e *captionEngine) downloadOptions() captionDownloadOptions {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.downloads.normalized()
}

func (e *captionEngine) saveDownloadOptions(o captionDownloadOptions) error {
	o = o.normalized()
	if err := o.validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(o)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := writeUpdateFile(filepath.Join(filepath.Dir(e.settings), captionDownloadSettings), raw); err != nil {
		return err
	}
	e.downloads = o
	return nil
}

// Reuse connections across the dozens of files in a single install. Keep
// just the most recent override and never mutate a transport in use.
var captionRouteTransport struct {
	sync.Mutex
	proxy string
	tr    *http.Transport
}

func captionDownloadClient(o captionDownloadOptions) *http.Client {
	if o.Proxy == "" {
		return captionHTTP
	}
	cache := &captionRouteTransport
	cache.Lock()
	defer cache.Unlock()
	if cache.tr == nil || cache.proxy != o.Proxy {
		if cache.tr != nil {
			cache.tr.CloseIdleConnections()
		}
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.Proxy = nil
		if o.Proxy != "direct" {
			tr.Proxy = http.ProxyURL(&url.URL{Scheme: "http", Host: o.Proxy})
		}
		cache.proxy, cache.tr = o.Proxy, tr
	}
	client := *captionHTTP
	client.Transport = cache.tr
	return &client
}

type captionNetworkResult struct {
	Name string
	OK   bool
	MS   int64
}

// A real byte range is more informative than a HEAD request to a host.
// Bound reads even if a mirror ignores Range or returns a browser page.
func captionDownloadProbe(ctx context.Context, client *http.Client, raw string, size int64) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil || size <= 0 {
		return false
	}
	n := min(size, int64(1024))
	setCaptionDownloadHeaders(req)
	req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", n-1))
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "text/html") {
		return false
	}
	switch res.StatusCode {
	case http.StatusPartialContent:
		if res.Header.Get("Content-Range") != fmt.Sprintf("bytes 0-%d/%d", n-1, size) ||
			(res.ContentLength >= 0 && res.ContentLength != n) {
			return false
		}
	case http.StatusOK:
		if res.ContentLength != size {
			return false
		}
	default:
		return false
	}
	_, err = io.CopyN(io.Discard, res.Body, n)
	return err == nil
}

func captionNetworkTargets(o captionDownloadOptions) []captionAsset {
	// One representative file per host. Prefer the large model or wheel,
	// since small metadata can succeed even when the CDN is unreachable.
	var probes []captionAsset
	hosts := make(map[string]int)
	for _, id := range []string{"turbo", "mt7", "py", "gpu"} {
		for _, asset := range captionCatalog[id].Files {
			urls := append([]string{asset.URL}, captionMirrorURLs(asset)...)
			if o.Mode == "custom" {
				urls = append(urls, captionCustomURL(o.Mirror, asset.URL))
			}
			for _, raw := range urls {
				u, err := url.Parse(raw)
				if err != nil || u.Scheme != "https" || u.Host == "" {
					continue
				}
				probe := captionAsset{Name: u.Host, URL: raw, Size: asset.Size}
				if i, ok := hosts[u.Host]; ok {
					if probes[i].Size < probe.Size {
						probes[i] = probe
					}
					continue
				}
				hosts[u.Host] = len(probes)
				probes = append(probes, probe)
			}
		}
	}
	return probes
}

func testCaptionNetwork(ctx context.Context, client *http.Client, targets []captionAsset) []captionNetworkResult {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	results := make([]captionNetworkResult, len(targets))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			begin := time.Now()
			ok := captionDownloadProbe(ctx, client, target.URL, target.Size)
			results[i] = captionNetworkResult{target.Name, ok, time.Since(begin).Milliseconds()}
		}()
	}
	wg.Wait()
	return results
}

func (e *captionEngine) downloadSettingsAPI(w http.ResponseWriter, r *http.Request, action string, request *captionDownloadOptions) {
	o := e.downloadOptions()
	if request != nil {
		o = request.normalized()
		if err := o.validate(); err != nil {
			fail(w, err)
			return
		}
	}
	if action == "download-test" {
		send(w, map[string]any{"Results": testCaptionNetwork(r.Context(), captionDownloadClient(o), captionNetworkTargets(o))})
		return
	}
	if request != nil {
		if err := e.saveDownloadOptions(o); err != nil {
			fail(w, err)
			return
		}
	}
	send(w, map[string]any{"Download": o})
}
