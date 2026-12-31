package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCaptionCatalog(t *testing.T) {
	for id, c := range captionCatalog {
		if c.Size < 1 || c.Label == "" || len(c.Files) == 0 {
			t.Fatal(id)
		}
		for _, f := range c.Files {
			if len(f.Hash) != 64 || f.Size <= 0 || !strings.HasPrefix(f.URL, "https://") || !filepath.IsLocal(f.Name) || filepath.Base(f.Name) != f.Name {
				t.Fatal(id, f.Name)
			}
		}
	}
	b := &fileBrowser{dataDir: t.TempDir()}
	e := newCaptionEngine(b.dataDir)
	if e.assets.start(e, []string{"../../bad"}, false, "") == nil || e.assets.start(e, []string{"py", "py"}, false, "") == nil {
		t.Fatal("invalid install accepted")
	}
	if b.captionAssets(e, "assets-link", "py", "https://example.com", nil) == nil {
		t.Fatal("arbitrary download")
	}
}

func TestCaptionDownloadResumeAndVerify(t *testing.T) {
	for _, resume := range []bool{false, true} {
		t.Run(fmt.Sprint(resume), func(t *testing.T) {
			const full = "caption test data"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Range") != "bytes=4-" {
					t.Errorf("bad range")
				}
				if resume {
					w.Header().Set("Content-Range", fmt.Sprintf("bytes 4-%d/%d", len(full)-1, len(full)))
					w.WriteHeader(206)
					fmt.Fprint(w, full[4:])
				} else {
					fmt.Fprint(w, full)
				}
			}))
			defer server.Close()
			dest := t.TempDir()
			temp := filepath.Join(dest, "test.part")
			if err := os.WriteFile(temp, []byte(full[:4]), 0600); err != nil {
				t.Fatal(err)
			}
			f := captionAsset{Name: "model.bin", URL: server.URL, Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(full))), Size: int64(len(full))}
			a := &captionInstaller{}
			if err := a.download(context.Background(), temp, f, 0); err != nil {
				t.Fatal(err)
			}
			if err := unpackCaptionAsset(context.Background(), temp, dest, f); err != nil {
				t.Fatal(err)
			}
			f.Hash = strings.Repeat("0", 64)
			if err := unpackCaptionAsset(context.Background(), temp, dest, f); !errors.Is(err, errCaptionHash) {
				t.Fatal("invalid model accepted")
			}
		})
	}
}
func TestCaptionManualInstall(t *testing.T) {
	root := t.TempDir()
	body := []byte("synthetic model data")
	f := captionAsset{Name: "model.bin", Size: int64(len(body)), Hash: fmt.Sprintf("%x", sha256.Sum256(body))}
	c := captionComponent{ID: "fixture", Files: []captionAsset{f}}
	captionCatalog[c.ID] = c
	defer delete(captionCatalog, c.ID)
	a := &captionInstaller{}
	folder := filepath.Join(root, "offline", c.ID)
	if err := os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(folder, f.Name)
	if err := os.WriteFile(src, bytes.Repeat([]byte("x"), len(body)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.install(context.Background(), root, c, true); !errors.Is(err, errCaptionHash) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, c.ID)); !os.IsNotExist(err) {
		t.Fatal("invalid asset published")
	}
	if err := os.WriteFile(src, body, 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.install(context.Background(), root, c, true); err != nil {
		t.Fatal(err)
	}
	if !captionInstalled(root, c.ID) {
		t.Fatal("missing installation")
	}
	if err := a.install(context.Background(), root, c, true); err == nil {
		t.Fatal("overwrote existing component")
	}
	if got, err := os.ReadFile(src); err != nil || !bytes.Equal(got, body) {
		t.Fatal("user files modified")
	}
}
func TestCaptionArchiveTraversal(t *testing.T) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	if _, err := z.Create("../outside"); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	name := filepath.Join(root, "a.whl")
	if err := os.WriteFile(name, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	f := captionAsset{Name: "a.whl", Hash: fmt.Sprintf("%x", sha256.Sum256(buf.Bytes())), Size: int64(buf.Len())}
	if err := unpackCaptionAsset(context.Background(), name, filepath.Join(root, "stage"), f); err == nil {
		t.Fatal("archive escaped")
	}
}
