package appupdate

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
)

const (
	Platform     = "windows/amd64"
	MaxManifest  = 4096
	MaxInstaller = 1 << 30
)

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var timestampPattern = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-setup\.exe$`)
var componentPattern = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-update\.zip$`)
var patchPattern = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-app\.zip$`)
var previewPattern = regexp.MustCompile(`^(.+)-(rc|nightly)\.([1-9][0-9]{0,14})$`)

type Manifest struct {
	Schema   int    `json:"schema"`
	Version  string `json:"version"`
	Platform string `json:"platform"`
	Asset    string `json:"asset"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
	Tools    string `json:"tools,omitempty"`
	Notes    string `json:"notes,omitempty"`
	Runtime  string `json:"runtime,omitempty"`
}

func BundleName(v string) string { return "hamster-toolbox-" + v + "-windows-bundle.json" }
func PatchName(v string) string  { return "hamster-toolbox-" + v + "-windows-app.json" }
func (m Manifest) Revision() string {
	s := strings.TrimPrefix(m.Asset, "hamster-toolbox-"+m.Version+"-windows-x64-")
	if len(s) < 15 {
		return ""
	}
	return s[:15]
}
func Channel(v string) string {
	if StableVersion(v) {
		return "stable"
	}
	if p := previewPattern.FindStringSubmatch(v); p != nil && len(v) <= 64 && StableVersion(p[1]) {
		return p[2]
	}
	return ""
}
func Allowed(channel, v string) bool {
	switch Channel(v) {
	case "stable":
		return true
	case "rc":
		return channel == "rc" || channel == "nightly"
	case "nightly":
		return channel == "nightly"
	}
	return false
}

// Compare only validated release versions. Use decimal strings for unbounded components.
func Compare(a, b string) int {
	left := strings.Split(strings.SplitN(a, "-", 2)[0], ".")
	right := strings.Split(strings.SplitN(b, "-", 2)[0], ".")
	if len(left) != 3 || len(right) != 3 {
		return 0
	}
	for i, x := range left {
		y := right[i]
		if len(x) > len(y) {
			return 1
		}
		if len(x) < len(y) {
			return -1
		}
		if x != y {
			return strings.Compare(x, y)
		}
	}
	rank := map[string]int{"stable": 3, "rc": 2, "nightly": 1}
	if d := rank[Channel(a)] - rank[Channel(b)]; d != 0 {
		return d
	}
	if Channel(a) == "stable" || Channel(a) == "" {
		return 0
	}
	x, _ := strconv.ParseInt(previewPattern.FindStringSubmatch(a)[3], 10, 64)
	y, _ := strconv.ParseInt(previewPattern.FindStringSubmatch(b)[3], 10, 64)
	if x > y {
		return 1
	}
	if x < y {
		return -1
	}
	return 0
}

func ManifestName(version string) string {
	return "hamster-toolbox-" + version + "-windows-update.json"
}

func StableVersion(version string) bool {
	return len(version) <= 64 && versionPattern.MatchString(version)
}

func (m Manifest) Validate() error {
	prefix := "hamster-toolbox-" + m.Version + "-windows-x64-"
	suffix := strings.TrimPrefix(m.Asset, prefix)
	valid := false
	switch m.Schema {
	case 1:
		valid = timestampPattern.MatchString(suffix) && m.Tools == "" && m.Notes == "" && m.Runtime == ""
	case 2:
		valid = componentPattern.MatchString(suffix) && digestPattern.MatchString(m.Tools) && len(m.Notes) <= 2400 && m.Runtime == ""
	case 3:
		valid = patchPattern.MatchString(suffix) && digestPattern.MatchString(m.Tools) && len(m.Notes) <= 2400 && StableVersion(m.Runtime)
	}
	if !valid || m.Platform != Platform || Channel(m.Version) == "" || !strings.HasPrefix(m.Asset, prefix) || m.Size < 1 || m.Size > MaxInstaller || !digestPattern.MatchString(m.SHA256) {
		return errors.New("升级清单中的版本、平台或附件信息无效")
	}
	return nil
}

func PublicKey(encoded string) ed25519.PublicKey {
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil
	}
	return ed25519.PublicKey(key)
}

func Verify(raw, signature []byte, key ed25519.PublicKey) (Manifest, error) {
	var m Manifest
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(signature)))
	if len(raw) > MaxManifest || len(key) != ed25519.PublicKeySize || err != nil || !ed25519.Verify(key, raw, sig) {
		return m, errors.New("升级清单签名校验失败")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&m); err != nil || decoder.Decode(new(any)) != io.EOF {
		return m, errors.New("升级清单格式无效")
	}
	return m, m.Validate()
}
