(() => {
  'use strict';
  const root = document.documentElement;
  const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
  const languages = ['zh-CN','zh-TW','en','ja','ko','de','fr','es','system'];
  const choices = {language:languages, theme:['light','dark','system'], accent:['green','blue','violet','orange','rose','slate'], font:['default','sans','serif','mono'], fontScale:[85,90,100,110,125]};
  const catalog = new Map(`
通用设置|Settings
工作空间|Workspaces
文件整理|File organization
媒体处理|Media processing
打包与解压|Archives and extraction
让重复工作更简单|Automate repetitive work
任务状态|Task status
处理预览|Processing preview
收起|Collapse
只读预览|Read-only preview
显示范围|Display range
全部项目|All items
扫描并预览 →|Scan and preview →
执行预览结果|Run previewed changes
等待开始|Ready to start
正在提交…|Submitting…
任务处理中…|Task in progress…
正在扫描|Scanning
预览就绪|Preview ready
正在执行|Running
处理完成|Processing complete
已取消|Canceled
待处理项目|Pending items
跳过|Skipped
选择目录与参数，先预览处理结果。|Choose a folder and options, then preview the changes.
预览阶段仅扫描文件。确认列表后，再点击执行。|Preview scans the files. Review the list before running the changes.
远程管理|Remote management
只读共享|Read-only share
搜索当前目录|Search this folder
已连接|Connected
未连接|Disconnected
本机 Docker|Local Docker
本机：|Local:
远程：|Remote:
部署应用：|Deploy an app:
先启动 Docker Desktop 或 Docker Engine，再点击“连接 / 检测环境”。|Start Docker Desktop or Docker Engine, then click Connect / Check Docker.
先在“终端”保存服务器并核对指纹，再添加 SSH 主机。远程电脑需要安装 Docker，SSH 账户需要 Docker 访问权限。|Save the server and verify its fingerprint in Terminal before adding an SSH host. Docker must be installed there and available to the SSH account.
连接成功后，打开“应用商店”，选择应用，按提示填端口和密码后安装。|Once connected, use the app catalog to choose an app and enter its ports and credentials before installing.
下载与安装 Docker ↗|Download and install Docker ↗
本机没有 Docker 时，点击“安装 / 启动”即可按当前系统安装。远程连接通过 SSH，不需要开放 Docker 管理端口；普通文件共享访客无权使用此功能。|Use Install / Start to set up Docker locally. Remote connections use SSH. Docker access is restricted to authorized users.
本机终端无需配置 SSH。远程连接可同时使用终端与 SFTP 文件。|The local terminal requires no SSH setup. Remote sessions offer a terminal and SFTP.
无需安装其他终端软件；目标服务器需要开启 SSH。连接由运行工具箱的电脑发起。|Toolbox connects from this computer using the server's SSH service.
标题与正文均加密保存。主密码无法找回，请保管好密码和加密备份。默认刷新当前标签页可保持解锁；手动锁定、空闲超时或重启工具箱后需要重新验证。|Titles and contents are encrypted. Keep your master password and backups safe. Refreshing this tab can keep the vault unlocked. Locking, timing out or restarting requires verification again.
工具箱后台运行时自动执行，关闭网页不影响。退出程序、关机或休眠时不执行，也不补跑。时间使用服务端电脑的本地时区。|Tasks run while Toolbox is running, even when this page is closed. Missed runs are skipped while Toolbox is stopped or the computer is asleep or off. Times use the host's time zone.
⚙ 通用设置|Settings
通用设置分类|Settings categories
关闭|Close
常规|General
外观|Appearance
文件浏览|File browsing
标签与窗口|Tabs & windows
媒体预览|Media preview
任务提醒|Task notifications
性能与缓存|Performance & cache
共享与远程|Sharing & remote access
关于与更新|About & updates
语言与地区|Language and region
界面语言|Interface language
适用于工具箱及各工作空间的导航与常用操作。|Applies to navigation and common controls across the Toolbox and its workspaces.
跟随系统|System
启动与后台|Startup and background
登录 Windows 时启动|Start at Windows sign-in
登录后在托盘运行，仅对当前用户生效。|Run in the system tray after signing in. Applies to the current user.
正在读取启动状态…|Checking startup status…
主题|Theme
界面主题|Interface theme
浅色|Light
深色|Dark
文字|Text
界面字号|Text size
小|Small
较小|Smaller
标准|Standard
较大|Larger
大|Large
缩略图缓存|Thumbnail cache
磁盘缓存上限（MB）|Disk cache limit (MB)
达到上限后自动淘汰旧项。填 0 关闭磁盘缓存。|Older items are evicted automatically. Enter 0 to disable the disk cache.
清理预览小图|Remove cached previews
源文件和视频保留在原位置。|Original files and videos stay in place.
清空缓存|Clear cache
显示的项目|Visible items
显示隐藏项目|Show hidden items
显示文件扩展名|Show file extensions
在文件列表中显示缩略图|Show thumbnails in file lists
关闭后用文件图标显示图片和视频，仍可打开预览。|Use file icons for pictures and videos. Preview remains available.
点击与导航|Click behavior and navigation
双击列表空白处返回上一级|Double-click empty space to go up
视图与目录记忆|Views and folder layouts
默认视图|Default view
用于没有记忆布局的目录。|Used for folders without a saved layout.
媒体目录自动使用照片视图|Use Photos view automatically for media folders
当前目录中超过一半的文件是图片或视频时自动切换。子文件夹不参与统计，已记住的目录视图优先。|Switch to Photos view when more than half the files in this folder are images or videos. Subfolders are excluded. A saved folder view takes precedence.
详细信息|Details
详细列表|Detail list
紧凑列表|Compact list
图标|Icons
分栏|Columns
并排显示标签页|Show tabs side by side
取消分栏|Exit split view
与当前标签分栏|Show beside current tab
加入当前分栏组|Add to current split group
移出分栏组|Remove from split group
分栏 {number}|Pane {number}
拖动调整分栏宽度|Drag to resize panes
窗口太窄，已保留分栏组，拉宽窗口后自动并排显示。|This window is too narrow. The tabs are still grouped and will appear side by side when you widen the window.
请先完成其他分栏中的操作或保存编辑，再关闭分栏。|Finish operations or save changes in the other panes before closing split view.
分栏加载失败，请重新打开该标签页。|Could not load this pane. Reopen the tab to try again.
每组最多并排显示 4 个标签页|Each group can show up to 4 tabs side by side
切换分栏|Switch panes
快捷键|Keyboard shortcuts
资源管理器快捷键|File Explorer shortcuts
点击快捷键可修改，点击加号可添加。按 Esc 取消录入。|Click a shortcut to change it or the plus sign to add one. Press Esc to cancel.
搜索命令或快捷键|Search commands or shortcuts
全部恢复默认|Reset all to defaults
添加快捷键|Add shortcut
移除快捷键|Remove shortcut
修改快捷键|Change shortcut
按下组合键…|Press a key combination…
此快捷键不可用，请使用 Ctrl、Alt 组合键或功能键。|This shortcut is unavailable. Use a combination with Ctrl or Alt, or a function key.
{key} 已用于“{action}”。|{key} is already assigned to “{action}”.
转移到此命令|Reassign to this command
恢复所有资源管理器快捷键？|Reset all File Explorer shortcuts to their defaults?
没有匹配的快捷键|No matching shortcuts
快捷键已保存|Shortcuts saved
未设置|Not set
标签与分栏|Tabs and panes
切换标签页分栏|Toggle split view
切换到上一个标签页|Switch to previous tab
切换到下一个标签页|Switch to next tab
切换到第 {number} 个标签页|Switch to tab {number}
切换到最后一个标签页|Switch to last tab
目录导航|Folder navigation
最近访问的目录|Recently visited folders
显示或隐藏隐藏项目|Toggle hidden items
后退|Back
前进|Forward
编辑路径|Edit path
全选当前页|Select all on this page
浏览器或系统可能会拦截部分组合键。|Your browser or operating system may intercept some shortcuts.
照片|Photos
按目录记住布局|Remember layouts per folder
再次进入时恢复视图、排序、大小与间距。|Restore view, sorting, size and spacing when you return.
当前目录布局|Current folder layout
清除此目录记忆|Forget this layout
重启后恢复本机资源标签页|Restore local file tabs after restart
点击弹窗外部关闭弹窗|Close dialogs when clicking outside
桌面界面|Desktop interface
桌面窗口|Desktop window
默认打开方式|Default launch mode
独立桌面窗口（推荐）|Desktop window (recommended)
默认浏览器|Default browser
打开桌面窗口|Open desktop window
在浏览器中打开|Open in browser
打开方式|Open with
图片默认预览|Default image preview
当前页预览|Preview in this page
仓鼠独立预览窗口（桌面端）|Hamster preview window (desktop)
页面内悬浮查看|Floating preview
mpv 原生播放器（本机）|mpv native player (local)
视频默认预览|Default video preview
右键「打开方式」可为单个文件临时选择。独立窗口和 mpv 不可用时回到当前页预览。|Use Open with to choose a preview for one file. In-page preview is used if the desktop window or mpv is unavailable.
网页播放|Browser playback
打开视频自动播放|Autoplay videos
视频默认静音|Mute videos by default
记住视频播放位置|Remember video position
播放记录保存在当前浏览器。|Playback history stays in this browser.
任务结束时弹窗|Show a dialog when a task ends
任务结束时播放提示音|Play a sound when a task ends
提示音|Notification sound
关闭所有工具箱页面后，网页提醒停止。|Web notifications stop when you close all Toolbox pages.
试听|Test sound
访问设置|Access settings
管理共享目录、管理员验证、访问端口与地址。|Manage shared folders, administrator verification, ports and addresses.
配置访问|Configure access
升级方式|Update mode
更新渠道|Release channel
正式版|Stable
候选版和正式版|Release candidates and stable
每日构建及全部版本|Nightly and all releases
自动下载，托盘空闲时安装|Download automatically and install when idle in the tray
所有窗口隐藏到托盘至少 1 分钟且任务结束后安装，完成后留在托盘。|Install after all windows have been hidden for at least a minute and tasks have finished. Stay in the tray afterwards.
任务结束后安装并重启|Install and restart after tasks finish
取消预约|Cancel scheduled restart
查看更新说明|View release notes
查看更新内容|What's new
稍后提醒|Remind me later
一小时后提醒|Remind me in one hour
v{version} 已下载，等待安装|v{version} is ready to install
发现新版本 v{version}|Update available · v{version}
更新下载|Update downloads
按流量计费时暂停自动下载|Pause automatic downloads on metered connections
下载线路|Download route
保存线路|Save route
留空直连 GitHub。支持 HTTPS 镜像前缀或 HTTP 代理，连接失败时回退直连。|Leave blank for GitHub. Use an HTTPS mirror prefix or HTTP proxy, with direct fallback if the connection fails.
已预约，等待任务结束并保存编辑内容。|Scheduled. Waiting for tasks to finish and edits to be saved.
上次检查 {time}|Last checked {time}
已回退到 GitHub 直连|Using a direct GitHub connection
下次重试 {time}|Next attempt {time}
检查并提示|Check and notify
自动下载，确认后安装|Download automatically and ask to install
自动下载，正常退出时安装|Download automatically and install on exit
正在读取升级状态…|Checking update status…
检查升级|Check for updates
下载安装包|Download installer
安装并重启|Install and restart
发布页|Releases
安装前请保存内容。工具箱退出期间，终端和文件共享会暂时中断。|Save your work before installing. Terminals and file sharing pause while Toolbox restarts.
正在保存…|Saving…
已自动保存|Saved
保存失败|Save failed
任务完成|Task complete
任务失败|Task failed
知道了|OK
共享与远程访问|Sharing and remote access
本机设置|Local settings
让手机和其他设备访问这台电脑上的资源。|Access files on this computer from a phone or another device.
开启共享服务|Enable file sharing
保存后生效，并随工具箱启动；包括已开启的完整远程工作台。|Applies after saving and starts with Toolbox, including the remote workspace when enabled.
访问端口|Port
访问口令|Passphrase
显示口令|Show passphrase
共享目录|Shared folders
添加共享目录路径|Add a shared folder path
允许修改|Allow changes
完整远程工作台（管理员）|Full remote workspace (admin)
开启远程工作台|Enable remote workspace
独立管理员口令|Separate administrator passphrase
验证器两步验证（可选）|Authenticator verification (optional)
启用两步验证|Enable two-step verification
关闭两步验证|Disable two-step verification
连接地址|Connection addresses
保存并应用|Save and apply
取消|Cancel
使用说明|Help
说明|Help
编辑|Edit
打开|Open
添加|Add
选择|Select
全选|Select all
全选本页|Select this page
取消选择|Clear selection
清空|Clear
完成|Done
下一页|Next
上一页|Previous
前往|Go
刷新|Refresh
重新读取|Reload
重新检测|Check again
搜索|Search
筛选|Filter
保存|Save
复制|Copy
剪切|Cut
复制到|Copy to
粘贴|Paste
删除|Delete
移除|Remove
下载|Download
下载原文件|Download
下载当前原文件|Download original file
导入|Import
导出|Export
运行|Run
执行|Run
已保存|Saved
运行中|Running
成功|Success
失败|Failed
超时|Timed out
已停止|Stopped
已启用|Enabled
已暂停|Paused
暂停|Pause
启动|Start
停止|Stop
重启|Restart
断开|Disconnect
重新连接|Reconnect
更多|More
查看日志|View log
日志|Log
配置|Configure
显示|Show
隐藏|Hide
显示密码|Show password
可选|Optional
仅本机|Local only
刷新日志|Refresh log
清空日志|Clear log
重置|Reset
返回|Back
返回工具箱|Back to Toolbox
关闭侧栏|Close sidebar
侧栏|Sidebar
名称|Name
类型|Type
状态|Status
属性|Attributes
操作|Actions
详细|Details
详情|Details
密码|Password
用户名|Username
文件大小|Size
修改时间|Modified
创建时间|Created
扩展名|Extension
数量|Count
文件总数（含子目录）|Total files (including subfolders)
{count} 个文件|Files: {count}
至少 {count} 个文件|At least {count} files
总数量|Total files
项目数|Items
目录内容|Folder contents
仅统计当前目录下的文件，不含子目录|Only files directly in this folder, excluding subfolders
正在统计文件数量并排序…|Counting files and sorting…
{total} 项 · {files} 个文件 · {dirs} 个文件夹|Items: {total} · Files: {files} · Folders: {dirs}
图像尺寸|Image dimensions
升序|Ascending
降序|Descending
排序|Sort
排序方式|Sort by
设置|Settings
清理|Clean up
下载文件|Download file
上传|Upload
上传文件|Upload files
上传文件夹|Upload folder
新建文件|New file
新建文件夹|New folder
选择目录|Select folder
移动|Move
改名|Rename
重命名|Rename
全部分类|All categories
全部|All
导出配置|Export configuration
导入配置|Import configuration
恢复默认|Restore defaults
空闲|Idle
预览|Preview
开始|Start
运行设置|Run settings
缩略图|Thumbnails
查看图片|View image
适应窗口|Fit
完整显示图片（0）|Fit image to window (0)
全屏|Full screen
原始大小|Actual size
播放选项|Playback options
原始画质|Original quality
兼容画质|Compatible quality
兼容播放|Compatible playback
回收站|Trash
只读|Read only
仓鼠工具箱|Hamster Toolbox
仓鼠工具箱 · Hamster Toolbox|Hamster Toolbox
本机工具|Local tools
工具与工作空间|Tools and workspaces
本地运行 · 文件留在本机|Local processing · your files stay here
目录与媒体批处理|File and media batch tools
工具箱 /|Toolbox /
任务历史|Task history
查看任务历史|Task history
查看 / 复制 CLI 命令|View or copy CLI command
处理设置|Processing settings
参数与目录|Options and folders
输入目录|Input folder
输出目录|Output folder
包含子目录|Include subfolders
清理方式|Cleanup method
移入回收站（推荐）|Move to Trash (recommended)
永久删除（不进回收站）|Delete permanently
查找方式|Find method
普通文字|Plain text
查找内容|Find
替换为|Replace with
名称前缀|Name prefix
名称后缀|Name suffix
目录统计命名|Name folders by contents
批量重命名|Bulk rename
目录批量编号|Number folders
媒体信息命名|Rename by media metadata
压缩图片|Compress images
压缩视频|Compress videos
清理元数据|Remove metadata
PDF 图册索引|PDF contact sheet
视频缩略图|Video thumbnails
打包资源|Create archives
解压资源|Extract archives
重复资源清理|Find duplicate files
文件去重|Find duplicate files
按图片、视频、音频数量与总大小，统一目录名称。|Standardize folder names using media counts and total size.
批量替换名称、添加前后缀，支持正则表达式。|Replace parts of file names, add prefixes or suffixes, and use regular expressions.
给新增资源目录连续编号，可指定起始值或接着已有编号继续。|Number new folders from a chosen value or continue the existing sequence.
把音视频的分辨率、时长和体积添加到文件名。|Add media resolution, duration and size to file names.
清理图片和视频中的标题、注释、作者等元数据，保留原文件。|Remove metadata such as titles, comments and authors while keeping the originals.
每个直接子目录生成一页：中文目录名称 + 首张可读取的图片。|Create one page per immediate subfolder, with its name and first readable image.
缩小图片体积，保留原图与目录结构。|Reduce image size while keeping the originals and folder structure.
按清晰度压缩视频，可选 H.264 / H.265，自动尝试显卡加速并保留原视频。|Compress video with H.264 or H.265, using hardware acceleration where available and keeping the originals.
均匀截取视频画面，生成带文件信息和时间的预览拼图。|Sample frames at regular intervals to create a contact sheet with file details and timestamps.
使用 7-Zip 将目录与文件独立打包为 7z，支持分卷、加密、附加文件与自动校验。|Use 7-Zip to create separate 7z archives with optional volumes, encryption, extra files and verification.
使用 7-Zip 批量解压 7z、ZIP、RAR、TAR 等归档和分卷包，默认自动改名并保留原包。|Batch extract regular and split archives with 7-Zip, keeping source archives and renaming conflicts by default.
使用 Video Duplicate Finder 查找重复或相似的视频和图片，支持打开本地软件与下载指引。|Use Video Duplicate Finder to locate duplicate or similar images and videos.
文件处理|File operations
归档与解压|Archives
镜像|Images
容器终端|Container terminal
等待连接|Waiting for connection
资源管理器|File Explorer
资源管理器 · 仓鼠工具箱|File Explorer · Hamster Toolbox
仓鼠文件共享|Hamster File Sharing
输入这台电脑设置的访问口令。|Enter the passphrase configured on this computer.
进入共享空间|Open shared workspace
本机文件|Local files
远程文件|Remote files
内网共享|File sharing
此电脑|This computer
系统收藏夹|System favorites
快速访问|Quick access
添加到快速访问|Pin to Quick access
网络|Network
文件留在这台电脑上|Files stay on this computer
退出共享|Leave sharing
本机管理|Local management
目录地址|Folder path
搜索文件名|Search file names
含子目录|Include subfolders
在本地打开|Open locally
新标签打开|Open in new tab
操作提示|Tips
列表密度|List density
紧凑|Compact
宽松|Spacious
布局|Layout
文件列表|File list
文件属性|File properties
关闭预览|Close preview
私密笔记|Private Notes
私密笔记 · 仓鼠工具箱|Private Notes · Hamster Toolbox
本地加密 · Markdown|Local encryption · Markdown
安全说明|Security
安全与备份|Security & backups
锁定|Lock
解锁|Unlock
主密码|Master password
再次输入主密码|Repeat master password
验证器动态码或恢复码|Authenticator or recovery code
从加密备份恢复|Restore encrypted backup
正在检查本地笔记库…|Checking the local vault…
＋ 新建|New note
最近修改|Recently edited
最近创建|Recently created
名称排序|By name
笔记|Notes
锁定编辑|Lock editing
阅读|Read
导出此篇|Export note
富文本|Rich text
标题|Title
列表|List
编号|Numbered list
引用|Quote
代码|Code
表格|Table
附件|Attachments
查找|Find
历史|History
Markdown 编辑|Markdown editor
实时预览|Live preview
空闲后自动锁定|Auto-lock when idle
导入笔记|Import notes
备份|Back up
终端|Terminal
终端 · 仓鼠工具箱|Terminal · Hamster Toolbox
本机 Shell · SSH · SFTP|Local shell · SSH · SFTP
本机终端|Local terminal
运行工具箱的电脑 · 当前账户权限|Toolbox host · Current account
打开本机终端|Open local terminal
添加服务器|Add server
全部分组|All groups
配置迁移|Import & export
常用命令|Command library
打开本机终端，或连接远程服务器|Open a local terminal or connect to a server
添加第一台服务器|Add your first server
小窗|Pop out
置顶|Always on top
取消置顶|Unpin
分屏|Split
广播|Broadcast
转发|Forwarding
自动日志|Automatic logging
清屏|Clear screen
字号|Text size
分组|Group
主机 IP / 域名|Host IP or domain
SSH 端口|SSH port
密码登录|Password login
私钥登录|Private key login
登录密码|Login password
私钥内容|Private key
或选择私钥文件|Or select a key file
Docker 管理|Docker
Docker 管理 · 仓鼠工具箱|Docker · Hamster Toolbox
本机与远程容器|Local and remote containers
当前主机|Current host
添加主机|Add host
主机概览|Host overview
应用商店|App catalog
已安装应用|Installed apps
容器|Containers
本地镜像|Local images
线上镜像|Remote images
镜像仓库|Registries
Compose 项目|Compose projects
存储卷|Volumes
Docker 设置|Docker settings
任务记录|Jobs
请选择主机并检测环境|Select a host and check Docker
连接 / 检测环境|Connect / Check Docker
主机设置|Host settings
安装 / 启动|Install / Start
把已有 Docker 连接到工具箱|Connect an existing Docker host
一键安装 / 启动 Docker|Install or start Docker
打开终端工作空间 ↗|Open Terminal ↗
第一次使用？从应用商店开始|New here? Open the app catalog
浏览应用商店|Browse app catalog
连接信息|Connection details
应用目录|App catalog
热门镜像|Popular images
最近更新镜像|Recently updated images
全部应用|All apps
一键安装|Quick install
官方部署向导|Official setup guide
已添加的应用|Added apps
尚未添加|Not added
默认排序|Default order
计划任务|Schedules
计划任务 · 仓鼠工具箱|Schedules · Hamster Toolbox
自动执行 · 脚本库|Automation · Script library
脚本库|Script library
添加任务|Add task
全部状态|All statuses
等待执行|Queued
需处理|Needs attention
最近失败|Recent failures
任务名称|Task name
执行周期|Schedule
下次执行时间|Next run
上次执行时间|Last run
启用任务|Enable task
暂停任务|Pause task
执行任务|Run task
停止当前执行|Stop current run
导出任务|Export task
删除任务|Delete task
批量操作|Bulk actions
每页|Per page
全部执行记录|Run history
首页|First page
末页|Last page
常用脚本库|Script library
使用模板|Use template
远程工作台 · 仓鼠工具箱|Remote Workspace · Hamster Toolbox
完整远程工作台|Remote Workspace
使用独立管理员口令登录。操作的是运行工具箱这台电脑上的文件，笔记仍需单独解锁。|Sign in with the administrator passphrase. Files are on the Toolbox host. Unlock notes separately.
管理员口令|Administrator passphrase
验证器动态码|Authenticator code
改用恢复码|Use a recovery code
请输入验证器的 6 位动态码；每组动态码只能成功登录一次。|Enter the six-digit authenticator code. Each code can be used once.
登录工具箱|Sign in
返回文件共享|Back to file sharing
管理员与文件共享口令相互独立。首次使用请在本机“通用设置 → 共享与远程”中开启。|The administrator passphrase is separate from the file-sharing passphrase. Enable access in Settings → Sharing & remote access on the host.
`.trim().split('\n').map(line => line.split('|')));
  let supplemental = window.hamsterLocaleCatalogs;
  let catalogLoading = false;
  const sourceCopy = new WeakMap();
  const sourceAttributes = new WeakMap();
  const liveCopy = new WeakMap();
  const liveAttributes = new WeakMap();
  let prefs = {
    language: root.dataset.uiLanguage || 'zh-CN',
    theme: root.dataset.uiThemeMode || 'light',
    accent: root.dataset.uiAccent || 'green',
    font: root.dataset.uiFont || 'default',
    fontScale: choices.fontScale.includes(Number(root.dataset.uiFontScale)) ? Number(root.dataset.uiFontScale) : 100
  };
  let language = 'zh-CN';

  function translate(original, locale) {
    if (locale === 'zh-CN') return original;
    if (locale === 'zh-TW') return supplemental?.[locale]?.get(original) || original;
    if (original.endsWith(' · 仓鼠工具箱')) {
      const section = original.slice(0, -' · 仓鼠工具箱'.length);
      const name = supplemental?.[locale]?.get(section);
      if (name) return name + ' · Hamster Toolbox';
    }
    return supplemental?.[locale]?.get(original) || supplemental?.en?.get(original) || catalog.get(original) || original;
  }

  function text(original, values = {}) {
    return translate(original, language).replace(/\{([a-z]+)\}/g, (token, key) => Object.hasOwn(values, key) ? String(typeof values[key] === 'function' ? values[key](language) : values[key]) : token);
  }

  const toolLogTemplates = [
    '清理预览：{count} 个非媒体文件；执行前请核对文件清单',
    '扫描完成：{count} 项',
    '扫描完成：{count} 项；文件夹与文件分别编号',
    '扫描完成：{count} 个压缩包；分卷仅从首卷处理一次',
    '扫描完成：{count} 个视频，已有目标与无法读取的文件将在执行时跳过',
    '扫描完成：待编号 {count} 个目录，已跳过 {skipped} 个有编号目录；仅处理直接子目录',
    '本次重扫预览：{count} 项；成功及已跳过项不重复处理',
    '缩略图布局：{columns} 列 × {rows} 行，总宽 {width}，输出 {format}；均匀截取，避开首尾',
    '完成：{path}（{before} → {after}，减少 {percent}%）',
    '打包完成并通过校验：{path}（{count} 个分卷/文件）',
    '解压完成：{path}（写出 {count}，自动改名 {renamed}，跳过 {skipped}）',
    '已移入回收站：{path}（共 {count} 个文件/分卷）',
    '已永久删除原压缩包：{path}（共 {count} 个文件/分卷）'
  ].map(source => {
    const pattern = source.split(/(\{[a-z]+\})/).map((part, index) => {
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const key = part.slice(1, -1);
      const value = /^(count|skipped|columns|rows|width|renamed)$/.test(key) ? '\\d+'
        : key === 'percent' ? '-?\\d+(?:\\.\\d+)?' : '[\\s\\S]+';
      return '(?<' + key + '>' + value + ')';
    }).join('');
    return {source, pattern: new RegExp('^' + pattern + '$')};
  });
  const toolLogLabels = new Set([
    '完成','跳过','失败','安全检查未通过','清理失败','扫描失败','无法创建输出目录',
    '正在生成缩略图','已移入回收站','已永久删除','正在打包','打包失败','正在校验','资源名称清单',
    '正在使用 7-Zip 解压','解压失败','视频进度','正在压缩视频','视频编码完成','当前编码失败',
    'PDF 已生成','本次仅处理图片格式','无法读取媒体，预览中已标记','当前处理已取消'
  ]);
  function taskLog(line) {
    if (language === 'zh-CN') return line;
    const [, stamp = '', body] = /^(?:(\d\d:\d\d:\d\d\s+))?([\s\S]*)$/.exec(line);
    for (const {source, pattern} of toolLogTemplates) {
      const match = pattern.exec(body);
      if (match) return stamp + text(source, match.groups);
    }
    const separator = body.indexOf('：');
    const label = separator < 0 ? '' : body.slice(0, separator);
    if (!toolLogLabels.has(label)) return stamp + text(body);
    // The source path is user data. Only localize the generated reason after it.
    let detail = body.slice(separator+1);
    if (label === '跳过' || label === '失败') {
      const split = detail.lastIndexOf(' · ');
      if (split > 0) detail = detail.slice(0, split+3) + text(detail.slice(split+3));
    } else if (label === '安全检查未通过' || label === '扫描失败') {
      detail = text(detail);
    }
    return stamp + text('{label}：{detail}',{label:text(label),detail});
  }

  function isAuthoredCopy(value) {
    return catalog.has(value) || Object.values(supplemental || {}).some(locale => locale.has(value));
  }

  function applyText(child) {
    const current = child.nodeValue.trim();
    const saved = sourceCopy.get(child);
    const original = saved?.translated === current ? saved.original : current;
    if (!isAuthoredCopy(original)) return;
    const translated = text(original);
    sourceCopy.set(child, {original, translated});
    if (current !== translated) child.nodeValue = child.nodeValue.replace(current, () => translated);
  }

  function applyMarkedCopy(node) {
    if (!liveCopy.has(node)) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) applyText(child);
      }
    }
    let attributes = sourceAttributes.get(node);
    if (!attributes) {
      attributes = new Map();
      sourceAttributes.set(node, attributes);
    }
    for (const name of ['placeholder', 'title', 'aria-label', 'alt']) {
      if (liveAttributes.get(node)?.has(name)) continue;
      const initial = node.getAttribute('data-ui-' + name);
      if (!initial) continue;
      const current = node.getAttribute(name);
      const saved = attributes.get(name);
      const original = current === saved?.translated ? saved.original : current;
      if (original !== initial && !isAuthoredCopy(original)) continue;
      const translated = text(original);
      attributes.set(name, {original, translated});
      if (current !== translated) node.setAttribute(name, translated);
    }
  }

  function applyLiveCopy(node) {
    const entry = liveCopy.get(node);
    if (!entry) return;
    const translated = text(entry.original, entry.values);
    const child = Array.from(node.childNodes).find(item => item.nodeType === Node.TEXT_NODE);
    if (!child && translated) node.append(translated);
    else if (child && child.nodeValue !== translated) child.nodeValue = translated;
  }

  function applyLiveAttributes(node) {
    for (const [name, entry] of liveAttributes.get(node) || []) {
      const value = text(entry.original, entry.values);
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    }
  }

  function systemLanguage() {
    const preferred = (navigator.language || 'zh-CN').toLowerCase();
    if (/^zh-(hant|tw|hk|mo)(-|$)/.test(preferred)) return 'zh-TW';
    if (preferred.startsWith('zh')) return 'zh-CN';
    const base = preferred.split('-')[0];
    return languages.includes(base) ? base : 'en';
  }

  function loadCatalogs() {
    if (supplemental || catalogLoading) return;
    catalogLoading = true;
    const script = document.createElement('script');
    script.src = '/ui-locales.js';
    script.onload = () => {
      supplemental = window.hamsterLocaleCatalogs;
      catalogLoading = false;
      paint();
    };
    script.onerror = () => {
      catalogLoading = false;
      script.remove();
    };
    document.head.append(script);
  }

  function paint() {
    language = prefs.language === 'system' ? systemLanguage() : prefs.language;
    if (language !== 'zh-CN') loadCatalogs();
    root.lang = language;
    root.dataset.uiTheme = prefs.theme === 'system' ? (systemTheme?.matches ? 'dark' : 'light') : prefs.theme;
    root.dataset.uiAccent = prefs.accent;
    root.dataset.uiFont = prefs.font;
    root.dataset.uiFontScale = String(prefs.fontScale);
    root.style.setProperty('--user-font-scale', String(prefs.fontScale / 100));
    // Workspaces with a settings controller mark the body once its initial load is complete.
    const body = document.body;
    if (body?.hasAttribute('data-font-scale') && body.dataset.fontScale !== root.dataset.uiFontScale) {
      body.dataset.fontScale = root.dataset.uiFontScale;
    }
    // xterm copies its prompt label when a terminal opens. Update existing SSH and container inputs too.
    const terminal = window.hamsterTerminal?.Terminal?.strings;
    if (terminal) {
      terminal.promptLabel = text('终端输入');
      terminal.tooMuchOutput = text('输出过多，无法全部朗读。请逐行浏览。');
      for (const input of document.querySelectorAll('.xterm-helper-textarea')) {
        input.setAttribute('aria-label', terminal.promptLabel);
      }
    }
    for (const node of document.querySelectorAll('[data-ui-copy]')) applyMarkedCopy(node);
    for (const node of document.querySelectorAll('[data-ui-live]')) applyLiveCopy(node);
    for (const node of document.querySelectorAll('[data-ui-live-attributes]')) applyLiveAttributes(node);
    window.dispatchEvent(new Event('hamster-presentation-change'));
  }

  window.hamsterPresentation = {
    text,
    taskLog,
    setText(node, original, values) {
      liveCopy.set(node, {original, values});
      node.dataset.uiLive = '';
      applyLiveCopy(node);
    },
    setAttribute(node, name, original, values) {
      let attributes = liveAttributes.get(node);
      if (!attributes) {
        attributes = new Map();
        liveAttributes.set(node, attributes);
        node.dataset.uiLiveAttributes = '';
      }
      attributes.set(name, {original, values});
      applyLiveAttributes(node);
    },
    apply(values, broadcast = true) {
      const next = {...prefs};
      for (const [key, options] of Object.entries(choices)) {
        if (options.includes(values[key])) next[key] = values[key];
      }
      if (Object.keys(next).every(key => next[key] === prefs[key])) return;
      prefs = next;
      paint();
      if (broadcast) {
        try { localStorage.setItem('hamster.ui.presentation', JSON.stringify(prefs)); } catch {}
      }
    }
  };
  window.addEventListener('storage', event => {
    if (event.key !== 'hamster.ui.presentation' || !event.newValue) return;
    try { window.hamsterPresentation.apply(JSON.parse(event.newValue), false); } catch {}
  });
  window.addEventListener('languagechange', paint);
  systemTheme?.addEventListener?.('change', paint);
  paint();
  document.addEventListener('DOMContentLoaded', () => {
    paint();
    // Reapply translations when controllers replace copy in an authored label.
    // User names, paths, note bodies and raw command output are outside this list.
    new MutationObserver(records => {
      if (language === 'zh-CN') return;
      const pending = new Set();
      for (const record of records) {
        const element = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
        if (element?.hasAttribute('data-ui-copy')) pending.add(element);
      }
      for (const element of pending) applyMarkedCopy(element);
    }).observe(document.body, {
      childList:true, characterData:true, subtree:true,
      attributeFilter:['title','aria-label','placeholder','alt']
    });
  }, {once:true});
})();
