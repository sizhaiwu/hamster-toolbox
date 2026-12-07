package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestDockerOpenListBootstrapPlan(t *testing.T) {
	for _, remote := range []bool{false, true} {
		e := &dockerEngine{os: "linux"}
		if remote {
			e.host.Kind = "ssh"
		}
		for _, bind := range []bool{false, true} {
			o := dockerDemoApp(t, "openlist")
			o.MediaDirectory = ""
			if bind {
				o.DataDirectory = t.TempDir()
				if remote {
					o.DataDirectory = "/srv/example"
				}
			}
			p, err := dockerBuildApp(e, o, dockerDefaultPreferences(), false)
			if err != nil {
				t.Fatal(err)
			}
			var doc struct{ Services map[string]map[string]any }
			if json.Unmarshal([]byte(p.YAML), &doc) != nil {
				t.Fatal("invalid plan")
			}
			app := doc.Services["app"]
			entry := app["entrypoint"].([]any)
			if len(doc.Services) != 1 || app["user"] != "0:0" || len(entry) != 3 || strings.ReplaceAll(entry[2].(string), "$$", "$") != dockerOpenListBootstrap {
				t.Fatal("missing ownership bootstrap or incorrect Compose dollar escaping")
			}
		}
	}
	for _, change := range []func(*dockerAppCatalogItem, map[string]any){
		func(i *dockerAppCatalogItem, _ map[string]any) { i.ID = "another-app" },
		func(i *dockerAppCatalogItem, _ map[string]any) { i.Image = "example/custom-openlist" },
		func(_ *dockerAppCatalogItem, app map[string]any) { app["image"] = "example/custom-openlist:latest" },
		func(_ *dockerAppCatalogItem, app map[string]any) { app["entrypoint"] = []string{"/custom"} },
		func(_ *dockerAppCatalogItem, app map[string]any) { app["command"] = []string{"version"} },
	} {
		item := dockerAppCatalogItem{ID: "openlist", Image: "openlistteam/openlist"}
		app := map[string]any{"image": "openlistteam/openlist:latest"}
		change(&item, app)
		dockerConfigureOpenList(item, app, []map[string]any{{"target": "/opt/openlist/data"}})
		if _, changed := app["user"]; changed {
			t.Fatal("overrode another image or custom startup")
		}
	}
}

// Uses the installed official image and unique disposable resources only. Tests
// the generated Compose on the actual local Engine, not a simulated permissions API.
func TestDockerOpenListRealPermissions(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_OPENLIST_QA") != "1" {
		t.Skip("opt-in isolated OpenList permissions acceptance")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	if e.os != "linux" {
		t.Skip("Linux image required")
	}
	program, err := dockerProgram()
	if err != nil {
		t.Fatal(err)
	}
	cli := func(args ...string) (string, error) {
		cmd := exec.CommandContext(ctx, program, args...)
		prepareDockerCommand(cmd)
		cmd.Env = dockerCLIEnvironmentForProgram(e.endpoint, program)
		b, err := cmd.CombinedOutput()
		return string(b), err
	}
	// Never download a moving tag as an incidental side effect of this test.
	if _, err := cli("image", "inspect", "openlistteam/openlist:latest"); err != nil {
		t.Fatal("install the official OpenList image before running this opt-in test")
	}
	prefix := "hamster-openlist-qa-" + strings.ToLower(randomID())[:12]
	dataDir := t.TempDir()
	var projects []dockerProject
	defer func() {
		clean, stop := context.WithTimeout(context.Background(), 30*time.Second)
		defer stop()
		for _, p := range projects {
			if !strings.HasPrefix(p.Name, prefix+"-") {
				t.Error("refused unrelated cleanup")
				continue
			}
			if err := e.runCompose(clean, dataDir, p, "compose-down", &dockerJob{}); err != nil {
				t.Error("cleanup own project", err)
			}
			if p.Application.DataDirectory == "" {
				if err := e.json(clean, "DELETE", "/volumes/"+p.Name+"_data-0", nil, nil, true); err != nil {
					t.Error("cleanup own volume", err)
				}
			}
		}
	}()
	compose := func(p dockerProject, action string) {
		t.Helper()
		j := &dockerJob{}
		if err := e.runCompose(ctx, dataDir, p, action, j); err != nil {
			t.Fatalf("%s: %v %v", action, err, j.info().Logs)
		}
	}
	waitReady := func(p dockerProject) {
		t.Helper()
		client := &http.Client{Timeout: time.Second}
		deadline := time.Now().Add(35 * time.Second)
		for time.Now().Before(deadline) {
			r, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/public/settings", p.Application.Port))
			if err == nil {
				b, _ := io.ReadAll(io.LimitReader(r.Body, 4096))
				r.Body.Close()
				if r.StatusCode == 200 && strings.Contains(string(b), `"code":200`) {
					return
				}
			}
			time.Sleep(300 * time.Millisecond)
		}
		t.Fatal("OpenList HTTP did not become ready; logs omitted to protect generated passwords")
	}
	for _, bind := range []bool{false, true} {
		o := dockerDemoApp(t, "openlist")
		o.Name = prefix + "-volume"
		if bind {
			o.Name = prefix + "-bind"
			o.DataDirectory = t.TempDir()
		}
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		o.Port = listener.Addr().(*net.TCPAddr).Port
		listener.Close()
		p, err := dockerBuildApp(e, o, dockerDefaultPreferences(), false)
		if err != nil {
			t.Fatal(err)
		}
		p.ID, p.HostID = randomID(), "local"
		projects = append(projects, p)
		compose(p, "compose-up")
		waitReady(p)
		container := p.Name + "-app-1"
		uid, err := cli("exec", container, "/bin/sh", "-ec", "grep -E '^Uid:|^Gid:' /proc/1/status")
		if err != nil || strings.Count(uid, "1001") != 8 {
			t.Fatalf("main process did not drop privileges: %v %q", err, uid)
		}
		if out, err := cli("exec", "--user", "1001:1001", container, "/bin/sh", "-ec", "printf preserved > /opt/openlist/data/qa-proof"); err != nil {
			t.Fatal("non-root write", err, out)
		}
		compose(p, "compose-restart")
		waitReady(p)
		if out, err := cli("exec", "--user", "1001:1001", container, "cat", "/opt/openlist/data/qa-proof"); err != nil || out != "preserved" {
			t.Fatal("data not preserved through restart", err)
		}
		if !bind {
			compose(p, "compose-stop")
			volume := p.Name + "_data-0"
			base := []string{"run", "--rm", "--network", "none", "--user", "0:0", "--mount", "type=volume,source=" + volume + ",target=/opt/openlist/data", "--entrypoint", "/bin/sh", "openlistteam/openlist:latest", "-ec"}
			if _, err := cli(append(base, "chown 0:0 /opt/openlist/data; chmod 755 /opt/openlist/data; chown 1234:1234 /opt/openlist/data/qa-proof")...); err != nil {
				t.Fatal(err)
			}
			out, err := cli(append(base, dockerOpenListBootstrap)...)
			if err == nil || !strings.Contains(out, "为保护已有数据，未修改权限") {
				t.Fatal("non-empty incompatible directory was not refused", err, out)
			}
			out, err = cli(append(base, "stat -c '%u:%g' /opt/openlist/data /opt/openlist/data/qa-proof; cat /opt/openlist/data/qa-proof")...)
			if err != nil || !strings.Contains(out, "0:0\n1234:1234\npreserved") {
				t.Fatal("existing ownership/content changed", err, out)
			}
		}
		t.Logf("%s: initial startup, non-root process and write, restart persistence passed", p.Name)
	}
}
