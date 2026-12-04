# BL-coding-resource-limit-wording

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-coding-resource-limit-wording | Coding 时间线把运行时的 `RESOURCE_LIMIT_EXCEEDED`（单份超限、暂存太多、一次导入太大）和轮次预算用完一起归为 `budget`，显示「达到这一轮的执行上限」，提示「从断点继续会开启新的一轮额度」（`plugins/native/coding/src/timeline-words.ts` 的 FAILURES 表）。对「这一份太大」说法不准，照提示重开一轮也过不去。改法：给 `RESOURCE_LIMIT_EXCEEDED` 单独一类（如「这一份内容太大」，提示拆小或换种方式读），中英日三语同步，测试并入 `tests/coding-timeline-symbol-words.test.ts` | [#2599](https://github.com/molis-ai/molis-work/pull/2599) 评审（统筹 2026-12-04） | 明确后续做 | 旧映射，不是 #2599 引入；换包 PR 不扩范围 | #2599 合入 | 低 | 113 A 线 |
