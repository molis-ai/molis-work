# BL-coding-self-text-readback

分组：7. 平台与架构 / 用户输入与模型上下文

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-coding-self-text-readback | 编码插件还有一处把自家写出的文字读回当状态（决定 90）：`plugins/native/coding/src/inserted-step.ts` 里，本人插入步骤的完成条件是从 Agent Host 写的中文回报「用户插入：…；完成条件：…」中，按 `INSERTED_NOTE_HEAD` / `ACCEPTANCE_HEAD` 切出来的。`recovery-parts.ts`、`report-steps.ts`、`browser/steps.ts` 三处在读。模型在回报里写同样的开头，就能冒充本人的完成条件；标题里含「完成条件：」时也会切错。改法：Agent Host 在 `amendPlan` 的 `insert` 分支记一条结构化步骤事实（如 `{ kind: "insert", at_ms, acceptance, mine }`，与 #2800 的 `step_facts` 走同一条路），编码插件只读这条事实。同批审查发现的另一处（`browser/writers.ts` 从正文拆出分工行）已在 #2824 改成读每轮记录。 | 2026-12-10 开发原则审查（#2824） | 整改 | 要改 `packages/contracts` 的 `StepFact` 和 `horizontal/agent-host`，是跨包改动，不放进只改编码插件的 #2824 | #2824 合入 | 中 | 决定 90 后续 |
