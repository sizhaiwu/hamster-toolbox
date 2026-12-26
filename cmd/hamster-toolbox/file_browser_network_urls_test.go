package main

import (
	"strings"
	"testing"
)

func TestExplorerWebDAVPath(t *testing.T) {
	for input, want := range map[string]string{
		"https://storage.example.com/":                  "\\\\storage.example.com@SSL\\DavWWWRoot",
		"https://storage.example.com:443/team%20files/": "\\\\storage.example.com@SSL\\DavWWWRoot\\team files",
		"https://nas:8443/dav/工作/":                      "\\\\nas@SSL@8443\\DavWWWRoot\\dav\\工作",
	} {
		for _, value := range []string{input, want} {
			remote, err := explorerWebDAVPath(value)
			if err != nil || remote != want {
				t.Errorf("DAV address %q: %q %v", value, remote, err)
			}
		}
	}
	for _, bad := range []string{"http://nas/team", "https://name:secret@nas/data", "https://server:0", "https://server:65536", "https://nas/%2e%2e/secret", "https://server/share%2F..", "https://nas/a%5cb", "https://nas:8080/?pass=secret", "https://nas/#fragment", "\\\\nas@SSL\\share", "https://nas/dav//a", "file:///c:/Windows"} {
		if _, err := explorerWebDAVPath(bad); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("unsafe WebDAV address: %v", err)
		}
	}
}

func TestExplorerNetworkMappingComparison(t *testing.T) {
	if !sameExplorerMappedTarget("\\\\NAS\\Team\\Docs", "\\\\nas\\TEAM\\Docs") ||
		!sameExplorerMappedTarget("https://NAS:443/Docs", "\\\\nas@SSL\\DavWWWRoot\\Docs") ||
		sameExplorerMappedTarget("https://NAS/Docs", "https://nas/docs") ||
		sameExplorerMappedTarget("\\\\NAS\\Team", "\\\\nas\\Other") ||
		sameExplorerMappedTarget("", "") {
		t.Fatal("drive mapping comparison did not preserve the selected target")
	}
}

func TestExplorerFTPAddress(t *testing.T) {
	old := launchExplorerFTP
	t.Cleanup(func() { launchExplorerFTP = old })
	var opened []string
	launchExplorerFTP = func(value string) error { opened = append(opened, value); return nil }
	for _, value := range []string{"ftp://user:secret@nas/", "sftp://nas", "ftp://nas:90900", "ftp://nas/%00", "ftp://nas/%0d%0a", "ftp://nas/../", "ftp://nas/?pass=secret", "ftp://nas/\\share", "ftp://nas/dir%22test", "C:\\folder"} {
		if err := openExplorerFTP(value); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("unsafe FTP address: %v", err)
		}
	}
	if err := openExplorerFTP("ftp://nas:2121/team files"); err != nil || len(opened) != 1 || opened[0] != "ftp://nas:2121/team%20files/" {
		t.Fatal(opened, err)
	}
}
