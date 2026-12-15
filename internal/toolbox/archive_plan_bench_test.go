package toolbox

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Compare only conflict checking on the same directory. The previous
// per-item check remains in use at execution time.
func BenchmarkArchiveOutputChecks(b *testing.B) {
	dir := b.TempDir()
	items := make([]Item, 512)
	for i := range items {
		items[i].Target = filepath.Join(dir, fmt.Sprintf("F_%03d.7z.001", len(items)+i+1))
		for v := 1; v <= 8; v++ {
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("F_%03d.7z.%03d", i+1, v)), nil, 0600); err != nil {
				b.Fatal(err)
			}
		}
	}
	b.Run("PerItem", func(b *testing.B) {
		for b.Loop() {
			for i := range items {
				if err := archiveOutputConflict(items[i].Target); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
	b.Run("Indexed", func(b *testing.B) {
		for b.Loop() {
			markArchiveOutputConflicts(dir, items)
			for _, it := range items {
				if it.Conflict != "" {
					b.Fatal(it)
				}
			}
		}
	})
}

// Time an entire preview, including the safety snapshots for every eligible
// resource. Creating fixtures and running 7-Zip are outside the timed region.
func BenchmarkArchivePreview(b *testing.B) {
	const sources = 512
	for _, tc := range []struct {
		name     string
		volumes  int
		conflict bool
	}{
		{"NewOutput", 0, false},
		{"Append", 8, false},
		{"Rescan", 8, true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			c := DefaultConfig()
			c.Root = b.TempDir()
			c.Tool = "archive"
			c.SevenZip, _ = os.Executable()
			out := filepath.Join(c.Root, "0utput_7z")
			if tc.volumes > 0 {
				if err := os.Mkdir(out, 0700); err != nil {
					b.Fatal(err)
				}
			}
			if !tc.conflict && tc.volumes > 0 {
				c.ArchiveFileStart = sources + 1
			}
			for i := 1; i <= sources; i++ {
				if err := os.WriteFile(filepath.Join(c.Root, fmt.Sprintf("sample-%03d.txt", i)), []byte("example"), 0600); err != nil {
					b.Fatal(err)
				}
				for v := 1; v <= tc.volumes; v++ {
					if err := os.WriteFile(filepath.Join(out, fmt.Sprintf("F_%03d.7z.%03d", i, v)), nil, 0600); err != nil {
						b.Fatal(err)
					}
				}
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				p, err := BuildPlan(context.Background(), c, func(string) {})
				if err != nil {
					b.Fatal(err)
				}
				if len(p.Items) != sources {
					b.Fatalf("unexpected item count: %d", len(p.Items))
				}
				for _, it := range p.Items {
					if (it.Conflict != "") != tc.conflict {
						b.Fatalf("unexpected conflict: %+v", it)
					}
				}
			}
		})
	}
}
