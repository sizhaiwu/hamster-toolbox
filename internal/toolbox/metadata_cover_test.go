package toolbox

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const metadataShortcutSample = "[{000214A0-0000-0000-C000-000000000046}]\r\nProp3=19,2\r\n[InternetShortcut]\r\nIDList=\r\nURL=https://example.invalid/\r\n"

func TestMetadataShortcutSelection(t *testing.T) {
	c := DefaultConfig()
	c.Tool, c.Root, c.MetadataTypes = "exif", t.TempDir(), "images"
	c.Exiftool, _ = os.Executable()
	file(t, filepath.Join(c.Root, "33.jpg"), []byte(metadataShortcutSample))
	file(t, filepath.Join(c.Root, "34.jpg"), []byte("\xef\xbb\xbf[internetshortcut]\nurl=https://example.invalid/"))
	file(t, filepath.Join(c.Root, "image.jpg"), []byte("\xff\xd8\xff\xe1\n"+metadataShortcutSample))
	p, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != 3 {
		t.Fatal(p, err)
	}
	for _, it := range p.Items {
		if strings.Contains(it.Conflict, "网址快捷方式") != (filepath.Base(it.Source) != "image.jpg") {
			t.Fatal(it)
		}
	}
}

func TestMetadataCoverValidation(t *testing.T) {
	track := metadataStream{Type: "video", Codec: "mjpeg"}
	cover := track
	cover.Disposition.AttachedPic = 1
	timed := cover
	timed.Disposition.TimedThumbnails = 1
	src := metadataMedia{Streams: []metadataStream{track, cover, timed, {Type: "audio"}, {Type: "subtitle"}, {Type: "attachment"}, cover}}
	want, omitted := src.withoutCovers()
	if !reflect.DeepEqual(omitted, []int{1, 6}) || len(want.Streams) != 5 || len(src.Streams) != 7 {
		t.Fatal(want, omitted)
	}
	if validateMetadataCopy(src, want) == nil {
		t.Fatal("missing cover accepted in preserve mode")
	}
	bad := want
	bad.Streams = want.Streams[:4]
	if validateMetadataCopy(want, bad) == nil {
		t.Fatal("missing attachment accepted in removal mode")
	}
	bad.Streams = append([]metadataStream(nil), want.Streams...)
	bad.Streams[1] = cover
	if validateMetadataCopy(want, bad) == nil {
		t.Fatal("changed timed thumbnail accepted")
	}
}

func TestMetadataVideoCoverIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("set TOOLBOX_INTEGRATION=1")
	}
	ctx := context.Background()
	base := integrationConfig(t)
	video, cover := filepath.Join(t.TempDir(), "source.mp4"), filepath.Join(t.TempDir(), "cover.jpg")
	if _, err := run(ctx, base.FFmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=12", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1", "-c:v", "libx264", "-c:a", "aac", video); err != nil {
		t.Fatal(err)
	}
	if _, err := run(ctx, base.FFmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=yellow:size=64x64", "-frames:v", "1", "-threads", "1", cover); err != nil {
		t.Fatal(err)
	}
	for _, ext := range []string{"mp4", "mkv"} {
		t.Run(ext, func(t *testing.T) {
			c := base
			c.Tool, c.Root, c.MetadataTypes = "exif", t.TempDir(), "all"
			src := filepath.Join(c.Root, "封面 (12)."+ext)
			file(t, filepath.Join(c.Root, "33.jpg"), []byte(metadataShortcutSample))
			args := []string{"-v", "error", "-i", video}
			if ext == "mp4" {
				args = append(args, "-i", cover, "-map", "0", "-map", "1:v", "-disposition:v:1", "attached_pic")
			} else {
				args = append(args, "-map", "0", "-attach", cover, "-metadata:s:t:0", "mimetype=image/jpeg", "-metadata:s:t:0", "filename=cover.jpg")
			}
			if _, err := run(ctx, c.FFmpeg, append(args, "-c", "copy", "-metadata", "title=synthetic-marker", src)...); err != nil {
				t.Fatal(err)
			}
			original, err := os.ReadFile(src)
			if err != nil {
				t.Fatal(err)
			}
			hash := func(path string, remove bool) []byte {
				t.Helper()
				maps := []string{"-map", "0:0", "-map", "0:1"}
				if !remove {
					maps = append(maps, "-map", "0:2")
				}
				a := append([]string{"-v", "error", "-i", path}, maps...)
				h, err := run(ctx, c.FFmpeg, append(a, "-c", "copy", "-f", "streamhash", "-hash", "sha256", "-")...)
				if err != nil || len(h) == 0 {
					t.Fatal(err)
				}
				return h
			}
			for _, remove := range []bool{false, true} {
				c.Output, c.RemoveVideoCover = t.TempDir(), remove
				p, err := BuildPlan(ctx, c, quiet)
				if err != nil || len(p.Items) != 2 || p.Config.RemoveVideoCover != remove {
					t.Fatal(p, err)
				}
				r := Execute(ctx, p, func(s string) { t.Log(s) }, progress)
				if r.Success != 1 || r.Skipped != 1 || r.Failed != 0 {
					t.Fatalf("remove=%v result=%+v", remove, r)
				}
				dst := filepath.Join(p.Config.Output, filepath.Base(src))
				m, err := probeMetadataMedia(ctx, c.FFprobe, dst)
				if err != nil || (remove && len(m.Streams) != 2) || (!remove && (len(m.Streams) != 3 || !m.Streams[2].isCover())) {
					t.Fatal(remove, m, err)
				}
				tags, err := run(ctx, c.FFprobe, "-v", "error", "-show_entries", "format_tags=title", "-of", "json", dst)
				if err != nil || bytes.Contains(tags, []byte("synthetic-marker")) {
					t.Fatal(string(tags), err)
				}
				if !bytes.Equal(hash(src, remove), hash(dst, remove)) {
					t.Fatal("retained stream contents changed")
				}
				if _, err := os.Stat(filepath.Join(p.Config.Output, "33.jpg")); !os.IsNotExist(err) {
					t.Fatal("shortcut should have no output", err)
				}
			}
			if after, err := os.ReadFile(src); err != nil || !bytes.Equal(original, after) {
				t.Fatal("source changed", err)
			}
		})
	}
}
