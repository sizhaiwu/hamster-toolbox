package toolbox

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"sync"
	"time"
)

// BrowserSheetDecoder remembers unavailable D3D11 profiles for this server.
// The first real preview doubles as a capability probe. No process is started
// just to check whether an adapter, codec or FFmpeg filter is available.
type BrowserSheetDecoder struct {
	mu      sync.Mutex
	program string
	retry   map[string]time.Time
}

// For lower resolutions, very short clips or inexpensive codecs the setup
// and GPU-to-CPU transfer cost can exceed decoding the whole preview on CPU.
func previewD3D11Surface(info BrowserMediaInfo, seconds int) string {
	if info.VideoCodec != "hevc" && info.VideoCodec != "av1" || info.Width <= 0 || info.Height <= 0 || info.Width > 4096 || info.Height > 4096 || info.Width*info.Height < 3840*2160 || seconds < 3 || info.Duration < 3 {
		return ""
	}
	switch info.PixelFormat {
	case "yuv420p":
		return "nv12"
	case "yuv420p10le":
		return "p010le"
	}
	return ""
}

func (d *BrowserSheetDecoder) Sheet(ctx context.Context, program string, input *os.File, info BrowserMediaInfo, edge, seconds, rows int) ([]byte, error) {
	surface := previewD3D11Surface(info, seconds)
	if runtime.GOOS != "windows" || surface == "" {
		return BrowserVideoSheet(ctx, program, input, info.Duration, edge, seconds, rows)
	}
	return d.decode(ctx, program, info.VideoCodec+":"+surface, func(ctx context.Context, hardware bool) ([]byte, error) {
		if hardware {
			return browserVideoSheet(ctx, program, input, info.Duration, edge, seconds, rows, surface)
		}
		// Both branches seek the same pinned source back to zero before reading.
		return BrowserVideoSheet(ctx, program, input, info.Duration, edge, seconds, rows)
	})
}

func (d *BrowserSheetDecoder) decode(ctx context.Context, program, profile string, run func(context.Context, bool) ([]byte, error)) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	d.mu.Lock()
	if d.program != program {
		d.program = program
		d.retry = nil
	}
	cooling := time.Now().Before(d.retry[profile])
	d.mu.Unlock()
	if !cooling {
		probe, cancel := context.WithTimeout(ctx, 6*time.Second)
		data, err := run(probe, true)
		cancel()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err == nil {
			return data, nil
		}
		// Retry in software now; avoid paying the same startup penalty for
		// every subsequent file when the device or driver is unavailable.
		d.mu.Lock()
		if d.program == program {
			if d.retry == nil {
				d.retry = make(map[string]time.Time)
			}
			d.retry[profile] = time.Now().Add(5 * time.Minute)
		}
		d.mu.Unlock()
	}
	return run(ctx, false)
}

// BrowserVideoHover makes a short silent clip, never a full-video conversion.
// The decoder reads the verified open file and cannot follow media URLs.
func BrowserVideoHover(ctx context.Context, program string, input *os.File, seconds int) ([]byte, error) {
	if seconds < 1 || seconds > 15 {
		return nil, errors.New("预览时长须为 1–15 秒")
	}
	if _, err := input.Seek(0, 0); err != nil {
		return nil, err
	}
	args := append(browserSafeInputArgs(), "-i", "fd:", "-map", "0:V:0", "-an", "-sn", "-dn", "-t", strconv.Itoa(seconds), "-map_metadata", "-1", "-map_chapters", "-1", "-vf", "fps=12,scale=w='min(480,iw)':h='min(360,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-maxrate", "600k", "-bufsize", "1200k", "-pix_fmt", "yuv420p", "-threads", "1", "-g", "24", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1")
	return runBrowserPreview(ctx, program, input, args)
}

// A single six-column JPEG sheet lets every visible card animate without keeping
// an audio/video decoder per file. Use the same seek point as the poster.
func BrowserVideoSheet(ctx context.Context, program string, input *os.File, duration float64, edge, seconds, rows int) ([]byte, error) {
	return browserVideoSheet(ctx, program, input, duration, edge, seconds, rows, "")
}

func browserVideoSheet(ctx context.Context, program string, input *os.File, duration float64, edge, seconds, rows int, surface string) ([]byte, error) {
	if edge < 64 || edge > 320 || edge%2 != 0 || rows < 2 || rows > 6 {
		return nil, errors.New("预览尺寸无效")
	}
	if seconds < 1 || seconds > 15 {
		return nil, errors.New("预览时长须为 1–15 秒")
	}
	if _, err := input.Seek(0, 0); err != nil {
		return nil, err
	}
	args := append(browserSafeInputArgs(), "-filter_threads", "1")
	download := ""
	if surface != "" {
		// Keep only the requested frames before downloading from GPU memory.
		// A CPU-only decoder cannot silently continue through hwdownload.
		args = append(args, "-hwaccel", "d3d11va", "-hwaccel_output_format", "d3d11")
		download = "hwdownload,format=" + surface + ","
	}
	span := float64(seconds)
	if duration > 0 {
		span = min(span, max(duration, 0.1))
	}
	if duration >= 6 && duration*0.8 >= span {
		args = append(args, "-ss", browserFrameSeeks(duration, false)[0])
	}
	// Short clips need fewer frames. Spend that memory on sharper thumbnails.
	frames := rows * 6
	filter := fmt.Sprintf("fps=%.6f:round=up,%sscale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic,tpad=stop_mode=clone:stop=%d,tile=6x%d", float64(frames)/span, download, edge, edge, frames, rows)
	args = append(args, "-i", "fd:", "-map", "0:V:0", "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-vf", filter, "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "3", "-threads", "1", "-f", "image2pipe", "pipe:1")
	return runBrowserPreview(ctx, program, input, args)
}

func runBrowserPreview(ctx context.Context, program string, input *os.File, args []string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, program, args...)
	hideWindow(cmd)
	cmd.Stdin = input
	out, stderr := &thumbnailBuffer{limit: 2 << 20}, &thumbnailBuffer{limit: 4096}
	cmd.Stdout, cmd.Stderr = out, stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("无法生成悬停预览：%w %s", err, stderr.String())
	}
	if out.Len() < 32 || out.Len() >= out.limit {
		return nil, errors.New("悬停预览为空或过大，请点击打开视频")
	}
	return out.Bytes(), nil
}
