//go:build windows

package main

import (
	"github.com/Microsoft/go-winio"
	"net"
	"testing"
)

func dockerTestListener(t *testing.T) (net.Listener, string) {
	t.Helper()
	name := "hamster-docker-fixture-" + randomID()
	listener, err := winio.ListenPipe(`\\.\pipe\`+name, &winio.PipeConfig{})
	if err != nil {
		t.Fatal(err)
	}
	return listener, "npipe:////./pipe/" + name
}
