# BL-post113-giant-unit-refactor-and-pr-advisory

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-giant-unit-refactor-and-pr-advisory | 在**第 113 批收口完成后集中优化波**按职责边界拆分 `113-2` 后回弹的头部巨型类与超长浏览器客户端函数（`origin/main` 实测 `{800, 300, 25, 150}` 共 185 处：21 文件、43 类、121 函数），并补一个**非阻断** PR 增量体积提醒脚本（不设机械硬门禁，符合决定 70） | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`scripts/gates/giant-units.mjs`、`docs/system/DEVELOPMENT-REQUIREMENTS.md` | 明确后续做 | `113-2` 已按决定 70 将巨型单元硬门禁退役为评审指引；第 113 批主线仍在推进中，大范围结构拆分留待收口后集中优化波按事实主人逐模块实施 | 第 113 批收口完成后（若将非阻断 PR 提醒接入 GitHub Actions，改动门禁/CI 需先经用户确认） | 中 | 各模块事实主人与工程基础设施维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **实测总量**（`measureGiantUnits(snapshot, { file: 800, classLines: 300, classMethods: 25, functionLines: 150 })`）：共 **185** 处——**21** 个超 800 行文件、**43** 个超 300 行或超 25 方法的类、**121** 个超 150 行的函数。
- **优先拆分的多职责巨型类**：
  - `horizontal/memory/src/service.ts#MemoryService`：**1,189 行 / 52 方法**（文件 1,368 行）
  - `packages/plugin-runtime/src/index.ts#PluginRuntime`：**756 行 / 35 方法**（文件 837 行）
  - `packages/kernel/src/action-service.ts#ActionService`：**695 行 / 42 方法**（文件 928 行）
  - `apps/local-host/src/plugin-vcs-service.ts#VcsExecutor`：**604 行 / 40 方法**（文件 1,154 行）
  - `apps/local-host/src/project-host.ts#MolisWorkLocalHost`：**595 行 / 49 方法**（文件 915 行，协同 [BL-post113-local-host-slimming-and-narrow-exports](BL-post113-local-host-slimming-and-narrow-exports.md)）
  - `horizontal/agent-host/src/reviews.ts#AgentReviewQueue`：**574 行 / 48 方法**
  - 次优先关注：`PluginSupervisor`（572L / 30m）、`BrowserPage`（558L / 52m）、`HomePagesStore`（545L / 21m）、`PartitionPluginHost`（521L / 35m）、`PersonalSync`（508L / 31m），以及 900L+ 非类大文件（`plugins/official-integrations/catalog/src/catalog.ts` 1,012L、`horizontal/placement/src/index.ts` 1,011L、`horizontal/agent-host/src/adapters/prologue-run.ts` 943L、`apps/workbench/src/browser/work-bar.ts` 901L）。
- **优先拆分的 400L–600L+ 浏览器客户端函数**：
  - `plugins/native/jelly/src/browser/client.ts#mountJelly`（**633 行**）
  - `plugins/native/goals/src/browser/event-document.ts#eventDocumentClient`（**591 行**）
  - `apps/workbench/src/browser/project-home-pages.ts#mountHomePages`（**555 行**）
  - `plugins/native/goals/src/browser/frame-container.ts#frameContainerClient`（**497 行**）
  - `apps/workbench/src/browser/work-bar.ts#installWorkBar`（**461 行**）、`apps/workbench/src/browser/mainline-switcher.ts#mountMainlineSwitcher`（**433 行**）、`plugins/native/goals/src/browser/page-hooks.ts#pageHooks`（**419 行**）、`apps/workbench/src/tab-workspace-ops.ts#createTabWorkspaceOps`（**413 行**）
- **非阻断 PR 增量提醒**：复用 `scripts/gates/giant-units.mjs` 对 PR 变更文件输出纯信息性体量提示（对齐 `docs/system/DEVELOPMENT-REQUIREMENTS.md` 的 800/300/25/150 评审线，不阻断合并，避免重新引入机械硬门槛；接入 CI 工作流前须满足**改动门禁/CI 需先经用户确认**）。
- **关联已有条目**：历史巨型单元例外清单复核见 [BL-1030](../../docs/backlog-removed.md)（其所涉旧 `giant-exceptions` 门禁已随 `113-2` 退役，可在本优化波一并核销）。
