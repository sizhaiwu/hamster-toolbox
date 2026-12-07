package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestDockerAdvancedValidation(t *testing.T) {
	if dockerLogRange("bad", "") == nil || dockerLogRange("2026-12-07T12:00:00Z", "2026-12-07T10:00:00Z") == nil {
		t.Fatal("invalid time ranges accepted")
	}
	if _, err := dockerBuildContext(dockerRequest{Dockerfile: "FROM scratch", Files: map[string]string{"../secret": "x"}}); err == nil {
		t.Fatal("unsafe build context accepted")
	}
	if _, err := dockerBuildContext(dockerRequest{Dockerfile: "FROM scratch", Files: map[string]string{"ok.txt": "hello"}}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"data/file", "../file", "data/link"} {
		var in, out bytes.Buffer
		tw := tar.NewWriter(&in)
		h := &tar.Header{Name: name, Mode: 0600, Size: 1}
		if name == "data/link" {
			h.Typeflag = tar.TypeSymlink
			h.Linkname = "../../outside"
			h.Size = 0
		}
		if name == "data/file" {
			tw.WriteHeader(&tar.Header{Name: "data", Typeflag: tar.TypeDir, Mode: 0700})
		}
		tw.WriteHeader(h)
		if h.Size > 0 {
			tw.Write([]byte("x"))
		}
		tw.Close()
		err := dockerBackupTar(&in, &out)
		if name == "data/file" {
			if err != nil {
				t.Fatal(err)
			}
			tr := tar.NewReader(&out)
			header, err := tr.Next()
			if err != nil || header.Name != "file" {
				t.Fatal("backup did not normalize mount root", err)
			}
		} else if err == nil {
			t.Fatal("unsafe backup entry accepted", name)
		}
	}
}

func TestDockerAdvancedRealLifecycle(t *testing.T) {
	if os.Getenv("HAMSTER_DOCKER_ADVANCED_QA") != "1" {
		t.Skip("opt-in real Engine advanced acceptance")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	e, err := newDockerEngine(ctx, dockerHost{ID: "local", Kind: "local"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	if e.os != "linux" {
		t.Skip("Linux images")
	}
	s := &server{dataDir: t.TempDir(), token: "advanced-qa"}
	m := s.dockerManager()
	m.store.Hosts = []dockerHost{e.host}
	m.clients["local\x00local"] = e
	prefix := "hamster-advanced-qa-" + strings.ToLower(randomID())[:12]
	name, volume, restored, image := prefix+"-web", prefix+"-data", prefix+"-restored", prefix+"-build:qa"
	defer func() {
		m.closeOwner("")
		clean, stop := context.WithTimeout(context.Background(), 45*time.Second)
		defer stop()
		var rows []struct {
			ID    string
			Names []string
		}
		_ = e.json(clean, "GET", "/containers/json?all=1", nil, &rows, true)
		for _, r := range rows {
			if len(r.Names) > 0 && strings.HasPrefix(r.Names[0], "/"+prefix+"-") {
				if err := e.json(clean, "DELETE", "/containers/"+r.ID+"?force=true&v=false", nil, nil, true); err != nil {
					t.Error(err)
				}
			}
		}
		for _, v := range []string{volume, restored} {
			_ = e.json(clean, "DELETE", "/volumes/"+v, nil, nil, true)
		}
		_ = e.json(clean, "DELETE", "/images/"+url.PathEscape(image), nil, nil, true)
	}()
	call := func(q dockerRequest, out any) {
		t.Helper()
		q.HostID = "local"
		w := dockerTestCall(t, s, q)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", q.Action, w.Code, w.Body.String())
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	task := func(q dockerRequest, expected string) dockerJobInfo {
		t.Helper()
		var j dockerJobInfo
		call(q, &j)
		deadline := time.Now().Add(90 * time.Second)
		for time.Now().Before(deadline) {
			m.mu.Lock()
			job := m.jobs[j.ID]
			m.mu.Unlock()
			info := job.info()
			if info.Status != "running" {
				if info.Status != expected {
					t.Fatalf("%s: %s %s %v", q.Action, info.Status, info.Error, info.Logs)
				}
				return info
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("job timeout")
		return j
	}
	task(dockerRequest{Action: "image-build", Repository: prefix + "-build", Tag: "qa", Dockerfile: "FROM scratch\nCOPY marker.txt /marker.txt\n", Files: map[string]string{"marker.txt": "build-proof"}, Confirm: image}, "done")
	t.Log("real Dockerfile build with text context passed")
	task(dockerRequest{Action: "create-volume", Name: volume}, "done")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	task(dockerRequest{Action: "create", Container: dockerContainerSpec{Name: name, Image: "nginx:stable-alpine", Start: true, Mounts: []dockerMount{{Type: "volume", Source: volume, Target: "/qa-data"}}, Ports: []dockerPort{{HostIP: "127.0.0.1", HostPort: fmt.Sprint(port), ContainerPort: "80", Protocol: "tcp"}}}}, "done")
	var original map[string]any
	if err = e.json(ctx, "GET", "/containers/"+name+"/json", nil, &original, true); err != nil {
		t.Fatal(err)
	}
	id := original["Id"].(string)
	var output bytes.Buffer
	if err = e.composeCommand(ctx, os.TempDir(), []string{"exec", id, "sh", "-c", "printf volume-proof > /qa-data/marker"}, &output); err != nil {
		t.Fatal(err, output.String())
	}
	var edit struct {
		Version string
		Config  struct{ Env []string }
	}
	call(dockerRequest{Action: "container-edit-info", ID: id}, &edit)
	task(dockerRequest{Action: "container-rebuild", ID: id, ConfigVersion: edit.Version, Confirm: name, ChangeEnv: true, Container: dockerContainerSpec{Env: append(edit.Config.Env, "QA_VERSION=2")}}, "done")
	var current map[string]any
	if err = e.json(ctx, "GET", "/containers/"+name+"/json", nil, &current, true); err != nil {
		t.Fatal(err)
	}
	newID := current["Id"].(string)
	if newID == id {
		t.Fatal("container was not replaced")
	}
	output.Reset()
	if err = e.composeCommand(ctx, os.TempDir(), []string{"exec", newID, "cat", "/qa-data/marker"}, &output); err != nil || !strings.Contains(output.String(), "volume-proof") {
		t.Fatal("replacement lost volume data", err, output.String())
	}
	t.Log("standalone rebuild preserves mounts, changes environment and keeps old container")
	call(dockerRequest{Action: "container-edit-info", ID: newID}, &edit)
	task(dockerRequest{Action: "container-rebuild", ID: newID, ConfigVersion: edit.Version, Confirm: name, ChangeCommand: true, Container: dockerContainerSpec{Command: []string{"/does-not-exist"}}}, "failed")
	var rollback map[string]any
	_ = e.json(ctx, "GET", "/containers/"+name+"/json", nil, &rollback, true)
	if rollback["Id"] != newID || rollback["State"].(map[string]any)["Status"] != "running" {
		t.Fatal("failed replacement did not restore old container")
	}
	t.Log("start failure restores original container name and running state")
	task(dockerRequest{Action: "stop", ID: newID}, "done")
	task(dockerRequest{Action: "mount-backup", ID: newID, MountPath: "/qa-data", Confirm: name}, "done")
	var backups []dockerMountBackup
	call(dockerRequest{Action: "backups-list"}, &backups)
	if len(backups) != 1 {
		t.Fatal("missing backup", backups)
	}
	task(dockerRequest{Action: "backup-restore", BackupID: backups[0].ID, Name: restored, Confirm: restored}, "done")
	task(dockerRequest{Action: "create", Container: dockerContainerSpec{Name: prefix + "-verify", Image: "nginx:stable-alpine", Start: true, Mounts: []dockerMount{{Type: "volume", Source: restored, Target: "/qa-data"}}}}, "done")
	output.Reset()
	if err = e.composeCommand(ctx, os.TempDir(), []string{"exec", prefix + "-verify", "cat", "/qa-data/marker"}, &output); err != nil || !strings.Contains(output.String(), "volume-proof") {
		t.Fatal("restored file missing", err, output.String())
	}
	t.Log("stopped mount backup and SHA-256 verified restore into a new volume preserve real data")
}
