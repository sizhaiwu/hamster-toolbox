// hamster-update-sign is used by the release packager. It does not ship with the app.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/sizhaiwu/hamster-toolbox/internal/appupdate"
)

func run() error {
	keyPath := flag.String("key", "", "path to the private seed file")
	generate := flag.Bool("generate", false, "create a new seed without overwriting an existing file")
	installer := flag.String("installer", "", "installer to sign; omit to print only the public key")
	tools := flag.String("tools", "", "SHA-256 of tools-manifest.json for the portable component archive")
	notes := flag.String("notes", "", "optional release notes file")
	runtimeVersion := flag.String("runtime", "", "runtime reused by application-only archive")
	version := flag.String("version", "", "stable application version")
	flag.Parse()
	if *keyPath == "" {
		return errors.New("specify the private seed file with -key")
	}
	if *generate {
		_, privateKey, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		out, err := os.OpenFile(*keyPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = out.WriteString(base64.StdEncoding.EncodeToString(privateKey.Seed()) + "\n")
		return errors.Join(err, out.Close())
	}
	data, err := os.ReadFile(*keyPath)
	if err != nil {
		return err
	}
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(data)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return errors.New("invalid Ed25519 seed file")
	}
	key := ed25519.NewKeyFromSeed(seed)
	if *installer == "" {
		fmt.Println(base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)))
		return nil
	}
	f, err := os.Open(*installer)
	if err != nil {
		return err
	}
	defer f.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	if err != nil {
		return err
	}
	manifest := appupdate.Manifest{Schema: 1, Version: *version, Platform: appupdate.Platform, Asset: filepath.Base(*installer), Size: size, SHA256: hex.EncodeToString(hash.Sum(nil))}
	name := appupdate.ManifestName(*version)
	if *tools != "" {
		name = appupdate.BundleName(*version)
		manifest.Schema = 2
		if *runtimeVersion != "" {
			manifest.Schema = 3
			manifest.Runtime = *runtimeVersion
			name = appupdate.PatchName(*version)
		}
		manifest.Tools = strings.ToLower(*tools)
		if *notes != "" {
			b, err := os.ReadFile(*notes)
			if err != nil {
				return err
			}
			manifest.Notes = strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff"))
			if len(manifest.Notes) > 2400 {
				manifest.Notes = manifest.Notes[:2397]
				for !utf8.ValidString(manifest.Notes) {
					manifest.Notes = manifest.Notes[:len(manifest.Notes)-1]
				}
				manifest.Notes += "…"
			}
		}
	}
	if err := manifest.Validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	if len(raw) > appupdate.MaxManifest {
		return errors.New("signed notes too large")
	}
	base := filepath.Join(filepath.Dir(*installer), name)
	if err := os.WriteFile(base, raw, 0644); err != nil {
		return err
	}
	return os.WriteFile(base+".sig", []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(key, raw))+"\n"), 0644)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
