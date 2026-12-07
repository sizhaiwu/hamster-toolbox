package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/pkg/sftp"
)

type dockerComposeLoginsKey struct{}
type dockerComposeConfigKey struct{}
type dockerComposeEnvKey struct{}

func dockerComposeLoginConfig(logins []dockerRegistry, plugins []string) ([]byte, error) {
	auths := map[string]any{}
	for _, login := range logins {
		key := login.Server
		if key == "docker.io" {
			key = "https://index.docker.io/v1/"
		}
		auths[key] = map[string]string{"auth": base64.StdEncoding.EncodeToString([]byte(login.Username + ":" + login.Password))}
	}
	return json.Marshal(map[string]any{"auths": auths, "cliPluginsExtraDirs": plugins})
}

// CLI login files live outside application mounts and never replace ~/.docker.
// Only explicitly selected logins are sent to a remote Docker host.
func (e *dockerEngine) composeAuthentication(ctx context.Context) (context.Context, func(), error) {
	logins, _ := ctx.Value(dockerComposeLoginsKey{}).([]dockerRegistry)
	if len(logins) == 0 {
		return ctx, func() {}, nil
	}
	if e.ssh == nil {
		dir, err := os.MkdirTemp("", "hamster-docker-auth-")
		if err != nil {
			return ctx, nil, err
		}
		cleanup := func() { os.Remove(filepath.Join(dir, "config.json")); os.Remove(dir) }
		_ = os.Chmod(dir, 0700)
		home, _ := os.UserHomeDir()
		plugins := []string{filepath.Join(home, ".docker", "cli-plugins")}
		if program, err := dockerProgram(); err == nil {
			plugins = append(plugins, filepath.Join(filepath.Dir(program), "..", "cli-plugins"))
		}
		data, err := dockerComposeLoginConfig(logins, plugins)
		if err == nil {
			err = os.WriteFile(filepath.Join(dir, "config.json"), data, 0600)
		}
		clear(data)
		if err != nil {
			cleanup()
			return ctx, nil, err
		}
		return context.WithValue(ctx, dockerComposeConfigKey{}, dir), cleanup, nil
	}
	sc, err := sftp.NewClient(e.ssh)
	if err != nil {
		return ctx, nil, err
	}
	home, err := sc.Getwd()
	if err != nil {
		sc.Close()
		return ctx, nil, err
	}
	dir := path.Join(home, ".cache", "hamster-toolbox-auth", randomID())
	filename := path.Join(dir, "config.json")
	cleanup := func() { sc.Remove(filename); sc.RemoveDirectory(dir); sc.Close() }
	if err = sc.MkdirAll(dir); err != nil {
		cleanup()
		return ctx, nil, err
	}
	_ = sc.Chmod(dir, 0700)
	data, err := dockerComposeLoginConfig(logins, []string{path.Join(home, ".docker/cli-plugins")})
	if err != nil {
		cleanup()
		return ctx, nil, err
	}
	defer clear(data)
	file, err := sc.OpenFile(filename, os.O_CREATE|os.O_WRONLY|os.O_EXCL)
	if err != nil {
		cleanup()
		return ctx, nil, err
	}
	_ = file.Chmod(0600)
	_, err = io.WriteString(file, string(data))
	ce := file.Close()
	if err == nil {
		err = ce
	}
	if err != nil {
		cleanup()
		return ctx, nil, err
	}
	return context.WithValue(ctx, dockerComposeConfigKey{}, dir), cleanup, nil
}
func dockerComposeUnsetKeys(env string) []string {
	keys := map[string]bool{"COMPOSE_FILE": true, "COMPOSE_PROJECT_NAME": true, "COMPOSE_PROFILES": true, "COMPOSE_ENV_FILES": true, "COMPOSE_PATH_SEPARATOR": true, "COMPOSE_DISABLE_ENV_FILE": true}
	for key := range dockerTemplateDefaults(env) {
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "DOCKER_") || containsString([]string{"PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP"}, key) {
			continue
		}
		keys[key] = true
	}
	values := []string{}
	for key := range keys {
		values = append(values, key)
	}
	return values
}
func dockerFilterComposeEnvironment(env, keys []string) []string {
	set := map[string]bool{}
	for _, key := range keys {
		set[strings.ToUpper(key)] = true
	}
	result := []string{}
	for _, value := range env {
		key, _, _ := strings.Cut(value, "=")
		if !set[strings.ToUpper(key)] {
			result = append(result, value)
		}
	}
	return result
}
