# syntax=docker/dockerfile:1
#
# Shadow Dream 的 Docker 镜像：在无头 Linux 容器里运行 QQNT + LiteLoaderQQNT + 插件，
# 同时提供 OneBot 11 HTTP / WebSocket / WebUI。
#
#   docker compose up -d --build
#
# 可选构建参数：
#   SHADOWDREAM_QQ_URL        QQ 安装包地址（deb / rpm / AppImage）；留空时自动读官网下载地址
#   SHADOWDREAM_LITELOADER_URL LiteLoaderQQNT 源码包地址；留空时从 GitHub 下载
#   docker/qq/QQ.AppImage     放在这里的本地 AppImage 会自动被使用（不进 git）
#   docker/liteloader/LiteLoaderQQNT.tar.gz  放在这里的本地源码包会自动被使用（不进 git）

FROM node:22-bookworm-slim AS builder

WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY scripts ./scripts
COPY config ./config
RUN npm ci --no-audit --no-fund \
 && npm run build

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=Asia/Shanghai \
    HOME=/data/home \
    LITELOADERQQNT_PROFILE=/data/profile \
    XDG_CONFIG_HOME=/data/home/.config \
    XDG_RUNTIME_DIR=/tmp/runtime-root \
    SHADOWDREAM_ROOT=/opt/shadowdream \
    SHADOWDREAM_HTTP_PORT=3000 \
    SHADOWDREAM_WS_PORT=3001

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils x11-utils xvfb unzip tini \
      fonts-noto-cjk fonts-liberation \
      libnss3 libnspr4 libgbm1 libasound2t64 \
      libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxss1 libxtst6 \
      libpango-1.0-0 libcairo2 libatspi2.0-0t64 libgtk-3-0t64 libsecret-1-0 \
      libx11-xcb1 libxshmfence1 libglib2.0-0t64 libdbus-1-3 libexpat1 \
      libxcb1 libx11-6 libxext6 libxrender1 libxi6 libstdc++6 libatomic1 libgl1 \
 && rm -rf /var/lib/apt/lists/*

# node 只用于构建期安装脚本、容器入口和健康检查；运行 QQ 不需要 npm。
COPY --from=builder /usr/local/bin/node /usr/local/bin/node

WORKDIR /opt/shadowdream

COPY --from=builder /app/packages/qqnt/release/shadowdream ./packages/qqnt/release/shadowdream
COPY package.json ./
COPY scripts/install.mjs scripts/start-qq-headless.sh ./scripts/
COPY config ./config
COPY docker/entrypoint.sh /usr/local/bin/shadowdream-entrypoint
RUN chmod +x /usr/local/bin/shadowdream-entrypoint scripts/start-qq-headless.sh

# 安装 QQNT（只解包/安装，不启动）与 LiteLoaderQQNT，并把插件装进 LiteLoader 默认发现的目录。
# 若 docker/qq/QQ.AppImage 存在则优先使用它，否则用 SHADOWDREAM_QQ_URL 或官网地址。
ARG QQ_URL=""
ARG LITELOADER_URL=""
RUN --mount=type=bind,source=docker/qq,target=/tmp/qqpkg \
    --mount=type=bind,source=docker/liteloader,target=/tmp/litepkg \
    set -eux; \
    url="$QQ_URL"; \
    if [ -z "$url" ] && [ -f /tmp/qqpkg/QQ.AppImage ]; then url="file:///tmp/qqpkg/QQ.AppImage"; fi; \
    lite_url="$LITELOADER_URL"; \
    if [ -z "$lite_url" ] && [ -f /tmp/litepkg/LiteLoaderQQNT.tar.gz ]; then lite_url="file:///tmp/litepkg/LiteLoaderQQNT.tar.gz"; fi; \
    lite_args=""; \
    if [ -n "$lite_url" ]; then lite_args="--liteloader-url $lite_url"; fi; \
    if [ -n "$url" ]; then \
      node scripts/install.mjs --skip-install --skip-build --no-zip --no-token \
        --install-xvfb --install-qq --qq-dir /opt/QQ \
        --install-litelloader --liteloader-dir /opt/LiteLoaderQQNT \
        --qq-url "$url" $lite_args; \
    else \
      node scripts/install.mjs --skip-install --skip-build --no-zip --no-token \
        --install-xvfb --install-qq --qq-dir /opt/QQ \
        --install-litelloader --liteloader-dir /opt/LiteLoaderQQNT $lite_args; \
    fi; \
    sed -i 's/dirent\.path/(dirent.parentPath || dirent.path)/g' /opt/LiteLoaderQQNT/src/main/store.js; \
    rm -rf /opt/shadowdream/config/shadowdream.json /opt/LiteLoaderQQNT/data

EXPOSE 3000 3001

VOLUME ["/data"]

HEALTHCHECK --interval=20s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/shadowdream-entrypoint"]
