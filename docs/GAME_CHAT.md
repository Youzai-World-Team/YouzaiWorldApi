# 游戏聊天归档

YouzaiWorldCore 服务端将服内聊天同步到独立的游戏记录表。后台「聊天区 → 游戏聊天记录」支持全部、玩家聊天、私信、游戏事件、模组通知筛选，以及搜索、玩家／服务器／时间条件、分页、自动刷新和复制。

## 权限与可见性

后台账户需要 `chat` 页面查看权限和 `chat-game-records` 功能权限。公开记录默认可查看；`chat-game-private` 单独控制私信、定向通知和客户端本机通知，普通账户默认隐藏，所有者可在权限管理中授权。初始所有者拥有全部权限。

权限条件同时用于结果和总数，私信分组也不绕过过滤。官网 `/api/chat` 仍读取原有官网聊天数据，不会公开游戏记录。游戏记录没有前台玩家读取接口。

消息保存在 SQLite `game_chat_records`，以消息 ID 去重，不随游戏客户端断线清空，目前不自动淘汰。正文为纯文本；格式化颜色、图片、链接交互和签名不写入后台正文。

## 接入

同步升级 API、Core 服务端和客户端。沿用游戏 API HMAC 密钥；Core 的 `api_module.base_url/server_key` 与后台的游戏 API 密钥对应。Core `chat_archive_module.enabled` 默认开启，`server_id` 默认 `YouzaiWorld`，多服使用不同标识。Core 的 SQLite outbox 在 API 不可达时保留数据，恢复后自动补传。

客户端不直连 API。客户端本机通知通过受限 C2S 报告，由游戏服务端绑定实际报告者；它们在后台标注为客户端来源，不能用于证明服务端实际发送过相同内容。私信和客户端来源在 API 校验时强制受限，上传方不能将其改成公开记录。

## 接口

`POST /api/game/chat/archive` 受现有 HMAC 中间件保护，要求时间戳、nonce、签名和 Content-Length。请求为 `{ "records": [...] }`，每批 1–50 条；Core 发送器每批最多 20 条且约 2 MiB。校验整个批次后事务写入，成功返回 `{ "accepted": 20, "inserted": 20 }`；重试时 accepted 包含已存在记录，inserted 仅统计新增。

每条记录字段：

| 字段 | 含义 |
| --- | --- |
| `id`, `serverId` | 稳定消息 ID、服务器标识（最长 128 字符） |
| `kind` | `chat/private/game/mod/advancement/join/death/leave` |
| `origin`, `visibility` | `server/client` 来源、`public/private` 后台可见性 |
| `senderUuid`, `senderName` | 发送者；系统来源 UUID 可以为空 |
| `recipients` | `{uuid,name}` 接收者数组 |
| `content` | 最长 65536 字符的纯文本，去除控制字符并规范换行 |
| `occurredAt`, `world` | 毫秒时间戳、维度标识 |

`GET /api/admin/game-chat` 使用后台会话与功能权限。参数为 `group=all/chat/private/event/mod`、`search`、`player`（发送者或接收者名称／UUID）、`serverId`、`from/to`（毫秒）、`page` 和 `pageSize`（最多 100）。返回 `records,total,page,pageSize,canViewPrivate`。无权限的私信查询返回空结果和零总数。

## 验证

```bash
node tools/verify-game-chat.mjs
pnpm build
git -c core.whitespace=cr-at-eol diff --check
```

隔离脚本使用全新的临时 `YZWC_DATA_DIR` 和实际 SQLite／业务函数，34 项断言覆盖批次校验、去重、原子失败、纯文本规范化、分页、筛选、私信／页面权限及 HMAC、防重放。不会使用已有运行库或启动服务。

Core 的 HUD、原版文本交互和多人联机提醒仍需要游戏内验收；完整生产链路需在同步升级后检查私信授权和断线补传。
