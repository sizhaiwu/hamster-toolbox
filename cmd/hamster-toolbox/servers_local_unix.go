//go:build !windows

package main

import (
	"os"
	"syscall"
)

func localTerminalTree(process *os.Process) (func(), error) {
	return func() { _ = syscall.Kill(-process.Pid, syscall.SIGHUP); _ = process.Kill() }, nil
}
