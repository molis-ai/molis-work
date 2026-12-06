第 113 批 B 线（113-6 业务限额下放）：平台对插件强加的一批业务上限删掉，改由插件依托分页、分批、流式原语自己决定。盘点、取舍与「拿不准」清单如下。

## 由拒变放

以下每条都依[决定 70](specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)「业务限额主权归插件（严禁平台静默截断）」：除真实物理/DoS 与 `C-01..C-12` 底线外，平台不向插件强加业务大小、条数、字数、字节上限，也不静默截断插件数据。

| # | 原来 | 现在 | 位置 |
| --- | --- | --- | --- |
| 1 | 插件数据导出每张表最多 5000 行，超出截掉并标 `truncated` | 整表读出 | `apps/local-host/src/plugin-data-export.ts` |
| 2 | 插件数据导出最多 500 个主人文件，超出不再列 | 全部列出 | 同上 |
| 3 | 插件数据导出单个文件 256 KiB、整份 2 MiB，超出只给大小不给内容 | 每个文件都带内容；`PluginDataSectionSnapshot` / `PluginDataFileSnapshot` 去掉 `truncated` | 同上；`packages/contracts/src/platform/plugin-data-sections.ts` |
| 4 | 审查文档 `files` 最多 500 个 | 至少一个，不设上限 | `apps/local-host/src/plugin-reviews-service.ts` |
| 5 | 审查文档 `fields` 最多 64 项 | 不设上限 | 同上 |
| 6 | 审查字段 `value` 最多 20000 字 | 不设上限 | 同上 |
| 7 | 审查文档整份最多 8 MiB | 不设上限（路由读体上限照旧） | 同上 |
| 8 | `services.evidence` 一次最多 5000 条引用（`PLUGIN_EVIDENCE_BATCH`） | 不设上限；Feed 自己的批量改成 Feed 的常量（仍 5000） | `packages/contracts/src/platform/plugin-source-pull.ts`、`apps/local-host/src/plugin-evidence-service.ts`、`plugins/native/feed/src/content-ledger.ts` |
| 9 | Skill 可选场景静默截到 200 个、场景名截到 200 字 | 全部列出、名字原样 | `apps/local-host/src/memory/memory-plugin-scene.ts`、`plugin-install-service.ts`、`SKILL_SCENE_CHOICE_SCHEMA` 与三处 `scenes` 输出 schema |
| 10 | Manifest `reviews.kinds` 最多 16 种（`PLUGIN_REVIEW_KIND_LIMIT`） | 至少一种，不设上限 | `packages/plugin-sdk/src/service-declarations.ts` |
| 11 | 连接卡引用槽的 `reason` 静默截到 80 字（`UI_CONNECTION_NEED_REASON_MAX`） | 原样显示，长了在卡正文区滚动（卡的头和按钮本来就固定） | `packages/contracts/src/platform/ui-connections.ts`、`apps/local-host/src/plugin-connection-need-http.ts` |
| 12 | `services.connections.request` 请求体最多 256 KB | 不设上限 | `packages/plugin-runtime/src/connections-service.ts` |
| 13 | 连接服务声明 `categories` 最多 8 个、`project_hints.*` 最多 16 个、`origins` 最多 8 个 | 至少一个，不设上限（每个来源照旧逐个核对 https、公开域名，S-95） | `packages/plugin-sdk/src/integration-declarations.ts` |

## 保留为底线（未动）

- 终端 `args` 至多 32 项、路径 4096：前者防 Proxy 的 `length` 造成死循环，后者是 POSIX `PATH_MAX`（`plugin-terminal-service.ts`，C-06 周边）。
- 连接请求网址 8 KB、请求头 32 个与单值 8 KB：HTTP 协议实际可用的上限，凭据头仍由宿主独占（S-95）。
- 页面授权 `OPEN_LIMIT = 256`、安装预览 `MAX_PREVIEWS = 16`、目录授权读取记录留 200 条：宿主内存或审计记录的有界环表，不是插件数据。
- 声明拒绝里引用作者原文截到 200 字、最多列 30 条问题：拒绝消息自身的有界，防垃圾包把拒绝撑大。

## 拿不准、未动、请统筹定

1. `packages/plugin-sdk/src/sync-content.ts` 客户端的同步内容 100,000,000 字节硬上限：spec 归为「云同步配额归服务端套餐」，但它和服务端配额、Worker 默认值 `SYNC_QUOTA_BYTES` 绑在一起，动它要同步改协议与 Worker，单列一刀更稳。
2. `apps/local-host/src/plugin-vcs-files.ts` `VCS_READ_FILE_LIMIT = 1 MiB`（Git 读工作区文本文件）与 `plugin-vcs-service.ts` 默认输出 8 MiB（请求可自带 `output_limit`）：前者像业务上限，后者已可由插件声明。
3. `docs/platform/NETWORK.md` 写的「创作台插件联网请求 256 KiB / 响应 1 MiB」：这条在另一条路径上（不是 `services.connections`），本 PR 没找到对应常量，没动。
4. `packages/plugin-sdk/src/presentation.ts` `WORKSPACE_FOLDER_ID_MAX = 200`：照 `projects.directories.map_source@1` 的 id 长度，属标识而非数据，没动。
5. 平台自己的产品服务（助理、知识、置物架、自动化建议）内部的条数与字数，不是插件数据，不在本 PR。

## 不碰的

#2641（总览、到期登记、对象上下文分页）、#2677（插件调模型额度）、L5 线的 agent-host 图片 50 张 / 128 MiB 都没碰。第 9 条的 `scenes` 输出 schema 去 `maxItems: 200` 与 #2641 改的是同一行、改法相同，合并不冲突。

## S- 变化

- `tests/partition-platform-services.test.ts` S-98：断言没动（5001 条格式不对的引用照旧以 `actions.input_invalid` 拒，现在是因为格式而不是条数）；只改了上方一行注释「bounded list」为「每条格式正确的本存储引用」。

## 测试

本机逐个跑（隔离 Home）：见下。`pnpm health:check`、`pnpm secrets:check` 通过。浏览器 e2e（连接卡）本机无测试浏览器，交 CI。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
