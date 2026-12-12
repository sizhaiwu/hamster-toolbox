package main

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestExplorerNetworkPath(t *testing.T) {
	for input, want := range map[string]string{
		"\\\\NAS":                          "\\\\NAS",
		"//192.168.1.5/团队 文件/":             "\\\\192.168.1.5\\团队 文件",
		"\\\\my-nas.home\\public\\reports": "\\\\my-nas.home\\public\\reports",
	} {
		got, _, err := explorerNetworkPath(input)
		if err != nil || got != want {
			t.Errorf("normalize %q = %q, %v; want %q", input, got, err, want)
		}
	}
	for _, input := range []string{
		"C:\\files", "\\\\?\\UNC\\nas\\pub", "\\\\.\\pipe\\private", "\\\\nas\\C$",
		"\\\\user@nas\\share", "\\\\nas\\share\\..\\outside", "\\\\nas\\share\n",
		"\\\\nas\\share:stream", "\\\\wsl.localhost\\Ubuntu",
	} {
		if _, _, err := explorerNetworkPath(input); err == nil {
			t.Errorf("accepted %q", input)
		}
	}
}

func TestExplorerNetworkLocationsPersistenceAndIsolation(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	if w := explorerSettingsRequest(b, "preferences", map[string]int{"tileSize": 210}, true); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	for _, target := range []string{"\\\\NAS", "\\\\nas\\", "\\\\NAS\\Docs"} {
		if _, err = b.updateExplorerNetworkLocations("add", target); err != nil {
			t.Fatal(err)
		}
	}
	restarted, err := newFileBrowser(b.dataDir, "new-owner")
	if err != nil {
		t.Fatal(err)
	}
	p, err := restarted.loadExplorerPreferences()
	if err != nil || p == nil || p.TileSize != 210 || !slices.Equal(p.NetworkLocations, []string{"\\\\NAS", "\\\\NAS\\Docs"}) {
		t.Fatalf("saved settings = %#v, %v", p, err)
	}
	if got, err := restarted.updateExplorerNetworkLocations("remove", "\\\\NAS"); err != nil || !slices.Equal(got, []string{"\\\\NAS\\Docs"}) {
		t.Fatalf("removed bookmark: %v, %v", got, err)
	}
	for _, route := range []string{"boot", "preferences"} {
		w := explorerSettingsRequest(b, route, map[string]int{"tileSize": 230}, true)
		if w.Code != 200 || strings.Contains(w.Body.String(), "networkLocations") {
			t.Fatalf("network bookmarks exposed by %s: %d", route, w.Code)
		}
	}
	for _, tc := range []struct {
		address, owner string
		local          bool
		status         int
	}{
		{"127.0.0.1:1234", "", false, 404},
		{"127.0.0.1:1234", "remote-admin", true, 404},
		{"192.0.2.1:1234", "", true, 404},
		{"127.0.0.1:1234", "", true, 200},
	} {
		r := httptest.NewRequest(http.MethodPost, "/files/api/windows-locations", bytes.NewBufferString("{\"Action\":\"list\"}"))
		r.RemoteAddr = tc.address
		r.Header.Set("X-Hamster-Browser", "1")
		if tc.owner != "" {
			r = r.WithContext(context.WithValue(r.Context(), serverOwnerKey{}, tc.owner))
		}
		w := httptest.NewRecorder()
		b.dispatch(w, r, tc.local, "api/windows-locations")
		want := tc.status
		if runtime.GOOS != "windows" {
			want = http.StatusNotFound
		}
		if w.Code != want {
			t.Fatalf("%+v: status %d, want %d", tc, w.Code, want)
		}
	}
}
