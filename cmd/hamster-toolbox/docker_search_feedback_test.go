package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestDockerLogQueryUsesEngineUnixSeconds(t *testing.T) {
	q, err := dockerLogTimeQuery("2026-12-04T03:05:18.744Z", "2026-12-07T11:20:00+08:00")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"since", "until"} {
		if _, err := strconv.ParseInt(q.Get(key), 10, 64); err != nil {
			t.Fatal("Engine requires numeric timestamps", q)
		}
	}
	stamp, _ := time.Parse(time.RFC3339Nano, "2026-12-04T03:05:18.744Z")
	if q.Get("since") != strconv.FormatInt(stamp.Unix(), 10) {
		t.Fatal(q)
	}
	empty, _ := dockerLogTimeQuery("", "")
	if len(empty) != 0 {
		t.Fatal("empty bounds should be omitted")
	}
	if _, err := dockerLogTimeQuery("bad", ""); err == nil {
		t.Fatal("invalid start accepted")
	}
	if _, err := dockerLogTimeQuery("2026-12-08T00:00:00Z", "2026-12-07T00:00:00Z"); err == nil {
		t.Fatal("reversed bounds accepted")
	}
	s, e, _ := dockerTestServer(t)
	old := e.http
	var seen bool
	e.http = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/logs") {
			seen = true
			if r.URL.Query().Get("since") != q.Get("since") || r.URL.Query().Get("until") != q.Get("until") {
				t.Error("ISO string sent to Engine", r.URL.RawQuery)
			}
		}
		return old.Do(r)
	})}
	w := dockerTestCall(t, s, dockerRequest{Action: "logs", HostID: "local", ID: dockerTestID, Since: "2026-12-04T03:05:18.744Z", Until: "2026-12-07T11:20:00+08:00"})
	if w.Code != 200 || !seen {
		t.Fatal(w.Code, w.Body.String())
	}
}
func TestDockerPublicSourceMappingAndCredentialIsolation(t *testing.T) {
	s, _, _ := dockerTestServer(t)
	m := s.dockerManager()
	m.store.Registries = []dockerRegistry{{ID: "dockerhub", Server: "docker.io", Username: "private-account", Password: "private-secret"}}
	for _, source := range dockerPublicImageSources() {
		reg, err := m.registry(source.ID)
		if err != nil || reg.Username != "" || reg.Password != "" || reg.HTTP {
			t.Fatal("public source reused credentials", err)
		}
		for _, name := range []string{"nginx", "library/nginx", "docker.io/library/nginx", source.Server + "/" + source.Prefix + "library/nginx"} {
			repo, err := dockerPublicSourceRepository(source, name)
			if err != nil || repo != source.Prefix+"library/nginx" {
				t.Fatal("wrong public repository", repo, err)
			}
		}
		if _, err := dockerPublicSourceRepository(source, "ghcr.io/team/demo"); err == nil {
			t.Fatal("unrelated registry passed as Hub image")
		}
		w := dockerTestCall(t, s, dockerRequest{Action: "image-push", HostID: "local", RegistryID: source.ID})
		if w.Code == 200 {
			t.Fatal("public proxy accepted push")
		}
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "image-index", Name: "nginx"})
	var out struct {
		Items  []dockerHubRepository
		Source string
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out.Items) == 0 || out.Source != "本地常用镜像索引" || strings.Contains(w.Body.String(), "private-secret") {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestDockerLogRangeRealReadOnly(t *testing.T) {
	name := os.Getenv("HAMSTER_DOCKER_LOG_RANGE_QA")
	if name == "" {
		t.Skip("opt-in read-only logs check")
	}
	ctx, stop := context.WithTimeout(context.Background(), 40*time.Second)
	defer stop()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	var rows []struct {
		ID    string
		Names []string
	}
	if err := e.json(ctx, "GET", "/containers/json?all=1", nil, &rows, true); err != nil {
		t.Fatal(err)
	}
	id := ""
	for _, r := range rows {
		if containsString(r.Names, "/"+name) {
			id = r.ID
		}
	}
	if id == "" {
		t.Fatal("specified read-only container missing")
	}
	s := &server{dataDir: t.TempDir(), token: "read-only-log-qa"}
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	for _, days := range []int{3, 7} {
		since := time.Now().Add(-time.Duration(days) * 24 * time.Hour).Format(time.RFC3339Nano)
		w := dockerTestCall(t, s, dockerRequest{Action: "logs", HostID: "local", ID: id, Since: since, Tail: 300})
		if w.Code != 200 {
			t.Fatal("recent logs", days, w.Code, w.Body.String())
		}
	}
	w := dockerTestCall(t, s, dockerRequest{Action: "logs", HostID: "local", ID: id, Since: time.Now().Add(-24 * time.Hour).Format(time.RFC3339Nano), Until: time.Now().Format(time.RFC3339Nano), Tail: 300})
	if w.Code != 200 {
		t.Fatal("custom logs", w.Code, w.Body.String())
	}
	t.Log("recent 3/7 day and custom ranges accepted by real Engine; no mutations")
}
func TestDockerPublicSourcesRealReadOnly(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_IMAGE_SOURCE_QA") != "1" {
		t.Skip("opt-in public source network read")
	}
	ctx, stop := context.WithTimeout(context.Background(), 45*time.Second)
	defer stop()
	for _, source := range dockerPublicImageSources() {
		if !source.CanListTags {
			_, err := dockerRegistryJSON(ctx, &dockerEngine{}, dockerRegistry{Server: source.Server}, "/v2/")
			if err != nil {
				t.Errorf("%s: %v", source.Name, err)
			} else {
				t.Log(source.Name, "anonymous endpoint reachable; tag listing intentionally unsupported")
			}
			continue
		}
		repo, err := dockerPublicSourceRepository(source, "nginx")
		if err != nil {
			t.Fatal(err)
		}
		b, err := dockerRegistryJSON(ctx, &dockerEngine{}, dockerRegistry{Server: source.Server}, "/v2/"+repo+"/tags/list?n=2")
		if err != nil {
			t.Errorf("%s: %v", source.Name, err)
			continue
		}
		var value struct{ Tags []string }
		if json.Unmarshal(b, &value) != nil || len(value.Tags) == 0 {
			t.Errorf("%s: no tags: %.400s", source.Name, b)
		} else {
			t.Log(source.Name, "anonymous tag read passed")
		}
	}
}
