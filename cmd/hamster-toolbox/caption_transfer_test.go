package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func captionTestAsset(body []byte) captionAsset {
	return captionAsset{Name: "fixture.bin", URL: "https://original.example/fixture.bin", Size: int64(len(body)), Hash: fmt.Sprintf("%x", sha256.Sum256(body))}
}
func captionTestResponse(content []byte, start int) *http.Response {
	res := &http.Response{StatusCode: 200, Header: http.Header{}, ContentLength: int64(len(content) - start), Body: io.NopCloser(bytes.NewReader(content[start:]))}
	if start != 0 {
		res.StatusCode = 206
		res.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(content)-1, len(content)))
	}
	return res
}
func captionTestInstaller(fn updateRoundTrip) *captionInstaller {
	t := newCaptionTransfer(captionDownloadOptions{Mode: "custom", Mirror: "https://mirror.example"})
	t.client = &http.Client{Transport: fn}
	return &captionInstaller{transfer: t, progress: captionInstallProgress{Running: true}}
}

func TestCaptionTransferSwitchAndResume(t *testing.T) {
	body := bytes.Repeat([]byte("abc"), 32000)
	const split = 16384
	for _, kind := range []string{"interrupted", "digest", "badRange", "html", "noRange"} {
		t.Run(kind, func(t *testing.T) {
			asset := captionTestAsset(body)
			part := filepath.Join(t.TempDir(), "model.part")
			start := 0
			if kind == "badRange" || kind == "noRange" {
				start = split
				if err := os.WriteFile(part, body[:split], 0600); err != nil {
					t.Fatal(err)
				}
			}
			var calls int
			a := captionTestInstaller(func(req *http.Request) (*http.Response, error) {
				calls++
				r := captionTestResponse(body, start)
				if req.URL.Hostname() == "mirror.example" {
					switch kind {
					case "badRange":
						r.Header.Set("Content-Range", "bytes 1-3/4")
					case "noRange":
						r = captionTestResponse(body, 0)
					case "interrupted":
						r.Body = io.NopCloser(bytes.NewReader(body[:split]))
						start = split
					case "digest":
						r.Body = io.NopCloser(bytes.NewReader(make([]byte, len(body))))
					case "html":
						r.Header.Set("Content-Type", "text/html; charset=utf-8")
					}
				} else if start > 0 && req.Header.Get("Range") != fmt.Sprintf("bytes=%d-", start) {
					t.Errorf("lost offset: %q", req.Header.Get("Range"))
				}
				return r, nil
			})
			if err := a.download(context.Background(), part, asset); err != nil {
				t.Fatal(err)
			}
			got, err := os.ReadFile(part)
			if err != nil || !bytes.Equal(got, body) || calls != 2 || a.progress.Switches != 1 || a.progress.Done != asset.Size || a.progress.Resumed != int64(start) {
				t.Fatalf("calls %d: %+v err %v", calls, a.progress, err)
			}
		})
	}
}

func TestCaptionTransferFallbackDisabled(t *testing.T) {
	body := []byte("hello")
	asset := captionTestAsset(body)
	a := captionTestInstaller(func(req *http.Request) (*http.Response, error) {
		if req.URL.Hostname() != "mirror.example" {
			t.Error("unexpected fallback")
		}
		return captionTestResponse(body, 0), nil
	})
	off := false
	a.transfer.opts.Fallback = &off
	if got := a.transfer.sources(asset); len(got) != 1 || !strings.HasPrefix(got[0], "https://mirror.example/") {
		t.Fatal(got)
	}
	a.transfer.opts.Mode = "official"
	if got := a.transfer.sources(asset); len(got) != 1 || got[0] != asset.URL {
		t.Fatal(got)
	}
}

type captionWaitReader struct {
	ctx   context.Context
	ready chan struct{}
}

func (w captionWaitReader) Read(b []byte) (int, error) {
	close(w.ready)
	<-w.ctx.Done()
	return 0, w.ctx.Err()
}

func TestCaptionTransferControl(t *testing.T) {
	for _, action := range []string{"assets-pause", "assets-switch", "assets-cancel"} {
		t.Run(action, func(t *testing.T) {
			body := bytes.Repeat([]byte("test"), 40000)
			part := filepath.Join(t.TempDir(), "sample.part")
			asset := captionTestAsset(body)
			const split = 32 << 10
			ready := make(chan struct{})
			var count atomic.Int32
			a := captionTestInstaller(func(req *http.Request) (*http.Response, error) {
				if count.Add(1) == 1 {
					r := captionTestResponse(body, 0)
					r.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body[:split]), captionWaitReader{req.Context(), ready}))
					return r, nil
				}
				if req.Header.Get("Range") != "bytes=32768-" || (req.URL.Hostname() == "original.example") != (action == "assets-switch") {
					t.Errorf("unexpected resume: %s %s", req.URL.Hostname(), req.Header.Get("Range"))
				}
				return captionTestResponse(body, split), nil
			})
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			done := make(chan error, 1)
			go func() { done <- a.download(ctx, part, asset) }()
			select {
			case <-ready:
			case <-ctx.Done():
				t.Fatal("no initial data")
			}
			if action == "assets-cancel" {
				cancel()
			} else if err := a.controlDownload(action); err != nil {
				t.Fatal(err)
			}
			if action == "assets-pause" {
				a.mu.Lock()
				p := a.progress
				a.mu.Unlock()
				if !p.Paused || p.Done != split || p.Speed != 0 {
					t.Fatalf("%+v", p)
				}
				if err := a.controlDownload("assets-resume"); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case err := <-done:
				if action == "assets-cancel" {
					if !errors.Is(err, context.Canceled) || count.Load() != 1 || captionFileSize(part) != split {
						t.Fatalf("failed to keep partial on cancel: %v", err)
					}
				} else if err != nil || count.Load() != 2 || a.progress.Resumed != split || a.progress.Done != asset.Size {
					t.Fatalf("%s %+v %v", action, a.progress, err)
				}
			case <-time.After(6 * time.Second):
				t.Fatal("stuck after control")
			}
		})
	}
}

func TestCaptionTransferAutomaticChoice(t *testing.T) {
	body := bytes.Repeat([]byte("bytes"), 2048)
	f := captionTestAsset(body)
	f.URL = "https://files.pythonhosted.org/packages/example.whl"
	slow := make(chan struct{})
	closed := make(chan struct{})
	a := captionTestInstaller(func(req *http.Request) (*http.Response, error) {
		if req.URL.Hostname() == "files.pythonhosted.org" {
			close(slow)
			<-req.Context().Done()
			close(closed)
			return nil, req.Context().Err()
		}
		<-slow
		return captionTestResponse(body, 0), nil
	})
	a.transfer.opts.Mode = "auto"
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if err := a.download(ctx, filepath.Join(t.TempDir(), "auto"), f); err != nil {
		t.Fatal(err)
	}
	select {
	case <-closed:
	case <-ctx.Done():
		t.Fatal("losing HTTP request not closed")
	}
}

func TestCaptionOfflinePackNoOverwrite(t *testing.T) {
	root := t.TempDir()
	body := []byte("one asset")
	f := captionTestAsset(body)
	c := captionComponent{ID: "test", Files: []captionAsset{f}}
	var requests atomic.Int32
	a := captionTestInstaller(func(*http.Request) (*http.Response, error) { requests.Add(1); return captionTestResponse(body, 0), nil })
	dst := filepath.Join(root, "offline", c.ID, f.Name)
	for range 2 {
		if err := a.saveOffline(context.Background(), root, c); err != nil {
			t.Fatal(err)
		}
	}
	if requests.Load() != 1 {
		t.Fatal("re-downloaded completed offline file")
	}
	user := bytes.Repeat([]byte("x"), len(body))
	if err := os.WriteFile(dst, user, 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.saveOffline(context.Background(), root, c); !errors.Is(err, errCaptionHash) {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(dst); err != nil || !bytes.Equal(got, user) {
		t.Fatal("modified user file")
	}
}

func TestCaptionOfflineReuseInstalled(t *testing.T) {
	root := t.TempDir()
	body := []byte("locally installed weight")
	f := captionTestAsset(body)
	c := captionComponent{ID: "turbo", Files: []captionAsset{f}}
	src := filepath.Join(root, c.ID, f.Name)
	if err := os.Mkdir(filepath.Dir(src), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src, body, 0600); err != nil {
		t.Fatal(err)
	}
	a := captionTestInstaller(func(*http.Request) (*http.Response, error) {
		return nil, errors.New("unexpected network request")
	})
	if err := a.saveOffline(context.Background(), root, c); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(root, "offline", c.ID, f.Name)
	if err := captionCheckRaw(context.Background(), dst, f); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := captionCheckRaw(context.Background(), src, f); err != nil {
		t.Fatalf("offline export changed installed model: %v", err)
	}
}

func TestCaptionTransferRetainsPrefixIfFullRequestFails(t *testing.T) {
	body := []byte("previous transfer")
	part := filepath.Join(t.TempDir(), "test.part")
	if err := os.WriteFile(part, body[:5], 0600); err != nil {
		t.Fatal(err)
	}
	var full atomic.Int32
	a := captionTestInstaller(func(req *http.Request) (*http.Response, error) {
		r := captionTestResponse(body, 0)
		if req.Header.Get("Range") == "" {
			full.Add(1)
			r.Body = http.NoBody
		} else {
			r.StatusCode = http.StatusRequestedRangeNotSatisfiable
		}
		return r, nil
	})
	a.transfer.opts.Mode = "official"
	*a.transfer.opts.Fallback = false
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := a.download(ctx, part, captionTestAsset(body)); !errors.Is(err, errCaptionNetwork) || full.Load() == 0 {
		t.Fatalf("expected failed full download, got %v", err)
	}
	if b, err := os.ReadFile(part); err != nil || !bytes.Equal(b, body[:5]) {
		t.Fatalf("lost resumable prefix: %v", err)
	}
}
