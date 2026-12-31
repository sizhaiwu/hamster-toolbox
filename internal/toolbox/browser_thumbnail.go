package toolbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

type thumbnailBuffer struct {
	bytes.Buffer
	limit int
}

const browserMediaFormats = "mov,matroska,webm,avi,mpegts,mpeg,mpegvideo,flv,asf,ogg,mxf,rm,nut,mp3,aac,wav,flac"

// Avoid probing unrelated tools (including external desktop apps) per frame.
func BrowserFFmpegProgram() string { return detectProgram("ffmpeg", "ffmpeg") }

func (b *thumbnailBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if b.Len() < b.limit {
		b.Buffer.Write(p[:min(len(p), b.limit-b.Len())])
	}
	return n, nil
}

func browserVideoFrame(ctx context.Context, program string, input *os.File) ([]byte, error) {
	return BrowserVideoPoster(ctx, program, input, 0, false)
}

// Only remember the last legacy build so a whole list won't repeatedly
// launch a second process to discover that fd: is unavailable.
var legacyThumbnailFFmpeg atomic.Pointer[string]

func BrowserSmallVideoThumbnail(ctx context.Context, program string, input *os.File) ([]byte, error) {
	return BrowserVideoPoster(ctx, program, input, 0, true)
}

// BrowserVideoPoster uses a known duration in seconds to skip repeated intros.
// Zero means unknown. A stale duration or a failed seek must not prevent the
// original short-clip and fast list-preview fallbacks on the same open file.
func BrowserVideoPoster(ctx context.Context, program string, input *os.File, duration float64, small bool) ([]byte, error) {
	seeks := browserFrameSeeks(duration, small)
	if previous := legacyThumbnailFFmpeg.Load(); previous == nil || *previous != program {
		data, err := browserVideoFrameFD(ctx, program, input, small, seeks)
		if !browserFDUnavailable(err) || ctx.Err() != nil {
			return data, err
		}
		legacyThumbnailFFmpeg.Store(&program)
	}
	return browserVideoFrameHTTP(ctx, program, input, small, seeks)
}

func browserFrameSeeks(duration float64, small bool) []string {
	first := "1"
	if small {
		first = ""
	}
	if duration >= 6 && !math.IsInf(duration, 1) {
		seek := strconv.FormatFloat(min(duration/5, 300), 'f', 3, 64)
		return []string{seek, first, "0"}
	}
	return []string{first, "0"}
}

func browserFrameArgs(args []string, input, seek string, small bool) []string {
	filter := "scale=640:480:force_original_aspect_ratio=decrease"
	if small {
		filter = "scale=96:96:force_original_aspect_ratio=decrease:flags=fast_bilinear"
	}
	if seek == "" {
		args = append(args, "-probesize", "512k", "-analyzeduration", "250000")
	} else {
		args = append(args, "-ss", seek)
	}
	return append(args, "-i", input, "-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", filter, "-threads", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1")
}

func browserVideoFrameFD(ctx context.Context, program string, input *os.File, small bool, seeks []string) ([]byte, error) {
	var last error
	for _, seek := range seeks {
		if _, err := input.Seek(0, 0); err != nil {
			return nil, err
		}
		args := browserFrameArgs(browserSafeInputArgs(), "fd:", seek, small)
		cmd := exec.CommandContext(ctx, program, args...)
		hideWindow(cmd)
		cmd.Stdin = input
		out, stderr := &thumbnailBuffer{limit: 2 << 20}, &thumbnailBuffer{limit: 4096}
		cmd.Stdout, cmd.Stderr = out, stderr
		err := cmd.Run()
		if err == nil {
			if cfg, e := jpeg.DecodeConfig(bytes.NewReader(out.Bytes())); e == nil && cfg.Width <= 640 && cfg.Height <= 480 {
				return out.Bytes(), nil
			}
		}
		last = fmt.Errorf("无法生成视频缩略图：%v %s", err, stderr.String())
		if browserFDUnavailable(last) || ctx.Err() != nil {
			return nil, last
		}
	}
	return nil, last
}

func browserFDUnavailable(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "protocol not found") || strings.Contains(message, "unknown protocol")
}

func browserSafeInputArgs() []string {
	return []string{"-v", "error", "-nostdin", "-max_alloc", "268435456", "-threads", "2", "-protocol_whitelist", "fd,pipe", "-format_whitelist", browserMediaFormats}
}

// BrowserSeekPreview extracts one opaque frame in mpv overlay format. Use a
// separate, verified file handle so seeking never affects the playing video.
func BrowserSeekPreview(ctx context.Context, input *os.File, ms, width, height int) ([]byte, error) {
	if ms < 0 || width < 1 || width > 384 || height < 1 || height > 240 {
		return nil, errors.New("无效的进度预览参数")
	}
	size := width * height * 4
	args := append(browserSafeInputArgs(), "-filter_threads", "1",
		"-ss", strconv.FormatFloat(float64(ms)/1000, 'f', 3, 64), "-i", "fd:",
		"-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1",
		"-vf", fmt.Sprintf("scale=%d:%d:flags=fast_bilinear", width, height),
		"-threads", "1", "-pix_fmt", "bgra", "-f", "rawvideo", "pipe:1")
	cmd := exec.CommandContext(ctx, BrowserFFmpegProgram(), args...)
	hideWindow(cmd)
	out := &thumbnailBuffer{limit: size + 1}
	cmd.Stdin, cmd.Stdout = input, out
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	if out.Len() != size {
		return nil, io.ErrUnexpectedEOF
	}
	return out.Bytes(), nil
}

// Range requests serve the already-open file, not a path FFmpeg can race or
// interpret as a URL. Each request gets its own offset; the token and listener
// exist only during this thumbnail. No full video copy or external server.
func browserVideoFrameHTTP(ctx context.Context, program string, input *os.File, small bool, seeks []string) ([]byte, error) {
	st, e := input.Stat()
	if e != nil || !st.Mode().IsRegular() {
		return nil, errors.New("视频文件不可读")
	}
	listener, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		return nil, e
	}
	token := make([]byte, 24)
	if _, e = rand.Read(token); e != nil {
		listener.Close()
		return nil, e
	}
	path := "/" + hex.EncodeToString(token)
	srv := &http.Server{ReadHeaderTimeout: 3 * time.Second, IdleTimeout: 3 * time.Second, ErrorLog: log.New(io.Discard, "", 0), Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path || (r.Method != "GET" && r.Method != "HEAD") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeContent(w, r, st.Name(), st.ModTime(), io.NewSectionReader(input, 0, st.Size()))
	})}
	go srv.Serve(listener)
	defer srv.Close()
	address := "http://" + listener.Addr().String() + path
	var last error
	for _, seek := range seeks {
		if e := ctx.Err(); e != nil {
			return nil, e
		}
		args := []string{"-v", "error", "-nostdin", "-threads", "1", "-protocol_whitelist", "http,tcp,pipe", "-format_whitelist", "mov,matroska,webm,avi,mpegts,mpeg,mpegvideo,flv,asf,ogg,mxf,rm,nut", "-http_proxy", ""}
		args = browserFrameArgs(args, address, seek, small)
		cmd := exec.CommandContext(ctx, program, args...)
		hideWindow(cmd)
		out, stderr := &thumbnailBuffer{limit: 2 << 20}, &thumbnailBuffer{limit: 4096}
		cmd.Stdout = out
		cmd.Stderr = stderr
		e := cmd.Run()
		if e == nil && out.Len() > 0 {
			if _, e = jpeg.DecodeConfig(bytes.NewReader(out.Bytes())); e == nil {
				return out.Bytes(), nil
			}
		}
		last = fmt.Errorf("无法生成视频缩略图：%v %s", e, strings.TrimSpace(stderr.String()))
	}
	return nil, last
}
