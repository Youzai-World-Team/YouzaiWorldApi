# 必需模组清单维护

入口位于原有「更新服务」页面，沿用该页面的 view/edit 权限和成功写操作审计。单一清单覆盖所有实例，不按 Minecraft 版本分组。

## 上传与发布

1. 上传不超过 2 MiB、格式版本 1、game 为 minecraft 的 `modrinth.index.json`；最多 1000 条 index 文件。
2. 仅纳入 JSON 中存在非空 `downloads` 下载条目的在线模组；缺失、空或没有有效字符串下载条目的项直接忽略，不显示为待剔除项，也不进入客户端检查。旧预览和已发布快照中的无下载条目同样在读取时过滤。只处理 `mods/` 下的顶层 `.jar`；资源包、着色器、overrides 和配置路径作基本过滤。下载地址限 HTTPS 的 `cdn.modrinth.com`、`edge.forgecdn.net`、`mediafilez.forgecdn.net`，拒绝凭据、端口、查询、片段和任意域名。支持标准 301/302/303/307/308 重定向，每一跳仍须是受信任的 HTTPS CDN 地址，最多跟随五次；Modrinth 元数据 API 仅允许同源跳转。
3. 优先通过整包哈希反查 Modrinth 获取项目、名称、作者及图标，再使用经过 index 哈希/大小校验的 jar 中 `fabric.mod.json` 作为 id/version 最终基准。平台增强不可用时仍可下载 jar 解析；不依赖中文标签或下载文件名识别模组。
4. 同 id 多版本精确选择较高语义版本；无法精确排序时返回可读错误，要求清理 index。同版本不同哈希拒绝发布歧义内容。Core 本身固定排除。
5. 上传预览展示名称、Fabric id、作者、旧版本 → 新版本、新增/变化/未变化/移除状态。勾选表示剔除。无法解析或非 Fabric jar 默认为剔除，并展示原因；不能取消剔除后发布这些错误项。
6. 点击「确认剔除并发布」才生效。上传预览不影响当前公开清单。剔除记忆以 Fabric id 持久保存，移除后重新出现仍会记住；管理员取消勾选并发布可解除记忆。

解析 jar 元数据以整包哈希缓存到 `required-mod-metadata/`，PNG/WebP 项目图标按 URL 缓存到 `required-mod-icons/`，均位于既有 dataDir（支持 `YZWC_DATA_DIR`）。缓存不包含上传原始 jar。图标获取或缓存失败不影响主流程。

清单、预览 token、剔除记忆存储在现有 SQLite `settings` 表的 `required_mods.*` 键，不新增散装运行配置。预览有效期 24 小时，后一次上传替换前一次预览。发布在 SQLite 写事务中再次核对预览 token 和清单 revision，防止多个管理员或 Nitro 进程覆盖已发布更新。差分基线始终为上一次成功上传的快照，独立于公开接口使用的已发布清单；上传预览未发布也会成为下次上传的比较基线。

## API 契约

所有公开接口均不使用 `server_key`：

- `GET /api/mods/required` 返回 `{ revision, minecraft, mods: [{ name, version, hash, hashAlgorithm }] }`。`name` 为 Fabric id；检查接口不返回下载地址。未发布清单返回 503，明确发布空清单则返回空数组。
- `GET /api/mods/downloads?revision=<revision>&names=<id[,id]>` 返回 `{ revision, mods: [{ name, url, urls, filename, path, fileSize }] }`。地址只能来自当前发布的 index 白名单；清单 revision 改变返回 409，未知或剔除的模组返回 400。
- `GET /api/mods/verify?revision=<revision>&name=<id>&version=<本地版本>&hash=<整包sha512>` 用于较高本地版本。仅在 Modrinth 确认文件哈希属于必需模组的平台项目，并再次校验下载 jar 的整包哈希及 Fabric id/version 后返回 `{ verified: true }`。无平台项目时返回 false；平台不可用返回 502。并发请求合并、最多四个不同校验任务，结果缓存一小时；繁忙返回 429。
- `GET /api/mods/icons/<sha256>.png|webp` 返回已缓存光栅图标，拒绝路径穿越。

后台接口：

- `GET /api/admin/required-mods`：读取已发布清单和当前预览，要求 updates view。
- `POST /api/admin/required-mods/parse`：multipart 的 `file` 字段，要求 updates edit；上传须带 Content-Length，限制包含边界头的总长度。
- `POST /api/admin/required-mods/publish`：`{ token, excludedKeys: string[] }`，要求 updates edit。

HTTP 下载有完整响应超时、文件体积上限和流式 Fabric 元数据解压上限；解析失败记录在预览条目中，权限、上传和发布沿用管理后台审计日志。客户端不因 API 故障离线放行，因此应先发布清单再分发启用此功能的 Core。

## 验证

真实 163 条 index 与本地原始 jar 的离线验证及发现的问题见 [离线验证记录](./REQUIRED_MODS_OFFLINE_VERIFICATION.md)。

```bash
node scripts/check-required-mods.mjs
# 重放 epherolib/cupboard 的真实 Forge 302 与原始 jar
node scripts/check-required-mods-redirects.mjs --index <index路径> --mods <原始jar目录>
pnpm build
```

回归使用临时 SQLite、真实 jar 解析函数和公开路由，平台请求使用固定响应，不访问运行期数据库。验证 Fabric 元数据权威性、同 id 多版本、缓存、下载注入/路径边界、哈希异常、预览和原子发布、剔除记忆、差分移除项、平台较高版本校验和公开下载 revision 约束。按项目约定不启动 Nuxt 开发服务器；真实平台连接和后台交互由开发者在运行环境验收。
