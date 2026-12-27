//go:build windows

package toolbox

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func streamFixtureRoot(t *testing.T) string {
	t.Helper()
	root := moveFixtureRoot(t)
	f, err := os.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var flags uint32
	if err = windows.GetVolumeInformationByHandle(windows.Handle(f.Fd()), nil, 0, nil, nil, &flags, nil, 0); err != nil {
		t.Fatal(err)
	}
	if flags&windows.FILE_NAMED_STREAMS == 0 {
		t.Skip("the temporary volume has no named streams")
	}
	return root
}

func TestBrowserMoveStreamsMerge(t *testing.T) {
	for _, planned := range []bool{false, true} {
		for _, readOnly := range []bool{false, true} {
			t.Run(fmt.Sprintf("planned=%t/readOnly=%t", planned, readOnly), func(t *testing.T) {
				root := streamFixtureRoot(t)
				src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
				in, out := filepath.Join(src, "example.txt"), filepath.Join(dst, "example.txt")
				writeMovedSource(t, in, "body")
				writeMovedSource(t, filepath.Join(dst, "keep"), "existing")
				values := map[string]string{":notes": "annotation", ":注释": "测试", ":empty": "", ":Zone.Identifier": "[ZoneTransfer]\r\nZoneId=3"}
				for name, content := range values {
					writeMovedSource(t, in+name, content)
				}
				if readOnly {
					markMoveReadOnly(t, in)
				}
				var err error
				if planned {
					_, err = BrowserMergePlanned(t.Context(), src, dst, true, nil, nil)
				} else {
					_, err = BrowserMerge(t.Context(), src, dst, true, "skip", nil)
				}
				if err != nil {
					t.Fatal(err)
				}
				if _, err := os.Lstat(src); !os.IsNotExist(err) {
					t.Fatalf("original still present: %v", err)
				}
				requireMovedSource(t, out, "body")
				for name, content := range values {
					requireMovedSource(t, out+name, content)
				}
				if readOnly {
					requireMoveReadOnly(t, out)
				}
			})
		}
	}
}

func TestBrowserMoveStreamsTree(t *testing.T) {
	root := streamFixtureRoot(t)
	src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
	// Empty unnamed stream, several copy workers, long stream lists and
	// named data on a directory itself.
	content := strings.Repeat("stream", 27000)
	for i := range 12 {
		path := filepath.Join(src, fmt.Sprint(i))
		writeMovedSource(t, path, "")
		writeMovedSource(t, path+":notes", content)
	}
	for i := range 10 {
		writeMovedSource(t, fmt.Sprintf("%s:annotation-%d", src, i), fmt.Sprint(i))
	}
	if err := BrowserCopy(t.Context(), src, dst, true, func(int64, int64) {}); err != nil {
		t.Fatal(err)
	}
	for i := range 12 {
		requireMovedSource(t, filepath.Join(dst, fmt.Sprint(i))+":notes", content)
	}
	for i := range 10 {
		requireMovedSource(t, fmt.Sprintf("%s:annotation-%d", dst, i), fmt.Sprint(i))
	}
	if _, err := os.Lstat(src); !os.IsNotExist(err) {
		t.Fatalf("original still present: %v", err)
	}
}

func TestBrowserMoveStreamsChangedBeforeCleanup(t *testing.T) {
	for _, mutation := range []string{"extra", "removed", "target", "both"} {
		t.Run(mutation, func(t *testing.T) {
			root := streamFixtureRoot(t)
			src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
			writeMovedSource(t, src, "body")
			if mutation != "extra" {
				writeMovedSource(t, src+":notes", "first")
			}
			st, err := os.Stat(src)
			if err != nil {
				t.Fatal(err)
			}
			changed := false
			ctx := WithBrowserTransferPhase(t.Context(), func(phase string, _, _ int64) {
				if phase != "cleanup" || changed {
					return
				}
				changed = true
				switch mutation {
				case "extra":
					writeMovedSource(t, src+":new", "new")
				case "removed":
					if err := os.Remove(dst + ":notes"); err != nil {
						t.Fatal(err)
					}
				case "both":
					writeMovedSource(t, src+":notes", "other")
					fallthrough
				case "target":
					writeMovedSource(t, dst+":notes", "other")
				}
				if err := os.Chtimes(src, st.ModTime(), st.ModTime()); err != nil {
					t.Fatal(err)
				}
			})
			err = BrowserCopy(ctx, src, dst, true, func(int64, int64) {})
			if !changed || err == nil || !strings.Contains(err.Error(), "附加数据流") {
				t.Fatalf("stream change did not stop cleanup: %v", err)
			}
			requireMovedSource(t, src, "body")
			switch mutation {
			case "extra":
				requireMovedSource(t, src+":new", "new")
			case "both":
				requireMovedSource(t, src+":notes", "other")
			default:
				requireMovedSource(t, src+":notes", "first")
			}
		})
	}
}

func TestBrowserMoveStreamsDirectoryGuards(t *testing.T) {
	root := streamFixtureRoot(t)
	src, dst := filepath.Join(root, "source"), filepath.Join(root, "target")
	writeMovedSource(t, filepath.Join(src, "child"), "body")
	writeMovedSource(t, src+":notes", "source metadata")
	if err := os.Mkdir(dst, 0700); err != nil {
		t.Fatal(err)
	}
	writeMovedSource(t, dst+":notes", "existing metadata")
	if _, err := BrowserMergePlanned(t.Context(), src, dst, true, nil, nil); err == nil {
		t.Fatal("merged a directory with streams")
	}
	requireMovedSource(t, filepath.Join(src, "child"), "body")
	requireMovedSource(t, src+":notes", "source metadata")
	ref, err := CaptureBrowserItem(dst)
	if err != nil {
		t.Fatal(err)
	}
	if err := BrowserRemoveEmptyDirectory(dst, ref); err == nil {
		t.Fatal("undo deleted a directory with streams")
	}
	requireMovedSource(t, dst+":notes", "existing metadata")
}

func TestBrowserMoveStreamsBlockedReplacement(t *testing.T) {
	root := streamFixtureRoot(t)
	src, dst := filepath.Join(root, "source.txt"), filepath.Join(root, "target.txt")
	writeMovedSource(t, src, "new")
	writeMovedSource(t, src+":notes", "new metadata")
	writeMovedSource(t, dst, "old")
	writeMovedSource(t, dst+":notes", "old metadata")
	h, err := windows.CreateFile(windows.StringToUTF16Ptr(src+":notes"), windows.GENERIC_WRITE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	r, err := BrowserMerge(t.Context(), src, dst, true, "overwrite", nil)
	windows.CloseHandle(h)
	if err == nil || !strings.Contains(err.Error(), "附加数据流") || r.Backup != "" || r.Copied != 0 {
		t.Fatalf("unreadable stream did not prevent publication: %+v %v", r, err)
	}
	requireMovedSource(t, src, "new")
	requireMovedSource(t, src+":notes", "new metadata")
	requireMovedSource(t, dst, "old")
	requireMovedSource(t, dst+":notes", "old metadata")

	// Retry as a copy. The original and the replacement backup must both
	// retain their own streams independently of the published copy.
	r, err = BrowserMerge(t.Context(), src, dst, false, "overwrite", nil)
	if err != nil || len(r.Changes) != 1 || r.Changes[0].Backup == "" {
		t.Fatalf("retry failed: %+v %v", r, err)
	}
	requireMovedSource(t, src+":notes", "new metadata")
	requireMovedSource(t, dst+":notes", "new metadata")
	requireMovedSource(t, r.Changes[0].Backup+":notes", "old metadata")
}
