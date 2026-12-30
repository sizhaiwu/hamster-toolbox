//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"syscall"
	"testing"
)

func TestBinSnapshot(t *testing.T) {
	var result explorerShellResult
	item := explorerBinItem{Key: "a", Name: "image.jpg", Location: "Photos", MediaPath: "private"}
	result.addBinSnapshotItem(item)
	if len(result.Bin) != 1 || result.Bin[0].MediaPath != "" || result.Bin[0].Name != item.Name || result.Bin[0].Location != item.Location || result.Bin[0].Key != item.Key {
		t.Fatal("wrong single-item confirmation")
	}
	result.addBinSnapshotItem(explorerBinItem{Key: "b"})
	result.addBinSnapshotItem(item)
	result.addBinSnapshotItem(explorerBinItem{})
	if result.Bin != nil || !slices.Equal(result.BinKeys, []string{"a", "b", "a", ""}) {
		t.Fatal("snapshot must include every key and no item details")
	}
}

// Fake the native vtable so tests never delete real Recycle Bin items.
func TestConfirmedBinDelete(t *testing.T) {
	var calls []int
	var flags uintptr
	var aborted int32
	var queueError uintptr
	// NewCallback outlives the test. Keep the mock alive in the closure
	// and never retain the pointer passed through the native call.
	items := new(shortcutCOM)
	var received bool
	table := new([23]uintptr)
	table[5] = syscall.NewCallback(func(_ uintptr, f uintptr) uintptr { calls = append(calls, 5); flags = f; return 0 })
	table[19] = syscall.NewCallback(func(_ uintptr, got *shortcutCOM) uintptr {
		calls = append(calls, 19)
		received = got == items
		return queueError
	})
	table[21] = syscall.NewCallback(func(_ uintptr) uintptr { calls = append(calls, 21); return 0 })
	table[22] = syscall.NewCallback(func(_ uintptr, out *int32) uintptr { calls = append(calls, 22); *out = aborted; return 0 })
	op := &binFileOperation{table: table}
	if err := performBinDelete(op, items); err != nil || !received || !slices.Equal(calls, []int{5, 19, 21, 22}) {
		t.Fatalf("expected exactly one native batch, got %v, %v", calls, err)
	}
	if flags&0x0010 == 0 || flags&(0x40|0x80000|0x40000000) != 0 {
		t.Fatalf("unexpected confirmation or recycle flags: %#x", flags)
	}
	calls = nil
	aborted = 1
	if err := performBinDelete(op, items); err == nil {
		t.Fatal("aborted batch reported success")
	}
	calls = nil
	queueError = 0x80004005
	if err := performBinDelete(op, items); err == nil || !slices.Equal(calls, []int{5, 19}) {
		t.Fatal("should stop on staging error")
	}
}

func TestBinSelection(t *testing.T) {
	a, b, c := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	failed := errors.New("simulated native failure")
	for _, tc := range []struct {
		name               string
		keys, available    []string
		want               []uintptr
		readErr, invokeErr error
	}{
		{"single", []string{a}, []string{b, a}, []uintptr{2}, nil, nil},
		{"new deletion excluded", []string{b, a}, []string{a, c, b}, []uintptr{3, 1}, nil, nil},
		{"all", []string{a, b}, []string{a, b}, []uintptr{1, 2}, nil, nil},
		{"missing", []string{a, b}, []string{a, c}, nil, nil, nil},
		{"now empty", []string{a, b}, nil, nil, nil, nil},
		{"ambiguous", []string{a, b}, []string{a, b, a}, nil, nil, nil},
		{"read failed after match", []string{a, b}, []string{a, b}, nil, failed, nil},
		{"invoke failed", []string{a, b}, []string{b, a}, []uintptr{2, 1}, nil, failed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Simulate PIDLs by their 1-based index. Never touch a real bin.
			var n, calls int
			live := make(map[uintptr]bool)
			next := func() (uintptr, error) {
				if n == len(tc.available) {
					return 0, tc.readErr
				}
				n++
				live[uintptr(n)] = true
				return uintptr(n), nil
			}
			identify := func(handle uintptr) string { return tc.available[handle-1] }
			release := func(handle uintptr) {
				if !live[handle] {
					t.Fatal("bad release", handle)
				}
				delete(live, handle)
			}
			invoke := func(handles []uintptr) error {
				calls++
				if calls > 1 || !slices.Equal(handles, tc.want) || len(live) != len(handles) {
					t.Fatal("unexpected selection", calls, handles, live)
				}
				for _, handle := range handles {
					if !live[handle] {
						t.Fatal("freed before invocation", handle)
					}
				}
				return tc.invokeErr
			}
			err := withBinSelection(tc.keys, next, identify, release, invoke)
			if len(live) != 0 || (calls == 1) != (tc.want != nil) {
				t.Fatal("remaining handles or wrong call count", live, calls)
			}
			if tc.want == nil && err == nil || tc.want != nil && err != tc.invokeErr || tc.readErr != nil && err != tc.readErr {
				t.Fatal("unexpected result", err)
			}
		})
	}
}

func TestExplorerBinBatchAPI(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "shell")
	if err != nil {
		t.Fatal(err)
	}
	// A valid request must reach the operation lock, never a live worker.
	b.operations.Lock()
	defer b.operations.Unlock()
	const busy, invalid = "请等待当前文件操作结束", "操作参数无效"
	request := func(action, key string, keys []string, confirmed bool, want string) {
		t.Helper()
		body, err := json.Marshal(explorerShellRequest{Action: action, Key: key, Keys: keys, Confirmed: confirmed})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/files/api/explorer-shell", strings.NewReader(string(body)))
		r.RemoteAddr = "127.0.0.1:2000"
		r.Header.Set("X-Hamster-Browser", "1")
		w := httptest.NewRecorder()
		b.dispatch(w, r, true, "api/explorer-shell")
		if w.Code != 400 || strings.TrimSpace(w.Body.String()) != want {
			t.Fatalf("%s: %d keys: %d %s", action, len(keys), w.Code, w.Body.String())
		}
	}
	x, y := strings.Repeat("a", 64), strings.Repeat("1", 64)
	request("bin-delete", x, nil, false, invalid)
	request("bin-delete", "", []string{x, y}, false, invalid)
	request("restore", x, nil, true, invalid)
	check := func(action, key string, keys []string, want string) {
		request(action, key, keys, action == "bin-delete", want)
	}
	for _, action := range []string{"restore", "bin-delete"} {
		check(action, x, nil, busy)
		check(action, "", []string{x, y}, busy)
		check(action, x, []string{y}, invalid)
		check(action, "", []string{}, invalid)
		check(action, "", []string{x, x}, invalid)
		check(action, "", []string{x, y[1:]}, invalid)
		check(action, "", []string{x, strings.Repeat("z", 64)}, invalid)
		check(action, strings.ToUpper(x), nil, invalid)
	}
	// A stale client must not be able to clear the entire live Recycle Bin.
	check("empty-bin", "", nil, invalid)
	request("empty-bin", "", nil, true, invalid)
	check("empty-bin", "", []string{x}, invalid)
	keys := make([]string, maxBinSelection+1)
	for i := range keys {
		keys[i] = fmt.Sprintf("%064x", i)
	}
	check("restore", "", keys[:maxBinSelection], busy)
	check("restore", "", keys, invalid)
}
