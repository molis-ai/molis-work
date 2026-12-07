# BL-post113-platform-plugin-names-and-reload-cleanup

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-platform-plugin-names-and-reload-cleanup | 清零 `tooling/gates/platform-plugin-names.json` 剩余平台点名插件（现网 139 文件 / 258 处，优先清零公共底座 `packages/contracts` 43 处、`packages/design-system` 33 处、`packages/plugin-sdk` 30 处），并将工作台及 `packages/im-ui` 中非语言切换的 `location.reload()` 刷新路径（现网 `apps/workbench/src/` 19 处、`packages/im-ui/src/browser/` 3 处；`plugins/` 已清零）替换为统一 `invalidate`／`onRefresh` 局部刷新 | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`tooling/gates/platform-plugin-names.json`、`AGENTS.md` 决定 70 | 明确后续做 | 第 113 批各条线正在按 `platform-plugin-names.json` 的 `remove_by` 分工逐步消减，`plugins/` 下 `coding`/`goals` 的 `location.reload()` 已在 `#2664`/`#2654` 清零；剩余公共底座去名长尾与工作台整页重载改局部刷新统一在**第 113 批收口完成后集中优化波**彻底清账 | 第 113 批收口完成后（清零后若收紧护栏 7 或增设无重载检查，改动门禁/CI 需先经用户确认） | 中 | C 线（公共底座）与 U 线（工作台外壳）（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **护栏 7 `platformPluginNames` 实测（`tooling/gates/platform-plugin-names.json`）**：共 **139 文件 / 258 处**。
  - **公共底座优先清零（51 文件 / 116 处）**：`packages/contracts`（21 文件 / 43 处）、`packages/design-system`（14 文件 / 33 处）、`packages/plugin-sdk`（11 文件 / 30 处）、`packages/im-ui`（4 文件 / 9 处）、`packages/ui-host`（1 文件 / 1 处）。
  - **其余应用与横向层（88 文件 / 142 处）**：`apps/local-host`（32 文件 / 52 处）、`apps/workbench`（36 文件 / 51 处）、`horizontal/agent-host`（7 文件 / 18 处）、`horizontal/surfaces`（4 文件 / 6 处）、`horizontal/memory`（2 文件 / 4 处）、`horizontal/observation`（3 文件 / 4 处）、`horizontal/automation-recommender`（1 文件 / 3 处）、`horizontal/sessions`（1 文件 / 2 处）、`horizontal/kit`（1 文件 / 1 处）、`horizontal/placement`（1 文件 / 1 处）。
  - 按既有 `113-8` 目标推进并在收口后补清任何残余项，使 `platform-plugin-names.json` 清空至 `0`（历史工作台 Goals 专项残余参见 [BL-shell-goals-leftovers](BL-shell-goals-leftovers.md)）。
- **`location.reload()` 实测与替换范围**：
  - **`plugins/` 已清零（0 处）**：原审计提及的 `plugins/native/coding` 与 `plugins/native/goals` 已分别随 `#2664` 与 `#2654` 接入统一刷新并移除 `location.reload()`。
  - **`apps/workbench/src/`（19 处 / 13 文件；其中 1 处为语言切换 `browser/language-entry.ts:128`，余 18 处为非语言切换路径）**：优先将设置变更与插件启停路径改为 `invalidate`／`onRefresh` 精准更新——重点覆盖 `scripts/project-settings.ts:27,254,262`（含 450ms 延迟重载）、`scripts/settings-web-service.ts:83`（450ms 延迟重载）、`home-plugin-page.ts:78`、`scripts/client/initialization.ts:417`、`scripts/client/plugin-membership.ts:23`、`scripts/settings.ts:47,298`、`side-view-document.ts:84,152`、`browser/plugin-frame/parent.ts:607`、`browser/settings-update.ts:61,82`；保留必要的页面崩溃重试／重启恢复／语言整页切换路径（`arrival/chooser-client.ts:245`、`arrival/shell.ts:144,170`、`browser/upgrade-opening.ts:21`、`scripts/context-onboarding.ts:778`、`browser/language-entry.ts:128` 经核对按需保留或收窄）。
  - **`packages/im-ui/src/browser/`（3 处）**：替换 `cloud.ts:59` 的非语言整页重载，`locale.ts:71,76` 为语言切换重载可保留。
- **门禁提示**：清零 `platform-plugin-names.json` 属于按现有护栏 7 删行；若后续调整护栏 7 脚本或新增无 `location.reload()` CI 规则，**改动门禁/CI 需先经用户确认**。
