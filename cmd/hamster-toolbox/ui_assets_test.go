package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

func TestUIAssetCompression(t *testing.T) {
	s := &server{token: "test", browser: &fileBrowser{}, dataDir: t.TempDir()}
	mux := s.httpHandler()
	for _, host := range []string{"127.0.0.1:8080", "[::1]:8080", "localhost"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "http://"+host+"/app.js", nil)
		r.Header.Set("Accept-Encoding", "gzip")
		mux.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Content-Encoding") != "" {
			t.Fatal("local script should be uncompressed", host)
		}
	}
	for _, tc := range []struct {
		url, name string
		direct    bool
	}{
		{"/ui-locales.js", "ui-locales.js", false},
		{"/notes/notes-rich.js", "notes-rich.js", false},
		{"/explorer-layout.css", "explorer-layout.css", true},
		{"/file-code-editor.js", "file-code-editor.js", true},
	} {
		raw, err := assets.ReadFile("web/" + tc.name)
		if err != nil {
			t.Fatal(err)
		}
		for _, encoding := range []string{"", "gzip;q=0, br", "identity", "br, GZip; q=0.9", "gzip"} {
			for _, method := range []string{"GET", "HEAD"} {
				r := httptest.NewRequest(method, tc.url, nil)
				r.Header.Set("Accept-Encoding", encoding)
				w := httptest.NewRecorder()
				if tc.direct {
					securityBrowserHeaders(w)
					s.browser.static(w, r, tc.name)
				} else {
					mux.ServeHTTP(w, r)
				}
				compressed := encoding == "gzip" || encoding == "br, GZip; q=0.9"
				if w.Code != 200 || w.Header().Get("Vary") != "Accept-Encoding" || (w.Header().Get("Content-Encoding") == "gzip") != compressed {
					t.Fatal(tc.url, encoding, w.Code, w.Header())
				}
				if tc.direct && w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("cache policy changed")
				}
				if method == "HEAD" {
					// ResponseRecorder doesn't discard writes like a real HEAD response.
					if compressed && w.Body.Len() != 0 {
						t.Fatal("unexpected HEAD content")
					}
					continue
				}
				data := w.Body.Bytes()
				if compressed {
					if len(data) >= len(raw) || w.Header().Get("Content-Length") != strconv.Itoa(len(data)) {
						t.Fatal("invalid gzip length")
					}
					gz, err := gzip.NewReader(bytes.NewReader(data))
					if err != nil {
						t.Fatal(err)
					}
					data, err = io.ReadAll(gz)
					if err != nil {
						t.Fatal(err)
					}
					gz.Close()
				}
				if !bytes.Equal(data, raw) {
					t.Fatal("asset changed", tc.url)
				}
			}
		}
	}
	for url, status := range map[string]int{"/?session=test": 200, "/docker.html": 403, "/notes/notes.html": 403, "/notes/unknown.js": 404, "/unknown.js": 404} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, url, nil)
		r.Header.Set("Accept-Encoding", "gzip")
		mux.ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Content-Encoding") != "" {
			t.Fatal(url, w.Code, w.Header())
		}
	}
}
