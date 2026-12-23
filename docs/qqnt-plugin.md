# QQNT 插件后端

> 状态：0.4 实验性。核心 OneBot 层和模拟器已经过测试；QQNT 路径按 LiteLoader 生命周期实现，但不同 QQ 版本的 wrapper 字段可能不同，请以日志为准。0.4 新增动作在 QQNT 侧的支持度分档见下文「0.4 能力与支持度」与 [OneBot 11 API](onebot-api.md)。

## 它做什么

Shadow Dream 的 QQNT 后端是一个 LiteLoaderQQNT 插件：

1. 在 QQ 主进程启动时，拦截 `process.dlopen`，捕获 QQ 加载的 `wrapper.node`；
2. 拦截 `NodeIQQNTWrapperSession.create / get / getNTWrapperSession`，捕获 QQ 自己创建的 session；
3. 从登录列表 / profile 读取当前 QQ 号和 uid；
4. 注册 `NodeIKernelMsgListener`、`NodeIKernelGroupListener`、好友请求等 listener，并从灰条 / 群通知中解析拍一拍、群头衔、群名变更、入群请求等事件；
5. 把 `onRecvMsg` 的原始消息转换成 OneBot 11 事件（合并转发、戳一戳、图片 / 语音等）；
6. 把 OneBot action 转换成 `sendMsg` / `recallMsg` / group service / 富媒体与群文件 service 调用；实验性动作按可用通道尽力尝试；
7. 在同一个进程里启动 HTTP / WebSocket / WebUI，并通过 `restartRuntime` 支持 `set_restart` 重建运行时。

它**不**：

- 修改 `wrapper.node`；
- 注入 DLL；
- 读取或上传密码；
- 实现 QQ 登录协议 / 签名；
- 绕过 QQ 的登录界面。

因此，QQ 没登录时 Shadow Dream 不会工作；二维码 / 快速登录仍然由 QQ 客户端负责。

## 前置条件

- Windows 上的 QQNT（9.x）；
- 已安装并能正常加载插件的 [LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT)；
- 用 QQ 正常登录。

QQ / LiteLoader 的版本组合不保证全部兼容。Shadow Dream 依赖的是 wrapper 的 JS 方法名，而不是 native offset，所以通常比 DLL 方案更容易适配，但也需要实测。

## 构建

```bash
npm install
npm run build:plugin
```

产物：

```text
packages/qqnt/release/shadowdream/
├─ manifest.json
├─ main.js
├─ backend.js
├─ capture.js
├─ convert.js
└─ node_modules/
   ├─ @shadowdream/core/
   └─ ws/
```

也可以手动打包：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/package-plugin.ps1
# packages/qqnt/release/shadowdream.zip
```

## 安装

1. 找到 LiteLoader 的插件目录（LiteLoader 文档里的 `plugins` 目录）。
2. 把整个 `shadowdream` 文件夹复制进去，确保 `manifest.json` 位于 `plugins/shadowdream/manifest.json`。
3. 完全退出 QQ，再启动。
4. 用 QQ 正常登录。
5. 查看 LiteLoader / QQ 日志，确认 Shadow Dream 的输出。

如果 QQ 启动时 Shadow Dream 还没有加载，LiteLoader 的插件列表里应该能看到它；禁用再启用，或重启 QQ。

## 数据目录与配置

插件数据目录由 LiteLoader 的 `LiteLoader.plugins.shadowdream.path.data` 决定。Shadow Dream 会在这里生成：

```text
config.json      # HTTP / WS / token
```

启动日志会打印完整路径。默认配置：

```json
{
  "http": { "enabled": true, "host": "127.0.0.1", "port": 3000, "accessToken": "", "webui": true, "cors": ["*"] },
  "wsServers": [
    { "name": "Koishi", "enabled": true, "host": "127.0.0.1", "port": 3001, "path": "/", "accessToken": "" }
  ],
  "httpPost": [],
  "reverseWs": [],
  "heartbeat": { "enabled": true, "intervalMs": 30000 },
  "logLevel": "info",
  "backend": { "type": "qqnt" }
}
```

`backend.type` 会被强制为 `qqnt`。HTTP / WS / 反向 WS / token 等配置可以在 WebUI 的「网络与反代」里保存并应用；改 host / port 会重启传输层，但不需要重启 QQ。插件代码本身更新仍然需要重启 QQ 或重新加载插件。

## 账号与登录

WebUI 的「账号」页展示当前 QQ、昵称、后端、能力和登录模式。

- QQNT 插件复用 QQ 客户端已经登录的 session；
- 未登录时，WebUI 会通过 QQ 自己的 `NodeIKernelLoginService` 显示登录页：支持手机 QQ 扫码、QQ 号 + 密码（密码只在内存中计算 MD5 后交给 QQ 登录服务）和已保存账号一键登录；登录后切到完整控制台；
- 之前登录过 QQ 的情况下，token 通过后会先用保存账号自动恢复登录，成功直接进控制台，只有账号下线或恢复失败才显示登录页；
- 需要换号时，在 WebUI 登录页或 QQ 客户端里切换账号；换号后 `set_restart` 或重启 QQ / 插件让运行时重新读取账号。

`set_restart` 在 QQNT 侧只是重建 Shadow Dream 的传输层、WebUI 与 `QqntBackend`，不会重启 QQ 本身，也不会改变 QQ 登录状态。

## 工作原理与日志

正常启动会看到：

```text
Shadow Dream 已接入 QQNT wrapper
Shadow Dream 已捕获 QQNT session
Shadow Dream 已启动：QQ 123456 昵称
HTTP API  http://127.0.0.1:3000
WebSocket ws://127.0.0.1:3001
WebUI     http://127.0.0.1:3000/webui/
配置      .../plugins/shadowdream/data/config.json
```

### 捕获 wrapper

插件加载时给 `process.dlopen` 打一个临时补丁。QQ 加载 `wrapper.node` 时，补丁读到 `module.exports`，然后恢复原函数。如果插件加载得比 wrapper 晚，1.5s / 5s / 12s 会扫描 `require.cache`，寻找带有 `NodeIQQNTWrapperSession`、`NodeIKernelLoginService` 的模块。

### 捕获 session

`NodeIQQNTWrapperSession` 是 QQ 的会话类。插件包一层 `create` / `get` / `getNTWrapperSession`，并在 800ms 轮询里尝试 `get()` 和 `getNTWrapperSession('nt_1')`。抓到带 `getMsgService()` 的对象后开始启动。

### 发消息

```text
OneBot send_group_msg
  → 解析 message 段
  → 文本 / at / face / reply / json / mface 转成 NTQQ element
  → generateMsgUniqueId 生成关联 token
  → msgService.sendMsg('0', peer, elements, new Map())
  → onMsgInfoListUpdate 收到 guildId 匹配的消息
  → 返回 OneBot message_id
```

没有回传消息 ID 会在 15 秒后失败，避免客户端误以为发送成功。

## 0.4 能力与支持度

0.4.0 新增动作在 QQNT 侧不搞"一律可用"：按实现方式分为三档，失败时明确报错或降级，不伪装成功。完整参数与返回见 [OneBot 11 API](onebot-api.md)。

### 稳定 wrapper（直接调用 QQ 的 JS API）

| 能力 | 动作 | 说明 |
| --- | --- | --- |
| 点赞 | `send_like` | `setBuddyProfileLike`；只能赞好友或已缓存成员，解析不到返回 `1404` |
| 戳一戳 | `send_poke`、`friend_poke`、`group_poke` | `msgService.sendNudge(contact, targetUin, aioUin)`（QQNT 3.2.36+ 真机验证；两个 uin 以十进制字符串传入避免 int32 溢出）；群聊 `aioUin=群号`、私聊 `aioUin=好友 uin`；原生回调失败或结果非 0 返回 `1500`，uid 无法解析返回 `1404`；旧版无 `sendNudge` 时回退实验性 OIDB `0xed3/1` |
| 请求处理 | `set_friend_add_request`、`set_group_add_request`、`get_friend_add_request`、`get_group_add_request`、`get_group_ignore_add_request`、`get_group_system_msg` | 好友请求 / 群通知 listener 与 `getBuddyReq` / `getSingleScreenNotifies`；QQNT 审批**缺省为拒绝**，找不到请求返回 `100` |
| 表情回应与已读 | `set_msg_emoji_like`、`get_emoji_likes`、`mark_msg_as_read` 及两个别名 | `setMsgEmojiLikes`、`getMsgEmojiLikesList`、`setMsgRead`；返回结构与 mock 不同，见 API 文档 |
| 合并转发 | `send_*_forward_msg`、`get_forward_msg` | 逐个发送节点再 `multiForwardMsg`；仅支持自定义节点（消息段数组），不支持 CQ 码字符串、嵌套 `node` 或引用已有消息 ID；节点含 CQ 码 / 嵌套 `node` 返回 `1401`；`get_forward_msg` 依赖 `getMultiMsg` 或本地缓存 XML，均失败返回 `1401` |
| 群文件列表 / 信息 / 上传 / 删除 / 文件夹 | `get_group_root_files`、`get_group_files_by_folder`、`get_group_file_system_info`、`upload_group_file`、`delete_group_file`、`create_group_file_folder`、`delete_group_folder` | 基于 `getGroupFileList` + `onGroupFileInfoUpdate` 回调、`uploadGroupFile`、`deleteGroupFile`、文件夹相关 wrapper；回调超时列表返回空，上传失败时尝试回退为文件消息 |
| 群资料与设置 | `set_group_name`、`set_group_portrait`、`set_group_remark`、`set_friend_remark` | `modifyGroupName`、`setHeader`、`modifyGroupRemark`、`setBuddyRemark` |
| 媒体获取 | `get_image`、`get_record` | 仅能解析本地路径或当前进程缓存消息中的媒体；`get_record` **不支持转码**，请求格式与源格式不一致返回 `1401` |
| 消息段发送 | `dice`、`rps`、`markdown`、`share`、`music`、`contact`、`location` 等 | 映射到对应 QQNT element；`poke` / `forward` / `node` 不能混在 `message` 段里发送（`1401`），请改用专用动作 |

### 尽力而为 / 实验性（依赖 OIDB、运行时回调或未真机验证的 wrapper）

| 动作 | 通道 | 不可用 / 降级表现 |
| --- | --- | --- |
| `set_group_special_title` | 实验性 OIDB `0x8fc/2`（需目标为已知群成员） | 缺通道 `1401`；被拒绝 `1404`；OIDB 业务错误 `1500` |
| `get_group_file_url` | 实验性 OIDB `0x6d6/2` | 缺通道 `1401`；被拒绝 `1404`；OIDB 业务错误或响应无法解析 `1500` |
| `set_group_anonymous` | `msgService.switchAnonymousChat`（wrapper 原生但未真机验证） | 缺方法 `1401`；调用抛错 `1404`；结果非 0 `1500` |
| `get_group_at_all_remain` | `groupService.getGroupRemainAtTimes` | 缺方法 `1401`；调用异常 / 业务失败 `1500`；响应缺 `canAtAll` 字段时回退静态值 `10 / 10 / true` |
| `get_group_file_system_info` | 汇总 `onGroupFileInfoUpdate` 回调的容量数据 | 不主动查询 QQ；未收到回调时 `used_space`/`total_space` 为 0、`file_count` 恒为 `-1` |
| `get_online_clients` | 运行时 `onLineDev` 缓存 | 默认 `{ "clients": [] }`，不主动查询 |
| `get_group_honor_info` | 无 `qun.qq.com` HTTP 通道 | 只校验 `group_id` 后返回空列表桩 `{ group_id, talkative_list: [], performer_list: [], legend_list: [], emotion_list: [] }`（**没有** `current_talkative` 与 `strong_newbie_list` 字段），不是真实荣誉数据 |
| `get_unidirectional_friend_list` | 未实现 OIDB | 恒返回 `[]` |
| `clean_cache` | 删除临时媒体与 `QQ_DATA_ROOT` 缓存文件 | 占用中的文件跳过，目录缺失忽略，返回 `null` |

### 不支持 / 仅 mock

| 动作 | QQNT | mock |
| --- | --- | --- |
| `set_group_anonymous_ban` | 不支持，固定 `1401`（不在 `get_supported_actions` 中） | 支持 |
| `set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list` | 未接入，`1401` | 支持 |
| `set_qq_profile`、`set_qq_avatar` | 未接入，`1401` | 支持 |
| `get_group_honor_info` 的完整荣誉、`get_online_clients` 的真实设备、`get_unidirectional_friend_list` 的真实关系 | 空占位 / 缓存（见上），不会报 `1404` | 群荣誉按群发言计数生成 `current_talkative` / `talkative_list`、其余列表为空；在线客户端固定一台 `Shadow Dream`；单向好友恒 `[]`——并非全部真实数据 |

### 事件：QQNT 实际发射与不发射

QQNT 事件来源包括消息 listener、原始灰条解析、群通知与好友请求 listener：

| 事件 | QQNT 发射条件 |
| --- | --- |
| `message` / `message_sent` / `meta_event`（`lifecycle`、`heartbeat`） | 原有逻辑；旧版 `faceElement(faceType=5)` 仍转为 `poke` 消息段 |
| `group_recall` / `friend_recall` | 原有逻辑 |
| `request.friend` / `request.group` | 好友请求 / 群通知 listener |
| `notify/poke` | 灰条 JSON `busiId=1061`（`items[0]` 发起者、`items[1]` 被戳者）；仅当被戳者是机器人自己且发起者不是自己；群聊带 `group_id`，私聊带 `sender_id`，附 `raw_info`；XML 模板兜底仅尝试解析，未在真机验证 |
| `notify/title` | 群灰条 JSON `items[last].txt === "头衔"` → `{ group_id, user_id: items[1].param[0], title: items[3].txt }` |
| `notify/group_name` | 群灰条 GROUP `type=5` → `{ group_id, user_id, name_new }` |
| `notify/gray_tip` | 其余带真实 `senderUin` 的群聊 JSON 灰条 → `{ group_id, user_id, message_id, busi_id, content, raw_info: { msgSeq, msgTime, msgId, json } }` |
| `group_ban` | 群灰条 GROUP `type=8`（shutUp）；全员禁言 `user_id=0` 且 `duration>0` 时记为 `-1` |
| `group_increase` | 灰条 GROUP `type=1`（KMEMBERADD）且入群成员是机器人自己 → `sub_type: "approve"`；其他人入群 / 邀请**不发射** |
| `group_upload` | 群消息携带 `fileElement` → `{ group_id, user_id, file: { id, name, size, busid } }` |
| `group_card` | 启发式：群消息 `sendMemberName` 非空且与已缓存成员名片不同；成员未缓存时不发 |
| `group_msg_emoji_like` | 灰条 XML 模板 `templId=10382`，且目标消息在本地缓存中；`is_add` 恒为 `true`；目标未缓存时不发 |
| `essence` | 灰条 JSON `busiId=2401`，按本地消息缓存定位目标；`sub_type` 恒为 `add`（无法区分取消精华），目标不在缓存时 `message_id=0` |
| `friend_add` | 私聊灰条 JSON `busiId=19324` → `{ user_id }` |

**QQNT 明确不发射 / 未接入**：`group_admin`（`set`/`unset`）、`group_decrease`（`leave`/`kick`/`disband`）、`group_increase` 中的其他成员入群或邀请、`notify/lucky_king`、`notify/honor`、`offline_file`、`client_status`、`essence` 的 `delete` 子类型，以及 `group_msg_emoji_like` 在目标消息未缓存时。这些事件在 mock 中仍可通过 `simulate` 注入。

> 注意：`set_group_special_title`、`set_group_name` 在 QQNT 成功后**不会**本地补发 `notify/title` 或 `notify/group_name`；这两类通知依赖 QQ 自身回推的灰条解析（并非所有版本都会推）。mock 则会在动作成功后同步发出。

## 故障排查

### 看不到 “捕获 wrapper”

- LiteLoader 是否真的加载了 Shadow Dream？插件列表里是否启用？
- QQ 是否被其他补丁修改过 `wrapper.node`？
- 试着重启 QQ，或先禁用再启用插件。
- 查看日志里有没有 `60 秒内没有捕获到 wrapper.node`。

### 捕获了 wrapper，但没有 session

- QQ 是否已经登录？
- 试着在登录后重新加载插件。
- 某些 QQ 版本会延迟创建 session；插件会持续轮询。

### 启动失败：端口占用

```text
HTTP 端口 3000 已被占用
```

改 `config.json` 里的 `http.port` / `wsServers[].port`，或在 WebUI 的「WebSocket」页调整；重启 QQ。或先停掉占用端口的 NapCat / 旧 Bot。

### WebUI 打不开

- 配置里 `http.enabled` 和 `http.webui` 是否为 `true`？
- 是否只监听了 `127.0.0.1`，却从另一台机器访问？
- 设置了 token 时，WebUI 页面右上角要填同一个 token。

### 发图片 / 语音 / 视频 / 文件

0.3 起 QQNT 后端支持发送 `image`、`record`、`video`、`file` 四类媒体。实现方式都一样：把文件写进 QQ 自己的富媒体缓存目录（`getRichMediaFilePathForGuild` 返回的路径），再由 QQ 在 `sendMsg` 时完成上传——不碰 highway 协议，也不改 `wrapper.node`。

- 图片来源：本地路径、`file://`、`http(s)://`、`base64://`；格式 PNG / JPEG / GIF / WebP / BMP。
- 语音来源同上；格式 SILK / WAV / MP3，插件会把 WAV / MP3 解码后转成 SILK（24kHz 单声道）。
- 视频支持 MP4 / MOV，插件会从容器里读时长与分辨率；封面用一张内置渐变占位图（缓存目录 `Thumb/<videoMd5>_0.png`）。QQ 按视频 md5 找封面，文件名必须是 `<videoMd5>_0.png`。
- 文件支持任意类型，`name` 作为 QQ 里显示的文件名。

排查要点：

- 日志里应该有 `媒体缓存路径（getRichMediaFilePathForGuild）：...`；如果提示「QQNT 没有暴露富媒体缓存路径 API」，说明 QQ 版本变了，媒体会退到临时目录，发送可能失败。
- `无法识别的语音格式`：把音频转成 silk / wav / mp3 再发；AMR、OGG 暂不支持。
- `不支持的视频格式`：目前只做了 mp4 / mov，其它容器请先转码。
- 视频发出去是黑屏 / 无封面：确认 `<videoMd5>_0.png` 写进了 `Video/<年月>/Thumb/`。
- 发送后 60 秒内没有回传消息 ID 会超时（媒体上传比文本慢）。

### 收不到某类消息

- 私聊 / 群聊的 `onRecvMsg` 是否触发？日志会打印 `收到消息`。
- 合并转发、图片 / 语音等消息会转换成对应消息段；频道、临时会话不在主要覆盖范围内，遇到时带日志反馈。
- 拍一拍、群头衔、群名变更、灰条、群禁言、机器人自己入群、群文件上传、表情回应、精华消息（仅 add）、好友添加来自原始灰条解析；好友 / 群请求来自对应 listener。`group_admin`、`group_decrease`、其他成员入群 / 邀请、`lucky_king`、`honor`、`offline_file`、`client_status` **不会在 QQNT 侧发射**（详见上文「事件：QQNT 实际发射与不发射」）；`group_msg_emoji_like` 仅在目标消息已缓存时发射。mock 后端可用 `simulate` 注入同类事件做对照。
- 0.4 新增动作返回 `1401` / `1404` / `1500` 时先看日志：`1401` 多为缺少 wrapper / OIDB / ECDH 通道，或该动作仅 mock 实现；`1404` 多为运行时拒绝或目标不可用；`1500` 为 QQ 业务错误码或底层异常。插件会降级而不是崩溃。

### QQ 更新后失效

wrapper 的 JS API 形状可能变化。先看日志的异常堆栈：

- `addKernelMsgListener is not a function`：listener API 改名；
- `getAllMemberList` 返回结构变化：群成员加载失败；
- `sendMsg` 参数变化：发送失败。

把日志和 QQ 版本号一起反馈，通常只需要改 `backend.ts` 的适配层，不需要动核心。

## 卸载

1. 退出 QQ；
2. 删除 `plugins/shadowdream`；
3. 如需清理配置，删除插件数据目录下的 `config.json`；
4. 重启 QQ。

## 安全与合规

- 插件运行在 QQ 进程内，拥有和 QQ 相同的权限；只从可信来源安装。
- 不要把带 token 的配置发给别人。
- 默认监听 `127.0.0.1`，公网部署前请设置 token + 防火墙 / 反向代理。
- 本项目不提供 QQ 登录协议破解，不绕过风控；请遵守 QQ 用户协议和当地法律。
