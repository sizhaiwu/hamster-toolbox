# 构建分发包

[文档目录](README.md) · [开发说明](development.md) · [安装与更新](installation.md)

本页供需要自行构建的贡献者使用。普通用户直接下载 [Releases](https://github.com/sizhaiwu/hamster-toolbox/releases) 中的安装包或完整便携包。

## 环境

- Windows x64、满足 `go.mod` 的 Go、Node.js 20.19+ / npm、PowerShell。
- 安装包还需要 [Inno Setup](https://jrsoftware.org/isdl.php) 6.5+ 或 7，可通过 `-ISCC` 指定编译器。
- 运行 `npm ci --ignore-scripts` 安装开发依赖。修改编辑器源码后，重新构建前端产物和许可证声明。

普通用户不需要安装这些构建工具。Linux/macOS 运行方法见[平台说明](platforms.md)。

## 构建命令

先在 `VERSION` 中填写要构建的版本号，再运行：

```powershell
# 完整便携 7z 与程序更新 ZIP
.\package.ps1

# 同时生成安装包
.\package.ps1 -Installer

# 额外提供完整 ZIP
.\package.ps1 -Installer -PortableZip

# 指定 Inno Setup 编译器
.\package.ps1 -Installer -ISCC 'D:\build-tools\Inno Setup\ISCC.exe'
```

也可双击 `package.cmd` 或 `package-installer.cmd`。`-Version` 可覆盖 `VERSION`，`-UpdateOnly` 省略完整便携包。结果保存在 `dist`，脚本不会自动提交、推送或上传 GitHub。

### 签名升级附件

首次设置时，在仓库和发布产物目录之外保管一份 Ed25519 发布私钥。只生成一次，后续稳定版使用同一把密钥，让已安装版本能验证新版。

```powershell
go run ./cmd/hamster-update-sign -generate -key 'E:\release-secrets\hamster-update.key'
.\package.ps1 -Installer -UpdateSigningKey 'E:\release-secrets\hamster-update.key'
```

打包会将公钥编入程序，并给最终的安装包生成 `hamster-toolbox-<版本>-windows-update.json` 和同名 `.sig`。发布时把安装包、清单和签名放在同一个正式版本标签下。签名完成后如果重新生成了安装器，需要用同一把密钥重新签清单。私钥文件只用于发布端签名。

## 分发文件

| 文件 | 内容 |
| --- | --- |
| `*-setup.exe` | 完整安装包，支持快捷方式、卸载和可选登录自启 |
| 完整 `.7z`，可选完整 `.zip` | 两个启动 EXE、桌面运行时、媒体组件、字体与说明 |
| `*-update.zip` | 程序、桌面运行时和说明，不含媒体 `tools` |
| `.sha256` | 对应附件的文件完整性校验值 |

完整包内置 Electron 桌面界面，用户无需另选组件或联网下载。构建过程会验证固定媒体组件和桌面运行时的来源、哈希及许可证；只裁剪非必要翻译和上游演示资源，保留编解码及图形回退组件。

更新包只适用于已有匹配媒体组件的完整目录。组件清单变化时应提供新版完整包，不能仅覆盖程序。组件与许可证说明见[依赖说明](dependencies.md)。

## 检查产物

打包脚本会执行 Go、界面、分发脚本及安全检查，失败时停止。安全检查固定使用当前仓库选定的 Go 工具链、govulncheck 和 npm 官方审计接口；Go 检查失败、高危/严重 JavaScript 告警或无法完成审计时不会继续打包。可先独立运行：

```powershell
.\check-release.ps1 -SourceOnly
```

完整包解压到新目录后，运行 `-version`、`-check-tools` 和 `-self-test`，再检查启动、托盘、安装升级与数据保留。安装包签名后应重新生成 SHA256。

准备好旧版与新版完整解压目录后，可运行 `tests/release-upgrade-check.ps1 -OldPayload <旧版目录> -NewPayload <新版目录>`。它使用独立安装标识、注册表和合成数据，检查运行中升级拦截、旧版覆盖升级、重装、备份回退和卸载保留数据；不会替换现有安装或终止用户进程。

打包完成后，本地两个启动 EXE、桌面运行时和组件清单会成套更新，旧文件保留在 `work`。如果当前本地工具箱正在运行，跳过本地替换，已生成的发布附件仍可使用。

发布前先将 [下一版本预告](releases/next.md) 按正式版本整理为对应版本说明，同步 `VERSION`、CHANGELOG 与文档目录；旧版说明保留为历史，不能把未发布功能补写成旧版已经支持。核对应用目录修订号与数量、新增图标及许可，并确保新增源码、目录 JSON 和网页资源都已纳入提交。

运行 `check-release.ps1 -SourceOnly`，再用实际安装包验收升级、托盘退出和数据保留。核对 README、使用指南和截图索引里的图片与当前版本界面一致，使用合成素材，避免带入真实目录、私人连接和凭据。应用数量以目录为准，语法校验、代表性实测与各平台真机范围分别写明。

发布时保持 Git 标签、程序版本与更新说明一致。配置、笔记、密码库、历史、日志、下载缓存、测试素材和本地生成目录不得加入分发包；用户数据保留规则见[安装说明](installation.md)。

单独执行 `.\tests\release-security-check.ps1` 可以复查安全门禁；它不会构建、发布或修改用户数据，需联网访问漏洞库。镜像内原生媒体库告警另见[安全检查记录](security-review.md)，不能由 Go/npm 门禁替代评估。最终发版前另按[发版验收清单](release-readiness.md)完成实际产物验证。
