# S-authorization-settings

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-authorization-settings | 原授权只由本机管理入口和其 owner 改写。Agent、MCP、插件与普通动作调用不能代本人改权限；旧的助理设置页不得覆盖本人更新的选择。管理页撤回一条授权时核对 expected（授权编号），过期的整次拒绝、什么都不改。已卸载插件留下的同意（统一权限服务里该插件 UUID 的 allow 授权与 Home 同意账本未撤回的行）在这页单列，只有本人能一次撤回，撤回后权限服务立即通知 onRevoked（C-09），过期的 expected 整次拒绝、什么都不改；列出时同意账本只读打开。 | `apps/local-host/src/authorization-management-http.ts`、`apps/local-host/src/authorization-action-owners.ts`、`apps/local-host/src/authorization-uninstalled-plugins.ts`、`apps/local-host/src/web-mcp-action-settings.ts`、`packages/kernel/src/action-service.ts` | `tests/security-invariants-authorization-settings.test.ts`「H1」「C-09: the permissions page lists what an uninstalled plugin left」；`tests/mcp-action-settings.test.ts`「local management discovers an unknown plugin, turns a client on in one space and one action off and on」 | — |
