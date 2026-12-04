# BL-mcp-dependency-caller-revoke

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-mcp-dependency-caller-revoke | 外层主体被撤时，依赖调用里在跑的 MCP 调用不关：插件经 `dependencyCaller`（`apps/local-host/src/plugin-actions-client.ts`）调另一插件的动作时，内层 principal 换成插件自己，外层是谁不进会话归属；撤外层主体只关 subject/delegator 匹配外层的会话，内层这条照跑到服务端回话。会话归属应带上外层主体（可与 BL-mcp-delegation-chain 的整条链一起做） | [#2551](https://github.com/molis-ai/molis-work/pull/2551) 评审 | 已知缺口 | 下一次调用重核即拒；影响只限撤权那一刻已发出的调用 | BL-mcp-delegation-chain | 中 | 113 N 线 |
