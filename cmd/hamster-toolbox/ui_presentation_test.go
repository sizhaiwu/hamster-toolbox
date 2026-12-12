package main

import (
	"net/http"
	"strings"
	"testing"
)

func TestWorkspacePresentationSettings(t *testing.T) {
	s := &server{token: "test-session", dataDir: t.TempDir()}
	page := []byte(`<!doctype html><html lang="zh-CN"><head></head><body></body></html>`)
	assertPage := func(language, theme string) {
		t.Helper()
		html := string(workspacePresentationHTML(s.dataDir, page))
		for _, expected := range []string{`data-ui-language="` + language + `"`, `data-ui-theme-mode="` + theme + `"`, `/ui-presentation.js`, `/ui-presentation.css`} {
			if !strings.Contains(html, expected) {
				t.Errorf("presentation HTML lacks %q", expected)
			}
		}
	}
	assertPage("zh-CN", "light")
	w := requestAPI(t, s, "/api/ui-settings", map[string]any{"UILanguage": "en", "UITheme": "dark", "UIAccent": "blue", "UIFont": "serif"})
	if w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body.String())
	}
	assertPage("en", "dark")
	attrs := string(workspacePresentationHTML(s.dataDir, page))
	if !strings.Contains(attrs, `data-ui-accent="blue"`) || !strings.Contains(attrs, `data-ui-font="serif"`) {
		t.Fatal("appearance presets were not restored")
	}
	w = requestAPI(t, s, "/api/ui-settings", map[string]any{"UILanguage": "system", "UITheme": "unsupported"})
	if w.Code == http.StatusOK {
		t.Fatal("unsupported theme was saved")
	}
	assertPage("en", "dark")
	for _, change := range []map[string]any{{"UIAccent": "arbitrary"}, {"UIFont": "arbitrary"}, {"UILanguage": "arbitrary"}} {
		if w := requestAPI(t, s, "/api/ui-settings", change); w.Code == http.StatusOK {
			t.Errorf("accepted unsupported setting: %v", change)
		}
	}
}
