<p align="center"><img src="web/hamster-logo.png" width="136" height="136" alt="抱着资源文件夹的动漫仓鼠"></p>
<h1 align="center">仓鼠工具箱</h1>

整理、处理和收藏本地资源的工具箱。通过桌面窗口或浏览器操作，在本机处理文件；也能用命令行批处理，或共享资源给手机和其他电脑。

## 能做什么

- **私密笔记**：本地加密的富文本 / Markdown 笔记，支持图片文件、历史、回收站和自动备份。[使用说明](docs/private-notes.md)。
- **计划任务**：定时执行脚本、GET / POST 请求，支持脚本库参数模板、常用周期、Cron、批量管理、导入导出和执行记录。[使用说明](docs/schedules.md)。
- **Docker 管理**：连接本机或 SSH 主机，管理容器、镜像、Compose 项目、日志、终端、网络与存储卷，提供本机安装、可独立更新的应用商店、参数化部署与完整模板、镜像简介与仓库管理。[使用说明](docs/docker.md)。
- **终端**：直接打开本机 Shell，也支持 SSH 多标签、分屏、广播、跳板机与代理、二次验证、端口转发和配置迁移，配合 SFTP 管理远程文件。[使用说明](docs/servers.md)。
- **整理命名**支持目录统计命名、批量重命名、按媒体信息命名，以及目录编号、续号和[按旧编号顺序重排](docs/usage.md#目录批量编号)。
- **图片与视频**：清理元数据、压缩图片和视频、生成视频缩略图拼图、PDF 图册索引。
- **打包与解压**：7-Zip 加密、分卷、附加说明文件；识别常见及仅有 `.001/.002` 后缀的分卷，显示解压进度；Windows 可加密记住最近使用的密码。
- **[资源管理器](docs/file-browser.md)** 可并排浏览最多四个目录，跨栏拖放文件，按目录记忆布局，搜索子目录和预览文件。支持上传续传、跨盘移动及同名文件对比。本机可自动统计目录大小、撤销和重做文件操作。Windows 本机还可管理回收站、固定系统右键命令、浏览 WSL 目录和连接网络位置。
- **多种观看方式**：浏览器预览支持兼容播放和 360p、480p、720p 低带宽画质，也可悬停播放或悬浮查看。桌面端默认独立仓鼠预览；本机 mpv 支持硬解、多窗口、AB 重复及播放结束动作。
- **语言与外观**：通用设置按用途分组，提供八种界面语言、浅色和深色主题，以及强调色、字体和字号设置。[界面设置说明](docs/usage.md#通用设置与任务提醒)。
- **共享与自动化**：多个目录或磁盘根目录共享，适配电脑、手机和平板；提供 CLI 和页面复制命令。去重可打开另行安装的 Video Duplicate Finder。
- **完整远程工作台**：独立管理员登录，从手机使用工具箱、资源管理器、私密笔记、计划任务、终端和 Docker 管理。[开启方法](docs/remote-workspace.md)。

[v0.3.8 版本说明](docs/releases/0.3.8.md) 介绍[本地 AI 字幕](docs/ai-subtitles.md)、mpv 进度条画面预览和桌面更新提醒。Windows 桌面实时字幕也可为浏览器、网盘客户端和其他播放器显示翻译。字幕模型按需下载，共享访客使用字幕需要主机授权。

**本机选择「替换且不备份」后，旧文件不进回收站，整个批次无法撤销。** 需要撤销时，请在冲突窗口勾选保留旧文件。

[全部功能](docs/features.md) · [输入输出示例](docs/examples.md) · [文档目录](docs/README.md)

## 开始使用

1. 在 [最新正式版发布页](https://github.com/sizhaiwu/hamster-toolbox/releases/latest) 下载 **Windows x64 安装包 `*-setup.exe`**，也可选择完整便携包。源码包、`*-app.zip` 和 `*-update.zip` 不能单独使用，旧版可能不含本文全部功能。
2. 安装后使用桌面或开始菜单快捷方式；便携版完整解压后运行 `hamster-toolbox-desktop.exe`。完整包默认在独立桌面窗口打开，可切换浏览器；托盘可再次打开或退出。见[安装说明](docs/installation.md)。
3. 批处理先“扫描并预览”，核对后执行；浏览文件则进入左侧“资源管理器”。

不同工具可并行运行，左侧显示各自进度。顶部[任务历史](docs/task-history.md)可查看执行结果；图片/视频压缩、元数据清理及视频缩略图支持重扫失败和未完成文件，核对后继续处理。

Docker 部署：仓库提供 Dockerfile 与 Compose，可运行 `docker compose up -d --build` 从源码构建；默认仅在宿主机回环地址开放管理入口。见[Docker 部署指南](docs/docker-deployment.md)及[安全检查记录](docs/security-review.md)。

Windows 完整版内置媒体处理、7-Zip 和 mpv 组件，无需安装 Go、Python 或 Node.js。去重软件需另行下载；Linux/macOS 请[从源码构建并准备本机依赖](docs/platforms.md)。

需要控制台或 CLI 时使用 `hamster-toolbox.exe` / `start-toolbox.cmd`。安装版和便携版可选择 Windows 登录后静默自启（默认关闭）；工具箱页面底部“关于与更新”显示当前版本和最新正式版，详见[安装与更新](docs/installation.md)。

先用[合成体验素材](samples/README.md)试用。媒体处理默认保留原件；改名直接修改名称，文件清理默认关闭。其他设备需先在本机开启共享，远程访问见[加密组网与内网穿透](docs/remote-access.md)。

## 界面预览

**工具箱页面**：工具分组可折叠；设置在左，任务状态、处理预览和运行日志在右；操作按钮常驻底部并预留空间，预览和日志可独立收起。

![工具箱页面](docs/images/toolbox-current.jpg)

**通用设置**：在「常规」切换语言，在「外观」选择主题、强调色、字体和字号。

![通用设置的语言与地区](docs/images/settings-language-current.png)

**笔记页面**：支持富文本和 Markdown 分栏、图片文件附件、全屏和侧栏折叠。

![笔记页面与实时预览](docs/images/private-notes-desktop-current.jpg)

**资源管理器**可以从[此电脑](docs/images/explorer-computer-current.jpg)打开最近使用的文件，或[并排浏览两个目录](docs/images/explorer-split-current.jpg)。详细列表支持[排序与分组](docs/images/explorer-sort-current.jpg)，[窗口化编辑器](docs/images/explorer-editor-current.jpg)支持目录树、多文件标签和代码高亮。

![资源管理器的照片瀑布流，合成素材示例](docs/images/explorer-photos-current.jpg)

**终端**：本机 Shell 与 SSH 多连接、分屏和广播输入，配合远程文件栏操作服务器。

![终端与远程文件](docs/images/servers-desktop-current.png)

**Docker 应用商店**：常用应用填参数安装，复杂应用核对完整部署模板；应用清单可独立更新，支持按名称、用途和镜像查找，以及已添加筛选和内存建议排序；支持本机与 SSH Docker 主机。

![Docker 应用商店，合成环境](docs/images/docker-store-current.png)

更多操作见[使用指南](docs/usage.md)、[私密笔记](docs/private-notes.md)、[资源管理器](docs/file-browser.md)和[媒体预览](docs/media-preview.md)。

其他设备访问的[口令页和登录后界面](docs/remote-access.md#访客访问示例)见远程访问文档。

## 文档与贡献

[使用文档](docs/README.md) · [CLI 手册](docs/cli-reference.md) · [常见问题](docs/faq.md) · [更新记录](CHANGELOG.md)

参与开发：[源码构建](docs/development.md) · [测试](docs/testing.md) · [打包](docs/packaging.md)。组件要求见[依赖说明](docs/dependencies.md)，文件保护与笔记注意事项见[安全说明](docs/safety.md)。

项目代码采用 [MIT](LICENSE) 许可证。Go 运行时与模块许可见 [Go 依赖声明](release/GO-DEPENDENCIES.txt)。第三方组件保留各自许可证，见[第三方说明](release/THIRD-PARTY.txt)和[终端前端许可](release/TERMINAL-LICENSES.txt)；仓鼠形象见[品牌素材](docs/brand/README.md)。
