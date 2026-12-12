# BL-post113-test-hygiene-typecheck-and-ts-strictness

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-test-hygiene-typecheck-and-ts-strictness | 在**第 113 批收口完成后集中优化波**系统清理测试与类型工程债：压低 `tests/` TypeScript 报错（`113-2` 前末次基线 774 文件 / 3,382 处）、消除 `tests/` 直接深引 `src/`（112 处 / 46 文件）与 `dist/`（226 处 / 119 文件）、将 >500ms 硬编码 `setTimeout` 等待（210 处 / 139 文件）改为确定性等待、合并 103 个 <40 行碎片测试文件、收尾 `handlerInputCasts`（199 处）与 `handwrittenActionInputs`（347 处）迁移，并评估全局开启 `noImplicitOverride` 及核心包开启 `noUncheckedIndexedAccess` | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`tooling/types/tsconfig.tests.json`、`tsconfig.base.json` | 明确后续做 | 涉及面横跨 2,172 个测试文件、动作定义与全局 `tsconfig` 选项，与第 113 批各功能线并行改动冲突面过大；留待第 113 批收口后集中优化波分批推进 | 第 113 批收口完成后（若后续将 `typecheck:tests` 或新严格编译检查纳入 CI 阻断，改动门禁/CI 需先经用户确认） | 中 | 测试基础设施与 TypeScript 工程维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **`tests/` 类型检查债（`pnpm typecheck:tests`）**：`tooling/gates/test-typecheck-baseline.json` 已于 `113-2`（`#2667`）退出 CI 门禁；其退役前末次记录（`91841aff76~1`）为 **774 个文件 / 3,382 条 TS 诊断**（头部文件：`tests/observation-management.test.ts` 111、`tests/evaluation-service.test.ts` 102、`tests/tab-workspace-ops.test.ts` 101、`tests/fixtures/action-input-types.ts` 69、`tests/security-invariants-evaluation.test.ts` 57）。另实测 `tests/` 内 Biome 诊断含 `noExplicitAny` 355 处、`no-double-cast` 59 处、`noConsole` 10 处。
- **`tests/` 内部深导入（`testImports`）**：现网 `tests/` 直接 import 包内部 `src/` **112 处 / 46 文件**、直接 import `dist/` **226 处 / 119 文件**；虽无源/构建混载分裂（护栏 5 为 0），但仍耦合内部文件布局，宜逐步改走公开包入口／子路径（原合并项已随 [#2952](https://github.com/molis-ai/molis-work/pull/2952) 结清，按现行测试入口核对）。
- **硬编码慢等待（`setTimeout > 500ms`）**：`tests/` 共检出 **210 处 / 139 文件**（涵盖部分合理超时兜底及 32s–65s 级别的硬等待，如 `tests/prologue-writer-authority.test.ts:167` 65s、`tests/idle-request-budget.e2e.test.ts:27` 60s、`tests/page-reads-quiet.e2e.test.ts:113,174` 32s/50s），逐项区分超时护栏与裸 sleep，将裸 sleep 替换为条件轮询、屏障信号或可控时钟。
- **碎片测试文件合并（`<40 行`）**：`tests/` 共 2,172 个测试文件，其中 **103 个文件不足 40 行**（含 6 个仅 4 行的 e2e 文件及大量 10–21 行单点回归文件），因运行器按文件启进程带来额外启动开销；将非独立隔离需求的小文件归并到各自事实主人测试套件（若合并安全不变量测试须同步更新 `docs/system/security-invariants/` 索引）。
- **动作输入类型推导收尾（原 N22 口径实测）**：
  - `handlerInputCasts`：**199 处 / 87 文件**（头部：`plugins/native/goals/src/actions.ts` 16、`apps/local-host/src/knowledge-actions.ts` 12、`placement-actions.ts` 11、`plugins/native/issues/src/actions.ts` 11、`goals/src/event-command-actions.ts` 9）。
  - `handwrittenActionInputs`：**347 处 / 47 文件**（头部：`plugins/native/cognia/src/actions.ts` 22、`pages/src/actions.ts` 21、`modules/shelf/src/surface/actions.ts` 20、`form/src/actions.ts` 15、`judgment-rules/src/authoring-actions.ts` 13、`dataset/src/actions.ts` 13、`workflows/src/actions.ts` 13）。
  - 同步联动 [BL-actions-definition-casts](BL-actions-definition-casts.md) 处理 `as ActionDefinition<...>` 强转盲区。
- **TypeScript 严格编译选项评估（`tsconfig.base.json`）**：当前未启用 `noImplicitOverride` 与 `noUncheckedIndexedAccess`；实测 `packages/contracts/tsconfig.json` 在 `--noEmit --noImplicitOverride` 与 `--noEmit --noUncheckedIndexedAccess` 下均已 **0 报错**，后续按 `packages/contracts` → `packages/kernel` → `horizontal/permissions` 渐进开启 `noUncheckedIndexedAccess`，并评估全局启用 `noImplicitOverride`（涉及 CI 类型检查变更前**改动门禁/CI 需先经用户确认**）。
