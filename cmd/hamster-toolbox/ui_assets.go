package main

import (
	"bytes"
	"compress/gzip"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// Only called after the route's static asset allowlist checks. Keys are
// embedded filenames, never URLs, user data or dynamically generated HTML.
var compressedUI sync.Map // filename -> func() []byte

func acceptsGzip(h http.Header) bool {
	for _, value := range h.Values("Accept-Encoding") {
		for part := range strings.SplitSeq(value, ",") {
			coding, param, hasParam := strings.Cut(part, ";")
			if !strings.EqualFold(strings.TrimSpace(coding), "gzip") {
				continue
			}
			if !hasParam {
				return true
			}
			k, v, ok := strings.Cut(param, "=")
			q, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
			return ok && strings.EqualFold(strings.TrimSpace(k), "q") && err == nil && q > 0 && q <= 1
		}
	}
	return false
}

func serveCompressedUI(w http.ResponseWriter, r *http.Request, name string) bool {
	if (r.Method != "GET" && r.Method != "HEAD") || (!strings.HasSuffix(name, ".js") && !strings.HasSuffix(name, ".css")) {
		return false
	}
	w.Header().Add("Vary", "Accept-Encoding")
	// Local desktop traffic does not benefit from compressing large scripts.
	// Keep gzip for network hosts, including shares behind a local proxy.
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = r.Host
	}
	if host == "127.0.0.1" || host == "::1" || strings.EqualFold(host, "localhost") {
		return false
	}
	if !acceptsGzip(r.Header) {
		return false
	}
	load, ok := compressedUI.Load(name)
	if !ok {
		load, _ = compressedUI.LoadOrStore(name, sync.OnceValue(func() []byte {
			src, err := assets.ReadFile("web/" + name)
			if err != nil {
				return nil
			}
			var buf bytes.Buffer
			gz, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
			if _, err := gz.Write(src); err != nil {
				return nil
			}
			if err := gz.Close(); err != nil || buf.Len() >= len(src) {
				return nil
			}
			return buf.Bytes()
		}))
	}
	data := load.(func() []byte)()
	if len(data) == 0 {
		return false
	}
	kind := "text/javascript; charset=utf-8"
	if strings.HasSuffix(name, ".css") {
		kind = "text/css; charset=utf-8"
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != "HEAD" {
		w.Write(data)
	}
	return true
}
