# Shadow Dream 是什么

Shadow Dream（中文名 **影梦**）是一个把 QQ 消息翻译成 **OneBot 11** 的运行时。

它由三部分组成：

| 部分 | 作用 |
|---|---|
| `@shadowdream/core` | OneBot 11 消息模型、HTTP / WS / HTTP POST、WebUI |
| `@shadowdream/mock` | 不依赖 QQ 的模拟后端，用来开发、联调和跑测试 |
| `@shadowdream/qqnt` | LiteLoaderQQNT 插件，在 QQ 主进程里复用真实登录态 |

## 和 NapCat / SnowLuma 的区别

Shadow Dream 不复用它们的 native hook，也不修改 `wrapper.node`：

- 进入 QQ 进程交给 LiteLoaderQQNT；
- 登录交给 QQ 自己的 `NodeIKernelLoginService`；
- Shadow Dream 只调用 wrapper 暴露的 JS API，监听消息、调用发送接口。

这样 QQ 更新时，失败点通常是可读的 JS 异常或插件日志，而不是没有符号的 native crash。

## 现在能做什么

- 文本、表情、@、回复、图片、语音、视频、文件、群管理；
- 0.4 补齐：点赞 `send_like`、表情回应、已读标记、戳一戳、合并转发、群文件、图片 / 语音获取、好友 / 群请求处理、`set_restart` / `clean_cache` 等；
- 收到拍一拍、群头衔、群名变更、戳一戳等通知，以及好友 / 群请求事件（QQNT 按实现降级，mock 做内存状态模拟，个别查询为占位或部分数据）；
- 私聊 / 群聊消息收发；
- HTTP API、正向 WS、反向 WS、HTTP POST；
- 生命周期、心跳、CQ 码；
- WebUI 扫码 / 密码 / 一键登录，登录过 QQ 后自动恢复账号；
- 配置自动重载；
- Linux Xvfb 无头运行；
- Linux / Windows 一键启动；
- WebUI / CLI 检查更新、下载安装并自动重启；
- 安装时可选择自动安装 QQ、LiteLoaderQQNT、Xvfb。

图片支持 PNG / JPEG / GIF / WebP / BMP，语音支持 SILK / WAV / MP3（自动转 SILK），视频支持 MP4 / MOV，文件不限类型；来源可以是本地路径、`file://`、`http(s)://` 或 `base64://`。

QQNT 侧对稳定 wrapper 直接实现新动作；戳一戳、群头衔、群文件 URL、匿名聊天等实验性 / 尽力而为能力缺通道返回 `1401`、被运行时拒绝返回 `1404`、QQ 业务错误或调用异常返回 `1500`。群荣誉、在线设备、单向好友在数据未就绪时返回空占位 / 缓存 / 静态回退，不会报 `1404`；仅 mock 实现的 6 个动作（`set_group_anonymous_ban`、精华消息、账号资料修改）在 QQNT 固定返回 `1401`。mock 对新增动作做内存状态模拟，但在线设备固定一台、单向好友恒为空、群荣誉只按当日发言生成 `current_talkative` / `talkative_list`，并非全部真实数据。

## 下一步

- [安装 Shadow Dream](/guide/install)
- [启动并打开 WebUI](/guide/start)
- [遇到问题](/guide/troubleshooting)
- [更新日志](https://github.com/derammeng/Shadow-Dream/blob/main/CHANGELOG.md)
