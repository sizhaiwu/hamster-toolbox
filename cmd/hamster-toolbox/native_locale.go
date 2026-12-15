package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// The same UTF-8 table ships in the Electron bundle. Only application copy,
// never user-controlled paths, titles or system diagnostics, is looked up.
//
//go:embed native_locales.tsv
var nativeMessages string

type nativeLanguage string

var nativeCatalog = func() map[nativeLanguage]map[string]string {
	out := map[nativeLanguage]map[string]string{}
	header, rows, _ := strings.Cut(nativeMessages, "\n")
	langs := strings.Split(strings.TrimSuffix(header, "\r"), "\t")
	for _, lang := range langs {
		out[nativeLanguage(lang)] = make(map[string]string)
	}
	for row := range strings.SplitSeq(rows, "\n") {
		if row == "" {
			continue
		}
		fields := strings.Split(strings.ReplaceAll(strings.TrimSuffix(row, "\r"), "\\n", "\n"), "\t")
		if len(fields) != len(langs) {
			panic("invalid native locale row: " + fields[0])
		}
		for i, lang := range langs {
			out[nativeLanguage(lang)][fields[0]] = fields[i]
		}
	}
	return out
}()

func (l nativeLanguage) text(source string) string {
	if value := nativeCatalog[l][source]; value != "" {
		return value
	}
	return source
}

// Localize the application prefix while keeping the OS error intact.
func (l nativeLanguage) failure(err error) string {
	if cause := errors.Unwrap(err); cause != nil {
		if prefix, ok := strings.CutSuffix(err.Error(), cause.Error()); ok {
			if format := nativeCatalog[l][prefix+"%w"]; format != "" {
				return fmt.Errorf(format, cause).Error()
			}
		}
	}
	return l.text(err.Error())
}

func nativeSystemLanguage(name string) nativeLanguage {
	name, _, _ = strings.Cut(strings.ToLower(strings.ReplaceAll(name, "_", "-")), ".")
	base, sub, _ := strings.Cut(name, "-")
	if base == "zh" {
		region, _, _ := strings.Cut(sub, "-")
		switch region {
		case "tw", "hant", "mo", "hk":
			return "zh-TW"
		}
		return "zh-CN"
	}
	if _, ok := nativeCatalog[nativeLanguage(base)]; ok {
		return nativeLanguage(base)
	}
	return "en"
}

func nativeLanguageFor(pref string) nativeLanguage {
	if pref == "system" {
		return nativeSystemLanguage(hostLanguage())
	}
	if validUILanguage(pref) {
		return nativeLanguage(pref)
	}
	return "zh-CN"
}

func readNativeLanguage(dir string) nativeLanguage {
	var settings struct{ UILanguage string }
	if data, err := os.ReadFile(filepath.Join(dir, "settings.json")); err == nil && json.Unmarshal(data, &settings) == nil {
		return nativeLanguageFor(settings.UILanguage)
	}
	return "zh-CN"
}

func (s *server) nativeLocale() nativeLanguage {
	if l := s.nativeLanguage.Load(); l != nil {
		return *l
	}
	return "zh-CN"
}

// Called in saved-preference order while settingsMu is held. Native I/O must
// never block preference writes. applyControls reads the most recent language.
func (s *server) setNativeLanguage(l nativeLanguage) {
	if prev := s.nativeLanguage.Swap(&l); prev != nil && *prev == l {
		return
	}
	s.desktopTrayOwner.notify()
	if s.browser == nil {
		return
	}
	s.browser.mu.Lock()
	m := s.browser.native
	s.browser.mu.Unlock()
	if m != nil {
		m.mu.Lock()
		m.language = l
		m.mu.Unlock()
		go func() {
			for _, session := range m.mediaSessions() {
				_ = m.applyControls(session)
			}
		}()
	}
}
