package main

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// Read-only registry metadata via the Engine's own registry/proxy connection.
// A missing or unreachable manifest is reported as unknown, not as compatible.
func TestDockerCatalogPlatformAudit(t *testing.T) {
	dir := os.Getenv("HAMSTER_DOCKER_PLATFORM_AUDIT")
	if dir == "" {
		t.Skip("opt-in live catalogue architecture audit")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute audit directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	type platform struct{ OS, Architecture, Variant string }
	type result struct {
		Image     string
		Apps      []string
		Platforms []platform
		Error     string `json:",omitempty"`
	}
	images := map[string][]string{}
	images[dockerDataInitImage] = []string{"toolbox-init-data"}
	for _, a := range dockerBundledCatalog.Apps {
		if a.Guided || (a.Recipe != nil && a.Recipe.ImageParameter != "") {
			continue
		}
		for _, tag := range a.Tags {
			ref := a.Image + ":" + tag
			images[ref] = append(images[ref], a.ID)
		}
		if a.ID == "wordpress" || a.ID == "nextcloud" {
			images["mariadb:11.4"] = append(images["mariadb:11.4"], a.ID)
		}
		if a.Recipe != nil {
			for _, s := range a.Recipe.Services {
				images[s.Image] = append(images[s.Image], a.ID)
			}
		}
	}
	if ref := os.Getenv("HAMSTER_DOCKER_PLATFORM_IMAGE"); ref != "" {
		images = map[string][]string{}
		for _, value := range strings.Split(ref, ",") {
			images[value] = []string{"probe"}
		}
	}
	refs := []string{}
	for ref := range images {
		refs = append(refs, ref)
	}
	sort.Strings(refs)
	var mu sync.Mutex
	results := []result{}
	queue := make(chan string)
	var workers sync.WaitGroup
	for i := 0; i < 3; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for ref := range queue {
				request, stop := context.WithTimeout(ctx, 25*time.Second)
				var value struct{ Platforms []platform }
				err := e.json(request, "GET", "/distribution/"+url.PathEscape(ref)+"/json", nil, &value, true)
				stop()
				r := result{Image: ref, Apps: images[ref], Platforms: value.Platforms}
				if err != nil {
					r.Error = err.Error()
				}
				mu.Lock()
				results = append(results, r)
				b, _ := json.MarshalIndent(results, "", "  ")
				_ = os.WriteFile(filepath.Join(dir, "platforms.json"), b, 0600)
				mu.Unlock()
			}
		}()
	}
	for _, ref := range refs {
		queue <- ref
	}
	close(queue)
	workers.Wait()
	t.Logf("recorded %d image tags; compatibility is only established when the returned platforms include the target", len(results))
}
