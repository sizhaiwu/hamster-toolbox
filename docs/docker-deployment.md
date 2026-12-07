# 使用 Docker 部署工具箱

[文档目录](README.md) · [安装方式](installation.md) · [Docker 管理工作空间](docker.md)

这里是把**工具箱本身**部署为容器，和工具箱里的 Docker 管理工作空间是两件事。当前提供源码构建的 `Dockerfile`、`compose.yaml`，尚未发布可直接拉取的官方镜像。镜像为 Linux 容器，支持 amd64/arm64 构建；Windows/macOS 需 Docker Desktop 的 Linux 容器模式。

## 启动

安装 Docker 和 Compose，下载并进入本仓库根目录：

```sh
docker compose up -d --build
docker compose logs toolbox
```

日志会显示 `http://127.0.0.1:8790/?session=...`。在宿主机浏览器打开完整链接。每次重启会生成新链接，旧令牌失效；链接等同本机所有者凭据，不要分享或提交到工单。

服务器没有桌面时，从自己电脑建立 SSH 转发，再在本机浏览器使用上述链接：

```sh
ssh -N -L 8790:127.0.0.1:8790 user@your-server
```

默认仅发布到宿主机 `127.0.0.1:8790`，没有默认管理员口令。不要把管理端口改为 `0.0.0.0:8790` 或直接交给公网代理。其他设备的日常访问请另行开启完整远程工作台，使用管理员口令和按需启用的 2FA。

## 文件、设置与权限

| 容器路径 | 默认保存位置 | 用途 |
| --- | --- | --- |
| `/data` | `toolbox_data` 命名卷 | 设置、笔记、凭据密钥、计划任务和任务历史 |
| `/workspace` | `toolbox_files` 命名卷 | 工作文件；可通过资源管理器向 `/workspace/media` 上传 |
| `/tmp` | 最大 512 MiB 临时内存文件系统 | 临时处理；停止后清空，较大任务可调整大小 |

卷的实际名称带 Compose 项目前缀，可用 `docker volume ls` 查看。本部署仅支持单实例；新版使用操作系统独占锁拒绝另一服务进程同时使用 `/data`。认证消费状态和任务配置不提供多副本同步，旧版实例也应在升级前停止。锁文件随卷保留，崩溃后系统会释放占用，不要手工删除锁文件。

默认账户是 UID/GID `10001:10001`，系统文件只读、取消额外 capabilities，并启用 no-new-privileges；不授予 privileged 权限。

需要读取宿主机媒体目录时，使用可选覆盖文件。Linux 示例：

```sh
export MEDIA_PATH=/srv/media
docker compose -f compose.yaml -f deploy/compose.host-files.example.yaml up -d --build
```

目录必须已存在，默认只读。确实需要改名、压缩输出或上传时，先确认 UID/GID 10001 对目标目录有相应权限，再把覆盖文件中的 `read_only` 明确改为 `false`。不要为方便而递归修改原有资源的所有者或挂载整个宿主机根目录。Windows PowerShell 使用 `$env:MEDIA_PATH='E:/media'`；macOS/Windows 还需允许 Docker Desktop 访问该目录。容器里的文件路径始终是 Linux 路径。

## 远程浏览器访问

1. 通过宿主机或 SSH 转发的本机链接打开“通用设置 → 共享与远程”。
2. 设置独立管理员口令，启用共享及完整远程工作台；可选绑定验证器 2FA。
3. 合并 `deploy/compose.remote.example.yaml`，将共享端口 `18788` 发布到宿主机回环地址：

   ```sh
   docker compose -f compose.yaml -f deploy/compose.remote.example.yaml up -d
   ```

4. 用已有 HTTPS 反向代理转发到 `127.0.0.1:18788`，在共享设置填写实际 HTTPS 地址。宿主机代理经过 Docker 桥接后通常表现为桥接网关地址，需将**实际代理来源地址**配置为可信代理，不能信任任意来源。代理应覆盖或正确追加转发头，终端还需要 WebSocket 转发。
5. 其他设备访问 `https://你的地址/admin/`，用管理员口令和已启用的第二因素登录。不要转发 `8790` 或使用日志中的所有者链接作为公共入口。

端口、HTTPS 与可信代理配置见[远程访问教程](remote-access-quickstart.md)。公网不使用明文 HTTP 管理。

## 容器中的 Docker 管理

默认镜像不包含 Docker CLI，也不挂载宿主机 Docker 套接字。可在工作空间添加 **SSH Docker 主机**，Compose 命令在目标服务器执行，目标主机需要已安装 Docker/Compose。文件与绑定路径属于该目标主机。

高级用户若明确需要管理宿主机套接字，可选择 `docker-tools` 构建目标及 `deploy/compose.docker-socket.example.yaml`。这会额外安装 Docker CLI/Compose，**相当于授予宿主机管理权限**；把套接字挂载为只读并不能把 Docker API 变成只读。参见 [Docker 官方权限说明](https://docs.docker.com/engine/install/linux-postinstall/)和[本次安全检查](security-review.md)。

该覆盖文件要求 `DOCKER_GID`（套接字所属组）和 `DOCKER_DATA_PATH`（绝对数据目录）。后者必须在宿主机和容器中保持相同路径，否则 Compose 的主机绑定会指向错误位置。Linux 上先选择一个新的专用目录并授予 UID 10001 写权限，再设置变量。例如：

```sh
export DOCKER_GID=$(stat -c '%g' /var/run/docker.sock)
export DOCKER_DATA_PATH=/srv/hamster-toolbox-data
# 仅在确认这是新的专用目录后创建，不递归修改已有目录。
sudo install -d -m 700 -o 10001 -g 10001 "$DOCKER_DATA_PATH"
docker compose -f compose.yaml -f deploy/compose.docker-socket.example.yaml up -d --build
```

这会改用主机数据目录，不自动迁移默认命名卷中的数据。已有用户应先备份、停止工具箱，再完整迁移并检查权限；不要直接覆盖已有配置。宿主机应用的其他绑定目录也必须按宿主机实际路径设置。Docker Desktop 的主机目录与 Linux 引擎路径有差异，建议用 SSH 主机方案。容器内不会尝试安装、启动或重启宿主机 Docker 服务。

## 支持范围

- 包含 FFmpeg/FFprobe、ImageMagick 7、ExifTool、7-Zip 26.06 或更新版本、中文字体及 Bash；可以使用网页、文件处理、笔记、计划任务和 SSH 终端。默认容器的“本机终端”进入的是容器，不是宿主机 Shell。
- 不包含 Windows 桌面端、托盘、自启、原生 mpv 窗口或外部去重 GUI。回收站需要桌面环境；容器中无法使用时会保留源文件，不自动永久删除。
- 默认使用 CPU 处理视频。不自动挂载显卡、宿主机设备或用户目录；显卡驱动、硬件编码及设备映射须单独配置和验证。
- 处理权限由挂载和容器账户决定。可按任务规模在 Compose 增加 `mem_limit`、`cpus`，或调整 `/tmp` 大小；过小限制会导致大任务失败。

## 更新、备份与移除

先保存编辑内容、等待任务完成并结束重要终端命令，再更新：

```sh
docker compose build --pull
docker compose up -d
docker compose logs toolbox
```

使用覆盖文件的用户，更新和停止时应始终带同样的 `-f` 参数。重建镜像不删除命名卷；停止会断开终端，未完成的任务会取消。容器捕获 SIGTERM 后尝试完成任务记录与连接清理，默认宽限期 30 秒。

备份前停止工具箱，完整备份 `/data`，尤其保留 `servers.key` 及笔记附件目录。可使用 `docker compose cp toolbox:/data ./toolbox-data-backup` 从已停止的容器复制，再 `docker compose start`；工作文件或主机绑定目录需另行备份。备份中含私人配置及凭据密钥，应限制访问。

`docker compose down` 移除容器和网络，保留命名卷。**`docker compose down -v` 会永久删除本项目命名卷中的设置、笔记与工作文件**，仅在确认已有完整备份或不再需要时使用。不会自动清理其他项目或宿主机应用。

## 验证

在已构建镜像上运行 `python tests/docker-deployment-check.py --image hamster-toolbox:local`，会创建唯一临时项目，验证认证、权限、数据目录独占、实际图片/打包任务、笔记与附件备份恢复、损坏备份拒绝、设置持久化、正常停止和强制终止后的重启，最后只清理自己的容器、网络和卷。Windows Docker Desktop 的 amd64 Linux 容器已完成此验收；ARM64 不能仅凭交叉编译视为实机验收。
