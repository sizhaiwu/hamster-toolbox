package main

import (
	"errors"
	"runtime"
	"syscall"
)

type transferShortage struct{ required, free uint64 }

func (*transferShortage) Error() string { return "目标磁盘空间不足，当前项目尚未开始" }

func checkTransferSpace(disk *browserDiskUsage, required int64) error {
	if disk != nil && required > 0 && uint64(required) > disk.Free {
		return &transferShortage{uint64(required), disk.Free}
	}
	return nil
}

func transferFailureMessage(response map[string]any, err error) string {
	var shortage *transferShortage
	if errors.As(err, &shortage) {
		response["SpaceRequired"], response["SpaceFree"] = shortage.required, shortage.free
		return shortage.Error()
	}
	// Capacity may change after the preflight. Never mark a partial write
	// as retryable, or hide the location of a backup in the transfer details.
	if errors.Is(err, syscall.ENOSPC) || runtime.GOOS == "windows" &&
		(errors.Is(err, syscall.Errno(112)) || errors.Is(err, syscall.Errno(39))) {
		return "目标磁盘空间不足，请释放空间后核对传输明细"
	}
	return err.Error()
}
