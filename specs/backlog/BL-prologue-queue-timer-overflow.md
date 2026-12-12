# BL-prologue-queue-timer-overflow

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-prologue-queue-timer-overflow | 恢复过期排队任务后，下一项可能延迟。当前 SDK 的 orchestration/core/queue.js 用计划到期时间调用 queue.tick，随后以同一时间重新设置计时。A 昨日到期，B 应在一小时后到期，恢复时应按当前时钟计算 B 的剩余时间。保留长定时器分段保护，旧记录的溢出提前执行不再作为现行判据 | [第 05 批](../post-anticorruption-roadmap/reference/batches/05.md) U2-c 生成金样时看到 `TimeoutOverflowWarning`，用户 2026-11-08 定 | 已知缺口 | 队列持有时钟和重新计时逻辑，修复归上游。Work 验收需覆盖两项跨停机、取消、再排队且结果只交付一次 | 上游修复后另行批准更新受控 SDK | 中 | Agent 运行时（统筹转上游） |
