package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDataDirectoryExclusiveAndRelease(t *testing.T) {
	dir := t.TempDir()
	release, err := acquireDataDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if other, err := acquireDataDirectory(filepath.Join(dir, ".")); err == nil {
		other()
		t.Fatal("same data directory allowed concurrent owners")
	}
	independent, err := acquireDataDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	independent()
	release()
	release() // A repeated cleanup must not unlock somebody else's handle.
	next, err := acquireDataDirectory(dir)
	if err != nil {
		t.Fatal("stale file prevented reopening", err)
	}
	defer next()
}

func TestDataDirectoryCrashReleasesHandle(t *testing.T) {
	if dir := os.Getenv("HAMSTER_LOCK_TEST_CRASH_DIR"); dir != "" {
		_, err := acquireDataDirectory(dir)
		if err != nil {
			os.Exit(31)
		}
		// No cleanup callback, matching a crashed/killed process.
		os.Exit(23)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestDataDirectoryCrashReleasesHandle$")
	cmd.Env = append(os.Environ(), "HAMSTER_LOCK_TEST_CRASH_DIR="+dir)
	err = cmd.Run()
	status, ok := err.(*exec.ExitError)
	if !ok || status.ExitCode() != 23 {
		t.Fatal("helper did not exit after acquiring lock", err)
	}
	release, err := acquireDataDirectory(dir)
	if err != nil {
		t.Fatal("crashed process left data directory inaccessible", err)
	}
	release()
}
