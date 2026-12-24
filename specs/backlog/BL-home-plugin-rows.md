# BL-home-plugin-rows

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-home-plugin-rows | Pages、Todo、Goals、Coding、Feed、Inbox 六个插件给首页时自己先截到 5 条：移走几条以后，后面的补不上来，把「先显示几条」设大也还是 5 条，也不说还有几件。首页合同本来就能收更多、按本人设的条数画、其余写「另有 N 件」（风险就是这样给的），要改的是这六个插件各自的取数。另一处：从别的设备同步来的改动不会让开着的首页刷新，平台收到同步内容只通知 `self` 和 `search`，没有 `home`（`apps/local-host/src/runtime-sync-discovery.ts` 的 `syncedTopics`） | [118-3 整批评审](../post-anticorruption-roadmap/reference/batches/118.md#batch-118-3-review)（2026-12-23） | 已知缺口 | 六个插件各改一处，同步的通知在平台改，和本批的修补不是一件事 | 无 | 中 | 执行会话待分配 |
