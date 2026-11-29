# BL-command-refresh-manifest-opt-in

分组：7. 平台与架构 / 刷新与推送

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-command-refresh-manifest-opt-in | 插件命令成功后由宿主让该插件打开着的页面重读一次（第 109 批，`partitionCommandCompleted` 经 `refreshAfterScheduledAction`，用户 2026-11-28 定）改为插件在 Manifest 里自愿声明刷新策略（`manual`/`event`/`interval`/`push`），未声明即不刷新，数据变更走精准作用域 `invalidate(target)` 与统一 `refresh` 动作（决定 70「刷新主权归插件」）；Feed、日程等去掉宿主刷新后按需声明。109 里由插件自己页面发起的命令宿主不刷新（统筹 2026-11-29 定，回声），同插件另开的窗口因此要等页面自己的 `invalidateView()`（Schedule 没有），113 的精准失效一并补上 | 第 109 批独立评审 F8，用户 2026-11-29 定（[第 109 批](../post-anticorruption-roadmap/reference/batches/109.md)） | 明确后续做 | 和决定 70 的统一 refresh 协议一起落，用户定交第 113 批 | 第 113 批统一 refresh 与 `invalidate(target)` 协议 | 中 | 插件运行时的维护人 |
