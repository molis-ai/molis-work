# BL-idle-draft-view-still-kept

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-idle-draft-view-still-kept | 同一页面开着两个视图（如侧栏与标签页里的 Issues）、草稿用同一个键时，闲着不动的那处被另一处的写入盖掉后，仍标着已存（`data-draft-kept`、`page.drafts` 状态 `ready`）：它自己不再写，SDK 的 `compareAndSwap` 发现不了，重新加载前平台不问，这处框里的字会丢。落点是框内 flush（`apps/workbench/src/browser/plugin-frame/drafts.ts`）：它知道本框经 `host.drafts` 写过哪些键与最后写下的值，回 `draft-flushed` 前逐键复核一次，与最后写下的不同就按没存下报给顶层，对所有用 `host.drafts` 的插件都生效；不在 SDK `/page-drafts` 另开一条路 | [#2605](https://github.com/molis-ai/molis-work/pull/2605) 自查与统筹裁定（2026-12-04） | 已知缺口 | #2605 只让会写的那处发现冲突（写入经 `compareAndSwap`）；#2598 已到最终头不再扩，这条随 U 线后面的页内确认框 PR 或单独小 PR 做 | #2598 | 中 | 113 U 线（B1 配合） |
