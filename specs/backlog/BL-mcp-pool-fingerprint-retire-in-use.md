# BL-mcp-pool-fingerprint-retire-in-use

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-mcp-pool-fingerprint-retire-in-use | 服务连接的 MCP 连接池（`apps/local-host/src/connector-mcp-pool.ts`）在新请求发现指纹不符（改名、换环境变量、安装世代变化）时立刻退役旧连接；如果这条连接上另一个操作正在跑，那个操作会以连接已关闭失败，并被报成服务故障。应当把退役排进这条连接的操作链，等在途操作结束再关，或只给新请求另开连接 | [#2500](https://github.com/molis-ai/molis-work/pull/2500) 评审建议 2 | 已知缺口 | 只在同一连接正被使用时又改了它的配置才出现；撤权、停用、断开已经按原因如实报错（不在本条） | 无 | 低 | 113 N 线 |
