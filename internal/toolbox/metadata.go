package toolbox

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
)

const metadataVideos = ".mp4 .mov .m4v .qt .mkv .webm .avi .ts .mts .m2ts .m2t .mpg .mpeg .mpe .wmv .asf .flv"
const metadataExifVideos = ".mp4 .mov .m4v .qt"
const metadataShortcutReason = "文件实际为网址快捷方式，无法清理媒体元数据"

// Some downloads are Windows .url files with a media extension. Match the
// shortcut itself, not the extension or a URL contained in real image tags.
func isMetadataShortcut(path string, size int64) bool {
	if size < 18 || size > 64*1024 {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var buf [512]byte
	head := buf[:min(size, int64(len(buf)))]
	if _, err := io.ReadFull(f, head); err != nil {
		return false
	}
	var order binary.ByteOrder
	switch {
	case bytes.HasPrefix(head, []byte{0xff, 0xfe}) || (head[1] == 0 && head[3] == 0):
		order = binary.LittleEndian
	case bytes.HasPrefix(head, []byte{0xfe, 0xff}) || (head[0] == 0 && head[2] == 0):
		order = binary.BigEndian
	default:
		probe := bytes.TrimSpace(bytes.TrimPrefix(head, []byte("\xef\xbb\xbf")))
		if len(probe) == 0 || !strings.ContainsRune("[;#", rune(probe[0])) {
			return false
		}
	}
	// A long IDList or another section can precede URL. Only read the
	// rest of a small file after ruling out ordinary media signatures.
	if int64(len(head)) < size {
		data := make([]byte, size)
		n := copy(data, head)
		if _, err := io.ReadFull(f, data[n:]); err != nil {
			return false
		}
		head = data
	}
	var text string
	if order != nil {
		if len(head)%2 != 0 {
			return false
		}
		units := make([]uint16, len(head)/2)
		for i := range units {
			units[i] = order.Uint16(head[2*i:])
		}
		text = string(utf16.Decode(units))
	} else {
		text = string(head)
	}
	shortcut := false
	for line := range strings.SplitSeq(strings.TrimPrefix(text, "\ufeff"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			shortcut = strings.EqualFold(line, "[InternetShortcut]")
		} else if key, _, ok := strings.Cut(line, "="); !ok {
			return false
		} else if shortcut && strings.EqualFold(strings.TrimSpace(key), "URL") {
			return true
		}
	}
	return false
}

// Only inspect the header; no image decoding or re-encoding is needed.
func metadataImageExtension(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	ext := map[string]string{"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "GIF": ".gif", "BMP": ".bmp", "TIFF": ".tif", "AVIF": ".avif", "HEIC": ".heic"}[BrowserImageFormat(f)]
	if ext == "" {
		ext = filepath.Ext(path)
	}
	return ext, nil
}

func metadataExifArgs(keepCover bool) []string {
	args := []string{"-all="}
	if keepCover {
		// Copy back only the QuickTime cover, never the rest of the ItemList.
		args = append(args, "-tagsFromFile", "@", "-ItemList:CoverArt")
	}
	return args
}

func nativeMetadataArgs(c Config, it Item) []string {
	args := []string{"-charset", "filename=UTF8"}
	args = append(args, metadataExifArgs(has(it.Source, metadataExifVideos) && !c.RemoveVideoCover)...)
	return append(args, "-o", it.Target, it.Source)
}

func runMetadataExiftool(ctx context.Context, program, target string, keepCover bool) error {
	path, err := filepath.Abs(target)
	if err != nil {
		return err
	}
	if strings.ContainsAny(path, "\r\n") {
		return fmt.Errorf("ExifTool 不支持路径中的换行符")
	}
	// UTF-8 argfiles avoid the Windows command-line code page conversion.
	f, err := os.CreateTemp(filepath.Dir(path), ".toolbox-exif-*.args")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(strings.Join(metadataExifArgs(keepCover), "\n") + "\n-overwrite_original\n" + path + "\n")
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if strings.ContainsAny(program, `/\`) {
		program, err = filepath.Abs(program)
		if err != nil {
			return err
		}
	}
	_, err = runInDirectory(ctx, filepath.Dir(path), program, "-charset", "filename=UTF8", "-@", filepath.Base(f.Name()))
	return err
}

type metadataStream struct {
	Type                    string `json:"codec_type"`
	Codec                   string `json:"codec_name"`
	CodecTag                string `json:"codec_tag_string"`
	Frames                  string `json:"nb_frames"`
	Width, Height, Channels int
	SampleRate              string `json:"sample_rate"`
	Tags                    map[string]string
	Disposition             struct {
		AttachedPic     int `json:"attached_pic"`
		TimedThumbnails int `json:"timed_thumbnails"`
	}
}

func (s metadataStream) isCover() bool {
	return s.Type == "video" && s.Disposition.AttachedPic == 1 && s.Disposition.TimedThumbnails == 0
}

// FFprobe also gives unrelated Matroska image attachments (e.g. scans)
// attached_pic. Keep named artwork unless its filename identifies a cover.
func (s metadataStream) hasCoverName() bool {
	name := strings.TrimSpace(s.Tags["filename"])
	if name == "" {
		return true
	}
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	stem := strings.ToLower(strings.TrimSuffix(name, filepath.Ext(name)))
	switch strings.NewReplacer(" ", "", "_", "", "-", "").Replace(stem) {
	case "cover", "smallcover", "coverland", "smallcoverland", "folder", "front", "poster", "frontcover", "coverfront", "封面":
		return true
	}
	return false
}

type metadataChapter struct {
	StartTime string `json:"start_time"`
	EndTime   string `json:"end_time"`
}

type metadataMedia struct {
	Streams []metadataStream
	Format  struct {
		Duration  string
		StartTime string `json:"start_time"`
	}
	Chapters []metadataChapter
}

func (m metadataMedia) coverCount() int {
	count := 0
	for _, stream := range m.Streams {
		if stream.isCover() {
			count++
		}
	}
	return count
}

// The MP4 muxer generates its own chapter text track from -map_chapters.
// Exclude only an unambiguous matching chapter track, never subtitles or
// arbitrary data streams. The regenerated stream must still pass validation.
func (m metadataMedia) quickTimeChapterTrack() int {
	track := -1
	if len(m.Chapters) > 0 {
		for i, s := range m.Streams {
			if s.Type == "data" && s.Codec == "bin_data" && s.CodecTag == "text" && s.Frames == strconv.Itoa(len(m.Chapters)) {
				if track != -1 {
					return -1
				}
				track = i
			}
		}
	}
	return track
}

// Filter only the expected source streams. The output must still match this
// list exactly, including attachment roles, audio, subtitles and chapters.
func (m metadataMedia) withoutCovers() (metadataMedia, []int) {
	var omitted []int
	var kept []metadataStream
	for i, stream := range m.Streams {
		if stream.isCover() {
			omitted = append(omitted, i)
		} else {
			kept = append(kept, stream)
		}
	}
	m.Streams = kept
	return m, omitted
}

func probeMetadataMedia(ctx context.Context, exe, path string) (metadataMedia, error) {
	var m metadataMedia
	b, e := run(ctx, exe, "-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", path)
	if e != nil {
		return m, e
	}
	e = json.Unmarshal(b, &m)
	return m, e
}

func cleanMetadata(ctx context.Context, c Config, source, target string) error {
	var before metadataMedia
	video := has(source, metadataVideos)
	cleanTarget := target
	keepCover := false
	if video {
		var err error
		before, err = probeMetadataMedia(ctx, c.FFprobe, source)
		if err != nil {
			return err
		}
		covers := before.coverCount()
		keepCover = !c.RemoveVideoCover && covers != 0
		// ExifTool restores only one ItemList:CoverArt value. Stream copy
		// retains every cover and still goes through the full validation.
		if !has(source, metadataExifVideos) || (keepCover && covers > 1) {
			return remuxMetadata(ctx, c, source, target, before)
		}
		if c.RemoveVideoCover {
			before, _ = before.withoutCovers()
		}
	} else {
		ext, err := metadataImageExtension(source)
		if err != nil {
			return err
		}
		if !strings.EqualFold(ext, filepath.Ext(target)) {
			// ExifTool chooses its writer from the extension. Use the real format
			// only for the private working copy, preserving the public filename.
			cleanTarget = target + ".metadata" + ext
			defer os.Remove(cleanTarget)
		}
	}
	if err := publishContext(ctx, source, cleanTarget); err != nil {
		return err
	}
	if err := runMetadataExiftool(ctx, c.Exiftool, cleanTarget, keepCover); err != nil {
		return err
	}
	if cleanTarget != target {
		return browserMoveNoReplace(cleanTarget, target)
	}
	if !video {
		return nil
	}
	return verifyMetadataOutput(ctx, c.FFprobe, target, before)
}

func remuxMetadata(ctx context.Context, c Config, source, target string, before metadataMedia) error {
	args := []string{"-hide_banner", "-loglevel", "error", "-nostdin", "-xerror", "-n", "-i", source, "-map", "0", "-copy_unknown", "-c", "copy", "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "0", "-fflags", "+bitexact", "-metadata", "encoder=", "-metadata", "service_name=", "-metadata", "service_provider="}
	matroska := has(source, ".mkv .webm")
	if c.RemoveVideoCover || matroska {
		original := before.Streams
		var omitted []int
		before, omitted = before.withoutCovers()
		for _, i := range omitted {
			args = append(args, "-map", "-0:"+strconv.Itoa(i))
			if !c.RemoveVideoCover || (matroska && !original[i].hasCoverName()) {
				// Matroska stores covers as attachments. Mapping the packet as
				// a video stream would turn the cover into a second video track.
				// Use a private path, never a filename supplied by the container.
				art := target + ".cover-" + strconv.Itoa(i)
				if _, err := run(ctx, c.FFmpeg, "-v", "error", "-nostdin", "-n", "-i", source, "-map", "0:"+strconv.Itoa(i), "-c", "copy", "-frames", "1", "-f", "data", art); err != nil {
					return err
				}
				args = append(args, "-attach", art)
				before.Streams = append(before.Streams, original[i])
			}
		}
	}
	chapterTrack := -1
	if has(source, metadataExifVideos) {
		chapterTrack = before.quickTimeChapterTrack()
		if chapterTrack >= 0 {
			args = append(args, "-map", "-0:"+strconv.Itoa(chapterTrack))
		}
	}
	streamIndex := 0
	for i, stream := range before.Streams {
		if i == chapterTrack {
			continue
		}
		// Restore only presentation tags. Descriptive titles, comments and authors
		// are deliberately not copied back with the streams.
		for _, key := range []string{"language", "rotate", "stereo_mode", "alpha_mode", "filename", "mimetype"} {
			if value := stream.Tags[key]; value != "" {
				args = append(args, "-metadata:s:"+strconv.Itoa(streamIndex), key+"="+value)
			}
		}
		streamIndex++
	}
	for i := range before.Chapters {
		args = append(args, "-map_metadata:c:"+strconv.Itoa(i), "-1")
		if chapterTrack >= 0 {
			// An empty MP4 chapter title can make FFmpeg identify the first
			// cover as a timed thumbnail. Keep neutral numbers, not old titles.
			args = append(args, "-metadata:c:"+strconv.Itoa(i), "title="+strconv.Itoa(i+1))
		}
	}
	args = append(args, target)
	if _, e := run(ctx, c.FFmpeg, args...); e != nil {
		return fmt.Errorf("原容器无法完成流复制清理，未转码且保留原件：%w", e)
	}
	return verifyMetadataOutput(ctx, c.FFprobe, target, before)
}

func verifyMetadataOutput(ctx context.Context, probe, target string, before metadataMedia) error {
	after, e := probeMetadataMedia(ctx, probe, target)
	if e != nil {
		return e
	}
	return validateMetadataCopy(before, after)
}

func metadataSeconds(value string) (float64, bool) {
	n, err := strconv.ParseFloat(value, 64)
	return n, err == nil && !math.IsInf(n, 0) && !math.IsNaN(n)
}

func metadataDurationMatches(source, result string) bool {
	// Some containers report no duration. Never accept a missing output
	// measurement if the original duration was known.
	if result == "" || result == "N/A" {
		return source == "" || source == "N/A"
	}
	d2, ok := metadataSeconds(result)
	if !ok || d2 <= 0 {
		return false
	}
	if source == "" || source == "N/A" {
		return true
	}
	d1, ok := metadataSeconds(source)
	return ok && d1 > 0 && math.Abs(d1-d2) <= math.Max(1, d1*0.005)
}

func metadataChaptersMatch(before, after metadataMedia) bool {
	if len(before.Chapters) != len(after.Chapters) {
		return false
	}
	if len(before.Chapters) == 0 {
		return true
	}
	// A remux can rebase all timestamps to a new container origin. Accept
	// either unchanged chapter times or that same offset for every boundary.
	start1, ok1 := metadataSeconds(before.Format.StartTime)
	start2, ok2 := metadataSeconds(after.Format.StartTime)
	same, rebased := true, ok1 && ok2
	const tolerance = 0.05 // seconds, allow rounding to container ticks
	for i, a := range before.Chapters {
		b := after.Chapters[i]
		s1, valid1 := metadataSeconds(a.StartTime)
		e1, valid2 := metadataSeconds(a.EndTime)
		s2, valid3 := metadataSeconds(b.StartTime)
		e2, valid4 := metadataSeconds(b.EndTime)
		if !valid1 || !valid2 || !valid3 || !valid4 || e1 < s1 || e2 < s2 {
			return false
		}
		same = same && math.Abs(s2-s1) <= tolerance && math.Abs(e2-e1) <= tolerance
		rebased = rebased && math.Abs((s2-start2)-(s1-start1)) <= tolerance && math.Abs((e2-start2)-(e1-start1)) <= tolerance
		if !same && !rebased {
			return false
		}
	}
	return true
}

func validateMetadataCopy(before, after metadataMedia) error {
	if len(before.Streams) != len(after.Streams) || len(before.Chapters) != len(after.Chapters) {
		return fmt.Errorf("清理后轨道或章节数量变化，保留原件")
	}
	for i, a := range before.Streams {
		b := after.Streams[i]
		if a.Type != b.Type || a.Codec != b.Codec || a.Disposition != b.Disposition || a.Width != b.Width || a.Height != b.Height || a.Channels != b.Channels || a.SampleRate != b.SampleRate {
			return fmt.Errorf("清理后轨道参数变化，保留原件")
		}
		if (a.Type == "attachment" || a.isCover()) && (a.Tags["filename"] != b.Tags["filename"] || a.Tags["mimetype"] != b.Tags["mimetype"]) {
			return fmt.Errorf("清理后轨道参数变化，保留原件")
		}
	}
	if !metadataChaptersMatch(before, after) {
		return fmt.Errorf("清理后章节时间变化，保留原件")
	}
	if !metadataDurationMatches(before.Format.Duration, after.Format.Duration) {
		return fmt.Errorf("清理后时长不符合预期，保留原件")
	}
	return nil
}
