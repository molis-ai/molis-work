# 平台记忆

`@molis-ai/molis-work-service-memory` 是 Molis Work 的平台记忆服务，运行在 Prologue Memory 后端之上，负责记忆开关与使用方策略、确定性写入门、召回过滤排序与预算、使用回执、候选生命周期、最近变动与撤销、精确抹除（`memory.erase`）以及遗忘屏障。

## 首期策略接入合同

Molis 侧声明场景、分类、生命周期、使用方读写矩阵与产品批准政策；Prologue Memory 执行底层单表存储（`MemoryRecord`，`status: "candidate" | "active" | "disabled"`）、写入控制、检索与最终使用回执。**模型只提议、永不自批正式记忆入库（`C-05`）**；分类控制不是权限边界，Coding 与助理共用同一记忆模型，不另建第二套记忆库。完整策略见 [Prologue Memory 策略规范](../../specs/prologue-memory-strategy/spec.md)。

### 核心运行语义

- **单表模型与封闭停用原因**：记忆以单表 `MemoryRecord` 承载 `candidate` / `active` / `disabled` 三态；停用原因取合同封闭集 `MEMORY_DISABLED_REASONS`（`person`、`assistant`、`expired`、`unused`、`basis-gone`），仅 `basis-gone` 在依据恢复可读时可自动恢复，本人或助理停用的不自动恢复。
- **确定性写入门与 `HARD_SECRET_PATTERNS`（`C-02`）**：
  - 写入门**不再按宽泛正则（已删除 `SECRET_SHAPES`）拒存用户笔记**；本人明确要记住的内容正常写入。
  - 唯一基于文本形态的硬拒收是 Prologue 存储边界的厂商密钥底线 `HARD_SECRET_PATTERNS`（`C-02`，经 `agent-host` 的 `screen().vendor_key` 预检并记为本次写入 `refused`）。
  - 单次行为、仅靠推断、背景事实与像指令的文字不会自动晋升为正式记忆；只有偏好/约定在满足重复证据与开关门时才自动晋升，推断永不覆盖本人明确说过的内容。
- **敏感段精确抹除（`memory.erase`）**：
  - 本人在对话中要求抹掉某条记忆中的敏感段时，由助理直接调用 `memory.erase`（或助理内部记忆工具 `erase-from-memory`），**仅在本人直接发起的对话轮次中开放**（宿主定时/续轮、被委托子任务、插件、工作流与外部 MCP 均不可调用）。
  - 抹除流程将敏感段替换为 `••••` 另存为新记忆，再经 purge 清除旧条目及其历史版本、召回索引、使用记录、最近变动正文与派生建议；两条入口共用 `memoryEditCheck`（[apps/local-host/src/memory/memory-effect.ts](../../apps/local-host/src/memory/memory-effect.ts)）经 `UnifiedPermissionService` 放行，且只在调用所在空间生效。
  - 另存前失败零写入；另存后、清旧条前失败或中止明确报 `details.erase: "incomplete"`（再次抹除复用已存新条不重复建第二条）；清旧条后被中止遵守 `C-09` 不补记变动并报 `done-unrecorded`。
- **统一资产修改权 `asset:edit:memory:<id>`**：记忆无版本号锁，保存即生效；公开编辑、撤销与批量操作均对目标核验 `UnifiedPermissionService` 的 `asset:edit:memory:<id>`。插件保存仅限修改自身命名空间下的条目；修订记录保留执行者身份。
- **后台学习只看结构、由模型判断（用户 2026-12-08 决定）**：[src/learning.ts](src/learning.ts) `worthLearning` 只在「本轮最新一句非空、有允许学习的去处」时请提炼模型判断，不再用触发词表；值不值得长期记、用什么语言说，都由模型（`memory.extract` 提示词）判断，没说出长期有效的东西就返回空。唯一保留的词检查 `DO_NOT_REMEMBER` 只做单向否决（「别记 / don't remember / 覚えないで」等，只拦不触发），提示词也要求模型对任何语言的「不要记」一条不提。
- **「本人亲口说的」（`said`）精确核对**：本人有没有要求记住由模型判断（调 `remember`，任何说法与语言，决定 90，不用开头词表）；是不是本人原话由 [src/spoken.ts](src/spoken.ts) 确定性核对。写入门用 `theirMessage`：内容须一字不差地出现在宿主保存的本人恰好一条消息里（允许 [src/text.ts](src/text.ts) `fold` 折叠的大小写、全半角、引号与空白差异），记下的是那整条消息（连同「记住：」之类的请求），从不截段，因此截掉否定、例外或数字改不了意思；该消息含「不要记」（`DO_NOT_REMEMBER`，单向否决）则拒绝。提炼建议与自动晋升保留模型措辞，用严格的 `theirWords`（须是整条消息全文）。改写、找不到、出现在两条意思不同的消息里，或无宿主原话记录的 Agent 写入，一律作为待认可候选（`inferred`），由本人认可生效。非本人输入在写入时标记 `written_by`（`host` / `assistant` / `page`），不进入原话核对与提炼。
- **独立遗忘事实与防复活**：遗忘决定持久化于 Home 顶层的 `memory-forgetting.json`（支持 `related` 关联清理与 `exact-identities` 精确会话清理两种模式）。已接受遗忘后，列表、历史、候选、导出、迟到回执与提炼上下文立即过滤该目标；项目删除调用 `purgeProjectMemories` 清理该项目及其角色的全部记忆与账本。Home 整体恢复（`molis-work home restore`）按快照整库替换，不保留快照之后的额外删除/遗忘状态。
- **全局总开关与跨空间/跨账号隔离（`C-11`）**：个人页的「允许记住」经 [src/prefs.ts](src/prefs.ts) `formationAllowed` 统一控制所有空间（关掉后所有项目与角色均不形成新记忆，下级开关只能收窄不能放宽）。个人记忆出处不带项目工作名；不同项目与不同账号严格隔离。

## 一次典型调用

助理每轮按当前授权范围向 Prologue 读取候选，经全文索引排序后，由本轮模型选择要使用的记忆。独立的 `memory.recall` 通过同一索引在调用方预算内返回结果。只有真实 Run 的 Context 回执才记录模型实际参考过哪些记忆。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/service.ts](src/service.ts) | `MemoryService`：列出、召回、写入门、修改移动、抹除、候选、最近变动与撤销、维护 |
| [src/scope-commands.ts](src/scope-commands.ts) | 授权范围读取、范围清空、导出与导入（复用写入门） |
| [src/forgetting.ts](src/forgetting.ts) | 独立遗忘决定（`related` / `exact-identities`）与防复活屏障 |
| [src/session-clear.ts](src/session-clear.ts)、[src/session-links.ts](src/session-links.ts) | 业务会话关联记忆查询与精确清除 |
| [账本](src/storage/memory-ledger.ts)、[留存清理](src/storage/memory-ledger-retention.ts)、[遗忘文件](src/storage/memory-forgetting.ts) | 在 `home/home.db` 管理记忆旁表，在 Home 顶层持久化遗忘决定 |
| [src/purge-project.ts](src/purge-project.ts) | 项目删除时清理项目及角色记忆与账本 |
| [src/prefs.ts](src/prefs.ts)、[src/preferences.ts](src/preferences.ts) | `formationAllowed` 全局门、四预设与有效偏好读写 |
| [src/policy.ts](src/policy.ts) | 自动批准与维护策略标识及低风险类型门 |
| [src/spoken.ts](src/spoken.ts)、[src/text.ts](src/text.ts) | `theirMessage` / `theirWords` 原话核对、`DO_NOT_REMEMBER` 单向否决、`fold` 文本折叠与同文判定 |
| [src/batch.ts](src/batch.ts) | 选中记忆批量停用/移除固定计划 |

合同位于 `@molis-ai/molis-work-contracts/services/memory`；旁表由本包根入口的 `openMemoryLedger` 提供；Host 装配与 `/api/memory/*` 入口位于 [apps/local-host/src/memory/memory-host.ts](../../apps/local-host/src/memory/memory-host.ts)。

## 账本与遗忘文件

Memory ledger 采用 Clean v1 幂等基线（`CREATE TABLE IF NOT EXISTS`，WAL + `synchronous=NORMAL`），不设运行时版本升级链或旧库转换；底层索引库仍归 Prologue SDK。回归：`tests/memory-initialization.test.ts`。

独立遗忘事实（`memory-forgetting.json`，`format_version: 1`）的每项决定必填 `selection_mode=related|exact-identities`。缺字段、未知值、`exact-identities` 带 `sources` 或缺少正式/候选身份均拒绝，不猜测、不转换；空 `decisions` 合法。同 operation 比较 mode、scope/owner、完整正式/候选版本与来源。`ledger.forget` 由原写主人明确传 mode；`related` 保留原关联清理，`exact-identities` 不擦未选候选自己的正文与历史关联。已忘正式身份的修订、使用、变动与迟到成功门保持。冷恢复仅由独立接受事实派生 mode，坏 ledger 不能降低模式；同身份的 `related` 不被 `exact-identities` 削弱。

同步读取批次复用现 `forgetting.read`，不新增公开 Port、全局缓存或第二个写主人。Memory 的范围过滤与最后等待后的交付复核各自取得事实，并在同步阶段尾由原读门重新核验。`recordUses` 在现 SQLite 事务内取得一份当前事实，逐条检查已接受身份及当前 forgotten marker，保留原回执强度、版本/Run 冲突和全部 returned/omitted 行；COMMIT 紧前重新经原 owner 的 read 比较完整事实，变化、关闭、文件替换/链接/损坏、恢复屏障或未知结果均拒绝并回滚。本事务嵌套到既有事务时，返回前先核本阶段，外层 COMMIT 前再次核验；回执批次任意失败都会阻止外层提交，即使外层捕获该错误也回滚，事务结束清除失败状态。不把内部事务成功当成持久提交。可替换性沿原 Storage Port；这些检查不可配置，App/用户没有新增开关。定向回归沿 `tests/memory-forgetting-facts.test.ts` 与 `tests/memory-ledger-transaction.test.ts`，不改变 schema 或遗忘文件格式。

Home 顶层 `memory-forgetting.json` 保存本包管理的无正文遗忘事实，登记为普通文件 store，内容严格遵循 `format_version: 1`。只读写这一现行路径，不双读、自动改名或转换旧归档；文件缺失或损坏在非空 Home 中拒绝。仅 fresh-only 初始化可建立空文件。固定 operation 的 actor、scope/owner、正式/候选身份版本和来源事件必须完整一致；同操作确认不会改选，合并只增不减。决定写入用原原子文件 helper 的 durable 选项：只清理本次独占创建的临时文件，文件 fsync、rename、目录 fsync 全部完成才返回接受。rename 后失败保留实际可见文件，正常读门立即阻止使用，原操作重新确认持久化；不得谎称回滚。活入口共享原 owner 实例的不可变事实，不逐条重读 JSON；文件身份意外变化、生命周期退出与无法核验状态均拒绝，真实重开严格重读。整个 Home 恢复时它随快照换回（见 `docs/system/HOME-DATA.md` §7）。

`hasMemoryLedger` 只读判断 Home 是否已有记忆账本：源库及 WAL/SHM 不经 SQLite 打开，只读私有副本（`inspectMemoryLedgerSnapshot`），源字节/模式/侧车保持。

记忆账本只有成功开始写事务后才进入嵌套状态；连接锁导致开始失败后，同一实例的后续多步写入仍完整回滚或提交。回归见 [memory-ledger-transaction.test.ts](../../tests/memory-ledger-transaction.test.ts)。

### B4 原操作发现与固定选中批量（本地实施合同）

按原 Memory V0 spec 末尾已批准合同：本人有界发现无正文原操作，原 change/clear 继续；选中 disable/remove 经 SDK 固定 preview/mutateBatch，原 marker 保存原 ID/version/operation 和真实完成投影。scope clear 与 remove batch 全部固定组接受后才物理清理，接受部分失败不伪称原子。页面不持久正文或命令，不追删新目标；缺原请求/结果标需对账。路径白名单与红绿验收沿统筹批准的 B4 提案，保留本包原开发要求；不改 SDK/vendor、Storage schema 或独立 forgetting v1。

Memory recordUses 的批量 SQL 仍属于原同步 BEGIN IMMEDIATE 事务：有界读取全体身份的当前 marker 与旧回执，逐项按输入顺序保留执行/版本冲突、状态单调性和首次插入列值，批量持久全部回执。写后核 marker，原独立遗忘事实在嵌套边界及最终 COMMIT 前重核；任一变化或冲突 poison 整个外层事务。批内回执重入使预取失效并拒绝整个事务，顺序批次仍可执行。没有异步/摘要回执或跨事务缓存；物理查询合并不减少逻辑身份检查。见现 Memory spec 的 WARM-APP-02/03。

## 本地开发

在仓库根目录执行（Node.js 24+ 与 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-service-memory typecheck
pnpm --filter @molis-ai/molis-work-service-memory build
```

The installer and the locked initializer share `memoryHomeBusinessEntries`. A verified space marker and the desktop single-instance lock with its optional socket do not count as business data. Links, unknown files and invalid startup entries prevent initialization.

## 开发要求

- 负责：记忆开关与使用方策略、确定性写入门、召回过滤排序与预算、使用回执、候选生命周期（同文去重、每项工作至多 3 条、14 天过期）、最近变动与撤销、精确抹除（`memory.erase`）、独立遗忘屏障、会话关联清理与项目清理。
- 不负责：记忆正文底层存储与作用域隔离（Prologue Memory）、模型调用与提炼执行（Agent Host）、助理规则引擎、项目指导（`modules/projects`）及设置界面（Workbench）。
- 公开入口：`@molis-ai/molis-work-service-memory`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/memory`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk` 和 `@molis-ai/molis-work-storage`。不决定业务状态，方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 单表模型与来源分级（`C-05`）：正式记忆、待审候选与已停用条目统一经 `MemoryRecord` 管理，模型只提议不自批；写入门仅按 Prologue `HARD_SECRET_PATTERNS`（`C-02`）硬拒真实厂商密钥，绝不用宽泛正则误杀正常记忆。
  - `memory.erase` 严格限定入口：仅在本人直接发起的对话轮次中向助理开放，经 `UnifiedPermissionService` 核验当前空间权限；另存脱敏新条后物理清理旧条历史、索引、使用记录与变动正文；中途失败明确区分 `incomplete` 与 `done-unrecorded`，撤权或取消后零后续写入（`C-09`）。
  - 统一编辑权限与去版本锁：编辑、撤销与批量变更统一校验 `asset:edit:memory:<id>`，保存即生效；用户亲自说过、认可或修改的记忆不被历史自动写入撤销覆盖。
  - 原话核对确定性：仅宿主保存的本人消息原文（写入门 `theirMessage` 记整条消息；提炼与晋升 `theirWords` 须为整条消息全文）可记为 `said`，不信任模型自报引文或外部 Agent 传入的 `said`；非本人轮次在写入时明确标记 `written_by`。
  - 独立遗忘与跨作用域隔离（`C-11`）：已接受遗忘事实落盘于 `memory-forgetting.json` 并立即封堵所有读取、导出、提炼与迟到回执；跨项目与跨账号严格隔离，全局「允许记住」关闭时所有范围禁形成；删除项目时 `purgeProjectMemories` 清理该项目及其角色全部记忆与账本。
  - 统一错误模型：拒绝由 `memoryErrors` 声明并返回标准 `ActionError`（权限/范围 `forbidden`、缺失 `not_found`、上限/状态变更 `conflict`、输入无效 `invalid`），不另改错误体系。
- 改动后必跑：`node scripts/run-tests.mjs tests/memory-presets.test.ts tests/memory-initialization.test.ts tests/memory-runtime-policy.test.ts tests/memory-service.test.ts tests/memory-learning.test.ts tests/memory-upkeep.test.ts tests/memory-actions.test.ts tests/memory-text.test.ts tests/memory-spoken.test.ts tests/memory-scopes.test.ts tests/memory-forgetting-service.test.ts tests/memory-use-receipts.test.ts tests/prologue-memory-run-context.test.ts tests/project-deletion-memory.test.ts tests/assistant-memory.test.ts tests/assistant-memory-error-model.test.ts`
- 相关手册：[docs/horizontal/memory.md](../../docs/horizontal/memory.md)、[specs/prologue-memory-strategy/spec.md](../../specs/prologue-memory-strategy/spec.md)、[specs/archive/memory-system/spec.md](../../specs/archive/memory-system/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
