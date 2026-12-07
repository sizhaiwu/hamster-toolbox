# 外部组件与配置

[文档目录](README.md)

[返回首页](../README.md)

完整版已包含下列组件。单独使用 EXE，或希望指定自定义程序时，可参考本页。

1. 选择左侧工具，再选择要处理的输入目录。
2. 完整版会自动找到随包的组件，批处理及本机 mpv 可使用随包组件；外部去重软件需另行安装。单独使用 EXE 时，媒体工具会提示需要的程序，并提供下载入口。
3. 点击“扫描并预览”，检查目标路径与冲突，再点击“执行预览结果”。输出路径可以留空，程序会自动生成。

| 当前工具 | 需要的程序 |
| --- | --- |
| 目录统计命名、批量重命名、目录批量编号 | 无 |
| Docker 管理 | 目标主机需有 Docker Engine；本机提供按系统下载安装入口，Compose 一并配置，组件不打入工具箱包体；SSH 主机按官方说明安装 |
| 终端（SSH / SFTP） | 程序已内置，无需另外安装终端客户端；目标服务器需开启 SSH / SFTP |
| 媒体信息命名 | FFprobe |
| 清理元数据（仅图片） | ExifTool |
| 清理元数据（含视频） | ExifTool、FFmpeg、FFprobe |
| 压缩图片 | ImageMagick |
| 压缩视频 | FFmpeg、FFprobe |
| 打包资源、解压资源 | 7-Zip（内置 7z.exe 与 7z.dll；另保留 7za.exe） |
| 视频缩略图 | FFmpeg、FFprobe、ImageMagick、中文字体（通常使用系统字体） |
| PDF 图册索引 | ImageMagick、中文字体（通常使用系统自带字体） |
| 资源管理器封面、时长与兼容预览 | FFmpeg、FFprobe、ImageMagick；普通浏览和部分直接预览无需外部组件 |
| 本机原生图片/视频窗口 | mpv（Windows 完整版随包提供） |
| 文件去重入口 | 另行安装的 Video Duplicate Finder GUI，不随包提供 |

每个工具分别记住输入目录、输出位置、参数与依赖路径。随包组件以相对路径保存，移动或更新完整版后会自动重新定位；仍可用的外部自定义程序路径会保留。切换工具后不会沿用另一个工具的输出位置或自定义依赖；第一次打开另一工具时会复用当前输入目录，减少重复选择。
设置由后端保存在当前系统用户配置目录的 hamster-toolbox/settings.json，随机端口变化或重启后仍会保留。-data 参数可以指定设置与记录目录。界面会显示保存状态，保存失败会提示。

“自动查找”优先检查 EXE 旁的 tools 文件夹，其次检查 PATH、ImageMagick 的常见安装位置。支持如下便携目录，须保留程序的完整文件夹内容：

- tools/ffmpeg/bin/ffmpeg.exe 与 ffprobe.exe（也可直接放在 tools/ffmpeg/）
- tools/imagemagick/magick.exe
- tools/exiftool/exiftool.exe 与它需要的 exiftool_files 文件夹
- tools/sevenzip/7z.exe 与 7z.dll（支持 RAR 解压）；同时保留独立的 7za.exe
- tools/mpv/mpv.exe 与随附 DLL、配置及许可文件
- tools/fonts/NotoSansCJKsc-Regular.otf（完整版内置，也支持同名 .ttf/.ttc）

无需修改 PATH：“选择文件”可以直接选程序或字体。“检查是否可用”会运行版本检测，并提示选错程序、无法启动或检测超时。

下载入口：

- [FFmpeg 官方列出的 Windows 构建](https://www.gyan.dev/ffmpeg/builds/)：[官方来源页](https://ffmpeg.org/download.html#build-windows)。选择 release essentials ZIP，解压后选择 bin/ffmpeg.exe；FFprobe 在同一包中。
- [ImageMagick Windows 下载](https://imagemagick.org/download/#windows)：普通 Windows 电脑选择 x64 安装包或便携版，选择 magick.exe。
- [ExifTool 官方下载](https://exiftool.org/)：[Windows 安装说明](https://exiftool.org/install.html#Windows)。解压完整包，将 exiftool(-k).exe 改为 exiftool.exe，保留随附的 exiftool_files 文件夹。
- [7-Zip 官方下载](https://www.7-zip.org/download.html)：推荐选择 Windows x64 完整版的 7z.exe，保留同目录的 7z.dll。Extra 包中的 7za.exe 不支持 RAR。
- [mpv 安装与下载](https://mpv.io/installation/)：本机独立看图和播放使用，完整解压对应系统的程序，不能只复制 EXE 丢弃 DLL。
- [Noto CJK 字体](https://github.com/notofonts/noto-cjk/releases)：仅在未找到系统中文字体时需要，选择 TTF/TTC 字体。

完整版请整体移动，保持两个 EXE、tools、desktop-runtime 及清单文件在一起。桌面运行时已随完整包提供，普通用户无需另装 Electron 或 Node.js。本地处理和浏览可离线使用；版本检查及下载软件需要联网，检查失败不会阻止本地任务。单独的 EXE 仍需要相应外部组件，下载链接会打开用户浏览器，工具箱不会自动安装程序。
图片压缩仅开放 JPEG、PNG、静态 WebP，需本机 ImageMagick 具备相应编码能力；图片识别统计及元数据清理仍使用各自的格式范围。
清除全部元数据会移除方向/色彩配置等标签，可能改变查看器的显示效果，请检查输出副本。
PDF 标题采用中文字体栅格渲染，保持长目录名可换行；PDF 不含可选择文本或可点击书签。
视频画质提供清晰、均衡、体积优先预设。高级设置可以调整 CRF、最小体积和最小码率；低于阈值的文件会在预览扫描时过滤，想处理全部视频时将两个阈值设为 0。

随包的微软 OpenMP 运行库位于 ImageMagick 目录，准备脚本只解包所需文件，不执行系统安装。各组件的来源、固定版本和校验值见 [tools-manifest.json](../tools-manifest.json)。项目 MIT 许可证不替代第三方组件的许可，原始许可文件会随发布包保留。

## 随包组件清单

以下版本来自仓库 `tools-manifest.json`，不是对互联网最新版本的声明。实际随包版本与 SHA256 以该清单为准：

| 组件 | 随包版本 | 核验来源 |
| --- | --- | --- |
| FFmpeg / FFprobe | 9.0.2 | [Windows 稳定构建](https://www.gyan.dev/ffmpeg/builds/) |
| ImageMagick | 7.1.2-36 | [官方发布](https://github.com/ImageMagick/ImageMagick/releases/tag/7.1.2-36) |
| 7-Zip | 26.06 | [官方发布](https://github.com/ip7z/7zip/releases/tag/26.06) |
| ExifTool | 13.64 | [官方标签](https://github.com/exiftool/exiftool/tags) |
| Noto Sans CJK | 2.004 | [Sans2.004](https://github.com/notofonts/noto-cjk/releases/tag/Sans2.004) |
| mpv | 0.42.0-38-gbcde6b93c | [仓库固定清单](../tools-manifest.json)（固定标签构建与 SHA256，使用通用 x86_64 包） |
| Microsoft OpenMP | 14.52.37029 | [微软最新运行库入口](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist) |

微软组件通过官方入口下载，验证数字签名后固定版本 URL 与 SHA256；准备脚本只解包，不运行安装程序。组件更新应重新核对来源和校验值。重新准备依赖与打包发布是独立操作，更新组件时不必立即生成发布包。

已有工作区指定的外部程序不会因为 `tools` 更新自动切换。要使用随包新版，请在相应工具中点击“自动查找”，确认组件路径位于当前工具箱的 `tools` 目录；刷新页面后再重新扫描。

“文件去重”为可选的 Video Duplicate Finder 本地软件入口，可通过页面前往 [官方 Releases](https://github.com/0x90d/videoduplicatefinder/releases) 下载 GUI-win-x64.zip。它的文件不会随工具箱捆绑，也不计入内置组件完整性检查；无此软件时，其余工具仍可正常使用。

Docker Compose 模板解析使用 [go.yaml.in/yaml/v3](https://pkg.go.dev/go.yaml.in/yaml/v3)（MIT / Apache-2.0），许可随 Go 依赖声明保留。应用清单及模板可在线更新，模板按需下载，不增加安装包中的应用镜像体积；首次安装应用需要联网，镜像和数据由 Docker 管理。
