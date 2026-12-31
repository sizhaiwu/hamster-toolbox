package main

import (
	"encoding/hex"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestCaptionMirrorCoverage(t *testing.T) {
	// Verify the real embedded catalogue. In particular the config JSONs in
	// different Turbo conversions and the two license files are not equivalent.
	for id, component := range captionCatalog {
		for _, asset := range component.Files {
			mirrors := captionMirrorURLs(asset)
			if len(mirrors) == 0 {
				t.Errorf("no backup for %s/%s", id, asset.Name)
				continue
			}
			seen := map[string]bool{asset.URL: true}
			for _, m := range mirrors {
				u, err := url.Parse(m)
				if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.RawQuery != "" || seen[m] {
					t.Fatalf("invalid mirror %q", m)
				}
				seen[m] = true
				if u.Host == "modelscope.cn" || u.Host == "hf-mirror.com" {
					_, tail, ok := strings.Cut(u.Path, "/resolve/")
					revision, _, _ := strings.Cut(tail, "/")
					if _, err := hex.DecodeString(revision); !ok || err != nil || len(revision) != 40 {
						t.Fatalf("unpinned model %s", m)
					}
				}
			}
			first := mirrors[0]
			switch {
			case strings.HasPrefix(asset.URL, "https://github.com/"):
				assetID := "782331487"
				if id == "mtcpu" {
					assetID = "602608402"
				}
				if !seen["https://gh-proxy.org/"+asset.URL] || !seen["https://api.github.com/repos/abetlen/llama-cpp-python/releases/assets/"+assetID] {
					t.Errorf("wrong wheel attachment %v", mirrors)
				}
			case strings.HasPrefix(asset.URL, "https://files.pythonhosted.org/"):
				tail := strings.TrimPrefix(asset.URL, "https://files.pythonhosted.org/")
				if first != "https://repo.huaweicloud.com/repository/pypi/"+tail || !seen["https://mirrors.tuna.tsinghua.edu.cn/pypi/web/"+tail] {
					t.Errorf("incorrect PyPI path %s", first)
				}
			case asset.Name == "License.txt" || strings.Contains(asset.URL, "/tokenizer/"):
				if len(mirrors) != 1 || first != strings.Replace(asset.URL, "huggingface.co", "hf-mirror.com", 1) {
					t.Errorf("changed license or lost nested directory: %v", mirrors)
				}
			case id == "turbo":
				if !strings.HasPrefix(first, "https://modelscope.cn/models/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/") || !strings.HasSuffix(first, "/"+asset.Name) {
					t.Errorf("wrong Turbo conversion: %s", first)
				}
			case (id == "mt7" || id == "mt") && strings.HasSuffix(asset.Name, ".gguf"):
				if !strings.HasPrefix(first, "https://modelscope.cn/models/Tencent-HunYuan/") || !strings.HasSuffix(first, "/"+asset.Name) {
					t.Errorf("wrong enhanced translation model: %s", first)
				}
			}
		}
	}
}

func TestCaptionMirrorsRejectUnknownSources(t *testing.T) {
	for _, raw := range []string{
		"https://files.pythonhosted.org.invalid/packages/file.whl",
		"https://files.pythonhosted.org/packages/file.whl?token=private",
		"https://github.com/other/repo/releases/download/v1/llama_cpp_python.whl",
		"https://huggingface.co/model/repo/resolve/main/model.bin",
		"http://files.pythonhosted.org/packages/file.whl",
		"https://files.pythonhosted.org/packages/../file.whl",
	} {
		if m := captionMirrorURLs(captionAsset{URL: raw, Size: 1, Hash: strings.Repeat("a", 64)}); len(m) != 0 {
			t.Fatalf("unexpected candidate %v for %s", m, raw)
		}
	}
}

func TestCaptionMirrorHTTPHeaders(t *testing.T) {
	for _, host := range []string{"repo.huaweicloud.com", "mirrors.tuna.tsinghua.edu.cn", "api.github.com"} {
		req, err := http.NewRequest(http.MethodGet, "https://"+host+"/test", nil)
		if err != nil {
			t.Fatal(err)
		}
		setCaptionDownloadHeaders(req)
		// Some mirrors reject Go's default UA, and GitHub serves metadata by default.
		if !strings.HasPrefix(req.UserAgent(), "HamsterToolbox") || req.Header.Get("Accept-Encoding") != "identity" {
			t.Errorf("bad download headers for %s: %v", host, req.Header)
		}
		if host == "api.github.com" && req.Header.Get("Accept") != "application/octet-stream" {
			t.Error("GitHub API must request the binary asset")
		}
	}
}
