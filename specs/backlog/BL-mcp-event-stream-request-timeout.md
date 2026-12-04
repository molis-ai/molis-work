# BL-mcp-event-stream-request-timeout

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-mcp-event-stream-request-timeout | 远端 MCP 连接给本机路径的 fetch 统一加了 30 秒请求超时（`apps/local-host/src/connector-mcp.ts`），这个超时也作用在后台 GET 事件流上：流 30 秒后被掐断，工具清单的推送通道随之失效，缓存跟着作废；半开 TCP 时流不报错，缓存又会撑太久。事件流应当不加总时长，改用空闲或心跳判断，并给工具清单缓存一个最长寿命；后台重连用连接自己的控制，不借当前操作的核对。同一处：`guardConnectorMcpFetch` 的「操作已结束」身份核对对后台请求也生效，空闲时开始、跨进新操作的事件流重连会被拒，推送断开后只能重新列出；应当只对带操作的业务请求（POST）核身份，后台请求只核撤权 | [#2500](https://github.com/molis-ai/molis-work/pull/2500) 评审建议 8、9；[#2551](https://github.com/molis-ai/molis-work/pull/2551) 增量评审 | 已知缺口 | 只影响清单缓存命中率与重连时机，调用本身每次仍按授权核对，结果正确 | 无 | 低 | 113 N 线 |
