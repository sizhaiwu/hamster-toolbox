package toolbox

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"strconv"
)

type BrowserMediaInfo struct {
	Duration                                       float64
	Container, VideoCodec, AudioCodec, PixelFormat string
	Width, Height, AudioChannels                   int
	Fragmented                                     bool
}

func (p BrowserMediaInfo) CopyVideo() bool {
	return p.VideoCodec == "h264" && (p.PixelFormat == "yuv420p" || p.PixelFormat == "yuvj420p")
}

// A regular inherited stdin remains seekable through FFmpeg's fd protocol.
// No pathname or external protocol is available to the decoder.
func ProbeBrowserMedia(ctx context.Context, program string, input *os.File) (BrowserMediaInfo, error) {
	var result BrowserMediaInfo
	if _, err := input.Seek(0, 0); err != nil {
		return result, err
	}
	args := []string{"-v", "error", "-max_alloc", "268435456", "-protocol_whitelist", "fd,pipe", "-format_whitelist", browserMediaFormats, "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,pix_fmt,width,height,channels:stream_disposition=attached_pic,timed_thumbnails,still_image", "-of", "json", "fd:"}
	cmd := exec.CommandContext(ctx, program, args...)
	hideWindow(cmd)
	cmd.Stdin = input
	out, stderr := &thumbnailBuffer{limit: 128 << 10}, &thumbnailBuffer{limit: 4096}
	cmd.Stdout, cmd.Stderr = out, stderr
	if err := cmd.Run(); err != nil {
		if browserFDUnavailable(fmt.Errorf("%s", stderr.String())) {
			return result, errors.New("当前 FFprobe 不支持安全预览，请升级 FFmpeg 组件")
		}
		return result, fmt.Errorf("无法读取媒体信息：%w", err)
	}
	result, err := parseBrowserMediaProbe(out.Bytes())
	if err == nil {
		result.Fragmented = BrowserFragmentedMP4(input)
	}
	return result, err
}

func parseBrowserMediaProbe(data []byte) (BrowserMediaInfo, error) {
	var result BrowserMediaInfo
	var probe struct {
		Streams []struct {
			CodecType               string `json:"codec_type"`
			CodecName               string `json:"codec_name"`
			PixelFormat             string `json:"pix_fmt"`
			Width, Height, Channels int
			Disposition             struct {
				AttachedPic     int `json:"attached_pic"`
				TimedThumbnails int `json:"timed_thumbnails"`
				StillImage      int `json:"still_image"`
			}
		}
		Format struct {
			Duration string
			Name     string `json:"format_name"`
		}
	}
	if err := json.Unmarshal(data, &probe); err != nil {
		return result, errors.New("媒体信息无效")
	}
	for _, stream := range probe.Streams {
		// Match FFmpeg's 0:V:0 so cover artwork cannot determine the
		// decoder, size budget or codec used for the actual movie.
		d := stream.Disposition
		if stream.CodecType == "video" && result.VideoCodec == "" && d.AttachedPic == 0 && d.TimedThumbnails == 0 && d.StillImage == 0 {
			result.VideoCodec = stream.CodecName
			result.PixelFormat = stream.PixelFormat
			result.Width = stream.Width
			result.Height = stream.Height
		}
		if stream.CodecType == "audio" && result.AudioCodec == "" {
			result.AudioCodec = stream.CodecName
			result.AudioChannels = stream.Channels
		}
	}
	result.Container = probe.Format.Name
	result.Duration, _ = strconv.ParseFloat(probe.Format.Duration, 64)
	if math.IsNaN(result.Duration) || math.IsInf(result.Duration, 0) || result.Duration < 0 {
		result.Duration = 0
	}
	return result, result.Validate()
}

// Validate applies the same basic bounds to live probes and cached records.
func (result BrowserMediaInfo) Validate() error {
	if math.IsNaN(result.Duration) || math.IsInf(result.Duration, 0) || result.Duration < 0 || result.AudioChannels < 0 {
		return errors.New("媒体信息无效")
	}
	if result.VideoCodec == "" && result.AudioCodec == "" {
		return errors.New("没有可播放的音视频轨道")
	}
	if result.Width < 0 || result.Height < 0 || result.Width > 16384 || result.Height > 16384 || int64(result.Width)*int64(result.Height) > 67_108_864 {
		return errors.New("视频尺寸过大，建议下载原文件查看")
	}
	return nil
}

func BrowserFragmentedMP4(input *os.File) bool {
	st, err := input.Stat()
	if err != nil {
		return false
	}
	var offset int64
	for i := 0; i < 64 && offset < 4<<20; i++ {
		var head [16]byte
		if _, err := input.ReadAt(head[:8], offset); err != nil {
			return false
		}
		size := int64(binary.BigEndian.Uint32(head[:4]))
		kind := string(head[4:8])
		if size == 1 {
			if _, err := input.ReadAt(head[8:], offset+8); err != nil {
				return false
			}
			wide := binary.BigEndian.Uint64(head[8:])
			if wide > uint64(st.Size()) {
				return false
			}
			size = int64(wide)
		}
		if size < 8 || size > st.Size()-offset {
			return false
		}
		if kind == "moof" {
			return true
		}
		if kind == "mdat" {
			return false
		}
		offset += size
	}
	return false
}

type BrowserPlaybackMode string

const (
	BrowserPlaybackAuto         BrowserPlaybackMode = "auto"
	BrowserPlaybackConvert      BrowserPlaybackMode = "convert"
	BrowserPlaybackLow360       BrowserPlaybackMode = "low-360"
	BrowserPlaybackLowBandwidth BrowserPlaybackMode = "low"
	BrowserPlaybackLow720       BrowserPlaybackMode = "low-720"
)

func (mode BrowserPlaybackMode) Valid() bool {
	return mode == BrowserPlaybackAuto || mode == BrowserPlaybackConvert || mode.LowBandwidth()
}

func (mode BrowserPlaybackMode) LowBandwidth() bool {
	return mode == BrowserPlaybackLow360 || mode == BrowserPlaybackLowBandwidth || mode == BrowserPlaybackLow720
}

func (mode BrowserPlaybackMode) lowBandwidthProfile() (width, height, videoKbps, audioKbps int) {
	switch mode {
	case BrowserPlaybackLow360:
		return 640, 360, 300, 48
	case BrowserPlaybackLow720:
		return 1280, 720, 1000, 96
	default:
		return 854, 480, 500, 64
	}
}

func (mode BrowserPlaybackMode) lowBandwidthEncoderArgs() []string {
	width, height, videoKbps, audioKbps := mode.lowBandwidthProfile()
	scale := fmt.Sprintf("scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", width, height)
	videoRate := strconv.Itoa(videoKbps) + "k"
	return []string{"-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
		"-crf", "26", "-maxrate", videoRate, "-bufsize", videoRate, "-pix_fmt", "yuv420p",
		"-vf", scale, "-fpsmax", "24", "-threads", "2", "-g", "24",
		"-c:a", "aac", "-b:a", strconv.Itoa(audioKbps) + "k", "-ac", "1"}
}

func StreamBrowserMedia(ctx context.Context, program string, input *os.File, info BrowserMediaInfo, start float64, mode BrowserPlaybackMode, output io.Writer) error {
	if !mode.Valid() {
		return errors.New("播放模式无效")
	}
	if start < 0 || math.IsNaN(start) || math.IsInf(start, 0) {
		return errors.New("播放时间无效")
	}
	if _, err := input.Seek(0, 0); err != nil {
		return err
	}
	args := browserSafeInputArgs()
	// Allow a short startup buffer, then read near playback speed instead of
	// decoding the entire file at maximum speed while other media needs CPU/I/O.
	if mode.LowBandwidth() {
		// A little extra buffer helps a mobile connection recover from jitter.
		args = append(args, "-readrate", "1.35", "-readrate_initial_burst", "5")
	} else {
		args = append(args, "-readrate", "1.15", "-readrate_initial_burst", "3")
	}
	if start > 0 {
		args = append(args, "-ss", strconv.FormatFloat(start, 'f', 3, 64))
	}
	args = append(args, "-i", "fd:", "-map", "0:V:0?", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1")
	if mode.LowBandwidth() {
		args = append(args, mode.lowBandwidthEncoderArgs()...)
	} else {
		if info.CopyVideo() && mode == BrowserPlaybackAuto {
			args = append(args, "-c:v", "copy")
		} else {
			args = append(args, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-vf", "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-threads", "2", "-g", "60")
		}
		if info.AudioCodec == "aac" && info.AudioChannels <= 2 && mode == BrowserPlaybackAuto {
			args = append(args, "-c:a", "copy", "-bsf:a", "aac_adtstoasc")
		} else {
			args = append(args, "-c:a", "aac", "-b:a", "128k", "-ac", "2")
		}
	}
	args = append(args, "-avoid_negative_ts", "make_zero", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000", "-flush_packets", "1", "-f", "mp4", "pipe:1")
	cmd := exec.CommandContext(ctx, program, args...)
	hideWindow(cmd)
	cmd.Stdin = input
	cmd.Stdout = output
	stderr := &thumbnailBuffer{limit: 4096}
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if browserFDUnavailable(fmt.Errorf("%s", stderr.String())) {
			return errors.New("当前 FFmpeg 不支持兼容播放，请升级组件")
		}
		return fmt.Errorf("兼容播放失败：%w %s", err, stderr.String())
	}
	return nil
}

// BrowserHLSSegment encodes a short, independently playable MPEG-TS segment.
// Only the already-open file is inherited, as with the streaming MP4 path.
func BrowserHLSSegment(ctx context.Context, program string, input *os.File, start, duration float64, mode BrowserPlaybackMode) ([]byte, error) {
	if !mode.LowBandwidth() || start < 0 || start > 7*24*3600 || math.IsNaN(start) || !(duration > 0 && duration <= 7) {
		return nil, errors.New("播放分段无效")
	}
	if _, err := input.Seek(0, 0); err != nil {
		return nil, err
	}
	args := append(browserSafeInputArgs(), "-ss", strconv.FormatFloat(start, 'f', 3, 64), "-i", "fd:",
		"-t", strconv.FormatFloat(duration, 'f', 3, 64), "-map", "0:V:0", "-map", "0:a:0?",
		"-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1")
	args = append(args, mode.lowBandwidthEncoderArgs()...)
	args = append(args, "-avoid_negative_ts", "make_zero", "-muxdelay", "0", "-f", "mpegts", "pipe:1")
	cmd := exec.CommandContext(ctx, program, args...)
	hideWindow(cmd)
	cmd.Stdin = input
	out, stderr := &thumbnailBuffer{limit: 4 << 20}, &thumbnailBuffer{limit: 4096}
	cmd.Stdout, cmd.Stderr = out, stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("无法生成低带宽播放分段：%w %s", err, stderr.String())
	}
	if out.Len() == 0 || out.Len() == out.limit {
		return nil, errors.New("低带宽播放分段大小无效")
	}
	return out.Bytes(), nil
}
