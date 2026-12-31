package toolbox

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strconv"
)

// BrowserCaptionAudio uses the already-authorized handle just like browser playback.
// Never pass a path from a sharing request to a decoder or to the AI worker.
func BrowserCaptionAudio(ctx context.Context, input *os.File, track, start, seconds int) ([]byte, error) {
	if track < 0 || track > 255 || start < 0 || seconds < 1 || seconds > 22 {
		return nil, errors.New("字幕音频参数无效")
	}
	if _, err := input.Seek(0, 0); err != nil {
		return nil, err
	}
	args := append(browserSafeInputArgs(), "-ss", strconv.Itoa(start), "-i", "fd:", "-map", "0:a:"+strconv.Itoa(track), "-vn", "-sn", "-dn", "-t", strconv.Itoa(seconds), "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1")
	cmd := exec.CommandContext(ctx, BrowserFFmpegProgram(), args...)
	hideWindow(cmd)
	out := &thumbnailBuffer{limit: seconds * 32000}
	cmd.Stdin = input
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("无法读取音轨，请检查视频是否有声音及 FFmpeg 是否可用")
	}
	return out.Bytes(), nil
}
