# Windows、Linux 与 macOS

[文档目录](README.md)

[返回首页](../README.md) · [资源管理器](file-browser.md)

当前源码包含 Windows、Linux/macOS 的平台实现。现有发布包与其中的 `tools` 是 Windows 组件，不能直接复制到其他系统运行。Linux/macOS 可通过源码构建并安装对应系统和 CPU 架构的依赖；也可使用 [Docker 部署](docker-deployment.md)（Linux 容器）；不要使用 Windows 的 `.exe` 组件。

## 构建与启动

安装 Go 1.26.12 或更新版本后，在仓库根目录运行以下命令。

```sh
sh build.sh
./work/build/hamster-toolbox
```

程序默认使用浏览器作为界面；Windows x64 完整包内置独立 Electron 界面，详见[安装说明](installation.md)。macOS 通过系统 `open` 打开浏览器，Linux 优先使用 `xdg-open`，缺少它时使用 `gio open`；没有桌面环境时使用 `-no-open`，并保留终端打印的本机入口。

```sh
./work/build/hamster-toolbox -no-open -port 8787 -data /path/to/private-toolbox-data
./work/build/hamster-toolbox cli rename --root /path/to/media --prefix '整理-'
```

CLI 默认预览，确认后添加 `--execute` 执行。页面复制命令按服务所在系统生成：Windows 为 PowerShell，Linux/macOS 为 sh/bash/zsh。自定义数据目录要放在不共享给访客的位置；不要通过穿透开放本机管理端口。

## 功能与依赖

| 功能 | Linux/macOS 情况 |
| --- | --- |
| 目录统计、批量改名、编号 | Go 核心逻辑可用，无额外依赖；文件名同时遵守跨平台安全规则及本机字节长度限制 |
| 图片、视频、媒体信息、元数据、PDF、视频拼图 | 安装当前系统的 FFmpeg/FFprobe、ImageMagick 7、ExifTool；中文图册/拼图还需要中文字体。页面下载说明与自动查找按系统调整 |
| 7-Zip 打包、解压、分卷与校验 | 使用本机 `7zz`、`7z` 或 `7za`；实际格式支持取决于所安装的版本，RAR 需要包含对应解码支持 |
| 资源管理器、内网共享与远程访问 | 可用。Windows 显示盘符；Linux/macOS 显示文件系统、用户目录及常见挂载位置，也可输入 `/mnt/...` 或 `/Volumes/...` |
| 计划任务 | 共用调度器；Windows 脚本选 PowerShell／CMD，Linux/macOS 选 sh／bash，依赖实际安装；本机和完整远程工作台管理员均可管理 |
| 终端 | 本机 Shell 无需 SSH；Linux/macOS 可使用 Bash、Zsh 或 Shell。各平台共用 SSH / SFTP、分屏、跳板机、代理、转发与浏览器终端；Windows 使用系统账户加密凭据，Linux/macOS 使用本地密钥和账户文件权限保护 |
| 私密笔记、富文本与 Markdown、加密附件、历史版本与备份 | 使用主密码加密，Windows/Linux/macOS 共用实现，不依赖 Windows 账户加密；Linux 已实际验证笔记、附件及完整备份 |
| mpv 原生图片/视频窗口 | 安装本机 mpv 或指定可执行文件；独立窗口和硬解取决于桌面环境、解码器与驱动，共享访客不调用主机播放器 |
| 回收站/废纸篓 | macOS 使用系统 Finder；Linux 使用 `gio trash` 或 `trash-put`。缺少程序、没有桌面会话或磁盘不支持时报告失败并保留源文件，不自动改为永久删除 |
| 常用密码列表 | 当前只支持 Windows 账户加密；Linux/macOS 隐藏密码库入口，打包和解压仍可临时输入密码或通过 CLI 的密码环境变量使用 |
| 外部去重软件入口 | 可选择当前系统的 GUI 可执行文件；第三方软件是否提供对应版本、依赖是否齐全，以其发布页为准，需要桌面环境 |
| 显卡视频编码 | 当前尝试 NVIDIA NVENC、Intel QSV、AMD AMF，不可用时回退 CPU。尚未接入 macOS VideoToolbox、Linux VAAPI；macOS 当前主要使用 CPU。mpv 的硬件解码与压缩编码是不同功能 |
| 安装器、系统托盘与登录自启开关 | 当前仅提供 Windows 实现；Linux/macOS 使用普通服务模式，自行配置系统启动方式 |

原生文件操作在 Linux/macOS 使用系统的“不覆盖目标”重命名接口。符号链接、系统目录、工具箱程序和数据目录保护仍然生效。共享磁盘/文件系统根目录时，受保护内容不会列出或开放直接访问；批量处理工具继续禁止把根目录作为输入。

## 选择对应版本

| 平台 | 使用方式 |
| --- | --- |
| Windows x64 | 下载完整安装包或完整便携包，包含桌面界面及媒体组件 |
| Windows ARM64 | 核心程序需从源码构建，媒体组件需自行准备 |
| Linux x64 / ARM64 | 从源码构建，通过浏览器操作，安装本机依赖 |
| macOS Intel / Apple Silicon | 从源码构建，通过浏览器操作，安装本机依赖 |
| Android / iOS | 浏览器访问电脑的共享服务，不提供手机原生安装包 |

其他设备访问时，文件和任务仍位于运行工具箱的电脑。手机可使用浏览器预览；mpv、系统文件管理器及其他本机程序入口只在服务端电脑使用。

终端的跨平台构建已检查 Linux x64/ARM64、macOS Intel/Apple Silicon 和 Windows ARM64；桌面窗口、中文组合输入与手机布局在 Windows 的 Chromium 环境验证。构建通过不等于各系统图形环境、输入法和 SSH 服务配置均已实机验证。

## Docker 管理

Docker 页面支持桌面和移动浏览器。Windows 本机连接 Docker 命名管道，Linux/macOS 连接本机 Unix Socket；SSH 模式从工具箱所在电脑连接目标主机。通用 API 按 Docker 引擎版本协商；Compose 使用目标环境的 CLI 和插件。远程 Windows Compose 暂不提供，应用商店适用于 Linux 容器。测试和实机验证范围见 [Docker 管理](docker.md) 与 [测试说明](testing.md)，源码跨平台构建通过不等于所有 Docker Desktop/操作系统组合均已实机验证。

Docker 本机安装按系统和架构选择流程：Windows / macOS 使用官方 Desktop 安装器并校验文件，常见 systemd Linux 使用官方软件源和包管理器；不支持的环境显示手动安装指引。Windows Server 不自动安装 Docker Desktop。系统授权和首次条款确认需要用户在本机完成，远程管理员不能调用本机图形安装入口。安装器的实际操作系统部署仍需在对应实机验收，跨平台构建和合成测试不替代安装实测。

## Linux 实机验证范围

已在 CentOS 7 x86_64（Linux 3.10、glibc 2.17）的无桌面虚拟机上验证核心程序，使用当前系统可运行的 FFmpeg、ImageMagick 7、ExifTool、7-Zip 和中文字体完成 11 项批处理工具的预览及实际执行。资源管理器、私密笔记、计划任务、SSH / SFTP、本机终端、Docker Unix Socket、应用商店和 Compose，以及完整远程管理员和只读共享均已实测，包含电脑和手机宽度的网页检查。

媒体组件和字体仍需自行准备；仅启动核心程序不会自动具备全部媒体处理能力。此次服务器没有图形桌面，未验证 Linux 上的 mpv 独立窗口、Video Duplicate Finder 窗口或系统文件管理器唤起。Linux 不提供现有 Windows 安装器、Electron 完整包及托盘功能；本次 x86_64 实测也不替代其他发行版、ARM64 或显卡环境的验证。
