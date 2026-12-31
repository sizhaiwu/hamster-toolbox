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

//go:embed captions/worker.py
var CaptionWorker string

//go:embed captions/runtime.json captions/models.json
var CaptionAssets embed.FS

// Six-second synthetic voice sample for an offline installation check.
//
//go:embed captions/check.flac
var CaptionCheck []byte
