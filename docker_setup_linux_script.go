package main

import (
	"errors"
	"fmt"
)

func dockerLinuxInstallScript(p dockerSetupInfo, allowGroup bool, username string) (string, error) {
	var body string
	switch p.Distribution {
	case "ubuntu", "debian":
		if !dockerCodenameRE.MatchString(p.Version) {
			return "", errors.New("无法识别发行版代号，请参考官方安装说明")
		}
		body = fmt.Sprintf(`
for package in docker.io docker-ce docker-ce-cli docker-compose docker-compose-v2 podman-docker containerd.io containerd runc; do
 if dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed'; then echo "Existing container package: $package. Resolve it using official documentation; nothing was removed."; exit 12; fi
done
if [ -e /etc/apt/sources.list.d/docker.sources ] || [ -e /etc/apt/sources.list.d/docker.list ] || [ -e /etc/apt/sources.list.d/hamster-docker.sources ]; then echo 'Existing Docker repository detected. Review official installation instructions; existing configuration was preserved.'; exit 13; fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl --proto '=https' --tlsv1.2 -fsSL https://download.docker.com/linux/%s/gpg -o /etc/apt/keyrings/hamster-docker.asc
chmod a+r /etc/apt/keyrings/hamster-docker.asc
printf 'Types: deb\nURIs: https://download.docker.com/linux/%s\nSuites: %s\nComponents: stable\nArchitectures: %%s\nSigned-By: /etc/apt/keyrings/hamster-docker.asc\n' "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/hamster-docker.sources
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
`, p.Distribution, p.Distribution, p.Version)
	case "fedora", "centos", "rhel":
		body = fmt.Sprintf(`
for package in docker docker-ce docker-ce-cli podman-docker containerd.io containerd runc; do
 if rpm -q "$package" >/dev/null 2>&1; then echo "Existing container package: $package. Resolve it using official documentation; nothing was removed."; exit 12; fi
done
if [ -e /etc/yum.repos.d/docker-ce.repo ]; then echo 'Existing Docker repository detected. Existing configuration was preserved.'; exit 13; fi
dnf -y install ca-certificates curl
curl --proto '=https' --tlsv1.2 -fsSL https://download.docker.com/linux/%s/docker-ce.repo -o /etc/yum.repos.d/docker-ce.repo
dnf -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
`, p.Distribution)
	default:
		return "", errors.New("当前 Linux 发行版请按官方文档安装")
	}
	script := "#!/bin/sh\nset -eu\nif command -v docker >/dev/null 2>&1; then echo 'Docker is already installed; installation stopped.'; exit 11; fi\n" + body + "\nsystemctl enable --now docker\ndocker --version\ndocker compose version\n"
	if allowGroup {
		if !dockerUsernameRE.MatchString(username) || username == "root" {
			return "", errors.New("Docker 用户组授权账户无效")
		}
		script += "usermod -aG docker " + dockerQuote(username) + "\necho 'Docker group membership updated. Sign out and sign in again before using Docker in the toolbox.'\n"
	}
	return script, nil
}
