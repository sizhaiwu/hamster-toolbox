package main

import (
	"bufio"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/crypto/scrypt"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type sshDialKey struct{}
type sshChallengeKey struct{}

func validateSSHAdvanced(p sshProfile) error {
	if p.ProxyType != "" && p.ProxyType != "http" && p.ProxyType != "socks5" {
		return errors.New("代理类型无效")
	}
	if p.ProxyType != "" {
		if p.ProxyHost == "" || strings.ContainsAny(p.ProxyHost, "/\\ \r\n\x00") || p.ProxyPort < 1 || p.ProxyPort > 65535 {
			return errors.New("请填写有效的代理主机和端口")
		}
	}
	if len(p.ProxyPassword) > 4096 || len(p.ProxyUser) > 255 {
		return errors.New("代理认证信息过长")
	}
	return nil
}

type bufferedSSHConn struct {
	net.Conn
	r        *bufio.Reader
	upstream *ssh.Client
}

func (c *bufferedSSHConn) Read(b []byte) (int, error) {
	if c.r != nil {
		return c.r.Read(b)
	}
	return c.Conn.Read(b)
}
func (c *bufferedSSHConn) Close() error {
	e := c.Conn.Close()
	if c.upstream != nil {
		c.upstream.Close()
	}
	return e
}
func proxySSHDial(ctx context.Context, p sshProfile, address string) (net.Conn, error) {
	c, e := (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(p.ProxyHost, strconv.Itoa(p.ProxyPort)))
	if e != nil {
		return nil, errors.New("无法连接代理")
	}
	ok := false
	defer func() {
		if !ok {
			c.Close()
		}
	}()
	c.SetDeadline(time.Now().Add(20 * time.Second))
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	if p.ProxyType == "http" {
		if strings.ContainsAny(address, "\r\n") {
			return nil, errors.New("目标地址无效")
		}
		req := "CONNECT " + address + " HTTP/1.1\r\nHost: " + address + "\r\n"
		if p.ProxyUser != "" {
			req += "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte(p.ProxyUser+":"+p.ProxyPassword)) + "\r\n"
		}
		if _, e = io.WriteString(c, req+"\r\n"); e != nil {
			return nil, e
		}
		reader := bufio.NewReaderSize(c, 16384)
		res, e := http.ReadResponse(reader, &http.Request{Method: "CONNECT"})
		if e != nil {
			return nil, errors.New("代理响应无效")
		}
		if res.StatusCode != 200 {
			res.Body.Close()
			return nil, errors.New("HTTP 代理拒绝连接，请检查认证和权限")
		}
		c.SetDeadline(time.Time{})
		ok = true
		return &bufferedSSHConn{Conn: c, r: reader}, nil
	}
	methods := []byte{5, 1, 0}
	if p.ProxyUser != "" {
		methods = []byte{5, 2, 0, 2}
	}
	if _, e = c.Write(methods); e != nil {
		return nil, e
	}
	reply := make([]byte, 2)
	if _, e = io.ReadFull(c, reply); e != nil || reply[0] != 5 {
		return nil, errors.New("SOCKS5 响应无效")
	}
	if reply[1] == 2 {
		if len(p.ProxyUser) > 255 || len(p.ProxyPassword) > 255 {
			return nil, errors.New("SOCKS5 认证信息过长")
		}
		auth := append([]byte{1, byte(len(p.ProxyUser))}, []byte(p.ProxyUser)...)
		auth = append(auth, byte(len(p.ProxyPassword)))
		auth = append(auth, []byte(p.ProxyPassword)...)
		c.Write(auth)
		if _, e = io.ReadFull(c, reply); e != nil || reply[1] != 0 {
			return nil, errors.New("SOCKS5 认证失败")
		}
	} else if reply[1] != 0 {
		return nil, errors.New("SOCKS5 不支持此认证方式")
	}
	host, port, e := net.SplitHostPort(address)
	if e != nil || len(host) > 255 {
		return nil, errors.New("目标地址无效")
	}
	n, _ := strconv.Atoi(port)
	packet := append([]byte{5, 1, 0, 3, byte(len(host))}, []byte(host)...)
	packet = append(packet, byte(n>>8), byte(n))
	c.Write(packet)
	head := make([]byte, 4)
	if _, e = io.ReadFull(c, head); e != nil || head[1] != 0 {
		return nil, errors.New("SOCKS5 拒绝目标连接")
	}
	length := 0
	switch head[3] {
	case 1:
		length = 4
	case 4:
		length = 16
	case 3:
		one := []byte{0}
		if _, e = io.ReadFull(c, one); e != nil {
			return nil, e
		}
		length = int(one[0])
	default:
		return nil, errors.New("SOCKS5 地址无效")
	}
	if _, e = io.CopyN(io.Discard, c, int64(length+2)); e != nil {
		return nil, e
	}
	ok = true
	c.SetDeadline(time.Time{})
	return c, nil
}
func (m *serverManager) dialProfile(ctx context.Context, p sshProfile, probe bool, seen map[string]bool) (*ssh.Client, string, error) {
	if seen == nil {
		seen = map[string]bool{}
	}
	if len(seen) > 8 || p.ID != "" && seen[p.ID] {
		return nil, "", errors.New("跳板机存在循环或超过 8 层")
	}
	if p.ID != "" {
		seen[p.ID] = true
	}
	base := context.WithValue(ctx, sshDialKey{}, (func(context.Context, string) (net.Conn, error))(nil))
	if p.JumpID != "" {
		jump, e := m.profile(p.JumpID)
		if e != nil {
			return nil, "", errors.New("跳板机配置不存在")
		}
		client, _, e := m.dialProfile(ctx, jump, false, seen)
		if e != nil {
			return nil, "", fmt.Errorf("跳板机连接失败：%w", e)
		}
		used := false
		defer func() {
			if !used {
				client.Close()
			}
		}()
		dial := func(ctx context.Context, address string) (net.Conn, error) {
			c, e := client.DialContext(ctx, "tcp", address)
			if e != nil {
				return nil, e
			}
			used = true
			return &bufferedSSHConn{Conn: c, upstream: client}, nil
		}
		base = context.WithValue(base, sshDialKey{}, dial)
	} else if p.ProxyType != "" {
		base = context.WithValue(base, sshDialKey{}, func(ctx context.Context, address string) (net.Conn, error) { return proxySSHDial(ctx, p, address) })
	}
	return sshDial(base, p, probe)
}

type sshAuthPrompt struct {
	ID, Title, Instruction string
	Questions              []string
	Echo                   []bool
}
type sshConnectJob struct {
	mu      sync.Mutex
	owner   string
	cancel  context.CancelFunc
	prompt  *sshAuthPrompt
	answers chan []string
	done    bool
	result  *sshSessionInfo
	err     string
}

func (m *serverManager) startJob(owner string, p sshProfile, cols, rows int, probe bool) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	j := &sshConnectJob{owner: owner, cancel: cancel, answers: make(chan []string, 1)}
	id := randomID()
	m.mu.Lock()
	if m.jobs == nil {
		m.jobs = map[string]*sshConnectJob{}
	}
	if len(m.jobs) >= 64 {
		m.mu.Unlock()
		cancel()
		return ""
	}
	m.jobs[id] = j
	m.mu.Unlock()
	challenge := ssh.KeyboardInteractiveChallenge(func(user, instruction string, questions []string, echo []bool) ([]string, error) {
		if len(questions) > 16 {
			return nil, errors.New("验证问题过多")
		}
		for _, q := range questions {
			if len(q) > 4096 {
				return nil, errors.New("验证问题过长")
			}
		}
		j.mu.Lock()
		j.prompt = &sshAuthPrompt{ID: randomID(), Title: user, Instruction: instruction, Questions: questions, Echo: echo}
		j.mu.Unlock()
		select {
		case values := <-j.answers:
			j.mu.Lock()
			j.prompt = nil
			j.mu.Unlock()
			return values, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})
	go func() {
		defer cancel()
		jobCtx := context.WithValue(ctx, sshChallengeKey{}, challenge)
		var info sshSessionInfo
		var e error
		if probe {
			_, info.Fingerprint, e = m.dialProfile(jobCtx, p, true, nil)
		} else {
			var terminal *sshTerminal
			terminal, e = m.connect(jobCtx, owner, p, cols, rows)
			if e == nil {
				info = terminal.info()
				info.StreamURL = m.socketTicket(terminal)
			}
		}
		j.mu.Lock()
		j.done = true
		j.prompt = nil
		if e != nil {
			j.err = e.Error()
		} else {
			j.result = &info
		}

		j.mu.Unlock()
		time.AfterFunc(time.Minute, func() { m.mu.Lock(); delete(m.jobs, id); m.mu.Unlock() })
	}()
	return id
}
func portableSSH(data []byte, password string, encrypt bool) ([]byte, error) {
	if len(password) < 1 || len(password) > 4096 {
		return nil, errors.New("请输入备份密码")
	}
	prefix := []byte("HAMSTER-SSH-1\n")
	salt := make([]byte, 16)
	if encrypt {
		rand.Read(salt)
	} else {
		if len(data) < len(prefix)+16+12 || !strings.HasPrefix(string(data), string(prefix)) {
			return nil, errors.New("备份格式无效")
		}
		salt = data[len(prefix) : len(prefix)+16]
	}
	key, e := scrypt.Key([]byte(password), salt, 16384, 8, 1, 32)
	if e != nil {
		return nil, e
	}
	defer clear(key)
	block, _ := aes.NewCipher(key)
	g, _ := cipher.NewGCM(block)
	if encrypt {
		nonce := make([]byte, g.NonceSize())
		rand.Read(nonce)
		return append(append(append(prefix, salt...), nonce...), g.Seal(nil, nonce, data, prefix)...), nil
	}
	offset := len(prefix) + 16
	return g.Open(nil, data[offset:offset+g.NonceSize()], data[offset+g.NonceSize():], prefix)
}
func (m *serverManager) advancedAPI(w http.ResponseWriter, r *http.Request, owner string, q sshRequest) bool {
	switch q.Action {
	case "connect-start", "probe-start":
		p, e := m.profile(q.ID)
		if q.Action == "probe-start" {
			p = q.Profile
			e = validateSSHProfile(&p)
		}
		if e != nil {
			fail(w, e)
			return true
		}
		if q.Profile.ProxyPassword != "" {
			p.ProxyPassword = q.Profile.ProxyPassword
		}
		if q.Profile.Password != "" {
			p.Password = q.Profile.Password
		}
		if q.Profile.PrivateKey != "" {
			p.PrivateKey = q.Profile.PrivateKey
			p.Passphrase = q.Profile.Passphrase
		}
		id := m.startJob(owner, p, q.Cols, q.Rows, q.Action == "probe-start")
		if id == "" {
			fail(w, errors.New("正在验证的连接过多"))
		} else {
			send(w, map[string]string{"Job": id})
		}
		return true
	case "connect-status", "connect-answer", "connect-cancel":
		m.mu.Lock()
		j := m.jobs[q.ID]
		m.mu.Unlock()
		if j == nil || j.owner != owner {
			http.Error(w, "验证请求已失效", 403)
			return true
		}
		j.mu.Lock()
		defer j.mu.Unlock()
		if q.Action == "connect-cancel" {
			j.cancel()
			send(w, map[string]bool{"OK": true})
			return true
		}
		if q.Action == "connect-answer" {
			if j.prompt == nil || j.prompt.ID != q.Version || len(q.Values) != len(j.prompt.Questions) {
				fail(w, errors.New("验证问题已改变"))
				return true
			}
			select {
			case j.answers <- q.Values:
				j.prompt = nil
			default:
			}
			send(w, map[string]bool{"OK": true})
			return true
		}
		send(w, map[string]any{"Done": j.done, "Prompt": j.prompt, "Result": j.result, "Error": j.err})
		return true
	case "export-config":
		m.mu.Lock()
		store := m.store
		m.mu.Unlock()
		store.Profiles = append([]sshProfile(nil), store.Profiles...)
		if !q.IncludeSecrets {
			for i, p := range store.Profiles {
				store.Profiles[i] = publicProfile(p)
			}
		}
		b, e := json.Marshal(store)
		if q.IncludeSecrets && e == nil {
			b, e = portableSSH(b, q.Text, true)
		}
		if e != nil {
			fail(w, e)
		} else {
			send(w, map[string]any{"Data": b, "Encrypted": q.IncludeSecrets})
		}
		return true
	case "import-config":
		data := q.Binary
		if strings.HasPrefix(string(data), "HAMSTER-SSH-1\n") {
			var e error
			data, e = portableSSH(data, q.Text, false)
			if e != nil {
				fail(w, errors.New("备份密码不正确或文件损坏"))
				return true
			}
		}
		var store sshStore
		if len(data) > 16*1024*1024 || json.Unmarshal(data, &store) != nil || store.Version != 1 || len(store.Profiles) > 2000 || len(store.Commands) > 200 {
			fail(w, errors.New("配置格式无效或过大"))
			return true
		}
		ids := map[string]string{}
		for _, p := range store.Profiles {
			if p.ID == "" || ids[p.ID] != "" {
				fail(w, errors.New("配置包含重复或空 ID"))
				return true
			}
			ids[p.ID] = randomID()
		}
		for i := range store.Profiles {
			p := &store.Profiles[i]
			if e := validateSSHProfile(p); e != nil {
				fail(w, e)
				return true
			}
			p.ID = ids[p.ID]
			if p.JumpID != "" {
				mapped := ids[p.JumpID]
				if mapped == "" {
					fail(w, errors.New("备份缺少引用的跳板机"))
					return true
				}
				p.JumpID = mapped
			}
		}
		for _, c := range store.Commands {
			if len(c.Text) > 16384 || len(c.Name) > 200 {
				fail(w, errors.New("常用命令过长"))
				return true
			}
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		next := m.store
		next.Profiles = append(append([]sshProfile{}, next.Profiles...), store.Profiles...)
		next.Commands = append(append([]sshCommand{}, next.Commands...), store.Commands...)
		if len(next.Profiles) > 2000 || len(next.Commands) > 200 {
			fail(w, errors.New("合并后的配置数量超过限制"))
			return true
		}
		if e := m.persist(next); e != nil {
			fail(w, e)
		} else {
			send(w, map[string]int{"Imported": len(store.Profiles)})
		}
		return true
	case "forward-list", "forward-add", "forward-delete", "logging":
		t, e := m.terminal(q.ID, owner)
		if e != nil {
			fail(w, e)
			return true
		}
		if q.Action == "logging" {
			t.mu.Lock()
			if t.log != nil {
				t.log.close()
				t.log = nil
			}
			if q.Enabled {
				t.log, e = newSSHAutoLog(m.dir, t.id)
			}
			t.mu.Unlock()
			if e != nil {
				fail(w, e)
			} else {
				send(w, map[string]bool{"Enabled": q.Enabled})
			}
			return true
		}
		if t.client == nil {
			fail(w, errors.New("端口转发仅用于 SSH 连接"))
			return true
		}
		if q.Action == "forward-add" {
			f, e := t.addForward(q.Forward)
			if e != nil {
				fail(w, e)
			} else {
				send(w, f)
			}
			return true
		}
		t.mu.Lock()
		defer t.mu.Unlock()
		if q.Action == "forward-delete" {
			if f := t.forwards[q.Name]; f != nil {
				f.close()
				delete(t.forwards, q.Name)
			}
		}
		items := []sshForwardSpec{}
		for _, f := range t.forwards {
			items = append(items, f.spec)
		}
		send(w, items)
		return true
	}
	return false
}

type sshAutoLog struct {
	file *os.File
	path string
	size int64
	err  string
}

func newSSHAutoLog(dir, id string) (*sshAutoLog, error) {
	dir = filepath.Join(dir, "ssh-logs")
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	p := filepath.Join(dir, id+".log")
	f, e := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if e != nil {
		return nil, e
	}
	info, e := f.Stat()
	if e != nil {
		f.Close()
		return nil, e
	}
	return &sshAutoLog{file: f, path: p, size: info.Size()}, nil
}
func (l *sshAutoLog) close() {
	if l.file != nil {
		l.file.Close()
		l.file = nil
	}
}
func (l *sshAutoLog) write(b []byte) {
	if l.file == nil {
		return
	}
	if l.size+int64(len(b)) > 10*1024*1024 {
		l.close()
		os.Remove(l.path + ".3")
		for i := 2; i >= 1; i-- {
			os.Rename(l.path+"."+strconv.Itoa(i), l.path+"."+strconv.Itoa(i+1))
		}
		if e := os.Rename(l.path, l.path+".1"); e != nil {
			l.err = "日志轮换失败，已停止记录"
			return
		}
		var e error
		l.file, e = os.OpenFile(l.path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
		l.size = 0
		if e != nil {
			l.err = "日志文件无法写入"
			return
		}
	}
	n, e := l.file.Write(b)
	l.size += int64(n)
	if e != nil {
		l.err = "日志写入失败"
		l.close()
	}
}
