# Home 级、插件本身够得到的动作（P3 分支 a8a087d23e 盘点，12-05，子代理扫的，关键处已人工复核）

规则：`actionReachesAudience`——受众含 plugin，或含 agent 且没写 `plugin: false`；效果不是 `external_send` / `destructive`。

## A. 点名了许可（Home 过渡门现在靠 `caller.permissions` 拦的就是这些）

- 连接器（apps/local-host/src）：`connectors.account.read`、`methods.read`、`connections.read`、`connection.control`、
  `connection.availability`（只给 plugin，`connections:observe`）、`authorization.read/cancel`、`cli.prepare`、`local.prepare`、
  `setup.prepare/execute/resolve`、`records.read`（`connectors:records:read`，经本人账号取记录）、`usages.read`、
  `plugin_slot.usages`、`project_mcp.usages`、`models.connection.usages`、`web_search.sources/query`（`web_search:query`）。
  `connection.check`、`cli.connect`、`local.execute` 是 exec。
- 连接器 MCP 工具与 `resources.read`（`connector-mcp-actions.ts:81,101`）：受众含 plugin，`mcp:external`，效果按外部服务器自报。
- 设置读：`memory.preferences.read`（`memory:configure`）、`shelf.preferences.read`（`shelf:read`）。
- 搜索 `search.*`（`search:read`）、外部会话 `sessions.list/history.read/history.authorize`、技能 `skills.catalog.list/body.read/resource.read`、
  放置 `placement.*`、置物架 `shelf.items.* / jobs.* / search.entries / subject.read`、判断规则 `functions.invoke`、`functions.rule.<key>`、
  `functions.authoring.*`（`functions:manage`，决定 103）。

## B. 不点名任何许可

`actions.usages.read`、`assistant.preferences.read`（处理器只给本人）、`observation.preferences.read`（处理器只给本人）、
`overview.read`（处理器对插件拒）、`state_machines.list/get`、`observation.report/records.query/evidence.get/coverage.get`、
`agent.delegations.prepare`（处理器只给本人或助理自己的会话）。

## 注

- `computer.records.*` 受众是文件来源默认的 `["user"]`（`packages/contracts/src/platform/file-sources.ts:55`），插件够不到。
- 删 Home 过渡门前，A 组每一项都要有「按真实作用域或效果」的拒法：用本人账号或密钥的（连接器记录、MCP 工具、联网搜索）→
  个人空间的已连服务（`space: "personal"`）或点名一项 held 服务；连接设置类 → 只给本人或个人空间；其余（搜索、技能、置物架、
  放置等）是平台服务，逐个看处理器是否按调用者项目收窄。
