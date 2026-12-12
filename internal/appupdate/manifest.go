package appupdate

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"regexp"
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

type Manifest struct {
	Schema   int    `json:"schema"`
	Version  string `json:"version"`
	Platform string `json:"platform"`
	Asset    string `json:"asset"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
}

func ManifestName(version string) string {
	return "hamster-toolbox-" + version + "-windows-update.json"
}

func StableVersion(version string) bool {
	return len(version) <= 64 && versionPattern.MatchString(version)
}

func (m Manifest) Validate() error {
	prefix := "hamster-toolbox-" + m.Version + "-windows-x64-"
	if m.Schema != 1 || m.Platform != Platform || !StableVersion(m.Version) || !strings.HasPrefix(m.Asset, prefix) || !timestampPattern.MatchString(strings.TrimPrefix(m.Asset, prefix)) || m.Size < 1 || m.Size > MaxInstaller || !digestPattern.MatchString(m.SHA256) {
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
