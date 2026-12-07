package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDockerAppArchitectureRestrictions(t *testing.T) {
	for _, id := range []string{"redis-commander", "one-api"} {
		item, err := dockerDefinition(dockerBundledCatalog, id)
		if err != nil || dockerCheckAppArchitecture("arm64", item) == nil {
			t.Fatal("amd64-only image accepted", id, err)
		}
	}
	definition, err := dockerDefinition(dockerBundledCatalog, "redis-commander")
	if err != nil {
		t.Fatal(err)
	}
	for _, arch := range []string{"amd64", "x86_64", "x64", ""} {
		if err := dockerCheckAppArchitecture(arch, definition); err != nil {
			t.Fatal(err)
		}
	}
	for _, arch := range []string{"arm64", "aarch64", "armv7l"} {
		if err := dockerCheckAppArchitecture(arch, definition); err == nil || !strings.Contains(err.Error(), "Docker 主机") {
			t.Fatal("unsupported platform accepted", arch, err)
		}
	}
	definition.Architectures = nil
	if dockerCheckAppArchitecture("arm64", definition) == nil {
		t.Fatal("old stock catalogue bypassed restriction")
	}
	definition.Image = "example/replacement"
	if err := dockerCheckAppArchitecture("arm64", definition); err != nil {
		t.Fatal("restriction leaked to replacement image", err)
	}
	for _, bad := range [][]string{{"unknown"}, {"amd64", "amd64"}} {
		doc := dockerBundledCatalog
		doc.Apps = append([]dockerAppDefinition{}, doc.Apps...)
		doc.Apps[0].Architectures = bad
		b, _ := json.Marshal(doc)
		if _, err := dockerParseCatalog(b); err == nil {
			t.Fatal("invalid architecture metadata accepted")
		}
	}
}

func TestDockerAppRequestsTargetNativeImageVariant(t *testing.T) {
	for _, arch := range []string{"amd64", "arm64"} {
		options := dockerDemoApp(t, "wordpress")
		p, err := dockerBuildApp(&dockerEngine{os: "linux", arch: arch}, options, dockerDefaultPreferences(), false)
		if err != nil {
			t.Fatal(err)
		}
		var document struct {
			Services map[string]struct{ Platform string }
		}
		if json.Unmarshal([]byte(p.YAML), &document) != nil {
			t.Fatal("invalid plan")
		}
		for name, service := range document.Services {
			if service.Platform != "linux/"+arch {
				t.Fatal("wrong image variant", name, service.Platform)
			}
		}
	}
}

func TestDockerAppEmptyBindPreparationPlan(t *testing.T) {
	for _, id := range []string{"grafana", "n8n", "prometheus"} {
		definition, err := dockerDefinition(dockerBundledCatalog, id)
		if err != nil {
			t.Fatal(err)
		}
		options := dockerDemoApp(t, id)
		options.MediaDirectory = ""
		for _, legacy := range []bool{false, true} {
			copy := definition
			r := *definition.Recipe
			r.Volumes = append([]dockerAppVolume{}, r.Volumes...)
			if legacy {
				for i := range r.Volumes {
					r.Volumes[i].Owner = ""
				}
			}
			copy.Recipe = &r
			for _, bind := range []bool{false, true} {
				options.DataDirectory = ""
				if bind {
					options.DataDirectory = "/srv/synthetic"
				}
				p, err := dockerBuildAppDefinition(&dockerEngine{os: "linux", host: dockerHost{Kind: "ssh"}}, options, dockerDefaultPreferences(), false, copy)
				if err != nil {
					t.Fatal(err)
				}
				var doc struct{ Services map[string]map[string]any }
				if json.Unmarshal([]byte(p.YAML), &doc) != nil {
					t.Fatal("invalid plan")
				}
				init := doc.Services["toolbox-init-data"]
				if bind {
					if init == nil || init["network_mode"] != "none" || init["read_only"] != true || init["restart"] != "no" {
						t.Fatal("unbounded initialization helper")
					}
					if _, changed := doc.Services["app"]["user"]; changed {
						t.Fatal("main user was overridden")
					}
					if _, changed := doc.Services["app"]["entrypoint"]; changed {
						t.Fatal("main entrypoint was overridden")
					}
				} else if init != nil {
					t.Fatal("named volume unnecessarily initialized")
				}
			}
		}
	}
	doc := dockerBundledCatalog
	doc.Apps = append([]dockerAppDefinition{}, doc.Apps...)
	for i, a := range doc.Apps {
		if a.ID == "grafana" {
			r := *a.Recipe
			r.Volumes = []dockerAppVolume{{Name: "data", Target: "/data", Owner: "0:0;unsafe"}}
			doc.Apps[i].Recipe = &r
			break
		}
	}
	b, _ := json.Marshal(doc)
	if _, err := dockerParseCatalog(b); err == nil {
		t.Fatal("shell syntax allowed as owner")
	}
}

func TestDockerSuccessfulDataPreparationDoesNotMarkAppStopped(t *testing.T) {
	s, _, daemon := dockerTestServer(t)
	p, err := dockerBuildApp(&dockerEngine{os: "linux"}, dockerDemoApp(t, "grafana"), dockerDefaultPreferences(), false)
	if err != nil {
		t.Fatal(err)
	}
	p.ID, p.HostID = "synthetic-grafana", "local"
	m := s.dockerManager()
	m.store.Projects = []dockerProject{p}
	daemon.mu.Lock()
	daemon.containers = []any{
		map[string]any{"State": "exited", "Status": "Exited (0) 1 second ago", "Labels": map[string]string{"com.docker.compose.project": p.Name, "io.hamster.toolbox.init-data": "true"}},
		map[string]any{"State": "running", "Status": "Up 1 second", "Labels": map[string]string{"com.docker.compose.project": p.Name}},
	}
	daemon.mu.Unlock()
	w := dockerTestCall(t, s, dockerRequest{Action: "apps-list", HostID: "local"})
	var rows []struct {
		State          string
		Running, Total int
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 || rows[0].State != "running" || rows[0].Running != 1 || rows[0].Total != 1 {
		t.Fatal("successful one-shot helper broke application status", w.Body.String())
	}
}

func TestDockerOldCatalogueStillShowsStockArchitectureRestriction(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	definition, _ := dockerDefinition(dockerBundledCatalog, "one-api")
	definition.Architectures = nil
	m := s.dockerManager()
	m.catalogCache = &dockerCatalogCache{Document: dockerCatalogDocument{FormatVersion: 1, Revision: "old", Apps: []dockerAppDefinition{definition}}}
	w := dockerTestCall(t, s, dockerRequest{Action: "app-catalog", HostID: "local"})
	var rows []dockerAppDefinition
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 || len(rows[0].Architectures) != 1 || rows[0].Architectures[0] != "amd64" {
		t.Fatal("old cache hid known restriction", w.Body.String())
	}
	if len(m.catalogCache.Document.Apps[0].Architectures) != 0 {
		t.Fatal("read modified saved catalogue")
	}
}
