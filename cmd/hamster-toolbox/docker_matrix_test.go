package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Opt-in browser acceptance against the actual Engine. The browser installs
// through production forms; this fixture owns only uniquely labelled resources.
func TestDockerRepresentativeBrowserFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_DOCKER_MATRIX_QA")
	if dir == "" {
		t.Skip("opt-in representative application acceptance")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute report directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local", Name: "隔离抽样验收"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	if e.os != "linux" {
		t.Skip("Linux Engine required")
	}
	// An opt-in emulated CPU run uses actual images of that architecture, while
	// sharing the disposable resource namespace on the local Linux Engine.
	if target := os.Getenv("HAMSTER_DOCKER_MATRIX_EXPECT_ARCH"); target != "" {
		e.arch = target
	}
	s, _, _ := workspaceFixture(t)
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	prefs := dockerDefaultPreferences()
	prefs.CPUs, prefs.MemoryMB = 1, 2048
	m.store.Preferences = map[string]dockerPreferences{"local": prefs}
	m.catalogCache = &dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin", LastCheck: time.Now()}
	seed := time.Now().UnixNano()
	rng := rand.New(rand.NewSource(seed))
	groups := [][]string{
		{"nginx", "caddy", "it-tools", "excalidraw"},
		{"postgres", "postgres18", "mariadb", "mysql"},
		{"wordpress", "nextcloud"},
		{"openlist", "filebrowser", "sftpgo", "cloudreve"},
		{"grafana", "prometheus", "uptime-kuma"},
		{"gitea", "registry", "verdaccio"},
		{"memos", "answer", "siyuan"},
		{"navidrome", "jellyfin"},
		{"n8n", "gotify", "changedetection"},
		{"pgadmin", "adminer", "redisinsight"},
		{"homepage", "flare", "sun-panel"},
		{"redis", "rabbitmq", "memcached"},
	}
	ids := []string{}
	for i, group := range groups {
		rng.Shuffle(len(group), func(a, b int) { group[a], group[b] = group[b], group[a] })
		count := 1
		if i == 0 || i == 1 || i == 3 || i == 4 {
			count = 2
		}
		ids = append(ids, group[:count]...)
	}
	// Regressions and configuration-sensitive cases supplement the random draw.
	for _, id := range []string{"openlist", "n8n", "grafana", "homepage", "postgres18"} {
		if !containsString(ids, id) {
			ids = append(ids, id)
		}
	}
	if filter := os.Getenv("HAMSTER_DOCKER_MATRIX_APPS"); filter != "" {
		ids = strings.Split(filter, ",")
	}
	prefix := "hamster-matrix-qa-" + strings.ToLower(randomID())[:10]
	type selected struct {
		ID, Name, DisplayName, Version, MediaDirectory, DataDirectory string
		Port                                                          int
		Ports                                                         map[string]int
		Values                                                        map[string]string
	}
	selectedApps := []selected{}
	port := func() int {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		return listener.Addr().(*net.TCPAddr).Port
	}
	for _, id := range ids {
		definition, err := dockerDefinition(dockerBundledCatalog, id)
		if err != nil || definition.Guided {
			t.Fatalf("unsupported selected app %s: %v", id, err)
		}
		item := selected{ID: id, Name: prefix + "-" + id, DisplayName: definition.Name, Version: definition.Tags[rng.Intn(len(definition.Tags))], Port: port(), Ports: map[string]int{}, Values: map[string]string{}}
		if definition.Media {
			item.MediaDirectory = t.TempDir()
		}
		if definition.Recipe != nil {
			for _, p := range definition.Recipe.Ports {
				item.Ports[p.Key] = port()
			}
			for _, p := range definition.Recipe.Parameters {
				item.Values[p.Key] = p.Default
			}
		}
		if id == "homepage" {
			item.Values["allowed-hosts"] = "localhost:" + strconv.Itoa(item.Port) + ",127.0.0.1:" + strconv.Itoa(item.Port)
		}
		if id == "pgadmin" {
			item.Values["email"] = "qa@example.com"
		}
		selectedApps = append(selectedApps, item)
	}
	baseline := map[string]json.RawMessage{}
	for _, resource := range []string{"containers/json?all=1", "volumes", "networks", "images/json"} {
		var raw json.RawMessage
		if err := e.json(ctx, "GET", "/"+resource, nil, &raw, true); err != nil {
			t.Fatal(err)
		}
		baseline[resource] = raw
	}
	b, _ := json.MarshalIndent(baseline, "", "  ")
	_ = os.WriteFile(filepath.Join(dir, "baseline.json"), b, 0600)
	bindRoot := ""
	if os.Getenv("HAMSTER_DOCKER_MATRIX_DATA_MODE") == "bind" {
		bindRoot = prefix + "-bind-root"
		var volume struct{ Mountpoint string }
		if err := e.json(ctx, "POST", "/volumes/create", map[string]any{"Name": bindRoot, "Labels": map[string]string{"io.hamster.toolbox.qa": prefix}}, &volume, true); err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(volume.Mountpoint, "/") {
			t.Fatal("POSIX Engine volume mountpoint required")
		}
		for i := range selectedApps {
			selectedApps[i].DataDirectory = volume.Mountpoint
		}
	}
	defer func() {
		m.closeOwner("")
		clean, stop := context.WithTimeout(context.Background(), 90*time.Second)
		defer stop()
		// Exact membership is checked after server-side filtering as well.
		owned := map[string]bool{}
		for _, a := range selectedApps {
			owned[a.Name] = true
		}
		var containers []struct {
			ID     string
			Labels map[string]string
		}
		if err := e.json(clean, "GET", "/containers/json?all=1", nil, &containers, true); err != nil {
			t.Error(err)
			return
		}
		for _, c := range containers {
			if owned[c.Labels["com.docker.compose.project"]] {
				if err := e.json(clean, "DELETE", "/containers/"+c.ID+"?force=true&v=true", nil, nil, true); err != nil {
					t.Error(err)
				}
			}
		}
		var volumes struct {
			Volumes []struct {
				Name   string
				Labels map[string]string
			}
		}
		if err := e.json(clean, "GET", "/volumes", nil, &volumes, true); err != nil {
			t.Error(err)
		}
		for _, v := range volumes.Volumes {
			if owned[v.Labels["com.docker.compose.project"]] && strings.HasPrefix(v.Name, prefix+"-") {
				if err := e.json(clean, "DELETE", "/volumes/"+url.PathEscape(v.Name), nil, nil, true); err != nil {
					t.Error(err)
				}
			}
		}
		if bindRoot != "" {
			if err := e.json(clean, "DELETE", "/volumes/"+bindRoot, nil, nil, true); err != nil {
				t.Error(err)
			}
		}
		var networks []struct {
			ID     string
			Labels map[string]string
		}
		if err := e.json(clean, "GET", "/networks", nil, &networks, true); err != nil {
			t.Error(err)
		}
		for _, n := range networks {
			if owned[n.Labels["com.docker.compose.project"]] {
				if err := e.json(clean, "DELETE", "/networks/"+n.ID, nil, nil, true); err != nil {
					t.Error(err)
				}
			}
		}
		after := map[string]json.RawMessage{}
		for resource := range baseline {
			var raw json.RawMessage
			if err := e.json(clean, "GET", "/"+resource, nil, &raw, true); err != nil {
				t.Error(err)
			}
			after[resource] = raw
		}
		b, _ := json.MarshalIndent(after, "", "  ")
		_ = os.WriteFile(filepath.Join(dir, "after-cleanup.json"), b, 0600)
		_ = os.WriteFile(filepath.Join(dir, "cleanup-done"), []byte(prefix), 0600)
	}()
	httpServer := httptest.NewUnstartedServer(s.httpHandler())
	if listen := os.Getenv("HAMSTER_DOCKER_MATRIX_LISTEN"); listen != "" {
		_ = httpServer.Listener.Close()
		listener, err := net.Listen("tcp", listen)
		if err != nil {
			t.Fatal(err)
		}
		httpServer.Listener = listener
		httpServer.Config = &http.Server{Handler: s.httpHandler()}
	}
	httpServer.Start()
	defer httpServer.Close()
	publicURL := httpServer.URL
	if override := os.Getenv("HAMSTER_DOCKER_MATRIX_PUBLIC_URL"); override != "" {
		publicURL = override
	}
	fixture := map[string]any{"URL": publicURL + "/docker.html?session=" + s.token, "Prefix": prefix, "Seed": fmt.Sprint(seed), "Apps": selectedApps, "DataDirectory": t.TempDir(), "ExpectedArchitecture": os.Getenv("HAMSTER_DOCKER_MATRIX_EXPECT_ARCH")}
	b, _ = json.MarshalIndent(fixture, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "fixture.json"), b, 0600); err != nil {
		t.Fatal(err)
	}
	t.Logf("random seed=%d, isolated project prefix=%s, count=%d", seed, prefix, len(selectedApps))
	for {
		if _, err := os.Stat(filepath.Join(dir, "done")); err == nil {
			b, err := os.ReadFile(filepath.Join(dir, "result.json"))
			var result struct {
				Pass  bool
				Error string
			}
			if err != nil || json.Unmarshal(b, &result) != nil || !result.Pass {
				t.Fatalf("matrix failed: %s %v", result.Error, err)
			}
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("matrix timeout")
		case <-time.After(250 * time.Millisecond):
		}
	}
}
