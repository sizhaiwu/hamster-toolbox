package main

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func dockerTestIconsZIP(t *testing.T) []byte {
	t.Helper()
	png, err := assets.ReadFile("web/docker-icons/nginx.png")
	if err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for name, data := range map[string][]byte{
		"dkapp_ico/ico-dkapp_test-app.png":  png,
		"dkapp_ico/ico-dkapp_fake.png":      []byte("<svg>not a PNG</svg>"),
		"dkapp_ico/ico-dkapp_../escape.png": png,
		"../escape.png":                     png,
	} {
		f, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestDockerAppIconsCacheAndIsolation(t *testing.T) {
	s := &server{dataDir: t.TempDir()}
	data := dockerTestIconsZIP(t)
	var downloads atomic.Int32
	m := &dockerManager{server: s, publicClient: &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != dockerPublicIconsURL || r.Header.Get("Authorization") != "" {
			t.Error("icons must use the fixed public source without credentials")
		}
		downloads.Add(1)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data)), Header: make(http.Header)}, nil
	})}}
	var wg sync.WaitGroup
	for range 6 {
		wg.Go(func() {
			icons := m.appIcons(context.Background())
			if icons["testapp"] == "" || icons["nginx"] == "" || icons["fake"] != "" || icons["escape"] != "" {
				t.Error("valid cached and built-in icons required; invalid entries must be ignored")
			}
		})
	}
	wg.Wait()
	if downloads.Load() != 1 {
		t.Fatal("concurrent tabs downloaded the same bundle repeatedly", downloads.Load())
	}
	if _, err := os.Stat(filepath.Join(s.dataDir, "escape.png")); !os.IsNotExist(err) {
		t.Fatal("ZIP entries must never be extracted")
	}
	restarted := &dockerManager{server: s, publicClient: m.publicClient}
	if restarted.appIcons(context.Background())["testapp"] == "" || downloads.Load() != 1 {
		t.Fatal("fresh disk cache must work across restarts without a download")
	}
	if _, err := dockerParseIcons(bytes.Repeat([]byte{0}, dockerIconsLimit+1)); err == nil {
		t.Fatal("oversized archive accepted")
	}
}

func TestDockerAppIconsOfflineFallback(t *testing.T) {
	var downloads int
	m := &dockerManager{server: &server{dataDir: t.TempDir()}, publicClient: &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		downloads++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader([]byte("not an archive"))), Header: make(http.Header)}, nil
	})}}
	for range 2 {
		if m.appIcons(context.Background())["nginx"] == "" {
			t.Fatal("bundled icons must be available when the source is invalid")
		}
	}
	if downloads != 1 {
		t.Fatal("failed downloads must be throttled")
	}
}
