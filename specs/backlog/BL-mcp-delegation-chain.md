# BL-mcp-delegation-chain

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-mcp-delegation-chain | 多跳转办只留最后一个转办方：A→B→MCP 时调用上下文的 `delegated_by` 被 B 覆盖（`apps/local-host/src/plugin-action-query.ts`、`apps/local-host/src/plugin-action-delegation.ts`），MCP 会话归属只记 `delegator: B`，撤 A 或卸 A 不关这条会话。要在调用上下文里带整条转办链（合同归 C 线），会话按链上任一插件匹配 | [#2551](https://github.com/molis-ai/molis-work/pull/2551) 评审 | 已知缺口 | 下一次调用仍按授权现核、会被拒；只是已在服务端那一侧的这次调用会跑到回话 | C 线调用上下文合同 | 中 | 113 N 线 |
