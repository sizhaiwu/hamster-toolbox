package toolbox

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestMetadataShortcutFormats(t *testing.T) {
	const shortcut = "[InternetShortcut]\r\nURL=https://example.invalid/\r\n"
	wide := func(text string, order binary.ByteOrder) []byte {
		var b bytes.Buffer
		if err := binary.Write(&b, order, utf16.Encode([]rune(text))); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	for _, tc := range []struct {
		name string
		data []byte
		want bool
	}{
		{"comment", []byte("; 描述\r\n" + shortcut), true},
		{"utf16-le", wide("\ufeff; 说明\r\n"+shortcut, binary.LittleEndian), true},
		{"utf16-be", wide("\ufeff"+shortcut, binary.BigEndian), true},
		{"utf16-no-bom", wide(shortcut, binary.LittleEndian), true},
		{"long-id-list", []byte("[InternetShortcut]\r\nIDList=" + strings.Repeat("a", 5000) + "\r\nURL=https://example.invalid/"), true},
		{"wrong-section", []byte("[InternetShortcut]\n[Other]\nURL=https://example.invalid/"), false},
		{"commented-url", []byte("[InternetShortcut]\n;URL=https://example.invalid/"), false},
		{"invalid-utf16", []byte("\xff\xfe" + shortcut), false},
		{"jpeg", []byte("\xff\xd8\xff\xe1\r\n" + shortcut), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "sample.jpg")
			file(t, path, tc.data)
			if got := isMetadataShortcut(path, int64(len(tc.data))); got != tc.want {
				t.Fatalf("isMetadataShortcut() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestMetadataOnlyShortcutsSkipped(t *testing.T) {
	for _, workers := range []int{1, 2} {
		c := DefaultConfig()
		c.Tool, c.Root, c.MetadataTypes, c.Workers = "exif", t.TempDir(), "images", workers
		c.Exiftool, _ = os.Executable()
		for _, name := range []string{"33.jpg", "34.jpg"} {
			file(t, filepath.Join(c.Root, name), []byte(metadataShortcutSample))
		}
		ctx := context.Background()
		p, err := BuildPlan(ctx, c, quiet)
		if err != nil || len(p.Items) != 2 {
			t.Fatal(p, err)
		}
		for _, it := range p.Items {
			if it.Target != "" || !strings.Contains(it.Conflict, "网址快捷方式") {
				t.Fatal(it)
			}
		}
		if got := Execute(ctx, p, quiet, progress); got != (Result{Skipped: 2}) {
			t.Fatalf("workers=%d: result %+v", workers, got)
		}
		for _, it := range p.Items {
			if data, err := os.ReadFile(it.Source); err != nil || string(data) != metadataShortcutSample {
				t.Fatalf("source modified: %s (%v)", it.Source, err)
			}
		}
		if _, err := os.Stat(p.Config.Output); !os.IsNotExist(err) {
			t.Fatalf("unexpected output %q, stat error: %v", p.Config.Output, err)
		}
	}
}
