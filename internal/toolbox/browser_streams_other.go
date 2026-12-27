//go:build !windows

package toolbox

import (
	"context"
	"os"
)

func removeEmptyBrowserDir(path string, _ fileIdentity) error { return os.Remove(path) }

func namedStreams(*os.File) ([]string, error)                                  { return nil, nil }
func checkMergeDirectoryStreams(string, fileIdentity) error                    { return nil }
func copyDirectoryStreams(context.Context, string, string, copySnapshot) error { return nil }
func copyNamedStreams(context.Context, string, string, copySnapshot, []string, []byte) error {
	return nil
}
func verifyMoveStreams(context.Context, *os.File, *os.File, copySnapshot) (func(), error) {
	return nil, nil
}
