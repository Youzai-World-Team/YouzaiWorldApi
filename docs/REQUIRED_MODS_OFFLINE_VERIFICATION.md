# 必需模组功能离线验证记录

本次使用 `/home/zxabinbina/YouzaiWorldClient26.3/modrinth.index.json` 和本地原始 jar 验证，未启动 Nuxt 开发服务器或 Minecraft，未访问外网或运行期数据库。客户端写操作使用临时实例，原始 jar 和 index 只读。

## 真实输入

- index 格式 1，Minecraft 26.3，Fabric Loader 0.20.1。
- 163 个 `mods/*.jar` 条目，303 个下载地址均来自 Modrinth/Forge CDN 白名单。
- 163 个本地原始 jar 均逐项匹配 index 的文件大小、SHA-1 和 SHA-512。
- 去重后为 161 个 Fabric 模组；精妙背包选择 `3.24.1.5`（另一条为 `3.24.1.4`），精妙核心选择 `1.2.10.9`（另一条为 `1.2.10.5`）。
- 精妙背包和精妙核心的最新版使用用户补充的桌面原始 jar，其余文件使用本地实例及备份中的整包哈希匹配文件。
- index SHA-512：`5733544a6bcd5d46ab4b887c3657f657fda911b2e970e9000713799fad0ac96244b2dc3cabfefce542aa46e7cc9bfa4a02d246887a3923af7031faf08ee2be14`。

## 发现与修复

`entity_model_features` 3.3.12 和 `entity_texture_features` 7.2.7 的 `fabric.mod.json` 描述字符串包含原始换行。Fabric Loader 可读取这种元数据，但 Node 的严格 `JSON.parse` 拒绝它，原实现会错误地将这两个模组标为解析失败并默认剔除。

已在生产 jar 元数据读取中规范化字符串内控制字符，并处理 UTF-8 BOM，随后仍通过严格 JSON 结构解析和 Fabric id/version 校验。没有修改 jar 内容或以文件名推断版本。新增原始换行、转义引号和 BOM 回归；完整真实 index 解析结果为 161 个模组，零错误项。

## 检查结果

| 检查 | 结果 |
| --- | --- |
| 既有 API 回归及新增元数据兼容回归 | 15 项通过 |
| 独立更新器：文件、哈希、备份、真实外部 JVM 等待父进程及落地 | 20 项通过 |
| 启动流程：版本、篡改、开关、HTTP 超时/上限、阻塞期间 AWT 刷新 | 25 项通过 |
| 真实 index：双哈希、Fabric 元数据、缓存、发布、公开接口、剔除和差分 | 6 项通过 |
| 真实 jar 客户端：全清单通过、缺失/篡改/旧版修复、备份清理、标记缺失/失败补偿、异常下载、重启通过 | 12 项通过 |
| Java 全源码类型与符号分析 | 972 个文件，零错误 |
| API 静态构建 | 通过；关闭遥测，构建进程禁止 TCP 连接与 fetch |

共 78 项回归检查通过。真实 index 验证由生产解析函数与 SQLite 业务函数产生公开检查/下载响应，再交给生产 Java 更新器处理真实 jar；网络边界以本地固定响应替代。参考 Fabric 元数据另用 Python ZIP/JSON 读取，避免以被测解析器生成期望值。

## 复现入口

```bash
# 既有离线回归
node scripts/check-required-mods.mjs
python3 -B ../YouzaiWorldCore/tools/verify_required_mods.py
python3 -B ../YouzaiWorldCore/tools/verify_java_types.py

# 真实 index；jar-map 为 {"整包sha512": ["本地原始jar路径"]}。
node scripts/check-required-mods-index.mjs \
  --index /home/zxabinbina/YouzaiWorldClient26.3/modrinth.index.json \
  --jar-map /tmp/yzwc-real-index-jars.json \
  --output /tmp/yzwc-real-index-fixture.json

# 在 Core 仓库执行，使用生成的公开接口数据验证真实客户端文件流程。
python3 -B tools/verify_required_mods.py \
  --real-index-fixture /tmp/yzwc-real-index-fixture.json \
  --older-jar '<旧版精妙核心jar路径>'
```

本次临时 jar-map 和客户端数据位于上述 `/tmp/` 路径，后续复现需重新生成或提供本地路径映射。两类 Java 验证支持 `--classpath-file` 和 `--java-home`，不执行整包 Gradle 构建。

## 离线验证边界

本次验证未连接真实 Modrinth API，因此不证明平台在线元数据、作者和图标增强当前可用。平台较高版本校验使用既有固定响应回归。真实 Windows 共享句柄错误、Swing 完成弹窗显示与关闭游戏、Minecraft 主窗口在拦截期间不出现，仍需在真实 Fabric 客户端验收。保留现有硬依赖，修复范围仍为能进入 PreLaunch 的实例。
