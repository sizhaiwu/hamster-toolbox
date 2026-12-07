package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// Docker uses its own authenticated transport, never a caller-supplied HTTP URL.
type dockerEngine struct {
	portProbe       func(context.Context, string, string) error
	host            dockerHost
	transport       *http.Transport
	http            *http.Client
	streamHTTP      *http.Client
	streamTransport *http.Transport
	ssh             *ssh.Client
	version         string
	apiVersion      string
	os              string
	arch            string
	endpoint        string
	ops             chan struct{}
}

type dockerAPIError struct {
	Status  int
	Message string
}

func (e *dockerAPIError) Error() string { return e.Message }

func dockerQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'" }
func dockerRemoteCommand(args []string) string {
	parts := []string{"docker"}
	for _, arg := range args {
		parts = append(parts, dockerQuote(arg))
	}
	return strings.Join(parts, " ")
}

func dockerDefaultEndpoint(ctx context.Context) (string, error) {
	// Context inspection honours Docker Desktop's selected Linux/Windows engine.
	if p, err := dockerProgram(); err == nil {
		cmd := exec.CommandContext(ctx, p, "context", "inspect", "--format", "{{json .Endpoints.docker}}")
		prepareDockerCommand(cmd)
		var out dockerLimitedBuffer
		out.limit = 64 * 1024
		cmd.Stdout = &out
		if cmd.Run() == nil {
			var config struct{ Host string }
			if json.Unmarshal(out.Bytes(), &config) == nil && (strings.HasPrefix(config.Host, "unix://") || strings.HasPrefix(config.Host, "npipe://")) {
				return config.Host, nil
			}
			if config.Host != "" {
				return "", errors.New("当前 Docker Context 指向 TCP / TLS 主机，请添加 SSH 主机，或在高级设置中明确填写本机套接字，避免操作到其他主机")
			}
		}
	}
	return dockerPlatformEndpoint()
}

func newDockerEngine(ctx context.Context, host dockerHost, sshClient *ssh.Client) (*dockerEngine, error) {
	e, err := newDockerClient(ctx, host, sshClient)
	if err != nil {
		return nil, err
	}
	if err = e.negotiate(ctx); err != nil {
		e.close()
		return nil, err
	}
	return e, nil
}

// Transport construction is separate so a stopped local daemon does not prevent
// reading/restoring its configuration or asking the OS to restart it.
func newDockerClient(ctx context.Context, host dockerHost, sshClient *ssh.Client) (*dockerEngine, error) {
	e := &dockerEngine{host: host, ssh: sshClient, ops: make(chan struct{}, 6)}
	endpoint := host.Socket
	if host.Kind == "local" && endpoint == "" {
		var err error
		endpoint, err = dockerDefaultEndpoint(ctx)
		if err != nil {
			return nil, err
		}
	}
	e.endpoint = endpoint
	e.transport = &http.Transport{MaxIdleConns: 8, MaxIdleConnsPerHost: 6, MaxConnsPerHost: 8, IdleConnTimeout: 60 * time.Second, ResponseHeaderTimeout: 30 * time.Second}
	e.transport.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
		if sshClient == nil {
			return dockerPlatformDial(ctx, endpoint)
		}
		session, err := sshClient.NewSession()
		if err != nil {
			return nil, err
		}
		input, err := session.StdinPipe()
		if err != nil {
			session.Close()
			return nil, err
		}
		output, err := session.StdoutPipe()
		if err != nil {
			session.Close()
			return nil, err
		}
		args := []string{"system", "dial-stdio"}
		if endpoint != "" {
			args = append([]string{"--host", endpoint}, args...)
		}
		// Default command has no shell-dependent quoting and also works with Windows SSH.
		command := "docker system dial-stdio"
		if endpoint != "" {
			command = dockerRemoteCommand(args)
		}
		if err = session.Start(command); err != nil {
			session.Close()
			return nil, errors.New("无法启动远程 Docker 连接，请检查 Docker CLI 与账户权限")
		}
		return &dockerSSHConn{reader: output, writer: input, session: session}, nil
	}
	e.http = &http.Client{Transport: e.transport, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return errors.New("Docker 接口不允许跳转") }}
	e.streamTransport = e.transport.Clone()
	e.streamTransport.MaxConnsPerHost = 0 // Active streams/jobs are bounded by the manager.
	e.streamHTTP = &http.Client{Transport: e.streamTransport, CheckRedirect: e.http.CheckRedirect}
	return e, nil
}
func (e *dockerEngine) negotiate(ctx context.Context) error {
	var version struct{ Version, APIVersion, MinAPIVersion, Os, Arch string }
	if err := e.json(ctx, "GET", "/version", nil, &version, false); err != nil {
		return dockerConnectionError(err)
	}
	maximum := 157
	serverVersion := dockerAPINumber(version.APIVersion)
	if serverVersion < 141 || dockerAPINumber(version.MinAPIVersion) > maximum {
		return errors.New("Docker API 版本不兼容，需要 Docker 20.10 或更新版本；也可升级工具箱")
	}
	if serverVersion < maximum {
		maximum = serverVersion
	}
	e.apiVersion = "v1." + strconv.Itoa(maximum-100)
	e.version = version.Version
	e.os = version.Os
	e.arch = dockerCanonicalArchitecture(version.Arch)
	return nil
}

func dockerAPINumber(value string) int {
	parts := strings.Split(value, ".")
	if len(parts) != 2 || parts[0] != "1" {
		return 0
	}
	n, _ := strconv.Atoi(parts[1])
	return 100 + n
}
func dockerConnectionError(err error) error {
	var api *dockerAPIError
	if errors.As(err, &api) {
		return err
	}
	return fmt.Errorf("无法连接 Docker：请先启动 Docker Desktop / Docker Engine，并确认当前账户有访问权限（%v）", err)
}
func (e *dockerEngine) close() {
	if e.transport != nil {
		e.transport.CloseIdleConnections()
	}
	if e.streamTransport != nil {
		e.streamTransport.CloseIdleConnections()
	}
	if e.ssh != nil {
		e.ssh.Close()
	}
}
func (e *dockerEngine) request(ctx context.Context, method, route string, body io.Reader, versioned bool) (*http.Response, error) {
	if !strings.HasPrefix(route, "/") || strings.HasPrefix(route, "//") {
		return nil, errors.New("Docker 请求路径无效")
	}
	if versioned {
		route = "/" + e.apiVersion + route
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://docker"+route, body)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := e.http
	if strings.HasSuffix(route, "/get") && strings.Contains(route, "/images/") {
		client = e.streamingClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 && !(resp.StatusCode == http.StatusNotModified && method == "POST") {
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		var detail struct{ Message string }
		_ = json.Unmarshal(b, &detail)
		if detail.Message == "" {
			detail.Message = "Docker 返回错误：" + resp.Status
		}
		return nil, &dockerAPIError{resp.StatusCode, detail.Message}
	}
	return resp, nil
}
func (e *dockerEngine) streamingClient() *http.Client {
	if e.streamHTTP != nil {
		return e.streamHTTP
	}
	return e.http
}
func (e *dockerEngine) json(ctx context.Context, method, route string, input, output any, versioned bool) error {
	_, err := e.jsonStatus(ctx, method, route, input, output, versioned)
	return err
}
func (e *dockerEngine) jsonStatus(ctx context.Context, method, route string, input, output any, versioned bool) (int, error) {
	select {
	case e.ops <- struct{}{}:
		defer func() { <-e.ops }()
	case <-ctx.Done():
		return 0, ctx.Err()
	}
	var body io.Reader
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			return 0, err
		}
		body = bytes.NewReader(b)
	}
	resp, err := e.request(ctx, method, route, body, versioned)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if output == nil {
		_, err = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024*1024))
		return resp.StatusCode, err
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024+1))
	if err != nil {
		return resp.StatusCode, err
	}
	if len(b) > 16*1024*1024 {
		return resp.StatusCode, errors.New("Docker 返回内容超过 16 MB，请缩小查看范围")
	}
	if err = json.Unmarshal(b, output); err != nil {
		return resp.StatusCode, errors.New("Docker 返回的数据格式无法解析")
	}
	return resp.StatusCode, nil
}

type dockerSSHConn struct {
	reader  io.Reader
	writer  io.WriteCloser
	session *ssh.Session
	once    sync.Once
}

func (c *dockerSSHConn) Read(b []byte) (int, error)  { return c.reader.Read(b) }
func (c *dockerSSHConn) Write(b []byte) (int, error) { return c.writer.Write(b) }
func (c *dockerSSHConn) Close() error {
	c.once.Do(func() { c.writer.Close(); c.session.Close() })
	return nil
}
func (c *dockerSSHConn) LocalAddr() net.Addr              { return dockerAddr("local") }
func (c *dockerSSHConn) RemoteAddr() net.Addr             { return dockerAddr("ssh") }
func (c *dockerSSHConn) SetDeadline(time.Time) error      { return nil }
func (c *dockerSSHConn) SetReadDeadline(time.Time) error  { return nil }
func (c *dockerSSHConn) SetWriteDeadline(time.Time) error { return nil }

type dockerAddr string

func (a dockerAddr) Network() string { return "docker" }
func (a dockerAddr) String() string  { return string(a) }

type dockerLimitedBuffer struct {
	bytes.Buffer
	limit int
}

func (b *dockerLimitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if b.Len() < b.limit {
		_, _ = b.Buffer.Write(p[:min(len(p), b.limit-b.Len())])
	}
	return n, nil
}

var dockerNameRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
var dockerIDRE = regexp.MustCompile(`^(?:sha256:)?[a-f0-9]{12,64}$`)

func dockerResourceID(id string) error {
	if !dockerIDRE.MatchString(id) {
		return errors.New("Docker 资源 ID 无效")
	}
	return nil
}

// Keep arbitrary host environment variables out of Compose; selected local socket wins.
func dockerCLIEnvironment(endpoint string) []string {
	var env []string
	for _, v := range os.Environ() {
		key := strings.ToUpper(strings.SplitN(v, "=", 2)[0])
		if key != "DOCKER_HOST" && key != "DOCKER_CONTEXT" && key != "DOCKER_TLS_VERIFY" && key != "DOCKER_CERT_PATH" && key != "DOCKER_API_VERSION" && key != "COMPOSE_FILE" && key != "COMPOSE_PROJECT_NAME" && key != "COMPOSE_PROFILES" && key != "COMPOSE_ENV_FILES" {
			env = append(env, v)
		}
	}
	if endpoint != "" {
		env = append(env, "DOCKER_HOST="+endpoint)
	}
	return env
}

// A just-installed Docker Desktop need not be in the already-running process's
// PATH. Its CLI invokes credential helpers from this same directory.
func dockerCLIEnvironmentForProgram(endpoint, program string) []string {
	env := dockerCLIEnvironment(endpoint)
	directory := filepath.Dir(program)
	for i, value := range env {
		key, old, _ := strings.Cut(value, "=")
		if strings.EqualFold(key, "PATH") {
			env[i] = key + "=" + directory + string(os.PathListSeparator) + old
			return env
		}
	}
	return append(env, "PATH="+directory)
}
func dockerLocalProjectDir(dataDir, id string) string {
	return filepath.Join(dataDir, "docker-projects", id)
}
