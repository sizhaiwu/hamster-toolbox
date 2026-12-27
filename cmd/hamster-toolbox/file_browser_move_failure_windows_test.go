//go:build windows

package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
	"golang.org/x/sys/windows"
)

func holdMoveItem(t *testing.T, path string) {
	t.Helper()
	h, err := windows.CreateFile(windows.StringToUTF16Ptr(path), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { windows.CloseHandle(h) })
}

func TestBrowserMoveBlockedRename(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := toolbox.NewBrowserScope(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b.scopes["demo"] = scope
	b.config.Roots = []sharedFolder{{ID: "demo", Path: scope.Root, Writable: true}}
	src, dst := filepath.Join(scope.Root, "from.txt"), filepath.Join(scope.Root, "to.txt")
	if err := os.WriteFile(src, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	version := shortcutTestReference(t, b, src)
	holdMoveItem(t, src)
	for _, local := range []bool{true, false} {
		in, out := src, dst
		if !local {
			in, out = filepath.Base(in), filepath.Base(out)
		}
		body, _ := json.Marshal(map[string]string{"Action": "move", "Path": in, "Target": out, "Version": version})
		w := httptest.NewRecorder()
		b.transfer(w, httptest.NewRequest("POST", "/files/api/transfer?root=demo", bytes.NewReader(body)), local)
		lines := bytes.Split(bytes.TrimSpace(w.Body.Bytes()), []byte("\n"))
		var end map[string]any
		if err := json.Unmarshal(lines[len(lines)-1], &end); err != nil || end["Finished"] != true || end["Error"] == nil {
			t.Fatalf("expected a failed move: %s", w.Body)
		}
		if local {
			if end["CanContinue"] != true || end["CanRetry"] != true || end["FailedPath"] != src || end["FailedPhase"] != "rename" || end["FailureKind"] != "busy" {
				t.Fatalf("wrong local result: %+v", end)
			}
		} else if end["CanContinue"] != nil || end["CanRetry"] != nil || end["FailedPath"] != nil || end["FailureKind"] != nil || bytes.Contains(w.Body.Bytes(), []byte("from.txt")) {
			t.Fatalf("shared result disclosed local details: %+v", end)
		}
	}
	if _, err := os.Lstat(dst); !os.IsNotExist(err) || b.references[version].Ref.Check(src) != nil {
		t.Fatal("blocked rename changed the source or destination")
	}
}

func TestBrowserMoveFailurePolicy(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "source"), filepath.Join(root, "dest")
	if err := os.WriteFile(src, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	ref, err := toolbox.CaptureBrowserItem(src)
	if err != nil {
		t.Fatal(err)
	}
	blocked := &os.PathError{Op: "open", Path: src, Err: windows.ERROR_SHARING_VIOLATION}
	for _, conflict := range []bool{false, true} {
		result := map[string]any{}
		describeMoveFailure(result, blocked, toolbox.BrowserMoveReport{FailedPhase: "copy", FailedPath: src}, src, dst, conflict, ref)
		if result["CanContinue"] != true || (result["CanRetry"] == true) != !conflict {
			t.Fatalf("unexpected pre-publication retry policy: %+v", result)
		}
	}
	if err := os.WriteFile(src, []byte("different file length"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, phase string
		err         error
		proceed     bool
	}{
		{"source blocked", "copy", &os.PathError{Op: "open", Path: src, Err: windows.ERROR_SHARING_VIOLATION}, true},
		{"destination denied", "copy", &os.PathError{Op: "open", Path: dst, Err: windows.ERROR_ACCESS_DENIED}, false},
		{"verification blocked", "verify", windows.ERROR_ACCESS_DENIED, false},
		{"source denied", "cleanup", windows.ERROR_ACCESS_DENIED, true},
		{"disk full", "cleanup", windows.ERROR_DISK_FULL, false},
		{"source changed before retry", "", windows.ERROR_SHARING_VIOLATION, false},
	} {
		result := map[string]any{}
		describeMoveFailure(result, tc.err, toolbox.BrowserMoveReport{FailedPhase: tc.phase, FailedPath: src}, src, dst, false, ref)
		if (result["CanContinue"] == true) != tc.proceed || result["CanRetry"] == true {
			t.Errorf("%s: unsafe recovery flags %+v", tc.name, result)
		}
	}
}

func TestBrowserMoveFailureAfterPublication(t *testing.T) {
	for _, mode := range []string{"cleanup", "merge", "verify", "nonempty"} {
		t.Run(mode, func(t *testing.T) {
			b, err := newFileBrowser(t.TempDir(), "owner")
			if err != nil {
				t.Fatal(err)
			}
			root, err := toolbox.CanonicalResourcePath(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			src, dst := filepath.Join(root, "from"), filepath.Join(root, "to")
			nested := filepath.Join(src, "nested")
			if err := os.MkdirAll(nested, 0700); err != nil {
				t.Fatal(err)
			}
			// The skip policy runs the cross-volume verified-copy path for
			// a missing target, and the incremental merge for an existing one.
			if mode == "merge" {
				if err := os.Mkdir(dst, 0700); err != nil {
					t.Fatal(err)
				}
			}
			in, out := filepath.Join(nested, "file.txt"), filepath.Join(dst, "nested", "file.txt")
			if err := os.WriteFile(in, []byte("verified"), 0600); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(map[string]string{"Action": "move", "Conflict": "skip", "Path": src, "Target": dst, "Version": shortcutTestReference(t, b, src)})
			var end struct {
				Finished, CanContinue, CanRetry, FailedDir           bool
				FailedPath, FailedPhase, FailureKind, Error, History string
				CompletedPaths, PendingPaths                         []string
			}
			triggered := false
			w := transferObserver{httptest.NewRecorder(), func(line []byte) {
				var event struct {
					Phase    string
					Finished bool
				}
				if err := json.Unmarshal(line, &event); err != nil {
					t.Fatal(err)
				}
				if event.Finished {
					if err := json.Unmarshal(line, &end); err != nil {
						t.Fatal(err)
					}
				}
				if event.Phase != "cleanup" || triggered {
					return
				}
				triggered = true
				switch mode {
				case "nonempty":
					if err := os.WriteFile(filepath.Join(nested, "late.txt"), []byte("keep"), 0600); err != nil {
						t.Fatal(err)
					}
				case "verify":
					if err := os.WriteFile(out, []byte("tampered"), 0600); err != nil {
						t.Fatal(err)
					}
				default:
					holdMoveItem(t, in)
				}
			}}
			b.transfer(w, httptest.NewRequest("POST", "/files/api/transfer", bytes.NewReader(body)), true)
			if !triggered || !end.Finished || end.Error == "" || end.CanRetry || len(end.PendingPaths) != 1 || end.PendingPaths[0] != end.FailedPath {
				t.Fatalf("incomplete failure report: %+v", end)
			}
			switch mode {
			case "nonempty":
				if !end.CanContinue || !end.FailedDir || end.FailedPath != nested || end.FailedPhase != "cleanup" || end.FailureKind != "not-empty" || len(end.CompletedPaths) != 1 || end.CompletedPaths[0] != in || end.History == "" {
					t.Fatalf("lost directory or committed file: %+v", end)
				}
				if data, err := os.ReadFile(filepath.Join(nested, "late.txt")); err != nil || string(data) != "keep" {
					t.Fatal("unrelated file modified")
				}
			case "verify":
				if end.CanContinue || end.FailedPhase != "verify" || end.FailedPath != in {
					t.Fatalf("verification failure must stop: %+v", end)
				}
			default:
				if !end.CanContinue || end.FailedDir || end.FailedPhase != "cleanup" || end.FailedPath != in || end.FailureKind != "busy" || len(end.CompletedPaths) != 0 {
					t.Fatalf("wrong cleanup result: %+v", end)
				}
			}
			if mode != "nonempty" {
				if data, err := os.ReadFile(in); err != nil || string(data) != "verified" {
					t.Fatal("source lost before successful cleanup")
				}
			}
		})
	}
}
