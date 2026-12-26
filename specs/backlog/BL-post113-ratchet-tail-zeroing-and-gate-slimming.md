# BL-post113-ratchet-tail-zeroing-and-gate-slimming

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-ratchet-tail-zeroing-and-gate-slimming | 在**第 113 批收口完成后集中优化波**清零现网残留的近零代码长尾（生产代码 `explicitAny` 11 处、空 `catch` 1 处、`moduleRepositoryExports` 2 处、`contracts` >20 行解析辅助 5 处、`compatMarkers` 3 处、平台 `partitionPathScans` 8 处），并收拢 `scripts/gates/` 中 `113-2` 退役后仍残余的过渡辅助脚本 | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`113-2`（`#2667`、`#2689`） | 明确后续做 | `113-2` 已完成门禁瘦身并删除旧计数引擎与已清空的 `zeroDualTrackPending` 轨道；底层代码近零长尾与过渡辅助脚本不阻塞第 113 批交付，留待收口后集中优化波清零与收拢 | 第 113 批收口完成后（若清零后拟增设或调整绝对零门禁，改动门禁/CI 需先经用户确认） | 中 | 工程基础设施与门禁维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **`113-2` 已完成项（无需重做）**：`#2667`／`#2689` 已将 `scripts/check-health-gates.mjs` 收敛为七道绝对护栏，并删除了已清空的 `zeroDualTrackPending`（`zero-dual-track.mjs`）以及旧按文件计数引擎。
- **现网仍待清零的近零代码长尾（逐项实测）**：
  1. **生产代码 `suspicious/noExplicitAny`（2026-12-14 本分支已清零 4 个生产文件）**：`apps/workbench/src/tab-reorder.ts`、`apps/workbench/src/tab-split-drop.ts`、`plugins/native/coding/src/timeline.ts`、`plugins/native/todo/src/organize-model.ts` 均已降至 `0` 处 `explicitAny`（见 [bl-next-1214](../archive/bl-next-1214/spec.md)）；剩余 `scripts/` 侧另行清点。
  2. **空 `catch`（`molis/no-empty-catch`，全仓仅 1 处）**：`tests/material-extraction.test.ts:118`（生产代码已为 0）；顺带评估清理 5 处生产 `noConsole`（`apps/local-host/tooling/pack-npm.mjs:23`、`examples/seed-demo.mts:28-30`、`modules/local-collab/public/preview.mjs:4`）与 46 处生产 `molis/no-double-cast`。
  3. **Module 入口导出 Repository/Store（2026-12-14 本分支已全仓清零）**：`modules/shelf/src/index.ts` 已移除内部 `ShelfStore`/`openShelfStore` 导出并统一收口至公开 `ShelfService`/`openShelfService`（其余 10 个 Module 入口此前已清零，见 [bl-next-1214](../archive/bl-next-1214/spec.md)）。
  4. **`packages/contracts` 超过 20 行的解析辅助函数（5 处）**：`packages/contracts/src/modules/character-import.ts:42#parseCharacterImportSnapshot`（49L）、`packages/contracts/src/modules/workspace-artifacts.ts:365#parseFilesCollection`（35L）、`:435#parseChangeSet`（31L）、`:153#parseFilePath`（25L）、`:551#parseCodingChangeSet`（21L）——将业务解析逻辑下沉到对应事实主人或精简为纯类型守卫。
  5. **兼容标记（`compatMarkers`，3 处 / 2 文件）**：清理 `packages/plugin-runtime/src/index.ts` 的 2 处旧版升级兼容残留（`compatibleSameVersion`／`upgrade_compatibility`）；`apps/local-host/src/material-pdf-worker.ts:6` 的 `pdfjs-dist/legacy/build/pdf.mjs` 属三方包路径，若后续恢复扫描需做精确白名单豁免。
  6. **平台目录遍历 `partitionPathScans`（8 处 / 7 文件）**：`apps/local-host/src/{personal-project-copy,plugin-demo-seed,sessions-ports,web-project-recycle,web-project-settings}.ts`（各 1 处）、`apps/mcp/src/runtime-context-tools.ts`（1 处）、`modules/private-work-context/src/project-resolution.ts`（2 处）——逐处复核，凡应包含个人空间的分区遍历改为 `listPartitions()` + `partitionRoot()`。
- **`scripts/gates/` 过渡脚本收拢**：
  - `scripts/gates/giant-units.mjs`：现仅被 `check-health-gates.mjs` 与 `package-inventory.mjs` 借用 `isSource`，`measureGiantUnits` 无门禁调用（可抽离 `isSource` 共享小模块或交由 [BL-post113-giant-unit-refactor-and-pr-advisory](BL-post113-giant-unit-refactor-and-pr-advisory.md) 复用）。
  - `scripts/gates/browser-programs.mjs` 与 `scripts/gates/browser-bundles.mjs`：生产与 CI 调用方均为 `0`（仅剩 1 个自测与彼此引用），确认是否连同配套测试一并归并或清理。
  - `scripts/gates/assembly.mjs`：非门禁，仅 `tests/plugin-registry-generation.test.ts` 等 2 个测试引用，评估迁至测试辅助目录。
  - 以上清零后是否将其中符合硬底线的项升格为绝对零护栏，均需遵循决定 70 三问门槛并**改动门禁/CI 需先经用户确认**。
