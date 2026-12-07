package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDockerProjectLogsReadOnlyAndScoped(t *testing.T) {
	s, _, daemon := dockerTestServer(t)
	m := s.dockerManager()
	m.store.Projects = []dockerProject{{ID: "log-project", HostID: "local", Name: "own-project"}}
	daemon.mu.Lock()
	daemon.containers = []any{map[string]any{"Id": dockerTestID, "Names": []string{"/own-app"}, "Labels": map[string]string{"com.docker.compose.project": "own-project"}}, map[string]any{"Id": dockerTestExec, "Names": []string{"/other-app"}, "Labels": map[string]string{"com.docker.compose.project": "other-project"}}}
	daemon.mu.Unlock()
	w := dockerTestCall(t, s, dockerRequest{Action: "project-logs", HostID: "local", ID: "log-project"})
	var result map[string]string
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || !strings.Contains(result["Text"], "synthetic log") || strings.Contains(result["Text"], "other-app") {
		t.Fatal(w.Code, w.Body.String())
	}
	if len(m.jobs) != 0 {
		t.Fatal("log read created a background task")
	}
	daemon.mu.Lock()
	defer daemon.mu.Unlock()
	for _, route := range daemon.requests {
		if strings.HasPrefix(route, "POST ") || strings.Contains(route, "/containers/"+dockerTestExec+"/") {
			t.Fatal("log reader mutated or read outside project", route)
		}
	}
}
