package main

import (
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var errNetworkURL = errors.New("请填写有效的服务器地址，不要在地址中包含账号、密码或查询参数")

// Only host, port and directory names belong in a network location. Validate
// decoded components before translating a URL to a Windows path or Shell URL.
func parseExplorerServerURL(value, scheme string) (*url.URL, error) {
	if len(value) > 4096 || strings.ContainsFunc(value, unicode.IsControl) || strings.ContainsAny(value, "?#\\") {
		return nil, errNetworkURL
	}
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u.Scheme != scheme || u.User != nil || !networkHostName.MatchString(u.Hostname()) ||
		strings.HasSuffix(u.Host, ":") || strings.HasSuffix(u.Hostname(), ".") || strings.EqualFold(u.Hostname(), "wsl.localhost") {
		return nil, errNetworkURL
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return nil, errNetworkURL
		}
	}
	if strings.Contains(strings.ToLower(u.EscapedPath()), "%2f") || strings.Contains(u.Path, "//") {
		return nil, errNetworkURL
	}
	for _, part := range strings.Split(strings.Trim(u.Path, "/"), "/") {
		if strings.ContainsFunc(part, unicode.IsControl) || strings.ContainsAny(part, "\\:*?\"<>|") || strings.TrimRight(part, ". ") != part {
			return nil, errNetworkURL
		}
	}
	u.RawPath = ""
	return u, nil
}

var davProviderPath = regexp.MustCompile(`(?i)^\\\\([^@\\]+)@SSL(?:@([0-9]+))?\\DavWWWRoot(?:\\(.*))?$`)

// WebClient uses this UNC representation when reading a mapping back. Do
// not put WebDAV credentials in the SMB credential store for the same host.
func explorerWebDAVPath(value string) (string, error) {
	if parts := davProviderPath.FindStringSubmatch(value); parts != nil {
		host := parts[1]
		if !networkHostName.MatchString(host) {
			return "", errNetworkURL
		}
		if parts[2] != "" {
			host += ":" + parts[2]
		}
		value = (&url.URL{Scheme: "https", Host: host, Path: "/" + strings.ReplaceAll(parts[3], "\\", "/")}).String()
	}
	u, err := parseExplorerServerURL(value, "https")
	if err != nil {
		return "", err
	}
	server := u.Hostname() + "@SSL"
	if port := u.Port(); port != "" && port != "443" {
		server += "@" + port
	}
	remote := "\\\\" + server + "\\DavWWWRoot" + strings.ReplaceAll(strings.TrimSuffix(u.Path, "/"), "/", "\\")
	return remote, nil
}

var launchExplorerFTP = func(string) error { return errors.New("无法打开 Windows 文件资源管理器") }

func openExplorerFTP(value string) error {
	u, err := parseExplorerServerURL(value, "ftp")
	if err != nil {
		return err
	}
	if !strings.HasSuffix(u.Path, "/") {
		u.Path += "/"
	}
	return launchExplorerFTP(u.String())
}
