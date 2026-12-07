package main

import (
	"errors"
	"fmt"
)

const dockerDataInitImage = "busybox:1.37.0"

// Unlike named volumes, an Engine-created bind directory does not inherit the
// image's owner. A one-shot helper prepares only empty, explicitly declared data
// mounts. Main containers retain their official user and normal entrypoint.
func dockerConfigureAppData(definition dockerAppDefinition, options dockerAppOptions, app, services map[string]any) error {
	if options.DataDirectory == "" || definition.Recipe == nil {
		return nil
	}
	mounts, _ := app["volumes"].([]map[string]any)
	helpers := []map[string]any{}
	script := "set -eu\n"
	for _, v := range definition.Recipe.Volumes {
		if v.Owner == "" && definition.Recipe.ImageParameter == "" && len(definition.Recipe.Entrypoint) == 0 {
			for _, stock := range dockerBundledCatalog.Apps {
				if stock.ID == definition.ID && stock.Image == definition.Image && stock.Recipe != nil {
					for _, source := range stock.Recipe.Volumes {
						if source.Target == v.Target {
							v.Owner = source.Owner
							break
						}
					}
					break
				}
			}
		}
		if v.Owner == "" {
			continue
		}
		if !dockerDataOwnerRE.MatchString(v.Owner) {
			return errors.New("数据目录所有者无效")
		}
		for _, mount := range mounts {
			if mount["target"] != v.Target || mount["type"] != "bind" || mount["read_only"] == true {
				continue
			}
			target := fmt.Sprintf("/data/%d", len(helpers))
			copy := map[string]any{}
			for k, value := range mount {
				copy[k] = value
			}
			copy["target"] = target
			helpers = append(helpers, copy)
			script += fmt.Sprintf("test -d %s && test ! -L %s\nfirst=$(find %s -mindepth 1 -maxdepth 1 -print -quit)\nif [ -z \"$first\" ]; then\n  chown %s %s\n  chmod u+rwx %s\nelse\n  echo '数据目录已有内容，保留所有者与权限；如应用提示无法写入，请先备份，再按官方说明调整。'\nfi\n", target, target, target, v.Owner, target, target)
		}
	}
	if len(helpers) == 0 {
		return nil
	}
	if _, exists := services["toolbox-init-data"]; exists {
		return errors.New("数据初始化服务名称冲突")
	}
	services["toolbox-init-data"] = map[string]any{
		"image": dockerDataInitImage, "user": "0:0", "restart": "no", "network_mode": "none", "read_only": true,
		"cap_drop": []string{"ALL"}, "cap_add": []string{"CHOWN", "FOWNER", "DAC_OVERRIDE"}, "security_opt": []string{"no-new-privileges:true"},
		"entrypoint": []string{"/bin/sh", "-ec"}, "command": []string{dockerComposeString(script)}, "volumes": helpers, "mem_limit": "32m", "cpus": 0.25,
		"labels": map[string]string{"io.hamster.toolbox.init-data": "true", "io.hamster.toolbox.app": definition.ID},
	}
	dependencies := map[string]any{"toolbox-init-data": map[string]string{"condition": "service_completed_successfully"}}
	if existing, ok := app["depends_on"].([]string); ok {
		for _, name := range existing {
			dependencies[name] = map[string]string{"condition": "service_started"}
		}
	}
	app["depends_on"] = dependencies
	return nil
}
