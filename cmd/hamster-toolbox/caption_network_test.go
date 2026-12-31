package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestCaptionDownloadOptions(t *testing.T) {
	dir := t.TempDir()
	e := newCaptionEngine(dir)
	defaults := e.downloadOptions()
	if defaults.Mode != "auto" || defaults.Parallel != 3 || defaults.Limit != 0 || !*defaults.Fallback {
		t.Fatalf("bad defaults %+v", defaults)
	}
	off := false
	saved := captionDownloadOptions{Mode: "custom", Proxy: " [::1]:7890 ", Mirror: " https://mirror.example/resource/ ", Parallel: 2, Limit: 50, Fallback: &off}
	if err := e.saveDownloadOptions(saved); err != nil {
		t.Fatal(err)
	}
	off = true
	copy := e.downloadOptions()
	*copy.Fallback = true
	if *e.downloadOptions().Fallback {
		t.Fatal("live transfer shares mutable fallback setting")
	}
	for _, o := range []captionDownloadOptions{
		{Mode: "bad"}, {Mode: "custom"}, {Parallel: -1}, {Parallel: 5}, {Limit: -1}, {Limit: 1025},
		{Proxy: "https://proxy:80"}, {Proxy: "user@proxy:80"}, {Proxy: "host:0"}, {Proxy: "host:65536"},
		{Proxy: "host:80/path"}, {Proxy: "host :80"}, {Proxy: "user:pass@host:80"}, {Proxy: "host:-1"},
		{Mirror: "http://mirror.example/"}, {Mirror: "https://bad:65536/"}, {Mirror: "https://bad?x=1"},
		{Mirror: "https://user:pass@mirror/"}, {Mirror: "https://mirror/a#b"}, {Mirror: "https:///path"},
	} {
		if err := e.saveDownloadOptions(o); err == nil {
			t.Errorf("accepted invalid options %+v", o)
		}
	}
	reloaded := newCaptionEngine(dir).downloadOptions()
	if reloaded.Mode != "custom" || reloaded.Proxy != "[::1]:7890" || reloaded.Limit != 50 || reloaded.Parallel != 2 || *reloaded.Fallback ||
		captionCustomURL(reloaded.Mirror, "https://example.org/model") != "https://mirror.example/resource/https://example.org/model" {
		t.Fatalf("lost persisted options: %+v", reloaded)
	}
	if err := os.WriteFile(filepath.Join(dir, captionDownloadSettings), []byte("{\"Proxy\":\"secret@host:80\"}"), 0600); err != nil {
		t.Fatal(err)
	}
	if invalid := newCaptionEngine(dir).downloadOptions(); invalid.Proxy != "" || invalid.Mode != "auto" {
		t.Fatal("invalid persisted proxy was used")
	}
}

func TestCaptionDownloadRouteClients(t *testing.T) {
	original := captionDownloadClient(captionDownloadOptions{})
	if original != captionHTTP {
		t.Fatal("system route must use default settings")
	}
	direct := captionDownloadClient(captionDownloadOptions{Proxy: "direct"})
	if direct.Transport.(*http.Transport).Proxy != nil ||
		direct.Transport != captionDownloadClient(captionDownloadOptions{Proxy: "direct"}).Transport {
		t.Fatal("direct route did not reuse transport or disable environment proxy")
	}
	custom := captionDownloadClient(captionDownloadOptions{Proxy: "localhost:8080"})
	req := httptest.NewRequest("GET", "http://untrusted.example", nil)
	p, err := custom.Transport.(*http.Transport).Proxy(req)
	if err != nil || p.String() != "http://localhost:8080" || direct.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("proxy configuration leaked between transfers", err)
	}
	for _, client := range []*http.Client{original, direct, custom} {
		if client.CheckRedirect(req, nil) == nil {
			t.Fatal("redirect to plain HTTP accepted")
		}
	}
}

func TestCaptionDownloadProbes(t *testing.T) {
	probes := captionNetworkTargets(captionDownloadOptions{Mode: "custom", Mirror: "https://mirror.example"})
	seen := map[string]bool{}
	for _, f := range probes {
		if seen[f.Name] || f.Size == 0 || !strings.HasPrefix(f.URL, "https://"+f.Name+"/") {
			t.Fatalf("invalid target %+v", f)
		}
		seen[f.Name] = true
	}
	for _, name := range []string{"mirror.example", "github.com", "huggingface.co", "files.pythonhosted.org", "www.python.org"} {
		if !seen[name] {
			t.Fatal("missing target", name)
		}
	}
	client := &http.Client{Transport: updateRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Range") != "bytes=0-1023" || r.Header.Get("Accept-Encoding") != "identity" {
			t.Errorf("unexpected probe: %+v", r.Header)
		}
		res := &http.Response{StatusCode: 206, Header: http.Header{"Content-Range": {"bytes 0-1023/2048"}}, ContentLength: 1024}
		n := 1024
		switch r.URL.Path {
		case "/truncated":
			n--
		case "/bad-range":
			res.Header.Set("Content-Range", "bytes 0-1023/3000")
		case "/html":
			res.Header.Set("Content-Type", "text/html; charset=utf-8")
		case "/full":
			res.StatusCode = 200
			res.ContentLength = 2048
		case "/denied":
			res.StatusCode = 403
		}
		res.Body = io.NopCloser(strings.NewReader(strings.Repeat("x", n)))
		return res, nil
	})}
	var targets []captionAsset
	for _, name := range []string{"valid", "full", "truncated", "bad-range", "html", "denied"} {
		targets = append(targets, captionAsset{Name: name, URL: "https://example.test/" + name, Size: 2048})
	}
	results := testCaptionNetwork(t.Context(), client, targets)
	for i, result := range results {
		if result.Name != targets[i].Name || result.OK != (i < 2) {
			t.Errorf("probe result %+v", result)
		}
	}
}

func TestCaptionDownloadSettingsAccess(t *testing.T) {
	b := &fileBrowser{dataDir: t.TempDir()}
	request := func(role, action, proxy string, status int) *httptest.ResponseRecorder {
		t.Helper()
		body := fmt.Sprintf("{\"Action\":%q,\"Download\":{\"Proxy\":%q}}", action, proxy)
		r := httptest.NewRequest("POST", "/api/captions", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:3210"
		if role == "remote" {
			r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, "remote"))
		}
		w := httptest.NewRecorder()
		b.captionAPI(w, r, role != "guest")
		if w.Code != status {
			t.Fatalf("unexpected %s status %d for %s: %s", role, w.Code, action, w.Body.String())
		}
		return w
	}
	for _, role := range []string{"guest", "remote"} {
		request(role, "download-settings", "direct", 404)
		request(role, "download-test", "invalid", 404)
	}
	if runtime.GOOS != "windows" {
		return
	}
	request("local", "download-test", "invalid", 400)
	w := request("local", "download-settings", "direct", 200)
	var got struct{ Download captionDownloadOptions }
	if json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Download.Proxy != "direct" || got.Download.Parallel != 3 {
		t.Fatal(w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" || b.nativePlayer().captions.downloadOptions().Proxy != "direct" {
		t.Fatal("settings were cached or not saved")
	}
}

// Optional live check of the same 1 KiB requests used by the settings UI.
// Networks need not have access to every provider.
func TestCaptionDownloadDirectNetwork(t *testing.T) {
	if os.Getenv("CAPTION_TEST_NETWORK") != "1" {
		t.Skip("set CAPTION_TEST_NETWORK=1 to test the catalogue routes")
	}
	o := captionDownloadOptions{Proxy: "direct"}.normalized()
	ok := false
	for _, result := range testCaptionNetwork(t.Context(), captionDownloadClient(o), captionNetworkTargets(o)) {
		t.Logf("%s: ok=%v, %dms", result.Name, result.OK, result.MS)
		ok = ok || result.OK
	}
	if !ok {
		t.Fatal("no provider was reachable without a proxy")
	}
}
