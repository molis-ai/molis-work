# BL-plugin-action-signal-on-disable

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-plugin-action-signal-on-disable | 插件停用时，在执行的动作处理器拿到的 `signal` 不中止：它只跟随调用方传入的那一个（`packages/plugin-runtime/src/callback-context.ts`、`packages/plugin-runtime/src/action-provider.ts`），实例停止只中止后台执行、后台作业与插件的模型调用。停用后处理器继续跑，写入靠写前核对拒绝，但它发出的 MCP 调用不经这些核对、也不在停用（`supervisor.revoke`）关会话的范围。建议 `runInPluginAction` 给处理器的 signal 并上实例停止信号，停用即中止、MCP 随取消关会话 | [#2551](https://github.com/molis-ai/molis-work/pull/2551) 评审 | 已定（统筹 2026-12-03 按「停用的调用不再写业务记录」定：做，是变严） | 等 X 线 [#2574](https://github.com/molis-ai/molis-work/pull/2574) 合入（它重写停用路径），之后由 N 线做、X 线合审 | X 线 #2574 | 中 | 113 N 线 |
