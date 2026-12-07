// Package resources embeds the shared web interface, application catalogue and
// native player controller. Executable code lives in cmd/hamster-toolbox.
package resources

import "embed"

//go:embed web/*
var Web embed.FS

//go:embed catalog/docker-apps.json
var DockerCatalog []byte

//go:embed native_controls.lua
var NativeController []byte
