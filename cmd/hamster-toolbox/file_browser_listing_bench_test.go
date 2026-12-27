package main

import (
	"fmt"
	"math/rand/v2"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// BenchmarkExplorerSort isolates name ordering from filesystem latency.
func BenchmarkExplorerSort(b *testing.B) {
	rng := rand.New(rand.NewPCG(11, 77))
	input := make([]browserEntry, 5000)
	for i, n := range rng.Perm(len(input)) {
		input[i] = browserEntry{Name: fmt.Sprintf("Clip-%d.mp4", n+1)}
	}
	items := make([]browserEntry, len(input))
	b.ReportAllocs()
	for b.Loop() {
		copy(items, input)
		sortBrowserEntries(items, "name", "asc")
		if items[0].Name != "Clip-1.mp4" || items[len(items)-1].Name != "Clip-5000.mp4" {
			b.Fatal("incorrect natural order")
		}
	}
}

func BenchmarkExplorerFolderPage(b *testing.B) {
	root, err := toolbox.CanonicalResourcePath(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	for i := 1; i <= 5000; i++ {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprintf("目录-%d", i)), 0700); err != nil {
			b.Fatal(err)
		}
	}
	fb, err := newFileBrowser(b.TempDir(), "benchmark")
	if err != nil {
		b.Fatal(err)
	}
	for _, force := range []bool{true, false} {
		b.Run(fmt.Sprintf("Force=%v", force), func(b *testing.B) {
			req := browserListRequest{Path: root, Live: true, Sort: "name", Order: "desc", PageSize: 1000, Force: force}
			r := httptest.NewRequest("POST", "/files/api/list", nil)
			fb.listDirectory(httptest.NewRecorder(), r, true, req)
			b.ReportAllocs()
			for b.Loop() {
				w := httptest.NewRecorder()
				fb.listDirectory(w, r, true, req)
				if w.Code != 200 || !strings.Contains(w.Body.String(), "目录-5000") {
					b.Fatal("missing first folder", w.Code)
				}
			}
		})
	}
}

// BenchmarkExplorerListing measures the directory handler, including fresh
// mutation references and JSON output. File creation and warmup are untimed.
func BenchmarkExplorerListing(b *testing.B) {
	root := b.TempDir()
	for i := 1; i <= 5000; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("Clip-%d.mp4", i)), nil, 0600); err != nil {
			b.Fatal(err)
		}
	}
	fb, err := newFileBrowser(b.TempDir(), "benchmark")
	if err != nil {
		b.Fatal(err)
	}
	scope, err := toolbox.NewBrowserScope(root)
	if err != nil {
		b.Fatal(err)
	}
	fb.scopes["fixture"] = scope
	for _, tc := range []struct {
		name   string
		local  bool
		search string
		warm   bool
		want   string
	}{
		{"LocalSelective", true, "clip-4989", false, "Clip-4989.mp4"},
		{"SharedSelective", false, "clip-4989", false, "Clip-4989.mp4"},
		{"LocalFull", true, "", false, "Clip-1.mp4"},
		{"LocalPage2", true, "", true, "Clip-51.mp4"},
	} {
		b.Run(tc.name, func(b *testing.B) {
			r := httptest.NewRequest("POST", "/files/api/list?root=fixture", nil)
			req := browserListRequest{Sort: "name", Order: "asc", Search: tc.search, PageSize: 50, Force: !tc.warm}
			if tc.local {
				req.Path = root
			}
			fb.listDirectory(httptest.NewRecorder(), r, tc.local, req)
			if tc.warm {
				req.Offset = 50
			}
			b.ReportAllocs()
			for b.Loop() {
				w := httptest.NewRecorder()
				fb.listDirectory(w, r, tc.local, req)
				if w.Code != 200 || !strings.Contains(w.Body.String(), tc.want) {
					b.Fatal(w.Code, w.Body.String())
				}
			}
		})
	}
}
