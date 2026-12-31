# BL-b112-cleanup

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b112-cleanup | 第 112 批评审剩余两项（原 ② 重载撤销提示已于 2026-12-09 修复；原 ③ `format.model.preference` 已从仓库彻底移除，2026-12-31 复核为 0 命中）：① 补公共合同台合审——`UiShowToastOptions.undo`（`packages/contracts/src/platform/ui.ts`）与插件页面框和外层之间新加的 `toast-undo` 消息（`apps/workbench/src/browser/plugin-frame/types.ts`），#2338 合入前没过合审（执行手册第九节第 4 条）；④ 平台层的不一致（不是本批引入）：插件被撤权后经动作调用回「404 `actions.missing`」，在项目里关掉时回「403 `actions.plugin_disabled`」，没有 HTTP 路由的插件页面分不出「权限被撤」和「已卸载」 | [112 合入记录](../post-anticorruption-roadmap/reference/batches/112.md#batch-112-merged)、#2338 评审（2026-12-31 复核校准） | 未实现 | 批次已合入，按[执行手册](../post-anticorruption-roadmap/reference/batch-runbook.md)第九节第 6 条随下一批小修做，不开合后审计 PR | 无 | 中 | 执行会话待分配 |
