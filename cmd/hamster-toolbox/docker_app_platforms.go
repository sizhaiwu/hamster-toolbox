package main

import (
	"fmt"
	"strings"
)

func dockerCanonicalArchitecture(arch string) string {
	switch strings.ToLower(arch) {
	case "x86_64", "x64", "amd64":
		return "amd64"
	case "aarch64", "arm64", "arm64v8":
		return "arm64"
	case "armv7l", "armv6l", "armhf", "arm":
		return "arm"
	case "i386", "i686", "386":
		return "386"
	}
	return arch
}

func dockerSupportedAppArchitectures(definition dockerAppDefinition) []string {
	allowed := definition.Architectures
	// Older saved catalogues still receive known stock image restrictions. Do not
	// apply them to a user's replacement image or claim unknown images are tested.
	if len(allowed) == 0 {
		for _, stock := range dockerBundledCatalog.Apps {
			if stock.ID == definition.ID && stock.Image == definition.Image && (definition.Recipe == nil || definition.Recipe.ImageParameter == "") {
				allowed = stock.Architectures
				break
			}
		}
	}
	return allowed
}

func dockerCheckAppArchitecture(arch string, definition dockerAppDefinition) error {
	arch = dockerCanonicalArchitecture(arch)
	if arch == "" {
		return nil
	}
	allowed := dockerSupportedAppArchitectures(definition)
	if len(allowed) > 0 && !containsString(allowed, arch) {
		return fmt.Errorf("%s 的镜像仅提供 %s 架构，当前 Docker 主机为 %s；请选择支持当前架构的应用或镜像，工具箱不会自动启用模拟运行", definition.Name, strings.Join(allowed, " / "), arch)
	}
	return nil
}
