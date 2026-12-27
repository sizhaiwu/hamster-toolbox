package toolbox

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestMetadataVideoTiming(t *testing.T) {
	for _, bad := range []string{"", "N/A", "broken", "NaN", "Inf", "-1", "0", "30"} {
		if metadataDurationMatches("10", bad) || metadataDurationMatches(bad, "10") && bad != "" && bad != "N/A" {
			t.Errorf("accepted invalid or changed duration %q", bad)
		}
	}
	if !metadataDurationMatches("", "") || !metadataDurationMatches("10", "10.02") {
		t.Fatal("unknown or rounded duration rejected")
	}
	source := metadataMedia{Chapters: []metadataChapter{{"1.4", "2.4"}, {"2.4", "4.4"}}}
	source.Format.StartTime = "1.4"
	result := metadataMedia{Chapters: []metadataChapter{{"0", "1"}, {"1", "3.001"}}}
	result.Format.StartTime = "0"
	if err := validateMetadataCopy(source, result); err != nil {
		t.Fatal("valid timestamp rebase rejected", err)
	}
	for _, end := range []string{"0.5", "2.5", "4.4", "NaN", ""} {
		result.Chapters[1].EndTime = end
		if validateMetadataCopy(source, result) == nil {
			t.Errorf("changed chapter end %q was accepted", end)
		}
	}
}

func TestMetadataMatroskaCoverNames(t *testing.T) {
	for _, name := range []string{"", "cover.jpg", "Small_Cover.png", "COVER_LAND.JPG", "small_cover_land.png", "folder.jpg", "Front.jpeg", "poster.PNG", "封面.jpg", "scan.png", "booklet.jpg", "front-page.png"} {
		art := metadataStream{Tags: map[string]string{"filename": name}}
		want := name != "scan.png" && name != "booklet.jpg" && name != "front-page.png"
		if art.hasCoverName() != want {
			t.Errorf("unexpected classification for %q", name)
		}
	}
}

func TestMetadataMixedArtworkIntegration(t *testing.T) {
	if os.Getenv("TOOLBOX_INTEGRATION") != "1" {
		t.Skip("set TOOLBOX_INTEGRATION=1")
	}
	ctx := context.Background()
	c := integrationConfig(t)
	dir := t.TempDir()
	ffmpeg := func(args ...string) []byte {
		t.Helper()
		output, err := run(ctx, c.FFmpeg, append([]string{"-v", "error", "-nostdin", "-n"}, args...)...)
		if err != nil {
			t.Fatal(err)
		}
		return output
	}
	video, art, scan := filepath.Join(dir, "sample.mp4"), filepath.Join(dir, "cover.jpg"), filepath.Join(dir, "scan.png")
	sub, chapters, notes := filepath.Join(dir, "sub.srt"), filepath.Join(dir, "chapters.txt"), filepath.Join(dir, "notes.txt")
	ffmpeg("-f", "lavfi", "-i", "testsrc2=s=144x96:r=10", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", "-c:v", "libx264", "-c:a", "aac", video)
	ffmpeg("-f", "lavfi", "-i", "color=c=yellow:s=56x44", "-frames:v", "1", "-threads", "1", art)
	ffmpeg("-f", "lavfi", "-i", "color=c=green:s=68x68", "-frames:v", "1", "-threads", "1", scan)
	file(t, sub, []byte("1\n00:00:00,100 --> 00:00:01,900\nSubtitle\n"))
	file(t, chapters, []byte(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1200\ntitle=private\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1200\nEND=2000\ntitle=private\n"))
	file(t, notes, []byte("non-image attachment"))
	for _, ext := range []string{"mp4", "mkv"} {
		t.Run(ext, func(t *testing.T) {
			c.Tool, c.Root, c.MetadataTypes = "exif", t.TempDir(), "videos"
			source := filepath.Join(c.Root, "mixed."+ext)
			args := []string{"-i", video, "-i", chapters, "-i", sub}
			if ext == "mp4" {
				args = append(args, "-i", art, "-i", scan)
			}
			args = append(args, "-map", "0", "-map", "0:a", "-map", "2:s", "-map_chapters", "1", "-c", "copy", "-metadata", "title=private", "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn")
			if ext == "mp4" {
				args = append(args, "-map", "3:v", "-map", "4:v", "-c:s", "mov_text", "-disposition:v:1", "attached_pic", "-disposition:v:2", "attached_pic")
			} else {
				args = append(args, "-attach", art, "-metadata:s:t:0", "mimetype=image/jpeg", "-attach", notes, "-metadata:s:t:1", "mimetype=text/plain", "-attach", scan, "-metadata:s:t:2", "mimetype=image/png")
			}
			ffmpeg(append(args, source)...)
			original, err := os.ReadFile(source)
			if err != nil {
				t.Fatal(err)
			}
			before, err := probeMetadataMedia(ctx, c.FFprobe, source)
			if err != nil || before.coverCount() != 2 || len(before.Chapters) != 2 {
				t.Fatal("invalid fixture", before, err)
			}
			for _, remove := range []bool{false, true} {
				c.Output, c.RemoveVideoCover = t.TempDir(), remove
				p, err := BuildPlan(ctx, c, quiet)
				if err != nil || len(p.Items) != 1 {
					t.Fatal(p, err)
				}
				commands, commandErr := NativeCommands(ctx, p.Config, p.Items[0])
				if ext == "mp4" && remove {
					if commandErr != nil || len(commands) != 1 {
						t.Fatal("single-step removal should remain available", commandErr)
					}
				} else if commandErr == nil || !strings.Contains(commandErr.Error(), "CLI") {
					t.Fatal("unsafe single-step command offered", commands, commandErr)
				}
				if r := Execute(ctx, p, func(s string) { t.Log(s) }, progress); r.Success != 1 || r.Failed != 0 {
					t.Fatal(remove, r)
				}
				dst := p.Items[0].Target
				after, err := probeMetadataMedia(ctx, c.FFprobe, dst)
				if err != nil || len(after.Chapters) != 2 || !metadataChaptersMatch(before, after) {
					t.Fatal(remove, after, err)
				}
				// Compare every retained A/V, subtitle and artwork packet. MKV's
				// named scan is an illustration, MP4's second picture is a cover.
				hash := func(path string, media metadataMedia, dropCovers bool) []byte {
					a := []string{"-i", path, "-map", "0:V", "-map", "0:a", "-map", "0:s"}
					for i, stream := range media.Streams {
						if stream.isCover() && (!dropCovers || filepath.Base(stream.Tags["filename"]) == "scan.png") {
							a = append(a, "-map", "0:"+strconv.Itoa(i))
						}
					}
					return ffmpeg(append(a, "-c", "copy", "-f", "streamhash", "-hash", "sha256", "-")...)
				}
				if h := hash(source, before, remove); len(h) == 0 || !bytes.Equal(h, hash(dst, after, false)) {
					t.Fatalf("remove=%v: retained packet data changed", remove)
				}
				if ext == "mkv" {
					dump := filepath.Join(t.TempDir(), "notes.txt")
					ffmpeg("-dump_attachment:t:0", dump, "-i", dst, "-map", "0:0", "-c", "copy", "-f", "null", "-")
					if b, err := os.ReadFile(dump); err != nil || string(b) != "non-image attachment" {
						t.Fatal("attachment changed", err)
					}
				}
				if b, err := os.ReadFile(source); err != nil || !bytes.Equal(b, original) {
					t.Fatal("source changed", err)
				}
			}
		})
	}
}
