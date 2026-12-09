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
- **「本人亲口说的」（`said`）精确核对**：本人有没有要求记住由模型判断（调 `remember`，任何说法与语言，决定 89，不用开头词表）；是不是本人原话由 [src/spoken.ts](src/spoken.ts) 确定性核对。写入门用 `theirMessage`：内容须一字不差地出现在宿主保存的本人恰好一条消息里（允许 [src/text.ts](src/text.ts) `fold` 折叠的大小写、全半角、引号与空白差异），记下的是那整条消息（连同「记住：」之类的请求），从不截段，因此截掉否定、例外或数字改不了意思；该消息含「不要记」（`DO_NOT_REMEMBER`，单向否决）则拒绝。提炼建议与自动晋升保留模型措辞，用严格的 `theirWords`（须是整条消息全文）。改写、找不到、出现在两条意思不同的消息里，或无宿主原话记录的 Agent 写入，一律作为待认可候选（`inferred`），由本人认可生效。非本人输入在写入时标记 `written_by`（`host` / `assistant` / `page`），不进入原话核对与提炼。
- **独立遗忘事实与防复活**：遗忘决定持久化于 Storage 独立的 `memory-forgetting.json`（支持 `related` 关联清理与 `exact-identities` 精确会话清理两种模式）。已接受遗忘后，列表、历史、候选、导出、迟到回执与提炼上下文立即过滤该目标；项目删除调用 `purgeProjectMemories` 清理该项目及其角色的全部记忆与账本。Home 整体恢复（`molis-work home restore`）按快照整库替换，不保留快照之后的额外删除/遗忘状态。
- **全局总开关与跨空间/跨账号隔离（`C-11`）**：个人页的「允许记住」经 [src/prefs.ts](src/prefs.ts) `formationAllowed` 统一控制所有空间（关掉后所有项目与角色均不形成新记忆，下级开关只能收窄不能放宽）。个人记忆出处不带项目工作名；不同项目与不同账号严格隔离。

## 一次典型调用

助理一轮开始前，Host 以「助理」身份调用 `MemoryService.recall`：按有效偏好与开关确定允许读取的范围（个人、当前项目），从 Prologue Memory 检索并结合类别、状态、有效期与遗忘事实过滤打分，按调用方预算返回条目；真实 Run 的 `response-observed` Context 回执再写入使用记录（显式召回仅记 `returned`，不冒充最近参考）。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/service.ts](src/service.ts) | `MemoryService`：列出、召回、写入门、修改移动、抹除、候选、最近变动与撤销、维护 |
| [src/scope-commands.ts](src/scope-commands.ts) | 授权范围读取、范围清空、导出与导入（复用写入门） |
| [src/forgetting.ts](src/forgetting.ts) | 独立遗忘决定（`related` / `exact-identities`）与防复活屏障 |
| [src/session-clear.ts](src/session-clear.ts)、[src/session-links.ts](src/session-links.ts) | 业务会话关联记忆查询与精确清除 |
| [src/purge-project.ts](src/purge-project.ts) | 项目删除时清理项目及角色记忆与账本 |
| [src/prefs.ts](src/prefs.ts)、[src/preferences.ts](src/preferences.ts) | `formationAllowed` 全局门、四预设与有效偏好读写 |
| [src/policy.ts](src/policy.ts) | 自动批准与维护策略标识及低风险类型门 |
| [src/spoken.ts](src/spoken.ts)、[src/text.ts](src/text.ts) | `theirMessage` / `theirWords` 原话核对、`DO_NOT_REMEMBER` 单向否决、`fold` 文本折叠与同文判定 |
| [src/batch.ts](src/batch.ts) | 选中记忆批量停用/移除固定计划 |

合同位于 `@molis-ai/molis-work-contracts/services/memory`；旁表由 `@molis-ai/molis-work-storage` 的 `openMemoryLedger` 提供；Host 装配与 `/api/memory/*` 入口位于 [apps/local-host/src/memory/memory-host.ts](../../apps/local-host/src/memory/memory-host.ts)。

## 本地开发

在仓库根目录执行（Node.js 24+ 与 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-service-memory typecheck
pnpm --filter @molis-ai/molis-work-service-memory build
```

## 开发要求

- 负责：记忆开关与使用方策略、确定性写入门、召回过滤排序与预算、使用回执、候选生命周期（同文去重、每项工作至多 3 条、14 天过期）、最近变动与撤销、精确抹除（`memory.erase`）、独立遗忘屏障、会话关联清理与项目清理。
- 不负责：记忆正文底层存储与作用域隔离（Prologue Memory）、模型调用与提炼执行（Agent Host）、助理规则引擎、项目指导（`modules/projects`）及设置界面（Workbench）。
- 公开入口：`@molis-ai/molis-work-service-memory`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/memory`。
- 依赖：`@molis-ai/molis-work-contracts` 和 `@molis-ai/molis-work-plugin-sdk`。不决定业务状态，方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 单表模型与来源分级（`C-05`）：正式记忆、待审候选与已停用条目统一经 `MemoryRecord` 管理，模型只提议不自批；写入门仅按 Prologue `HARD_SECRET_PATTERNS`（`C-02`）硬拒真实厂商密钥，绝不用宽泛正则误杀正常记忆。
  - `memory.erase` 严格限定入口：仅在本人直接发起的对话轮次中向助理开放，经 `UnifiedPermissionService` 核验当前空间权限；另存脱敏新条后物理清理旧条历史、索引、使用记录与变动正文；中途失败明确区分 `incomplete` 与 `done-unrecorded`，撤权或取消后零后续写入（`C-09`）。
  - 统一编辑权限与去版本锁：编辑、撤销与批量变更统一校验 `asset:edit:memory:<id>`，保存即生效；用户亲自说过、认可或修改的记忆不被历史自动写入撤销覆盖。
  - 原话核对确定性：仅宿主保存的本人消息原文（写入门 `theirMessage` 记整条消息；提炼与晋升 `theirWords` 须为整条消息全文）可记为 `said`，不信任模型自报引文或外部 Agent 传入的 `said`；非本人轮次在写入时明确标记 `written_by`。
  - 独立遗忘与跨作用域隔离（`C-11`）：已接受遗忘事实落盘于 `memory-forgetting.json` 并立即封堵所有读取、导出、提炼与迟到回执；跨项目与跨账号严格隔离，全局「允许记住」关闭时所有范围禁形成；删除项目时 `purgeProjectMemories` 清理该项目及其角色全部记忆与账本。
  - 统一错误模型：拒绝由 `memoryErrors` 声明并返回标准 `ActionError`（权限/范围 `forbidden`、缺失 `not_found`、上限/状态变更 `conflict`、输入无效 `invalid`），不另改错误体系。
- 改动后必跑：`node scripts/run-tests.mjs tests/memory-presets.test.ts tests/memory-initialization.test.ts tests/memory-runtime-policy.test.ts tests/memory-service.test.ts tests/memory-learning.test.ts tests/memory-upkeep.test.ts tests/memory-actions.test.ts tests/memory-text.test.ts tests/memory-spoken.test.ts tests/memory-scopes.test.ts tests/memory-forgetting-service.test.ts tests/memory-use-receipts.test.ts tests/prologue-memory-run-context.test.ts tests/project-deletion-memory.test.ts tests/assistant-memory.test.ts tests/assistant-memory-error-model.test.ts`
- 相关手册：[docs/horizontal/memory.md](../../docs/horizontal/memory.md)、[specs/prologue-memory-strategy/spec.md](../../specs/prologue-memory-strategy/spec.md)、[specs/archive/memory-system/spec.md](../../specs/archive/memory-system/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
