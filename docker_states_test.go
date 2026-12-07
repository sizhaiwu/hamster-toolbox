package main

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestDockerAlreadyDesiredStateIsNotFailure(t *testing.T) {
	s, e, _ := dockerTestServer(t)
	previous := e.http
	e.http = &http.Client{Transport: dockerPublicTransport(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/start") || strings.HasSuffix(r.URL.Path, "/stop") {
			return &http.Response{StatusCode: http.StatusNotModified, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
		}
		return previous.Do(r)
	})}
	for _, action := range []string{"start", "stop"} {
		job, err := s.dockerManager().mutationJob("local", e, dockerRequest{Action: action, ID: dockerTestID})
		if err != nil {
			t.Fatal(err)
		}
		result := dockerWaitJob(t, s.dockerManager(), job.ID)
		if result.Status != "done" || !strings.Contains(strings.Join(result.Logs, "\n"), "无需重复操作") {
			t.Fatal("already-running/stopped containers must be successful no-ops", result)
		}
	}
}

func TestDockerApplicationStateBranches(t *testing.T) {
	for _, tc := range []struct {
		name, want string
		states     []dockerStateSummary
	}{
		{"empty", "not-created", nil},
		{"running", "running", []dockerStateSummary{{"running", "Up 1 minute"}}},
		{"unhealthy", "unhealthy", []dockerStateSummary{{"running", "Up (unhealthy)"}}},
		{"starting", "starting", []dockerStateSummary{{"running", "Up (health: starting)"}}},
		{"paused", "paused", []dockerStateSummary{{"paused", "Up (Paused)"}}},
		{"created", "created", []dockerStateSummary{{"created", "Created"}}},
		{"stopped", "stopped", []dockerStateSummary{{"exited", "Exited (0)"}}},
		{"failed", "failed", []dockerStateSummary{{"exited", "Exited (137) 1 minute ago"}}},
		{"dead", "dead", []dockerStateSummary{{"dead", "Dead"}}},
		{"removing", "removing", []dockerStateSummary{{"removing", "Removal In Progress"}}},
		{"restarting", "restarting", []dockerStateSummary{{"restarting", "Restarting (1)"}}},
		{"mixed", "partial", []dockerStateSummary{{"running", "Up"}, {"paused", "Up (Paused)"}}},
		{"unknown", "unknown", []dockerStateSummary{{"future-state", ""}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dockerAppState(tc.states); got != tc.want {
				t.Fatal(got, tc.want)
			}
		})
	}
}

func TestDockerContainerFailureGuidance(t *testing.T) {
	for _, tc := range []struct {
		status        int
		message, want string
	}{
		{404, "No such container", "刷新"},
		{409, "Container is paused", "恢复"},
		{409, "Container is not running", "先启动"},
		{409, "Container is restarting", "重启策略"},
		{409, "removal is already in progress", "等待"},
		{500, "ports are not available", "宿主机端口"},
		{500, "no space left on device", "存储空间"},
		{403, "forbidden", "权限"},
		{409, "name is in use", "名称"},
	} {
		if err := dockerContainerFailure(&dockerAPIError{Status: tc.status, Message: tc.message}); !strings.Contains(err.Error(), tc.want) {
			t.Fatal(tc.message, err)
		}
	}
}
