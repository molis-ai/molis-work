# BL-post113-platform-plugin-names-and-reload-cleanup

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-platform-plugin-names-and-reload-cleanup | 清零 `tooling/gates/platform-plugin-names.json` 剩余平台点名插件（优先清零公共底座 `packages/contracts`、`packages/design-system`、`packages/plugin-sdk`、`packages/ui-host`），并将 `apps/workbench/src/` 中非语言切换的 `location.reload()` 刷新路径（`plugins/` 已清零；`packages/im-ui` 与 `horizontal/automation-recommender` 已随 `113` 整体删除）替换为统一 `invalidate`／`onRefresh` 局部刷新 | 2026-12-06 仓库健康审计（`113.1` 收口基线校准）；`tooling/gates/platform-plugin-names.json`、`AGENTS.md` 决定 70 | 明确后续做 | 第 113／113.1 批各条线已删清已退役包（`packages/im-ui`、`horizontal/automation-recommender`）及 `plugins/` 下 `coding`/`goals` 的 `location.reload()`；剩余公共底座去名长尾与工作台整页重载改局部刷新统一在**第 113.1 批收口后的集中优化波**彻底清账 | 第 113.1 批收口完成后（清零后若收紧 `platform-plugin-names` 护栏或增设无重载检查，改动门禁/CI 需先经用户确认） | 中 | C 线（公共底座）与 U 线（工作台外壳）（执行会话待分配） |

## 现网基线与优化要点（`113.1` 收口校准）

- **`platform-plugin-names` 护栏实测（`tooling/gates/platform-plugin-names.json`，8 项 `pnpm health:check` 真护栏之一）**：已随 `113` 物理删除 `packages/im-ui`（原 4 文件 / 9 处）与 `horizontal/automation-recommender`（原 1 文件 / 3 处）；剩余待清零范围：
  - **公共底座优先清零**：`packages/contracts`、`packages/design-system`、`packages/plugin-sdk`、`packages/ui-host`（精确条数以当前 `tooling/gates/platform-plugin-names.json` 为准）。
  - **其余应用与横向层**：`apps/local-host`、`apps/workbench`、`horizontal/agent-host`、`horizontal/surfaces`、`horizontal/memory`、`horizontal/observation`、`horizontal/sessions`、`horizontal/kit`、`horizontal/placement`。
  - 按既有目标推进并补清残余项，使 `platform-plugin-names.json` 清空至 `0`（历史工作台 Goals 专项残余参见 [BL-shell-goals-leftovers](BL-shell-goals-leftovers.md)）。
- **`location.reload()` 实测与替换范围**：
  - **`plugins/` 已清零（0 处）**：原审计提及的 `plugins/native/coding` 与 `plugins/native/goals` 已分别随 `#2664` 与 `#2654` 接入统一刷新并移除 `location.reload()`；原 `packages/im-ui/src/browser/` 已随 `113-8` 合并入统一聊天底座并删除旧包。
  - **`apps/workbench/src/`（非语言切换路径）**：优先将设置变更与插件启停路径改为 `invalidate`／`onRefresh` 精准更新——重点覆盖 `scripts/project-settings.ts`、`scripts/settings-web-service.ts`、`home-plugin-page.ts`、`scripts/client/initialization.ts`、`scripts/client/plugin-membership.ts`、`scripts/settings.ts`、`side-view-document.ts`、`browser/plugin-frame/parent.ts`、`browser/settings-update.ts`；保留必要的页面崩溃重试／重启恢复／语言整页切换路径（`arrival/chooser-client.ts`、`arrival/shell.ts`、`scripts/context-onboarding.ts`、`browser/language-entry.ts` 经核对按需保留或收窄）。
- **门禁提示**：清零 `platform-plugin-names.json` 属于按现有护栏删行；若后续调整护栏脚本或新增无 `location.reload()` CI 规则，**改动门禁/CI 需先经用户确认**。
