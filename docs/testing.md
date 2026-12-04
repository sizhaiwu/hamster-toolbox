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
go test . -run '^TestNativeMediaRealPlayer$' -count=1 -v -timeout 120s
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

`go test . -run "TestSSH|TestRemoteWorkspaceSSH"` 使用本机回环地址上的合成 SSH / SFTP 服务：真实握手、加密私钥登录、PTY、中文输入输出、文件冲突、下载凭证、管理员隔离与退出清理；还覆盖交互式验证、跳板机、HTTP CONNECT / SOCKS5、双向固定目标转发、配置加密迁移和日志轮换。测试终端只回显，不执行系统命令；文件系统仅在内存中，不连接真实服务器。`node tests/servers-check.cjs` 覆盖界面交互。

`TestSSHBrowserFixture` 是默认跳过的实际浏览器辅助环境。为 `HAMSTER_SSH_BROWSER_QA` 指定绝对临时目录再单独运行此测试，目录中会生成 `fixture.json`，包含仅限本次测试的本机页面地址与合成管理员口令；测试浏览器完成后写入 `done` 文件结束，最长保留三分钟。该目录不可提交到仓库。可据此检查终端颜色、中文组合输入、编辑器样式、手机布局和远程管理员页面。

## Windows 托盘交接

`node tests/desktop-client-close-check.cjs` 覆盖安装版托盘接管、失败回退、心跳中断后的窗口恢复、未保存内容及后台退出保护。`go test . -race -run TestDesktop` 检查接管身份、续期、过期、旧客户端释放隔离与本机接口边界。

在交互式 Windows 桌面中设置 `TOOLBOX_DESKTOP_TRAY_TEST=1` 后，运行 `go test . -run ^TestDesktopTraySurvivesGCAndTaskbarRecreation$ -count=1`，可检查真实托盘图标的隐藏、释放及过期恢复，以及任务栏重建时不出现重复图标。此测试仅操作合成测试窗口和图标。
