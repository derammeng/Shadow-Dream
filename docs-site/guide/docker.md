# Docker 部署

不想在宿主机上手工装 QQ、LiteLoaderQQNT、Xvfb 和 Node，可以直接用 Docker 运行 Shadow Dream：一个容器里同时跑 **Xvfb + QQNT + LiteLoaderQQNT + Shadow Dream 插件**，对外提供 OneBot 11 HTTP / WebSocket / WebUI。

## 前置条件

- 支持 `amd64` 的 Linux 主机（或 Docker Desktop 的 Linux 容器模式）；
- Docker Engine + `docker compose`（Compose v2，使用 `docker compose` 子命令）；
- 使用预构建镜像时能访问 `ghcr.io`；从源码构建还需要 npm 源、Ubuntu 软件源与 Linux QQ 安装包，见下面「QQ 安装包」。

Windows 原生 Docker 容器里跑 QQ Electron 未做验证，建议使用 Linux 主机或 Docker Desktop 的 Linux 容器模式。

## 预构建镜像

源码推送到 `main` 或发布 `v*` 标签时，仓库的 `.github/workflows/docker-image.yml` 会构建并推送 `linux/amd64` 镜像到 GitHub Container Registry（GHCR）：

| 镜像标签 | 说明 |
|---|---|
| `ghcr.io/derammeng/shadow-dream:latest` | 默认分支最新构建（推荐） |
| `ghcr.io/derammeng/shadow-dream:main` | `main` 分支最新构建 |
| `ghcr.io/derammeng/shadow-dream:<版本号>` | 当前 `package.json` 版本，例如 `0.5.0` |
| `ghcr.io/derammeng/shadow-dream:sha-<短提交>` | 指定提交的构建 |

预构建镜像已经装好 Xvfb、QQNT、LiteLoaderQQNT、Shadow Dream 与全部运行库，**不需要在本机安装 QQ、Node，也不需要编译源码**，拉取后直接启动容器即可。只提供 `linux/amd64` 镜像。

```bash
docker pull ghcr.io/derammeng/shadow-dream:latest
```

想固定版本时，在 `.env` 里把 `SHADOWDREAM_IMAGE` 改成对应标签再 `docker compose pull && docker compose up -d`。

## 快速开始

在仓库根目录：

```bash
cp .env.example .env
# 按需修改 .env 里的端口、WebUI token；默认镜像为 ghcr.io/derammeng/shadow-dream:latest
docker compose pull
docker compose up -d
docker compose logs -f
```

`docker compose pull` 拉取预构建镜像，随后启动容器。想从本地源码构建或修改过 Dockerfile 时改用：

```bash
docker compose up -d --build
```

预构建镜像已装好 QQNT / LiteLoaderQQNT / Xvfb；本地构建则会在构建阶段安装依赖、构建插件并装好这些组件。首次启动会准备工作目录、生成配置并启动 QQ，日志里会打印：

```text
[shadowdream] WebUI: http://<宿主机地址>:3000/webui/
[shadowdream] WebUI token: ...
```

打开 WebUI 输入 token，然后用手机 QQ 扫码登录（容器里的 QQ 是新设备，首次需要扫码）。登录成功后同一端口即可访问 OneBot 11 HTTP API / WebUI。

也可以用 OneBot SDK 连接：

```text
HTTP: http://<宿主机>:3000
WS:   ws://<宿主机>:3001
```

默认 `http.host` / `ws.host` 都是 `0.0.0.0`，由 Docker 端口映射对外暴露；OneBot API 的 `accessToken` 默认为空，**公网或多人宿主机请在 `data/profile/data/shadowdream/config.json` 里设置 `http.accessToken` / `ws.accessToken`**，或只映射到 `127.0.0.1` / 放在反向代理后面。

## 端口与 `.env`

宿主机映射端口由仓库根目录的 `.env` 控制（可复制仓库根目录的 `.env.example` 修改）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `SHADOWDREAM_IMAGE` | `ghcr.io/derammeng/shadow-dream:latest` | 使用的镜像；可改成版本标签、`sha-*` 或本地 `shadowdream:local` |
| `SHADOWDREAM_HTTP_PORT` | `3000` | 宿主机上的 HTTP / WebUI 端口，映射到容器 `3000` |
| `SHADOWDREAM_WS_PORT` | `3001` | 宿主机上的正向 WebSocket 端口，映射到容器 `3001` |
| `SHADOWDREAM_WEBUI_TOKEN` | 空 | WebUI 登录 token；留空时首次启动随机生成并写入配置，之后在日志里重复打印 |
| `SHADOWDREAM_QQ_URL` | 空 | QQ 安装包地址（deb / rpm / AppImage）；留空时自动读官网下载页 |
| `TZ` | `Asia/Shanghai` | 容器时区 |

端口冲突时只改宿主机端口即可，例如同一台机器已经跑了 SnowLuma 的 3000/3001：

```bash
SHADOWDREAM_HTTP_PORT=3100
SHADOWDREAM_WS_PORT=3101
```

`SHADOWDREAM_WEBUI_TOKEN` 修改后执行 `docker compose up -d` 使配置重新生成并重启容器。

## QQ 安装包

使用预构建镜像时不需要关心本节；只有从源码构建或自制镜像时才需要选择 QQ 安装包。

Dockerfile 的构建阶段按以下顺序选包：

1. 构建参数 `SHADOWDREAM_QQ_URL`（来自 `.env`）非空时使用它；
2. 否则如果 `docker/qq/QQ.AppImage` 存在，直接使用本地 AppImage；
3. 否则让 `scripts/install.mjs` 读 QQ 官方下载页自动下载安装包。

官方下载页的链接可能变化或临时 404。此时可以手工准备一个 Linux QQ 安装包（deb / rpm / AppImage）：

```bash
# 方式 A：把 AppImage 放到仓库的 docker/qq/ 下（该目录已被 .gitignore 忽略）
cp /path/to/QQ.AppImage docker/qq/QQ.AppImage
docker compose up -d --build

# 方式 B：在 .env 里指定可用地址（支持 deb / rpm / AppImage，也支持 file:///...）
SHADOWDREAM_QQ_URL=https://example.com/QQ_3.2.32_x86_64_01.AppImage
```

`docker/qq/QQ.AppImage` 通过 BuildKit 的绑定挂载只参与构建，不会被打进最终镜像；仓库里只保留 `docker/qq/.gitkeep`。AppImage 分支按 `amd64` 通用包处理，不依赖 FUSE。

### LiteLoaderQQNT 与离线构建

构建阶段还需要获取 LiteLoaderQQNT 源码包。默认从 GitHub 下载；如果构建环境访问 GitHub 失败（例如容器内没有代理），可以提前在宿主机下载并放到 `docker/liteloader/LiteLoaderQQNT.tar.gz`，或在 `.env` 设置 `SHADOWDREAM_LITELOADER_URL`（支持 `file:///...`）：

```bash
mkdir -p docker/liteloader
curl -fL -o docker/liteloader/LiteLoaderQQNT.tar.gz \
  https://github.com/LiteLoaderQQNT/LiteLoaderQQNT/archive/refs/heads/main.tar.gz
docker compose up -d --build
```

本地 LiteLoader 源码包同样通过 BuildKit 绑定挂载只参与构建，不会进入最终镜像；`docker/liteloader/` 下除 `.gitkeep` 外均被 `.gitignore` 忽略。QQ 与 LiteLoader 两个本地缓存都准备好后，镜像构建不再依赖外网下载 QQ / LiteLoader（仍需要 npm 源、Ubuntu apt 源和 Docker 基础镜像）。

## 数据目录

容器把需要持久化的内容都放在 `/data`，compose 将它映射到仓库根目录的 `./data`：

```text
data/
  profile/plugins/shadowdream/     插件代码（每次启动从镜像同步，升级后自动更新）
  profile/data/shadowdream/config.json   插件配置
  profile/data/shadowdream/account.json  登录页的一键登录账号（如有）
  home/.config/QQ/                 QQ 登录态、聊天资料与热更新缓存
```

备份 / 迁移时保留整个 `data/` 即可。想重新扫码登录：停止容器后删除或备份 `data/home/.config/QQ`；想完全重置（包括配置和 token）：停止容器后删除 `data/`。

首次启动时入口脚本会创建 `config.json`（参考 `config/shadowdream.example.json`，改为 `backend.type = "qqnt"`），并强制以下容器适配项：

- `http.enabled = true`、`http.host = "0.0.0.0"`、`http.port = 3000`、`http.webui = true`；
- `ws.host = "0.0.0.0"`、`ws.port = 3001`（镜像同步到 `wsServers[0]`）；
- `webuiToken` 取 `SHADOWDREAM_WEBUI_TOKEN`，否则保留已有配置里的值，再否则随机生成；
- 其它可编辑配置（`http.accessToken`、`ws.accessToken`、`wsServers`、`reverseWs`、`httpPost`、`heartbeat`、`logLevel`、`backend` 等）保留。

编辑 `data/profile/data/shadowdream/config.json` 后执行 `docker compose restart` 生效；其中上面列出的 host/port/webuiToken 会在启动时被重新应用。

## 构建细节

- **多阶段构建**：`node:22-bookworm-slim` 阶段执行 `npm ci && npm run build`；`ubuntu:24.04` 运行阶段只带 Node 二进制（入口与健康检查用）、QQNT、LiteLoaderQQNT、插件与 Xvfb / Qt / GTK 运行库。
- **QQ 安装**：`scripts/install.mjs --install-qq --qq-dir /opt/QQ` 把 QQ 放到 `/opt/QQ`（`/opt/QQ/qq`）；AppImage 会经 `--appimage-extract` 解包，不依赖 FUSE。
- **LiteLoaderQQNT**：`--install-litelloader --liteloader-dir /opt/LiteLoaderQQNT` 下载并注入 QQ，插件构建产物装到 `/opt/LiteLoaderQQNT/plugins/shadowdream`；容器启动时再同步到持久化的 `/data/profile/plugins/shadowdream`，因此升级镜像即可更新插件。
- **LiteLoaderQQNT 兼容补丁**：部分新版 Electron 内置 Node 里 `fs.Dirent.path` 已被移除（只保留 `parentPath`），LiteLoaderQQNT 扫描插件时会报 `path.join(dirent.path, ...)` 收到 undefined。镜像构建时会把 `/opt/LiteLoaderQQNT/src/main/store.js` 中的 `dirent.path` 替换为 `(dirent.parentPath || dirent.path)`，同时兼容新旧 Node。
- **启动**：入口脚本设置 `LITELOADERQQNT_PROFILE=/data/profile`、`HOME=/data/home`、`XDG_CONFIG_HOME=/data/home/.config`，然后 `exec scripts/start-qq-headless.sh` 启动 Xvfb 与 QQ。
- **健康检查**：`GET http://127.0.0.1:3000/health` 返回 200 即视为容器健康（等待 QQ 登录时也返回 200，不等于 QQ 已登录）。

## 升级

使用预构建镜像时：

```bash
docker compose pull
docker compose up -d
docker compose logs -f
```

从本地源码构建时：

```bash
docker compose up -d --build
docker compose logs -f
```

升级会拉取/重建镜像并更新插件代码；`./data` 里的配置、登录态和账号不会丢。如果 QQ 升级导致容器内旧版本不兼容，可在 `docker compose down` 后删除 `data/home/.config/QQ` 重新扫码，或把新 AppImage 放进 `docker/qq/QQ.AppImage` 重新构建。

## 镜像发布（维护者）

- `.github/workflows/docker-image.yml` 在推送到 `main`、推送 `v*` 标签或手动 `workflow_dispatch` 时触发；路径过滤只覆盖 Docker 构建相关文件。
- 镜像地址为 `ghcr.io/<仓库 owner>/shadow-dream`，标签包含 `latest`、`main`、`<package.json 版本>` 与 `sha-<短提交>`。
- 工作流使用内置 `GITHUB_TOKEN` 登录 GHCR 并尝试把容器包设为公开；如果 GitHub 拒绝自动修改可见性，需要在仓库的 Packages 页面手动把该容器包设为 Public，否则外部 `docker pull` 会返回 `unauthorized`。
- 构建参数 `QQ_URL` 默认指向可用的 Linux QQ 3.2.32 AppImage 归档；若该地址失效，可在仓库 Settings → Variables 设置 `SHADOWDREAM_QQ_URL` 覆盖，或设置 `SHADOWDREAM_LITELOADER_URL` 覆盖 LiteLoaderQQNT 地址。

## 常见问题

### `docker pull ghcr.io/derammeng/shadow-dream` 失败（404 / denied / unauthorized）

- 确认标签存在：`docker manifest inspect ghcr.io/derammeng/shadow-dream:latest`；
- 预构建镜像只支持 `linux/amd64`；ARM 主机请从源码构建（`docker compose up -d --build`）并准备对应架构的 QQ 安装包；
- 若容器包暂时是私有的，先 `docker login ghcr.io`，或在仓库 Packages 页面将其设为 Public；
- 访问 `ghcr.io` 较慢时可为 Docker 配置镜像加速或代理；`SHADOWDREAM_QQ_URL` 等构建参数只影响 `--build`，不会改变预构建镜像内容。

### 构建失败：QQ 官方链接 404 / 下载超时

按上面「QQ 安装包」放本地 AppImage，或在 `.env` 指定 `SHADOWDREAM_QQ_URL`。若访问 GitHub 失败，按「LiteLoaderQQNT 与离线构建」放本地源码包或设置 `SHADOWDREAM_LITELOADER_URL`；其余构建阶段需要访问 npm 源和 Ubuntu apt 源。

### 容器一直 `starting` / 健康检查失败

查看日志：

```bash
docker compose logs -f --tail=200
docker compose ps
```

确认容器内 `/opt/QQ/qq` 存在、Xvfb 是否正常启动、`data/profile/plugins/shadowdream` 是否已同步（启动日志会打印）。Windows 原生 Docker 容器不在支持范围。

如果日志里出现 `Server is already active for display 99` / `Missing X server or $DISPLAY`，通常是容器重启后 `/tmp` 里残留了上次的 Xvfb 锁文件。当前启动脚本会自动识别并清理 PID 已不存在的 `/tmp/.X99-lock`；若使用旧镜像，请更新镜像后重新 `docker compose up -d --build`，或执行 `docker compose restart` 前先 `docker compose down` 再启动。

### WebUI 能打开但二维码没有 / 一直等待登录

- QQ 需要 Xvfb 有足够内存，compose 已设置 `shm_size: 1gb`；内存不足时适当增加宿主机内存；
- 打开 WebUI 时看容器日志有没有 `Shadow Dream 已启动` / `QQ ...` 字样；
- 等不到二维码，`docker compose restart` 后重试；仍不行查看 QQ 日志（`docker compose logs` 里 QQ 的 stderr）。

### 端口被占用

修改 `.env` 的 `SHADOWDREAM_HTTP_PORT` / `SHADOWDREAM_WS_PORT`，或先停掉占用 3000/3001 的其它服务。

### 扫码后重启又要重新登录

确认 `./data` 挂载成功、容器没有以 `--rm` / 临时卷运行；QQ 登录态在 `./data/home/.config/QQ`。若 QQ 在容器内自动热更新，它也会写到这个目录。

### 不想让 WebUI 暴露在公网

- 把端口映射改为只绑定本机，例如 `127.0.0.1:3000:3000`；
- 或在前面加 Nginx / Caddy 反代并启用 HTTPS；
- 给 OneBot API 设置 `http.accessToken` / `ws.accessToken`，并给 `SHADOWDREAM_WEBUI_TOKEN` 一个长随机值。

## 手动 docker 命令

不使用 compose 也可以直接运行预构建镜像：

```bash
docker pull ghcr.io/derammeng/shadow-dream:latest
docker run -d --name shadowdream \
  --restart unless-stopped \
  --init --shm-size=1g \
  -p 3000:3000 -p 3001:3001 \
  -e SHADOWDREAM_WEBUI_TOKEN='你的token' \
  -v "$PWD/data:/data" \
  ghcr.io/derammeng/shadow-dream:latest
docker logs -f shadowdream
```

本地构建后运行：

```bash
docker build -t shadowdream:local .
# 把上面 docker run 的镜像名换成 shadowdream:local
```

本地 `docker/qq/QQ.AppImage` 的自动识别依赖 BuildKit（当前 Docker 默认）；用旧版构建器时请通过 `SHADOWDREAM_QQ_URL` 指定包地址，或直接放进构建上下文以外的方式安装后自行挂载 `/opt/QQ`。

本地 `docker/liteloader/LiteLoaderQQNT.tar.gz` 的自动识别同样依赖 BuildKit；可改用 `SHADOWDREAM_LITELOADER_URL=file:///...` 或公网地址。
