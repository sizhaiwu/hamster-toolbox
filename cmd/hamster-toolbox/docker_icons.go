package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const dockerPublicIconsURL = "https://download.bt.cn/src/dk_app/apps/dkapp_ico.zip"
const dockerIconsLimit = 8 << 20

var dockerIconKeyRE = regexp.MustCompile(`[^a-z0-9]`)

func dockerIconKey(name string) string {
	return dockerIconKeyRE.ReplaceAllString(strings.ToLower(name), "")
}

// Read only bounded PNGs. Archive paths are never extracted to the filesystem.
func dockerParseIcons(data []byte) (map[string]string, error) {
	if len(data) > dockerIconsLimit {
		return nil, errors.New("应用图标包过大")
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(z.File) > 1200 {
		return nil, errors.New("应用图标包无效")
	}
	icons, total := map[string]string{}, 0
	for _, f := range z.File {
		name := strings.TrimPrefix(f.Name, "dkapp_ico/ico-dkapp_")
		if name == f.Name || !strings.HasSuffix(name, ".png") || !dockerTemplateSlugRE.MatchString(strings.TrimSuffix(name, ".png")) || f.UncompressedSize64 > 512<<10 {
			continue
		}
		r, err := f.Open()
		if err != nil {
			continue
		}
		b, err := io.ReadAll(io.LimitReader(r, (512<<10)+1))
		r.Close()
		if err != nil || len(b) > 512<<10 {
			continue
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(b))
		if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 2048 || cfg.Height > 2048 {
			continue
		}
		total += len(b)
		if total > 16<<20 {
			return nil, errors.New("应用图标解压内容过大")
		}
		icons[dockerIconKey(strings.TrimSuffix(name, ".png"))] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(b)
	}
	if len(icons) == 0 {
		return nil, errors.New("没有可用的应用图标")
	}
	return icons, nil
}

func (m *dockerManager) appIcons(ctx context.Context) map[string]string {
	m.iconsMu.Lock()
	defer m.iconsMu.Unlock()
	if m.icons != nil && time.Since(m.iconsChecked) < 7*24*time.Hour {
		return m.icons
	}
	// Coalesce requests across tabs. An unreachable icon source cannot block
	// catalogue rendering, deployments, or unrelated Docker operations.
	icons := map[string]string{}
	filename := filepath.Join(m.server.dataDir, "docker-app-icons.zip")
	if f, err := os.Open(filename); err == nil {
		if stat, err := f.Stat(); err == nil && stat.Size() <= dockerIconsLimit {
			if b, err := io.ReadAll(io.LimitReader(f, dockerIconsLimit+1)); err == nil {
				if cached, err := dockerParseIcons(b); err == nil {
					icons = cached
					if time.Since(stat.ModTime()) < 7*24*time.Hour {
						m.iconsChecked = time.Now()
					}
				}
			}
		}
		f.Close()
	}
	if m.iconsChecked.IsZero() || time.Since(m.iconsChecked) >= 7*24*time.Hour {
		bounded, cancel := context.WithTimeout(ctx, 12*time.Second)
		b, err := m.publicDownload(bounded, dockerPublicIconsURL, dockerIconsLimit)
		cancel()
		if err == nil {
			var downloaded map[string]string
			downloaded, err = dockerParseIcons(b)
			if err == nil {
				icons = downloaded
				access := dockerDaemonFiles{filename: filename}
				_ = access.write(filename, b)
			}
		}
		m.iconsChecked = time.Now()
		if err != nil {
			// Retry next minute, without repeated downloads on page redraws.
			m.iconsChecked = time.Now().Add(-7*24*time.Hour + time.Minute)
		}
	}
	for _, id := range []string{"nginx", "caddy", "vaultwarden", "qdrant", "changedetection", "stirling-pdf", "ollama-webui", "bentopdf", "pairdrop", "linkding", "actual-budget", "ntfy", "cyberchef"} {
		if b, err := assets.ReadFile("web/docker-icons/" + id + ".png"); err == nil {
			icons[dockerIconKey(id)] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(b)
		}
	}
	m.icons = icons
	return icons
}
