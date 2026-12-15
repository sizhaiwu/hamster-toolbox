package main

import (
	"bytes"
	"net/http"
	"strings"
)

// One handler tree is used by the loopback listener and the authenticated remote adapter.
func (s *server) httpHandler() *http.ServeMux {
	browser := s.browser
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", serviceHealth)
	mux.HandleFunc("/files/", browser.local)
	mux.HandleFunc("/notes/", s.notesPage)
	mux.HandleFunc("/api/", s.guard(s.api))
	mux.HandleFunc("/server-download", s.serverDownload)
	mux.HandleFunc("/server-terminal", s.serverSocket)
	mux.HandleFunc("/docker-terminal", s.dockerSocket)
	mux.HandleFunc("/docker-download", s.dockerDownload)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
		p := r.URL.Path
		serverAsset := workspacePresentationAsset(strings.TrimPrefix(p, "/")) || p == "/docker.html" || p == "/docker.js" || p == "/docker-workbench.js" || p == "/docker-container.js" || p == "/docker-inspector.js" || p == "/docker-advanced.js" || p == "/docker-discovery.js" || p == "/docker.css" || p == "/servers.html" || p == "/servers.js" || p == "/servers.css" || p == "/server-terminal.js" || p == "/server-terminal.css" || p == "/file-code-editor.js"
		if p == "/" {
			if r.URL.Query().Get("session") != s.token {
				http.Error(w, "请使用程序启动时提供的链接", 403)
				return
			}
			p = "/index.html"
		}
		brandType := brandContentType(strings.TrimPrefix(p, "/"))
		if !serverAsset && p != "/ui-actions.js" && p != "/ui-actions.css" && p != "/workspace-shell.css" && p != "/desktop-media.js" && p != "/desktop-media.css" && p != "/desktop-experience.js" && p != "/desktop-experience.css" && p != "/schedule-controls.js" && p != "/schedule-library.js" && p != "/schedule-status.js" && p != "/schedule-status.css" && p != "/schedules.html" && p != "/schedules.js" && p != "/schedules.css" && p != "/index.html" && p != "/app.js" && p != "/version-info.js" && p != "/task-feedback.js" && p != "/task-history.js" && p != "/network-settings.js" && p != "/network-settings.css" && p != "/general-settings.css" && p != "/style.css" && p != "/theme.css" && p != "/toolbox-layout.css" && brandType == "" {
			http.NotFound(w, r)
			return
		}
		if (p == "/index.html" || p == "/schedules.html" || p == "/servers.html" || p == "/docker.html") && r.URL.Query().Get("session") != s.token {
			http.Error(w, "无效会话", 403)
			return
		}
		if serveCompressedUI(w, r, strings.TrimPrefix(p, "/")) {
			return
		}
		b, e := assets.ReadFile("web" + p)
		if e != nil {
			http.NotFound(w, r)
			return
		}
		if p == "/schedules.html" || p == "/servers.html" || p == "/docker.html" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			if p == "/servers.html" || p == "/docker.html" {
				if p == "/docker.html" {
					b = sharedSettingsHTML(b)
				}
				nonce := randomID()
				wsOrigin := strings.Replace(strings.Replace(browserRequestOrigin(r), "https://", "wss://", 1), "http://", "ws://", 1)
				w.Header().Set("Content-Security-Policy", strings.Replace(w.Header().Get("Content-Security-Policy"), "connect-src 'self'", "connect-src 'self' "+wsOrigin, 1))
				b = bytes.ReplaceAll(b, []byte("__SERVER_EDITOR_NONCE__"), []byte(nonce))
				w.Header().Set("Content-Security-Policy", strings.Replace(w.Header().Get("Content-Security-Policy"), "style-src 'self'", "style-src 'self' 'nonce-"+nonce+"'", 1))
			}
		} else if p == "/index.html" {
			b = sharedSettingsHTML(b)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		} else if strings.HasSuffix(p, ".js") {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		} else if brandType != "" {
			w.Header().Set("Content-Type", brandType)
		} else {
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		}
		if strings.HasSuffix(p, ".html") {
			b = workspacePresentationHTML(s.dataDir, b)
			w.Header().Set("Cache-Control", "no-store")
		}
		w.Write(b)
	})
	return mux
}
