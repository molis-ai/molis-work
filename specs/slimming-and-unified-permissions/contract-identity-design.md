# 第 113 批 `113-3A` 合同与身份设计稿（C 线 · 波 0）

状态：波 0 设计稿，待统筹与用户看过（2026-11-29，C 线合同台）。本稿只是设计，没有改 `packages/` 下任何代码；也没有在本地分支预演实现。

依据：[总规范](spec.md) §2.2–§2.4、§3.1–§3.4、§5.7、§7.1；[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)的 `113-3`、`113-5` 两行与[并行执行方案](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)；[合同变更流程](../../docs/system/CONTRACT-CHANGES.md)。代码现状基于 main `e0ed96b954`；在途的 `109-2`/`109-3` 读的是 `origin/batch/109-2`（草稿 PR #2371）。文中的文件数、处数是开工时盘点，只用来估工作量和排窗口，不是验收数字。配套的[终态包清单](end-state-packages.md)回答「做完后有哪些包、五条主链落在哪」。

## 0. 先说结论：八个关键决定

1. **波 1 的合同 PR（`113-3A`）只做新增，不删不改。** 它加四份新合同（插件身份、统一权限服务、刷新与分页、Manifest `local_access`）和对应 SDK 工具，仓内现有代码一行不用跟着改。所以它小、能一天合入，不会让任何线等它改自己的文件。
2. **「main 上有 `plugin_uuid`」靠同一波的机械窗口兑现，不靠合同 PR。** 把 Manifest 的 `plugin_id` 改名为 `plugin_uuid`、把内置插件的反向域名换成固定 UUID、把「保留前缀」检查换成「在内置 UUID 名单里」，是约 1,000 个文件的机械改动（其中测试约 780 个）。它放进波 1 第 ③ 步的窗口，和 `/* @version */`、`additionalProperties: false` 两项一起，各一个 PR 串行合。波 1 本来就不合别的代码 PR，所以没人被它撞。动作提供方 `provider_id` 的合并不在这里做（它今天还按信任级别取不同的值，合并会改运行期身份），留给 X 线波 3 与删安装号一起做。
3. **身份类型用普通字符串，不用品牌类型。** `PluginUuid` 是 `string` 的别名，配一个 `isPluginUuid()` 校验。品牌类型会让几百个测试夹具都要加断言转换，收益只是编译期多一层保险，不值。
4. **删除和「新增必填字段」跟着实施线的 PR 一起改合同，合同台合审。** 批次文件写的是「别的线要改合同，先由合同台单独合一个只改合同的小 PR」。新增可以这样做，但删一个字段、或加一个必填字段，单独先合会让 main 编译不过。所以分两类：纯新增由合同台先合；删除、改形状、加必填，由要用它的线在自己 PR 里连同全部消费者一起改，`packages/contracts`、`packages/plugin-sdk` 的改动由合同台合审，并在 #1743 按「合同文件 + 字段」登记租约，同一个字段同一时间只批一个 PR（第 8 节）。这条要统筹与用户点头（第 9 节第 1 问）。
5. **能力名统一成「前缀:对象」，平台写入的能力用一组保留前缀。** 目录 `dir:`、本机访问 `local:`、修改权 `asset:edit:`、跨空间 `space:`、工具 `tool:`、动作 `action:`、外部 MCP 工具 `mcp-tool:`、命令 `exec:`、项目信任档 `trust:`、外部会话 `sessions:`、操作网页与桌面应用 `operate:` 只能由平台写入；插件在 Manifest 里声明的权限串（如 `storage:private`、`todo:read`，以及平台定义、允许插件声明的 `vcs:run`、`review:<kind>`、`surface:browser`）原样作为能力名记账。保留前缀的拒绝不在 `113-3A` 加，由 X 线在波 3「安装即落账」时加（那时插件声明的权限才会变成长期授权，自封授权才有可能），见第 2.3 节。
6. **调用主体 `CallPrincipal` 与效应 `EffectClass` 在 `113-3A` 只给类型；字段换上去也放进波 1 窗口。** 现有 `ActionMetadata.effect` 已经是三值（`read`/`write`/`irreversible`），不能再并排加一个同名必填字段，所以 M-EFF 是「原地把它改成必填的 `EffectClass`、同 PR 改完 22 个读取文件与 `withActionEffect`、删正则推测」，由 C 与 P 合写；`principal` 是新字段，按 `audience`、`actor_kind`、`direct_person_entry` 机械推出。放进波 1 窗口后，P 线波 2 不必再约窗口改遍 20 个插件和 500 多个测试，波 2 的活也相应变少。这样做要把波 1 窗口从三个 PR 扩到五个，且 P 线主会话要在波 1 就到位（第 9 节第 2 问）。
7. **`supersedes` 不进 `113-3A`，随波 3 的迁移工具一起落。** 它只依赖 `PluginUuid`，没有哪条线在波 3 之前用它；先放进 Manifest 就会有一个声明了却什么都不做的字段。`local_access` 照总规范 §7.1 进 `113-3A`，因为 X、U、K 三条线在波 2 就要按它设计安装确认、权限页与创作台指引。
8. **刷新与分页只先给原语，不给 Manifest 块。** `PluginRefreshPolicy`、统一 `refresh` 的输入输出、`InvalidateTarget`、游标分页 `{ cursor, page_size }` 进 `113-3A`，供 S 线波 2 做推送底座与分页；`home`、`search`、`badges` 等 22 类 Manifest 块留到波 3 的 `S01..S22` 契约 PR，按消费线拆成四个（第 5 节）。

## 1. 现状盘点（开工参考）

| 项 | 现在在哪 | 规模 |
| --- | --- | --- |
| 插件身份 | `PluginManifest.plugin_id`（反向域名，`PLUGIN_ID_PATTERN` 在 `packages/contracts/src/platform/plugin-manifest.ts`，SDK 的 `PLUGIN_ID` 在 `packages/plugin-sdk/src/plugin-id.ts`）；另有 `project_plugin_id` 短名、`install_id`、`installation_generation`、`manifest_digest`、`publisher.signature` 共六套 | `plugin_id` 字段名出现在仓内约 1,760 个文件（测试约 1,070）；`"io.molis.work.*"` 字面量出现在 777 个测试文件、约 150 个源码文件；`plugin_uuid` 0 处 |
| 存储键与路由 | 分区库按 `store_name` 命名（`<partition>/libraries/<store_name>.db`，注释在 `plugin-database.ts`）；路由 `pluginRouteBase()` 给 `/api/plugins/<plugin_id>` | `/api/plugins/` 字面量在 365 个文件（测试 343） |
| 动作身份 | `capability_id` + `version`，提供方 `provider_id`；快照 `tooling/gates/actions/*.tsv` 1,257 行 | `"x@N"` 引用 546 个文件（代码约 190 处，其余在文档与测试） |
| 权限 | 无统一类型；碎片在 `services/agent-authorizations.ts`、`agent-task-grants.ts`、`agent-delegations.ts`、`agent-delegation-actions.ts`、`platform/action-delegation.ts`、`services/project-approvals.ts`、`platform/plugin-trust.ts`（同意账本）、`platform/plugin-directory.ts` 等；`HOST_SERVICE_PERMISSIONS` 在 `apps/local-host/src/plugin-service-permissions.ts` | `PermissionScope` 等总规范 §2.4 的类型 0 处 |
| 调用主体与效应 | `ActionCallContext`（`platform/actions.ts`）里的 `actor_kind`、`audience`、`direct_person_entry`；`ActionMetadata.effect?: "read" \| "write" \| "irreversible"` 加私有 `IRREVERSIBLE_ID` 正则猜测 | `ActionCallContext` 被 588 个文件引用；非测试构造点约 40 处（几乎全在 `apps/local-host`），测试约 534 处 |
| 刷新与分页 | `UiPluginClientHost.invalidateView()`、`watchRevision()`（`platform/ui.ts`）；搜索、文件、资料各有一套 `cursor`/`limit` 页 | `PluginRefreshPolicy`、`InvalidateTarget`、`page_size` 0 处 |
| 版本与闭集 | `/* @version */` 2,280 处（581 文件）；`additionalProperties: false` 2,345 处（406 文件，其中 401 处在 API 快照）；`output_schema` 900 处（392 文件）；事件 `type_version` 366 处（104 文件）；`tooling/versions.json` 2,150 行，被 9 个脚本读 | — |

## 2. 波 1 合同 PR（`113-3A`）落什么

前提：`109-1`～`109-3` 已合入、G1 已合入。PR 只碰 `packages/contracts/`、`packages/plugin-sdk/`、`tooling/gates/api/` 的快照与几份文档，不改任何调用方。

### 2.1 插件身份

新文件 `packages/contracts/src/platform/plugin-identity.ts`，新子路径 `./platform/plugin-identity`：

```ts
/** 插件唯一身份。新建、打包、创作台生成时铸造 UUIDv4；内置插件各持固定值。只认这一个，不认名字、版本、安装号或签名。 */
export type PluginUuid = string;
export const PLUGIN_UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";
export function isPluginUuid(value: unknown): value is PluginUuid;
/** 统一权限服务里插件的主体键。 */
export function pluginSubjectKey(uuid: PluginUuid): `plugin:${string}`;
/** 分区里插件独立库的相对路径（S 线与同步共用这一处写法）。 */
export function pluginLibraryPath(uuid: PluginUuid): `libraries/${string}.db`;
/** 平台服务保留前缀，永不与 UUID 冲突（从 plugin-manifest.ts 移来）。 */
export const PLATFORM_ID_PREFIX = "system.";
```

SDK 新文件 `packages/plugin-sdk/src/plugin-uuid.ts`：`mintPluginUuid()`（`crypto.randomUUID()`）与 `isPluginUuid` 的转出，供 `tooling/plugin-cli` 与创作台用。

身份在各处的位置（`113-3A` 只定写法，换上去在后面的步骤）：

| 位置 | 终态 | 谁换、何时 |
| --- | --- | --- |
| Manifest | `plugin_uuid: PluginUuid`，取代 `plugin_id` | C，波 1 窗口 M-ID |
| 内置插件常量 | 各插件 `src/contract.ts` 的 `X_PLUGIN_ID = "io.molis.work.x"` 改为 `X_PLUGIN_UUID = "<固定 UUID>"`；固定值铸造一次写死，官方名单就是 `node scripts/generate-plugin-registry.mjs` 生成的内置登记（不另建名单文件） | C，M-ID |
| 保留身份检查 | `HOST_PLUGIN_ID_PREFIX` 前缀检查（`assertNotHostId`、`assertInstallIdentity`，守 `S-reserved-host-prefix`）换成「外来包不得占用内置登记里的 UUID」（§3.2 ③）；同 PR 改写该不变量与它的拒绝测试 | C 出 M-ID，X 与 T 合审 |
| 动作提供方 | `provider_id` 的值就是 `plugin_uuid`；`ActionProvider.plugin_id` 并入 `provider_id`。今天 `resolveActionProviderId` 按信任级别给插件号、沙箱提供方号或 `install_id`，授权管理按它匹配，所以这一步会改运行期身份，不是机械改名 | X，波 3，与删安装号同一个 PR；同时改 `CapabilityRegistry` 主键为 `[provider_id, capability_id, project_id]` |
| 调用上下文 | `calling_plugin_id` 改名 `calling_plugin_uuid` | C，M-ID |
| 权限主体键 | `plugin:<plugin_uuid>` | P，波 2 起写入时直接用 |
| 分区库 | `<partition>/libraries/<plugin_uuid>.db`，取代按 `store_name` | S，波 2 分库原语 |
| 路由 | `/api/plugins/<plugin_uuid>/...`（`pluginRouteBase` 不改写法，值变了自然跟着变） | M-ID 后自动生效；U 线外壳里写死的路径在波 3 动态目录时清 |
| 同步命名空间 | `{ plugin_uuid, collection_id }`；Rust `server/src/sync/protocol.rs` 今天要求命名空间里非空的 `publisher_id`、`publisher_signature` | 去发布者字段随 X 波 2 去签名 PR 一起改（否则去签名当天同步就断）；改成 `plugin_uuid` 在 X 波 3（`BLIND-11`）。`server/src/sync` 在批次文件里没有主人，开闸前在 #1743 登记给 X |
| `project_plugin_id` 短名 | 删除，内置登记改按 `plugin_uuid` 键 | X，波 3 |
| `install_id`、`installation_generation`、`manifest_digest` | 删除 | X，波 3（第 3 节第 5 行） |

### 2.2 统一权限服务的公共类型

新文件 `packages/contracts/src/platform/permissions.ts`，新子路径 `./platform/permissions`。照搬总规范 §2.4 的 `PermissionScope`、`PermissionSubject`、`EffectClass`、`GrantLifespan`、`GrantOrigin`、`PermissionGrantRecord`、`PermissionCheckRequest`、`PermissionDecision`（`via` 四值：`action_as_grant`、`persistent_grant`、`scope_default`、`tier_default`）与 `UnifiedPermissionService`（`check`、`recordGrant`、`revoke`、`onRevoked`、`copyGrantsFrom?`、`setDirectoryAccess`、`setProjectTrustTier`、`patchToggle`），另加三样：

```ts
/** 作用域的稳定字符串键，持久化与 onRevoked 事件里用这个。 */
export type PermissionScopeKey = "home" | `partition:${string}`;
export function permissionScopeKey(scope: PermissionScope): PermissionScopeKey;
/** 主体到主体键：plugin:<uuid> | assistant | coding | schedule:<task_id> | workflow:<id> | mcp:<server_id> | mcp_client:<client_id> | browser:<origin> | desktop_app:<bundle_id> | human */
export function subjectKeyOf(subject: PermissionSubject): string;
/** 撤权事件的形状，onRevoked 的入参（守 C-09）。 */
export interface PermissionRevokedEvent { readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly grantId: string }
```

相对 §2.4 的补正，随 `113-3A` 同步改回总规范：

- `PermissionSubject` 加 `{ kind: "workflow"; workflowId?: string }`。§2.3 把工作流列为跨时间模块，但 §2.4 的主体里没有它。
- 区分两种 MCP：`{ kind: "mcp"; serverId }` 指 Molis 调用的外部 MCP 服务，`{ kind: "mcp_client"; clientId }` 指从外部接进来调 Molis 的客户端（如 Claude Code，`BLIND-14` 的同域默认放行针对后者）。
- §2.4 注释里能力名的举例 `workspace:auto`、`surface:act` 改为 `trust:workspace-auto`、`operate:surface`（第 2.3 节：`workspace:`、`surface:` 下已有插件可声明的权限，平台写入的能力不能和它们同前缀）。
- `browser` 与 `desktop_app` 的主体键记的是**被操作的那个网站或应用**，不是发起操作的 AI；同一作用域里任何 AI 都沿用这条授权。§2.4 已经这样写，这里把含义写明。

`UnifiedPermissionService` 在合同里只是接口；实现归 P 线，落在 `horizontal/project-approvals`（终态是否改名见[终态包清单](end-state-packages.md)第 3 节）。

### 2.3 能力命名表

`permissions.ts` 里给出保留前缀常量 `RESERVED_CAPABILITY_PREFIXES`（`dir:`、`local:`、`asset:edit:`、`space:`、`tool:`、`action:`、`mcp-tool:`、`exec:`、`trust:`、`sessions:`、`operate:`）和下表各项的拼写函数（如 `capability.dirWrite(dirId)`）。`113-3A` 只给常量，不在 SDK 校验里拒绝：现有 Manifest 已经声明 `review:git-worktree`、`surface:browser` 这类平台定义的权限，在这时加拒绝容易误伤。拒绝由 X 线在波 3 把「Manifest 权限在安装时落成长期授权」时加——只拒上面这组保留前缀，`review:`、`surface:browser`、`vcs:run`、`workspace:read` 等平台定义、允许插件声明的权限照常放行。保留前缀已对现有 Manifest 核过：没有插件声明 `dir:`、`local:`、`asset:edit:`、`space:`、`tool:`、`action:`（现有的 `actions:` 不算）、`mcp-tool:`、`exec:`、`trust:`、`sessions:`、`operate:`；项目信任档特意不放在 `workspace:` 下，因为 Coding、Git 已声明 `workspace:read`。

| 能力 | 写法 | 意思 | 通常谁写入 | 语义归哪条线 |
| --- | --- | --- | --- | --- |
| 读目录 / 写目录 | `dir:read:<dir_id>`、`dir:write:<dir_id>` | 项目里某个关联目录可读 / 可读写（按稳定 `dir_id`，不按 inode） | `setDirectoryAccess`、OS 选目录（行为即授权） | P |
| 工作区自动档 | `trust:workspace-auto` | 项目信任档为「高效工作区」 | `setProjectTrustTier` | P |
| 命令 | `exec:<命令前缀>` | 记住某个命令前缀可直接跑 | 审卡「允许（长期有效）」 | P |
| 工具 | `tool:<工具名>` | 如 `tool:git_push`（`C-08` 外部写） | 审卡 | P |
| 动作 | `action:<capability_id>` | 记住某个外部 / 破坏性动作（`C-08`）的长期允许或显式拒绝 | 审卡 | P |
| 外部 MCP 工具 | `mcp-tool:<server_id>:<tool_name>` | 按 `(scope, server_id, tool_name)` 记住 | 审卡、加 MCP 服务 | P |
| 操作网页 / 桌面应用 | `operate:surface` | 主体键是 `browser:<origin>` 或 `desktop_app:<bundle_id>`；含 `scroll`/`drag`/`hover`，忽略 `#hash` | 侧栏点允许 | P |
| 外部 AI 会话 | `sessions:read` | 「外部 AI 会话」单开关 | 设置开关 | P |
| 本机文件 / 网络 | `local:files`、`local:network` | 插件代码直接碰文件系统 / 自行联网（§3.4） | 安装时问一次 | X（拦法），P（记账） |
| 跨空间总开关 | `space:cross` | 作用域 `partition:personal`，主体键 `space:personal` | 个人空间「空间配置」 | P（语义），U（界面） |
| 跨空间勾选 | `space:use:<partition_id>`、`space:use:all` | 勾选即双向长期（`D-13` 修订版）；`all` 含以后新建的个人项目 | 同上 | P、U |
| 修改权 | `asset:edit:skill:<id>`、`asset:edit:character:<id>`、`asset:edit:judgment-rule:<id>` | 「谁能修改」；默认只有本人 | 设置里的「谁能修改」 | P（服务），A（资产） |
| 审查种类 | `review:<kind>` | `109-2` 引入的插件审查种类权限 | 安装即授予 | X |
| 插件声明的权限 | 插件自己的串，如 `storage:private`、`todo:read`；平台定义、允许插件声明的 `vcs:run`、`review:<kind>`、`surface:browser` 也在这一类 | Manifest `permissions[]`；`109-2` 起「安装即授予」，`113` 起落成 `plugin:<uuid>` 的长期记录，卸载重装不清；不得使用保留前缀（X 波 3 起拒） | 安装 | X（安装落账与拒绝），P（服务） |

### 2.4 调用主体与效应

放进 `permissions.ts`，与权限类型同处，因为 `check()` 的输入就由它们推出：

```ts
/** 宿主签发的调用主体（C-05），永不从输入读。 */
export type CallPrincipal =
  | { readonly kind: "human"; readonly entry: "workbench" | "desktop" | "cli" }
  | { readonly kind: "assistant" }
  | { readonly kind: "coding" }
  | { readonly kind: "subagent"; readonly parent_run_id: string }
  | { readonly kind: "schedule"; readonly task_id: string }
  | { readonly kind: "workflow"; readonly workflow_id: string }
  | { readonly kind: "plugin"; readonly plugin_uuid: PluginUuid }
  | { readonly kind: "mcp_client"; readonly client_id: string }
  | { readonly kind: "system" };
/** 全仓唯一的「是不是本人直接操作」判断，取代 9 处口径不一的 isPerson。 */
export function isDirectHuman(principal: CallPrincipal): boolean;
export function permissionSubjectOf(principal: CallPrincipal): PermissionSubject;
export type EffectClass = "read" | "local_write" | "exec" | "external_send" | "destructive";
```

`113-3A` 不往 `ActionCallContext` 上加字段、不改 `ActionMetadata.effect` 的类型（改了就得同时改 40 个构造点、500 多个测试和 22 个读取文件）。字段换上去走波 1 窗口的 M-PRN 与 M-EFF（第 4 节）；M-EFF 是把现有三值 `effect` 原地换成 `EffectClass`，不是并排再加一个。

### 2.5 刷新、失效与分页原语

新文件 `packages/contracts/src/platform/refresh.ts`，新子路径 `./platform/refresh`。按总规范 §5.7.1 照搬 `PluginRefreshPolicy`（`manual`/`event`/`interval`/`push`）、`PluginRefreshInput`、`PluginRefreshOutput`、`InvalidateTarget`，另加：

```ts
export type InvalidateTopic = "self" | "home" | "overview" | "search" | "mainline" | "badges" | `view:${string}`;
/** 统一游标分页：页大小由插件定，平台不设业务上限。 */
export interface PageRequest { readonly cursor?: string; readonly page_size?: number }
export interface Page<T> { readonly items: readonly T[]; readonly next_cursor: string | null }
```

不在 `113-3A` 的：`services.ui.invalidate(target)`、`host.onRefresh()` 的方法签名（改 `PluginHostServices` 与前端帧接口，归波 3 的 `S01..S22` 契约 PR）；`BlobHandle` 与流式路由的形状（总规范没定形，等 S 线波 2 设计好按第 7 节提请求）；现有各套 `cursor`/`limit` 页改成 `PageRequest`/`Page<T>`（随 S 线改各自底座时一起改）。

### 2.6 Manifest `local_access`

`plugin-manifest.ts` 的 `PluginManifest` 加：

```ts
/** 插件代码要直接读写本机文件、或自行联网时声明；安装时问一次，同意即记 local:files / local:network 长期授权（§3.4）。 */
local_access?: { readonly files?: boolean; readonly network?: boolean; readonly reason_text: TextRef };
```

SDK `manifest.ts` 接受并校验它的形状。`113-3A` 合入后没人读它，行为不变；X 线波 3 落拦法与安装时那一问，U 线照它做安装确认与「权限与放行」页。

### 2.7 文件清单与规模

| 文件 | 改什么 |
| --- | --- |
| `packages/contracts/src/platform/plugin-identity.ts` | 新增，约 50 行 |
| `packages/contracts/src/platform/permissions.ts` | 新增，约 250 行（§2.4 类型、补正、能力表、主体、效应、拼写函数） |
| `packages/contracts/src/platform/refresh.ts` | 新增，约 80 行 |
| `packages/contracts/src/platform/plugin-manifest.ts` | 加 `local_access`；`PLATFORM_ID_PREFIX` 移到身份文件后从这里转出 |
| `packages/contracts/package.json` | 三个新子路径 |
| `packages/plugin-sdk/src/plugin-uuid.ts`、`packages/plugin-sdk/src/index.ts` | 新增与转出 |
| `packages/plugin-sdk/src/manifest.ts` | 接受 `local_access`（SDK 不拒未知顶层键，只有 `kind: "content"` 例外，所以对现有插件零影响）；**不**加保留前缀拒绝 |
| `tooling/gates/api/` | `pnpm api:update` 生成三份新快照，改 `contracts/platform/plugin.txt` 与 `plugin-sdk/index.txt` |
| 测试 | 一个合同单测文件，只测行为：`isPluginUuid`、`subjectKeyOf`、`permissionScopeKey`、`isDirectHuman`（不锁文案、不数行数） |
| 文档 | `docs/system/CONTRACT-CHANGES.md` 第 8 节一条；`docs/system/GLOSSARY.md` 加 `plugin_uuid`、统一权限服务、`CallPrincipal`、`EffectClass`；`docs/system/PACKAGE-BOUNDARIES.md` 新开一节写入[终态包清单](end-state-packages.md)与五条主链（总规范 §7.1 要求；第 7 节现行清单表不动，因为 `scripts/gates/package-inventory.mjs` 固定了它的 11 列表头并要求行数正好等于现有工作区包）；`skills/molis-plugin-dev/` 里 `local_access` 与能力名的写法；总规范 §2.4 的三处补正 |

合同包里新函数都写短（20 行以内），避免碰到 G1 之后仍在的 `contracts-purity` 门禁（它数合同包里 20 行以上的函数，新文件从 0 起）；用到 `crypto` 的 `mintPluginUuid` 本来就放在 SDK。合计约 15 个文件、净增约 700 行，没有删除。**`113-3A` 本身不要求任何线改自己的文件。** 要各线同步改的是第 4 节的窗口 PR；它们在波 1 里串行合，那时别的线还没开写。

## 3. 要删的类型：删什么、谁删、何时

规则：删除不能先合，所以都由「拆掉那段行为」的线在自己 PR 里删合同与全部消费者，合同台合审；涉及几百个测试夹具的，由统筹约窗口（第 4 节）。

| # | 要删的 | 现在在哪 | 换成 | 谁删、何时 | 要跟着改的消费者（按线） |
| --- | --- | --- | --- | --- | --- |
| 1 | `PLUGIN_ID_PATTERN`、`HOST_PLUGIN_ID_PREFIX`、SDK `PLUGIN_ID`、`isPluginId` | `contracts/.../plugin-manifest.ts`、`plugin-sdk/src/plugin-id.ts`、`role-template.ts`、`modules/characters.ts`（`pack`） | `PLUGIN_UUID_PATTERN`、`isPluginUuid`；保留前缀检查换成「不得占用内置登记里的 UUID」 | C，波 1 窗口 M-ID（X、T 合审，同 PR 改写 `S-reserved-host-prefix` 及其拒绝测试） | X：`apps/local-host` 4 个文件、`packages/plugin-runtime`（`install-identity.ts` 等）；A：`modules/characters`；T：该不变量的测试 |
| 2 | Manifest `plugin_id` 字段名 | `PluginManifest` | `plugin_uuid` | C，M-ID（按类型改名，不盲替换） | 引用 `PluginManifest` 的 312 个文件：X（`apps/local-host` 96、`plugin-runtime` 36、`ui-host` 2）、B（内置 20、官方集成 4）、U（`apps/workbench` 5）、A（`modules` 3）、测试 141、`tooling`/`examples` 3 |
| 3 | 签名与发布者信任：Manifest `publisher`、`PluginTrustLevel`/`PluginTrust`、`PluginPublisherPin`、`PluginPackageBundle.signature`/`publisher_key`、`PluginPackageSigner`、`localPackageSignAction`、记录上的 `publisher_signature`/`publisher_trust`、`CHARACTER_PUBLISHER_SIGNATURE`、成果与连线的 `binding_signature`、`kit`/`skills` 的 `publisher_key_id` | `plugin-trust.ts`、`plugin-package.ts`、`plugin.ts`、`modules/characters.ts`、`modules/artifacts.ts`、`plugin-wiring.ts`、`services/kit.ts`、`services/skills.ts` | 无；展示层可选 `official?: true` 只来自内置登记 | X，波 2（`113-5` ①），合同删除、全部消费者与夹具在窗口 W2 一个 PR 里原子合入；同 PR 去掉 `server/src/sync/protocol.rs` 命名空间里的发布者字段 | `publisher_signature` 213 个文件（`apps/local-host` 73、其他 apps 10、`horizontal` 4、`modules` 2、插件 3、`plugin-runtime` 14、测试 103）；`publisher_trust` 76；夹具里的 `publisher: {` 测试 241、源码 43。A 改角色与 Skill 的签名字段，X 改连线签名 |
| 4 | 插件版本：Manifest `version`、`upgrade_compatibility`、`comparePluginVersions`、`sandboxUpgradeFields`、`sandboxUpgradeOperation`、库声明 `upgrades`、`PluginDatabaseApproval` | `plugin-manifest.ts`、`plugin-sdk/src/manifest.ts`、`sandbox-manifest.ts`、`sandbox-actions.ts`、`plugin-database.ts`、`plugin.ts` | 无；升级即新插件，迁移走 `supersedes` | X，波 3（`113-5` ④），夹具在窗口 W3；库 `upgrades` 由 S 随分库原语删 | `upgrade_compatibility` 74（测试 65）、`comparePluginVersions` 9；S：`packages/storage` |
| 5 | 安装身份：`install_id`、`installation_generation`、`manifest_digest`、`plugin_install_id`、`ActionCallContext.owner` 里的这两项、`109-2` 新加的 `calling_install_id`、`kit-report` 的 `plugin:<install_id>` | `plugin.ts`、`actions.ts`、`plugin-installations.ts`、`plugin-trust.ts`、`services/surface-composition.ts` 与另外约 14 份合同 | `plugin_uuid` | X，波 3（`113-5` ④）；P 同期把授权键改为 `plugin:<uuid>`；S 把 `109-3` 按 `install_id` 存的密钥与提示词改按 `plugin_uuid` | `installation_generation` 290 个文件（`apps/local-host` 84、`horizontal` 13、`plugin-runtime` 20、插件 6、`apps/workbench` 5、测试 160）；`install_id` 约 900；`manifest_digest` 101 |
| 6 | `capabilities.consumes` 与 `capabilities:call`、SDK 里「用到的必须列进 consumes」检查 | `plugin-manifest.ts`、`plugin-sdk/src/manifest.ts`、`sandbox-manifest.ts`、`skill-folder.ts`、`modules/workspace-writers.ts` | 无；同域默认放行（`scope_default`） | P，波 2（`113-3` ①），合同删除、全部消费者与夹具在窗口 W2 一个 PR 里原子合入 | 符号级 25 个文件（`apps/local-host` 4、插件 3、测试 18）；夹具里的 `consumes: [` 测试 226、源码 34。`HOST_SERVICE_PERMISSIONS` 在 `apps/local-host/src/plugin-service-permissions.ts`，文件名属 X 的 `plugin-*` 前缀，由 P 删、X 合审 |
| 7 | 授权与委托碎片：`services/agent-authorizations.ts`、`agent-task-grants.ts`、`agent-delegations.ts`、`agent-delegation-actions.ts`、`platform/action-delegation.ts`、SDK `action-delegation*.ts`；`lifetime: "work"`、`expires_at`；审卡 `remember: "session" \| "app-this-round"` | 同左；`services/agent-host-reviews.ts`、`services/assistant-subtasks.ts` | `platform/permissions` 的三口；HTTP 改 `lifespan?: "permanent" \| "once"` | P，波 2～3（`113-3` ②③） | 各文件消费者合计约 60：`apps/local-host` 约 36、`apps/workbench` 6（U 合审）、`horizontal/agent-host` 约 11（与 R 分文件，第 8 节第 4 条）、`horizontal/project-approvals` 3、插件 9（B 合审）、`apps/mcp` 2、`apps/cli` 1、测试约 31 |
| 8 | 旧效应：`ActionMetadata.effect` 的三值、`IRREVERSIBLE_ID`、`withActionEffect`、`actionEffect` 推测；`read_only_effects` | `platform/actions.ts` | 同名字段原地改成必填 `effect: EffectClass` | 前四项在波 1 窗口 M-EFF 一次换完（C、P 合写，同 PR 改全部读取方）；`read_only_effects` 由 P 在波 2 删 | `actionEffect(` 非测试 22 个文件（`apps/local-host` 11、`horizontal/agent-host` 6、`packages/kernel` 2、`horizontal/surfaces` 2、`horizontal/evaluation` 1）；`read_only_effects` 15 |
| 9 | 旧主体：`actor_kind`、`direct_person_entry`、9 处 `isPerson` | `platform/actions.ts`、`platform/action-source.ts` | 必填 `principal: CallPrincipal` 与 `isDirectHuman()` | 新字段在波 1 窗口 M-PRN 加；旧字段由 P 在波 2 删 | 构造点约 40（`apps/local-host` 38）、测试约 534；读取点由 P 逐个换 |
| 10 | 闭集锁：`additionalProperties: false`、`closedObjectSchema` | 全仓；`platform/closed-object-schema.ts` | 无（已声明字段的类型与必填照查，多出的字段宽容忽略） | 波 1 窗口 M-AP | 406 个文件 |
| 11 | 版本注解与格式号：`/* @version */`、Manifest `schema_version`/`host_api_version`、包格式 `schema_version` | 全仓 | 无；`product.release`（桌面二进制更新确认页要用，`D-40` B）保留 | 波 1 窗口 M-VER（G1 先删 `tooling/versions.json` 与读它的脚本） | 581 个文件带注解；Manifest 两个字段在测试约 300、源码约 160 |
| 12 | 动作版本：动作 `version` 字段、`@N` 引用与 `ExactActionReference` 的版本、`output_schema`、事件 `type_version`、MCP 工具名 `__vN` | `platform/actions.ts`、`action-client.ts`、`plugin-events.ts`、`apps/mcp/src/action-tools.ts` 与全部动作定义 | `capability_id` + 提供方 `plugin_uuid`；同名 MCP 工具以 `__<uuid8>` 区分 | 波 3 窗口 W3，在 X 改完 `CapabilityRegistry` 主键之后 | `@N` 546 个文件（代码约 190 处）；`output_schema` 392；`type_version` 104；`__vN` 58（生成处只有 1 个）|
| 13 | 来源分类与执行轨：`PluginKind` 的 `native`/`app` 之分、`PluginDefinition.execution`（`host`/`sandbox`）、`databases.project`/`databases.home` | `plugin-manifest.ts`、`plugin.ts`、`plugin-database.ts` | 单扩展进程、全员 `databases.partition` | X 波 3（`113-5` ②），S 波 2～3（`113-4` ①） | X 与 S 自己的宿主、存储代码；B 六个迁库插件 |
| 14 | 旧失效接口：`UiPluginClientHost.invalidateView()`、`watchRevision()`、无参 `services.ui.invalidate()` | `platform/ui.ts`、`platform/plugin-host-services.ts` | `host.invalidate(InvalidateTarget)`、`host.onRefresh()` | 新接口进波 3 `S01..S22` 契约 PR；旧接口由 U、B 在波 4 适配完删 | U：`apps/workbench`；B：20 个插件 |
| 15 | Skill、角色、判断规则的版本与草稿 / 发布：`modules/characters.ts`、`services/skills.ts`、`skill-ref` 的 `id@version`、`modules/functions.ts` 的发布态 | 同左 | 只留最新版 + `asset:edit:*` | A，波 3（`113-5`/`113-6`） | A 的模块；U 的版本界面（波 4 下线） |
| 16 | `SUP-01`/`SUP-03`/`SUP-07` 点名的合同字段：项目说明长度上限、`user_confirmed`、审批规则必填原因与修订比对 | `modules/project-guidance.ts`、`modules/runtime-project-context.ts`、`services/project-approvals.ts` | 去掉 | A（`SUP-01`）、P（`SUP-03`、`SUP-07`） | 各自模块与测试 |

`109-3` 已经删掉的不再列：`project_reach`、`readable_project_ids`、`runtime.dual_instance`、权限的 `required`、`PluginRegistration.runtime`、`project_rows`、`artifact_join`（合入后由合同台核对一次）。

## 4. 机械窗口：全仓一次性改动的范围与时机

窗口内只合这一个 PR；脚本连同运行记录写进 PR 描述；别的线可以照常在本地写，只是不合。每个窗口 PR 改完都跑 `pnpm api:update`（动作快照门禁退役前还要跑 `pnpm actions:update`）。

| 窗口 | 改动 | 估计触及文件 | 前置 | 执行 |
| --- | --- | --- | --- | --- |
| **W1-a** M-VER | 删 `/* @version */` 注解（值留下，如 `version: 1`）、Manifest `schema_version`/`host_api_version`、包格式号；`product.release` 不动 | 约 900 | G1 已删 `tooling/versions.json`、`generate-versions.mjs`、`initial-versions.mjs`、`version-declarations.mjs`、`content-versions.mjs` 与合并驱动里的版本规则 | G 出脚本里门禁那一半，C 出合同那一半，合成一个 PR |
| **W1-b** M-AP | 删 `additionalProperties: false` 与 `closedObjectSchema`；快照重生成 | 约 410 | 无 | C |
| **W1-c** M-ID | Manifest `plugin_id` → `plugin_uuid`（按类型改名）；内置与官方集成插件的反向域名换成固定 UUID（按一张旧名→新值对照表替换字面量，不按前缀替换，因为 `io.molis.work.` 前缀也出现在类型名和语言键里）；`calling_plugin_id` → `calling_plugin_uuid`；删反向域名正则，保留前缀检查换成内置 UUID 名单检查并改写 `S-reserved-host-prefix`。**不**合并 `provider_id`（X 波 3） | 约 1,000（测试约 780） | 读 Manifest `plugin_id` 或反向域名前缀的门禁要么 G1 已删，要么本 PR 里一起改：`plugin-name-exceptions`、`translations.mjs`（按 `plugin_id` 键找语言文件主人）、`check-package-boundaries.mjs`（要求 `io.molis.work.integration.` 前缀）、`plugin-styles`、`artifacts-platform-ui`、`page-assets-measure`；本窗口跑完重建开发 Home（零迁移） | G 出门禁那一半，C 出合同与替换那一半，合成一个 PR；X、T 合审身份检查 |
| **W1-d** M-EFF | 现有 `ActionMetadata.effect` 原地改成必填 `EffectClass`，每个动作写明；按现有值推：`read`→`read`，`write`→`local_write`，起进程的→`exec`，`irreversible` 逐个分到 `external_send` 或 `destructive`（清单列在 PR 里）；同 PR 改完 22 个 `actionEffect(` 读取文件与 `withActionEffect` 调用，删 `IRREVERSIBLE_ID` 推测（判断「不可逆」改用一个 `external_send \|\| destructive` 的小函数） | 动作定义所在的约 150 个文件 + 22 个读取文件 + 测试 | P 线主会话在波 1 到位，并看过 `irreversible` 的分法 | C 与 P 合写 |
| **W1-e** M-PRN | `ActionCallContext` 加必填 `principal`，按 `audience` + `actor_kind` + `direct_person_entry` 推 | 约 40 个构造点 + 约 534 个测试 | P 线确认推法 | C 跑脚本，P 合审 |
| **W2** | X 去签名（第 3 节第 3 行）；P 删 `consumes`（第 6 行）。各是**一个原子 PR**：合同删除 + 全部消费者 + 夹具一起合（`publisher` 在合同里是必填、SDK 还要求 `publisher.signature`，夹具和合同分开合哪边先都会红） | 约 280 + 约 260 | C 在波 2 第一天先合自己的 SDK 长度条数硬拒删除 PR（同碰 `plugin-manifest.ts` 与 SDK `manifest.ts`）；之后两个 W2 PR 串行 | X、P 各出各的，C 合审 |
| **W3** | 去插件版本（第 4 行）的夹具；动作 `version`/`@N`/`output_schema`/`type_version`/MCP `__vN`（第 12 行） | 约 600～800（含文档约 300） | X 已改 `CapabilityRegistry` 主键；MCP 改名先问用户（第 9 节第 4 问）并写进 `docs/releases/CHANGELOG.md` | C 跑脚本，X 合审 |

W1-d、W1-e 如果用户不同意并进波 1，就挪到 W2 开头，P 线核心 PR 要等它。

## 5. 波 3 的 `S01..S22` 契约 PR 怎么拆

全是新增可选块（未声明即零参与），由 C 与 X 一起出，按消费线拆四个，各自先合，实施叠在后面：

| PR | 场景 | Manifest 块与接口 | 主要消费线 |
| --- | --- | --- | --- |
| 契约 ① 刷新与聚合 | `S01`～`S04`、`S09`、`S15` | `home`、`search.sources`、`overview_projection`、`mainline`、`attention`、`badges`、`events`（`from_plugin_uuids`，去 `type_version`）；`services.ui.invalidate(target)`、`host.onRefresh()`、`host.refresh.requested`、`molis-work:view-refresh` | S、U、B |
| 契约 ② 外壳与界面 | `S05`、`S10`、`S11`、`S19` | `capture`、`settings`、`ui.icon`/`ui.assets`/`ui.views[].toolbar_actions`/`keep_alive`/`deep_link_aliases`、`onboarding_intakes`、`adopts` | U、B |
| 契约 ③ 能力与助理 | `S06`、`S12`、`S14`、`S18`、`S20`、`S22` | `context_providers`、`actions[].invalidates`、`agent` 角色模板、`memory_scene`、`supersedes`/`migration_action`/`services.migration`、`work_terminals`、`action_scenes`、`acceptance`、`ui.help`、`state_machines`、`observation`；`find-capabilities` 返回 `{ plugin_uuid, name, official, summary, capabilities }` | X、K、A |
| 契约 ④ 数据与连接 | `S07`、`S08`、`S13`、`S16`、`S17`、`S21` | `artifacts`（`visibility` 合并 `process_items`）、`file_handlers`、`data_export`、`scheduling`、`sync`/`push`（`{ plugin_uuid, collection_id }`）、`ports`、`placement`、`integrations`/`connection_services`/`local_tools`/`image_generation` | S、N、B |

每个约 6～12 个合同文件。旧钩子（`pageClient`、`personalTaskCaptureRoute`、`settingsClient`、`INTEGRATION_DRIVERS` 等）由实施线在适配完后删，不在契约 PR 里删。SDK 里 Manifest 那 30 多处长度与条数硬拒（`L1`/`L2`）是 C 自己的文件、没有外部消费者，C 在波 2 单独一个删除 PR 拆掉。

## 6. 与在途 `109-2`/`109-3` 的交叠与先后

- **先后**：`113-3A` 在 `109-1`～`109-3` 全部合入、G1 合入之后才开（`D-54`、波 1 开闸条件）。两边都改 `plugin-manifest.ts`、`plugin-trust.ts`、`plugin-registration.ts`、`actions.ts`、`plugin-database.ts`、`plugin-sandbox.ts`、`plugin-host-services.ts` 与 SDK 的 `manifest.ts`、`sandbox-manifest.ts`，所以 `109` 合入前合同台不在 main 路径上写任何代码；`109-2` 的合同设计还在改，合入后合同台按最终 diff 重核本稿第 2、3 节的行号与字段。
- **`109` 新加、`113` 要改的**：
  - `ActionCallContext.calling_install_id`：`113` 删安装号后由 `calling_plugin_uuid` 代替（第 3 节第 5 行）。
  - `services.vcs` 与 Manifest `vcs`、权限 `vcs:run`：`109-2` 只给「安装信任为宿主构建」的插件（其设计稿 E5）。`113` 去掉信任分级后要换一种给法，X 线波 2 去签名时一起改；外部插件能不能用、用之前要不要问，见第 9 节第 3 问。
  - Manifest `reviews` 与权限 `review:<kind>`：属于平台定义、允许插件声明的权限，**不**进保留前缀（第 2.3 节）；Git、Coding 现在就声明它，SDK 按插件自己的 `reviews.kinds` 核对。
  - 插件密钥与提示词按 `install_id` 登记（`109-3` 设计稿 4.2⑥）：`113` 要求卸载重装不丢授权，按 `install_id` 存的东西重装后会对不上，S 与 X 在波 3 改按 `plugin_uuid`。
  - 新合同文件 `plugin-vcs.ts`、`plugin-reviews.ts`、`partition-library-declarations.ts`：合入后归合同台，列入[终态包清单](end-state-packages.md)的合同包说明。
- **`109` 已经替 `113` 删掉的**：`project_reach`、`projects:reach`、双实例、权限 `required`、目录类插件 `runtime: { scope: "home" }`、`project_rows`、`artifact_join`。`113` 各线清单里有这些的，按 `109` 合入后的树划掉。

## 7. 各线最可能提的合同请求与提法

| 线 | 最可能要的 | 大约何时 |
| --- | --- | --- |
| S | `BlobHandle`、流式 / NDJSON 路由声明、各底座（总览、搜索、到期、导出、`owner_files`）改用 `PageRequest`/`Page<T>`、成果与过程项合表的 `visibility`、单表定时 | 波 2 |
| P | 第 3 节第 7～9、16 行的删除与改形（审卡 `lifespan`、`overview_grants` 退场、`user_confirmed`）；目录两层的 `dir_id` 形状 | 波 2～3 |
| X | 第 3 节第 3～5、12、13 行；`PluginHostServices` 改异步 RPC；目录与选单里的 `official?: true`；`find-capabilities` 结果形状 | 波 2～3 |
| K | `platform/plugin-builder.ts` 改为创作台新三支柱的合同（Advanced Settings、沙箱调用） | 波 2～4 |
| N | `services/connector-host.ts`、`platform/integration-drivers.ts` 去封闭名单；搜索源合同改分页 | 波 2～3 |
| U | `platform/dom-events.ts` 新事件（跑 `pnpm api:update`）、`platform/ui.ts` 失效接口、设置收三层、`HostSurfaceDescriptor` | 波 3～4 |
| A | 第 3 节第 15、16 行；唯一 `EntityRef` | 波 3 |
| R | 换包后 `services/agent-host*.ts` 跟着变的形状 | 波 3 |
| B | 一般不需要：插件自己的 `contract.ts` 不在合同包里；要新 Manifest 块就等第 5 节的契约 PR | — |

**提法**：在 #1743 C 线那条登记评论下回复（或在本组会话的共享笔记目录放一份），写五行：

```text
线 / 编号：S · 113-4 ③
类别：新增 | 改形状 | 删除 | 新增必填
合同文件：packages/contracts/src/platform/refresh.ts
草案：（TypeScript 片段）
消费者与时间：哪些包会用、哪天要
```

合同台一个工作日内答复：**新增**由合同台出只改合同的小 PR 先合；**改形状、删除、新增必填**由提请求的线在自己 PR 里改，合同台按字段登记租约并合审。

## 8. 并行时不互相等、不互相撞的规则

1. **合同租约按字段登记**：改形状、删除、加必填的 PR 开出前，在 #1743 C 线登记评论里写上要动的「合同文件 + 字段 / 类型名」；同一个字段同一时间只有一个租约，同文件不同字段可以并行，后合的一方负责同步。新增类的小 PR 不占租约。
2. **快照冲突不手合**：`tooling/gates/api/`、`tooling/gates/actions/` 冲突一律 `pnpm merge:regenerate`；G 线退役动作快照门禁后只剩 API 快照。
3. **窗口由统筹在 #1743 提前约**：W1 五个、W2 两个、W3 一个；窗口里只合那一个 PR。
4. **`horizontal/agent-host` 两线共写，按文件分、按先后排**：R 线只动换包所需的 `vendor/prologue-sdk/` 与适配层；P 线的删除（委托账本、精确参数记忆、审批 TTL 等适配文件）在 R 的换包 PR 之前合，P 接 Prologue 新权限 Port 的薄适配器在换包之后写。两边动同一个文件时，后合的一方先同步。
5. **`apps/local-host` 按文件前缀分**：`plugin-*` 与装配根归 X，`connector-*` 归 N，`*-authority`/`*-policy`/`*-grants` 归 P，存储与 Home 入口归 S；动别人的文件先提小请求（批次文件「必须串行的卡点」）。其余文件批次文件没分，本稿建议按主题归 A，与第 7 条一起登记。
7. **本稿提议、批次文件里还没有的归属**，波 2 开闸前由统筹在 #1743 确认登记：`apps/mcp`、`horizontal/sessions`、`horizontal/runtime-host` 归 P；`packages/ui-host` 归 U；`tooling/plugin-cli`、`server/src/sync`、`apps/sync-worker` 归 X；`apps/cli`、`apps/server` 归 Z；`apps/local-host/src/plugin-service-permissions.ts` 由 P 删、X 合审。
6. **测试目录 `tests/`**：各线只改测自己代码的测试；跨线批量改测试只在窗口里做。

## 9. 要用户拍板的点（大白话）

1. **合同改动的先后规矩。** 现在写的是「别的线要改合同，先由合同台单独合一个小 PR」。加新东西可以这样，但「删掉一个字段」或「加一个必须填的字段」，单独先合会让主分支编译不过。我想改成：这两类跟着要用它的那条线的 PR 一起改，合同台一起审，同一份合同文件同一时间只批一个。行吗？
2. **波 1 的大扫除窗口从三项扩到五项。** 原来是去版本注解、去「多一个字段就拒」两项，加上插件身份换成 UUID 共三项；我想再加两项：每个动作写明「会不会改东西、改到哪一级」，每次调用写明「是谁发起的」。这两项都能从现有字段机械推出来，放进波 1，后面权限那条线就不用再停一次全仓。代价是波 1 多两个 PR、多一两天，而且管权限的那条线要在波 1 就开工（帮着定「会不会改东西」怎么分）。同意吗？
3. **Git 执行服务给谁用。** `109-2` 做的受限 Git 服务（只能跑白名单里的命令）现在只给官方插件。`113` 取消「官方 / 外部」的区别后，外部插件声明了也能用。要不要像「直接用本机文件 / 网络」那样，在安装时问一次？我的建议是问一次。
4. **外部 AI 工具里看到的 Molis 工具名会变。** 比如 Claude Code 里现在叫 `molis_work_v1_action_goals.state.read__v1`，波 3 以后末尾的 `__v1` 会去掉（总规范已定）。按合同规则，改外部在用的名字要再问你一次：确认在波 3 改吗？
5. **`modules/` 和 `horizontal/` 两个目录要不要合成一个。** 总规范把这两层叫「人为双层」。我建议这次不合目录：合了几乎每个 import 都要改，换来的只是名字统一；只把那五个只有一个使用者的小包并掉（详见[终态包清单](end-state-packages.md)）。同意吗？

交统筹定（不必问用户）：`horizontal/project-approvals` 升级成统一权限服务后改不改名（建议改成 `horizontal/permissions`，在 P 线核心 PR 里一次改完）；W1 五个 PR 的合入顺序（建议 M-VER → M-AP → M-ID → M-EFF → M-PRN）。

## 10. 预演说明

本稿写作期间没有在任何分支上写 `113-3A` 的实现代码，第 2 节的类型都是草案。`109` 合入后，合同台先在本地分支照第 2.7 节做一遍未合入的预演，确认新增合同对仓内零影响，再开 `113-3A` 的 PR。
