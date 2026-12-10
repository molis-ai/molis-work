# BL-coding-self-text-readback

分组：7. 平台与架构 / 用户输入与模型上下文

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-coding-self-text-readback | 编码插件还有一处把自家写出的文字读回当状态（决定 90）：`plugins/native/coding/src/inserted-step.ts` 里，本人插入步骤的完成条件是从 Agent Host 写的中文回报「用户插入：…；完成条件：…」中，按 `INSERTED_NOTE_HEAD` / `ACCEPTANCE_HEAD` 切出来的。`recovery-parts.ts`、`report-steps.ts`、`browser/steps.ts` 三处在读。模型在回报里写同样的开头，就能冒充本人的完成条件；标题里含「完成条件：」时也会切错。改法：Agent Host 在 `amendPlan` 的 `insert` 分支记一条结构化步骤事实（如 `{ kind: "insert", at_ms, acceptance, mine }`，与 #2800 的 `step_facts` 走同一条路），编码插件只读这条事实。同批审查发现的另一处（`browser/writers.ts` 从正文拆出分工行）已在 #2824 改成读每轮记录。 | 2026-12-10 开发原则审查（#2824） | 整改 | 要改 `packages/contracts` 的 `StepFact` 和 `horizontal/agent-host`，是跨包改动，不放进只改编码插件的 #2824 | #2824 合入 | 中 | 决定 90 后续 |
| BL-coding-session-title-structured | 编码插件给未命名会话起名时，`session-naming.ts` 的 `draftedSessionTitle` 仍从模型回复里扫大括号再 `JSON.parse`（防腐规范 §8 R3「不要」一栏）。应改用结构化输出：`PluginModelRequest.output = { schema }`（#2855）。但起名跑在每轮的 `follow` 后台作业里，作业没有动作作用域，`services.model.complete()` 会以 `plugin.model_action_required` 拒绝（`packages/plugin-runtime/src/action-scope.ts:322-325`、`model-service.ts:112-113`）；作业里只能走 `agent.draft-text`，它只回文字。两种改法：① 给 `agent.draft-text` 加结构化输出（改 contracts 与 Agent Host）；② 新增一个声明 `model:invoke` 的 concurrent 编码动作，由作业调用（会改变编码插件声明的动作面和费用提示）。 | 2026-12-10 开发原则审查（#2832 后续） | 整改 | 两种改法都超出编码插件小 PR 的范围，要先定改法 | 定改法 | 中 | 决定 90 后续 |
