package main

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDockerResourceUsageBatchAndUnavailable(t *testing.T) {
	_, e, _ := dockerTestServer(t)
	var summaries atomic.Int32
	var unavailable atomic.Bool
	e.http = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/images/json"):
			return dockerPublicReply(`[{"Id":"sha256:demo","RepoTags":["nginx:demo"]},{"Id":"sha256:unused","RepoTags":["nginx:unused"]}]`), nil
		case strings.HasSuffix(r.URL.Path, "/volumes"):
			return dockerPublicReply(`{"Volumes":[{"Name":"demo-data"},{"Name":"unused-data"}]}`), nil
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			summaries.Add(1)
			if r.URL.Query().Get("all") != "1" {
				t.Error("relations must include stopped containers")
			}
			if unavailable.Load() {
				return nil, errors.New("synthetic relation query unavailable")
			}
			return dockerPublicReply(`[{"Id":"one","Names":["/demo-one"],"ImageID":"sha256:demo","Mounts":[{"Type":"volume","Name":"demo-data"}]},{"Id":"two","Names":["/demo-two"],"Image":"nginx:demo"}]`), nil
		default:
			t.Errorf("unexpected per-resource inspection: %s", r.URL.Path)
			return nil, errors.New("unexpected endpoint")
		}
	})}
	images, err := e.resourceViews(context.Background(), "images")
	if err != nil {
		t.Fatal(err)
	}
	rows := images.([]map[string]any)
	if len(rows[0]["UsedBy"].([]string)) != 2 || len(rows[1]["UsedBy"].([]string)) != 0 || rows[0]["RelationsKnown"] != true || summaries.Load() != 1 {
		t.Fatal("image usage must use one batch of summaries", rows)
	}
	volumes, err := e.resourceViews(context.Background(), "volumes")
	if err != nil {
		t.Fatal(err)
	}
	rows = volumes.(map[string]any)["Volumes"].([]map[string]any)
	if len(rows[0]["UsedBy"].([]string)) != 1 || rows[0]["UsedBy"].([]string)[0] != "demo-one" || summaries.Load() != 2 {
		t.Fatal("volume relation mismatch", rows)
	}
	unavailable.Store(true)
	images, err = e.resourceViews(context.Background(), "images")
	if err != nil || images.([]map[string]any)[0]["RelationsKnown"] != false {
		t.Fatal("failed usage lookup must preserve list with explicit unknown relations", images, err)
	}
}
