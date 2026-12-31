//go:build !windows

package main

import (
	"context"
	"errors"
)

var errDesktopAudioPlatform = errors.New("桌面音频采集仅支持 Windows")

func desktopAudioDevices() ([]desktopAudioDevice, error) { return nil, errDesktopAudioPlatform }
func captureDesktopAudio(ctx context.Context, _ string, _ func([]byte)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return errDesktopAudioPlatform
}
