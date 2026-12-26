> 归档（2026-12-24）：判定为**已实现**。随 [#3202](https://github.com/molis-ai/molis-work/pull/3202) 合入 main。

# 12 月 14 日 Backlog 集成与核账

状态：已合入 `lane/bl1214-integrate` 并提交 [PR #3202](https://github.com/molis-ai/molis-work/pull/3202)，完成独立复查修复后待最终审阅与合入。
验收编号：不适用（本文件为多条 backlog 集成交付清单，各条验收编号与回归见对应规格、安全不变量与测试）

目标是将分区库收口到唯一打开与按 Home 释放链路，补通个人云同步满 30 天云端清理后的本机终清闭环，补全技能导入预览差异与无项目个人空间调用，对齐成果页委派与文档导入来源的实际可用性，并收口一批独立写死整改与后第 113 批代码卫生与文案清理项。本轮不改 `vendor/prologue-sdk/`、不改 CI 或门禁脚本、不代替本人真机验收。

## 集成依据

按指定基线 `5044b1a264ef0805b9d2c2ba52bfbc167678b4ac` 创建 `lane/bl1214-integrate`，按 A → B → C → D → E 顺序以 `--no-ff` 零冲突合入五个独立工作树分支，并保留各通道清晰提交：

1. `lane/bl1214-a-partition-pool`（`40f46c4e75`）：`BL-partition-library-old-open`。
2. `lane/bl1214-b-purge-finalize`（`f0b621d66e`）：`BL-mr21-personal-purge-finalize`（`PCSYNC-OPT-16` 本机终清生产调用方）。
3. `lane/bl1214-c-skill-import`（`d60e6eb609`）：`BL-skill-import-followups`。
4. `lane/bl1214-d-artifact-executors`（`ae2c6ed038`、`141f46ca9f`）：`BL-1034` 与 `BL-1003`。
5. `lane/bl1214-e-hardcoding-hygiene`（`ba68532a0d`～`e24aa57dd4`，9 个按根因拆分提交）：`BL-hardcoding-reaudit-1211`（`M20`、`M19`、`M28`、`M26`、`L7`）与 `BL-post113` 代码卫生（`prologue-run.ts` 浮动 Promise、`modules/shelf` 内部 Store 导出收口、3 个生产文件 `explicitAny` 清零及确认 `plugins/native/todo/src/organize-model.ts` 主线已为 0）。

随后在集成树上补做工作台三语词典、跨包文案收口与 PR #3202 独立复查修复：

6. `b80fea6a32`：`BL-hardcoding-reaudit-1211` `M10`（侧栏浏览器 `BrowserPageState.problem` 改存结构化 `code`/参数，移除写死中文 `problem.message`，界面由工作台三语 `t()` 呈现）。
7. `1f7260b669`：`BL-post113-ui-copy-audit-and-i18n-hygiene`（清零 17 份语言文件共 149 处非中英混排标本的 UI 文案审计告警，并统一 `apps/workbench/resources/locales/en.json` 中 10 处对话／任务轮次 `round`→`turn` 与 `plugins/native/coding/locales/en.json` 中 15 处 `en.round-drift`，保留面试轮次标本、同步轮次及区分轮／步的预算项）。
8. `cb38979e16`、`496c5c97a9`、`a527d93886`、`f88d1fc5f5`：CI 测试夹具收口，以及 PR #3202 三轨独立复查的全部 `1 P0 + 9 P1 + 10 P2` 修复（个人同步未结算分区库与 Home 作用域安全围栏、分区库卸载与非强制释放生命周期、冷启动无项目技能确认、`CdpError` 结构化映射、成果委派瞬时失败与状态缓存、M26 未命名会话标题与概览投影、安全与规格文档对齐）。

## 验收范围

- **A（`BL-partition-library-old-open`）**：`plugin-home-database-client.ts`、`passive-partition-sync.ts` 与全部 17 处测试／夹具迁至 `@molis-ai/molis-work-storage` 的 `openPartitionLibrary` / `createLibraryPool`（池按所属 Home 登记并随 `releaseHeldHomeSqlite` 统一释放）；修复 `partition-library.ts` `ownerOnly()` 在 POSIX 下重开／关闭 FD 导致丢失 SQLite WAL `fcntl` 锁的问题；彻底删除 `openPartitionPluginLibrary` 及导出，全仓只剩一条分区库打开链。
- **B（`BL-mr21-personal-purge-finalize`）**：Rust 同步服务端 `/v1/changes`（含按 key 查询）与 `/v1/round`（`purgedCount`）在项目永久清理墓碑上透出已校验的 `server_purged_at` 凭据；本机个人同步拉取路径识别该凭据并经受保护入口调用 `finalizeExpiredPersonalProject`，严格保持缺凭据／非法凭据 fail-closed、活跃项目不受影响、子任务／终端／未结算队列及未同步分区插件库阻塞并支持后续轮次恢复、`(actor_id, idempotency_key)` 幂等、零 `project.restored` 误发、删除后不取消回收（#2200）及 `assertAccountCurrent` 账号围栏。
- **C（`BL-skill-import-followups`）**：`skills.import.{selectDirectory,preview,confirm}` 按合同落实无 `project_id` 归属个人空间（`home`）并补齐冷启动个人空间包引用解析，同时不放宽一般插件安装和技能导入的本人直操授权（`isDirectHuman`）与确认前异步撤权复核；预览合同新增 `installed_skills`，工作台技能导入面板展示新建／更新状态、文件数与体积，并在重新导入时随勾选变化实时列出确认后将被移除的旧技能，补齐三语词条且零翻译告警。
- **D（`BL-1034` + `BL-1003`）**：成果委派入口与助理 `offerExecutors` 复用分区维度已检状态可用性观察，在不为打开成果详情提前启动 129-1 延后执行插件的前提下，排除状态读取失败、不可用或中途移出项目的执行方，保留瞬时拉取失败时的服务端按钮并确保事件仅传 `plugin_id`（UUID）且零硬编码 Coding；文档导入来源列表与实际 `readExternal` 共同核验 `registry.accountRead("documents", ...)`、`connections:use` 授权及 `BL-694` 沙箱域名声明，缺失实现或撤权时给出明确结构化拒绝原因并在工作台导入表单如实呈现与刷新。
- **E（写死复查独立项 + 后第 113 批代码清理）**：`M20` 插件网络转发复用宿主 `selectSystemProxy` 且仅透传代理／CA 环境变量、严守 `C-04`/`C-09`；`M19` 自动化推荐扫描从 `EXTERNAL_TOOLS` 派生项目说明与规则文件；`M28` 补齐 `DO_NOT_REMEMBER` 繁体与常见日文敬体／口语单向否决词表；`M26` 删除 `"新编码会话"` 占位存储改用结构化 `untitled` 与 Coding 自有词典显示；`L7` 失败卡片改为读结构化 `error_code`/`stop_category` 删掉文本正则；收窄 `verifySubagentStart` 返回 `void` 消除构建后 `prologue-run.ts` 跨包浮动 Promise；`modules/shelf/src/index.ts` 不再裸露 `ShelfStore`/`openShelfStore`；清零 3 个生产文件 `explicitAny`（`apps/workbench/src/{tab-reorder,tab-split-drop}.ts`、`plugins/native/coding/src/timeline.ts`；`plugins/native/todo/src/organize-model.ts` 主线已为 0）。
- **Wave 2（`M10`、文案与主线复核）**：侧栏浏览器 `problem` 去掉写死中文 `message`，按结构化 `code`／`detail` 与三语词典呈现并避免 `CdpError` 文本泄漏；清零全部 149 项非中英混排标本的文案审计告警（剩余 70 项均为 `apps/workbench/resources/locales/catalog/{en,ja}.json` 中 `workbench.catalog.assistant-mixed.*` 有意中英混排排版标本，受「不改门禁脚本」边界约束保留并如实登记）；实测复核 `BL-post113-platform-plugin-names-and-reload-cleanup`（`tooling/gates/platform-plugin-names.json` 仅余 5 份显式登记的协议常量文件共 7 处、`apps/workbench/src/` 仅余 `browser/language-entry.ts:136` 语言切换重载）及主线已合的 `M16`（#3180）、`M22`（#3166）、`M29`（#3061／#3074 覆盖类别词与支付／加密应用，精确美日银行 ID 保留跟进）。
- **跨通道对抗复审与 PR #3202 独立复查收口**：新增 `closePartitionLibraries`（支持非强制延迟关闭）与 `closePluginLibraries` 在分区释放（`releasePartition`）、插件卸载删除分区库（`discardPartitionLibraries`）与项目目录暂存删除（`ManagedProjectDeletion.runCleanup`）前安全关闭并摘除池化 SQLite 句柄；按 `dev`/`ino` 核验防止在途租约复用已被替换的分区目录；移除 `openScopedPartitionLibrary` 中的静默建目录逻辑；沙箱释放先登记关闭与 `releaseHeldHomeSqlite(data)` 避免异常泄漏；个人同步按未同步 `rawDiscovered` 集合与分区插件库共同拦住未结清终清，并按待清时间戳重置 `settledPurged`；`settings-skills` 对 `project === "personal"` 统一走 `scope: "home"`；插件网络转发器校验代理凭据 percent-encoding 防止非法 URL 泄漏套接字。

## 开工前与跨通道检查

- **能力与写主人**：分区库统一由 `@molis-ai/molis-work-storage` 持有与释放；个人项目终清仍由 `ProjectDeletionService` 单点执行；技能导入预览与范围解析归 `SkillImportService` 与 `plugin-install-actions`；成果委派与文档导入不新增兼容壳或插件特判；`modules/shelf` 对外只暴露 `ShelfService`/`openShelfService`。
- **安全与隔离边界**：严守 `S-*` 与 `C-01..C-12`（`C-04` 代理与公网固定 IP、`C-09` 撤权复核与代理连接绑定、`C-11` 空间归属与 POSIX WAL 锁、`assertAccountCurrent` 账号围栏、`isDirectHuman` 直操校验、零真实 `~/.molis-work` 触碰）。
- **决定 90、91、95、97**：所有新增／调整文本严格归属事实主人三语词典（工作台词典归工作台，Coding 词典归 Coding），错误码与浏览器故障改存结构化字段、开发 `message` 保英文；删除停止原因文本正则与中文占位判断；仅保留 `M28` 单向更严词表与 Chromium CDP 第三方 `errorText` 分类注释。
- **未越界**：未修改 `vendor/prologue-sdk/`、`.github/workflows/` 或任何 CI／门禁脚本。

## 验证

在隔离 Home 下执行本轮集成与复查修复验证（结果以最终汇报实跑记录为准）：

- Rust / WASM：`cargo test --manifest-path server/Cargo.toml --locked`、`node apps/sync-worker/build.mjs`、`pnpm test:server`、`node scripts/bench-personal-sync/plans.mjs --assert-indexed`。
- 构建、定向回归与门禁：`pnpm build`、受影响单元与安全不变量测试、`pnpm health:check`、`pnpm boundary:check`、`pnpm lint:ci`、`pnpm secrets:check`、`node scripts/gates/translations.mjs --missing`、`node scripts/gates/page-assets.mjs --base origin/main`、`node scripts/audit-ui-copy.mjs --strict`、`node scripts/test-imports.mjs --check --chains`、`node scripts/gates/package-inventory.mjs --check`、`node scripts/backlog-index.mjs` 与 `node scripts/check-spec-coverage.mjs`。
- 全量 14 分片 `T2` 与本人真机验收未在本地执行，由 PR #3202 CI 与人工审阅窗口承接。
