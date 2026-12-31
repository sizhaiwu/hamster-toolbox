package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// Each installer has at most one job. All mutable transfer fields except
// the individual worker's file and offset are protected by the installer mu.
type captionTransfer struct {
	opts               captionDownloadOptions
	client             *http.Client
	pending            map[*captionFlight]context.CancelCauseFunc
	resume             chan struct{}
	preferred          map[string]string
	lastRate, nextRead time.Time
	traffic            int64
}

type captionFlight struct {
	name, source string
	alternatives bool
	watchSlow    bool
}

func newCaptionTransfer(o captionDownloadOptions) *captionTransfer {
	o = o.normalized()
	return &captionTransfer{opts: o, client: captionDownloadClient(o), preferred: make(map[string]string), pending: make(map[*captionFlight]context.CancelCauseFunc)}
}

var (
	errCaptionSwitch = errors.New("switch caption source")
	errCaptionPause  = errors.New("pause caption transfer")
)

func (a *captionInstaller) controlDownload(action string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	t := a.transfer
	if t == nil || !a.progress.Running {
		return errors.New("没有正在下载的字幕组件")
	}
	switch action {
	case "assets-pause":
		if t.resume == nil && a.progress.CanPause {
			t.resume = make(chan struct{})
			a.progress.Paused = true
			a.progress.CanSwitch = false
			a.progress.Phase = "已暂停"
			a.progress.Speed = 0
			for _, cancel := range t.pending {
				cancel(errCaptionPause)
			}
		}
	case "assets-resume":
		if t.resume != nil {
			close(t.resume)
			t.resume = nil
			t.lastRate = time.Time{}
			t.traffic = 0
			a.progress.Paused = false
			a.progress.Phase = "正在连接"
		}
	case "assets-switch":
		for f, cancel := range t.pending {
			if a.progress.CanSwitch && f.name == a.progress.File && f.alternatives {
				cancel(errCaptionSwitch)
				a.progress.CanSwitch = false
				a.progress.Phase = "正在切换线路"
				return nil
			}
		}
		return errors.New("当前文件没有其他可用线路")
	}
	return nil
}

func captionHost(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

func (t *captionTransfer) sources(f captionAsset) []string {
	alternatives := captionMirrorURLs(f)
	urls := []string{f.URL}
	switch t.opts.Mode {
	case "domestic":
		urls = append(alternatives, f.URL)
	case "custom":
		urls = append([]string{captionCustomURL(t.opts.Mirror, f.URL), f.URL}, alternatives...)
	default:
		urls = append(urls, alternatives...)
	}
	if !*t.opts.Fallback && t.opts.Mode != "auto" {
		return urls[:1]
	}
	return urls
}

// Use the same open response after choosing a route. Racing is only needed
// on a cold auto choice; stop losing requests before they download a model.
type captionResponse struct {
	restart bool
	body    io.ReadCloser
	first   []byte
	raw     string
	cancel  context.CancelFunc
	timer   *time.Timer
}

func (r *captionResponse) close() {
	r.timer.Stop()
	r.cancel()
	if r.body != nil {
		r.body.Close()
	}
}

// Use an explicit application identity for package servers and diagnostics.
func setCaptionDownloadHeaders(req *http.Request) {
	req.Header.Set("User-Agent", "HamsterToolbox/"+appVersion+" (caption component downloader; +https://github.com/sizhaiwu/hamster-toolbox)")
	req.Header.Set("Accept-Encoding", "identity")
	if req.URL.Hostname() == "api.github.com" {
		req.Header.Set("Accept", "application/octet-stream")
	}
}

func (t *captionTransfer) open(ctx context.Context, raw string, offset, size int64, allowRestart, probe bool) (*captionResponse, error) {
	ctx, cancel := context.WithCancel(ctx)
	r := &captionResponse{raw: raw, cancel: cancel, timer: time.AfterFunc(9*time.Second, cancel)}
	ok := false
	defer func() {
		if !ok {
			r.close()
		}
	}()
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return nil, errCaptionNetwork
	}
	setCaptionDownloadHeaders(req)
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	res, err := t.client.Do(req)
	host := captionHost(raw)
	if err != nil {
		return nil, fmt.Errorf("%w · %s 连接失败", errCaptionNetwork, host)
	}
	r.body = res.Body
	switch res.StatusCode {
	case http.StatusOK:
		// An ignored range would overwrite potentially gigabytes of good data.
		// Let the caller try the other routes before restarting from byte zero.
		if offset != 0 && !allowRestart {
			return nil, errCaptionNoRange
		}
		r.restart = offset != 0
		offset = 0
	case http.StatusPartialContent:
		if res.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", offset, size-1, size) {
			return nil, fmt.Errorf("%w · %s 返回的文件范围异常", errCaptionNetwork, host)
		}
	case http.StatusRequestedRangeNotSatisfiable:
		if offset > 0 {
			return nil, errCaptionNoRange
		}
		fallthrough
	default:
		return nil, fmt.Errorf("%w · %s HTTP %d", errCaptionNetwork, host, res.StatusCode)
	}
	if (res.ContentLength >= 0 && res.ContentLength != size-offset) || strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "text/html") {
		return nil, fmt.Errorf("%w · %s 返回的文件不匹配", errCaptionNetwork, host)
	}
	// A fast first header may hide a throttled connection. Race on real
	// payload and retain the winning bytes, bounding speculative traffic.
	sample := int64(8 << 10)
	if t.opts.Mode == "auto" && size-offset > 1<<20 && t.opts.Limit == 0 && probe {
		sample = 384 << 10
	}
	r.first = make([]byte, min(sample, size-offset))
	// For a single route, persist even the first short network read so a
	// pause or interruption can resume without losing this block.
	minimum := 1
	if probe {
		minimum = len(r.first)
	}
	n, err := io.ReadAtLeast(r.body, r.first, minimum)
	if err != nil {
		return nil, fmt.Errorf("%w · %s 无有效数据", errCaptionNetwork, host)
	}
	r.first = r.first[:n]
	r.timer.Stop()
	ok = true
	return r, nil
}

var errCaptionNoRange = errors.New("不支持断点续传")

func (t *captionTransfer) connect(ctx context.Context, sources []string, offset, size int64, allowRestart bool) (*captionResponse, error) {
	if len(sources) == 1 {
		return t.open(ctx, sources[0], offset, size, allowRestart, false)
	}
	type attempt struct {
		stream *captionResponse
		err    error
		index  int
	}
	results := make(chan attempt)
	cancels := make([]context.CancelFunc, len(sources))
	for i, raw := range sources {
		probe, cancel := context.WithCancel(ctx)
		cancels[i] = cancel
		go func() {
			r, err := t.open(probe, raw, offset, size, false, true)
			select {
			case results <- attempt{r, err, i}:
			case <-probe.Done():
				if r != nil {
					r.close()
				}
			}
		}()
	}
	winner := -1
	defer func() {
		for i, c := range cancels {
			if i != winner {
				c()
			}
		}
	}()
	var last error
	for range sources {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case v := <-results:
			if v.err == nil {
				winner = v.index
				return v.stream, nil
			}
			if last != errCaptionNoRange {
				last = v.err
			}
		}
	}
	return nil, last
}

// The bandwidth budget is shared by all parallel files, not per connection.
func (a *captionInstaller) throttle(ctx context.Context, t *captionTransfer, n int) error {
	if t.opts.Limit == 0 {
		return nil
	}
	a.mu.Lock()
	now := time.Now()
	if t.nextRead.Before(now) {
		t.nextRead = now
	}
	wait := t.nextRead.Sub(now)
	t.nextRead = t.nextRead.Add(time.Duration(n) * time.Second / time.Duration(int64(t.opts.Limit)<<20))
	a.mu.Unlock()
	if wait > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	return nil
}

func (a *captionInstaller) progressBytes(t *captionTransfer, f *captionFlight, n int64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	p := &a.progress
	p.Done += n
	if p.Paused {
		return
	}
	t.traffic += n
	elapsed := time.Since(t.lastRate)
	if elapsed >= 500*time.Millisecond {
		p.Speed = int64(float64(t.traffic) / elapsed.Seconds())
		t.lastRate = time.Now()
		t.traffic = 0
	}
	if p.File == f.name || p.Source == "" {
		p.File, p.Source, p.Phase = f.name, f.source, "下载中"
		p.CanSwitch = f.alternatives
	}
}

// Open partials only after confirming that the response starts at the right
// byte. Never follow a symlink or append to a hard link in the cache.
func (a *captionInstaller) stream(ctx context.Context, t *captionTransfer, f *captionFlight, r *captionResponse, part string, offset *int64, asset captionAsset) error {
	defer r.close()
	flags := os.O_WRONLY | os.O_APPEND
	if *offset == 0 {
		if err := os.Remove(part); err != nil && !os.IsNotExist(err) {
			return err
		}
		flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
	}
	out, err := os.OpenFile(part, flags, 0600)
	if err != nil {
		return err
	}
	defer out.Close()
	if st, err := out.Stat(); err != nil || !st.Mode().IsRegular() || st.Size() != *offset || !captionCanResume(out) {
		return errors.New("临时文件异常")
	}
	buf := make([]byte, 128<<10)
	b := r.first
	window, start := time.Now(), *offset
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := a.throttle(ctx, t, len(b)); err != nil {
			return err
		}
		if _, err := out.Write(b); err != nil {
			return err
		}
		*offset += int64(len(b))
		a.progressBytes(t, f, int64(len(b)))
		if *offset == asset.Size {
			return out.Sync()
		}
		// A mirror may deliver a trickle forever. Give each alternate
		// one chance before allowing a genuinely slow network to finish.
		if f.watchSlow && time.Since(window) >= 12*time.Second {
			if *offset-start < 1<<20 && asset.Size-*offset > 4<<20 {
				return fmt.Errorf("%w · %s 下载过慢", errCaptionNetwork, f.source)
			}
			window, start = time.Now(), *offset
		}
		r.timer.Reset(15 * time.Second)
		n, readErr := r.body.Read(buf[:min(int64(len(buf)), asset.Size-*offset)])
		r.timer.Stop()
		if n == 0 && readErr != nil {
			return fmt.Errorf("%w · %s 下载中断，已保留进度", errCaptionNetwork, f.source)
		}
		b = buf[:n]
	}
}

func captionCheckRaw(ctx context.Context, path string, f captionAsset) error {
	if captionFileSize(path) != f.Size {
		return errCaptionHash
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	h := sha256.New()
	if _, err := io.Copy(h, captionReader{ctx, file}); err != nil {
		return err
	}
	if !strings.EqualFold(fmt.Sprintf("%x", h.Sum(nil)), f.Hash) {
		return errCaptionHash
	}
	return nil
}

func (a *captionInstaller) startRequest(ctx context.Context, t *captionTransfer, fl *captionFlight) (context.Context, error) {
	for {
		a.mu.Lock()
		resume := t.resume
		if resume == nil {
			req, cancel := context.WithCancelCause(ctx)
			t.pending[fl] = cancel
			if t.lastRate.IsZero() {
				t.lastRate = time.Now()
			}
			p := &a.progress
			p.CanPause = true
			if p.Source == "" {
				p.File, p.Phase = fl.name, "正在选择线路"
			}
			a.mu.Unlock()
			return req, nil
		}
		a.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-resume:
		}
	}
}
func (a *captionInstaller) endRequest(t *captionTransfer, fl *captionFlight) {
	a.mu.Lock()
	defer a.mu.Unlock()
	t.pending[fl](nil)
	delete(t.pending, fl)
	p := &a.progress
	if p.File == fl.name {
		p.CanSwitch = false
		p.Source = ""
		for next := range t.pending {
			p.File, p.Source, p.CanSwitch = next.name, next.source, next.alternatives && !p.Paused
			if next.source != "" {
				break
			}
		}
	}
	if len(t.pending) == 0 && !p.Paused {
		p.CanPause = false
		p.Speed = 0
		t.lastRate = time.Time{}
		t.traffic = 0
	}
}

func (a *captionInstaller) download(ctx context.Context, part string, asset captionAsset) error {
	t := a.transfer
	if t == nil {
		t = newCaptionTransfer(captionDownloadOptions{})
	}
	options := t.sources(asset)
	key := captionHost(asset.URL)
	a.mu.Lock()
	preferred := t.preferred[key]
	a.mu.Unlock()
	race := t.opts.Mode == "auto" && len(options) > 1
	if race && preferred != "" && asset.Size <= 1<<20 {
		if i := slices.IndexFunc(options, func(u string) bool { return captionHost(u) == preferred }); i >= 0 {
			options[0], options[i] = options[i], options[0]
			race = false
		}
	}
	offset := captionFileSize(part)
	if offset < 0 {
		if _, err := os.Lstat(part); !os.IsNotExist(err) {
			return errors.New("临时文件异常")
		}
		offset = 0
	}
	if offset > asset.Size {
		if err := os.Remove(part); err != nil {
			return err
		}
		offset = 0
	}
	a.mu.Lock()
	a.progress.Done += offset
	reused := offset
	a.progress.Resumed += offset
	a.mu.Unlock()
	// On an unrecoverable prefix or a bad digest, discard only the internal
	// partial. A bad mirror cannot replace a previously installed component.
	reset := func() error {
		if err := os.Remove(part); err != nil && !os.IsNotExist(err) {
			return err
		}
		a.mu.Lock()
		a.progress.Done -= offset
		a.progress.Resumed -= reused
		reused = 0
		a.mu.Unlock()
		offset = 0
		return nil
	}
	noRange, retryFull, triedFull := false, false, false
	var last error
	index := 0
	failures := 0
	var previous string
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if offset == asset.Size {
			if err := captionCheckRaw(ctx, part, asset); !errors.Is(err, errCaptionHash) {
				return err
			}
			if err := reset(); err != nil {
				return err
			}
			last = errCaptionHash
		}
		if failures >= max(3, len(options)) {
			if !noRange || offset == 0 || triedFull {
				return last
			}
			// No usable range response. Keep the old prefix until a full
			// request delivers a valid header and a non-empty first block.
			retryFull, triedFull = true, true
			failures = 0
		}
		candidates := options[index : index+1]
		if race {
			candidates = options
		}
		fl := &captionFlight{name: asset.Name}
		req, err := a.startRequest(ctx, t, fl)
		if err != nil {
			return err
		}
		requestOffset := offset
		if retryFull {
			requestOffset = 0
		}
		r, err := t.connect(req, candidates, requestOffset, asset.Size, len(options) == 1)
		if err == nil && (r.restart || requestOffset != offset) {
			a.mu.Lock()
			a.progress.Done -= offset
			a.progress.Resumed -= reused
			reused = 0
			a.mu.Unlock()
			offset = 0
			noRange = false
		}
		if err == nil {
			retryFull = false
			index = slices.Index(options, r.raw)
			if !*t.opts.Fallback {
				options = []string{r.raw}
				index = 0
			}
			a.mu.Lock()
			fl.source, fl.alternatives = captionHost(r.raw), len(options) > 1
			fl.watchSlow = failures < len(options)-1 && t.opts.Limit == 0
			t.preferred[key] = fl.source
			p := &a.progress
			p.Resumed += offset - reused
			reused = offset
			if !p.Paused && (p.Source == "" || p.File == asset.Name) {
				p.Phase = "下载中"
				p.Source, p.File, p.CanSwitch = fl.source, fl.name, fl.alternatives
			}
			if previous != "" && previous != r.raw {
				p.Switches++
			}
			a.mu.Unlock()
			previous = r.raw
			err = a.stream(req, t, fl, r, part, &offset, asset)
		}
		cause := context.Cause(req)
		a.endRequest(t, fl)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if cause == errCaptionPause {
			if r != nil {
				race = false
			}
			continue
		}
		race = false
		if previous == "" {
			previous = options[index]
		}
		if cause == errCaptionSwitch {
			index = (index + 1) % len(options)
			continue
		}
		if err == nil {
			if err = captionCheckRaw(ctx, part, asset); err == nil {
				return nil
			}
			if !errors.Is(err, errCaptionHash) {
				return err
			}
			if err := reset(); err != nil {
				return err
			}
		} else if errors.Is(err, errCaptionNoRange) {
			noRange = true
			err = fmt.Errorf("%w · %s", errCaptionNetwork, err)
		} else if !errors.Is(err, errCaptionNetwork) {
			return err
		}
		last = err
		failures++
		if len(options) == 1 && noRange && offset > 0 && !triedFull {
			retryFull, triedFull = true, true
			continue
		}
		index = (index + 1) % len(options)
		if failures < max(3, len(options)) && failures >= len(options) {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(failures) * time.Second):
			}
		}
	}
}
