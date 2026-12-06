# BL-command-refresh-manifest-opt-in

分组：7. 平台与架构 / 刷新与推送

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-command-refresh-manifest-opt-in | 插件按需声明刷新策略。数据变化经 `invalidate(target)`、外壳 SSE 和页面的 `onRefresh` 到达同插件的其他窗口。发起页自行处理本次操作的结果。 | 第 109 批独立评审 F8，用户 2026-11-29 定（[第 109 批](../post-anticorruption-roadmap/reference/batches/109.md)） | 已纳入第 113 批 | 宿主刷新链及跨窗口投递的实现与验收见 [X1 需求书 §5.7.1](../slimming-and-unified-permissions/spec.md) | 第 113 批统一 refresh 与 `invalidate(target)` 协议 | 中 | 插件运行时的维护人 |
