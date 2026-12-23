# OneBot 11 API

Shadow Dream 对外提供 OneBot 11 协议（HTTP + 正向 WebSocket，可选 Access Token）。本文档描述 **0.5.0** 的实际实现，并区分 `mock` 与 `QQNT` 两个后端的支持程度；未特别说明时，两个后端行为一致。

- 动作全集共 **77** 个：core 实现的 10 个公共动作（含 `set_restart`），加上 67 个后端动作。`mock` 的 `supportedActions` 有 68 项（含 `set_restart`），`QQNT` 有 61 项（不含 `set_restart`，由 core 统一补上）；`get_supported_actions` 实际返回 `mock` 77 项、`QQNT` 71 项。QQNT 只缺 6 个 `mock` 独有的后端动作：`set_group_anonymous_ban`、`set_essence_msg`、`delete_essence_msg`、`get_essence_msg_list`、`set_qq_profile`、`set_qq_avatar`。
- 支持度以 `grep -n "case '" packages/*/src/backend.ts` 与 `get_supported_actions` 的实际返回为准。
- 最新改动摘要见 [CHANGELOG.md](../CHANGELOG.md)。

## 返回包

所有动作统一返回以下结构（HTTP 接口直接返回该 JSON；WebSocket 带 `echo`）：

```json
{ "status": "ok", "retcode": 0, "data": { }, "message": "", "wording": "", "echo": "原样回显" }
```

`status` 取值：

| status | 含义 |
| --- | --- |
| `ok` | 已同步完成，`retcode` 为 0 |
| `async` | OneBot 保留值：已受理但尚未完成，`retcode` 为 1；Shadow Dream 当前的动作都同步返回 `ok` 或 `failed`，未使用此状态 |
| `failed` | 失败，`retcode` 为错误码，`message`/`wording` 为原因 |

## 支持度说明

QQNT 后端直接调用 QQNT 运行时内注入的 wrapper（`packages/qqnt/src/backend.ts`），其能力取决于 QQNT 版本与运行时；`mock` 后端是内存状态模拟（用于开发与自动化测试，其中在线设备、单向好友、群荣誉等个别查询为固定占位或部分数据，见各动作说明）。一个动作在 QQNT 侧可能处于以下几种状态：

| 标记 | 含义 | 不可用时的表现 |
| --- | --- | --- |
| ✅ 稳定 | 直接调用稳定的 wrapper / 已缓存数据，行为可预期 | 参数或目标错误时返回 `100` / `1404` / `1500` 等明确错误 |
| 🔶 尽力而为 | 依赖实验性 OIDB 通道、运行时回调或未在真机全量验证的 wrapper；能拿到数据就返回真实结果 | 缺少 wrapper/通道返回 `1401`；调用被运行时拒绝返回 `1404`；QQ 业务错误码或调用异常返回 `1500`；部分查询在数据未就绪时返回空占位或回退静态值 |
| ❌ 不支持 | QQNT 未实现（或已明确拒绝） | 返回 `1401`（unsupported）；`set_group_anonymous_ban` 不在支持列表中，调用固定返回 `1401` |
| 🧪 仅 mock | 只有 `mock` 后端实现，QQNT 未接入 | QQNT 返回 `1401` |

`mock` 对核心 10 个 + 自身 68 个（含 `set_restart`）= 77 个动作全部支持（个别查询为固定占位）。下文各表用「QQNT」「mock」两列分别标注。

| 后端 | `get_supported_actions` 返回数量 | 说明 |
| --- | --- | --- |
| `mock` | 77 | core 10 + mock 68（`set_restart` 与 core 重名，合并去重） |
| `QQNT` | 71 | core 10 + QQNT 61（QQNT 的 `supportedActions` 不含 `set_restart`，由 core 统一补上） |

> 提示：`get_supported_actions` 只代表“后端声明实现”。QQNT 侧标为 🔶 的动作即使出现在列表里，也可能在运行时返回 `1401` / `1404` / `1500`；请以调用结果为准。

---

## 通用动作（core 统一实现）

以下 10 个动作由 `packages/core` 直接处理，不依赖具体后端（`set_restart` 依赖宿主注册的重启钩子）：

| 动作 | 参数 | QQNT | mock | data |
| --- | --- | --- | --- | --- |
| `get_status` | 无 | ✅ | ✅ | `{ "online": true, "good": true }` |
| `get_version_info` | 无 | ✅ | ✅ | `{ "app_name": "Shadow Dream", "app_version": "0.5.0", "protocol_version": "v11" }` |
| `get_login_info` | 无 | ✅ | ✅ | `{ "user_id", "nickname" }`（mock 默认 `10001` / `mock-user`） |
| `get_supported_actions` | 无 | ✅ | ✅ | 字符串数组：core 动作与后端 `supportedActions` 去重排序 |
| `can_send_image` | 无 | ✅ | ✅ | `{ "yes": true }` |
| `can_send_record` | 无 | ✅ | ✅ | `{ "yes": true }` |
| `get_cookies` | 无 | ✅ | ✅ | `{ "cookies": "" }` |
| `get_csrf_token` | 无 | ✅ | ✅ | `{ "token": 0 }` |
| `get_credentials` | 无 | ✅ | ✅ | `{ "cookies": "", "csrf_token": 0 }` |
| `set_restart` | `delay`（秒，可选，0–300） | ✅ | ✅ | `{}`（`status: "ok"`, `retcode: 0`） |

### set_restart

`set_restart` 在 0.4.0 由 core 统一实现，两个后端语义一致：

- `delay` 为延迟秒数，允许 `0`–`300`，可省略；**默认 0.5 秒**。非数字、负数或大于 300 返回 `100`。
- 立即返回 `{ "status": "ok", "retcode": 0, "data": {} }`，实际重启由异步定时器触发（至少等待 300ms，给响应留出发送时间）。
- 若宿主**没有注册 `onRestart` 钩子**，返回 `1401`（unsupported），不会假装成功。
- 已有一个重启在等待执行时再次调用，返回 `100`（`重启已在进行中，请稍候`）。
- 延迟结束后调用配置的 `onRestart(delay)`：
  - `mock` CLI 宿主：拉起一个同参数的新 mock 运行时子进程后退出当前进程；
  - `QQNT` 插件宿主：`packages/qqnt/src/main.ts` 的 `restartRuntime` 停掉旧 bot / 后端，重新读取最新配置并重建后端与全部传输层（不退出 QQ 进程，也不改变 QQ 登录状态）；
  - 宿主钩子抛错时记录日志，不会崩溃。
- 该调用**不会**等待重启完成；重启期间连接会断开，请由客户端负责重连。
- `RetCode.ASYNC = 1` 与 `status: "async"` 仅为协议兼容保留，当前实现没有动作使用它们。

---

## 消息收发

| 动作 | 参数 | QQNT | mock | 返回/说明 |
| --- | --- | --- | --- | --- |
| `send_private_msg` | `user_id`, `message`, 可选 `auto_escape` | ✅ | ✅ | `{ "message_id": <int> }` |
| `send_group_msg` | `group_id`, `message`, 可选 `auto_escape` | ✅ | ✅ | `{ "message_id": <int> }` |
| `send_msg` | `message_type`（`private`/`group`）、`user_id` 或 `group_id`、`message` | ✅ | ✅ | `{ "message_id": <int> }` |
| `delete_msg` | `message_id` | ✅ | ✅ | `null`；消息不存在返回 `1404`；已撤回消息再次撤回幂等返回 `null`，不重复发撤回通知 |
| `get_msg` | `message_id` | ✅ | ✅ | 单条消息对象；QQNT 的 `com.tencent.multimsg` ARK 消息会归一为 `forward` 段 |
| `get_forward_msg` | `message_id` 或 `forward_id` 或 `id` | 🔶 | ✅ | `{ "messages": [节点…] }`，详见下文合并转发 |

- 发送成功后后端发出 `message_sent` 事件（含合并转发发送成功）。
- 消息段与 CQ 码字符串均可作为 `message` 传入；`auto_escape=true` 时字符串按纯文本处理。
- 合并转发节点内也能携带图片、@ 等消息段（QQNT 侧受消息段支持范围限制）。

### 消息段

| 类型 | 说明 |
| --- | --- |
| `text` | 文本 |
| `face` | QQ 表情（`id`） |
| `image` | 图片（`file` 支持 URL、base64、`file://`、绝对路径；QQNT 支持本地路径或 URL） |
| `record` | 语音 |
| `video` | 视频 |
| `at` | @（`qq`；`all` 表示全体） |
| `reply` | 引用回复（`id`） |
| `poke` | 戳一戳（0.4.0：mock 可发送，QQNT 不支持消息段形式的 poke，见 `send_poke`） |
| `forward` | 合并转发引用段（`id`，由发送接口或接收事件产生） |
| `dice` / `rps` / `share` / `music` / `contact` / `location` / `markdown` | mock 与接收转换支持；发送支持范围因后端而异 |

接收侧：QQNT 旧版 `faceElement`（`faceType=5`）仍会转换为 `poke` 消息段；并额外解析灰条事件（见「通知事件」）。真机合并转发若以 ARK(10) `app="com.tencent.multimsg"` 下发，会归一为 `forward` 段（`data.id` 为内部消息 ID，可传给 `get_forward_msg`）；旧式 `multiForwardMsgElement` 同样映射为 `forward`。分享、音乐、名片、位置、骰子、猜拳、Markdown 等元素按已实现规则映射为对应段或占位文本。

---

## 0.4.0 新增与完善的接口

### 点赞与戳一戳

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `send_like` | `user_id`, `times`（可选） | ✅ 稳定 | ✅ | QQNT 调 `setBuddyProfileLike`，`times` 默认 10、必须 ≥1（否则 `100`），只能赞好友或已缓存成员（解析不到 uid 返回 `1404`），返回 `null`。mock 对好友或同群成员生效，`times` 默认 1、夹紧到 1–10，返回 `null`；非好友/非群成员返回 `1404`。 |
| `send_poke` | `user_id` 或 `group_id`（按会话分派） | ✅（3.2.36+） | ✅ | 两者都传按群聊处理；私聊需 `user_id`。QQNT 3.2.36+ 调用原生 `msgService.sendNudge(contact, targetUin, aioUin)`（已在 3.2.36 真机验证群戳，uin 以十进制字符串传入避免溢出）；成功返回 `{}`，原生回调失败 / 非 0 结果抛 `1500`，私聊 uid 无法解析为 `1404`。旧版无 `sendNudge` 时回退实验性 OIDB `0xed3/1`（缺 ECDH 通道 `1401`、被拒 `1404`、业务错误 `1500`）。mock 返回 `null` 并发出 `notice.notify/poke`（`user_id` 为机器人自己，`target_id` 为被戳者）。 |
| `friend_poke` | `user_id`（可选 `target_id`） | ✅（3.2.36+） | ✅ | 好友戳一戳。QQNT 走原生 `sendNudge({ chatType: 1, peerUid: uid }, targetUin, aioUin=好友 uin)`，需能解析好友 uid（否则 `1404`）；旧版回退与错误码同 `send_poke`。mock 只允许好友（否则 `1404`）。 |
| `group_poke` | `group_id`, `user_id`（也可用 `target_id`） | ✅（3.2.36+） | ✅ | 群戳一戳。QQNT 走原生 `sendNudge({ chatType: 2, peerUid: group_id }, 目标 uin, aioUin=群号)`；需 `group_id` 与 `target_id` 或 `user_id`，错误码同 `send_poke`。mock 要求目标为群成员。 |

- 0.4.0 之前只能通过向消息里放 `poke` 段触发戳一戳；现在 `mock` 同时保留消息段方式，并新增上述动作。
- 参数错误（缺 `user_id`/`group_id`、`times` 不合法等）统一返回 `100`。

### 表情回应与已读

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `set_msg_emoji_like` | `message_id`（必填）, `emoji_id`（QQNT 也接受 `emoji` 别名；mock 仅 `emoji_id`）, `set`（可选，默认 `true`） | ✅ 稳定 | ✅ | QQNT 调 `msgService.setMsgEmojiLikes`：`message_id` 缺失/非法或 `emoji_id` 为空返回 `100`，消息不在缓存返回 `1404`，缺 wrapper 返回 `1401`，业务失败返回 `1500`，成功返回 `{}`。mock 返回 `null`；仅当目标为群消息且首次添加该 `emoji_id` 的回应时发出 `notice.group_msg_emoji_like`（取消回应不发通知）。 |
| `get_emoji_likes` | `message_id`（必填）, `emoji_id`（QQNT 也接受 `emoji` 别名；mock 仅 `emoji_id`）, `count`（可选） | ✅ 稳定 | ✅ | **返回结构不同**：QQNT 返回 `{ "emoji_id", "emoji_likes": [{ "user_id", "nickname" }], "count" }`（`count` 默认 20，夹紧 1–100，依赖 `getMsgEmojiLikesList`；返回的 `count` 为实际查询到的用户数）；mock 返回数组 `[{ "emoji_id", "count" }]`（可用 `emoji_id` 过滤；没有回应或消息不在记录中时返回 `[]`，不校验消息是否存在）。 |
| `mark_msg_as_read` | `message_id`，或 `group_id`，或 `user_id` | ✅ 稳定 | ✅ | QQNT 调 `msgService.setMsgRead`：三者都缺返回 `100`，`message_id` 不在缓存返回 `1404`，缺 wrapper 返回 `1401`，失败返回 `1500`，成功返回 `{}`。mock 记录已读标记并返回 `null`（按 `message_id` 时会校验消息类型与别名匹配）。 |
| `mark_private_msg_as_read` | 同 `mark_msg_as_read` | ✅ 稳定 | ✅ | 别名，行为相同（QQNT 三个别名共用同一实现）。 |
| `mark_group_msg_as_read` | 同 `mark_msg_as_read` | ✅ 稳定 | ✅ | 别名，行为相同。 |

### 合并转发

| 动作 | 参数 | QQNT | mock | 返回 |
| --- | --- | --- | --- | --- |
| `send_forward_msg` | `message_type`（`private`/`group`）或 `group_id`/`user_id`，`messages`（node 数组） | 🔶 | ✅ | QQNT `{ "message_id", "forward_id" }`；mock `{ "message_id" }` |
| `send_group_forward_msg` | `group_id`, `messages` | 🔶 | ✅ | 同上 |
| `send_private_forward_msg` | `user_id`, `messages` | 🔶 | ✅ | 同上 |
| `get_forward_msg` | `message_id` 或 `forward_id` 或 `id` | 🔶 | ✅ | `{ "messages": [节点…] }` |

**节点（node）格式**

```json
{
  "type": "node",
  "data": {
    "user_id": 10001,
    "nickname": "昵称",
    "content": [{ "type": "text", "data": { "text": "hello" } }],
    "time": 1700000000
  }
}
```

- 每个节点需包含非空 `content`（或 `message`）；`content` 可以是字符串（纯文本）或消息段数组；`user_id`、`nickname`、`time` 均可省略（缺省为机器人自身/昵称、当前时间）。
- **QQNT**：先以机器人身份逐个发送节点（`msgService.sendMsg`）取得 `msgId`；成品优先调用 `multiForwardMsgWithComment(msgInfos, 自身, 目标, [], new Map())`（真机与 NapCat 同款），wrapper 没有时退回 `multiForwardMsg`。发送成功返回 `{ "message_id", "forward_id" }` 并发出 `message_sent` 事件，发送事件的 `message` 为 `[{ "type": "forward", "data": { "id": "<forward_id>" } }]`。仅支持自定义节点（`content`/`message` 为文本或消息段数组）；字符串里含 CQ 码、嵌套 `node` 返回 `1401`，引用已有消息或转发的 `id` **不支持**（没有可发送的 `content` 时返回 `100`）。私聊解析不到对方 uid 返回 `1404`；`sendMsg`/`multiForwardMsg*` 不存在返回 `1401`；发送或组装失败、返回结果非 0 返回 `1500`。返回的 `forward_id` 为 QQNT 原始消息 ID 字符串。
- **mock**：节点既可以是自定义节点，也可以通过 `id`/`res_id`/`resid` 引用已发送的合并转发或单个节点（引用 `mock-node-N` 或节点 `message_id` 亦可）；引用找不到返回 `1404`。`send_forward_msg` 未给 `message_type` 时按是否带 `group_id` / `user_id` 自动分派，两者皆无返回 `100`。mock 不返回 `forward_id`。
- **get_forward_msg**：`mock` 从已保存的合并转发/节点中展开，找不到返回 `1404`；`QQNT` 依次尝试 `msgService.getMultiMsg` 向 QQ 拉取、再用本地缓存的 XML 展开，都失败时返回 `1401`（“无法展开该合并转发消息”，缺 `message_id`/`forward_id`/`id` 返回 `100`）。既支持 OneBot `message_id`，也支持 `forward_id` / `forward` 段的 `data.id`。节点结构为 `{ sender: { user_id, nickname }, time, message, raw_message, message_id }`。

### 请求处理

好友请求、加群/邀请请求的查询与审批。两个后端的**默认审批方向与返回结构不同**，请按实际后端编写调用方。

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `set_friend_add_request` | `flag`, `approve`（可选）, `remark`（可选） | ✅ 稳定 | ✅ | **QQNT 缺省视为拒绝**（仅 `true`/`"true"`/`1`/`"1"` 为同意）；**mock 缺省同意**（仅显式 `false` 为拒绝）。`flag` 必填。QQNT 找不到请求返回 `100`；mock 返回 `1404`。QQNT 同意后若给了 `remark` 会顺带设置好友备注（失败只记日志）；mock 同意后把 `remark` 作为好友昵称/备注。成功 QQNT 返回 `{}`，mock 返回 `null` 并发 `notice.friend_add`。 |
| `get_friend_add_request` | 无（QQNT）；`flag`、`user_id`（mock 可选过滤） | ✅ 稳定 | ✅ | QQNT 返回 `{ "requests": [{ "user_id", "nickname", "flag", "comment", "source" }] }`（`flag` 为请求时间戳 `reqTime`）；mock 返回数组 `[{ "flag", "user_id", "comment", "time" }]`。 |
| `set_group_add_request` | `flag`, `approve`（可选）, `reason`（可选）, `sub_type`（可选） | ✅ 稳定 | ✅ | 同上，**QQNT 缺省拒绝、mock 缺省同意**。`flag` 必填（缺省 `100`）。QQNT 先在本地待处理表查找，找不到会向 QQ 查询待处理通知；仍无法定位且未传合法 `group_id` 时返回 `100`（传了 `group_id` 则以 `seq=flag` 直接提交）；缺 `operateSysNotify` 返回 `1401`，提交失败返回 `1500`；成功后返回 `{}` 且**不在本地补发事件**。mock 找不到请求返回 `1404`；`sub_type` 传入时必须是 `add` 或 `invite` 且与待处理请求一致（否则 `100`）；同意 `add` 发 `group_increase(approve)`、同意 `invite` 发 `group_increase(invite)`（`operator_id` 为机器人），拒绝不发通知；被拒绝的 `add` 请求进入“已忽略请求”列表，被拒绝的 `invite` 不进入；返回 `null`。`reason` 在 mock 中只接收不产生事件。 |
| `get_group_add_request` | `group_id`（QQNT 可选过滤）；`flag`/`user_id`/`group_id`/`sub_type`（mock 可选过滤） | ✅ 稳定 | ✅ | QQNT 返回 `{ "requests": [{ "request_id", "group_id", "group_name", "user_id", "nickname", "flag", "sub_type", "comment" }] }`（仅待处理请求）；mock 返回数组 `[{ "flag", "sub_type", "group_id", "user_id", "comment", "time" }]`。 |
| `get_group_ignore_add_request` | QQNT：无；mock：`count`（可选，默认 50）、`group_id`（可选过滤） | ✅ 稳定 | ✅ | QQNT 调 `getSingleScreenNotifies(true)`，返回 `{ "requests": [...] }`（结构同 `get_group_add_request` 的请求项）；缺方法或调用失败时返回 `{ "requests": [] }`（不抛错）。mock 返回**数组**（不是对象）`GroupSystemMessage[]`：`{ request_id, invitor_uin, invitor_nick, group_id, message, group_name, checked: true, actor: <机器人>, requester_nick }`，来自被拒绝的加群请求（`add`），`count` 默认 50，可按 `group_id` 过滤。 |
| `get_group_system_msg` | `count`（可选；mock 生效，QQNT 忽略） | 🔶 | ✅ | QQNT 返回 `{ "invitation_list": [], "invited_requests": [{ request_id, invitor_uin, invitor_nick, group_id, group_name, checked: false }], "join_requests": [{ request_id, invitor_uin, invitor_nick, group_id, group_name, checked: false, actor: 0 }] }`，仅汇总当前进程收到的待处理群通知（不向 QQ 拉全量，`count` 不生效）。mock 返回 `{ "invited_requests": GroupSystemMessage[], "InvitedRequest": GroupSystemMessage[], "join_requests": GroupSystemMessage[] }`：`invited_requests` 是待处理的邀请数组，`InvitedRequest` 是同一内容的兼容别名字段，`join_requests` 含待处理的 `add` 请求与被拒绝后 `checked: true` 的项；`count` 默认 50。项结构：`{ request_id, invitor_uin, invitor_nick, group_id, message, group_name, checked, actor, requester_nick }`。 |

- 请求事件来源见「请求事件」。`flag` 请始终使用最近一次事件或查询返回的值，不要自行构造。
- QQNT 的请求在 `onBuddyReqChange` / `onGroupNotifiesUpdated` / `onGroupSingleScreenNotifies` 等 listener 触发时进入待处理表并发出 `request.*` 事件。

### 群管理与群资料

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `set_group_name` | `group_id`, `group_name` | ✅ 稳定 | ✅ | QQNT 调 `groupService.modifyGroupName?.(String(groupId), name, false)`，成功后返回 `null`；不本地改群缓存、不发通知，依赖 QQ 回推的灰条与后续查询（`modifyGroupName` 缺失时调用结果为空，同样返回 `null`，不会返回 `1401`）。mock 成功后更新群名并发出 `notice.notify/group_name`（`sub_type: "group_name"`, `group_id`, `user_id`/`op_id` 为机器人自己, `name_new`），返回 `null`。 |
| `set_group_special_title` | `group_id`, `user_id`, `special_title`（可空串以清除） | 🔶 尽力而为 | ✅ | QQNT 走实验性 OIDB `0x8fc/2`，要求目标为已知群成员（否则 `1404`）；缺 OIDB/ECDH 通道返回 `1401`，调用被运行时拒绝返回 `1404`，OIDB 错误码返回 `1500`，成功返回 `{}`。mock 更新头衔并发出 `notice.notify/title`（`group_id`, `user_id` 为目标成员, `title`；清空时也发 `title: ""`），校验失败/非成员不发通知；返回 `null`。 |
| `set_group_anonymous` | `group_id`, `enable`（布尔或 `"true"`/`1`） | 🔶 尽力而为 | ✅ | QQNT 调 `msgService.switchAnonymousChat(groupId, enable)`（wrapper 原生，**未在真机验证**）；缺方法返回 `1401`，调用抛错返回 `1404`，业务结果非 0 返回 `1500`，成功返回 `{}`。mock 写内存状态（`enable` 必须是布尔值，否则 `100`），返回 `null`。 |
| `set_group_anonymous_ban` | `group_id`, `anonymous_flag`（或 `anonymous`，字符串/数字/`{ flag }`）, `duration`（可选，默认 1800 秒） | ❌ 不支持（`1401`） | ✅ | QQNT 没有可用的匿名成员标识/禁言通道，固定返回 `1401`，且**不在** `get_supported_actions` 中。mock 完整模拟：`group_id` 必填；`anonymous_flag` 为空返回 `100`；`duration` 缺省/空为 1800，其它必须是合法非负整数（否则 `100`）；`duration > 0` 记录禁言并发出 `notice.group_ban`（`sub_type: "ban"`, `user_id: 0`, `operator_id` 为机器人, `duration`），`duration = 0` 解除并发出 `lift_ban`（`duration: 0`）；返回 `null`。 |
| `set_group_portrait` | `group_id`, `file`（图片 URL / base64 / 本地路径） | ✅ 稳定 | ✅ | QQNT 下载并校验图片（GIF/JPG/PNG/WEBP，否则 `100`），调 `groupService.setHeader`，缺方法 `1401`，QQ 返回错误码时 `1500`（`1004022` 提示格式或权限问题），成功返回 `{}`。mock 要求 `file` 为非空字符串并将群头像引用记为该值（不做图片解码/下载），返回 `{ "result": 0, "errMsg": "" }`。 |
| `set_group_remark` | `group_id`, `remark` | ✅ 稳定 | ✅ | QQNT 调 `modifyGroupRemark`，返回 `{}`，备注从群资料 `group.remarkName` 映射到 `group_remark`；mock 更新备注后返回 `null`。设置结果可在 `get_group_list`/`get_group_info` 返回的 `group_remark` 字段中观察（不是 `group_memo`）。 |
| `set_friend_remark` | `user_id`, `remark` | ✅ 稳定 | ✅ | QQNT 要求可解析为好友/已缓存用户（否则 `1404`），调 `setBuddyRemark` 后刷新好友列表，`get_friend_list` 的 `remark` 随之更新，返回 `{}`；mock 要求用户存在，更新好友备注后返回 `null`。 |
| `get_group_at_all_remain` | `group_id` | 🔶 尽力而为 | ✅ | QQNT 调 `groupService.getGroupRemainAtTimes`；缺失方法返回 `1401`；若响应缺 `canAtAll` 字段（或结果为空）则回退静态值 `{ can_at_all: true, remain_at_all_count_for_group: 10, remain_at_all_count_for_uin: 10 }`，否则返回真实值；调用异常/业务失败返回 `1500`。mock 固定返回上述静态值。 |

其他群管理动作（0.4.0 之前已支持，行为保持不变）：

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `set_group_kick` | `group_id`, `user_id`, 可选 `reject_add_request` | ✅ | ✅ | 踢出成员；mock 发 `group_decrease(kick)`，`reject_add_request` 会写入拒绝列表 |
| `set_group_ban` | `group_id`, `user_id`, `duration`（秒，默认 1800） | ✅ | ✅ | 禁言/解除；mock 发 `group_ban` |
| `set_group_whole_ban` | `group_id`, `enable` | ✅ | ✅ | 全员禁言；mock 发 `group_ban`（`user_id: 0`） |
| `set_group_admin` | `group_id`, `user_id`, `enable` | ✅ | ✅ | 设置/取消管理员；mock 发 `group_admin` |
| `set_group_card` | `group_id`, `user_id`, `card` | ✅ | ✅ | 修改群名片；mock 发 `group_card` |
| `set_group_leave` | `group_id`, 可选 `is_dismiss` | ✅ | ✅ | 退群/解散；mock 发 `group_decrease` |

### 群文件

全部群文件动作在 `mock` 中为完整内存模拟；QQNT 侧基于 `richMediaService.getGroupFileList` / `onGroupFileInfoUpdate`、`uploadGroupFile`、`deleteGroupFile`、`createGroupFileFolder`、`deleteGroupFolder`、OIDB `0x6d6/2` 等实现，部分能力受 QQNT 版本影响。

| 动作 | 参数 | QQNT | mock | 返回/说明 |
| --- | --- | --- | --- | --- |
| `get_group_file_system_info` | `group_id`（QQNT 实际忽略、不校验；mock 必填） | 🔶 | ✅ | QQNT 不接收参数，由 `onGroupFileInfoUpdate` 回调中的 `groupSpaceResult`/`spaceResult` 累计已用/总容量：`{ file_count: -1, limit_count: 10000, used_space, total_space }`；未收到过回调时 `used_space`/`total_space` 为 0，**不会主动向 QQ 查询**，`file_count` 恒为 -1。mock 要求 `group_id`（群不存在 `1404`），返回实时统计 `{ file_count, limit_count: 10000, used_space, total_space: 10737418240 }`（10 GiB）。 |
| `get_group_root_files` | `group_id` | 🔶 | ✅ | QQNT 调 `getGroupFileList` 并等待 `onGroupFileInfoUpdate` 回调（最多 4 秒），超时或调用失败返回空 `{ "files": [], "folders": [] }`；缺方法返回 `1401`。mock 返回根目录文件与文件夹（群不存在 `1404`）。 |
| `get_group_files_by_folder` | `group_id`, `folder_id`（mock 可省略，QQNT 必填） | 🔶 | ✅ | QQNT 同 `get_group_root_files`；`folder_id` 为空返回 `100`，未知目录或回调超时返回空列表。mock 中省略 `folder_id` 或传 `/` 返回根目录；未知目录同样返回空列表（**不返回 `1404`**）。 |
| `get_group_file_url` | `group_id`, `file_id`, 可选 `busid` | 🔶 | ✅ | QQNT 走 OIDB `0x6d6/2` 获取下载链接：缺通道 `1401`、调用被拒 `1404`、OIDB 错误码或下载链接 `retCode != 0` 为 `1500`、响应无法解析为 `1401`；成功返回 `{ "url": "https://<host>/ftn_handler/<hex>/?fname=<fileUUID>" }`。mock 返回 `{ "url": "mock://group-file/<file_id>" }`，文件不存在返回 `1404`。 |
| `upload_group_file` | `group_id`, `file`（URL / 本地路径 / base64）, `name`（mock 必填；QQNT 有缺省回退）, 可选 `folder`/`folder_id` | 🔶 | ✅ | QQNT 调 `uploadGroupFile`（wrapper 不存在或抛出非 ActionError 时回退为发送一条群文件消息）；成功返回 `{ "file_id": "…" }`，回退发送时 `file_id` 为空串；`group_id` 或 `file` 缺失返回 `100`。mock 要求 `group_id`/`file`/`name`（否则 `100`），`folder`/`folder_id` 省略或 `/` 为根目录，否则按该 id 自动创建（或用 `folder_name` 命名）文件夹并放入；成功返回 `null` 并发出 `notice.group_upload`，文件保留 7 天（`dead_time`）。 |
| `delete_group_file` | `group_id`, `file_id`, 可选 `busid` | 🔶 | ✅ | QQNT 调 `deleteGroupFile`：缺方法 `1401`，业务失败 `1500`，成功返回 `{}`；mock 删除成功返回 `null`，不存在返回 `1404`。 |
| `create_group_file_folder` | `group_id`, `name` | 🔶 | ✅ | QQNT 返回 `{ "folder_id": "…" }`（`name` 为空 `100`、缺方法 `1401`、业务失败 `1500`）。mock 返回 `{ "result": { "result": 0, "errMsg": "" }, "groupItem": [{ "folder_id", "folder_name", "create_time", "creator", "creator_name", "total_file_count" }] }`，同名文件夹返回 `100`。 |
| `delete_group_folder` | `group_id`, `folder_id`（mock 也接受 `folder`） | 🔶 | ✅ | QQNT 调 `deleteGroupFolder`（`folder_id` 为空 `100`、缺方法 `1401`、业务失败 `1500`），返回 `{}`；mock 目录不存在返回 `1404`，目录内文件一并删除，返回 `{ "retCode": 0, "retMsg": "", "clientWording": "" }`。 |

- QQNT 侧文件的 `file_id` 优先取 wrapper 提供的 `fileId`，缺失时使用 `sd:` 前缀的 base64url 编码引用；`delete_group_file`/`get_group_file_url` 可原样传回返回过的 `file_id`。mock 侧 `file_id` 形如 `mock-file-N`。
- 群文件列表项字段：`{ group_id, file_id, file_name, busid, file_size, upload_time, dead_time, modify_time, download_times, uploader, uploader_name }`；文件夹项字段：`{ group_id, folder_id, folder, folder_name, busid, create_time, creator, creator_name, total_file_count, modify_time, modifier, modifier_name }`。

### 媒体获取与缓存

| 动作 | 参数 | QQNT | mock | 返回/说明 |
| --- | --- | --- | --- | --- |
| `get_image` | `file`（也可用 `file_id`） | ✅ 稳定（受缓存限制） | ✅ | QQNT 仅能解析本地路径或当前进程已缓存消息中的图片；匹配 `sourcePath`/`filePath`/`fileUuid`/`fileName`/`originImageUrl`/`md5HexStr` 或调用 `downloadMedia`，`file` 为空返回 `100`，找不到返回 `1404`；返回 `{ "file": "", "file_name", "file_size": <字节数>, "base64" }`。mock 优先命中已索引的图片段、其次 HTTP(S) URL 或已存在的本地绝对路径，返回 `{ "file", "url"?, "file_size"?, "file_name"? }`（`file_size` 若存在则为字符串）。 |
| `get_record` | `file`（也可用 `file_id`）, 可选 `out_format` | 🔶 尽力而为 | ✅ | QQNT 同样只从本地路径或缓存消息取语音，**不支持转码**：请求的 `out_format` 与原文件扩展名不一致时返回 `1401`；返回与 `get_image` 相同结构（`file` 为空串、`base64` 为原始字节），`file` 为空 `100`、找不到 `1404`。mock 不做真实转码：`out_format` 默认 `mp3`（支持 `mp3`/`wav`/`amr`/`silk`/`ogg`/`wma`/`m4a`/`spx`/`flac`，非法值返回 `100`），返回 `{ "file": "<源引用>.<格式>", "url": 同 file, "base64": base64("mock-record:<源引用>#<格式>") }`；源找不到返回 `1404`。 |
| `clean_cache` | 无 | 🔶 尽力而为 | ✅ | QQNT 删除系统临时目录下 `shadowdream-media` 中的文件；若设置了环境变量 `QQ_DATA_ROOT`，还会清理其下 `nt_qq/nt_data` 或 `nt_data` 的 `Pic`/`Ptt`/`Video`/`File`/`log` 目录中的文件（只删文件，占用中的跳过，目录缺失忽略），返回 `null`。mock 清空消息缓存、媒体索引、合并转发缓存与临时状态（保留群、成员、好友等基础数据），返回 `null`。 |

### 精华消息与账号资料（mock 扩展）

以下 5 个动作**仅 `mock` 实现**，QQNT 调用返回 `1401`：

| 动作 | 参数 | mock 行为与返回 |
| --- | --- | --- |
| `set_essence_msg` | `message_id` | 将消息设为精华，消息不存在返回 `1404`；重复设置返回成功；发出 `notice.essence`（`sub_type: "add"`, `group_id`, `user_id`/`sender_id` 为原发送者, `operator_id` 为机器人, `message_id`）；返回 `{ "result": 0, "errMsg": "" }`。 |
| `delete_essence_msg` | `message_id`（也接受 `group_id` + `msg_seq`/`msg_random`） | 移除精华，非精华或不存在返回 `1404`；发出 `notice.essence`（`sub_type: "delete"`）；返回 `{ "result": 0, "errMsg": "" }`。 |
| `get_essence_msg_list` | `group_id` | 返回数组 `[{ "msg_seq", "msg_random", "sender_id", "sender_nick", "operator_id", "operator_nick", "message_id", "operator_time", "content" }]`；群不存在返回 `1404`。 |
| `set_qq_profile` | `nickname`（必填）, 可选 `personal_note`（字符串）、`sex`（`0`/`1`/`2`） | 更新机器人资料并把各群内机器人成员的昵称同步为新昵称；`nickname` 缺失/为空返回 `100`，`personal_note` 非字符串或 `sex` 非 `0`/`1`/`2` 返回 `100`；返回 `{ "result": 0, "errMsg": "" }`。 |
| `set_qq_avatar` | `file`（URL / base64 / 本地路径） | 更新机器人头像，返回 `null`；`file` 缺失返回 `100`。 |

> QQNT 的真实精华消息能力需要 `qun.qq.com` HTTP 接口与 cookie（当前未接入），因此未在 QQNT 支持列表中。

### 扩展查询

| 动作 | 参数 | QQNT | mock | 返回/说明 |
| --- | --- | --- | --- | --- |
| `get_group_honor_info` | `group_id`, `type`（可选，默认 `all`；`all`/`talkative`/`performer`/`legend`/`emotion`） | 🔶 占位 | ✅ | QQNT 不请求 `qun.qq.com`，只做参数校验（`group_id` 必填）后返回固定空占位 `{ "group_id", "talkative_list": [], "performer_list": [], "legend_list": [], "emotion_list": [] }`（**没有** `current_talkative`、`strong_newbie_list` 字段）——**不是真实荣誉数据**。mock 依据群成员累计发言数给出 `current_talkative`（有人发言时）与按发言数降序的 `talkative_list`（`description` 为 `今日发言 N 条`），其余三个列表为空；`type` 非法返回 `100`，群不存在 `1404`。 |
| `get_online_clients` | 无 | 🔶 占位 | ✅ | QQNT 返回运行时缓存的在线设备列表 `{ "clients": [...] }`（来自 `onLineDev` 缓存，默认 `[]`，**不主动查询**）；mock 固定返回 `{ "clients": [{ "app_id": 1001, "device_name": "Shadow Dream", "device_kind": "Desktop" }] }`。 |
| `get_unidirectional_friend_list` | 无 | 🔶 占位 | ✅ | 两端当前都返回 `[]`：QQNT 未实现对应 OIDB 查询，mock 为固定空列表；**不是**“mock 完整模拟”。 |
| `get_guild_service_profile` | 无 | ✅ | ✅ | 频道扩展资料占位，返回 `{}`。 |
| `get_guild_list` | 无 | ✅ | ✅ | 频道列表占位，返回 `[]`。 |

### 既有查询接口（保留）

| 动作 | 参数 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `get_friend_list` | 无 | ✅ | ✅ | 好友列表 `[{ user_id, nickname, remark, … }]`；QQNT 首次按需从运行时加载（带短缓存） |
| `get_group_list` | 无 | ✅ | ✅ | 群列表；QQNT 首次按需加载（带短缓存）。群对象字段：`group_id`、`group_name`、`member_count`、`max_member_count`、`owner_id`、`group_remark`（NapCat 扩展字段；mock 由 `set_group_remark` 写入，QQNT 取 `group.remarkName`；没有 `group_memo` 字段） |
| `get_group_info` | `group_id`, 可选 `no_cache` | ✅ | ✅ | 群资料，字段同 `get_group_list` 的群对象（含 `group_remark`） |
| `get_group_member_info` | `group_id`, `user_id`, 可选 `no_cache` | ✅ | ✅ | 群成员资料 |
| `get_group_member_list` | `group_id`, 可选 `no_cache` | ✅ | ✅ | 群成员列表 |
| `get_stranger_info` | `user_id`, 可选 `no_cache` | ✅ | ✅ | 陌生人资料（QQNT 依赖运行时可得数据） |
| `get_friend_msg_history` | `user_id`, 可选 `message_seq`/`count`/`reverse_order` | ✅ | ✅ | 好友历史消息（QQNT 依赖运行时缓存/接口） |
| `get_group_msg_history` | `group_id`, 可选 `message_seq`/`count`/`reverse_order` | ✅ | ✅ | 群历史消息 |

---

## 事件

事件为 OneBot 11 标准结构：`time`、`self_id`、`post_type` 及各类型字段。`mock` 与 `QQNT` 的事件来源不同，支持的事件集合也不同。

### 消息事件

| post_type | 触发 | QQNT | mock |
| --- | --- | --- | --- |
| `message`（`message_type: private` / `group`） | 收到好友/群消息；`sub_type` 为 `friend`/`group`/`normal` 等 | ✅ 来自消息 listener，经元素转换（含 poke 段、合并转发等） | ✅ 完整模拟（文字、图片、@、回复、戳一戳、合并转发等） |
| `message_sent` | 机器人成功发出消息（含合并转发） | ✅ | ✅ |

### 通知事件

`notice_type` 与 `sub_type` 如下。同一事件在两个后端的字段或触发条件可能不同，已在「说明」中标明。

| notice_type / sub_type | 关键字段 | QQNT | mock | 说明 |
| --- | --- | --- | --- | --- |
| `notify` / `poke` | `user_id`（发起者）, `target_id`, `group_id`? | 🔶 | ✅ | **QQNT**：解析群/私聊灰条 JSON（`busiId=1061`，`items[0]` 为发起者、`items[1]` 为被戳者）；仅当被戳者是机器人自己且发起者不是自己时发出，群聊带 `group_id`，私聊带 `sender_id`；有原始 items 时附 `raw_info`；另有 XML 模板兜底（`uin_str1`/`uin_str2`，未在真机验证）。旧版 `faceElement(faceType=5)` 仍会作为消息中的 `poke` 段出现。**mock**：`send_poke`/`friend_poke`/`group_poke` 或 poke 消息段触发；`user_id` 为机器人自己、`target_id` 为被戳者。 |
| `notify` / `title` | `group_id`, `user_id`, `title` | 🔶 | ✅ | **QQNT**：群灰条 JSON 中 `items[last].txt === "头衔"` 时解析（`user_id` 为被设置头衔的成员，`items[3].txt` 为头衔）；不保证所有 QQNT 版本都会推送灰条。**mock**：`set_group_special_title` 成功后同步发出；清空头衔时 `title` 为空串。 |
| `notify` / `group_name` | `group_id`, `user_id`, `op_id`, `name_new` | 🔶 | ✅ | **QQNT**：群灰条 GROUP `type=5` 时解析。**mock**：`set_group_name` 成功后同步发出。 |
| `notify` / `gray_tip` | `group_id`?, `user_id`, `message_id`, `busi_id`, `content`, `raw_info` | 🔶 | ✅ | 未被上面规则识别的群聊 JSON 灰条（带真实 `senderUin`）：QQNT 发出并携带 `raw_info: { msgSeq, msgTime, msgId, json }`；`message_id` 取 `items[0].jp` 中 `msgSeq`/`msgId`（解析不到为 0）。mock 通过 `simulate` 或灰条原样注入。 |
| `group_ban` | `sub_type`: `ban`/`lift_ban`, `group_id`, `user_id`, `operator_id`, `duration` | 🔶 | ✅ | **QQNT**：群灰条 GROUP `type=8`（shutUp）解析；全员禁言时 `user_id=0`，`duration>0` 时记为 `-1`（`sub_type` 仍为 `ban`）。**mock**：`set_group_ban`/`set_group_whole_ban`/`set_group_anonymous_ban` 触发。 |
| `group_increase` | `sub_type`: `approve`/`invite`, `group_id`, `user_id`, `operator_id` | 🔶 | ✅ | **QQNT**：仅当群灰条 GROUP `type=1`（KMEMBERADD）且入群成员是机器人自己时发出（`sub_type: "approve"`）；其他人入群或邀请成员入群**不发射**。**mock**：审批通过（`approve`）或邀请通过（`invite`）时发出。 |
| `group_upload` | `group_id`, `user_id`, `file: { id, name, size, busid }` | 🔶 | ✅ | **QQNT**：收到带 `fileElement` 的群消息时发出（从元素解析 id/name/size/busid）。**mock**：`upload_group_file` 成功后同步发出。 |
| `group_card` | `group_id`, `user_id`, `card_new`, `card_old` | 🔶 | ✅ | **QQNT** 为启发式：群消息的 `sendMemberName` 非空且与已缓存成员 `cardName` 不同时发出并更新缓存；成员尚未缓存时不发。**mock**：`set_group_card` 或 `simulate` 触发。 |
| `group_msg_emoji_like` | `group_id`, `user_id`, `message_id`, `likes: [{ emoji_id, count }]`, `is_add`, `message_seq`? | 🔶 | ✅ | **QQNT**：解析灰条 XML 模板 `templId=10382`（含 `qq jp`、`url msgseq`、`face id`），且目标消息在本地缓存中才发出；`is_add` 恒为 `true`。目标未缓存时不发。**mock**：`set_msg_emoji_like` 首次添加回应时发出。 |
| `essence` | `sub_type`: `add`/`delete`, `group_id`, `user_id`, `sender_id`, `operator_id`, `message_id` | 🔶 仅 add | ✅ | **QQNT**：灰条 JSON `busiId=2401`，从 `items[0].jp` 的 URL 取 `msgSeq`/`groupCode`，再按本地缓存找目标消息；`sub_type` 恒为 `"add"`（**无法区分取消精华**）；`operator_id` 暂同发送者；目标消息不在缓存时 `message_id=0`。**mock**：`set_essence_msg`/`delete_essence_msg` 发出 add/delete。 |
| `group_recall` / `friend_recall` | `group_id`/`user_id`, `operator_id`, `message_id` | ✅ | ✅ | 撤回通知；QQNT 来自运行时撤回事件或系统提示解析 |
| `group_admin` | `sub_type`: `set`/`unset`, `group_id`, `user_id` | ❌ | ✅ | QQNT 未接入（无可靠推送源）；mock 由 `set_group_admin` 或 `simulate` 触发 |
| `group_decrease` | `sub_type`: `leave`/`kick`/`kick_me`/`disband`, `group_id`, `operator_id`, `user_id` | ❌ | ✅ | QQNT 未接入；mock 由踢人/退群/解散或 `simulate` 触发 |
| `notify` / `lucky_king` | `group_id`, `user_id`, `target_id` | ❌ | ✅ | QQNT 未接入；mock 仅 `simulate` |
| `notify` / `honor` | `group_id`, `user_id`, `honor_type` | ❌ | ✅ | QQNT 未接入；mock 仅 `simulate` |
| `offline_file` | `user_id`, `file: { id, name, size, url }` | ❌ | ✅ | QQNT 未接入；mock 仅 `simulate` |
| `client_status` | `client: { app_id, device_name, device_kind }`, `online` | ❌ | ✅ | QQNT 未接入；mock 仅 `simulate` |
| `friend_add` | `user_id` | 🔶 | ✅ | **QQNT**：私聊灰条 JSON `busiId=19324` 解析。**mock**：同意好友请求后发出。 |

> 接收能力小结（0.4.0）：
> - **QQNT 实际发射**：`message`、`message_sent`、`group_recall`、`friend_recall`、`request.friend`、`request.group`、`notify/poke`、`notify/title`、`notify/group_name`、`notify/gray_tip`、`group_ban`、`group_increase`（仅机器人自己入群）、`group_upload`、`group_card`（启发式）、`group_msg_emoji_like`（目标已缓存）、`essence`（仅 add）、`friend_add`、`meta_event`。
> - **QQNT 不发射 / 未接入**：`group_admin`、`group_decrease`、`group_increase` 的其他成员入群/邀请、`notify/lucky_king`、`notify/honor`、`offline_file`、`client_status`、`essence` 的 `delete` 子类型、`notify/poke` 的 XML 模板兜底（仅尝试解析，未真机验证）、`group_msg_emoji_like` 在目标消息未缓存时。
> - **mock** 对表中全部事件类型均可通过动作或 `simulate` 触发/注入；`simulate` 仅 mock 提供。

### 请求事件

| request_type | 字段 | QQNT | mock |
| --- | --- | --- | --- |
| `friend` | `user_id`, `comment`, `flag` | ✅ 来自 `onBuddyReqChange` / `onFriendRequest` 或 `getBuddyReq` 查询；`flag` 为 `reqTime` 字符串 | ✅ 由 `simulate` 注入；`flag` 为 mock 生成的字符串 |
| `group` | `sub_type`: `add`/`invite`, `group_id`, `user_id`, `comment`, `flag` | ✅ 来自 `onGroupNotifiesUpdated` / `onGroupSingleScreenNotifies`；`flag` 为通知 `seq` | ✅ 由 `simulate` 注入 |

### 元事件

| meta_event_type | 字段 | QQNT | mock |
| --- | --- | --- | --- |
| `lifecycle` | `sub_type: "connect"` | ✅ 连接建立后 | ✅ 连接建立后 |
| `heartbeat` | `interval`, `status`, `time` | ✅ 按心跳间隔 | ✅ 按心跳间隔 |

---

## mock 事件注入（simulate）

`mock` 后端额外提供 `POST /webui/api/simulate`（需 WebUI 登录态），用于在本地触发任意事件以调试下游。请求体基本沿用 OneBot 事件字段，`post_type` 决定走消息 / 通知 / 请求注入：

```json
{ "post_type": "message", "message_type": "group", "group_id": 90001, "user_id": 20001, "message": "hello" }
```

常用通知注入示例（字段中的 `id` 会自动生成，可省略）：

```json
{ "post_type": "notice", "notice_type": "notify", "sub_type": "poke", "group_id": 90001, "user_id": 20001, "target_id": 10001 }
{ "post_type": "notice", "notice_type": "notify", "sub_type": "title", "group_id": 90001, "user_id": 20001, "title": "群头衔" }
{ "post_type": "notice", "notice_type": "notify", "sub_type": "group_name", "group_id": 90001, "user_id": 10001, "name_new": "新群名" }
{ "post_type": "notice", "notice_type": "notify", "sub_type": "gray_tip", "group_id": 90001, "user_id": 20001, "content": "灰条内容" }
{ "post_type": "notice", "notice_type": "essence", "sub_type": "add", "group_id": 90001, "message_id": 12345 }
{ "post_type": "request", "request_type": "friend", "user_id": 20001, "comment": "你好" }
{ "post_type": "request", "request_type": "group", "sub_type": "add", "group_id": 90001, "user_id": 20001, "comment": "想加群" }
```

`simulate` 返回被注入并广播的事件对象（含补全后的 `time`、`self_id`、`flag`/`message_id` 等）；注入请求后可用 `get_friend_add_request` / `get_group_add_request` 查到，并用 `set_*_add_request` 审批。`simulate` 仅在 `mock` 后端可用，QQNT 无此接口。

---

## 返回码

| retcode | 含义 |
| --- | --- |
| `0` | 成功 |
| `1` | 异步已受理（OneBot 保留值；当前实现未使用，`set_restart` 也返回 `0`） |
| `100` | 参数错误或请求非法（缺字段、字段类型/取值非法、QQNT 审批无法定位 `flag`、mock 的 `sub_type` 与请求不一致、`set_restart` 已在进行中等） |
| `102` | 没有权限（保留） |
| `103` | 未登录 / 无会话（保留） |
| `104` | 凭证无效（保留） |
| `1401` | 不支持的动作、消息段或操作（QQNT 未实现/不在 `supportedActions`、缺少 wrapper 或 OIDB/ECDH 通道、未注册 `onRestart`、`get_forward_msg` 无法展开、`get_record` 要求转码、合并转发节点含 CQ 码或嵌套 `node` 等） |
| `1404` | 资源不存在或不可用（目标消息/成员/请求/文件找不到、`get_image`/`get_record` 无法解析媒体、QQNT 的 `send_poke`/`friend_poke` 无法解析目标 uid、`set_group_special_title`/`set_group_anonymous`/`get_group_file_url` 等调用被运行时拒绝等） |
| `1500` | 后端内部错误或 QQ 返回业务错误（QQNT 发送/撤回/上传/合并转发失败、`assertResult` 非 0、OIDB 错误码等） |

说明：QQNT 的 🔶/实验性动作不会把失败伪装成成功，但错误码按原因区分：缺少 wrapper/通道 → `1401`（`unsupported`）；调用被运行时拒绝（如 OIDB 请求被拒）→ `1404`；QQ 返回业务错误码或响应异常 → `1500`；部分查询在数据未就绪时返回空占位或静态回退值（如群荣誉空列表、在线设备空列表、单向好友 `[]`、群文件列表超时为空、`get_group_at_all_remain` 回退静态值）。各动作的具体行为以其表格说明为准。

---

## CQ 码

`message` 为字符串时按 CQ 码解析，支持 `[CQ:at,qq=…]`、`[CQ:image,file=…]`、`[CQ:face,id=…]`、`[CQ:reply,id=…]`、`[CQ:poke,qq=…]` 等常见类型；不认识的 CQ 码按文本保留。发送时优先使用消息段数组，尤其是合并转发节点内部（QQNT 不支持含 CQ 码的节点字符串）。

## HTTP 接口

- `POST /`：JSON 请求体 `{ "action": "send_msg", "params": { … }, "echo": "任意值" }`。
- `GET /?action=…&user_id=…&message=…`：参数作为 query 字符串传入（数组/对象需 JSON 字符串）。
- 鉴权：配置了 `access_token` 时需携带 `Authorization: Bearer <token>` 或 `?access_token=<token>`。

## WebSocket

- 正向 WebSocket（`/ws` 或按配置路径）：发送动作请求 JSON（同上），接收动作响应与事件推送；`echo` 用于关联请求与响应。
- 鉴权失败会关闭连接（close code 见部署配置）。

---

*本文档随 0.5.0 定稿；若发现与源码不一致，以 `packages/*/src/backend.ts` 的实际 `case` 分支实现为准。*
