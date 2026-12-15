package main

import (
	"bytes"
	"errors"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestNativeCatalog(t *testing.T) {
	fields := regexp.MustCompile("(%[0-9]*[sdvwX]|\\{[a-z]+\\})")
	if len(nativeCatalog) != 8 || len(nativeCatalog["zh-CN"]) != strings.Count(strings.TrimSpace(nativeMessages), "\n") {
		t.Fatal("wrong number of languages or duplicate key")
	}
	for lang, catalog := range nativeCatalog {
		if !validUILanguage(string(lang)) || lang == "system" {
			t.Fatal(lang)
		}
		for source, value := range catalog {
			if value == "" || !slices.Equal(fields.FindAllString(source, -1), fields.FindAllString(value, -1)) {
				t.Errorf("invalid template for %s: %q %q", lang, source, value)
			}
		}
		for _, entry := range desktopTrayActions {
			if catalog[entry.Label] == "" {
				t.Errorf("missing tray item %q in %s", entry.Label, lang)
			}
		}
		if !strings.Contains(lang.controlsOptions("full"), "hamster-language="+string(lang)) {
			t.Fatal(lang)
		}
	}
	for _, name := range []string{"main", "experience", "media", "policy"} {
		source, err := os.ReadFile("desktop-client/" + name + ".cjs")
		if err != nil {
			t.Fatal(err)
		}
		for _, match := range regexp.MustCompile("'([^'\\n]*\\p{Han}[^'\\n]*)'").FindAllStringSubmatch(string(source), -1) {
			if nativeCatalog["en"][match[1]] == "" {
				t.Errorf("missing %s.cjs desktop text %q", name, match[1])
			}
		}
	}
}

func TestNativeSettingsSwitch(t *testing.T) {
	if nativeLanguageFor("") != "zh-CN" || nativeLanguageFor("unsupported") != "zh-CN" {
		t.Fatal("missing or invalid preferences must preserve Simplified Chinese")
	}
	for name, want := range map[string]nativeLanguage{"zh-Hant-TW": "zh-TW", "zh_HK.UTF-8": "zh-TW", "zh-CN": "zh-CN", "de_DE.UTF-8": "de", "ko-KR": "ko", "unknown": "en"} {
		if got := nativeSystemLanguage(name); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
	s := &server{token: "test-session", dataDir: t.TempDir()}
	s.browser = &fileBrowser{native: &nativePlayerManager{}}
	for _, lang := range []nativeLanguage{"ko", "fr", "zh-TW", "zh-CN"} {
		if w := requestAPI(t, s, "/api/ui-settings", map[string]any{"UILanguage": lang}); w.Code != http.StatusOK {
			t.Fatal(w.Code, w.Body.String())
		}
		if s.nativeLocale() != lang || readNativeLanguage(s.dataDir) != lang {
			t.Fatal("locale not saved", lang)
		}
		args := s.browser.native.mediaPlaybackArgs([]string{"--script-opts=hamster-mode=full", "--", "sample.mp4"}, "video")
		if !strings.Contains(strings.Join(args, " "), "hamster-language="+string(lang)) {
			t.Fatal(args)
		}
		w := requestAPI(t, s, "/api/state", map[string]any{"Summary": true, "NativeLanguage": true})
		if !strings.Contains(w.Body.String(), "\"UILanguage\":\""+string(lang)+"\"") {
			t.Fatal(w.Body.String())
		}
		w = requestAPI(t, s, "/api/state", map[string]any{"Summary": true})
		if strings.Contains(w.Body.String(), "UILanguage") {
			t.Fatal("ordinary poll changed")
		}
	}
	if w := requestAPI(t, s, "/api/ui-settings", map[string]any{"UILanguage": "en,custom=bad"}); w.Code == http.StatusOK || s.nativeLocale() != "zh-CN" {
		t.Fatal("invalid preference changed native locale")
	}
}

func TestNativeConsoleCopy(t *testing.T) {
	out := new(bytes.Buffer)
	c := startupConsole{out: out, language: "en"}
	c.ready("http://127.0.0.1:9001", "/tmp/中文路径", "已跳过自动打开 · 请使用下方链接", nil, nil, nil)
	c.listenFailure(65536, errors.New("invalid port"))
	for _, want := range []string{"Local service started", "Automatic opening skipped", "/tmp/中文路径", "Startup failed", "65535"} {
		if !strings.Contains(out.String(), want) {
			t.Fatal(out.String())
		}
	}
}
