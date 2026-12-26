package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type testNetworkProvider struct {
	list                                                       explorerNetworkDrives
	connected, drive, user, savedHost, savedUser, disconnected string
	serverOnly, rememberFailed, cancel                         bool
	connectError                                               error
}

func (p *testNetworkProvider) drives() explorerNetworkDrives { return p.list }
func (p *testNetworkProvider) connect(remote, drive, user, password string, serverOnly bool) error {
	p.connected, p.drive, p.user, p.serverOnly = remote, drive, user, serverOnly
	if user != "" && password != " secret 密码 " {
		return errors.New("password modified")
	}
	return p.connectError
}
func (p *testNetworkProvider) remember(host, user, password string) error {
	p.savedHost, p.savedUser = host, user
	if p.rememberFailed || password != " secret 密码 " {
		return errors.New("private provider details")
	}
	return nil
}
func (p *testNetworkProvider) disconnect(drive string) error { p.disconnected = drive; return nil }
func (p *testNetworkProvider) dialog() (bool, error)         { return p.cancel, nil }

func TestExplorerNetworkDriveInventory(t *testing.T) {
	list := explorerNetworkDriveList(1<<2|1<<23, map[string]string{
		"W:": "\\\\NAS\\private$", "X:": "\\\\NAS\\共享", "Y:": "\\\\account@nas\\share", "Z:": "\\\\example.org@SSL\\DavWWWRoot\\docs",
	})
	if len(list.Mapped) != 2 || list.Mapped[0].Drive != "X:" || list.Mapped[0].Path != "X:\\" || list.Mapped[1].Remote != "\\\\example.org@SSL\\DavWWWRoot\\docs" {
		t.Fatalf("unexpected drive mappings: %+v", list)
	}
	if list.Available[0] != "V:" || slices.Contains(list.Available, "C:") || len(list.Available) != 21 {
		t.Fatalf("occupied and remembered letters must be reserved: %v", list.Available)
	}
	raw, err := json.Marshal(explorerWindowsPlaces{explorerNetworkDrives: list})
	if err != nil || !strings.Contains(string(raw), "\"Available\"") || !strings.Contains(string(raw), "\"Remote\"") || strings.Contains(string(raw), "account") {
		t.Fatal("unexpected list response")
	}
}

func TestExplorerNetworkConnectionAndCredentialIsolation(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	req := explorerLocationRequest{Action: "connect", Path: "//NAS/Shared/团队", Username: ".\\test-user", Password: " secret 密码 ", Remember: true}
	p := &testNetworkProvider{}
	result, err := b.explorerNetworkAction(req, p)
	if err != nil || result.Warning != "" || result.Path != "\\\\NAS\\Shared\\团队" || p.connected != "\\\\NAS\\Shared" || p.serverOnly || p.savedHost != "NAS" || p.savedUser != "test-user" || p.user != req.Username {
		t.Fatalf("unexpected share connection: %+v %v", result, err)
	}
	settings, err := os.ReadFile(filepath.Join(b.dataDir, "explorer.json"))
	if err != nil {
		t.Fatal(err)
	}
	response, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	for _, data := range []string{string(settings), string(response)} {
		if strings.Contains(data, "test-user") || strings.Contains(data, "secret") || !strings.Contains(data, "Shared") {
			t.Fatal("only the path should be saved or returned")
		}
	}
	req.Path = "\\\\NAS"
	p = &testNetworkProvider{rememberFailed: true}
	result, err = b.explorerNetworkAction(req, p)
	if err != nil || result.Path != req.Path || !p.serverOnly || p.connected != "\\\\NAS\\IPC$" || result.Warning == "" || strings.Contains(result.Warning, "private") || p.disconnected != "" {
		t.Fatalf("server-only connection or warning: %+v %v", result, err)
	}
	req.Path = "\\\\NAS\\More"
	p = &testNetworkProvider{connectError: errExplorerNetworkOperation}
	if _, err = b.explorerNetworkAction(req, p); err == nil || p.savedHost != "" || p.disconnected != "" {
		t.Fatal("failed connection must not save credentials or cancel another connection")
	}
	prefs, err := b.loadExplorerPreferences()
	if err != nil || !slices.Equal(prefs.NetworkLocations, []string{"\\\\NAS\\Shared\\团队", "\\\\NAS"}) {
		t.Fatal("unexpected bookmarks")
	}
}

func TestExplorerNetworkDrivesAndDialog(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	p := &testNetworkProvider{list: explorerNetworkDriveList(1<<2, map[string]string{"X:": "\\\\NAS\\Docs"})}
	req := explorerLocationRequest{Action: "connect", Path: "\\\\NAS\\Shared\\Team", Drive: "z:"}
	result, err := b.explorerNetworkAction(req, p)
	if err != nil || result.Path != "Z:\\" || p.drive != "Z:" || p.connected != req.Path || p.savedHost != "" {
		t.Fatalf("mapped share: %+v %v", result, err)
	}
	req.Path = "https://example.org:8443/Docs/"
	result, err = b.explorerNetworkAction(req, p)
	if err != nil || result.Path != "Z:\\" || p.connected != "\\\\example.org@SSL@8443\\DavWWWRoot\\Docs" || p.savedHost != "" {
		t.Fatalf("mapped WebDAV share: %+v %v", result, err)
	}
	if prefs, err := b.loadExplorerPreferences(); err != nil || prefs != nil {
		t.Fatal("no settings should be written for a drive mapping")
	}
	req = explorerLocationRequest{Action: "disconnect", Path: "\\\\NAS\\Old", Drive: "X:"}
	if _, err = b.explorerNetworkAction(req, p); !errors.Is(err, errExplorerMappingChanged) || p.disconnected != "" {
		t.Fatal("stale mapping was accepted")
	}
	req.Path = "\\\\NAS\\Docs"
	if _, err = b.explorerNetworkAction(req, p); err != nil || p.disconnected != "X:" {
		t.Fatal("could not disconnect the matching drive")
	}
	p.cancel = true
	if result, err = b.explorerNetworkAction(explorerLocationRequest{Action: "dialog"}, p); err != nil || !result.Cancelled {
		t.Fatal("dialog cancellation was not reported")
	}
}

func TestExplorerNetworkRejectUnsafeOperations(t *testing.T) {
	for _, req := range []explorerLocationRequest{
		{Action: "connect", Path: "\\\\NAS", Drive: "Z:"},
		{Action: "connect", Path: "\\\\NAS\\share", Drive: "C:"},
		{Action: "connect", Path: "\\\\NAS\\share", Drive: "X:"},
		{Action: "connect", Path: "\\\\NAS\\share", Drive: "Z:\\"},
		{Action: "connect", Path: "\\\\NAS\\share", Drive: "ı:"},
		{Action: "connect", Path: "\\\\NAS\\share", Username: "name\x00"},
		{Action: "connect", Path: "\\\\NAS\\share", Password: "secret"},
		{Action: "connect", Path: "\\\\NAS\\share", Remember: true},
		{Action: "connect", Path: "\\\\NAS\\IPC$"},
		{Action: "connect", Path: "\\\\wsl.localhost.\\Ubuntu"},
		{Action: "connect", Path: "\\\\NAS\\share\\..\\docs"},
		{Action: "connect", Path: "\\\\user@NAS\\share"},
		{Action: "connect", Path: "http://example.org/Docs", Drive: "Z:"},
		{Action: "connect", Path: "https://example.org/Docs"},
		{Action: "connect", Path: "https://user:secret@example.org/Docs", Drive: "Z:"},
		{Action: "connect", Path: "https://example.org/Docs", Drive: "Z:", Username: "someone", Password: "secret", Remember: true},
		{Action: "disconnect", Path: "\\\\NAS\\Docs"},
		{Action: "disconnect", Drive: "X:"},
		{Action: "disconnect", Drive: "\\\\NAS\\Docs", Path: "\\\\NAS\\Docs"},
	} {
		p := &testNetworkProvider{list: explorerNetworkDriveList(1<<2, map[string]string{"X:": "\\\\NAS\\Docs"})}
		if _, err := new(fileBrowser).explorerNetworkAction(req, p); err == nil || strings.Contains(err.Error(), "secret") || p.connected != "" || p.disconnected != "" || p.savedHost != "" {
			t.Fatalf("invalid %s was not safely rejected: %v", req.Action, err)
		}
	}
}

func TestExplorerNetworkRequestIsolation(t *testing.T) {
	for _, body := range []string{
		"{\"Action\":\"open-ftp\",\"Path\":\"ftp://example.org\",\"Password\":\"\"}",
		"{\"Action\":\"list\",\"Password\":\"secret\"}",
		"{\"Action\":\"dialog\",\"Username\":\"name\"}",
		"{\"Action\":\"add\",\"Remember\":true}",
		"{\"Action\":\"disconnect\",\"Password\":\"secret\"}",
		"{\"Action\":\"connect\",\"Unknown\":true}",
		"{\"Action\":\"dialog\"}{}",
	} {
		if _, err := readExplorerLocationRequest(strings.NewReader(body)); err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatal("unexpected fields must be rejected safely")
		}
	}
	for _, action := range []string{"connect", "dialog", "disconnect", "open-ftp"} {
		r := httptest.NewRequest(http.MethodPost, "/files/api/windows-locations", strings.NewReader("{\"Action\":\""+action+"\"}"))
		r.Header.Set("X-Hamster-Browser", "1")
		r.RemoteAddr = "192.0.2.1:1234"
		w := httptest.NewRecorder()
		new(fileBrowser).dispatch(w, r, true, "api/windows-locations")
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s was not local-only", action)
		}
	}
}
