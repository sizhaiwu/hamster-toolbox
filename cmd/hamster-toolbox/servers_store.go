package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type sshProfile struct {
	JumpID, ProxyType, ProxyHost, ProxyUser, ProxyPassword    string `json:",omitempty"`
	ProxyPort                                                 int
	Interactive                                               bool
	HasProxySecret                                            bool `json:",omitempty"`
	ID, Name, Group, Host, User, Auth, Fingerprint, Directory string
	Port                                                      int
	Password, PrivateKey, Passphrase                          string `json:",omitempty"`
	HasSecret                                                 bool   `json:",omitempty"`
}
type sshCommand struct{ ID, Name, Text string }
type sshStore struct {
	Version  int
	Profiles []sshProfile
	Commands []sshCommand
}
type serverManager struct {
	mu        sync.Mutex
	dir       string
	store     sshStore
	loadErr   error
	sessions  map[string]*sshTerminal
	fileLocks map[string]*sshFileLock
	tickets   map[string]sshDownloadTicket
	pending   chan struct{}
	jobs      map[string]*sshConnectJob
	closed    bool
}
type serverOwnerKey struct{}

func serverOwner(rOwner any) string {
	if s, ok := rOwner.(string); ok && s != "" {
		return s
	}
	return "local"
}
func (s *server) serverManager() *serverManager {
	s.serversMu.Lock()
	defer s.serversMu.Unlock()
	if s.servers == nil {
		s.servers = newServerManager(s.dataDir)
	}
	return s.servers
}
func (s *server) closeServers() {
	s.closeDocker("")
	s.serversMu.Lock()
	m := s.servers
	s.serversMu.Unlock()
	if m != nil {
		m.closeOwner("")
	}
}
func newServerManager(dir string) *serverManager {
	m := &serverManager{dir: dir, sessions: map[string]*sshTerminal{}, tickets: map[string]sshDownloadTicket{}, pending: make(chan struct{}, 8), store: sshStore{Version: 1, Profiles: []sshProfile{}, Commands: []sshCommand{}}}
	b, e := os.ReadFile(filepath.Join(dir, "servers.dat"))
	if os.IsNotExist(e) {
		return m
	}
	if e == nil {
		var plain []byte
		plain, e = m.crypt(b, false)
		if e == nil {
			e = json.Unmarshal(plain, &m.store)
			clear(plain)
			if m.store.Version != 1 {
				e = errors.New("不支持的服务器配置版本")
			}
		}
	}
	if e != nil {
		m.loadErr = errors.New("无法解密或读取服务器配置，原文件已保留；请检查数据目录和系统账户")
	}
	return m
}

// Windows uses the existing account-bound DPAPI provider. Other platforms use
// an installation key restricted to the account; the complete data directory
// must be protected just like an SSH key directory.
func (m *serverManager) crypt(b []byte, encrypt bool) ([]byte, error) {
	if runtime.GOOS == "windows" {
		if !encrypt {
			if !bytes.HasPrefix(b, []byte("HTSSH1W")) {
				return nil, errors.New("服务器数据格式不匹配")
			}
			b = b[7:]
		}
		out, e := passwordCrypt(b, encrypt)
		if encrypt && e == nil {
			out = append([]byte("HTSSH1W"), out...)
		}
		return out, e
	}
	keyPath := filepath.Join(m.dir, "servers.key")
	key, e := os.ReadFile(keyPath)
	if os.IsNotExist(e) && encrypt {
		key = make([]byte, 32)
		if _, e = rand.Read(key); e != nil {
			return nil, e
		}
		var f *os.File
		f, e = os.OpenFile(keyPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e == nil {
			_, e = f.Write(key)
			ce := f.Close()
			if e == nil {
				e = ce
			}
		} else if os.IsExist(e) {
			clear(key)
			key, e = os.ReadFile(keyPath)
		}
	}
	if e != nil || len(key) != 32 {
		return nil, errors.New("无法读取服务器加密密钥，请保留 servers.key")
	}
	defer clear(key)
	block, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	g, e := cipher.NewGCM(block)
	if e != nil {
		return nil, e
	}
	prefix := []byte("HTSSH1A")
	if encrypt {
		nonce := make([]byte, g.NonceSize())
		if _, e = rand.Read(nonce); e != nil {
			return nil, e
		}
		return append(append(prefix, nonce...), g.Seal(nil, nonce, b, prefix)...), nil
	}
	if !bytes.HasPrefix(b, prefix) || len(b) < len(prefix)+g.NonceSize() {
		return nil, errors.New("服务器数据格式不匹配")
	}
	nonce := b[len(prefix) : len(prefix)+g.NonceSize()]
	return g.Open(nil, nonce, b[len(prefix)+g.NonceSize():], prefix)
}
func (m *serverManager) persist(next sshStore) error {
	if m.loadErr != nil {
		return m.loadErr
	}
	if e := os.MkdirAll(m.dir, 0700); e != nil {
		return e
	}
	plain, e := json.Marshal(next)
	if e != nil {
		return e
	}
	defer clear(plain)
	if len(plain) > 16*1024*1024 {
		return errors.New("服务器配置超过 16 MB，请减少保存的私钥或常用命令")
	}
	b, e := m.crypt(plain, true)
	if e != nil {
		return e
	}
	f, e := os.CreateTemp(m.dir, ".servers-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if e = f.Chmod(0600); e == nil {
		_, e = f.Write(b)
	}
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		return e
	}
	if e = os.Rename(f.Name(), filepath.Join(m.dir, "servers.dat")); e != nil {
		return e
	}
	m.store = next
	return nil
}
func publicProfile(p sshProfile) sshProfile {
	p.HasProxySecret = p.ProxyPassword != ""
	p.ProxyPassword = ""
	p.HasSecret = p.Password != "" || p.PrivateKey != ""
	p.Password = ""
	p.PrivateKey = ""
	p.Passphrase = ""
	return p
}
func validateSSHProfile(p *sshProfile) error {
	p.Name = strings.TrimSpace(p.Name)
	p.Host = strings.TrimSpace(strings.Trim(p.Host, "[]"))
	p.User = strings.TrimSpace(p.User)
	p.Group = strings.TrimSpace(p.Group)
	if p.Name == "" || len(p.Name) > 200 || len(p.Group) > 100 || p.User == "" || len(p.User) > 128 || strings.ContainsAny(p.User, "\x00\r\n") {
		return errors.New("请填写名称和 SSH 用户名")
	}
	if p.Host == "" || len(p.Host) > 253 || strings.ContainsAny(p.Host, "/\\@ \t\r\n\x00") || (strings.Contains(p.Host, ":") && net.ParseIP(p.Host) == nil) {
		return errors.New("主机只填写 IP 或域名，不包含协议和端口")
	}
	if p.Port == 0 {
		p.Port = 22
	}
	if p.Port < 1 || p.Port > 65535 {
		return errors.New("端口需为 1～65535")
	}
	if p.Auth != "password" && p.Auth != "key" && p.Auth != "interactive" {
		return errors.New("请选择密码或私钥登录")
	}
	if len(p.Password) > 16384 || len(p.PrivateKey) > 128*1024 || len(p.Passphrase) > 16384 || len(p.Directory) > 4096 {
		return errors.New("登录信息或目录过长")
	}
	if p.Fingerprint != "" && (!strings.HasPrefix(p.Fingerprint, "SHA256:") || len(p.Fingerprint) > 100) {
		return errors.New("服务器指纹格式无效")
	}
	if p.Auth == "password" {
		p.PrivateKey = ""
		p.Passphrase = ""
	} else {
		p.Password = ""
	}
	if e := validateSSHAdvanced(*p); e != nil {
		return e
	}
	p.HasSecret = false
	return nil
}
func (m *serverManager) profile(id string) (sshProfile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.loadErr != nil {
		return sshProfile{}, m.loadErr
	}
	for _, p := range m.store.Profiles {
		if p.ID == id {
			return p, nil
		}
	}
	return sshProfile{}, errors.New("服务器已不存在，请刷新列表")
}
func (m *serverManager) saveProfile(p sshProfile, clearSecret bool) (sshProfile, error) {
	if e := validateSSHProfile(&p); e != nil {
		return p, e
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.store
	next.Profiles = append([]sshProfile{}, next.Profiles...)
	at := -1
	for i, old := range next.Profiles {
		if old.ID == p.ID {
			at = i
			if !clearSecret && p.ProxyPassword == "" {
				p.ProxyPassword = old.ProxyPassword
			}
			if !clearSecret && old.Auth == p.Auth {
				if p.Password == "" {
					p.Password = old.Password
				}
				if p.PrivateKey == "" {
					p.PrivateKey = old.PrivateKey
					if p.Passphrase == "" {
						p.Passphrase = old.Passphrase
					}
				}
			}
			break
		}
	}
	if clearSecret {
		p.ProxyPassword = ""
		p.Password = ""
		p.PrivateKey = ""
		p.Passphrase = ""
	}
	if at < 0 {
		if p.ID != "" {
			return p, errors.New("服务器已删除")
		}
		if len(next.Profiles) >= 2000 {
			return p, errors.New("服务器列表已满")
		}
		p.ID = randomID()
		next.Profiles = append(next.Profiles, p)
	} else {
		next.Profiles[at] = p
	}
	if e := m.persist(next); e != nil {
		return p, e
	}
	return publicProfile(p), nil
}
func (m *serverManager) closeOwner(owner string) {
	m.mu.Lock()
	if owner == "" {
		m.closed = true
	}
	var closing []*sshTerminal
	for id, t := range m.sessions {
		if owner == "" || t.owner == owner {
			delete(m.sessions, id)
			closing = append(closing, t)
		}
	}
	for _, job := range m.jobs {
		if owner == "" || job.owner == owner {
			job.cancel()
		}
	}
	for id, t := range m.tickets {
		if owner == "" || t.owner == owner {
			delete(m.tickets, id)
		}
	}
	m.mu.Unlock()
	for _, t := range closing {
		t.close()
	}
}
func sshAddress(p sshProfile) string { return net.JoinHostPort(p.Host, fmt.Sprint(p.Port)) }

type sshDownloadTicket struct {
	owner, id, path string
	expires         time.Time
}
