# BL-coding-wake-claim-reread

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-coding-wake-claim-reread | **2026-12-23 随 115-2A 做掉**：补读循环已删，平台自己问的那一次如果正赶上上一次还没放手，过两秒再看一次（`createContinuationStarts` 的 `takeUp`，`tests/agent-continuation-start.test.ts`）。以下是当时的记录。**2026-12-01 范围重核（第 113 批任务板重构后复检，不直接关闭）**：原 `plugins/native/coding/src/wake-loop.ts`（每 250 ms 重读 `collaboration.read` 最多 20 次的补读循环）已列入第 113 批任务板重构删除清单（[`specs/archive/taskboard-refactor/spec.md`](../archive/taskboard-refactor/spec.md)）；但上游接续唤醒口本身在 113 中保留（`spec.md:149`：「等待结束后由宿主起下一轮的那个口保留（现成，不动）」），底层起因——宿主启动器答 `later` 之前发出事件、而 Prologue 收到 `later` 后异步写盘 `releaseContinuation`（`packages/sdk/src/composition/core/continuations.ts`）的竞态——仍可能影响 113 替代后的跨对话等待唤醒。113 任务板重构落地后，在 [`62-0`](../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-0)／[`115-2A`](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-2a) 复核新的唤醒链是否仍需上游「放回占用后再通知」或 `startContinuation` 带请求键直认；确认已根除后再关闭本条 | 第 32 批评审（host 一遍，小修 1）；2026-12-01 113 后复核校准 | 明确后续做 | 113 删旧 `wake-loop.ts` 但保留上游接续唤醒口；需在 113 合入后复检新跨对话唤醒链是否仍受 `later` vs 异步 `releaseContinuation` 竞态影响 | 113 任务板重构合入后核实 / Prologue 接续放回占用通知 | 低 | 助理线 / Coding 线 |
