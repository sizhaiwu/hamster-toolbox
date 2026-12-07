package main

import "strings"

// The official OpenList image now runs as UID/GID 1001, but its data directory
// is root-owned in the image. Docker copies that ownership into a new volume.
// Prepare only an empty directory, then replace the bootstrap with the original
// entrypoint as the unprivileged user. Existing contents are never chowned.
const dockerOpenListBootstrap = `set -eu
data=/opt/openlist/data
if [ -L "$data" ] || [ ! -d "$data" ]; then
  echo 'OpenList 数据目录无效，请检查 /opt/openlist/data 的挂载。' >&2
  exit 1
fi
if ! command -v su-exec >/dev/null 2>&1; then
  echo '此 OpenList 镜像缺少 su-exec，无法安全切换运行用户；请按官方文档配置用户与目录权限。' >&2
  exit 1
fi
if ! su-exec 1001:1001 /bin/sh -ec 'test -w /opt/openlist/data && test -x /opt/openlist/data'; then
  first=$(find "$data" -mindepth 1 -maxdepth 1 -print -quit)
  if [ -n "$first" ]; then
    echo 'OpenList 数据目录已有内容且 UID/GID 1001:1001 无法写入。为保护已有数据，未修改权限；请先备份，再按官方文档调整目录所有者或 Compose user。' >&2
    exit 1
  fi
  if ! chown 1001:1001 "$data" || ! chmod u+rwx "$data"; then
    echo '无法初始化 OpenList 空数据目录权限，请检查挂载是否只读、主机文件权限或安全策略。' >&2
    exit 1
  fi
fi
exec su-exec 1001:1001 /entrypoint.sh
`

func dockerConfigureOpenList(item dockerAppCatalogItem, app map[string]any, mounts []map[string]any) {
	image, _ := app["image"].(string)
	if item.ID != "openlist" || item.Image != "openlistteam/openlist" || !strings.HasPrefix(image, "openlistteam/openlist:") {
		return
	}
	// Apply to cached older stock recipes too, while respecting custom entrypoints.
	if _, custom := app["entrypoint"]; custom {
		return
	}
	if _, custom := app["command"]; custom {
		return
	}
	if _, custom := app["user"]; custom {
		return
	}
	for _, mount := range mounts {
		if mount["target"] == "/opt/openlist/data" && mount["read_only"] != true {
			app["user"] = "0:0"
			app["entrypoint"] = []string{"/bin/sh", "-ec", dockerComposeString(dockerOpenListBootstrap)}
			app["command"] = []string{}
			app["security_opt"] = []string{"no-new-privileges:true"}
			return
		}
	}
}
