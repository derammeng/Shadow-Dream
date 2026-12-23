#!/usr/bin/env bash
# Shadow Dream 容器入口：
#   1. 准备 /data 下的持久目录（LiteLoader profile、QQ 登录态、插件配置）；
#   2. 把镜像内置的 shadowdream 插件同步到 profile（配置与账号文件不会被动到）；
#   3. 首次启动生成启用 WebUI token 的 config.json（监听 0.0.0.0，供端口映射访问）；
#   4. 交给 start-qq-headless.sh 启动 Xvfb + QQ。
set -euo pipefail

DATA_DIR="${SHADOWDREAM_DATA_DIR:-/data}"
PROFILE_DIR="$DATA_DIR/profile"
HOME_DIR="$DATA_DIR/home"
PLUGIN_SRC="/opt/LiteLoaderQQNT/plugins/shadowdream"
PLUGIN_DST="$PROFILE_DIR/plugins/shadowdream"

export HOME="$HOME_DIR"
export LITELOADERQQNT_PROFILE="$PROFILE_DIR"
export XDG_CONFIG_HOME="$HOME_DIR/.config"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/runtime-root}"
export QQ_DIR="${QQ_DIR:-/opt/QQ}"

mkdir -p "$PROFILE_DIR/plugins" "$PROFILE_DIR/data/shadowdream" "$HOME_DIR/.config" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR" || true

if [ ! -d "$PLUGIN_SRC" ]; then
  echo "[shadowdream] 镜像里缺少插件目录：$PLUGIN_SRC" >&2
  exit 1
fi

# 每次启动用镜像内的最新插件覆盖 /data/profile/plugins/shadowdream；
# profile 的数据目录（配置、账号、QQ 登录态）在 /data 里持久化，不受影响。
rm -rf "$PLUGIN_DST"
mkdir -p "$PLUGIN_DST"
cp -a "$PLUGIN_SRC/." "$PLUGIN_DST/"

node --input-type=module <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const dataDir = process.env.SHADOWDREAM_DATA_DIR || '/data';
const profileDir = path.join(dataDir, 'profile');
const configFile = path.join(profileDir, 'data', 'shadowdream', 'config.json');
const httpPort = Number(process.env.SHADOWDREAM_HTTP_PORT || 3000);
const wsPort = Number(process.env.SHADOWDREAM_WS_PORT || 3001);

let config;
if (fs.existsSync(configFile)) {
  config = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
} else {
  config = JSON.parse(fs.readFileSync('/opt/shadowdream/config/shadowdream.example.json', 'utf8'));
  // 容器里跑的是真实 QQNT 后端，而不是 demo 的 mock。
  config.backend = { type: 'qqnt' };
  config.logLevel = 'info';
}

if (!config.http || typeof config.http !== 'object') config.http = {};
if (!config.ws || typeof config.ws !== 'object') config.ws = {};

const envToken = (process.env.SHADOWDREAM_WEBUI_TOKEN || '').trim();
let webuiToken = envToken || (typeof config.http.webuiToken === 'string' ? config.http.webuiToken.trim() : '');
if (!webuiToken) webuiToken = randomBytes(18).toString('base64url');

// 容器内必须监听 0.0.0.0 才能让端口映射 / 宿主机访问；端口固定为 image 暴露的 3000/3001。
config.http.enabled = true;
config.http.host = '0.0.0.0';
config.http.port = httpPort;
config.http.webui = true;
config.http.webuiToken = webuiToken;
if (typeof config.http.accessToken !== 'string') config.http.accessToken = '';
if (!Array.isArray(config.http.cors)) config.http.cors = ['*'];

const legacyWs = config.ws;
const wsList = Array.isArray(config.wsServers) && config.wsServers.length > 0
  ? config.wsServers
  : [{ ...legacyWs }];
const firstWs = {
  ...wsList[0],
  enabled: true,
  host: '0.0.0.0',
  port: wsPort,
  path: typeof wsList[0].path === 'string' && wsList[0].path ? wsList[0].path : '/',
  accessToken: typeof wsList[0].accessToken === 'string' ? wsList[0].accessToken : '',
};
wsList[0] = firstWs;
config.wsServers = wsList;
config.ws = { ...firstWs };

fs.mkdirSync(path.dirname(configFile), { recursive: true });
fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

console.log('[shadowdream] WebUI: http://<宿主机地址>:' + httpPort + '/webui/');
console.log('[shadowdream] WebUI token: ' + webuiToken);
console.log('[shadowdream] 配置文件: ' + configFile);
console.log('[shadowdream] 持久目录: ' + dataDir + '（QQ 登录态、配置、账号都保存在这里）');
NODE

cd /opt/shadowdream
exec bash scripts/start-qq-headless.sh
