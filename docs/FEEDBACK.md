# 问题反馈

## 上线准备

1. 更新 API 后，再更新 YouzaiWorldCore。现有数据库在启动时添加 feedback、feedback_files、feedback_updates 三张表。
2. 为需要处理反馈的管理员授予“问题反馈”页面权限。所有者可直接使用，普通管理员默认隐藏。查看权限包括日志与附件，编辑权限还可以保存处理进展。
3. 沿用游戏账户的 SMTP 配置。只有玩家选择订阅且代号、UUID 与当前绑定邮箱所属账户匹配时，保存进展才会发信。玩家身份来自客户端自报，邮件仅包含工单号和管理员填写的进展，请勿写入敏感信息。发送失败仍保存记录和失败状态。
4. 反向代理需允许 /api/feedback 的 POST 请求最大 64 MiB，保留 Content-Length。沿用项目的来源 IP 约定，代理需覆盖客户端传入的 CF-Connecting-IP。建议在入口限制频率并监控 SQLite 所在磁盘。提交文件存于数据库，无公开静态链接，未设置自动清理。

## 传输与校验

此入口供尚未登录或已断线的玩家使用。它只接受提交，不提供公开读取功能。独立于游戏服的 /api/game 接口，每进程最多同时处理两个反馈包，同一来源每 10 分钟最多尝试 6 次。相同压缩包重试返回已有单号。

请求类型为 application/gzip。压缩前后各限 64 MiB。解压内容依次为 UTF-8 JSON 清单、按 logs 顺序的日志、按 attachments 顺序的附件，每段以四字节大端字节数开头。清单含 version（1）、requestId、username、uuid、online、description、notify、reason、environment 和两组文件名。响应含 ticket。

- 描述必填，最多 2000 字。每个附件最多 10 MiB，最多 5 个。支持 PNG、JPEG、GIF、WebP、MP4、MOV、M4V、AVI、WebM、MKV、UTF-8 TXT、LOG、MD、JSON、CSV。
- 校验媒体文件签名及文本编码，禁止重复名称、路径和额外数据。附件始终以下载方式提供，日志在后台按纯文本预览。下载文件应视为不受信任的用户内容。
- 后台在 /feedback 按提交时间倒序分页，支持代号、工单号检索。/api/admin/feedback 下的列表、详情、下载及更新请求均检查对应页面权限。

## 验证

执行 `node tools/verify-feedback.mjs`，或用 Core 检查脚本生成的合成数据执行 `SAMPLE=/tmp/yzwc-feedback.gz node tools/verify-feedback.mjs`。测试直接调用上传处理器，使用临时 SQLite 和模拟投递函数，不启动服务，不发送邮件。前端和 Nitro 构建使用 `pnpm build`。
