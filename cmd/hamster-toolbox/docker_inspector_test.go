package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDockerContainerInspectorAndConfirmedCommit(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	previous := e.http
	var commits atomic.Int32
	var existing atomic.Bool
	var state atomic.Value
	state.Store("running")
	e.http = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.Contains(r.URL.Path, "/containers/"+dockerTestID+"/json"):
			return dockerPublicReply(`{"Id":"` + dockerTestID + `","Name":"/inspector-demo","Created":"2026-01-01T00:00:00Z","Image":"sha256:fixture","Config":{"Image":"nginx:fixture","Env":["PASSWORD=synthetic-private-secret"],"Labels":{"com.docker.compose.project":"external-demo"}},"State":{"Status":"` + state.Load().(string) + `"},"Mounts":[{"Type":"volume","Name":"demo-data","Source":"/synthetic/volume","Destination":"/data","RW":true}],"NetworkSettings":{"Ports":{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"18080"}]},"Networks":{"demo":{"IPAddress":"172.20.0.2","Gateway":"172.20.0.1"}}}}`), nil
		case strings.Contains(r.URL.Path, "/images/snapshot-demo:backup/json"):
			if existing.Load() {
				return dockerPublicReply(`{"Id":"existing-image"}`), nil
			}
			return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader(`{"message":"No such image"}`)), Header: make(http.Header)}, nil
		case strings.HasSuffix(r.URL.Path, "/commit"):
			commits.Add(1)
			if r.Method != "POST" || r.URL.Query().Get("pause") != "true" || r.URL.Query().Get("container") != dockerTestID {
				t.Error("commit parameters were not scoped to the confirmed container")
			}
			return dockerPublicReply(`{"Id":"sha256:synthetic-new-image"}`), nil
		default:
			return previous.Do(r)
		}
	})}
	w := dockerTestCall(t, s, dockerRequest{Action: "container-settings", HostID: "local", ID: dockerTestID})
	if w.Code != 200 || !strings.Contains(w.Body.String(), "18080") || !strings.Contains(w.Body.String(), "/data") || strings.Contains(w.Body.String(), "synthetic-private-secret") {
		t.Fatal("overview should contain structured mappings without environment secrets", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"ProjectID":""`) || !strings.Contains(w.Body.String(), "external-demo") {
		t.Fatal("external project must not be advertised as toolbox-managed")
	}
	q := dockerRequest{Action: "container-commit", HostID: "local", ID: dockerTestID, Repository: "snapshot-demo", Tag: "backup"}
	w = dockerTestCall(t, s, q)
	if w.Code == 200 || commits.Load() != 0 {
		t.Fatal("opening/previewing must not create an image without typed confirmation")
	}
	q.Confirm = "snapshot-demo:backup"
	w = dockerTestCall(t, s, q)
	var job dockerJobInfo
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &job) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	if result := dockerWaitJob(t, s.dockerManager(), job.ID); result.Status != "done" || commits.Load() != 1 {
		t.Fatal("confirmed commit did not finish", result)
	}
	existing.Store(true)
	w = dockerTestCall(t, s, q)
	json.Unmarshal(w.Body.Bytes(), &job)
	if result := dockerWaitJob(t, s.dockerManager(), job.ID); result.Status != "failed" || commits.Load() != 1 {
		t.Fatal("an existing image tag must not be silently replaced", result)
	}
	q.Repository = "../../invalid"
	if w = dockerTestCall(t, s, q); w.Code == 200 {
		t.Fatal("invalid repository accepted")
	}
	q.Repository = "snapshot-demo"
	for _, status := range []string{"", "created", "restarting", "removing", "dead"} {
		state.Store(status)
		if w = dockerTestCall(t, s, q); w.Code == 200 || commits.Load() != 1 {
			t.Fatalf("state %q must not allow commit: %d %s", status, w.Code, w.Body.String())
		}
	}
}
