package main

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDockerApplicationUninstallReal(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_UNINSTALL_QA") != "1" {
		t.Skip("opt-in isolated Docker uninstall test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	var image any
	if err = e.json(ctx, "GET", "/images/nginx:stable-alpine/json", nil, &image, true); err != nil {
		t.Fatal("test requires existing cached nginx:stable-alpine; never pulls", err)
	}
	s := &server{dataDir: t.TempDir()}
	m := s.dockerManager()
	m.clients["local\x00local"] = e
	prefix := "hamster-uninstall-qa-" + strings.ToLower(randomID())[:12]
	volume := prefix + "-data"
	checker := prefix + "-verify"
	orphan := prefix + "-orphan"
	hostData := t.TempDir()
	marker := filepath.Join(hostData, "keep.txt")
	if err = os.WriteFile(marker, []byte("retain-host-data"), 0600); err != nil {
		t.Fatal(err)
	}
	doc := map[string]any{"services": map[string]any{"app": map[string]any{"image": "nginx:stable-alpine", "network_mode": "none", "mem_limit": "64m", "cpus": 0.1, "volumes": []map[string]any{{"type": "volume", "source": "data", "target": "/usr/share/nginx/html"}, {"type": "bind", "source": filepath.ToSlash(hostData), "target": "/qa-host", "read_only": true}}}}, "volumes": map[string]any{"data": map[string]string{"name": volume}}}
	yaml, _ := json.Marshal(doc)
	p := dockerProject{ID: prefix, Name: prefix, HostID: "local", ApplicationID: "nginx", YAML: string(yaml)}
	p.Version = dockerProjectVersion(p)
	m.store.Projects = []dockerProject{p}
	defer func() {
		m.closeOwner("")
		clean, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		_ = e.runCompose(clean, s.dataDir, p, "compose-down", &dockerJob{})
		_ = e.json(clean, "DELETE", "/containers/"+checker+"?force=true&v=false", nil, nil, true)
		_ = e.json(clean, "DELETE", "/containers/"+orphan+"?force=true&v=false", nil, nil, true)
		_ = e.json(clean, "DELETE", "/volumes/"+volume, nil, nil, true)
	}()
	if err = e.runCompose(ctx, s.dataDir, p, "compose-up", &dockerJob{}); err != nil {
		t.Fatal(err)
	}
	orphanBody := map[string]any{"Image": "nginx:stable-alpine", "Cmd": []string{"sleep", "120"}, "Labels": map[string]string{"com.docker.compose.project": prefix, "com.docker.compose.service": "old-service", "com.docker.compose.config-hash": "qa-orphan", "com.docker.compose.oneoff": "False"}, "HostConfig": map[string]any{"NetworkMode": "none", "Memory": 64 << 20, "NanoCpus": 100000000}}
	if err = e.json(ctx, "POST", "/containers/create?name="+orphan, orphanBody, nil, true); err != nil {
		t.Fatal(err)
	}
	if err = e.json(ctx, "POST", "/containers/"+orphan+"/start", nil, nil, true); err != nil {
		t.Fatal(err)
	}
	info, err := m.uninstallApp("local", e, dockerRequest{ID: p.ID, ConfigVersion: p.Version, Confirm: "卸载应用"})
	if err != nil {
		t.Fatal(err)
	}
	var result dockerJobInfo
	for ctx.Err() == nil {
		m.mu.Lock()
		j := m.jobs[info.ID]
		m.mu.Unlock()
		result = j.info()
		if result.Status != "running" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if result.Status != "done" {
		t.Fatal(result)
	}
	if _, err = m.project(p.ID); err == nil {
		t.Fatal("uninstalled app configuration still listed")
	}
	if b, err := os.ReadFile(marker); err != nil || string(b) != "retain-host-data" {
		t.Fatal("host data changed", err)
	}
	if err = e.json(ctx, "GET", "/volumes/"+volume, nil, &image, true); err != nil {
		t.Fatal("data volume removed", err)
	}
	filters, _ := json.Marshal(map[string][]string{"label": {"com.docker.compose.project=" + prefix}})
	var remaining []any
	if err = e.json(ctx, "GET", "/containers/json?all=1&filters="+url.QueryEscape(string(filters)), nil, &remaining, true); err != nil || len(remaining) != 0 {
		t.Fatal("app containers remain", err, len(remaining))
	}
	// Read retained volume contents from a separate, bounded, networkless helper.
	body := map[string]any{"Image": "nginx:stable-alpine", "Cmd": []string{"sh", "-c", "test -s /data/index.html"}, "HostConfig": map[string]any{"NetworkMode": "none", "Memory": 64 << 20, "NanoCpus": 100000000, "Mounts": []map[string]any{{"Type": "volume", "Source": volume, "Target": "/data", "ReadOnly": true}}}}
	if err = e.json(ctx, "POST", "/containers/create?name="+checker, body, nil, true); err != nil {
		t.Fatal(err)
	}
	if err = e.json(ctx, "POST", "/containers/"+checker+"/start", nil, nil, true); err != nil {
		t.Fatal(err)
	}
	var waited struct{ StatusCode int }
	if err = e.json(ctx, "POST", "/containers/"+checker+"/wait?condition=not-running", nil, &waited, true); err != nil || waited.StatusCode != 0 {
		t.Fatal("retained data is unreadable", err, waited)
	}
	t.Log("Uninstalled app removed; named volume contents and host files retained; isolated resources cleaned")
}
