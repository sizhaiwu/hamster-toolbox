package main

import (
	"crypto/hmac"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	qrcode "github.com/skip2/go-qrcode"
)

type workspaceMFA struct {
	Purpose, ID, Secret string
	Recovery            []string
	LastStep            int64
}

type workspaceMFASetup struct {
	ID, AuthVersion string
	At              time.Time
	Value           workspaceMFA
}

func workspaceAuthVersion(c sharingConfig) string {
	if c.WorkspaceMFAEpoch == "" {
		return c.WorkspaceHash
	}
	return c.WorkspaceHash + ":" + c.WorkspaceMFAEpoch
}

func workspacePasswordOK(c sharingConfig, password string) bool {
	salt, _ := hex.DecodeString(c.WorkspaceSalt)
	want, _ := hex.DecodeString(c.WorkspaceHash)
	return validateWorkspaceConfig(c) == nil && hmac.Equal(sharePassword(password, salt, 600000), want)
}

func (b *fileBrowser) encodeWorkspaceMFA(value workspaceMFA) (string, error) {
	value.Purpose = "hamster-workspace-mfa-v1"
	plain, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	defer clear(plain)
	sealed, err := (&serverManager{dir: b.dataDir}).crypt(plain, true)
	return base64.StdEncoding.EncodeToString(sealed), err
}

func (b *fileBrowser) decodeWorkspaceMFA(c sharingConfig) (workspaceMFA, error) {
	var value workspaceMFA
	sealed, err := base64.StdEncoding.DecodeString(c.WorkspaceMFA)
	if err != nil || len(sealed) > 8192 {
		return value, errors.New("两步验证配置无效，请在服务端本机检查")
	}
	plain, err := (&serverManager{dir: b.dataDir}).crypt(sealed, false)
	if err != nil {
		return value, errors.New("无法解密两步验证配置，请在服务端本机检查系统账户及数据目录")
	}
	defer clear(plain)
	if json.Unmarshal(plain, &value) != nil || value.Purpose != "hamster-workspace-mfa-v1" || value.ID == "" || len(value.Secret) != 32 || len(value.Recovery) > 8 {
		return value, errors.New("两步验证配置损坏，请在服务端本机检查")
	}
	if _, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(value.Secret); err != nil {
		return value, errors.New("两步验证密钥无效")
	}
	return value, nil
}

func verifyWorkspaceMFA(value *workspaceMFA, code string, now time.Time) bool {
	code = strings.TrimSpace(code)
	for _, delta := range []int64{0, -1, 1} {
		step := now.Unix()/30 + delta
		if step > value.LastStep && len(code) == 6 && hmac.Equal([]byte(code), []byte(notesTOTP(value.Secret, step))) {
			value.LastStep = step
			return true
		}
	}
	want := recoveryHash(value.ID, code)
	for i, stored := range value.Recovery {
		if hmac.Equal([]byte(stored), []byte(want)) {
			value.Recovery = append(value.Recovery[:i], value.Recovery[i+1:]...)
			return true
		}
	}
	return false
}

// Callers hold configuration. Commit consumption before issuing any session;
// failures leave the in-memory and on-disk authentication state unchanged.
func (b *fileBrowser) persistWorkspaceSecurity(next sharingConfig) error {
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	if err = os.MkdirAll(b.dataDir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(b.dataDir, ".sharing-security-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(f.Name(), filepath.Join(b.dataDir, "sharing.json"))
	}
	if err != nil {
		return err
	}
	b.mu.Lock()
	b.config = next
	b.mu.Unlock()
	return nil
}

// Only the loopback management API exposes enrollment and physical-owner reset.
// The remote adapter rejects this route before it can substitute a local token.
func (s *server) workspaceSecurityAPI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if serverOwner(r.Context().Value(serverOwnerKey{})) != "local" || !workspaceSameOrigin(r) {
		http.Error(w, "两步验证只能在服务端电脑本机设置", http.StatusForbidden)
		return
	}
	b := s.browser
	if b == nil {
		fail(w, errors.New("共享服务尚未就绪"))
		return
	}
	var req struct {
		Action, Password, Code, SetupID, Confirm string
		RecoverySaved                            bool
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil || len(req.Password) > 512 || len(req.Code) > 128 || len(req.SetupID) > 128 {
		fail(w, errors.New("验证请求无效"))
		return
	}
	b.configuration.Lock()
	defer b.configuration.Unlock()
	b.mu.Lock()
	cfg := b.config
	b.mu.Unlock()
	if req.Action == "status" {
		result := map[string]any{"Enabled": cfg.WorkspaceMFA != ""}
		if cfg.WorkspaceMFA != "" {
			value, err := b.decodeWorkspaceMFA(cfg)
			if err != nil {
				result["Error"] = err.Error()
			} else {
				result["RecoveryRemaining"] = len(value.Recovery)
			}
		}
		send(w, result)
		return
	}
	if req.Action == "cancel" {
		if b.workspaceMFASetup != nil && b.workspaceMFASetup.ID == req.SetupID {
			b.workspaceMFASetup = nil
		}
		send(w, map[string]bool{"OK": true})
		return
	}
	now := time.Now()
	if now.Sub(b.workspaceMFALimit.Start) > time.Minute {
		b.workspaceMFALimit = loginWindow{Start: now}
	}
	b.workspaceMFALimit.Count++
	if b.workspaceMFALimit.Count > 10 {
		http.Error(w, "验证过于频繁，请一分钟后重试", http.StatusTooManyRequests)
		return
	}
	switch req.Action {
	case "start":
		if !workspacePasswordOK(cfg, req.Password) {
			fail(w, errors.New("请先保存管理员口令，再输入当前管理员口令验证"))
			return
		}
		if cfg.WorkspaceMFA != "" {
			fail(w, errors.New("两步验证已开启；更换验证器请先从本机关闭，再重新绑定"))
			return
		}
		value := workspaceMFA{ID: randomID(), Secret: base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(notesRandom(20)), LastStep: -1}
		codes := notesPayload{ID: value.ID}
		recovery := notesRecovery(&codes)
		value.Recovery = codes.Recovery
		uri := "otpauth://totp/" + url.PathEscape("Hamster Toolbox:Remote Administrator") + "?secret=" + value.Secret + "&issuer=Hamster%20Toolbox&algorithm=SHA1&digits=6&period=30"
		png, err := qrcode.Encode(uri, qrcode.Medium, 256)
		if err != nil {
			fail(w, errors.New("无法生成验证器二维码"))
			return
		}
		setup := &workspaceMFASetup{ID: randomID(), AuthVersion: workspaceAuthVersion(cfg), At: now, Value: value}
		b.workspaceMFASetup = setup
		send(w, map[string]any{"SetupID": setup.ID, "Secret": value.Secret, "QR": png, "RecoveryCodes": recovery})
	case "enable":
		setup := b.workspaceMFASetup
		if cfg.WorkspaceMFA != "" || setup == nil || setup.ID != req.SetupID || now.Sub(setup.At) > 5*time.Minute || setup.AuthVersion != workspaceAuthVersion(cfg) {
			fail(w, errors.New("绑定已过期或管理员设置已变化，请重新绑定"))
			return
		}
		if !req.RecoverySaved {
			fail(w, errors.New("请先保存恢复码并勾选确认"))
			return
		}
		value := setup.Value
		value.Recovery = append([]string{}, value.Recovery...)
		// Enrollment requires an actual authenticator code, never a recovery code.
		if len(strings.TrimSpace(req.Code)) != 6 || !verifyWorkspaceMFA(&value, req.Code, now) || value.LastStep < 0 {
			fail(w, errors.New("动态码不正确，请确认手机时间后重试"))
			return
		}
		sealed, err := b.encodeWorkspaceMFA(value)
		if err != nil {
			fail(w, err)
			return
		}
		cfg.WorkspaceMFA, cfg.WorkspaceMFAEpoch = sealed, randomID()
		if err := b.persistWorkspaceSecurity(cfg); err != nil {
			fail(w, err)
			return
		}
		b.workspaceMFASetup = nil
		if b.workspace != nil {
			b.workspace.revokeAll()
		}
		send(w, map[string]any{"Enabled": true, "RecoveryRemaining": len(value.Recovery)})
	case "disable":
		if req.Confirm != "关闭两步验证" || !workspacePasswordOK(cfg, req.Password) {
			fail(w, errors.New("请输入当前管理员口令，并确认关闭两步验证"))
			return
		}
		cfg.WorkspaceMFA, cfg.WorkspaceMFAEpoch = "", randomID()
		if err := b.persistWorkspaceSecurity(cfg); err != nil {
			fail(w, err)
			return
		}
		b.workspaceMFASetup = nil
		if b.workspace != nil {
			b.workspace.revokeAll()
		}
		send(w, map[string]bool{"Enabled": false})
	default:
		fail(w, errors.New("未知安全设置操作"))
	}
}
