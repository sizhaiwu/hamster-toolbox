package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

func TestBrowserSizedThumbnails(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "landscape.jpg")
	if err := os.WriteFile(file, testBinJPEG(t, 1600, 800), 0600); err != nil {
		t.Fatal(err)
	}
	request := func(path, size string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "/files/thumb?path="+url.QueryEscape(path)+size, nil)
		r.AddCookie(&http.Cookie{Name: "hamster_files_" + b.cookieTag, Value: b.localCookie})
		w := httptest.NewRecorder()
		b.local(w, r)
		return w
	}
	check := func(path, size string, width, height int) []byte {
		t.Helper()
		w := request(path, size)
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(w.Body.Bytes()))
		if w.Code != 200 || err != nil || cfg.Width != width || cfg.Height != height {
			t.Fatalf("thumbnail %s: status=%d dimensions=%dx%d error=%v", size, w.Code, cfg.Width, cfg.Height, err)
		}
		return w.Body.Bytes()
	}
	for _, side := range []int{96, 128, 192, 256, 384, 512} {
		check(file, "&size="+strconv.Itoa(side), side, side/2)
	}
	check(file, "", 640, 320)
	for _, invalid := range []string{"-1", "0", "2048", "256x256"} {
		if got := request(file, "&size="+invalid).Code; got != 400 {
			t.Fatalf("size %q returned %d", invalid, got)
		}
	}
	// A cold search cover must not allocate a full-size PNG. A direct
	// thumbnail request still works and its result can be reused by covers.
	large := filepath.Join(dir, "large.png")
	var original bytes.Buffer
	if err := png.Encode(&original, image.NewGray(image.Rect(0, 0, 2100, 1050))); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(large, original.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	if w := request(large, "&size=96&cover=1"); w.Code != http.StatusNotFound {
		t.Fatalf("unexpected cold cover response %d", w.Code)
	}
	check(large, "&size=192", 192, 96)
	check(large, "&size=96&cover=1", 96, 48)
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 400, 800))); err != nil {
		t.Fatal(err)
	}
	pngPath := filepath.Join(dir, "portrait.png")
	if err := os.WriteFile(pngPath, data.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	check(pngPath, "&size=512", 256, 512)
	small := check(pngPath, "&size=128", 64, 128)
	if !bytes.Equal(small, check(pngPath, "&size=128", 64, 128)) {
		t.Fatal("memory hit returned a different image")
	}
	b.mediaState().thumbnails.clear()
	if !bytes.Equal(small, check(pngPath, "&size=128", 64, 128)) {
		t.Fatal("disk hit returned a different image")
	}
	// A cached path must still be checked against the active share and the
	// file on disk. Revoked or missing sources cannot be fetched by key.
	b.scopes["album"], err = toolbox.NewBrowserScope(dir)
	if err != nil {
		t.Fatal(err)
	}
	guest := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/files/thumb?root=album&path=portrait.png&size=128", nil)
		b.dispatch(w, r, false, "thumb")
		return w
	}
	if w := guest(); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), small) {
		t.Fatal("valid shared thumbnail missing", w.Code)
	}
	delete(b.scopes, "album")
	if w := guest(); w.Code == 200 || bytes.Equal(w.Body.Bytes(), small) {
		t.Fatal("revoked share still exposed the thumbnail")
	}
	if err := os.Remove(pngPath); err != nil {
		t.Fatal(err)
	}
	if w := request(pngPath, "&size=128"); w.Code == 200 || bytes.Equal(w.Body.Bytes(), small) {
		t.Fatal("deleted file still exposed the thumbnail")
	}
}

func TestBrowserSizedThumbnailFallbackIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("requires ImageMagick")
	}
	// A synthetic 24-bit BMP needs the external, handle-only raster path.
	const width, height = 160, 320
	data := make([]byte, 54+3*width*height)
	copy(data, "BM")
	le := binary.LittleEndian
	le.PutUint32(data[2:], uint32(len(data)))
	le.PutUint32(data[10:], 54)
	le.PutUint32(data[14:], 40)
	le.PutUint32(data[18:], width)
	le.PutUint32(data[22:], height)
	le.PutUint16(data[26:], 1)
	le.PutUint16(data[28:], 24)
	path := filepath.Join(t.TempDir(), "vertical.bmp")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	b.content(w, httptest.NewRequest("GET", "/files/thumb?path="+url.QueryEscape(path)+"&size=192", nil), true, "thumb")
	cfg, err := jpeg.DecodeConfig(w.Body)
	if err != nil || w.Code != 200 || cfg.Width != 96 || cfg.Height != 192 {
		t.Fatalf("wrong BMP thumbnail: status=%d dimensions=%dx%d error=%v", w.Code, cfg.Width, cfg.Height, err)
	}
}

func TestBrowserThumbnailJobs(t *testing.T) {
	var jobs browserThumbnailJobs
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	leader, stopLeader := context.WithCancel(ctx)
	defer stopLeader()
	shared := make(chan context.Context, 1)
	finish := make(chan struct{})
	first, second := make(chan []byte, 1), make(chan []byte, 1)
	go func() {
		first <- jobs.load(leader, "one", func(work context.Context) []byte {
			shared <- work
			select {
			case <-work.Done():
				return nil
			case <-finish:
				return []byte("done")
			}
		})
	}()
	var work context.Context
	select {
	case work = <-shared:
	case <-ctx.Done():
		t.Fatal("thumbnail decode never started")
	}
	go func() {
		second <- jobs.load(ctx, "one", func(context.Context) []byte { return []byte("duplicate") })
	}()
	waitForUsers := func(count int) {
		t.Helper()
		for {
			jobs.mu.Lock()
			job := jobs.jobs["one"]
			ok := job != nil && job.users == count
			jobs.mu.Unlock()
			if ok {
				return
			}
			if ctx.Err() != nil {
				t.Fatalf("timed out waiting for %d users", count)
			}
			time.Sleep(time.Millisecond)
		}
	}
	waitForUsers(2)
	stopLeader()
	waitForUsers(1)
	if work.Err() != nil {
		t.Fatal("a cancelled producer also cancelled the visible consumer")
	}
	close(finish)
	for _, output := range []chan []byte{first, second} {
		select {
		case data := <-output:
			if string(data) != "done" {
				t.Fatal("same-key request missed shared result", string(data))
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for shared thumbnail")
		}
	}
	single, stop := context.WithCancel(ctx)
	defer stop()
	jobs.load(single, "one", func(work context.Context) []byte {
		stop()
		select {
		case <-work.Done():
		case <-ctx.Done():
			t.Fatal("all readers cancelled but work was not stopped")
		}
		return nil
	})
	if len(jobs.jobs) != 0 {
		t.Fatal("finished thumbnail job retained")
	}
}

func TestBrowserThumbnailConfigRefresh(t *testing.T) {
	b, err := newFileBrowser(t.TempDir(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	s := &server{dataDir: b.dataDir}
	writeLimit := func(limit int) {
		t.Helper()
		if err := s.writePreferences(preferences{Version: 1, ThumbnailCacheMB: &limit}); err != nil {
			t.Fatal(err)
		}
		if b.thumbnailConfig().limit != int64(limit)<<20 {
			t.Fatalf("cache setting %d not applied", limit)
		}
	}
	data := testBinJPEG(t, 160, 80)
	writeLimit(1)
	b.storeDiskThumbnail("old", data)
	if _, ok := b.diskThumbnail("old"); !ok {
		t.Fatal("enabled cache missed")
	}
	writeLimit(0)
	b.storeDiskThumbnail("disabled", data)
	if _, ok := b.diskThumbnail("old"); ok {
		t.Fatal("read from disabled disk cache")
	}
	writeLimit(2)
	if _, ok := b.diskThumbnail("disabled"); ok {
		t.Fatal("wrote to disabled disk cache")
	}
	generation := b.mediaState().thumbnailSettings.generation.Load()
	if err := b.clearDiskThumbnails(); err != nil {
		t.Fatal(err)
	}
	b.writeDiskThumbnail("late", data, generation)
	if _, ok := b.diskThumbnail("late"); ok {
		t.Fatal("a late decoder repopulated the cleared cache")
	}
}
