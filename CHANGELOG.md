# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.5.0] - 2026-12-23

### 新增

- **Docker 部署（可选安装方式）**
  - 新增 `Dockerfile`：Node 22 构建阶段执行 `npm ci && npm run build`；Ubuntu 24.04 运行阶段安装 Xvfb、QQNT / GTK / Qt 运行库与 LiteLoaderQQNT，把插件同步进持久化 profile，单容器提供 Xvfb + QQNT + LiteLoaderQQNT + Shadow Dream。
  - **预构建镜像（GHCR）**：新增 `.github/workflows/docker-image.yml`，推送到 `main`、发布 `v*` 标签或手动 `workflow_dispatch` 时自动构建并推送 `linux/amd64` 镜像到 `ghcr.io/derammeng/shadow-dream`（标签 `latest` / `main` / `<package.json 版本>` / `sha-<短提交>`）；默认用可访问的 Linux QQ 3.2.32 AppImage 归档构建，支持仓库变量 `SHADOWDREAM_QQ_URL` / `SHADOWDREAM_LITELOADER_URL` 覆盖，并在工作流内尝试把容器包设为公开。
  - 新增 `docker-compose.yml`：默认镜像为 `${SHADOWDREAM_IMAGE:-ghcr.io/derammeng/shadow-dream:latest}`，可 `docker compose pull && docker compose up -d` 直接拉取预构建镜像启动，也可 `docker compose up -d --build` 从本地源码构建；默认映射 `3000`（HTTP / WebUI）与 `3001`（WebSocket），宿主机端口可用 `.env` 的 `SHADOWDREAM_HTTP_PORT` / `SHADOWDREAM_WS_PORT` 覆盖；`./data:/data` 持久化插件配置、账号文件和 QQ 登录态；支持 `SHADOWDREAM_WEBUI_TOKEN`、`restart: unless-stopped`、`init`、`shm_size: 1gb`、日志轮转与 `/health` 健康检查。
  - 新增 `docker/entrypoint.sh`：首次启动从示例生成容器配置（`backend.type = "qqnt"`、HTTP/WS 监听 `0.0.0.0`、启用 WebUI；token 优先环境变量，否则保留已有配置，再否则随机生成并打印），每次启动把镜像内插件同步到 `/data/profile/plugins/shadowdream`，不清空已有配置与登录态。
  - 构建时对 LiteLoaderQQNT 的 `store.js` 做一行兼容替换（`dirent.path` → `(dirent.parentPath || dirent.path)`）：新版 Electron 内置 Node 已移除 `Dirent.path`，否则插件扫描会因 `path.join(undefined, ...)` 崩溃，启动阶段无法进入登录页。
  - `scripts/start-qq-headless.sh` 启动 Xvfb 前会清理 PID 已不存在的 `/tmp/.X99-lock` 残留（容器内 `/tmp` 不随进程退出清空），避免容器重启后因 `Server is already active for display 99` 导致 QQ 无显示而退出；该处理对非 Docker 无头启动同样有效。
  - **QQ 安装包来源与离线构建**：`SHADOWDREAM_QQ_URL`（deb / rpm / AppImage）> 仓库内 `docker/qq/QQ.AppImage` > QQ 官方下载页；LiteLoaderQQNT 同样支持 `SHADOWDREAM_LITELOADER_URL` > 仓库内 `docker/liteloader/LiteLoaderQQNT.tar.gz` > GitHub 源码包。两个本地缓存目录均被 `.gitignore` 忽略，通过 BuildKit 绑定挂载只用于构建阶段，不进入最终镜像。
  - 新增 `.env.example`（含 `SHADOWDREAM_IMAGE`）、`.dockerignore`；文档新增 [docs/docker.md](docs/docker.md) 与文档站 `/guide/docker`，README / INSTALL / headless / linux / 安装指南补充 Docker 入口、预构建镜像标签与拉取方式、端口冲突、数据目录、升级与排故。
- **`scripts/install.mjs` 支持 AppImage 安装包**
  - `--install-qq` / `--qq-url` 新增 `.AppImage`：赋予执行权限后通过 `--appimage-extract` 解包到 `--qq-dir`（默认 `/opt/QQ`），不依赖 FUSE；仍支持 deb / rpm，`file://` 地址可直接由 curl 读取。
  - 帮助与错误提示同步为 deb / rpm / AppImage；官方下载页仍优先解析 deb。

### 变更

- 版本号统一到 `0.5.0`（根包、`@shadowdream/core`、`@shadowdream/mock`、`@shadowdream/qqnt`、manifest、WebUI、HTTP POST User-Agent、文档与文档站版本标识、`get_version_info`）。
- 本次变更不改变 0.4.0 已实现的 OneBot 11 接口、事件与消息段行为；仅新增容器化部署与安装脚本的 AppImage 支持。
- Docker 容器内的运行时配置由入口脚本在 `/data/profile/data/shadowdream/config.json` 生成，若从 0.4.0 的数据目录迁移，原有配置字段与 token 保留，监听地址 / 端口会被容器适配为 `0.0.0.0` / `3000` / `3001`。

## [0.4.0] - 2026-12-22

### 新增

- **OneBot 11 接口补齐（mock 与 QQNT 后端）**
  - 互动与消息：`send_like`（点赞）、`set_msg_emoji_like` / `get_emoji_likes`（表情回应）、`mark_msg_as_read`（已读标记，含 `mark_group_msg_as_read` / `mark_private_msg_as_read` 别名）。
  - 戳一戳：`send_poke`、`friend_poke`、`group_poke` 三个动作；mock 同时保留通过 `poke` 消息段发送戳一戳的方式。
  - 合并转发：`send_forward_msg`、`send_group_forward_msg`、`send_private_forward_msg` 与 `get_forward_msg`。mock 支持自定义节点与引用已有消息 / 转发 / 节点 ID；QQNT 仅支持自定义节点（`content`/`message` 为文本或消息段数组），节点内含 CQ 码字符串、嵌套 `node` 或引用已有消息 / 转发 / 节点 ID 时不支持（返回 `1401`），`get_forward_msg` 依次尝试 `getMultiMsg` 与本地缓存展开，均失败时返回 `1401`。
  - 群文件：`get_group_file_system_info`、`get_group_root_files`、`get_group_files_by_folder`、`upload_group_file`、`delete_group_file`、`get_group_file_url`；QQNT 另支持 `create_group_file_folder` / `delete_group_folder`。
  - 媒体获取：`get_record`、`get_image`。
  - 请求处理：`set_friend_add_request`、`set_group_add_request`、`get_friend_add_request`、`get_group_add_request`（后两个是供业务端查询待处理请求的扩展动作，OneBot 11 官方没有对应查询接口）。
  - 群管理与状态：`set_group_special_title`、`set_group_anonymous`、`get_group_at_all_remain`、`get_online_clients`、`get_unidirectional_friend_list`、`get_group_honor_info`、`clean_cache`。
  - 群文件另有 `create_group_file_folder`、`delete_group_folder`；QQNT 侧还补齐 `get_group_ignore_add_request`、`get_group_system_msg`、`set_group_portrait`、`set_friend_remark`、`set_group_remark`。
  - mock 专属扩展（QQNT 未接入，返回 `1401`）：`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`、`set_qq_profile`、`set_qq_avatar`。`set_group_anonymous_ban` 仅在 mock 实现，QQNT 固定返回 `1401` 且不在其 `get_supported_actions` 中。具体支持度以 [docs/onebot-api.md](docs/onebot-api.md) 为准。
- **`set_restart` 由 core 统一实现**
  - 进入 core 公共动作表（`get_supported_actions` 可见），与后端无关。
  - 参数：可选 `delay`（秒，Shadow Dream 兼容扩展；默认 `0.5`，允许 `0–300`）。受理时立即返回 `{ "status": "ok", "retcode": 0, "data": {} }`，随后在至少 300ms 后再触发重启，保证本次 action 的响应先回到客户端（`RetCode.ASYNC = 1` / `status: "async"` 为保留值，当前未使用）。
  - 重启由运行入口注入的 `onRestart` 钩子执行：`npm run demo` / `start` 的 CLI 会停掉当前实例并拉起同参数新进程；QQNT 插件通过 `main.ts` 的 `restartRuntime` 重新读取配置并重建传输层与后端，不重启 QQ 本身。
  - 错误：未注册重启入口返回 `1401`；重启已在进行中、`delay` 非法返回 `100`；重启钩子异常写入错误日志并解除进行中状态。
- **接收能力**
  - mock 事件补齐：`notice.notify/poke`（拍一拍）、`notify/title`（群头衔）、`notify/group_name`（群名变更）、`notify/gray_tip`（灰条）、`notify/lucky_king`、`notify/honor`、`essence`（精华消息 add/delete）、`group_msg_emoji_like`（表情回应）、`group_ban`、`group_increase`、`group_upload`、`group_card`、`group_admin`、`group_decrease`、`friend_add`、`offline_file`、`client_status` 等，以及好友 / 群请求事件。
  - mock 在 `set_group_special_title`、`set_group_name` 成功后分别同步发出 `notify/title`、`notify/group_name`（清空头衔也发 `title: ""`）；校验失败或目标不合法时不发通知。QQNT 不会在动作成功后本地补发这两类通知，而是依赖 QQ 回推灰条的解析。
  - QQNT 新增灰条 / listener 解析：`notify/poke`（`busiId=1061`，仅上报被戳者为机器人自己的）、`notify/title`、`notify/group_name`、`notify/gray_tip`、`group_ban`（灰条 GROUP type=8，全员禁言 `user_id=0`、`duration=-1`）、`group_increase`（仅机器人自己入群，`sub_type: "approve"`）、`group_upload`（`fileElement`）、`group_card`（基于 `sendMemberName` 的启发式判断）、`group_msg_emoji_like`（灰条 XML `templId=10382`，目标消息已缓存才发）、`essence`（`busiId=2401`，仅 `add`）、`friend_add`（私聊 `busiId=19324`），以及原有的 `group_recall` / `friend_recall`、`request.friend` / `request.group`。
  - QQNT **不发射 / 未接入**：`group_admin`、`group_decrease`、其他成员入群 / 邀请产生的 `group_increase`、`notify/lucky_king`、`notify/honor`、`offline_file`、`client_status`、`essence` 的 `delete` 子类型；`notify/poke` 的 XML 模板兜底仅尝试解析、未在真机验证。
  - mock 的 `simulate` 支持按 `post_type` 注入 `message` / `notice` / `request`，并维护待处理好友请求、入群请求与已忽略请求状态；`simulate` 仅 mock 提供。
- **mock 全量模拟与测试**
  - 新增动作全部有内存状态模拟：点赞关系、表情回应、已读、戳一戳、合并转发节点、群文件（上传 / 删除 / 上传 7 天后过期 / 文件夹 / 容量 / URL）、群头衔、匿名开关与匿名禁言、群请求与好友请求审批、群备注 / 好友备注、群荣誉（按发言计数）、缓存清理等。
  - 以下查询在 mock 中为固定占位而非真实关系数据：`get_online_clients` 固定返回一台 `Shadow Dream` 桌面设备、`get_unidirectional_friend_list` 恒返回 `[]`、`get_guild_service_profile` / `get_guild_list` 返回 `{}` / `[]`。
  - `packages/mock/tests/backend.test.ts` 扩充至 1300+ 行，并新增 `packages/mock/tests/extended.test.ts`（另有 `run.ts`）；mock 测试共 33 个用例全部通过，覆盖新增动作、事件注入、状态更新与错误分支。
- **QQNT 后端扩展与优雅降级**
  - 稳定 wrapper 项直接实现：`send_like`、请求处理、表情回应、已读标记、合并转发、群文件列表 / 信息 / 删除 / 上传 / 文件夹、媒体获取、群资料设置等。
  - 戳一戳在 QQNT 3.2.36+ 走原生 `msgService.sendNudge(contact, targetUin, aioUin)`（真机验证群戳；uin 以十进制字符串传入避免 int32 溢出；旧版无 `sendNudge` 时回退实验性 OIDB `0xed3/1`），仅上报被戳者为机器人自己的拍一拍仍由灰条解析产生。
  - 尽力而为 / 实验性项：群头衔（OIDB `0x8fc/2`）、群文件 URL（OIDB `0x6d6/2`）、匿名聊天（`switchAnonymousChat`，未真机验证）、`get_group_at_all_remain`、群文件列表 / 容量（`getGroupFileList` + `onGroupFileInfoUpdate` 回调，4 秒超时）、`get_online_clients`、`get_group_honor_info`、`get_unidirectional_friend_list`、`get_record`（不支持转码）。缺 wrapper / 通道返回 `1401`，被运行时拒绝返回 `1404`，QQ 业务错误或异常返回 `1500`；数据未就绪时返回空占位 / 缓存 / 静态回退，不伪装成功。
  - 明确不支持：`set_group_anonymous_ban` 仅在 mock 实现，QQNT 固定返回 `1401` 且不在 `get_supported_actions` 中；`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`、`set_qq_profile`、`set_qq_avatar` 未接入（`1401`）。
  - mock 对自身支持的 68 个动作做内存状态模拟（个别查询为占位或部分数据）；QQNT 侧 `get_group_honor_info` 返回空列表桩（无 `current_talkative` / `strong_newbie_list`）、`get_online_clients` 使用 `onLineDev` 缓存（默认空）、`get_unidirectional_friend_list` 恒 `[]`。
- **文档同步**
  - 重写 `docs/onebot-api.md`：完整 action 表（名称 / 参数 / 返回 / mock 与 QQNT 支持度）、新增事件、消息段、mock 模拟入口与 QQNT 降级说明。
  - 同步 README、`docs/architecture.md`、`docs/qqnt-plugin.md`（新增「0.4 能力与支持度」与事件发射矩阵）、`docs/configuration.md`、文档站版本号、API 表与能力卡片。

### 变更

- 版本号统一到 `0.4.0`（根包、`@shadowdream/core`、`@shadowdream/mock`、`@shadowdream/qqnt`、manifest、WebUI、HTTP POST User-Agent、文档站、`get_version_info`）。
- 动作计数口径：全集 77 个 = core 公共 10 个 + 后端动作 67 个；mock 的 `supportedActions` 68 项（含 `set_restart`），`get_supported_actions` 返回 77 项；QQNT 的 `supportedActions` 61 项（不含 `set_restart`，由 core 补上），`get_supported_actions` 返回 71 项；QQNT 仅缺 6 个 mock 独有动作。
- `set_group_leave`、`get_group_at_all_remain`、`get_group_honor_info` 等既有动作的支持度说明按实际实现更新，不再沿用 0.1 的占位描述。
- QQNT 不再支持把 `poke` / `forward` / `node` 直接混在 `message` 段里发送，返回 `1401` 并提示改用 `send_poke` / `friend_poke` / `group_poke` 或 `send_*_forward_msg`；`dice` / `rps` / `markdown` / `share` / `music` / `contact` / `location` 段补齐发送映射，接收侧也会转成对应 OneBot 消息段。
- 消息段文本化（`raw_message` / CQ 文本）补齐 `poke`、`forward`、`share`、`music`、`dice`、`rps`、`contact`、`location`、`markdown` 等类型的可读占位。
- WebUI 调试台与 mock CLI 继续可用；`set_restart` 在 CLI 中真正重启，在 QQNT 中重建运行时。

### 已知限制

- QQNT 3.2.36 起 `send_poke` / `friend_poke` / `group_poke` 走原生 `msgService.sendNudge`（已真机验证）；旧版没有 `sendNudge` 时回退实验性 OIDB `0xed3/1`，依赖 ECDH 通道，可能返回 `1401`。`set_group_special_title`、`get_group_file_url`、`set_group_anonymous` 仍属于实验性能力，依赖运行时可用的 wrapper / OIDB / ECDH 通道：缺通道返回 `1401`、被运行时拒绝返回 `1404`、QQ 业务错误或异常返回 `1500`，不是所有 QQ 版本都可用。
- QQNT 的 `get_group_honor_info` 返回空列表桩（不请求 `qun.qq.com`）；`get_online_clients` 返回 `onLineDev` 缓存（默认 `{ "clients": [] }`，不主动查询）；`get_unidirectional_friend_list` 恒返回 `[]`；`get_group_at_all_remain` 在响应缺字段时回退静态值；`get_group_file_system_info` 仅汇总回调数据（`file_count` 恒 `-1`）。
- `set_group_anonymous_ban`、`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`、`set_qq_profile`、`set_qq_avatar` 在 QQNT 侧未接入（`1401`），仅在 mock 可用。
- 仅 mock 实现的能力：匿名禁言（`set_group_anonymous_ban`）、精华消息（`set_essence_msg` / `delete_essence_msg` / `get_essence_msg_list`）、账号资料修改（`set_qq_profile` / `set_qq_avatar`），以及合并转发的消息 / 转发 / 节点 ID 引用；群文件在两端都有实现，但 QQNT 的列表与容量依赖运行时回调、URL 依赖实验性 OIDB。群荣誉、在线设备、单向好友在 mock 中也不是全部真实数据：群荣誉按群发言计数生成 `current_talkative` / `talkative_list`（其余荣誉列表为空），在线设备固定一台 `Shadow Dream`，单向好友恒 `[]`。
- QQNT 不发射的事件：`group_admin`、`group_decrease`、其他成员入群 / 邀请的 `group_increase`、`notify/lucky_king`、`notify/honor`、`offline_file`、`client_status`、`essence` 的 `delete`；`group_msg_emoji_like` 仅在目标消息已缓存时发射；`notify/poke` 的 XML 模板兜底未在真机验证。
- QQNT 调用 `set_group_special_title` / `set_group_name` 成功后不会本地补发 `notify/title` / `notify/group_name`（依赖 QQ 灰条回推）；mock 才在成功后同步发出。

## 0.3.0 - 2026-11-16

### 新增

- **QQNT 媒体发送（图片 / 语音 / 视频 / 文件）**
  - 图片：`image` 段支持本地路径、`file://`、`http(s)://`、`base64://`；识别 PNG / JPEG / GIF / WebP / BMP，把宽高、格式、MD5 写进 `picElement`；`sub_type: 1` 发送为表情包。
  - 语音：`record` 段支持 SILK 直传，以及 WAV / MP3 自动转 SILK；非 24kHz 输入先重采样，自动写入时长；媒体消息的发送等待时间放宽到 60 秒。
  - 视频：`video` 段支持 MP4 / MOV；自带一个最小的 MP4/MOV 容器解析器读取时长与分辨率，解析不到时用保守默认值；不引入 ffmpeg，封面写一张内置渐变 PNG，命名为 `<videoMd5>_0.png` 放进 `Video/<年月>/Thumb/`（QQ 按视频 md5 找封面）。
  - 文件：`file` 段支持任意类型，`name` 作为 QQ 里显示的文件名；私聊与群聊都可用。
  - 统一实现：文件写进 QQ 自己的富媒体缓存目录（`getRichMediaFilePathForGuild`），由 QQ 在 `sendMsg` 时完成上传，不修改 `wrapper.node`。
- **依赖**
  - 插件打包 `silk-wasm`、`mpg123-decoder` 及其运行时依赖；`build.mjs` 的插件版本从 `core/package.json` 读取，避免漂移。
- **测试**
  - 新增 `tests/media.test.mjs`：格式识别、来源解析、WAV 解析 / 重采样、SILK 编码、MP4 容器解析、默认封面生成与错误分支。
  - `convert.test.mjs` / `backend.test.mjs` 覆盖媒体钩子与图片 / 语音 / 视频 / 文件四类 element 构造。

### 修复

- **启动可能卡死**：`refreshGroups` / `loadMembers` / `loadFriends` 先 `await` 原生调用，超时兜底在调用之后；原生调用不返回时插件会永远停在 bootstrap。
  - 现在所有原生调用都套 `withTimeout`，超时后继续启动并打 debug 日志。
- **WebUI 网络 / WebSocket 交互重排**
  - 「网络与反代」改名「网络与推送」，页内去掉只做跳转的「正向 WebSocket」占位卡；
  - 网络与推送改为明确的整页表单：脏状态提示、保存按钮按需启用、离开页面前确认、刷新不冲掉表单；
  - 保存前校验 HTTP POST 地址格式，错误行标红并阻止保存；
  - HTTP POST 行编辑加上列标题；
  - 正向与反向 WebSocket 合并到「WebSocket」页：两段卡片列表，新增 / 编辑 / 删除都会立即保存并热重启；
  - 反向端点从「网络与推送」的行编辑器改为卡片 + 弹窗（目标地址 / token / 重连间隔），与正向端点交互一致；
  - 底部操作条改为实底悬浮，并给表单留出底部空间，避免盖住「添加」按钮。
- **`get_group_list` 返回空、`get_group_info` 报 1404**：QQ 的 `onGroupListUpdate` 回调是两个参数 `(updateType, groupList)`，之前按单参数解析，列表永远拿不到；现在按真实签名解析，并支持 `updateType = 3` 的移除语义。
- 群消息 / 发送过程中补最小群缓存的逻辑保持不变，避免刚登录时群操作用不了。

### 变更

- QQNT 后端能力集合新增 `image`、`record`、`video`、`file`；`can_send_image` / `can_send_record` 现在返回 `true`。
- 发送媒体时不再抛 1401；四类媒体都走 QQ 富媒体缓存目录，由 QQ 自己上传。
- **WebUI 视觉重构**：与文档站统一为马卡龙主题 —— 侧边栏、导航胶囊、渐变按钮、
  卡片、表单、WebSocket 卡片、开关、日志控制台、弹窗与 toast 全部重做；
  支持浅色 / 深色两套配色：首次跟随系统，右上角太阳 / 月亮按钮手动切换并记住选择；
  WebUI token 登录页、QQ 扫码 / 密码登录页同步换肤并跟随系统深色；
  修复移动端横向溢出与窄屏栅格错位。
- WebUI「关于」页的能力说明更新为图片 / 语音 / 视频 / 文件都已支持。
- 版本号统一到 0.3.0。

### 文档

- `docs/onebot-api.md` 新增「媒体发送」小节：四种来源、四类格式与大小上限；`video` / `file` 段标为支持。
- `docs/qqnt-plugin.md` 媒体小节扩为四类，补充视频封面命名与排故。
- README、文档站（introduction / troubleshooting / onebot）同步媒体能力与限制。
- **文档站视觉重构**：自定义 VitePress 主题（首页 Hero / 能力卡片 / 三步接入 / 能力清单 / CTA），
  马卡龙渐变配色 + 产品页排版；导航、侧边栏、代码块、表格、提示块、深浅主题全部重做，
  新增 `public/logo.svg` 与主题组件。

### 已知限制

- 视频封面是内置占位图，没有从视频抽帧（需要 ffmpeg）；视频只支持 MP4 / MOV，其它容器请先转码。
- `upload_group_file` 动作仍未实现，可用 `file` 段代替。
- AMR、OGG 语音未做解码，会明确返回 `1401`。
- 媒体上传依赖 QQ 的 `getRichMediaFilePathForGuild`；QQ 大版本改名后会退回临时目录并在日志告警。
- 合并转发、群公告、表情回应、频道仍未实现。

## 0.2.0 - 2026-11-15

### 新增

- **一键启动**
  - Linux：`start-shadowdream.sh`，自动检测 QQ、LiteLoader profile、插件和运行库，必要时构建/部署，启动 Xvfb + QQ，并等待 WebUI 就绪。
  - Windows：`start-shadowdream.bat`，自动检测 Windows QQ；未检测到 Windows 插件时可自动转到 Linux 侧启动，也可用 `--wsl` / `--windows` 强制选择。
  - 启动成功会打印 WebUI / 局域网地址和 token。
- **WebUI 更新**
  - 侧边栏新增「更新」页，可检查版本、下载并安装更新。
  - 安装完成后自动重启 Shadow Dream + QQNT，并保留配置与插件 data。
  - 新增 API：`GET /webui/api/update/check`、`POST /webui/api/update/apply`。
  - 新增 CLI：`start-shadowdream.sh --check-update` / `--update`，Windows 批处理同样支持。
  - 新增更新源：Release `install-latest` 的 `install-bundle.json`。
- **自动恢复 QQ 登录**
  - WebUI token 通过后，若之前登录过 QQ，会先用保存的账号尝试一键登录。
  - 恢复成功直接进入管理面板，不再显示二维码。
  - 只有账号下线、没有可恢复账号或自动登录失败时，才显示扫码页。
- **安装脚本可选自动安装**
  - `--install-qq`：自动安装 Linux QQ。
  - `--install-litelloader`：自动安装 LiteLoaderQQNT 并注入 QQ。
  - `--install-xvfb`：自动安装 Xvfb 和 QQ 运行库。
  - 以上参数默认关闭，默认一键安装命令不包含它们；需要 root/sudo。
  - 支持 `--qq-url`、`--liteloader-url`、`--qq-dir`、`--liteloader-dir`。
- **精简安装包**
  - 新增 `scripts/pack-slim.mjs` 和 `install-bundle` GitHub Actions。
  - 精简包只保留构建/运行必需文件，排除文档站、截图、测试和 CI 配置。
  - `bootstrap.sh` / `bootstrap.ps1` 优先使用精简包，失败时回退完整源码包。
- **网络**
  - 监听地址为 `0.0.0.0` / `::` 时，WebUI 和日志显示真实局域网 IPv4，而不是固定显示 `127.0.0.1`。
- **局域网地址**
  - 启动脚本和 WebUI 会同时显示本机与局域网访问地址。

### 修复

- 修复 `get_msg` 对未缓存消息返回 `1404` 的问题：
  - 记录回复目标的消息 peer；
  - 缓存未命中时通过 QQ `getMsgsByMsgId` 拉取；
  - 修复回复图片后 `imgqa add` 找不到消息的问题。
- 修复 LiteLoader 把 `plugins` 目录里的 `*.bak` 备份也当成插件加载的问题：
  - 插件备份改到 profile 的 `shadowdream-backups/`。
- 修复 Node.js 24 下无法直接启动 `npm.cmd` 的问题。
- 修复 Windows PowerShell 5.1 解析中文 `.ps1` 注释异常的问题。
- 修复 Windows 批处理中 `%PROFILE:~-1%`、`for /f` 管道等展开/转义问题。
- 修复 Linux 无头启动时找不到 `libnspr4.so` 等库的问题：
  - 自动探测 QQ 目录下的库并设置 `LD_LIBRARY_PATH` / `APPDIR`。

### 变更

- WebUI 只保留整页 token 登录，删除控制台上的弹窗式登录。
- WebUI token 失效或 session 过期时，直接回到整页登录，不再覆盖弹窗。
- 移除 WebUI 右上角「Token」按钮，使用「退出」后重新登录。
- 配置保存/重载相关文案统一改为「保存并应用」「自动重载」。
- WebUI 和更新说明中不再显示平台缩写，统一用 Linux / Windows 描述。
- WebUI 更新检查显示当前版本、最新版本、安装目录和状态。

### 文档

- 更新安装、启动、无头运行、WebUI、更新和排故文档。
- 新增可选自动安装 QQ / LiteLoaderQQNT / Xvfb 的参数说明。
- 补充 WebUI 自动恢复 QQ 登录、整页登录和更新页说明。
- 精简安装包和 `install-latest` 发布流程说明。

### 已知限制

- QQNT 插件仍为实验性，不同 QQ / LiteLoader 版本的 wrapper 字段可能变化。
- 媒体发送（图片、语音、视频、文件）仍未实现，当前返回 `1401`。
- 群公告、合并转发、表情回应、频道等尚未实现。
- 自动安装 QQ 依赖官方下载页解析；链接失效时需用 `--qq-url` 指定安装包。

## 0.1.0

- 初始版本：QQNT → OneBot 11 运行时，HTTP / WebSocket / WebUI、mock 后端、配置自动重载、基础消息接收与发送。
