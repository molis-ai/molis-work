# BL-first-screen-pty-client

分组：9. 平台小项与工程流程 / 首屏加载与资源

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-first-screen-pty-client | `/desktop/pty-client.js`（约 413 KB）原由 `apps/workbench/src/shell-page-renderer.ts:270` 在传入 `parts?.terminal_client` 时于首屏提前载入（`plugin-frame/document.ts` 的无条件盲载已随 `113-4` 移除）。**2026-12-01 按[决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77) 校准**：对象工作终端与 `work_terminals` 清单声明已取消（Goals 与 Shelf 终端已于第 113 批删除）；保留按需懒加载目标，待 [`117-10`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-10)（仅限本人的个人助理终端）与插件通用 `services.terminals`（`terminal:run`）入口落地时，核对仅在真正打开终端视图时按需加载 `/desktop/pty-client.js`，保持首屏零载入 | [字体皮肤语言的首屏实测与资源预算方案](../font-and-skin-system/resource-budget.md) 第 5、8 节（附录 B）；[决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77) | 已知缺口 | 原依赖的 `work_terminals` 已按决定 77 取消；需在 `117-10` 助理终端与 3→1 PTY 底座收口时一起验证按需加载 | [`117-10`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-10) | 中 | D 外观与语言／工作台外壳（执行会话待分配） |
