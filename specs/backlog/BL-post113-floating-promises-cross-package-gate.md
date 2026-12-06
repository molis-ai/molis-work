# BL-post113-floating-promises-cross-package-gate

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-floating-promises-cross-package-gate | 清理跨包 `nursery/noFloatingPromises` 现网违规（含 `horizontal/agent-host/src/adapters/prologue-run.ts:298` 调 `@prologue/sdk` `SubagentStartedObserver` 返回 `void` 或 `Promise<void>` 未处理，以及 `tests/security-invariants-*.test.ts` 中的未等待异步清理），并在**第 113 批收口完成后集中优化波**补齐构建后跨包 Biome `noFloatingPromises` 检查盲区 | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`biome.jsonc` L38-40、`tooling/gates/README.md` | 已知缺口 | 第 113 批 `113-2`（`#2667`）退役了临时目录 Biome 门禁，且未构建的工作树缺少各包 `dist/*.d.ts` 与子包 `node_modules/@prologue/sdk`，直接跑 `pnpm lint` 仅见 `0` 处 `noFloatingPromises`；本批聚焦第 113 批主线收口，留待收口后集中优化波处理 | 第 113 批收口完成后（若新增或接入 CI 构建后门禁，改动门禁/CI 需先经用户确认） | 中 | 工程基础设施与 agent-host 维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **复测现状**：未构建工作树上运行 `biome lint --max-diagnostics=none --reporter=json` 共报 488 条诊断，其中 `nursery/noFloatingPromises` 为 `0`——原因正是 `biome.jsonc` 注释所述盲区（未生成跨包 `dist/*.d.ts` 且缺少子包 `node_modules` 时，Biome 无法穿透包名识别跨包 `Promise` 返回值）。
- **已确认的具体跨包违规点**：
  - `horizontal/agent-host/src/adapters/prologue-run.ts:298`：在 `async` 回调内直接调用 `verifySubagentStart(runtime, children.roles, children.roots)(observed)`，其 `@prologue/sdk` 类型 `SubagentStartedObserver` 返回 `void | Promise<void>`，构建后原地 `pnpm lint` 会报 `noFloatingPromises`（应改为显式 `await` 或将内部同步校验函数收窄为 `void` 返回）。
  - `tests/security-invariants-*.test.ts`：构建后原地扫描并清理未等待的异步清理／关闭调用（如测试 teardown 中的跨包异步句柄与 `server.close()` 回调衔接）。
- **第 113 批收口完成后集中优化波执行清单**：
  1. 在 `pnpm build` 后的完整检出中运行原地 `biome lint --max-diagnostics=none`（聚焦 `nursery/noFloatingPromises`），逐条清零生产代码与 `tests/` 中的跨包浮动 Promise。
  2. 评估在 CI 的构建后阶段（`checks` 作业解包 `build` 产物后）增加跨包 `noFloatingPromises` 检查（阻断或报告模式均按决定 70 口径评定；**改动门禁/CI 需先经用户确认**）。
