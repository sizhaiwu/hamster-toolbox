package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func workspaceSecurityCall(t *testing.T, s *server, body any) *httptest.ResponseRecorder {
	t.Helper()
	data, _ := json.Marshal(body)
	r := httptest.NewRequest("POST", "http://localhost/api/workspace-security", bytes.NewReader(data))
	r.Header.Set("X-Toolbox-Token", s.token)
	w := httptest.NewRecorder()
	s.httpHandler().ServeHTTP(w, r)
	return w
}

func workspaceMFAEnroll(t *testing.T, s *server) (string, []string) {
	t.Helper()
	w := workspaceSecurityCall(t, s, map[string]any{"Action": "start", "Password": testWorkspacePassword})
	var result struct {
		SetupID, Secret, QR string
		RecoveryCodes       []string
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.RecoveryCodes) != 8 || result.QR == "" {
		t.Fatal("enrollment", w.Code, w.Body.String())
	}
	w = workspaceSecurityCall(t, s, map[string]any{"Action": "enable", "SetupID": result.SetupID, "Code": notesTOTP(result.Secret, time.Now().Unix()/30), "RecoverySaved": true})
	if w.Code != 200 {
		t.Fatal("enable", w.Code, w.Body.String())
	}
	return result.Secret, result.RecoveryCodes
}

func workspaceMFALogin(b *fileBrowser, code string) *httptest.ResponseRecorder {
	return workspaceCall(b, nil, "POST", "/admin/login", map[string]string{"Password": testWorkspacePassword, "Code": code}, map[string]string{"X-Hamster-Browser": "1"})
}

func TestWorkspaceMFAOptionalEnrollmentAndLogin(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	old := workspaceSignIn(t, b)
	if b.config.WorkspaceMFA != "" {
		t.Fatal("MFA must be opt-in")
	}
	secret, recovery := workspaceMFAEnroll(t, s)
	if w := old.post("/api/state", map[string]string{}); w.Code != 401 {
		t.Fatal("enabling MFA did not revoke the password-only session", w.Code)
	}
	stored, err := os.ReadFile(filepath.Join(b.dataDir, "sharing.json"))
	if err != nil || bytes.Contains(stored, []byte(secret)) || bytes.Contains(stored, []byte(recovery[0])) {
		t.Fatal("plaintext authenticator/recovery data persisted", err)
	}
	status := workspaceSecurityCall(t, s, map[string]string{"Action": "status"})
	if strings.Contains(status.Body.String(), secret) || strings.Contains(status.Body.String(), recovery[0]) || !strings.Contains(status.Body.String(), "RecoveryRemaining") {
		t.Fatal("status leaked enrollment material")
	}
	w := workspaceMFALogin(b, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "TwoFactorRequired") || len(w.Result().Cookies()) != 0 {
		t.Fatal("password-only login issued a session", w.Code, w.Body.String())
	}
	if w := workspaceMFALogin(b, "not-a-code"); w.Code != 401 || len(w.Result().Cookies()) != 0 {
		t.Fatal("invalid factor accepted")
	}
	code := notesTOTP(secret, time.Now().Unix()/30+1)
	if w := workspaceMFALogin(b, code); w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal("valid TOTP rejected", w.Code, w.Body.String())
	}
	if w := workspaceMFALogin(b, code); w.Code != 401 || len(w.Result().Cookies()) != 0 {
		t.Fatal("TOTP reused")
	}
	if w := workspaceMFALogin(b, recovery[0]); w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal("recovery login", w.Code, w.Body.String())
	}
	loaded, err := newFileBrowser(b.dataDir, s.token)
	if err != nil {
		t.Fatal(err)
	}
	loaded.workspace = newRemoteWorkspace(s, s.httpHandler())
	t.Cleanup(loaded.workspace.revokeAll)
	if w := workspaceMFALogin(loaded, recovery[0]); w.Code != 401 {
		t.Fatal("recovery code reuse after restart")
	}
	if w := workspaceMFALogin(loaded, code); w.Code != 401 {
		t.Fatal("TOTP reuse after restart")
	}
	if w := workspaceCall(b, old, "POST", "/api/workspace-security", map[string]string{"Action": "disable", "Password": testWorkspacePassword, "Confirm": "关闭两步验证"}, map[string]string{"X-Toolbox-Token": old.csrf}); w.Code != 403 {
		t.Fatal("remote adapter exposed local security management", w.Code)
	}
	if w := workspaceSecurityCall(t, s, map[string]string{"Action": "disable", "Password": "wrong", "Confirm": "关闭两步验证"}); w.Code == 200 || b.config.WorkspaceMFA == "" {
		t.Fatal("invalid local reset accepted")
	}
	if w := workspaceSecurityCall(t, s, map[string]string{"Action": "disable", "Password": testWorkspacePassword, "Confirm": "关闭两步验证"}); w.Code != 200 || b.config.WorkspaceMFA != "" {
		t.Fatal("local reset rejected", w.Code, w.Body.String())
	}
	if w := workspaceMFALogin(b, ""); w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal("optional password-only login did not return after disabling")
	}
}

func TestWorkspaceMFAConsumptionFailureAndSharingPreservation(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	_, recovery := workspaceMFAEnroll(t, s)
	seal := b.config.WorkspaceMFA
	r := httptest.NewRequest("POST", "http://localhost/api/sharing", strings.NewReader(`{"WorkspaceEnabled":true,"WorkspaceHTTP":true,"Port":18788,"Roots":[]}`))
	if err := b.saveSharing(r); err != nil || b.config.WorkspaceMFA != seal {
		t.Fatal("ordinary settings save removed MFA", err)
	}
	filename := filepath.Join(b.dataDir, "sharing.json")
	if err := os.Rename(filename, filename+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filename, 0700); err != nil {
		t.Fatal(err)
	}
	w := workspaceMFALogin(b, recovery[0])
	if w.Code != 503 || len(w.Result().Cookies()) != 0 || b.config.WorkspaceMFA != seal {
		t.Fatal("persistence failure granted access or consumed a code", w.Code)
	}
	if err := os.Remove(filename); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filename+".saved", filename); err != nil {
		t.Fatal(err)
	}
	if w := workspaceMFALogin(b, recovery[0]); w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal("code lost after failed persistence", w.Code, w.Body.String())
	}
	b.mu.Lock()
	b.config.WorkspaceMFA = "corrupt"
	b.mu.Unlock()
	if w := workspaceMFALogin(b, recovery[1]); w.Code != 503 || len(w.Result().Cookies()) != 0 {
		t.Fatal("corrupt MFA silently downgraded authentication")
	}
}

func TestWorkspaceMFAPendingRequiresConfirmationAndExpires(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	w := workspaceSecurityCall(t, s, map[string]string{"Action": "start", "Password": testWorkspacePassword})
	var setup struct{ SetupID, Secret string }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &setup) != nil {
		t.Fatal(w.Code)
	}
	for _, ack := range []bool{false, true} {
		w = workspaceSecurityCall(t, s, map[string]any{"Action": "enable", "SetupID": setup.SetupID, "Code": "bad-code", "RecoverySaved": ack})
		if w.Code == 200 || b.config.WorkspaceMFA != "" {
			t.Fatal("invalid/unconfirmed enrollment enabled MFA")
		}
	}
	b.workspaceMFASetup.At = time.Now().Add(-6 * time.Minute)
	w = workspaceSecurityCall(t, s, map[string]any{"Action": "enable", "SetupID": setup.SetupID, "Code": notesTOTP(setup.Secret, time.Now().Unix()/30), "RecoverySaved": true})
	if w.Code == 200 || b.config.WorkspaceMFA != "" {
		t.Fatal("expired enrollment accepted")
	}
	workspaceSecurityCall(t, s, map[string]string{"Action": "cancel", "SetupID": "different-setup"})
	if b.workspaceMFASetup == nil {
		t.Fatal("stale cancellation removed a newer setup")
	}
	workspaceSecurityCall(t, s, map[string]string{"Action": "cancel", "SetupID": setup.SetupID})
	if b.workspaceMFASetup != nil {
		t.Fatal("cancel did not discard the pending secret")
	}
}

func TestWorkspaceMFARateLimitAcrossClientAddresses(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	workspaceMFAEnroll(t, s)
	for i := 0; i < 11; i++ {
		data, _ := json.Marshal(map[string]string{"Password": testWorkspacePassword, "Code": "invalid"})
		r := httptest.NewRequest("POST", "http://workspace.test/admin/login", bytes.NewReader(data))
		r.RemoteAddr = "192.168.10." + strconv.Itoa(10+i) + ":3000"
		r.Header.Set("X-Hamster-Browser", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.remote(w, r)
		want := 401
		if i == 10 {
			want = 429
		}
		if w.Code != want || len(w.Result().Cookies()) != 0 {
			t.Fatal("factor rate limit", i, w.Code, w.Body.String())
		}
	}
}

func TestWorkspaceMFAConcurrentRecoveryUsedOnce(t *testing.T) {
	s, b, _ := workspaceFixture(t)
	_, recovery := workspaceMFAEnroll(t, s)
	start := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { <-start; results <- workspaceMFALogin(b, recovery[0]) }()
	}
	close(start)
	accepted := 0
	for range 2 {
		w := <-results
		if w.Code == 200 {
			accepted++
		} else if w.Code != 401 {
			t.Fatalf("unexpected result: %d %s", w.Code, w.Body.String())
		}
	}
	if accepted != 1 {
		t.Fatalf("same recovery code issued %d sessions", accepted)
	}
}
