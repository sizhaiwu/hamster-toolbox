package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Opt-in real UI acceptance. The browser uses the production UI and API against
// the local Engine. Its application/config directory and resource prefix are
// unique; cleanup never prunes or acts on an unrelated resource.
func TestDockerRealBrowserFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_DOCKER_REAL_BROWSER_QA")
	if dir == "" {
		t.Skip("opt-in real Docker browser acceptance")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute QA directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Minute)
	defer cancel()
	endpoint, err := dockerDefaultEndpoint(ctx)
	if err != nil {
		t.Fatal(err)
	}
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local", Name: "本机隔离实测", Socket: endpoint}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	if e.os != "linux" {
		t.Skip("this acceptance uses Linux images")
	}
	s, _, _ := workspaceFixture(t)
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	m.catalogCache = &dockerCatalogCache{Document: dockerBundledCatalog, Source: "builtin", LastCheck: time.Now()}
	prefix := "hamster-real-ui-qa-" + strings.ToLower(randomID())[:12]
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	defer func() {
		m.closeOwner("")
		cleanup, stop := context.WithTimeout(context.Background(), 45*time.Second)
		defer stop()
		filters, _ := json.Marshal(map[string][]string{"label": {"com.docker.compose.project=" + prefix}})
		query := "?filters=" + url.QueryEscape(string(filters))
		var containers []struct {
			ID     string
			Labels map[string]string
		}
		if err := e.json(cleanup, "GET", "/containers/json"+query+"&all=1", nil, &containers, true); err != nil {
			t.Error("read own containers for cleanup", err)
		}
		for _, c := range containers {
			if c.Labels["com.docker.compose.project"] != prefix {
				t.Error("cleanup refused an unrelated container")
				continue
			}
			if err := e.json(cleanup, "DELETE", "/containers/"+c.ID+"?force=true&v=false", nil, nil, true); err != nil {
				t.Error("cleanup own container", err)
			}
		}
		var volumes struct {
			Volumes []struct {
				Name   string
				Labels map[string]string
			}
		}
		if err := e.json(cleanup, "GET", "/volumes"+query, nil, &volumes, true); err != nil {
			t.Error("read own volumes for cleanup", err)
		}
		for _, v := range volumes.Volumes {
			if v.Labels["com.docker.compose.project"] == prefix && strings.HasPrefix(v.Name, prefix+"_") {
				if err := e.json(cleanup, "DELETE", "/volumes/"+url.PathEscape(v.Name), nil, nil, true); err != nil {
					t.Error("cleanup own volume", err)
				}
			}
		}
		var networks []struct {
			ID     string
			Labels map[string]string
		}
		if err := e.json(cleanup, "GET", "/networks"+query, nil, &networks, true); err != nil {
			t.Error("read own networks for cleanup", err)
		}
		for _, n := range networks {
			if n.Labels["com.docker.compose.project"] == prefix {
				if err := e.json(cleanup, "DELETE", "/networks/"+n.ID, nil, nil, true); err != nil {
					t.Error("cleanup own network", err)
				}
			}
		}
		// Only the uniquely named image created by this browser journey.
		_ = e.json(cleanup, "DELETE", "/images/"+url.PathEscape(prefix+"-snapshot:qa"), nil, nil, true)
		t.Log("cleaned only this run's prefix:", prefix)
	}()
	httpServer := httptest.NewServer(s.httpHandler())
	defer httpServer.Close()
	data, _ := json.Marshal(map[string]any{"URL": httpServer.URL + "/docker.html?session=" + s.token, "Name": prefix, "Port": port})
	if err := os.WriteFile(filepath.Join(dir, "fixture.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Logf("real local Engine %s; app=%s; loopback port=%d", e.version, prefix, port)
	for {
		if _, err := os.Stat(filepath.Join(dir, "done")); err == nil {
			data, err := os.ReadFile(filepath.Join(dir, "result.json"))
			var result struct {
				Pass  bool
				Error string
			}
			if err != nil || json.Unmarshal(data, &result) != nil || !result.Pass {
				t.Fatal(fmt.Sprintf("real UI acceptance failed: %s %v", result.Error, err))
			}
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("real UI acceptance timed out")
		case <-time.After(100 * time.Millisecond):
		}
	}
}
