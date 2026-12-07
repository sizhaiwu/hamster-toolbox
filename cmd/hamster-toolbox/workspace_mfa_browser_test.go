package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Entirely synthetic credentials and loopback listeners. Never opens a real
// sharing port or modifies the developer's administrator/security settings.
func TestWorkspaceMFABrowserFixture(t *testing.T) {
	dir := os.Getenv("HAMSTER_WORKSPACE_MFA_BROWSER_QA")
	if dir == "" {
		t.Skip("opt-in isolated MFA browser acceptance")
	}
	if !filepath.IsAbs(dir) {
		t.Fatal("absolute report directory required")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	s, b, _ := workspaceFixture(t)
	b.config.WorkspaceHTTP = false
	local := httptest.NewServer(s.httpHandler())
	defer local.Close()
	remote := httptest.NewTLSServer(http.HandlerFunc(b.remote))
	defer remote.Close()
	data, _ := json.Marshal(map[string]string{"LocalURL": local.URL + "/?session=" + s.token, "RemoteURL": remote.URL + "/admin/", "Password": testWorkspacePassword})
	if err := os.WriteFile(filepath.Join(dir, "fixture.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	end := time.After(3 * time.Minute)
	for {
		if _, err := os.Stat(filepath.Join(dir, "done")); err == nil {
			data, err := os.ReadFile(filepath.Join(dir, "result.json"))
			var result struct {
				Pass  bool
				Error string
			}
			if err != nil || json.Unmarshal(data, &result) != nil || !result.Pass {
				t.Fatal("MFA browser acceptance failed", result.Error, err)
			}
			return
		}
		select {
		case <-end:
			t.Fatal("MFA browser acceptance timed out")
		case <-time.After(100 * time.Millisecond):
		}
	}
}
