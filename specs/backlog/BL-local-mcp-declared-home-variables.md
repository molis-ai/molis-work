# BL-local-mcp-declared-home-variables

分组：6. 连接、来源与 Onboarding

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-local-mcp-declared-home-variables | 本机 MCP 声明的环境变量名只拦平台自己设的 `PATH`、`HOME`、`SHELL`（`apps/local-host/src/connector-local-mcp.ts` 的 `platformEnvironment`），声明仍可设 `XDG_CONFIG_HOME`、`USERPROFILE`、`APPDATA` 这类「主目录 / 配置目录」变量，把它启动的工具链的配置指到别处。要判断这几项是归进 C-06 的 `redirect` 组（`packages/contracts/src/platform/local-process.ts`，调用方给的一律拒）还是只在本机 MCP 声明里拒 | [#2578](https://github.com/molis-ai/molis-work/pull/2578) 安全评审 | 已知缺口 | main 上已有、不是 D5-01 第 3 刀引入；值由本人在声明里填，C-06 名单这刀只按原范围分组 | 无 | 中 | 113 N 线 |
