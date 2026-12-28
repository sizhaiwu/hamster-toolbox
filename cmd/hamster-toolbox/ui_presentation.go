package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
)

func validUILanguage(value string) bool {
	switch value {
	case "zh-CN", "zh-TW", "en", "ja", "ko", "de", "fr", "es", "system":
		return true
	}
	return false
}

func validUITheme(value string) bool {
	return value == "light" || value == "dark" || value == "system"
}

func validUIAccent(value string) bool {
	switch value {
	case "green", "blue", "violet", "orange", "rose", "slate":
		return true
	}
	return false
}

func validUIFontScale(value int) bool {
	switch value {
	case 85, 90, 100, 110, 125:
		return true
	}
	return false
}

func validUIFont(value string) bool {
	return value == "default" || value == "sans" || value == "serif" || value == "mono"
}

// Seed presentation before the first paint. Only validated display choices
// leave the preferences file, including on anonymous sign-in pages.
func workspacePresentationHTML(dataDir string, page []byte) []byte {
	var prefs struct {
		UILanguage, UITheme, UIAccent, UIFont string
		FontScale                             int
	}
	if data, err := os.ReadFile(filepath.Join(dataDir, "settings.json")); err == nil {
		if json.Unmarshal(data, &prefs) != nil {
			prefs.UILanguage, prefs.UITheme, prefs.UIAccent, prefs.UIFont = "", "", "", ""
			prefs.FontScale = 0
		}
	}
	if !validUILanguage(prefs.UILanguage) {
		prefs.UILanguage = "zh-CN"
	}
	if !validUITheme(prefs.UITheme) {
		prefs.UITheme = "light"
	}
	if !validUIAccent(prefs.UIAccent) {
		prefs.UIAccent = "green"
	}
	if !validUIFont(prefs.UIFont) {
		prefs.UIFont = "default"
	}
	if !validUIFontScale(prefs.FontScale) {
		prefs.FontScale = 100
	}
	attrs := `<html lang="zh-CN" data-ui-language="` + prefs.UILanguage + `" data-ui-theme-mode="` + prefs.UITheme +
		`" data-ui-accent="` + prefs.UIAccent + `" data-ui-font="` + prefs.UIFont + `" data-ui-font-scale="` + strconv.Itoa(prefs.FontScale) + `"`
	page = bytes.Replace(page, []byte(`<html lang="zh-CN"`), []byte(attrs), 1)
	presentation := `<link rel="stylesheet" href="/ui-presentation.css">`
	if prefs.UILanguage != "zh-CN" {
		presentation += `<script src="/ui-locales.js"></script>`
	}
	presentation += `<script src="/ui-presentation.js"></script></head>`
	page = bytes.Replace(page, []byte(`</head>`), []byte(presentation), 1)
	return page
}

func workspacePresentationAsset(name string) bool {
	return name == "ui-presentation.js" || name == "ui-presentation.css" || name == "ui-locales.js"
}
