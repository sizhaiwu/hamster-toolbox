# 开发测试

[文档目录](README.md) · [开发说明](development.md) · [构建分发包](packaging.md)

本页供贡献者使用，普通用户无需运行测试。

## 基础检查

安装符合 `go.mod` 要求的 Go 和 Node.js 20.19+，在仓库根目录运行：

```sh
npm ci --ignore-scripts
go test ./... -count=1
go vet ./...
npm run test:ui
```

Go 测试覆盖文件保护、媒体处理、笔记、共享、计划任务和桌面接口。界面测试使用模拟接口，检查交互、状态恢复、错误处理和请求隔离。

在 Windows 上使用支持命名数据流的临时卷，可运行 `go test ./internal/toolbox ./cmd/hamster-toolbox -run 'TestBrowser(MoveStreams|MergePlanned|TransferPreview)' -count=1 -v`，复核只读文件、附加数据变化、目录合并与多批次同名处理。`work/go.mod` 将临时程序与应用模块隔开，`work/` 下的其他本地文件仍由 Git 忽略。

## 桌面与手机布局

下面三组检查使用已编译的程序和隔离的数据目录。`npm ci --ignore-scripts` 会安装 Playwright，需另外准备相应浏览器。在 Windows 仓库根目录运行以下命令。将最后一个参数换成 `firefox` 或 `webkit` 可复测其他浏览器。Windows CI 还会编译临时程序，用 Chrome 逐个运行 `tests/explorer-*-browser.cjs`。

```powershell
node tests/explorer-density-browser.cjs .\hamster-toolbox.exe chrome
node tests/confirmation-appearance-browser.cjs .\hamster-toolbox.exe chrome
node tests/mobile-workspaces-browser.cjs .\hamster-toolbox.exe chrome
```

测试会测量不同行高和照片间距，检查设置保存、确认框的主题与滚动、侧栏遮罩和窄屏菜单。回收站和 Docker 使用模拟响应，手机尺寸由浏览器模拟。真实还原和移动设备触摸操作需另行验证。

## 前端构建

修改笔记或代码编辑器源码后，还应重新构建对应前端产物：

```sh
npm run build:notes-editor
npm run build:file-editor
```

## 外部组件和图形环境

外部媒体测试需要对应系统的 FFmpeg/FFprobe、ImageMagick、ExifTool、7-Zip 或 mpv。相关测试使用临时目录和演示素材，不要替换成私人文件。

Windows PowerShell 中启用原生 mpv 集成测试：

```powershell
$env:TOOLBOX_NATIVE_MEDIA_INTEGRATION='1'
go test ./cmd/hamster-toolbox -run '^TestNativeMediaRealPlayer$' -count=1 -v -timeout 120s
```

该测试需要可用图形环境，检查真实播放、窗口控制、AB 重复和播放结束动作。Linux 需要桌面显示环境；不同显卡和驱动仍需分别检查。

## 运行目录自检

完整目录可使用以下命令检查组件和批处理流程：

```powershell
.\hamster-toolbox.exe -version
.\hamster-toolbox.exe -check-tools
.\hamster-toolbox.exe -self-test
```

仓库的 `check-release.ps1 -SourceOnly` 汇总源码、界面和分发脚本检查，不生成分发包。打包方法见[构建分发包](packaging.md)。

## 终端回归

`go test ./cmd/hamster-toolbox -run "TestSSH|TestRemoteWorkspaceSSH"` 使用本机回环地址上的合成 SSH / SFTP 服务：真实握手、加密私钥登录、PTY、中文输入输出、文件冲突、下载凭证、管理员隔离与退出清理；还覆盖交互式验证、跳板机、HTTP CONNECT / SOCKS5、双向固定目标转发、配置加密迁移和日志轮换。测试终端只回显，不执行系统命令；文件系统仅在内存中，不连接真实服务器。`node tests/servers-check.cjs` 覆盖界面交互。

`TestSSHBrowserFixture` 是默认跳过的实际浏览器辅助环境。为 `HAMSTER_SSH_BROWSER_QA` 指定绝对临时目录再单独运行此测试，目录中会生成 `fixture.json`，包含仅限本次测试的本机页面地址与合成管理员口令；测试浏览器完成后写入 `done` 文件结束，最长保留三分钟。该目录不可提交到仓库。可据此检查终端颜色、中文组合输入、编辑器样式、手机布局和远程管理员页面。

## Windows 托盘交接

`node tests/desktop-client-close-check.cjs` 覆盖安装版托盘接管、失败回退、心跳中断后的窗口恢复、未保存内容及后台退出保护。`go test ./cmd/hamster-toolbox -race -run TestDesktop` 检查接管身份、续期、过期、旧客户端释放隔离与本机接口边界。

在交互式 Windows 桌面中设置 `TOOLBOX_DESKTOP_TRAY_TEST=1` 后，运行 `go test ./cmd/hamster-toolbox -run ^TestDesktopTraySurvivesGCAndTaskbarRecreation$ -count=1`，检查图标仍在时重复收到任务栏重建通知、图标丢失后的重建、桌面接管、释放和心跳过期恢复。

将 `TOOLBOX_DESKTOP_TEST_EXE` 同时设为待测 `hamster-toolbox-desktop.exe` 的绝对路径，再运行 `go test ./cmd/hamster-toolbox -run ^TestDesktopGUIAndSingleInstanceIntegration$ -count=1`。测试使用临时数据目录和随机本机端口模拟登录自启及重复启动，只向核对过进程 ID 的测试窗口发送两次 `TaskbarCreated`。通过本机接口模拟桌面端接管后，后台图标应消失，释放后应恢复。测试不会重启资源管理器或向其他窗口广播消息。

## Docker 管理测试

`go test ./cmd/hamster-toolbox -run TestDocker -race -count=1` 覆盖实际 Windows 命名管道 / Unix Socket HTTP 传输、Docker API 版本协商、真实 SSH 握手和 exec stdio 通道、键盘交互式验证、容器参数、任务隔离与取消、日志上限、加密项目持久化、下载单次凭证、Docker exec WebSocket，以及远程管理员 / 跨来源权限。测试使用合成 Docker daemon，不操作开发者的真实容器。

`node tests/docker-check.cjs` 覆盖新手创建表单、默认回环端口、挂载、输入转义、后台任务、删除确认、模板不自动部署、日志过滤和临时凭据清理，已接入 `npm run test:ui`。可通过 `HAMSTER_DOCKER_BROWSER_QA` 启用 `TestDockerBrowserFixture`，使用隔离浏览器验证真实页面、CSP、手机卡片与管理员入口。

发布前仍应在实际 Docker Desktop / Docker Engine 上补充拉取镜像、应用部署及卷持久化验收；合成 daemon 验证不能代替各平台 Docker 运行环境的实机测试。

Docker 安装回归使用合成测试数据，覆盖平台 / 架构计划、官方地址限制、下载校验失败与取消、不可执行的合成安装文件、命令参数校验、Linux 软件源脚本、用户组显式授权、本机权限及安装阶段防中断。测试不会启动真实系统安装器、安装 Docker、修改服务或用户组。实际浏览器检查安装说明弹窗、未勾选时不提交和手机布局。

Docker 首次启动回归覆盖等待设置后的自动连接和记录更新、原日志与原完成时间保留、探测节流、主机变更和其他会话隔离，以及主动断开后不自动重连。界面回归检查黄色等待提示、恢复连接状态和“查看容器”入口。

Docker 应用商店与仓库回归见 `docker_workbench_test.go`、`tests/docker-workbench-check.cjs`：覆盖参数校验、密码转义与预览脱敏、加密持久化、凭据范围与重定向、仓库浏览、推送确认、每主机默认设置、配置保留未知字段与原子备份。

本机安装 Docker CLI 后，可设置 `HAMSTER_DOCKER_COMPOSE_QA=1`，运行 `go test ./cmd/hamster-toolbox -run ^TestDockerAppRealComposeConfig$ -count=1`，使用真实 Compose 校验全部商店配置；只校验，不下载或部署。设置 `HAMSTER_DOCKER_DEPLOY_QA=1` 后单独运行 `TestDockerAppDeploymentSmoke`，会下载 Nginx 并创建随机名称、回环端口的隔离应用，验证网页访问、保留数据卷和重新部署，结束时只清理这份测试项目的容器、网络和卷，镜像作为本地缓存保留。两个实机测试均默认跳过；合成测试不会操作真实 Docker。

Windows Docker Desktop 已完成简化配方的 Compose 解析、Nginx 持久化部署和下述完整流程验收。全部应用尚未逐一完成业务验收；Linux 代表性实机范围见本页后文，macOS 真机与物理 ARM 设备仍需分别验收。

## 应用目录与公开模板检查

`TestDockerCatalogCoverageAndRecipes` 检查来源覆盖、全部简化配方、参数和脱敏预览；`TestDockerTemplateArchiveAndAssets` 检查越界路径、链接、重复路径和配套配置保留；可选 `TestDockerTemplateLiteralEnvironment` 通过真实 Compose 检查引号、反斜杠、美元符号及中文的环境变量往返。公开镜像测试使用合成 HTTP 响应检查凭据隔离、缓存、统计排序及 Markdown 安全。`node tests/docker-discovery-check.cjs` 覆盖商店分页、目录失败回退、完整模板表单和确认、临时密码清理、镜像简介及过期响应隔离。

按需使用本机 Docker Compose 做语法检查（不拉取、不创建容器）：

```powershell
$env:HAMSTER_DOCKER_COMPOSE_QA='1'
go test ./cmd/hamster-toolbox -run '^TestDockerAppRealComposeConfig$' -count=1
$env:HAMSTER_DOCKER_SOURCE_QA='1'
go test ./cmd/hamster-toolbox -run '^TestDockerPublicTemplatesRealComposeConfig$' -parallel 6 -count=1 -timeout=15m
```

第二项需要联网，下载公开部署模板，文件仅进入测试临时目录。上游源不可用或模板变化会使测试失败，需检查原因，不能删除失败用例来宣称覆盖。扩充前的 97 项简化配方（含其可选标签）与 203 项公开模板已通过 Compose 配置解析；新增配方单独重复校验。上游模板变更后需重做对应检查。当前 306 项应用的业务功能、硬件与不同系统架构尚未逐一实机验证。

## Docker 完整流程验收

`docker_lifecycle_test.go` 检查连接变更后的操作拒绝、Compose 与直接容器操作冲突、执行期间配置保护、下载退出保护、注销清理、下载凭证与连接绑定、本机停机时配置恢复、动态更新参数和并发版本、临时登录文件清理、环境变量隔离与密码日志脱敏。SSH 用合成服务进行真实握手、SFTP 登录文件传输/清理及命令参数验证。独立传输测试同时保持 9 条归档响应未读，并验证管理查询仍及时返回。

`tests/docker-container-check.cjs` 检查容器设置、勾选更新、网络接入/断开、确认词及跨主机弹窗拒绝。真实 Electron 浏览器检查同页入口、远程管理员和 320/390 像素手机布局，没有横向溢出。

以下测试会使用真实 Docker；默认跳过，只在测试人员主动启用后运行：

```powershell
$env:HAMSTER_DOCKER_LIFECYCLE_QA='1'
go test ./cmd/hamster-toolbox -run '^TestDockerLifecycleIntegration$' -count=1 -v -timeout=10m
```

验收在 Windows Docker Desktop 的 Linux 容器环境通过，包括：

- 创建容器、HTTP 访问、Shell、日志与资源统计，暂停、恢复、重启、停止和启动。
- 修改内存 / CPU 上限及重启策略，接入和断开独立网络。
- 镜像 tar 流式导出及重新导入。
- 临时本机 Registry 的密码认证、仓库登录验证、标签、推送、目录与标签浏览、重新拉取；Compose 使用明确选择的加密登录记录。
- 移除容器后保留数据卷，重新创建后读取原数据。
- 从合成源下载完整模板，预览、安装配套文件，切换应用目录后保留访问入口，更新应用、Compose 启停、日志、移除和重新部署。
- 项目环境参数不被工具箱进程中同名变量覆盖。

验收资源使用唯一的 `hamster-lifecycle-qa-` 前缀、随机回环端口及测试临时目录。结束后只清理自己的容器、网络、数据卷和标签，不调用全局清理，不修改实际引擎配置；拉取的官方镜像作为缓存保留。上述通用流程实测不等于所有商店应用的业务流程、GPU、商业授权或其他操作系统组合都已验收。

Docker 回归检查另含：`node tests/docker-states-check.cjs` 验证状态按钮、按需诊断与读取失败重试；Go Docker 测试覆盖本机 TCP/UDP 端口冲突、保留端口模拟、SSH 隔离、部署前不落盘、不重复执行以及应用状态汇总。

`node tests/docker-inspector-check.cjs` 检查分组详情、端口与挂载映射、敏感环境变量遮盖、外部项目边界、按需监控与日志、终端和创建镜像的显式入口，以及关闭后迟到响应和重新打开时的关闭事件隔离。`docker_inspector_test.go` 检查概览不返回环境变量、创建镜像确认词与同名标签拦截；`docker_resource_views_test.go` 检查镜像/存储卷使用关系的批量查询和查询失败降级。

容器详情改版另用隐藏的 Electron 浏览器连接合成 Docker HTTP / 命名管道及 SSH 服务，检查桌面、320/390 像素布局和远程管理员资源加载。此项不连接真实 Docker，不代表新增创建镜像操作已在所有平台实机验收；Linux/macOS 另做交叉编译检查。

### 真实页面安装与卸载验收

2026-12-07 补充了分层随机抽样：从不同安装类型中抽取应用，并加入权限、主机限制和新版数据库目录的回归项。Windows Docker Desktop 的真实商店页面完成 20 项安装、访问或数据库读写、日志、重启与卸载；测试均使用独立名称、回环端口和合成数据。

| 安装类型 | 实测应用 |
| --- | --- |
| 静态网页 | Excalidraw、IT-Tools |
| 数据库与多服务 | MariaDB 11.8、MySQL 8.4、PostgreSQL 18、WordPress |
| 文件与媒体 | File Browser、Cloudreve、OpenList、Jellyfin |
| 监控、导航与开发 | Uptime Kuma、Grafana、Homepage、Flare、Verdaccio |
| 其他有状态应用 | Memos、Gotify、RedisInsight、RabbitMQ、n8n |

Linux 版本另外通过真实页面，以 POSIX 主机目录验证 OpenList、File Browser、Grafana、n8n、Homepage、Memos、PostgreSQL 18 和 WordPress；修复 Grafana、n8n 的空目录权限后 8 项均通过，Prometheus 另行补测通过。Grafana 验证管理员登录与仪表盘写入读取，Gotify 验证创建应用与发送消息；数据库使用 SQL 或 Redis 命令验证读写，重启后再次读取。OpenList、Grafana、n8n、PostgreSQL 18 还验证移除容器后重新部署保留数据。

ARM64 使用模拟运行的真实 Linux/arm64 镜像验证 OpenList、Grafana、PostgreSQL 18，核对容器实际镜像架构，完成访问、读写、重启、重建与卸载。Linux 测试使用隔离的工具箱进程和真实本机引擎，目录由本次测试独占的数据卷提供；不需要接入线上服务器。Windows、Linux、macOS 的 amd64/arm64 均通过编译检查，Linux 另运行 Docker 后端自动化用例。**ARM64 模拟测试不是物理 ARM64 或 macOS 实机验收。**

同时读取 102 个镜像标签的实时平台元数据：本次目录中的 One API、Redis Commander 仅含 amd64，已加入安装限制；其余已核查标签含 amd64/arm64。镜像标签会更新，此结果不代表未来标签、203 项完整外部模板、外部账号凭据、GPU、付费授权或所有应用业务流程均已验收。

抽样驱动为 `tests/docker-matrix-browser.cjs` 与 `TestDockerRepresentativeBrowserFixture`，默认跳过；设置绝对目录 `HAMSTER_DOCKER_MATRIX_QA` 后启动夹具，并用该目录启动 Electron 驱动。`TestDockerCatalogPlatformAudit` 同样默认跳过，使用 `HAMSTER_DOCKER_PLATFORM_AUDIT` 输出目录启用只读元数据核查。验收结束通过页面移除测试容器、配置和卷，并按精确资源归属兜底清理；不调用全局清理，不卸载用户原有应用。

`docker_openlist_test.go` 检查 OpenList 数据目录初始化与 Compose 转义、远程路径、旧目录配方兼容和自定义入口保护。设置 `HAMSTER_DOCKER_OPENLIST_QA=1` 后运行 `go test ./cmd/hamster-toolbox -run '^TestDockerOpenList' -count=1 -v -timeout=5m`，使用已安装的官方镜像和独立 `hamster-openlist-qa-` 资源。2026-12-07 在 Windows Docker Desktop 的 Linux 引擎实测通过：新数据卷及主机目录首次启动、HTTP 就绪、主进程 UID/GID 1001、普通用户写入、重启保留数据，以及已有内容的目录权限不足时拒绝修改并保留所有者与文件。此测试不改动用户应用、不重置管理员密码，也不代表其他平台已经实机验证。

桌面“打开应用”回归另外覆盖 `desktop-client/policy.cjs` 的可信 Docker 页面例外与主进程窗口打开处理器，保留其他页面的回环地址限制。真实 Electron 验收使用生产外链策略后读取 Nginx 欢迎页，应用日志验证停留在“已安装应用”、不创建 Compose 日志任务。`docker_project_logs_test.go` 检查项目范围和只读调用；`tests/docker-container-refresh-check.cjs` 检查状态自动更新、搜索/选择保留及切页停止轮询。

`docker_advanced_test.go` 覆盖构建上下文路径、日志时间范围、备份归档路径与特殊文件拒绝。设置 `HAMSTER_DOCKER_ADVANCED_QA=1` 后运行 `go test ./cmd/hamster-toolbox -run '^TestDockerAdvanced' -count=1 -v -timeout=7m`，使用本机真实 Linux Docker 引擎验证 Dockerfile 构建、独立容器重建与数据保留、错误启动参数触发回退、目录备份与新卷恢复后读取原数据。只创建并清理唯一 `hamster-advanced-qa-` 前缀资源，不更改引擎配置。`tests/docker-advanced-check.cjs` 检查构建与重建确认、选中字段、时间筛选和恢复入口；此类界面检查不会部署真实容器。

2026-12-06 在 Windows Docker Desktop 的 Linux 引擎进行真实页面验收，使用 Nginx 独立测试应用，验证：商店填写与预览、确认安装、从卡片打开欢迎页、占用端口错误提示且不遗留配置、详情与监控、真实访问日志、Shell 写入与 HTTP 读取、确认创建本地镜像、停止/启动/重启、移除容器、保留数据重新部署，以及最终移除配置、数据卷和快照。随后复核原有容器、镜像、卷和网络的 ID 清单一致。原有真实后端全流程验收也再次通过。

界面驱动在 `tests/docker-real-browser.cjs`，使用不可见的 Electron 页面，不占用系统鼠标、键盘或剪贴板。配套 `TestDockerRealBrowserFixture` 默认跳过；需将 `HAMSTER_DOCKER_REAL_BROWSER_QA` 设为绝对测试目录，并在该目录生成 `fixture.json` 后，用同一环境变量启动 Electron 驱动。驱动需要可用的 Electron 运行时；它不是 `npm run test:ui` 的默认用例。测试会在本机真实 Docker 创建独立资源，仅在明确允许实际安装和卸载测试时运行。

测试资源使用唯一的 `hamster-real-ui-qa-` 前缀与 Compose 项目标签，绑定随机回环端口，配置使用临时数据目录。浏览器退出后 Go 用例核验结果并按该标签清理自己的资源，不全局清理或更改引擎设置。结果、截图、会话地址和测试配置保存在本地测试目录，不作为公开文档截图提交。此验收覆盖 Nginx 与通用操作，不代表全部商店应用或所有平台组合已逐一实机验收。

### 本机终端与 Docker 反馈回归

- 本机 PTY：Windows PowerShell 7、Windows PowerShell、CMD 实测中文输出、尺寸调整、自然退出、后台恢复、管理员隔离与断开清理子进程；Linux amd64 在隔离容器内实测 Shell，测试后自动移除容器。
- 真实无界面 Electron：本机 PowerShell 输出经 WebSocket 与 xterm 展示中文，离开后恢复同一会话，验证独立小窗页面和手机宽度；共享、桌面选项验证 1360 / 390 / 320 像素布局。测试使用隔离工具箱服务，不操作线上服务。
- Docker 镜像搜索：加载、耗时、取消、失败重试、国内源切换、私有凭据隔离与过期响应丢弃；公共源可用性与标签能力单独做只读检查。
- Docker 日志：API 使用 Unix 时间参数，验证最近 3 天、7 天和自定义区间；快速切换合并为最终读取条件，关闭自动刷新仍会处理手动选择。
- 操作提示验证居中、位于弹窗上层且不截获点击。全量 Go 与 UI 回归、Go vet 和 Windows/Linux/macOS 的 amd64/arm64 编译通过。跨平台编译不等同于各平台真机交互测试，macOS 与 ARM64 本机终端仍需对应设备验收。

### Linux 虚拟机完整实测

2026-12-07 在 CentOS 7 x86_64、Linux 3.10、glibc 2.17 的真实虚拟机执行验证。使用独立程序和数据目录、回环管理端口及 SSH 隧道，媒体组件只解包到临时目录，不安装系统软件或调整已有服务。

- 服务端 277 项与工具核心/媒体集成 170 项顶层回归通过；35 项服务端和 3 项工具专项测试因未启用对应图形/专用环境而跳过。另验证 Docker 样式资源路由回归。
- 11 项批处理工具同时通过二进制自检和真实网页预览/执行；含中文路径、媒体元数据、PDF 图册、图片/视频压缩、缩略图、加密及分卷解压。
- 实际网页验证 Linux 目录、资源新建/重命名/删除和图片/视频预览；笔记加密、附件、完整备份、网页保存和刷新恢复；计划任务 sh、GET/POST、周期预览、任务日志与清空；本机终端与独立小窗页面。
- 使用真实 OpenSSH / SFTP 验证指纹、密码认证、文件新建/读取/版本校验保存/重命名/下载/删除；远程管理员可使用本机 PTY。
- Docker 使用真实 Unix Socket，完成受限临时容器的创建、日志时间筛选、监控、启停、重启、暂停/恢复、重命名、删除及独立网络/卷清理。应用商店 Nginx 完成预览、安装、HTTP 响应、Compose 校验和启停、卸载；复用测试传入镜像，未更新已有业务镜像。
- 验证完整远程管理员的五个工作空间、独立笔记口令、移动布局、只读共享及服务端写入拒绝。实测发现并修复 Docker 共用 Markdown 样式路径错误。

测试前后对比原有 6 个业务容器的 ID、运行状态、启动时间和重启次数；测试期间未重启已有服务、改防火墙或 Docker 引擎配置。临时应用、容器、卷、网络、镜像、端口和测试目录清理后再做最终确认。原生 GUI、GPU 和 ARM64 不在此次实机覆盖范围内。


### 新增常用应用与卸载回归（2026-12-07）

应用目录扩展至 306 项，其中 103 项简化配方通过真实 Compose 配置解析。新增六项镜像的实时元数据包含 Linux amd64/arm64；这是镜像架构核查，不能代替物理 ARM 或 macOS 真机测试。

Windows Docker Desktop 的 Linux amd64 引擎通过真实商店表单安装 BentoPDF、PairDrop、linkding、Actual Budget、ntfy、CyberChef，验证 HTTP 访问、当前页日志、重启后可用，以及从页面卸载并清理测试卷。linkding 另验证初始化管理员密码、写入书签与重启后读取；ntfy 验证发布通知、读取及重启后消息缓存。Actual Budget 验证数据目录写入读取；BentoPDF、PairDrop、CyberChef 验证服务启动和重启，不代表所有 PDF 转换、浏览器跨设备传输、外部银行同步或转换配方已逐项验收。

使用已有 `TestDockerRepresentativeBrowserFixture` 与 `tests/docker-matrix-browser.cjs`，将 `HAMSTER_DOCKER_MATRIX_APPS` 设为 `bentopdf,pairdrop,linkding,actual-budget,ntfy,cyberchef` 可限定样本。只创建随机前缀的独立应用及数据，结束时清理所属容器、网络、卷和配置，下载镜像作为缓存保留，不运行全局 prune。

`docker_catalog_upgrade_test.go` 验证旧在线目录补入新配方、已有条目不覆盖及手动导入目录不自动变更。`tests/docker-store-filters-check.cjs` 覆盖已添加与配置保留记录、未添加、多关键词、全角输入、镜像路径、中文别名和排序。界面检查不实际部署应用。

`docker_app_uninstall_test.go` 覆盖卸载确认、配置版本冲突、失败及持久化异常不丢配置。设置 `HAMSTER_DOCKER_UNINSTALL_QA=1` 后运行 `go test ./cmd/hamster-toolbox -run '^TestDockerApplicationUninstall' -count=1 -v`，使用已有 Nginx 镜像验证完整卸载及同项目遗留容器清理，并实际读取保留的数据卷与主机文件。测试不拉取镜像，只清理自己创建的唯一前缀资源。`tests/docker-app-uninstall-check.cjs` 验证确认/取消、正在卸载、失败重试与成功后自动清除卡片。

本次功能修改通过全量 Go 回归、Go vet、完整 UI 回归、分发脚本检查，以及 Windows/Linux/macOS 的 amd64/arm64 编译。隐藏浏览器另检查 1360/390 像素的筛选栏、排序与中文用途搜索，无横向溢出。39 份 Markdown 文档的本地文件链接有效；跨平台编译不代表各系统均已实机安装。

## 可选远程管理员 2FA

`go test ./...` 覆盖默认关闭兼容、确认绑定、过期与取消、动态码及恢复码防重放、重启持久化、配置损坏和落盘失败时拒绝登录、普通共享保存保留 2FA、远程禁止管理和跨地址账号限流。`npm run test:ui` 包含 `tests/workspace-mfa-check.cjs`，验证绑定确认、恢复码保存确认、关闭确认、敏感内容清理、迟到响应及远程登录挑战。

Windows 隐藏 Chromium 验收使用 `TestWorkspaceMFABrowserFixture`：临时数据目录、合成口令、本机 HTTP 管理端及自签名 HTTPS 远程端，实际完成二维码绑定、启用、旧会话撤销、动态码登录、恢复码登录及重复拒绝、本机关闭后口令登录，并检查桌面与 390px 布局。不触碰用户共享配置、Docker 容器或终端。此验收不代表 Linux/macOS 物理设备或真实手机验证器已实测；六种目标的交叉构建仅验证编译。

## 容器部署与安全回归

`http_security_test.go` 覆盖登录请求体期限与重置、真实 TCP 慢速请求、同源/空令牌拒绝、健康检查和停止取消。可运行 `go test ./cmd/hamster-toolbox -race -run "TestLoginBody|TestSlowAuthentication|TestManagementHealth|TestContainerDocker|TestWorkspaceMFA|TestRemoteWorkspace"`。

构建 `docker build -t hamster-toolbox:local .` 后，运行 `python tests/docker-deployment-check.py --image hamster-toolbox:local` 完成独立 Compose 项目的实际部署验收；脚本会在 finally 中清理仅由它创建的项目容器、网络及命名卷。CI 包含该流程。安全扫描的范围、结果及剩余告警见[安全检查记录](security-review.md)。

## 单实例与退出可靠性

`instance_lock_test.go` 验证同目录互斥、不同目录独立、重复清理以及进程异常退出后自动释放系统锁；`shutdown_reliability_test.go` 验证退出期间拒绝新任务、等待已接受的 HTTP 写入、收尾加密备份并清理笔记会话密钥。实际 Docker 验收另覆盖强制终止、卷保留后的重启、正文和附件的完整备份恢复，以及损坏备份不覆盖现有数据。所有故障测试使用合成数据和临时项目。
