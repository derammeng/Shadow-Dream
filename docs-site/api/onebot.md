# OneBot 11

Shadow Dream 的 HTTP API、正向 WebSocket、反向 WebSocket 和 HTTP POST 都遵循 OneBot 11。当前版本 **0.5.0**。动作全集 77 个：core 公共 10 个 + 后端动作 67 个。运行时 `get_supported_actions` 在 mock 返回 **77** 项（core 10 + mock `supportedActions` 68，`set_restart` 合并去重），在 QQNT 返回 **71** 项（core 10 + QQNT `supportedActions` 61，`set_restart` 由 core 统一补上）。QQNT 只缺 6 个 mock 独有的动作：`set_group_anonymous_ban`、`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`、`set_qq_profile`、`set_qq_avatar`。完整参数、返回结构与逐项支持度见仓库 [`docs/onebot-api.md`](https://github.com/derammeng/Shadow-Dream/blob/main/docs/onebot-api.md)。

## HTTP API

```bash
curl http://127.0.0.1:3000/get_status
```

POST 也可以：

```bash
curl -X POST http://127.0.0.1:3000/ \
  -H 'Content-Type: application/json' \
  -d '{"action":"get_group_list","params":{}}'
```

## 鉴权

配置了 `http.accessToken` 后：

```bash
curl -H "Authorization: Bearer <accessToken>" \
  http://127.0.0.1:3000/get_status
```

也支持：

```text
X-Access-Token: <token>
?access_token=<token>
```

## 正向 WebSocket

```text
ws://127.0.0.1:3001
```

| 角色 | Header |
|---|---|
| universal | `X-Client-Role: Universal` |
| api | `X-Client-Role: API` |
| event | `X-Client-Role: Event` |

token 使用 `Authorization: Bearer` 或 `?access_token=`。

## 0.4 新增与完善的动作

### 两端均接入（QQNT 有实现，支持度各异）

```text
# 互动与消息
send_like               set_msg_emoji_like      get_emoji_likes
mark_msg_as_read        mark_group_msg_as_read  mark_private_msg_as_read
send_poke               friend_poke             group_poke

# 合并转发
send_forward_msg        send_group_forward_msg  send_private_forward_msg
get_forward_msg

# 群文件
get_group_file_system_info  get_group_root_files  get_group_files_by_folder
upload_group_file       delete_group_file       get_group_file_url
create_group_file_folder  delete_group_folder

# 媒体获取与维护
get_record              get_image               clean_cache

# 请求处理
set_friend_add_request  set_group_add_request   get_friend_add_request
get_group_add_request   get_group_ignore_add_request  get_group_system_msg

# 群管理与状态
set_group_special_title set_group_anonymous     get_group_at_all_remain
get_online_clients      get_unidirectional_friend_list  get_group_honor_info
set_group_portrait      set_group_remark        set_friend_remark
get_guild_service_profile  get_guild_list
```

其中 core 公共动作另有 `set_restart`（任意后端可用）：

- `set_restart` 的 `delay` 是 Shadow Dream 兼容扩展（秒，默认 `0.5`，范围 `0–300`）；受理后立即返回 `{ "status": "ok", "retcode": 0, "data": {} }`，实际重启由异步定时器触发（至少等待 300ms，让正常响应先发回），再调用入口注册的 `onRestart` 钩子。CLI 宿主拉起同参数的新进程后退出旧进程；QQNT 宿主的 `restartRuntime` 重新读取配置并重建后端与全部传输层（不退出 QQ 进程，也不改变 QQ 登录状态）。
- 未注册重启入口返回 `1401`；重启已在等待执行或 `delay` 非法返回 `100`。`RetCode.ASYNC = 1` 与 `status: "async"` 仅为协议兼容保留，当前没有动作使用。

### 仅 mock 实现（QQNT 调用返回 `1401`）

```text
set_group_anonymous_ban   # QQNT 固定 1401，且不在其 get_supported_actions 中
set_essence_msg           delete_essence_msg      get_essence_msg_list
set_qq_profile            set_qq_avatar
```

## 后端支持度

| 能力组 | mock | QQNT |
|---|---|---|
| 消息收发、既有群管理（踢人 / 禁言 / 管理员 / 名片 / 群名 / 退群）、好友 / 群 / 成员 / 历史查询 | 完整模拟 | 既有能力稳定；`set_group_name` 成功返回 `null`，不本地更新缓存也不补发通知（依赖 QQ 回推） |
| 稳定 wrapper（直接调 QQ JS API）：`send_like`、请求处理与查询（含 `get_group_ignore_add_request`、`get_group_system_msg`）、表情回应与已读、`set_group_portrait`、`set_group_remark`、`set_friend_remark`、合并转发的发送 / 展开、群文件上传 / 删除 / 文件夹创建与删除 | 完整模拟 | 直接调用 wrapper；审批缺省**拒绝**，找不到请求返回 `100`；`upload_group_file` 失败时尝试回退为文件消息，仍失败返回 `1500`；`get_group_system_msg` 忽略 `count` 等参数，只返回当前进程已收到的待处理群通知 |
| 合并转发节点限制 | 支持自定义节点与通过 `id`/`res_id`/`resid` 引用已发送的合并转发或节点 | 仅支持自定义节点（`content`/`message` 为纯文本或消息段数组）；节点内 CQ 码字符串、嵌套 `node` 返回 `1401`；不支持引用已有消息 / 节点 ID；`get_forward_msg` 先试 `getMultiMsg`，再回退本地缓存 XML，均失败返回 `1401` |
| 群文件列表 / 容量 | 完整模拟 | 列表来自 `getGroupFileList` 与 `onGroupFileInfoUpdate` 回调（最多等 4 秒，超时为空）；容量仅汇总回调数据，未收到回调时 `used_space`/`total_space` 为 0、`file_count` 恒 `-1`，不主动查询 |
| 群文件下载 URL（`get_group_file_url`） | 完整模拟 | 走 OIDB `0x6d6/2`；缺通道 `1401`、调用被运行时拒绝 `1404`、OIDB 业务错误 `1500` |
| 媒体获取与缓存清理 | 完整模拟（`get_record` 为伪转码标记） | 仅能解析本地路径或进程已缓存消息的媒体；`get_record` **不支持转码**，请求格式与源格式不一致返回 `1401`；`get_image`/`get_record` 返回 `{ file: "", file_name, file_size, base64 }`；`clean_cache` 清临时媒体与 `QQ_DATA_ROOT` 缓存文件，占用中的文件跳过，返回 `null` |
| 戳一戳（`send_poke` / `friend_poke` / `group_poke`） | 完整模拟 | QQNT 3.2.36+ 调用原生 `msgService.sendNudge`（真机验证群戳）；原生失败/结果非 0 返回 `1500`，私聊 uid 无法解析返回 `1404`；旧版无 `sendNudge` 时回退实验性 OIDB `0xed3/1`（缺通道 `1401`） |
| 群头衔、匿名聊天、`get_group_at_all_remain` | 完整模拟（`at_all_remain` 为静态 `10 / 10 / true`） | 尽力而为 / 实验性：缺 wrapper、OIDB 或 ECDH 通道返回 `1401`；调用被运行时拒绝返回 `1404`；QQ 业务错误或调用异常返回 `1500`。`get_group_at_all_remain` 响应缺字段时回退静态值 `10 / 10 / true`；`set_group_anonymous` 走 `msgService.switchAnonymousChat`，缺方法 `1401`、调用抛错 `1404`、结果非 0 `1500` |
| 群荣誉 / 在线设备 / 单向好友 | 部分：群荣誉按群发言计数生成 `current_talkative` 与 `talkative_list`（其余列表空）；在线设备固定一台 `Shadow Dream`；单向好友恒 `[]` | 空占位 / 缓存：群荣誉返回 `{ group_id, talkative_list: [], performer_list: [], legend_list: [], emotion_list: [] }`（**没有** `current_talkative` 与 `strong_newbie_list` 字段）；在线设备取 `onLineDev` 缓存（默认 `{ "clients": [] }`，不主动查询）；单向好友恒 `[]`（未实现 OIDB）。三者都**不会**因缺数据报 `1404` |
| 精华消息、账号资料修改、匿名禁言、合并转发的消息 / 转发 ID 引用 | 完整模拟 | 未接入，`1401`；`set_group_anonymous_ban` 不在 QQNT `supportedActions` 中，固定 `1401`；账号资料（`set_qq_profile`、`set_qq_avatar`）与精华消息（`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`）同样仅 mock 实现 |
| 审批默认方向（`set_friend_add_request` / `set_group_add_request`） | 缺省**同意**（仅显式 `false` 拒绝）；找不到请求返回 `1404`；`sub_type` 与待处理请求不一致返回 `100` | 缺省**拒绝**（仅显式真值同意）；找不到请求返回 `100`；成功后不本地补发 `group_increase` 等事件（由 QQ 灰条 / listener 回推） |

> 支持度以各后端 `supportedActions` 与 `case` 分支为准，可用 `get_supported_actions` 查看运行时声明。QQNT 的 `get_supported_actions` 含 71 项（core 10 + QQNT 61），mock 含 77 项（core 10 + mock 68，`set_restart` 合并去重）。QQNT 标为实验性 / 尽力而为的动作即使出现在列表中，也可能在运行时返回 `1401` / `1404` / `1500`。
>
> 群备注：`set_group_remark` 的结果通过 `get_group_list` / `get_group_info` 的 `group_remark` 字段观察（NapCat 扩展字段，QQNT 从 `group.remarkName` 映射）；**没有** `group_memo` 字段。mock 的群对象字段为 `group_id`、`group_name`、`member_count`、`max_member_count`、`owner_id`、`group_remark`。

## 消息格式

- 字符串 + CQ 码；
- 消息段数组；
- `auto_escape`；
- 私聊 / 群聊；
- 回复、@、表情、图片、语音、视频、文件；
- 0.4 新增消息段：`poke`、`forward`、`share`、`music`、`dice`、`rps`、`contact`、`location`、`markdown`。QQNT 发送侧不能把 `poke` / `forward` / `node` 直接作为 `message` 段发送（返回 `1401`，请改用 `send_poke` 或 `send_*_forward_msg`）；其余新段有对应 QQNT 元素映射。

图片 / 语音 / 视频 / 文件：`image` / `record` / `video` / `file` 的 `file` 可以是本地路径、`file://`、`http(s)://` 或 `base64://`；图片格式 PNG / JPEG / GIF / WebP / BMP，语音 SILK / WAV / MP3（自动转 SILK），视频 MP4 / MOV，文件不限类型。

合并转发节点：`{ "type": "node", "data": { "user_id", "nickname", "content": [...], "time" } }`。mock 支持自定义节点与通过 `id`/`res_id`/`resid` 引用已发送的合并转发或节点；QQNT 仅支持自定义节点（`content`/`message` 为纯文本或消息段数组），节点内 CQ 码字符串与嵌套 `node` 返回 `1401`。

## 事件

- `message` / `message_sent`；
- `notice`：`group_upload`、`group_admin`、`group_decrease`、`group_increase`、`group_ban`、`friend_add`、`group_recall`、`friend_recall`、`group_card`、`offline_file`、`client_status`、`group_msg_emoji_like`、`notify/poke`、`notify/lucky_king`、`notify/honor`、`notify/title`、`notify/group_name`、`notify/gray_tip`、`essence`；
- `request`：`friend`、`group`（`add` / `invite`）；
- `meta_event`：`lifecycle`、`heartbeat`。

mock 可以通过 WebUI 调试台或 POST `/webui/api/simulate` 注入 `message` / `notice` / `request`（仅 mock 提供）。QQNT 的实际事件覆盖：

| 事件 | mock | QQNT |
|---|---|---|
| `message`、`message_sent`、`group_recall`、`friend_recall`、`meta_event` | ✅ | ✅ 原有 listener（旧 `faceElement(faceType=5)` 转为 `poke` 段） |
| `request.friend`、`request.group` | ✅ | ✅ 好友请求 / 群通知 listener |
| `notify/poke` | ✅ | ✅ 灰条 `busiId=1061`，仅上报被戳者为机器人自己的；XML 模板兜底仅尝试解析，未真机验证 |
| `notify/title`、`notify/group_name` | ✅（动作成功后同步发出） | ✅ `notify/title` 解析灰条 JSON `items[last].txt === "头衔"`；`notify/group_name` 解析灰条 GROUP `type=5`；动作成功后**不会**本地补发 |
| `notify/gray_tip` | ✅ | ✅ 其余带真实 `senderUin` 的群聊 JSON 灰条 |
| `group_ban`、`group_upload`、`group_card` | ✅ | ✅ 灰条 GROUP type=8 / `fileElement` / `sendMemberName` 启发式（成员未缓存不发） |
| `group_increase` | ✅ `approve` / `invite` | ✅ 仅机器人自己入群（`sub_type: "approve"`），其他成员入群 / 邀请不发射 |
| `group_msg_emoji_like` | ✅ | ✅ 灰条 XML `templId=10382`，目标消息已缓存才发，`is_add` 恒 `true` |
| `essence` | ✅ add / delete | ✅ 灰条 `busiId=2401`，仅 `add`（无法区分取消），目标不在缓存时 `message_id=0` |
| `friend_add` | ✅ | ✅ 私聊灰条 `busiId=19324` |
| `group_admin`、`group_decrease`、`notify/lucky_king`、`notify/honor`、`offline_file`、`client_status` | ✅ | ❌ 不发射 / 未接入 |

## 返回码

| retcode | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 异步已受理（OneBot 保留值；当前实现未使用，`set_restart` 也返回 `0`） |
| `100` | 参数错误 / 请求非法（缺字段、取值非法、QQNT 审批找不到 `flag` 等） |
| `102` | 没有权限（保留） |
| `103` | 未登录 / 无会话（保留） |
| `104` | 凭证无效（保留） |
| `1401` | 当前后端不支持该动作 / 消息段；未注册 `onRestart`；QQNT 缺失 wrapper / OIDB / ECDH 通道；`get_record` 要求转码或格式不符；合并转发节点含 CQ 码或嵌套 `node` |
| `1404` | 目标不存在 / 不在缓存，或 QQNT 实验性动作被运行时拒绝、媒体无法解析 |
| `1500` | 后端内部错误或 QQ 返回业务错误（QQNT 发送 / 上传 / 合并转发失败、OIDB 业务错误等） |

完整参数、返回结构与支持度见 [OneBot 11 完整矩阵](https://github.com/derammeng/Shadow-Dream/blob/main/docs/onebot-api.md)。
