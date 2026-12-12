# 第 113 批 `113-3A` 合同与身份设计稿（C 线 · 波 0）

状态：波 0 设计稿，已按第 109 批合入后的 main 重核（2026-11-30，C 线合同台；2026-11-30 补上游 #198、#199 换包清单与离线恢复句柄的排期和用户裁决〔第 2.2 节〕，以及 W1-d、W1-e 清单〔第 4.1 节〕；2026-11-29 并入波 0 对账后的用户裁决、各线合同请求与线表调整，见第 11、12 节与第 7、8 节；对接上游 Prologue 的换包要点见第 2.2 节）。本稿只是设计，没有改 `packages/` 下任何代码；实现在 `113-3A` 的实施 PR 里。

依据：[总规范](spec.md) §2.2–§2.4、§3.1–§3.4、§5.7、§7.1；[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)的 `113-3`、`113-5` 两行与[并行执行方案](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)；[合同变更流程](../../docs/system/CONTRACT-CHANGES.md)。代码现状基于 main `75892d881c`（第 109 批 #2371 合入后）。文中的文件数、处数是开工时盘点，只用来估工作量和排窗口，不是验收数字。配套的[终态包清单](end-state-packages.md)回答「做完后有哪些包、五条主链落在哪」。

## 0. 先说结论：十一个关键决定

1. **波 1 的合同 PR（`113-3A`）只做新增，不删不改。** 它加五份新合同（插件身份、统一权限服务、刷新与分页、Manifest `local_access`、资产引用 `AssetRef`）和对应 SDK 工具，仓内现有代码一行不用跟着改。所以它小、能一天合入，不会让任何线等它改自己的文件。
2. **「main 上有 `plugin_uuid`」靠同一波的机械窗口兑现，不靠合同 PR。** 把 Manifest 的 `plugin_id` 改名为 `plugin_uuid`、把内置插件的反向域名换成固定 UUID、把「保留前缀」检查换成「在内置 UUID 名单里」，是约 1,000 个文件的机械改动（其中测试约 780 个）。它放进波 1 第 ③ 步的窗口，和 `/* @version */`、`additionalProperties: false` 两项一起，各一个 PR 串行合。波 1 本来就不合别的代码 PR，所以没人被它撞。动作提供方 `provider_id` 的合并不在这里做（它今天还按信任级别取不同的值，合并会改运行期身份），留给 X 线波 3 与删安装号一起做。
3. **身份类型用普通字符串，不用品牌类型。** `PluginUuid` 是 `string` 的别名，配一个 `isPluginUuid()` 校验。品牌类型会让几百个测试夹具都要加断言转换，收益只是编译期多一层保险，不值。
4. **删除和「新增必填字段」跟着实施线的 PR 一起改合同，合同台合审。** 批次文件写的是「别的线要改合同，先由合同台单独合一个只改合同的小 PR」。新增可以这样做，但删一个字段、或加一个必填字段，单独先合会让 main 编译不过。所以分两类：纯新增由合同台先合；删除、改形状、加必填，由要用它的线在自己 PR 里连同全部消费者一起改，`packages/contracts`、`packages/plugin-sdk` 的改动由合同台合审，并在 #1743 按「合同文件 + 字段」登记租约，同一个字段同一时间只批一个 PR（第 8 节）。已定（第 9 节第 1 点）。
5. **能力名统一成「前缀:对象」，平台写入的能力用一组保留前缀。** 目录 `dir:`、本机访问 `local:`、修改权 `asset:edit:`、跨空间 `space:`、工具 `tool:`、动作 `action:`、外部 MCP 工具 `mcp-tool:`、命令 `exec:`、项目信任档 `trust:`、外部会话 `sessions:`、操作网页与桌面应用 `operate:` 只能由平台写入；插件在 Manifest 里声明的权限串（如 `storage:private`、`todo:read`，以及平台定义、允许插件声明的 `vcs:run`、`review:<kind>`、`surface:browser`）原样作为能力名记账。保留前缀的拒绝不在 `113-3A` 加，由 X 线在波 3「安装即落账」时加（那时插件声明的权限才会变成长期授权，自封授权才有可能），见第 2.3 节。
6. **调用主体 `CallPrincipal` 与效应 `EffectClass` 在 `113-3A` 只给类型；字段换上去也放进波 1 窗口。** 现有 `ActionMetadata.effect` 已经是三值（`read`/`write`/`irreversible`），不能再并排加一个同名必填字段，所以 M-EFF 是「原地把它改成必填的 `EffectClass`、同 PR 改完 22 个读取文件与 `withActionEffect`、删正则推测」，由 C 与 P 合写；`principal` 是新字段，按 `audience`、`actor_kind`、`direct_person_entry` 机械推出。放进波 1 窗口后，P 线波 2 不必再约窗口改遍 20 个插件和 500 多个测试，波 2 的活也相应变少。波 1 窗口因此从三个 PR 扩到五个，P 线主会话要在波 1 就到位（第 9 节第 2 点，已定）。
7. **`supersedes` 不进 `113-3A`，随波 3 的迁移工具一起落。** 它只依赖 `PluginUuid`，没有哪条线在波 3 之前用它；先放进 Manifest 就会有一个声明了却什么都不做的字段。`local_access` 照总规范 §7.1 进 `113-3A`，因为 X、U、K 三条线在波 2 就要按它设计安装确认、权限页与创作台指引。
8. **刷新与分页只先给原语，不给 Manifest 块。** `PluginRefreshPolicy`、统一 `refresh` 的输入输出、`InvalidateTarget`、游标分页 `{ cursor, page_size }` 进 `113-3A`，供 S 线波 2 做推送底座与分页；`home`、`search`、`badges` 等 22 类 Manifest 块留到波 3 的 `S01..S22` 契约 PR，按消费线拆成四个（第 5 节）。
9. **资产唯一 UUID、别处只存引用：走得通，不用机械窗口。** 固定版本的记录由主人存在自己的库里，序号在同一个库里算；产物放平台按 UUID 存取的文件存放处（只写一次，由平台保证不可变）；成果库只存引用，可以随时从主人重建。多人共享接到同步服务端**现有**的按摘要产物仓，本批就接上，免得同一个人的第二台设备看不到固定版本（第 11.6 节）。全仓唯一的跨库同提交（固定成果，5 个插件）连同 `packages/storage` 的 `ATTACH` 原语整体退役。`AssetRef` 合同进 `113-3A`，各线依次是 S 出原语、A 改成果库、B 改插件，最后同一个 PR 删旧。有代价的地方单列在第 11.4 节；对象移到别的项目时，已固定的版本跟着走（第 9 节第 6 点，用户 2026-11-29 定）。
10. **「不面向用户的提示词」在 113 只落行为，不引入过渡布尔字段 `internal?: true`。** 现行 `override_policy: "protected"` 保持不动，U 线在本批只把这类提示词从设置页列表与导出里隐藏、并保留写入/重置/导入/同步四路拒绝（同时可删已无人使用的 `AgentPromptRevision`）；合同改三类枚举（`editable` / `internal` / `user-owned`）与正文哈希去版本统一留在第 `127-1` 批一次切换（[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)，见第 12.2 节）。
11. **合同请求多一类「放宽」。** 只去掉上限（`maxItems`、`maxLength`、上限检查），不删别处还在引用的导出。这类不会让 main 编译不过，可以像新增一样由合同台先合只改合同的小 PR（第 7.1 节）。

## 1. 现状盘点（开工参考）

| 项 | 现在在哪 | 规模 |
| --- | --- | --- |
| 插件身份 | `PluginManifest.plugin_id`（反向域名，`PLUGIN_ID_PATTERN` 在 `packages/contracts/src/platform/plugin-manifest.ts`，SDK 的 `PLUGIN_ID` 在 `packages/plugin-sdk/src/plugin-id.ts`）；另有 `project_plugin_id` 短名、`install_id`、`installation_generation`、`manifest_digest`、`publisher.signature` 共六套 | `plugin_id` 字段名出现在仓内约 1,760 个文件（测试约 1,070）；`"io.molis.work.*"` 字面量出现在 777 个测试文件、约 150 个源码文件；`plugin_uuid` 0 处 |
| 存储键与路由 | 分区库与 Home 库都按插件 UUID 命名（`<root>/libraries/<plugin_uuid>.db`，contracts 的 `pluginLibraryPath`，第 113 批 S 线落地，`store_name` 已删）；路由 `pluginRouteBase()` 给 `/api/plugins/<plugin_id>` | `/api/plugins/` 字面量在 365 个文件（测试 343） |
| 动作身份 | `capability_id` + `version`，提供方 `provider_id`；快照 `tooling/gates/actions/*.tsv` 1,257 行 | `"x@N"` 引用 546 个文件（代码约 190 处，其余在文档与测试） |
| 权限 | 无统一类型；碎片在 `services/agent-authorizations.ts`、`agent-task-grants.ts`、`agent-delegations.ts`、`agent-delegation-actions.ts`、`platform/action-delegation.ts`、`services/project-approvals.ts`、`platform/plugin-trust.ts`（同意账本）、`platform/plugin-directory.ts` 等；`HOST_SERVICE_PERMISSIONS` 在 `apps/local-host/src/plugin-service-permissions.ts` | `PermissionScope` 等总规范 §2.4 的类型 0 处 |
| 调用主体与效应 | `ActionCallContext`（`platform/actions.ts`）里的 `actor_kind`、`audience`、`direct_person_entry`；`ActionMetadata.effect?: "read" \| "write" \| "irreversible"` 加按能力名猜不可逆的私有正则（W1-d 已删） | `ActionCallContext` 被 588 个文件引用；非测试构造点约 40 处（几乎全在 `apps/local-host`），测试约 534 处 |
| 刷新与分页 | `UiPluginClientHost.invalidateView()`、`watchRevision()`（`platform/ui.ts`）；搜索、文件、资料各有一套 `cursor`/`limit` 页 | `PluginRefreshPolicy`、`InvalidateTarget`、`page_size` 0 处 |
| 版本与闭集 | `/* @version */` 2,280 处（581 文件）；`additionalProperties: false` 2,345 处（406 文件，其中 401 处在 API 快照）；`output_schema` 900 处（392 文件）；事件 `type_version` 366 处（104 文件）；`tooling/versions.json` 2,150 行，被 9 个脚本读 | — |

## 2. 波 1 合同 PR（`113-3A`）落什么

前提：`109-1`～`109-3` 已合入、GA 已合入。PR 只碰 `packages/contracts/`、`packages/plugin-sdk/`、`tooling/gates/api/` 的快照与几份文档，不改任何调用方。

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
/** 平台服务保留前缀，永不与 UUID 冲突。plugin-manifest.ts 原处改为从这里转出，名字与值不变，调用方零改动（不违反「只新增」）。 */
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
| 调用上下文 | `calling_plugin_uuid` 改名 `calling_plugin_uuid` | C，M-ID |
| 权限主体键 | `plugin:<plugin_uuid>` | P，波 2 起写入时直接用 |
| 分区库 | `<partition>/libraries/<plugin_uuid>.db`，取代按 `store_name`（已落地：Home 库同为 `<Home>/libraries/<plugin_uuid>.db`，主人文件 `plugin-files/<plugin_uuid>/`） | S，波 2 分库原语 |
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
/** 主体到主体键：plugin:<uuid> | assistant | scheduled_task:<task_id> | workflow:<id> | system:unbound | mcp:<server_id> | mcp_client:<client_id> | browser:<origin> | desktop_app:<bundle_id> | human */
export function subjectKeyOf(subject: PermissionSubject): string;
/** 撤权事件的形状，onRevoked 的入参（守 C-09）。 */
export interface PermissionRevokedEvent { readonly scopeKey: PermissionScopeKey; readonly subjectKey: string; readonly capability: string; readonly grantId: string }
/** 授权是怎么来的，给「权限与放行」页的「来源」一栏（U 线请求 1）。`GrantOrigin` 两值分不出「安装时同意」和「点了允许」。 */
export type GrantSource = "os_picker" | "ui_toggle" | "install_consent" | "approval_card" | "task_created";
// PermissionGrantRecord 另加两个可选字段：source?: GrantSource；subjectLabel?: TextRef（落账时对象的显示名，原对象不在后照常显示）
// UnifiedPermissionService 另加一个读列表的方法（U 线请求 2）：
listGrants(caller: ActionCallContext, query: { scopeKey?: PermissionScopeKey; subjectKey?: string; capabilityPrefix?: string; effect?: "allow" | "deny" }, page?: PageRequest): Promise<Page<PermissionGrantRecord>>;
```

`GrantSource`、两个可选字段与 `listGrants` 都是新增，照 U 线请求进 `113-3A`；写入方是 P，读取方是 U（波 3）。

**对接上游 Prologue 权限 Port**（2026-11-29 对上游草案的意见，草案在本组共享笔记 `r-line-permission-port-draft.md`）。为让 `horizontal/agent-host` 里的薄适配器（P 写，R 换包之后）只做「按键存取 ＋ 显式拒绝 ＋ 撤销」，`113-3A` 的形状这样定：

- `PermissionGrantRecord` 与 `recordGrant` 的输入加可选 `coverage?: Readonly<Record<string, unknown>>`：上游 SDK 判覆盖用的范围（`match`、`kinds`、`escalation`、`grants`、上传）原样存、原样取，Work 不解读。覆盖判断只在 SDK 的 `approvalCovers` 一处（上游草案方案 B）。
- `recordGrant` 返回 `grantId`（§2.4 已是），适配器把它交回 SDK，刚批准的那一笔被撤时 SDK 能中止它（`C-09`）。
- 作用域只给 SDK 不透明的 `PermissionScopeKey`（`home` / `partition:<id>`），没有 `session` 档。
- 主体：「谁在做」由 Work 从起 Run 时的 `CallPrincipal` 得到，不由 SDK 传；「对什么做」由 SDK 结构化给出，适配器据此算出第 2.3 节的能力名（`tool:`、`exec:`、`dir:`、`mcp-tool:`、`operate:surface`、`action:`）。
- 拒绝：上游 SDK 不认识 Work 的词表，它的形状是 `{ outcome: "deny", why?: 给模型看的说明, detail?: 不透明载荷 }`，SDK 把 `detail` 原样带回。Work 的适配器在 `detail` 里放 §2.4 的 `floorId` 与 `reasonKey`（界面文字键），界面只走键，不用 `why` 的自由文本。
- Work 的 `check` 直接回 allow（`via` 为 `action_as_grant`、`scope_default`、`tier_default`）时，SDK 按普通允许排位：盖不住「逃出沙箱」「沙箱内点名多要」「上传」这几种要专门批准的，它们只有经 `approvalCovers` 判过的候选授权才盖得住。所以 Work 的服务不用、也不应该拿 `scope_default` 去放行这几种。
- `once` 与只活一轮的批准不经 Port、不落盘。审批答复的寿命在 `effects.pendings.answer` 的返回值（`PendingOutcome.lifespan`）上，答复的一方就是 Work 的 `agent-host`，由它当场经 `ObservationSink` 记进工作记录，不需要另加运行事件。

上游第一刀（molis-prologue `d9a966ac`，`permission-port.ts`、`runtime-permissions.ts`）已按上面的形状合入。Work 的适配器这样接：

- `PermissionIdentity.scope` 给 `PermissionScopeKey`；`principal` 给 `subjectKeyOf(permissionSubjectOf(CallPrincipal))`。子代理不给 `deriveIdentity`，沿用父级，与「默认继承父级能力集」一致。`surface` 目标的主体键按第 2.2 节的补正记成被操作的站点或应用（`browser:<origin>`、`desktop_app:<bundleId>`），不是 `principal`。
- **Runtime 级身份给一个不持有任何授权的主体**（如 `system:unbound`）：上游目前在「那一跑没登记身份」时退回 Runtime 级身份去问、去记。Work 这样给，退回时只会落到「问」，不会把授权记到更宽的主体上（`C-11`）。上游下一刀改成提案准备时定身份、查不到就不记不放行之后，这条仍保留，作为第二道。
- `path.rootId` 就是目录库里项目关联目录的稳定 `dir_id`，对应能力 `dir:read:<dir_id>`、`dir:write:<dir_id>`。起 Run 时由 Work 把授权根按 `dir_id` 交给 SDK。没有 `rootId` 的路径（#178 起缺省就是没有这个字段）不可记、也不命中任何长期授权，只批这一次。跨重启不变的根 id（上游 PA-3）直接用 `dir_id`。
- 数据源改写（上游策略主体 `other`）不加第七种目标：Work 的数据源都经动作或工具调用，落在 `tool`/`mcp-tool` 目标与 `action:<capability_id>` 能力上；以后真有不经动作的数据源写入再提。
- `PermissionGrant.why` 是给模型和诊断看的原文，Work 存下但不上界面；界面「来源」一栏用 `GrantSource` 与 `subjectLabel`。

上游后三刀（molis-prologue #178、#180、#183（`859ca4a14`）已合）与上面对得上，Work 这边要跟着做的：

- **撤销（#178）。** `revoke` 撤掉的每条记录都按它的 `grantId` 通知 `onRevoked`，`grantId` 就是 Work 落盘的授权记录 id，重启后不变（SDK 把它随 Effect 落盘，重启后照样命中）。`space:` 一类撤销也这样通知。路径目标没有根时**没有 `rootId` 字段**（不再给空串），适配器不按空串建键。身份改为提案准备时定下、查不到按「问」之后，只有 App 自己不在任何一跑里的提案才用 Runtime 级身份，`system:unbound` 保留作第二道。
- **Work 的 `runTool` 要自己听取消信号（`C-09`）。** #178 时 SDK 撤销或取消一跑不会通知 App 的工具执行器；R4-13 起取消会立刻触发传进来的 abort 信号（见下文 R4-13 一条）。`agent-host` 的 `runTool` 把 SDK 传进来的取消信号接到 ActionService 那次调用上，动作的 `beforeEffect()` 见到已取消就不写。归 P 的薄适配器，T 线补一条「撤销后动作零写入」的测试。
- **根（#180）。** `rootRef` 就是项目关联目录的 `dir_id`：一跑只给一个根，是这一跑工作所在的那个目录（对象或工作终端所在目录）；项目的其他目录经 Work 的动作读写，不经 SDK 的文件工具，所以不向上游要多根。不在目录里干活的跑（助理、插件、记忆整理、创作台的设计与评审角色）不给 `rootRef`。原来的 `workspace: "none"` 表示「几乎没有工具」，现在不给根的跑照样能用技能、MCP、界面工具、等待和 `runTool`，所以这些跑要由 R 在换包时显式给 `toolNames` 收窄，不能靠不给根来限制。`announce-guard.ts` 与 `prologue-surfaces.ts` 用的 `APP_MODE_*` 导出被删，改用自己的工具名单。MCP 直调里的 `createSystemToolRunner(root)` 是一次调用一个，不做 Runtime 级执行器，不受影响。
- **记忆授权合成一个 `authorize`（#183）。** Work 的实现接到统一权限服务后面，不用 `createLocalMemoryAuthority()`。`scopes` 里每个 `{ scope, owner }` 先换算成分区：`user` 是个人空间，`project` 是那个项目，`character` 按归属记录换成它的项目；换算不出的就拒。跨进别的空间要求个人空间开着 `space:cross`，并且勾了 `space:use:<partition_id>` 或 `space:use:all`。撤销时中止发出去的 `revoked` 信号。一跑召回用哪些范围，按开跑那一刻勾着的空间给，所以平时不会被拒；中途取消勾选，这一跑接下来的召回整体失败，下一跑起就按新的勾选给范围，不向上游要「只放行一部分范围」。现在 `memory-runtime-policy.ts` 在授权回调里逐条判的四种，这样处理：
  1. **已删、还没清理完的条目**（`isForgotten`）：改为删除时先经 SDK 把条目停用（`disabled`），再记删除决定、再清理。SDK 的任务读与召回本来就跳过停用的条目，不再需要回调逐条拦。归记忆线（`horizontal/memory/src/forgetting.ts`）。
  2. **插件只看自己命名空间**（`namespaceAllowed`）：读取不再限制，依据同域默认放行（`scope_default`）。写入时命名空间等于调用方的 `plugin_uuid`、`approvedBy` 由可信调用上下文给，这两条在 Work 的记忆服务入口核对，不放在回调里，也不能让插件自己填。SDK 已经拒绝编辑时改命名空间。
  3. **本人设的分类开关**（`class_restrictions`：某类记忆「不读 / 只在点名时读 / 不记」）**和每个插件能读哪些种类**（`plugins[id].kinds`）：这是用户自己在设置页定的，要保留。上游已补（molis-prologue #186，`dfc55ae1`）：`authorize` 的答复可带 `restrictions?: MemoryReadRestriction[]`，每条 `{ scenes?, kinds?, lifecycles?, extra?, sources?, read: "none" | "explicit" }`，只收窄、叠在 SDK 矩阵之上，由 SDK 逐条套用。Work 这样换算：
     - 分类开关先按本次调用方的 `consumer`、`current_scene` 挑出适用的几条（这两项在授权时已知），再把 `scene`/`kind`/`lifecycle` 填进对应维度；「不读」给 `read: "none"`，「只在点名时读」给 `read: "explicit"`。开跑时冻结的那一份与当下设置两份都给（叠加只会更窄）。
     - 插件的种类是允许名单，`restrictions` 是排除式：把「不在名单里的种类」换成 `kinds` + `read: "none"`；整个插件不许用的仍按整次拒。
     - 只在任务读（`purpose: "task"`）上给；本人在管理页读、暂停、编辑、删除这类条目不受影响，和上游一致。
     - 中途改了开关：这条记忆从下一轮退下，这一跑不失败；真撤权仍走 `revoked`。
     - 「不记」不在 `restrictions` 里（它只管读）：Work 自己的提取器（`prologue-memory-formation.ts`）和自动采纳策略（`prologue-memory-promotion.ts`）按分类跳过；模型的提议只是候选，要本人采纳才成为记忆，由本人决定。
  4. **范围和身份层面的判断**（项目在删除中、个人记忆不给插件、整个插件不许用）：按整次操作判，新形状够用。范围读被拒时改为抛 `MEMORY_SCOPE_DENIED`，不再返回空列表，记忆管理页要按「读不到」显示，不按「没有」显示。
- **Agent 入参与运行控制（上游 R4-01，#195，`4787852bc`；全文 `agent-args.md`）。** Work 现在只往 `mount.textResources` 放东西，不往 SDK 的资料源和成果注册表登记，也不调 `sleep`。但有三处要跟着改：撤回补充调了 `withdrawSteer`，按被删的两个错误码分支；工具调用纠正认 `tool-not-declared`；Coding 时间线认 `MODEL_TOOL_NOT_DECLARED`（见最后一条）。换包时要跟的：
  - **Work 不用 `mount: "all"`（`C-11`）。** 上游最终改为：省略 `mount` 的默认值不变（不挂资料源和成果），另加 `mount: "all"` 让 App 显式要全部。资料源和成果没有空间字段，Work 一个 Home 一台 Runtime 托多个空间，要全部就会跨空间。所以 `prologue-run.ts` 只在有文字资料时才给 `mount` 的现状不用改；以后若往 SDK 注册表登记资料源或成果，按调用方所在分区逐项点名，不用 `"all"`。子代理不点名时拿父级这一跑的 `mount`，与「默认继承父级」一致。确切写法等上游 PR 开出后再核。
  - **`mode` 每次都显式传。** 没点名的跑，默认从 `plan` 变为「沙箱可写用 `build`，否则 `read-only`」。Work 的 `PrologueStartInput.mode` 是必填，创作台 `plugin-builder.ts` 也显式给，现在没有漏传；换包时 R 再核一遍有没有新的起跑路径。
  - **`skillNames` 点了没装的名字：** 改为滤掉并记诊断，Work 不再把它当错误。`guardrailNames` 点了没装的仍报错，错误码改名，Work 按上游新码转译，不做旧码映射。
  - **`AgentRunGrants.paths` 可以是根内的相对子目录：** Work 仍按 `dir_id` 整个目录授权，只给 `["."]`，不拆子目录（目录只有「只读 / 可读写」两层，第 2.3 节）。
  - **撤回补充（`prologue-inputs.ts` 的 `withdrawInput`）：** 改为看 `withdrawSteer` 的返回值。`withdrawn` 就是撤回成功；`already-applied` 就是告诉用户「已经放进上下文，撤不回了」；`not-found` 就转去撤排在会话里的那条。一跑已结束时上游不再抛 `RUN_NOT_RUNNING`：读到过的回 `already-applied`，其余回 `not-found`，所以 `RUN_NOT_RUNNING` 这一支也删。不再按 `AGENT_STEER_NOT_FOUND` / `AGENT_STEER_ALREADY_APPLIED` 分支，`tests/agent-input-delivery.test.ts` 的夹具同改。
  - **工具调用纠正：** `MODEL_TOOL_NOT_DECLARED` 和 `model-response-repair` 的 `tool-not-declared` 删掉以后，`prologue-stream.ts` 里的「工具调用纠正」执行活动没有来源了。模型点了没开放的工具，改为 agent 层回一条失败的工具结果，Work 就当普通的失败工具调用显示，删掉这段投影和 `tests/prologue-stream.test.ts` 里对应的断言；`tests/prologue-writer-authority.test.ts` 第 60 行的匹配也去掉 `MODEL_TOOL_NOT_DECLARED`，只认 `TOOL_NOT_ALLOWED`。run 已结束时 `withdrawSteer` 是返回 `not-found` 还是仍抛 `RUN_NOT_RUNNING`，以上游换包清单 D 节写明的为准。`plugins/native/coding/src/timeline-words.ts` 的匹配去掉这个码，`docs/horizontal/agent-host.md` 第 83 行和 `specs/coding-plugin/runtime-evidence.md` 里的描述同改（零死代码）。
  - **钥匙只送给同一来源。** 备选目标或中途换模型没有自己的钥匙时，上游只在和起跑端点同一来源（协议、主机、端口）时沿用起跑钥匙。Work 起跑不传备选目标；中途换模型（`prologue-run.ts` 的 `switchModel`）每次都用目标自己的 `credential_ref` 换钥匙，从不沿用起跑钥匙，不受影响。回环模型免钥匙落地后，目标没钥匙时不给 `credentialRef`，不要传空引用。
  - **新错误码 `NETWORK_RESOLVE_FAILED`（域名一时没解析出来，可重试）和 `GUARDRAIL_NOT_FOUND`：** Work 没有按 `NETWORK_TARGET_DENIED` 判「解析失败」的地方，只在报错转译里给两个码各一句话。
  - **网页通道不吃 `network.loopback`：** 抓网页、网页摄入、网页搜索要到本机或局域网服务，必须在 Node 宿主的 `allowedPrivateHosts` 点名（回环要连同端口）。Work 现在不提供这些工具，不受影响；以后接入时按这条。
  - **待办：** 可以同时几条进行中、做完的可以重开、上限 100 条 / 1000 字，超了截短。Work 的 `applyTodoChanged`（`prologue-stream.ts`）按整张清单原样替换、不假定只有一条进行中、没有条数上限；换包时只核一下上游的状态名还是 `pending` / `in-progress` / `done` / `abandoned`。
  - **幂等键：** 起跑的键收任意非空文字。Work 起跑传的 `molis-work-<session>-<uuid>`、创作台的 `record.id` 都是原文，没有转义或哈希，不用删东西。子代理的键当不透明字符串用（上游 `4787852bc` 核实，统筹 11-30 定）：不是每条路都先过上游的工具参数检查——模型调 `dispatch-subagent`（含 `run-script` / `invoke-skill` 的内步）先过 `invoke.ts` 的 `IDEMPOTENCY_KEY`，技能以隔离方式运行时键由 SDK 拼成 `skill.<技能 id>.<8 位十六进制>`、不过那道检查。Work 的 `SUBAGENT_KEY_PATTERN` 是格式检查，不对应 `C-01..C-12`；已核这把键在 Work 里只进这道检查，`onAdmitted` 不带它，没有拼进文件路径、命令参数或 SQL 文本（全仓按路径拼接、SQL 模板、命令参数查过，命中的都是表名列名或别的文件）。所以随换包 PR 删掉：`prologue-collaboration.ts` 的 `SUBAGENT_KEY_PATTERN` 与那段拒绝、`agent-host/src/index.ts` 的导出、`packages/contracts/src/services/agent-host.ts` 里 `AgentHostErrorCode` 的 `agent.subagent_key_invalid`（跑 `pnpm api:update` 重生快照）。它没有三语词条、没有 `error-owners.json` 条目、也没有只为它存在的测试；`docs/system/CONTRACT-CHANGES.md` 里当年新增它的那条记录是变更史，不改。
  - **其余只是形状变化，换包时跟着改：** `idempotencyKey` 可省；`update-todo` 的条数和字数由 `config.agent.todo` 控制，超了截断并在结果里说明；`sleep`、同角色 `hand-off` 改为返回结果、不抛错；新增 `config.tool.surface`；`AGENT_TOOL_NOT_ALLOWED` 改为「这次请求没提供这个工具」。
- **记忆单表（上游 #188，`478ebbd18`）。** 候选和正式记忆合成一种 `MemoryRecord`，用 `status: "candidate" | "active" | "disabled"` 区分；候选的引用就是 `ExactRef<"memory">`，批准后同一个 ref、版本加一；`paused` 并入 `disabled`。Work 没有自带记忆存储：`apps/local-host/src/memory/memory-backend.ts` 包的是 `agent-host` 给的记忆能力，底下是上游 Node 宿主的 `indexed-v1`，所以不用补 `putBatch`。这部分改动面大，在换包那一批里**单列一个提交段「记忆单表」**，只含下面这些，评审时单独对照（下面两条合同取舍统筹 11-29 同意，不另问用户）：
  - **Work 自己的合同也合成一种，不在适配层来回翻译。** `packages/contracts` 的 `services/memory.ts`、`memory-session.ts`、`agent-host-memory.ts`、`memory-restore.ts` 里的 `candidate_id`、`kind: "memory-candidate"`、`AgentMemoryCandidateEntry` 等，改为 `memory_id` 加 `status`。助理的 `memory-candidates` 路由（`assistant-http.ts`）和设置页的「待确认」列表保留，只是一个 `status: "candidate"` 的视图：接受走 `accept`，放弃走 `memory.remove`。
  - **「暂停」并入「停用」，自动恢复不能变宽。** Work 现在的「暂停」专指整理时发现「依据不在了」，依据回来就自动恢复（`horizontal/memory/src/service.ts` 约 1030–1041 行）；「停用」是本人关掉的；两者对召回的效果一样（保留、不召回）。合并后只有一个「已停用」，守住三条：
    1. **自动恢复只恢复「最近一次状态变化是整理因依据不在而停用」的记录。** 本人自己停用的，或整理停用后本人又动过状态的，依据回来也不自动恢复。带一条测试钉住「本人停用的不被自动恢复」。
    2. **判断只用结构化的东西：** Work 账本里那次变更的种类（现在的 `"paused"` 改名为整理专用的种类，如 `basis_missing`），并且它的 `applied_version` 等于记录当前版本；不用译文，也不用中文前缀匹配。现有的 `startsWith("依据已不存在")` 一并删掉。
    3. **存进上游 `disabled.reason` 的是 `TextRef` 键和参数，不是译文。** 界面按键显示「已停用 · 依据不在了」或「已停用」，三语同改；「已暂停」相关词条、`MemoryState` 的 `paused`、`operations.ts` 里 `original_state` 的 `"paused"` 同批删。`horizontal/memory` 的 `pause` 改调 `disable`，`resume` 照旧。
  - **放弃和过期的候选走 `memory.remove`，读回走 `memory.hydrate`**；`CandidateBox` 的 `hydrate`/`discard`/`expire`/`purge` 不再用。正式读（get、list、recall、默认 page）不返回候选，「待确认」列表改为 `page({ filter: { states: ["candidate"] } })`；清范围连候选一起清，`session-clear.ts`、`forgetting.ts`、`purge-project.ts` 不用再单独清候选。
  - **授权与底线不变：** 模型只能提议，接受和晋升只认管理用途，§2.2 记忆授权一节的做法照旧，只是 `refs` 里只剩 `"memory"`。`tests/security-invariants-assistant-memory-candidates.test.ts`、`security-invariants-memory-candidate-expiry.test.ts` 按新形状改写，保留「模型不能批准」「过期候选不能接受」这两条拒绝的断言。
  - **受影响的文件：** `horizontal/agent-host/src/adapters/` 下的 `prologue-memory*.ts`（authority、promotion、restore、values，以及 `prologue-memory.ts`）、`prologue-effects.ts`；`horizontal/memory/src/` 下的 `service.ts`、`candidates.ts`、`learning.ts`、`forgetting.ts`、`session-clear.ts`、`purge-project.ts`、`restore-retention.ts`、`facts.ts`、`moves.ts`、`scope-commands.ts`、`operations.ts`、`backend.ts`；`apps/local-host` 的 `memory-backend.ts`、`memory-runtime-policy.ts`、`assistant-http.ts`、`home-restore-retention.ts`；工作台的 `settings-memory.ts`、`assistant-side-path.ts`；约 30 个测试文件。旧行不读、不迁移，开发 Home 重建。
  - 「停用原因」上游以后改成可选，到时 Work 仍然每次都给原因键。
- **孩子的写结果未知时父亲不再失败（上游 R4-13，#194，`224cdeada`；七条复核统筹 11-30 无异议）。** 子代理派出了一笔写、却没拿到结果时，这棵会话树里的改写类调用先停住（报 `EFFECT_PAUSED_FOR_RECONCILE`，不算失败、不吃次数），读照常；App 核销后自动恢复。孩子的回报多一个 `reconcileRequired?: true`。
  - **Work 现状只覆盖主会话自己的写，不覆盖子代理的。** 「核对一项结果未知的原操作」（`agent.reviews.recover`，`apps/local-host/src/agent-review-http.ts`）挂在 `PrologueActionReviews` 上，后者按本轮主会话的 `session_id` 登记（`prologue-round-gateway.ts`）。子代理那笔 Effect 的 `origin.session` 是孩子会话，取不到登记，所以既不出核对卡，也没有核销入口。能核销的只有 Git 索引操作（`prologue-git-recovery.ts`）和有 Host 回执的 Work 动作（`prologue-review-effects.ts`）。
  - **核对卡从哪来：** 上游事件 `effect-unknown` 带 `effectRef`、`session`（未知写所在会话）、`rootSession`、`effectKind`、`summary`，Work 收到后在**根会话**名下出一张核对卡（「这一步结果不确定，等你确认」）。事件只发给这棵树里正在跑的 Run，没有 Run 在跑时没人收到，所以**打开根会话时也按 `runtime.effects.readRecovery()` 查一次**，不能只靠事件。`prologue-stream.ts` 对事件类型没有穷举，要为 `effect-unknown` 加一支处理。
  - **核对卡的三个出口：**
    1. 有 Host 回执的，自动收口，不出卡；
    2. 「已经发生」：`person-confirmed-happened`（`why` 可选），收成 completed，`Effect.confirmedBy` 记 `{ by: "person" }`；只收口、不重做，只能由 App 经 `runtime.effects.reconcile` 给；
    3. 「没有发生」：`known-not-happened`。上游 `#199`（`909b992a4`）已将 `why` 改为可选，Work 直接不强制传理由，也不让本人填。
  - **核销只走现有的 `agent.reviews.recover`**，在它的 `action` 里加 `"happened"`，不另开入口。卡片上点一下就是本人的决定，不叠加确认弹窗，不强迫填原因（`reason` 保持可填可不填）。现有「没有发生」要求另勾 `confirmed: true`（否则报 `workbench.agent-review.must-confirm`），这就是叠加的确认，同批删掉这个字段、这条检查和三语词条。删掉是安全的：上游对「没有发生」只收口、禁止自动再做，真要重做是一次新的提案，照常过审批。Git 索引操作的「按原执行记录核对」照旧。
  - **会话树停写后仍可照常开跑（上游 `#198` 已放开）。** 原先同一会话子树里有开着的未知写时，下一次 `startAgentRun` 会报 `EFFECT_RECONCILE_REQUIRED`；上游 `#198`（`b5ee9e885`，`behaviour-tail.md`）已改为照常开跑，读、提问、回答继续放行，改写类调用与新派出仍由整棵树停写拦在 `EFFECT_PAUSED_FOR_RECONCILE`（仅副作用账本身读不回来 `effectRecoveryIssue` 时开跑仍报 `EFFECT_RECONCILE_REQUIRED`）。Work 不能再依赖 `startAgentRun` 抛 `EFFECT_RECONCILE_REQUIRED`（`prologue-run.ts`）来提示对账，改统一看 `effect-unknown` 事件（`rootSession`）和打开根会话时查 `effects.readRecovery()`，把核对卡摆到本人面前。
  - **不再靠父亲失败来提示对账。** 现在助理按本轮的 `reconcile-required` 阶段挡下一条消息、显示「需要核对」（`assistant-dispatch.ts`、`assistant-delivery.ts`、`assistant-present.ts`）。父亲不再因孩子未知而收在 `reconcile-required` 之后，这几处改为同时看 `effects.readRecovery()` 里这棵树有没有开着的未知写；Work 自己的 Git、MCP、动作网关抛的 `EFFECT_RECONCILE_REQUIRED` 照旧走原路。
  - **取消信号现在会立刻响。** 取消一跑时，正在执行的那次工具调用的 abort 信号立刻触发（以前只在到期时）。前面「Work 的 `runTool` 要自己听取消信号」那条现在有信号可接：P 的薄适配器把它接到 ActionService 那次调用上，T 线的「撤销后动作零写入」测试照记。
  - **信件只能在同一棵树或同一张图里寄。** 模型寄的每种信（含 inject、status、cancel-request）出了范围报 `DELIVERY_SCOPE_REFUSED`。Work 的 `session-send` 只发给同一项目的其他会话，这些会话都挂在项目工作板这张图上（`prologue-messages.ts`），本来就靠上游的同图规则，不受影响；`session-inject` 等 Work 不提供给模型。换包时跑一遍现有的跨会话发信测试确认。
  - **穷举点与自实现：** Work 没有对 `AuditKind`、错误码、事件类型做穷举，新增的 `hook-detached-failed`、`effect-reconciled`、`EFFECT_PAUSED_FOR_RECONCILE`、`effect-unknown` 不用补分支；`EFFECT_PAUSED_FOR_RECONCILE` 要在报错转译里给一句「这一步在等你确认上一步的结果」。Work 不自己实现 `SubagentRegistry`，也不实现 `Session`；`prologue-effects.ts` 用 `Proxy` 包了 `Session.startRun`、原样转参，上游只给 `startRun` 的 options 加了可选的 `onCarried`，原样转参即可，不用改。
- **Host 合同第二刀（上游 #197，`6e233cc58`；换包说明 `host-contract-b.md`）：Work 零代码改动。** 已核 Work main：
  - **形状变化的四处 Work 都不直接用：** 命令型钩子负载走 stdin（Work 的钩子都是进程内处理器）、`openMcpStdio` / `stdioHandshake` 去掉 `sleep`、`openInteractive` 入参改 `InteractiveRequest`、Host 协议升 3.0（Work 不读协议号；`prologue-mcp.ts` 里 `runtime.mcp.add({ protocolMajor: 1 })` 是 MCP 连接自己的协议版本，不是 Host 的，不动）。
  - **两层 Host 包装会把新字段原样递下去：** 动作回执桥（`prologue-review-effects.ts` 的 `actionDispatchReceipts`）是 `{ ...host, openDispatch }`，效应存储守卫（`prologue-effects.ts`）是 `{ ...host, storage }`，两者都只换掉自己那一个成员，`runCommand`、`startBackgroundCommand`、`readInteractive`、`openInteractive` 是原函数，入参不经 Work 改写。所以 `waitMs`、`stdin`、`envWithoutUserinfo` 都会到 Node 宿主；`envWithoutUserinfo`（不把带凭据的代理地址交给 MCP 子进程，`C-02`）不用另接。以后若有人把这两层改成逐个方法转发，要连同这几个字段一起转，T 线现有的 MCP 环境测试照跑。
  - **后台命令输出改成字节游标和滑动窗口：** Work 不自己读 Prologue 后台命令的输出，也不算游标。Coding 的工作终端走的是 Work 自己的 PTY 宿主（`horizontal/runtime-host`），不经这条。模型经工具读输出时，上游原样带回游标。只在报错转译里给「已结束、输出已放掉」（`COMMAND_FAILED`）一个说法。
  - **`McpStdioDiagnostic.reason`：** Work 没有对它穷举，`env-unreadable` 去掉不用改。`createNodeHost` 新增的 `processOutputWindowBytes` 用缺省，不传。
- **Host 合同 PR-A（上游 #193，`d2b7d51ca`）。** 已核 Work main，四条都不用改代码：
  - `ModelAuthScheme` 加了 `"none"`：Work 没有引用这个类型，也没有对它穷举。
  - Host 协议版本 1.0 → 2.0：Work 没有写死协议主版本，两层 Host 包装原样转握手，不用改。
  - 改图下载逐跳跟重定向：Work 的 `agent-host` 没有在外层挡这件事，不用删东西。`apps/local-host` 里 `redirect: "error"` / `"manual"` 的几处（连接器 OAuth、MCP、工具下载、资料读取、续传管理）是 Work 自己的出网，和上游改图无关，不动。
  - 「没回答」变窄（2xx 头之后一字节没到才算）：Work 只开了 `retryUnansweredModelCalls: true`（`prologue-node.ts`），不自己判断，触发面跟着上游变窄，不用改。
- **Host 合同与 Rust 1:1（上游）。** Work 只用 Node 宿主：`apps/desktop/src-tauri` 不引用上游 crate，那里的 `runtime-capabilities/*.json` 是 Work 自己的桌面权限；钩子都是进程内 handler（`prologue-review-documents.ts` 里的 `kind: "command"` 是命令审批单，不是命令型钩子）。所以「Tauri 授权档」和「钩子负载走 stdin」两条不适用。换包时要跟的：
  - **HTTP 钩子出网通道：** Work 不用，`network` 里不写就是关，`{ model, mcp, loopback }` 不动。
  - **本机模型不用钥匙。** Work 没有写死的假钥匙，但现在每个模型服务都必须有 API Key：`model-providers.ts` 的 `providerHealth` 没钥匙就判「还没有填 API Key」，起 Run 的 `credentialRef` 也是必填。所以用本机 Ollama 的人只能随便填一个，这就是要去掉的绕路。换包时改为：端点是回环地址的模型服务不要求钥匙，判断只用 `platform/loopback` 那一份；没钥匙时起 Run 给 `auth: "none"`、不给 `credentialRef`（`prologue-inference.ts` 已经这样做），健康状态判为可用。上游 R4-01 已把 `startAgentRun`、`session.startRun`、`probeModel` 的 `credentialRef` 改为可选：不给就按 none 发，只到放行的回环或点名主机，别处在准备时就拒、零出网。三条边界：① 只认回环，非回环没钥匙照旧判「还没有填 API Key」，带一条测试钉住这条拒绝；② 回环端点用户填了钥匙的，照旧用钥匙起 Run，不因为是回环就丢掉；③ 设置页文案三语同改。局域网主机要 App 点名才能免钥匙，等有人提再加，这次不做。改 `packages/contracts` 的 `providerHealth` 与设置页，归模型设置的主人，随换包那一批落，不单开 PR（统筹 11-29 同意，不另问用户）。
  - **`HostError` 新增的 `status`、`providerReason`、`retryable`，以及 `ModelNetworkInspect` 的 `retryable` / `retryAfterMs` / `unanswered`：** Work 的断线重试（`retryUnansweredModelCalls`）和报错转译直接读这些字段，不再自己猜。
  - **`CommandRequest.stdin`、`readInteractive` 的 `waitMs`：** 都是可选的，Work 现在不用。Host 接口若有新增必填项，按上游换包清单 D 节逐个核对 Work 的两层 Host 包装（动作回执桥、效应存储守卫）。
- **行为尾扫（上游 `#198`，`b5ee9e885`；换包说明 `behaviour-tail.md`）：公开类型与导出不变，Work 须改对账入口判断。**
  - 会话树存在未收口未知写时，`startAgentRun` 不再抛 `EFFECT_RECONCILE_REQUIRED`（见上条 R4-13 修订），读与问答照常、改写与新派出停在 `EFFECT_PAUSED_FOR_RECONCILE`（仅 `effectRecoveryIssue` 仍拒开跑）；`prologue-run.ts` 与 `prologue-stream.ts` 改靠 `effect-unknown` 与 `effects.readRecovery()` 展示核对卡。
  - 模型侧 `session-archive`、`session-fork`、`session-wait` 统一过同树/同图作用域检查（越界报 `DELIVERY_SCOPE_REFUSED`，App 直调入口不受影响）；会话树停写时模型 `session-fork` 报 `EFFECT_PAUSED_FOR_RECONCILE`；MCP stdio 并行请求各自按剩余期限到期。
  - **Work 要跟三处行为**（统筹 11-30 按原则定，已告知用户，用户可改）：
    1. **开跑不再被拒。** 会话树里有结果不明的写时，`startAgentRun` 照常开跑，只是让写停着（报 `EFFECT_PAUSED_FOR_RECONCILE`）。
       - `prologue-run.ts` 的 `REFUSED_BEFORE_RUN` 删掉 `EFFECT_RECONCILE_REQUIRED`（零死代码）。
       - Work 自己的动作网关（`prologue-action-gateway.ts`）与 MCP（`prologue-mcp.ts`）对单次调用抛这个码的几处不动。
    2. **助理不再挡下一条消息。** `assistant-dispatch.ts` 那道「上一轮有结果未确认的操作，需要先核对」删掉，照常开跑。
       - 核对卡挂在根会话下：用 `effect-unknown` 的 `rootSession`，打开会话时按 `runtime.effects.readRecovery()` 补一次。
       - 停住的写返回 `EFFECT_PAUSED_FOR_RECONCILE` 时，这一轮结尾写明「这一轮没有落任何改动，先核对上一步」。
       - 只为那道门存在的三语词条、错误码与测试同批清掉。
    3. **排队的活。** `assistant-followups.ts` 里因开跑被拒而重跑的那一支删掉。
       - 后台任务列表与侧栏的 `reconcile-required` 改看「这棵树有没有开着的未知写」，并让用户看得出「跑完了但写没做」。
       - 界面文案与样式归 U 线，随换包 PR 做。

    **底线照旧：核对之前，那笔结果不明的写不会被重做。** 换包 PR 带测试断言：定时任务或排队消息在停写期间跑一轮，执行器零调用；核对后的下一轮才写。归 R 线（换包），T 线合审。

    - Work 不把 `session-archive` / `session-fork` / `session-wait` 给模型（`tool-catalog.ts` 列为不提供），上游新加的作用域检查对 Work 没有影响。
- **错误码与入口导出清理（上游 `#199`，`909b992a4`；换包说明 `errors-exports.md`——`113-7` 最后一个改 Work 接口的 PR）：已逐项核过 Work main。** 换包以 `909b992a4aa187c72e627e6abfe99fee28ca762b` 为准，最终提交待用户确认；用户定换包「等上游全部做完再说」，在那之前不动 `vendor/prologue-sdk/`，也不写换包改动。
  - **错误码零变化**：`PrologueErrorCode` 258 个逐字不变，无需增删分支。
  - **删除的导出只有一处 Work 在用**：`@prologue/sdk/node` 删除的 `openNodeRecoveryInspection`/`openNodeRecoveryMaintenance` 被 agent-host 的 `prologue-memory-restore.ts`、`prologue-session-restore.ts` 两个适配器 import（离线恢复那一半），处理办法见下文「离线恢复句柄」一条；其余删除的 6 个类型、`@prologue/sdk` 的 17 个 `assert*` 守卫与 12 个内部截断常量、`@prologue/sdk/experimental` 的 8 个导出，Work 全仓零 import。
  - **必须跟改一处类型收窄**：`MemoryRecord.disabled.reason`、`MemoryRevision.disabled.reason` 与 `ExportedMemoryState` 停用分支的 `reason` 改为可选（`string | undefined`）；换包时 `horizontal/agent-host/src/adapters/prologue-memory-values.ts`（读取 `entry.disabled.reason`）须处理 `undefined`（缺省回退无原因键而非假设非空字符串）。`MemoryStore.disable`、`DispatchProof`（`known-not-happened.why`）均为放宽，原调用兼容；新增具名出口 `outcomeUnknown(message)` 与根/tauri 类型导出 `ModelAuthScheme`。
  - **Work 跟着改的三处：** 记忆停用时 Work 照旧每次都给原因键；`known-not-happened` 不再传固定说明键，本人也不用填；子代理输入命令在「做完以后结果未知」那一支改用 `outcomeUnknown`。
- **模型建会话挂靠会话树（上游 `#200`，`a53c09a0e`；换包说明 `model-session-tree.md`）：Work 零接口改动。** 模型经系统工具 `session-create`/`session-fork` 建出的会话自动挂靠在建它的会话树下，共享作用域与停写范围，`effect-unknown.rootSession` 指向建它的树根，`session.purge()` 连带清挂靠；App 直接调 `sessions.create()`/`session.fork()` 仍各自独立成树。
- **循环默认参数与边界行为（上游 `#201`，`b483d6369`；换包说明 `agent-loop-defaults.md`）：公开类型、导出、错误码不变，换包时注意 6 项行为变化。**
  - 提前压缩失败默认继续跑（仍发 `compaction-failed`，`context.continueWhenCompactionFails: false` 恢复旧快失败）；
  - `config.agent.maxTurns` 默认值从 `8` 升至 `20`（显式传 `budget.maxTurns` 不受影响），轮次用完错误码仍为 `TOOL_FAILED` 但消息文本改为 `"This run used all N of its turns and stopped before another model call; ..."`（若测试匹配旧英文消息须同改）；
  - `DEFAULT_GUARDRAIL_TIMEOUT_MS` 从 `5s` 升至 `30s`，取消一跑时立即中止护栏等待（`runGuardrails` 新增可选 `signal`）；
  - 非 `system` 消息上的 `zone` 或未知 `zone` 改为忽略/规整为 `"static"`，不再报 `MODEL_REQUEST_INVALID`；
  - `mount.textResources` 不再在 2 万字/8 万字节处整份拒收，超单段上限时自动按 `resource:<id>@<revision>#<i>/<n>` 分段进包。

- **离线恢复句柄：换成热备，删旧恢复（统筹定排期，用户裁决删除语义）。** 上游删掉的两个句柄，在 Work 里只给「从快照恢复 Home」这一半用：
  - agent-host 的两个适配器；
  - `home-restore-sessions` / `home-restore-retention`；
  - 记忆的 restore-retention 与 `MemoryRestoreSdkPort`；
  - 唯一入口是命令行 `home restore`（`cli-home.ts`）。

  做法是一个 PR：把旧恢复换成 D-57 的热备（SQLite 在线备份加 APFS clonefile，整个目录换回，不需要 SDK 句柄），同时把旧链连根删掉。这个 PR 不进换包 PR。

  - **主人与评审：**
    - 主人是 S 线，放在 S 线波 2「Home 存储收敛」那一组。
    - X 线让出 `apps/local-host` 的 `home-restore-*`、`home-snapshot-*`，以及 `cli-home.ts` 里 restore 那一段。
    - R 线只审 agent-host 两个适配器与 index 导出的删除。
    - C 线审 contracts 里 `MemoryRestoreSdkPort`、`services/memory-restore.ts` 的删除，不写。
  - **顺序（硬性）：**
    - 五个机械窗口全部合完之后才开；波 1 中间不插别的代码 PR。
    - 必须先于换包 PR 合入。
    - D-57 里只提前「热备替换」这一段。「导入 Home 秒进主界面、后台建索引」「按活跃账号升级」仍留在 `113-6`。
  - **同一 PR 连根删：**
    - 两个适配器及其调用链；
    - `MemoryRestoreSdkPort`；
    - `packages/storage` 的 `home-restore-guard`；（2026-12-06 统筹裁定：**不删，保留**。这道拒绝已被现行热备恢复 `apps/local-host/src/home-backup.ts` 沿用：恢复日志在，所有入口都拒绝打开恢复到一半的 Home，直到 `home restore --recover` 完成。它是 C-12 防损坏护栏。）
    - 只为旧恢复存在的测试与夹具；
    - 错误码与三语词条；
    - SECURITY-INVARIANTS 里对应的条目。

    真安全的拒绝要留在新实现上，并有拒绝测试：路径穿越、Home 写锁、恢复时宿主不能在运行。
  - **恢复后的删除语义。** 用户 2026-12-01 亲自裁决，推翻 2026-11-30 的「保持删除」，原话「所有，统一按备份的为准，备份后的都不生效，最简单。后续做服务端同步再说」：恢复 = 换回备份时的样子，备份之后的删除、停用、撤权都不生效；换下来的原内容留着，由用户手动清（原话「留着，由我手动清」），不在后台删。例外见[总规范 §5.9 第 18 条](spec.md)。

    下面三点是统筹对「怎么做」的要求：
    1. **不依赖上游已删的离线句柄。**
       - Work 在被整份换回的目录之外，记一份删除记录：会话终止、记忆删除与停用。
       - 恢复后首次启动时，经在线接口把快照之后的那些重删、重新停用一遍。
       - 重删完成之前，这些会话与记忆对助理和界面都不可见。是「先删后开放」，还是「启动时挡在读取之前」，由 S 线定，写进设计。
    2. **要有行为测试：** 快照 → 删会话与记忆 → 恢复 → 这些会话与记忆都不在，停用的仍停用。旧实现里证明这件事的用例，搬断言，不照搬实现。
    3. **删除记录只存标识与时间，不存正文。** 它的保留期跟着快照的保留期走，不另设一套。
  - **空窗：** 按上面做没有空窗。万一热备赶不上换包，先告诉统筹，由统筹问用户，不要先删。

相对 §2.4 的补正，随 `113-3A` 同步改回总规范：

- `PermissionSubject` 加 `{ kind: "workflow"; workflowId?: string }`。§2.3 把工作流列为跨时间模块，但 §2.4 的主体里没有它。
- `PermissionSubject` 与 `CallPrincipal` 去掉 `coding`，`schedule` 改名 `scheduled_task`（2026-11-30，实施时 `pnpm health:check` 的「平台源码点名插件」一项指出）：Coding 是插件，平台合同不点名任何插件，插件发起的 AI 工作（含 Coding 的跑）一律按 `{ kind: "plugin", plugin_uuid }`，主体键 `plugin:<uuid>`，与别的插件同等；`scheduled_task` 指平台调度器的定时任务，不是 Schedule 插件。项目信任档本来就按分区与目录判，不按主体，所以去掉 `coding` 不改变「高效工作区」的效果。
- `PermissionSubject` 加 `{ kind: "system" }`，主体键 `system:unbound`：平台自身、不持有任何授权，退到它只会落到「问」（见上文对接上游一条）。`recordGrant` 的输入加可选 `effect`，审卡上「拒绝并记住」靠它写显式拒绝。
- 区分两种 MCP：`{ kind: "mcp"; serverId }` 指 Molis 调用的外部 MCP 服务，`{ kind: "mcp_client"; clientId }` 指从外部接进来调 Molis 的客户端（如 Claude Code，`BLIND-14` 的同域默认放行针对后者）。
- §2.4 注释里能力名的举例 `workspace:auto`、`surface:act` 改为 `trust:workspace-auto`、`operate:surface`（第 2.3 节：`workspace:`、`surface:` 下已有插件可声明的权限，平台写入的能力不能和它们同前缀）。
- 不加 `PermissionDecision.prompt.batchable`，总规范 §2.4 同步删掉：用户 11-29 定了，AI 连着要做几件需要同意的事时，一件一张卡、逐件按，不做「全部允许」，这个字段没有消费者（U 线请求 3）。
- `browser` 与 `desktop_app` 的主体键记的是**被操作的那个网站或应用**，不是发起操作的 AI；同一作用域里任何 AI 都沿用这条授权。§2.4 已经这样写，这里把含义写明。

`UnifiedPermissionService` 在合同里只是接口；实现归 P 线，落在 `horizontal/permissions`（终态是否改名见[终态包清单](end-state-packages.md)第 3 节）。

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
| 本机文件 / 网络 | `local:files`、`local:network` | 插件代码直接碰文件系统 / 自行联网（§3.4）；作用域固定 `home`（有没有授权按插件定，不按分区）；只认存下的允许记录，不走 `scope_default`、`tier_default` | 安装时问一次 | X（拦法），P（记账） |
| 跨空间总开关 | `space:cross` | 作用域 `partition:personal`，主体键 `space:personal` | 个人空间「空间配置」 | P（语义），U（界面） |
| 跨空间勾选 | `space:use:<partition_id>`、`space:use:all` | 勾选即双向长期（`D-13` 修订版）；`all` 含以后新建的个人项目 | 同上 | P、U |
| 修改权 | `asset:edit:skill:<id>`、`asset:edit:character:<id>`、`asset:edit:judgment-rule:<id>` | 「谁能修改」；默认只有本人；判断规则另放安装授权里持有 `functions:manage` 的已启用插件（用户决定 #103，通用表 `ASSET_MANAGE_PERMISSIONS`） | 设置里的「谁能修改」 | P（服务），A（资产） |
| 审查种类 | `review:<kind>` | `109-2` 引入的插件审查种类权限 | 安装即授予 | X |
| 插件声明的权限 | 插件自己的串，如 `storage:private`、`todo:read`；平台定义、允许插件声明的 `vcs:run`、`review:<kind>`、`surface:browser` 也在这一类 | Manifest `permissions[]`；`109-2` 起「安装即授予」，`113` 起落成 `plugin:<uuid>` 的长期记录，卸载重装不清；不得使用保留前缀（X 波 3 起拒） | 安装 | X（安装落账与拒绝），P（服务） |

### 2.4 调用主体与效应

放进 `permissions.ts`，与权限类型同处，因为 `check()` 的输入就由它们推出：

```ts
/** 宿主签发的调用主体（C-05），永不从输入读。 */
export type CallPrincipal =
  | { readonly kind: "human"; readonly entry: "workbench" | "desktop" | "cli" }
  | { readonly kind: "assistant" }
  | { readonly kind: "scheduled_task"; readonly task_id: string }
  | { readonly kind: "workflow"; readonly workflow_id: string }
  | { readonly kind: "plugin"; readonly plugin_uuid: PluginUuid }
  | { readonly kind: "mcp_client"; readonly client_id: string }
  | { readonly kind: "system" };
/** 检查时带上的调用方：宿主签发的主体，加上调用上下文里的 project_id（所在空间，个人空间为 "personal"，Home 级为 null；跨空间底线只从这里取）、delegated_by、scene_binding、user_action、call_id（合同小 PR，113 波 1）。 */
export type PermissionCaller = { readonly principal: CallPrincipal } & Pick<ActionCallContext, "project_id" | "delegated_by" | "scene_binding" | "user_action" | "call_id">;
/** 全仓唯一的「是不是本人直接操作」判断，取代 9 处口径不一的 isPerson：human 主体，且不是插件转交（delegated_by）、不是场景代跑（scene_binding）。 */
export function isDirectHuman(caller: PermissionCaller): boolean;
export function permissionSubjectOf(principal: CallPrincipal): PermissionSubject;
// 写方法（recordGrant、recordActionGrant、copyGrantsFrom、setDirectoryAccess、setProjectTrustTier、patchToggle、revoke）第一个参数都是 caller；
// isDirectHuman(caller) 为假时在落库或撤销之前以 actions.forbidden（details.floor 为 C-05）拒（统筹 12-01）。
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

**两项授权可单项撤销（总规范 §3.4，用户 11-29；统筹 11-30 对照第 109 批后确认）。** 安装时同意的 `local:files`、`local:network` 在「权限与放行」页逐项可见、逐项可撤，插件保持启用；不是第 109 批「不想用就停用或卸载」那样只能整体处理。合同这一半如下，界面写法归 U，给作者的写法随 `113-5` 实施 PR 同步进 `skills/molis-plugin-dev/`：

1. **撤销后切到无授权的运行方式。** 本人撤掉任一项，插件就按 §3.4 第 3 条照没声明 `local_access` 的插件那样运行：代码碰不到那一项，其余照常，插件不停用。
   - **撤销记成显式拒绝，不是删掉记录**：同一个键（作用域 `home`、`plugin:<plugin_uuid>`、`local:files` 或 `local:network`）写 `recordGrant(caller, { effect: "deny", origin: "explicit_grant", source: "ui_toggle" })`（`caller` 是本人那次操作的签名调用方），并按原 `grantId` 通知 `onRevoked`。安装与随应用自带插件的落账只在这个键**没有任何记录**时写允许，所以重启、升级、卸载重装都不会悄悄把它改回允许；卸载重装后照旧是撤销的状态，不再问，要用就在权限页「重新允许」。
   - `local:` 能力只认存下的允许记录：统一权限服务对它不走第 3 步 `scope_default`、第 4 步 `tier_default`，没有允许记录就是没有。
   - 即时生效，撤后零后续写入（`C-09`）：`onRevoked` 返回之前，持有授权的那份运行已停下或已碰不到文件 / 网络，之后的调用只进无授权的那份；进行中的那次调用被取消。已经交给操作系统的单次原子写可能已完成，那不算撤后写入。
   - 怎样切（重启到无授权实例，或别的最轻做法）由 X 在 `113-5` 定，和 §3.4 第 3 条的拦法一起；本稿只定语义与归属。
2. **插件能查到自己现在有没有这两项。** 由 X 在 `113-5` 随拦法一起在插件的启动上下文里给一个只读值，形如 `localAccess: { files: boolean; network: boolean }`，作者据此在自己界面上说清楚「本机文件已被关掉」，而不是只等调用被拒。它是这份运行起来时的值：统一权限服务在宿主进程里（`C-02`），扩展进程不能同步读它；撤销与重新允许都会切换运行方式（第 1、4 条），所以这个值在一份运行的整个生命里都对。类型随那个 PR 进 `platform/plugin-host-services`，不进 `113-3A`，因为它的形状取决于 X 怎么拦、怎么切。
3. **被拒时的错误码。** 插件代码没有授权却去碰文件或网络，拒绝是 `plugin.local_access_not_granted`（`forbidden` 类，`details.access` 为 `"files"` 或 `"network"`），归 `plugin` 前缀（见 `tooling/gates/error-owners.json`）：码声明在 `packages/contracts/src/platform/plugin-errors.ts`，由 `packages/plugin-runtime` 的扩展进程抛出；拦在 Node 或系统层时，原生错误（如 `EACCES`、连接被拒）也在 `packages/plugin-runtime` 换成这个码，不在 `apps/local-host` 里做。界面词条照现有的平铺写法用 `common.error.plugin-local-access-not-granted`，登进 `COMMON_ERROR_KEYS`（`apps/local-host/src/ui-error-words.ts`），三语同加。码与词条随拦法一起在 `113-5` 落（零死代码：没人抛之前不先登记）。
4. **「重新允许」是本人在可信界面的动作，行为即授权。** 落同一个键的 `recordGrant(caller, { scope: { kind: "home" }, subjectKey: "plugin:<plugin_uuid>", capability: "local:files" | "local:network", effect: "allow", origin: "action_as_grant", source: "ui_toggle" })`，覆盖第 1 条的显式拒绝，不另建表、不再弹安装那一问；切回有授权的运行方式同第 1 条反过来，由 X 定。
5. **第 109 批要替换的地方**（P 定语义，X 让出文件，U 改界面）：
   - 安装单文案 `workbench.package-install-card.switch-off-or-uninstall-anytime`（「不想用时可以随时停用或卸载」，`apps/workbench/src/package-install-card.ts`，三语）：对声明了 `local_access` 的插件，改为说清这两项可以单独关掉；
   - `apps/local-host/src/plugin-install-actions.ts` 里 `plugins.install.confirm` 的动作说明「不想用就停用或卸载」同改；
   - 第 109 批删掉了逐项授权开关与「这项权限有没有打开」的运行时检查（安装即授权），这一条对 Manifest `permissions[]` 照旧成立；只有 `local:files`、`local:network` 两项按 §3.4 走统一权限服务的逐项撤销，不恢复别的逐项开关。

### 2.6A 资产引用

新文件 `packages/contracts/src/platform/asset-ref.ts`，新子路径 `./platform/asset-ref`。细则见第 11 节。

```ts
/** 资产（对象、固定版本、文件）的唯一身份：主人创建时铸造的 UUID，全 Home 唯一，移动不变，删除后不复用。 */
export type AssetUuid = string;
/** 资产的主人：插件是它的 plugin_uuid；平台模块（导入文件、置物架条目等）是 `system.<模块>`。 */
export type AssetOwner = PluginUuid | `system.${string}`;
/** 引用时记下的「当时的信息」：只用来显示，不是事实；现况向主人读。 */
export interface AssetSnapshot {
  readonly title: string;
  readonly type: string;
  readonly at: string;
  readonly revision?: string;
  /** 固定版本的序号，是当时的显示信息；身份只看 UUID。 */
  readonly ordinal?: number;
  /** 固定版本产物的内容摘要：核对精确版本的地方（本人决定、验收证据）拿它比对，主人改不了已固定的内容。 */
  readonly sha256?: string;
}
/** 产物的字节：按资产 UUID 存取，内容摘要用来核对与去重；`local: false` 表示本机还没取下来（第 11.6 节）。 */
export interface AssetBlobInfo { readonly asset_uuid: AssetUuid; readonly sha256: string; readonly size: number; readonly media_type: string; readonly local: boolean }
/** 别处保存的唯一形状：主人 ＋ 资产 UUID ＋ 当时的信息。 */
export interface AssetRef { readonly owner: AssetOwner; readonly asset_uuid: AssetUuid; readonly snapshot: AssetSnapshot }
/** 向主人解析一条引用的结果；找不到时调用方凭 snapshot 照常显示并标明原对象已不在。 */
export type AssetResolution =
  | { readonly found: true; readonly partition_id: string; readonly current: AssetSnapshot }
  | { readonly found: false; readonly reason: "deleted" | "owner_unavailable" | "not_local" };
export function isAssetUuid(value: unknown): value is AssetUuid;
```

SDK 的 `plugin-uuid.ts` 一并给 `mintAssetUuid()`。`113-3A` 合入后没人用它，行为不变。

### 2.7 文件清单与规模

| 文件 | 改什么 |
| --- | --- |
| `packages/contracts/src/platform/plugin-identity.ts` | 新增，约 50 行 |
| `packages/contracts/src/platform/permissions.ts` | 新增，约 250 行（§2.4 类型、补正、能力表、主体、效应、拼写函数） |
| `packages/contracts/src/platform/refresh.ts` | 新增，约 80 行 |
| `packages/contracts/src/platform/asset-ref.ts` | 新增，约 50 行（第 2.6A 节） |
| `packages/contracts/src/platform/plugin-manifest.ts` | 加 `local_access`；`PLATFORM_ID_PREFIX` 移到身份文件后从这里转出 |
| `packages/contracts/package.json` | 四个新子路径 |
| `packages/plugin-sdk/src/plugin-uuid.ts`、`packages/plugin-sdk/src/index.ts` | 新增与转出（`mintPluginUuid`、`mintAssetUuid`） |
| `packages/plugin-sdk/src/manifest.ts` | 接受 `local_access`（SDK 不拒未知顶层键，只有 `kind: "content"` 例外，所以对现有插件零影响）；**不**加保留前缀拒绝 |
| `tooling/gates/api/` | `pnpm api:update` 生成四份新快照，改 `contracts/platform/plugin.txt` 与 `plugin-sdk/index.txt` |
| 测试 | 一个合同单测文件，只测行为：`isPluginUuid`、`subjectKeyOf`、`permissionScopeKey`、`isDirectHuman`（不锁文案、不数行数） |
| 文档 | `docs/system/CONTRACT-CHANGES.md` 第 8 节一条；`docs/system/GLOSSARY.md` 加 `plugin_uuid`、统一权限服务、`CallPrincipal`、`EffectClass`、资产 UUID 与 `AssetRef`；`docs/system/PACKAGE-BOUNDARIES.md` 新开一节写入[终态包清单](end-state-packages.md)与五条主链（总规范 §7.1 要求；第 7 节现行清单表不动，因为 `scripts/gates/package-inventory.mjs` 固定了它的 11 列表头并要求行数正好等于现有工作区包）；`skills/molis-plugin-dev/` 里 `local_access` 与能力名的写法；总规范 §2.4 的三处补正 |

合同包里新函数都写短（20 行以内），避免碰到 GA 之后仍在的 `contracts-purity` 门禁（它数合同包里 20 行以上的函数，新文件从 0 起）；用到 `crypto` 的 `mintPluginUuid` 本来就放在 SDK。合计约 16 个文件、净增约 750 行，没有删除。**`113-3A` 本身不要求任何线改自己的文件。** 要各线同步改的是第 4 节的窗口 PR；它们在波 1 里串行合，那时别的线还没开写。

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
| 8 | 旧效应：`ActionMetadata.effect` 的三值、按能力名猜不可逆的正则、`withActionEffect`、`actionEffect` 推测（前四项 W1-d 已删）；`read_only_effects` | `platform/actions.ts` | 同名字段原地改成必填 `effect: EffectClass` | 前四项在波 1 窗口 M-EFF 一次换完（C、P 合写，同 PR 改全部读取方）；`read_only_effects` 由 P 在波 2 删 | `actionEffect(` 非测试 22 个文件（`apps/local-host` 11、`horizontal/agent-host` 6、`packages/kernel` 2、`horizontal/surfaces` 2、`horizontal/evaluation` 1）；`read_only_effects` 15 |
| 9 | 旧主体：`actor_kind`、9 处 `isPerson`（`direct_person_entry` 不在此列，见下方说明） | `platform/actions.ts` | 必填 `principal: CallPrincipal` 与 `isDirectHuman()` | 新字段在波 1 窗口 M-PRN 加；`isPerson` 已删；`actor_kind` 由 C 线删（统筹 12-06 改派，P 线顾不上） | 构造点约 40（`apps/local-host` 38）、测试约 534；读取点由 P 逐个换 |
| 10 | 闭集锁：`additionalProperties: false`、`closedObjectSchema` | 全仓；`platform/closed-object-schema.ts` | 无（已声明字段的类型与必填照查，多出的字段宽容忽略） | 波 1 窗口 M-AP | 406 个文件 |
| 11 | 版本注解与格式号：`/* @version */`、Manifest `schema_version`/`host_api_version`、包格式 `schema_version` | 全仓 | 无；`product.release`（桌面二进制更新确认页要用，`D-40` B）保留 | 波 1 窗口 M-VER（GA 先删 `tooling/versions.json` 与读它的脚本） | 581 个文件带注解；Manifest 两个字段在测试约 300、源码约 160 |
| 12 | 动作版本：动作 `version` 字段、`@N` 引用与 `ExactActionReference` 的版本、`output_schema`、事件 `type_version`、MCP 工具名 `__vN` | `platform/actions.ts`、`action-client.ts`、`plugin-events.ts`、`apps/mcp/src/action-tools.ts` 与全部动作定义 | `capability_id` + 提供方 `plugin_uuid`；同名 MCP 工具以 `__<uuid8>` 区分 | 波 3 窗口 W3，在 X 改完 `CapabilityRegistry` 主键之后 | `@N` 546 个文件（代码约 190 处）；`output_schema` 392；`type_version` 104；`__vN` 58（生成处只有 1 个）|
| 13 | 来源分类与执行轨：`PluginKind` 的 `native`/`app` 之分、`PluginDefinition.execution`（`host`/`sandbox`）、`databases.project`/`databases.home` | `plugin-manifest.ts`、`plugin.ts`、`plugin-database.ts` | 单扩展进程、全员 `databases.partition` | X 波 3（`113-5` ②），S 波 2～3（`113-4` ①） | X 与 S 自己的宿主、存储代码；B 六个迁库插件 |
| 14 | 旧失效接口：`UiPluginClientHost.invalidateView()`、`watchRevision()`、无参 `services.ui.invalidate()` | `platform/ui.ts`、`platform/plugin-host-services.ts` | `host.invalidate(InvalidateTarget)`、`host.onRefresh()` | 新接口进波 3 `S01..S22` 契约 PR；旧接口由 U、B 在波 4 适配完删 | U：`apps/workbench`；B：20 个插件 |
| 15 | Skill、角色、判断规则的版本与草稿 / 发布：`modules/characters.ts`、`services/skills.ts`、`skill-ref` 的 `id@version`、`modules/functions.ts` 的发布态 | 同左 | 只留最新版 + `asset:edit:*` | A，波 3（`113-5`/`113-6`） | A 的模块；U 的版本界面（波 4 下线） |
| 16 | `SUP-01`/`SUP-03`/`SUP-07` 点名的合同字段：项目说明长度上限、`user_confirmed`、审批规则必填原因与修订比对 | `modules/project-guidance.ts`、`modules/runtime-project-context.ts`、`services/project-approvals.ts` | 去掉 | A（`SUP-01`）、P（`SUP-03`、`SUP-07`） | 各自模块与测试 |
| 17 | 跨库同提交的固定成果：`artifact-pins.ts` 的 `ArtifactLineHead`、`artifactLineHeadOf`、`nextPinnedVersion` 与其中的 `actions.subject_ambiguous` 分支；`PluginPinnedRowsDeclaration` 与 `pinned_rows`（SDK `database-declarations.ts` 的校验）；`PluginArtifactClient.join`、`PluginArtifactWriter`、`transactionProjectRow`/`PluginProjectRowTransaction`；插件行上的 `artifact_id`、`artifact_version`、待完成列 | `platform/artifact-pins.ts`、`platform/plugin-database.ts`、`platform/plugin.ts`、`plugin-sdk/src/database-declarations.ts`；实现在 `apps/local-host/src/plugin-artifact-row-{sql,library,transaction}.ts`、`plugin-home-database-client.ts` 的 `pinnedJournal`、`packages/storage/src/sqlite-library-transaction.ts` | 主人在自己库里存固定版本，成果库按 `AssetRef` 登记引用（第 11 节）；`defineArtifactPinAction` 留下，输入改成资产 UUID、输出改成 `AssetRef` | A 出最后一个 PR，在 B 改完五个插件之后（第 11.5 节第 ⑤ 步）；X（`plugin-*` 文件）、S（storage）合审 | B：form、dataset、pages、ppt、work-brief（`pinned_rows`）；feed（摘录固定经 `artifacts.join`：`plugin.ts`、`runtime-ports.ts`、`out-rules.ts`）；A：`modules/artifacts/src/plugin-client.ts`、`plugin-operations.ts`；X：`apps/local-host` 约 6 个文件（含 `plugin-artifact-join.ts`）；S：`packages/storage` 2 个；`nextPinnedVersion` 由 SDK 转出（`plugin-sdk/src/index.ts`）|
| 18 | 旧成果引用 `ArtifactReference`（`{ artifact_id, version }`） | `modules/artifacts.ts` 与各处引用 | `AssetRef` | A，与第 17 行同一串步骤；先并存，最后一个消费者换完再删 | 非测试约 52 个文件，按线：A（`modules/artifacts` 7、`modules/characters` 5、`modules/shelf` 3）、X（`apps/local-host` 8、`packages/plugin-runtime` 3）、U（`apps/workbench` 6：`artifacts/` 下 3 个、`index.ts`、`stage-renderers.ts`、`ui-composition.ts`）、B（`plugins/native/coding` 7，随 coding 迁库 PR 一起换；`goals` 3；`git` 1）、Z（`modules/local-collab/src/continuity/types.ts` 的 `ProjectScope.artifacts` 随本行改用 `AssetRef[]`。按 `BLIND-25`（统筹口径，非用户原话）清理同目录 `service.ts` 对 Goals 的专用调用及连带死代码，保留 `apps/server/` 本机启动器与 `server/` 的云端个人同步和团队讨论服务）、C（合同 8、SDK 1）；测试 13。`horizontal/agent-host` 里只有同名字段 `artifact_id`，不是这个类型，R 不必动 |
| 19 | 插件写别人的库：`services.project_database.journal`（共享流水的写口 `PluginJournalWriter`）、`PluginAttentionClient` 的 `join`/写口、`PluginContextLedgerClient` 的写口 | `platform/plugin-database.ts`、`platform/plugin-attention.ts`、`platform/plugin-host-services.ts` | 流水与幂等记录进主人自己的库；待你处理与上下文关联改由平台按来源登记、可从主人重建（第 11.3 节第 12 条） | B 在 goals、feed、inbox 迁库前或同 PR 改完，A 删 Attention 与上下文写口，S 只删插件写流水的那条路（`apps/local-host/src/plugin-project-journal.ts`、`PluginJournalWriter`）；`events`、`idempotency_records` 两张表是存储的、平台模块还在用，保留 | B：goals（共享流水写口，109 后只剩它）；goals、feed、inbox（待你处理与上下文关联的写口）；X：`apps/local-host` 约 6 个文件；A：`modules/attention-resumption`；platform 模块自己写流水的（artifacts、projects、shelf、private-work-context）不受影响 |
| 20 | 验收证据分档：`AcceptanceTier`、`AcceptanceCheckKind`、证据的 `kind`/`tier`、`acceptance_checks` 的 `tier`/`kind` 约束；共享审查合同 `ReviewEvidence` 的三档 `tier` | `modules/acceptance.ts`、`platform/reviews.ts`、`modules/acceptance` 的建表 | 证据只记谁报的、跑了什么、结果如何；本人逐项认可留作「决定引用」，不再叫一档 | A，波 3（`113-6`，`D-35`）；T 合审拒绝测试 | 约 20 个文件：`modules/acceptance` 5、`apps/local-host` 约 7、`apps/workbench` 3、`horizontal/project-approvals` 1、插件 2、`modules/sync-replication` 1 |
| 21 | 提示词未用类型 `AgentPromptRevision`（注：`override_policy`/`PromptOverridePolicy` 与 `version` 本批不动，留第 `127-1` 批按[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)一次切为三类 `class` 与正文哈希） | `platform/model-prompts.ts`、`services/agent-definitions.ts` | 本批 U 线只落行为（`override_policy: "protected"` 从设置页与导出隐藏、保留四路写入拒绝），不引临时 `internal?: true`（第 12.2 节） | U（资产 ③ 提示词整片归 U：设置里的提示词页与 `apps/local-host/src/agent-definitions/`），R、T、合同台合审 | `apps/local-host/src/agent-definitions/` 4 个文件、`apps/workbench` 2 个（都是 U）、测试 3 个（含 `security-invariants-protected-prompts.test.ts`，T 合审） |
| 22 | X 线对账点名的：`plugin-trust.ts` 整个文件、`publisher_trust`（并入第 3 行）；`actions.provider_ambiguous`（同名一并返回全部候选后不再报错）；`action-subjects.ts` 里的 `actions.subject_ambiguous`；Manifest `ui.embedded_plugins` | `platform/plugin-trust.ts`、`action-client.ts`、`action-errors.ts`、`action-subjects.ts`、`plugin-manifest.ts`、`ui.ts` | 无 | X：`plugin-trust.ts` 与 `publisher_trust` 在 W2 去签名 PR；其余在波 3，`provider_ambiguous` 与 `provider_id` 合并同 PR，`embedded_plugins` 随单扩展进程；删 `tooling/gates/error-owners.json` 与 `action-errors.ts` 里的错误码，由最后一个还在抛它的 PR 删（`subject_ambiguous` 在 `action-subjects.ts` 与 `artifact-pins.ts` 两处抛，X 与 A 的第 ⑤ 步谁后合谁删） | X 自己的宿主与目录代码；`artifact-pins.ts` 里那处 `subject_ambiguous` 随第 17 行删 |
| 23 | 存储线对账点名的：`PluginDatabaseDeclaration` 的 `project`/`home` 两种（只留 `partition`，路径键改 `plugin_uuid`）；总览、搜索、到期读合同的上限常量（`OVERVIEW_ROW_LIMIT`、`OVERVIEW_READ_LIMIT`、`SEARCH_ENTRIES_PAGE_LIMIT`，到期的 `RUNS_UPCOMING_LIMIT`/`RUNS_MISSED_LIMIT`，以 S 线清单为准）；`PLUGIN_ROUTE_STREAM_LIMITS` | `plugin-database.ts`、`plugin-overview.ts`、`search-sources.ts`、`scheduled-runs.ts`、路由合同 | `pluginLibraryPath(uuid)`；`PageRequest`/`Page<T>`；流式路由与 `BlobHandle` | S，波 2～3，各自底座的 PR 里连消费者一起改；`BlobHandle` 先由合同台按新增类合 | S 自己的底座；X 换宿主里的调用点；B 六个迁库插件 |
| 24 | 第 109 批「安装时同意的本机文件 / 网络不能逐项收回，只能停用或卸载」：安装单文案 `workbench.package-install-card.switch-off-or-uninstall-anytime`（三语）与 `plugins.install.confirm` 的动作说明 | `apps/workbench/src/package-install-card.ts`、三语词条、`apps/local-host/src/plugin-install-actions.ts` | `local:files`、`local:network` 在「权限与放行」页逐项可撤，插件保持启用（第 2.6 节「两项授权可单项撤销」） | P 定语义，X 在 `113-5` 随 `local_access` 的拦法让出文件，U 改安装单与权限页 | 只这两项；Manifest `permissions[]` 的安装即授权不变 |

**`direct_person_entry` 保留，不是平行的主体字段（统筹 12-06 裁定 A）。** 它和 `principal`／`isDirectHuman()` 回答的是两件事：

- `principal` 说「谁在调」；`isDirectHuman(caller)` 说「是本人、且没有插件转交（`delegated_by`）、没有场景在跑（`scene_binding`）」。
- `direct_person_entry` 说「这次调用进到这个插件处理器时，外面没有任何插件代码在跑」。它由 Plugin Runtime 按自己的执行范围算出，调用方写什么都不算（`platform/action-source.ts`）。

两者在一种情况下不同：本人在工作台点插件的动作 A，A 的处理器又调用同一插件的动作 B。B 收到的调用里 `isDirectHuman` 为真（S-73：本人直接调用穿过插件自己的代码仍是本人，受众与授权照旧），`direct_person_entry` 为假（B 是插件自己的代码叫的，不是本人点进来的）。三处靠后者守边界：Goals 只认「本人从 Feed 真提升」（S-99，经 `delegated_action.direct_person_entry`）、Feed 的 `by_person`、Shelf 的本地页面。若改读 `isDirectHuman`，插件就能先调自己的动作，再冒充本人进来，等于放松安全边界，所以不换。

第 109 批已经删掉的不再列（2026-11-30 按合入后的 main 核过）：`project_reach`、`readable_project_ids`、`runtime.dual_instance`、权限的 `required`、`project_rows`、`artifact_join`、`PluginInstalledPermissionView`、`approved_capability_ids`、`PluginRuntimeApi.regrant`、`home_source`、`PLUGIN_REVIEW_KINDS`、退役的 `plugins.*` 动作、平台合同里的 Git 操作类型（`gitOperation*`、`GIT_RESULT_*`）。`PluginRegistration.runtime` 没删，变成了 `never`，旧形状在 `HostSurfaceRegistration.runtime`（第 13 行）。

## 4. 机械窗口：全仓一次性改动的范围与时机

窗口内只合这一个 PR；脚本连同运行记录写进 PR 描述；别的线可以照常在本地写，只是不合。每个窗口 PR 改完都跑 `pnpm api:update`（动作快照门禁已随 `113-2` G1 退役，没有 `actions:update` 了）。

| 窗口 | 改动 | 估计触及文件 | 前置 | 执行 |
| --- | --- | --- | --- | --- |
| **W1-a** M-VER | 删 `/* @version */` 注解（值留下，如 `version: 1`）、Manifest `schema_version`/`host_api_version`、包格式号；`product.release` 不动（G 线答复：GA 草案里 `verify-release-versions` 只核对产品版本五处一致，`PRODUCT_VERSION` 前有没有注解都能过，版本号直接写在 `apps/local-host/src/product-version.ts`） | 约 900 | GA 已删 `tooling/versions.json`、`generate-versions.mjs`、`initial-versions.mjs`、`version-declarations.mjs`、`content-versions.mjs` 与合并驱动里的版本规则 | G 出脚本里门禁那一半，C 出合同那一半，合成一个 PR |
| **W1-b** M-AP | 删 `additionalProperties: false` 与 `closedObjectSchema`；快照重生成 | 约 410 | 无 | C |
| **W1-c** M-ID | Manifest `plugin_id` → `plugin_uuid`（按类型改名）；内置与官方集成插件的反向域名换成固定 UUID（按一张旧名→新值对照表替换字面量，不按前缀替换，因为 `io.molis.work.` 前缀也出现在类型名和语言键里）；`calling_plugin_uuid` → `calling_plugin_uuid`；删反向域名正则，保留前缀检查换成内置 UUID 名单检查并改写 `S-reserved-host-prefix`。**不**合并 `provider_id`（X 波 3） | 约 1,000（测试约 780） | 读 Manifest `plugin_id` 或反向域名前缀的门禁要么 GA 已删，要么本 PR 里一起改：`plugin-name-exceptions`、`translations.mjs`（按 `plugin_id` 键找语言文件主人）、`check-package-boundaries.mjs`（要求 `io.molis.work.integration.` 前缀）、`plugin-styles`、`artifacts-platform-ui`、`page-assets-measure`；本窗口跑完重建开发 Home（零迁移） | G 出门禁那一半，C 出合同与替换那一半，合成一个 PR；X、T 合审身份检查。G 线答复：`plugin-name-exceptions`、`plugin-styles`（要求 `project_plugin_id` 以小写字母开头，UUID 会红）、边界脚本的 `io.molis.work.integration.` 前缀检查，并入 GA 时删门禁自测被拒，待用户定；这是 G 线的门禁改动，由 G 线按红线问用户；C 线不等它：默认就按本行合成一个 PR，用户放行后改为 GA 先删、W1-c 只剩替换，两种都不改 W1-c 的范围。`page-assets`、`first-screen` 预算表里没有插件包名，不受影响 |
| **W1-d** M-EFF | 现有 `ActionMetadata.effect` 原地改成必填 `EffectClass`，每个动作写明；按现有值推：`read`→`read`，`write`→`local_write`，起进程的→`exec`，`irreversible` 逐个分到 `external_send` 或 `destructive`（清单列在 PR 里）；同 PR 改完 22 个 `actionEffect(` 读取文件与 `withActionEffect` 调用，删按名字猜不可逆的正则（判断「不可逆」改用一个 `external_send \|\| destructive` 的小函数） | 动作定义所在的约 150 个文件 + 22 个读取文件 + 测试 | P 线主会话在波 1 到位，并看过 `irreversible` 的分法 | C 与 P 合写 |
| **W1-e** M-PRN | `ActionCallContext` 加必填 `principal`，在每个构造点写明（不按 `audience` 推）；删 `LocalHost.invoke` | 约 50 个构造点 + 约 520 个测试 | P 线逐点确认 | C 写，P 合审 |
| **W2** | X 去签名（第 3 节第 3 行）；P 删 `consumes`（第 6 行）。各是**一个原子 PR**：合同删除 + 全部消费者 + 夹具一起合（`publisher` 在合同里是必填、SDK 还要求 `publisher.signature`，夹具和合同分开合哪边先都会红） | 约 280 + 约 260 | C 在波 2 第一天先合自己的 SDK 长度条数硬拒删除 PR（同碰 `plugin-manifest.ts` 与 SDK `manifest.ts`）；之后两个 W2 PR 串行 | X、P 各出各的，C 合审 |
| **W3** | 去插件版本（第 4 行）的夹具；动作 `version`/`@N`/`output_schema`/`type_version`/MCP `__vN`（第 12 行） | 约 600～800（含文档约 300） | X 已改 `CapabilityRegistry` 主键；MCP 改名已定（第 9 节第 4 点），写进 `docs/releases/CHANGELOG.md` | C 跑脚本，X 合审 |

W1-d、W1-e 并进波 1 已定（第 9 节第 2 点）；P 线主会话没能在波 1 到位时，挪到 W2 开头，P 线核心 PR 等它。

计数门禁（G 线答复）：窗口 PR 只做机械删除或等长替换，lint 按文件计数、`call-budget`、`testImportSplits` 只会持平或下降；`giant-units` 只有替换让行数变多时会碰到，在同一个 PR 里给 `giant-exceptions` 补一条实测尺寸即可，不改门禁。

对账后追加的窗口与口径：

| 窗口 | 改动 | 估计触及文件 | 前置 | 执行 |
| --- | --- | --- | --- | --- |
| **W1-c 规模对齐** | 统筹记「身份统一成 `plugin_uuid` 约 400 个文件」，本稿盘点约 1,000 个。差别在测试：按类型改名与换字面量的源码约 220 个、测试约 780 个（`io.molis.work.*` 字面量出现在 777 个测试文件里）。约窗口时长按 1,000 算；脚本按对照表替换，测试不逐个手改 | 约 1,000 | 同上 | 同上 |
| **W2-c** `PERSONAL_SPACE_PROJECT_ID` 拆义 | S 线给出拆法（分区号与「个人空间」概念分开）后一次改完 | 约 85 | S 线方案经统筹点头 | S 出，C 合审；若 S 的方案只改值、不改名，降为普通 PR |
| **W2-d** 建表改 `IF NOT EXISTS` | 插件里裸 `CREATE TABLE` 统一加 `IF NOT EXISTS`。盘点到 14 个插件：cognia、dataset、form、goals、images、issues、jelly、lingguang、pages、ppt、risk、todo、work-brief、workflows（统筹记 16 个，以 B 线清单为准） | 源码约 25 + 锁建表文本的测试 | 排在删版本引擎（Z 线升级引擎、S 线库声明 `upgrades`）之前 | B 出；只碰 B 自己的插件文件，若没有测试锁建表文本，可作普通 PR，不必占窗口 |

### 4.1 W1-d、W1-e 清单（统筹 11-30 接受方向，合入前要 P 线逐条确认）

**W1-d：26 个现标 `irreversible` 的动作怎么归 `EffectClass`。** 这 26 个都是删本机数据，没有往外发的。

| 类 | 动作 | 归到 | 依据 |
| --- | --- | --- | --- |
| A 确定是真实删除（15 个） | `pages.delete`、`todo.items.delete`、`dataset.delete`、`form.delete`、`ppt.delete`、`images.jobs.delete`、`cognia.material.delete`、`cognia.source.delete`、`pages.discard`、`connectors.connection.remove`、`images.connections.delete`、`shelf.items.delete`、`shelf.clipboard.delete`、`memory.scope.clear`、`memory.session.clear` | `destructive` | 动作说明写明删了不能撤回，或者确实删了文件或凭据。`pages.discard` 撤回的是刚建、没改过的文档，确实删掉 |
| B 只是解除关联（3 个） | `goals.deliverables.remove`、`goals.artifact_inputs.remove`、`risk.links.remove` | `local_write` | 成果和记录都保留，可以重新关联。今天被标成不可逆，只是因为名字里有 `remove`、被按名字推了出来。统筹同意，P 线逐条确认后才合 |
| C 拿不准，按更严的一类（8 个） | `memory.batch.change`、`cognia.domain.delete`、`pages.folders.delete`、`workflows.delete`、`feed.rules.delete`、`feed.sources.delete`、`issues.delete`、`functions.authoring.delete` | `destructive` | 后 4 个的处理器要在 W1-d 的 PR 之前看完，看完仍拿不准就留在 `destructive` |

- 「是否不可逆」改为 `isIrreversible(effect) = effect === "external_send" \|\| effect === "destructive"`。A、C 两类与今天按 `irreversible` 判的范围相同，C-08 没有放宽任何一个；只有 B 类 3 个变成普通写。
- 现有动作里没有 `external_send`。外发在 MCP、连接器驱动、插件自己联网（`local:network`）那几层判。
- `form.publish` 发布到本机，归 `local_write`（`functions.authoring.publish` 已随第 113 批 D-16 删除）。
- **`exec` 候选，要 P 线逐个看处理器：**
  - 连接器：`connectors.cli.install`、`connectors.cli.connect`、`connectors.local.execute`、`connectors.setup.execute`；
  - 终端：`shelf.terminal.open`；
  - Coding：`coding.executor.run.start`、`coding.runs.start`、`coding.subtasks.command`；
  - Git：`git.prepare-operation`、`git.writers.prepare`、`git.writers.integration.prepare`，前提是它们确实跑 git；
  - 评测：`evaluation.runs.execute`。

  起 Agent 一轮的动作本身不起进程，归 `local_write`；那一轮里的命令按 `exec:` 能力另外判断。
- **W1-d 评审后的定稿**（2026-12-02，#2477 统筹汇总评审；逐条理由在 PR 正文与 [契约变更](../../docs/system/CONTRACT-CHANGES.md)）：
  - `feed.rules.delete` 读完处理器后改为 `local_write`：只删规则和它的绑定，已捕捉的材料和判断历史都留着，同样的输入可以再建。
  - `assistant.followups.remove`、`assistant.panel.followups.remove` 同理，也改为 `local_write`（规则：删的是本人很快能重建的配置项是 `local_write`；删的是人写的内容、产品里找不回的是 `destructive`，所以 `functions.authoring.sample.remove`、`skills.cases.remove` 仍是 `destructive`）。
  - `memory.change` 里的删除拆成 `memory.remove`（`destructive`），`plugins.publishers.revoke` 改为 `destructive`。
  - `exec` 定为 7 个：上面的连接器前三个、`shelf.terminal.open`，加上同样起本机进程的 `characters.launch`、`work_terminals.open`、`connectors.connection.check`（改为命令）。其余候选归 `local_write`。
  - 外部 MCP 工具按服务自己的标注定效果（用户 2026-12-02 定），见[动作架构](../action-architecture/spec.md)。
- 第 113 批 A2 将批量记忆操作和会话清空改为一步。上表使用现行名称。两个动作都能永久删除记忆，继续归 `destructive`。
- `characters.members.state` 可以把成员移出本项目，归 `destructive`。移出后新任务不能再选用这名成员。个人原件的状态由 `characters.state` 管理。
- 机械做法：
  - 每个动作定义写明 `effect`；
  - 删掉按名字推不可逆的正则；
  - 删掉 `withActionEffect`。

**W1-e：`principal` 不靠推，在约 40 个构造点各自写明。**（2026-12-02 落地：构造点按下表与 C 线方案逐个写明，逐条列在 W1-e 的 PR 正文；`LocalHost.invoke` 整删；分发入口缺主体抛 `TypeError`；带 `host_plugin` 的调用主体必须是该插件。与下表不同的几处：生成首页的调用与只查目录的调用先归 `system`，助理与 Agent 一轮的读目录也归 `system`，交 P3 接线时再定；Feed 场景客户端的调用方参数是宿主的真实输入，删它超出 Feed，留给 P3。） 只看 `audience` 推不出来：`audience: "workflow"` 至少被四种调用方共用：
- 工作流引擎；
- 插件动作目录的委托嵌套调用（`plugin-action-delegation.ts`）；
- 示例填充（`demo-seed.ts`、`plugin-demo-seed.ts`）；
- 插件通知投递（`plugin-notification-delivery.ts`）。

上下文里也没有区分「定时任务」和「工作流」的字段。脚本只负责列出构造点、填上下表的默认值，人逐个看一遍，每个构造点都要 P 线确认。

| 调用方 | `principal` |
| --- | --- |
| 本人从工作台、桌面、CLI 或管理 MCP 直接操作 | `human`，`entry` 按入口填 |
| 插件 | `plugin`（`plugin_uuid`） |
| 子代理 | 发起它的那一方的 `principal` 原样带过去（没有 `subagent` 主体，合同小 PR 删去） |
| 助理或插件起的一轮 | `assistant`；插件自己起的一轮用 `plugin`（不设 `coding` 主体） |
| 委托的嵌套调用 | 原调用者的 `principal` 原样带过去，再加 `delegated_by` |
| 工作流引擎 | `workflow` |
| 定时任务触发 | `scheduled_task` |
| 外部接进来的 MCP 客户端 | `mcp_client` |
| 示例填充、通知投递、平台内部 | `system` |
| 宿主代本人发起、但没有直接入口（`direct_person_entry`） | 先归 `system`（更严的一边），见下 |

**`system` 相对 `human`（按 `113-3A` 合同，交 P 线确认确实更严）：**
- **少的：**
  - `isDirectHuman()` 为假，所以凡是只认「本人直接操作」的地方都不认它：受保护的本人决定入口、项目审批的决定、本人点击即授权（`recordActionGrant`）、不可逆动作的本人确认。
  - 主体键是 `system:unbound`，不持有任何长期授权，本人给 `human` 的授权它也用不上。所以要授权的检查只会落到「问」（C-11）。
- **多的：** 没有。合同里没有任何「只有 `system` 才能做」的放行。
- **代价：** 归错成 `system` 的调用，最坏是多问一次或被挡下，不会越权。所以拿不准时先归 `system`。

资产唯一 UUID（第 11 节）**不需要窗口**：每一步先新增、各插件逐个换，最后一个 PR 删旧，单个 PR 都不超过约 60 个文件。

## 5. 波 3 的 `S01..S22` 契约 PR 怎么拆

全是新增可选块（未声明即零参与），由 C 与 X 一起出，按消费线拆四个，各自先合，实施叠在后面：

| PR | 场景 | Manifest 块与接口 | 主要消费线 |
| --- | --- | --- | --- |
| 契约 ① 刷新与聚合 | `S01`～`S04`、`S09`、`S15` | `home`、`search.sources`、`overview_projection`、`mainline`、`attention`、`badges`、`events`（`from_plugin_uuids`，去 `type_version`）；`services.ui.invalidate(target)`、`host.onRefresh()`、`host.refresh.requested`、`molis-work:view-refresh` | S、U、B |
| 契约 ② 外壳与界面 | `S05`、`S10`、`S11`、`S19` | `capture`、`settings`、`ui.icon`/`ui.assets`/`ui.views[].toolbar_actions`/`keep_alive`/`deep_link_aliases`、`onboarding_intakes`、`adopts` | U、B |
| 契约 ③ 能力与助理 | `S06`、`S12`、`S14`、`S18`、`S20`、`S22` | `context_providers`、`actions[].invalidates`、`agent` 角色模板、`memory_scene`、`supersedes`/`services.predecessor`（统筹 12-06 口径：无 `migration_action`）、`action_scenes`（`S18` 不再有 Manifest 申报，对象上下文并入 `context_providers`，[决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77)）、`acceptance`、`ui.help`、`state_machines`、`observation`；`find-capabilities` 返回 `{ plugin_uuid, name, official, summary, capabilities }` | X、K、A |
| 契约 ④ 数据与连接 | `S07`、`S08`、`S13`、`S16`、`S17`、`S21` | `artifacts`（`visibility` 合并 `process_items`）、`file_handlers`、`data_export`、`scheduling`、`sync`/`push`（`{ plugin_uuid, collection_id }`）、`ports`、`placement`、`integrations`/`connection_services`/`local_tools`/`image_generation` | S、N、B |

每个约 6～12 个合同文件。旧钩子（`pageClient`、`personalTaskCaptureRoute`、`settingsClient`、`INTEGRATION_DRIVERS` 等）由实施线在适配完后删，不在契约 PR 里删。SDK 里 Manifest 那 30 多处长度与条数硬拒（`L1`/`L2`）是 C 自己的文件、没有外部消费者，C 在波 2 单独一个删除 PR 拆掉。

## 6. 与在途 `109-2`/`109-3` 的交叠与先后

- **先后**：第 109 批已合入（#2371，`75892d881c`，2026-11-30）。`113-3A` 的实施 PR 从合入后的 main 起，GA 合入后同步一次再入队。合同台已按合入后的 main 重核第 2、3、6 节：本节下面各条都还成立，第 3 节第 17～19 行的消费者清单按合入后的树改过。
- **`109` 新加、`113` 要改的**：
  - `ActionCallContext.calling_install_id`：`113` 删安装号后由 `calling_plugin_uuid` 代替（第 3 节第 5 行）。
  - `services.vcs` 与 Manifest `vcs`、权限 `vcs:run`：`109-2` 只给「安装信任为宿主构建」的插件（其设计稿 E5）。`113` 去掉信任分级后要换一种给法，X 线波 2 去签名时一起改；外部插件能不能用、用之前要不要问，见第 9 节第 3 点。
  - Manifest `reviews` 与权限 `review:<kind>`：属于平台定义、允许插件声明的权限，**不**进保留前缀（第 2.3 节）；Git、Coding 现在就声明它，SDK 按插件自己的 `reviews.kinds` 核对。
  - 插件密钥与提示词按 `install_id` 登记（`109-3` 设计稿 4.2⑥）：`113` 要求卸载重装不丢授权，按 `install_id` 存的东西重装后会对不上，S 与 X 在波 3 改按 `plugin_uuid`。
  - 新合同文件 `plugin-vcs.ts`、`plugin-reviews.ts`、`partition-library-declarations.ts`：合入后归合同台，列入[终态包清单](end-state-packages.md)的合同包说明。
- **`109` 合入后本稿要跟着改的地方**（C 线 2026-11-29 合审 PR #2371 头 `47c69bae` 时对出，2026-11-30 按合入后的 main 逐项核过，涉及的文件与符号都还在）：
  - 第 2.1 节调用上下文：除 `calling_plugin_uuid` 改名外，删 `calling_install_id`；Git 插件把它存成 `caller_install_id`（`plugins/native/git/src/writers.ts`），X 波 3 删安装号时一起改键。
  - 第 2.1 节与 W1-c M-ID：Manifest `dependencies[].plugin_id`（按反向域名指向另一个插件）也要换成 `plugin_uuid`。
  - 第 2.1 节 `project_plugin_id` 那一行：新加的 `ProjectPluginRegistry.requires?`、`disabledPartitionPlugins`、`setPartitionPluginDisabled` 都按 `ProjectPluginId` 键，X 波 3 一起换。
  - 第 3 节第 5 行（安装身份）补三处要改按 `plugin_uuid` 的，否则重装后对不上：`PluginReviewsClient.list` 按安装过滤（`plugin-reviews-service.ts`）、审查队列核对 `owner.install_id`、vcs 派生目录路径里的安装哈希（`.molis-work-writers/<root>/<install sha256>/`）。
  - 第 3 节第 6 行：`modules/workspace-writers.ts` 已不存在，写手搬到 `plugins/native/git/src/writers.ts`；Coding 的 `consumes` 现在列 10 个 `git.*`。
  - 第 3 节第 13 行补：`PluginRuntimeDeclaration` 与 `runtime.scope: "home"`（内容包与置物架还在用）、`HostSurfaceRuntime`；随沙箱包删的新名字 `SandboxEffects.database`、`SandboxSdk.database`、`SandboxManifestInput.partitionDatabase`、`PluginHostServices.database_statements`。
  - 第 3 节第 17 行：`pinned_rows` 校验在 `plugin-sdk/src/partition-library-declarations.ts` 的 `pinnedRowsProblems`；删除说明有了自己的类型 `PluginPartitionDeletionDeclaration`（保留）。
  - 合同台波 2 的 SDK 硬拒删除 PR 一并删：`manifest.ts` 里对已退役字段 `required` 的硬拒（与 M-AP「多出字段宽容忽略」相冲）、`PLUGIN_REVIEW_KIND_LIMIT = 16`。
  - `services.vcs`、`services.reviews` 今天对沙箱包拒绝（`sandbox.service_not_given`）、vcs 只给「宿主构建」信任的插件；单扩展进程下两者都要一个跨进程的客户端，X 波 3 落，给法按第 9 节第 3 点。
  - 「已删」清单已按此改正（第 3 节表后一段）。
  - 合入后的树里另有三处与本稿有关，都不改 `113-3A` 的范围：① Git 插件化：Git 的写入、索引、集成合同归 `plugins/native/git` 自己，平台合同不再点名 Git，`ChangeSet.git` 换成 `file_meta`；② 分区库里插件 SQL 的 `project_id` 已为 0 处，Feed、Goals 的查询与命令去掉 `projectId` 参数（一个分区库只有一个项目），所以第 11 节固定版本记录存在主人库里时也不带 `project_id` 列；③ Feed、Work Brief 的 Home 半已删，`runtime.scope: "home"` 只剩内容包与置物架（第 3 节第 13 行）。
- **第 109 批留给第 113 批、与合同有关的待办**（#2371「随第 113 批删除」表与 `109.md`）：
  - **统一 refresh 与精准 `invalidate(target)`（`BL-command-refresh-manifest-opt-in`）**：今天插件命令成功后，宿主让该插件打开着的页面重读一次（`project-host.ts` 的 `hostCallReports`），插件自己页面发起的除外（`plugin-actions-client.ts` 的 `commandFromPluginPage`）。落在第 2.5 节的原语和第 5 节契约 ①：改为插件在 Manifest 的 `actions[].invalidates` 里自愿声明，未声明即零参与，宿主删掉这段固定重读。要补的两格：**同插件多窗口**，失效发给这个插件打开着的每一个窗口，包括发起的那个，宿主不再按「是不是自己页面发起的」去掉回声；页面在 `onRefresh` 里自己判断要不要重读（今天视图版本每插件一份，拿不到窗口粒度，日程也没调 `invalidateView()`）。**Feed 写后重读**：Feed 页面今天对所有 POST 都重读，连不保存的规则预览也算（`plugins/native/feed/src/browser/factory.ts` 的 `api`），改为只有声明了 `invalidates` 的写动作触发，预览这类不保存的请求不声明。归 S（推送底座）与 B（Feed、日程），契约 ① 由 C、X 出。
  - **跨 Home 的事件位置按 UUID 身份延续（`BL-cross-home-event-positions`）**：插件的事件位置（`plugin_event_cursors`，`packages/plugin-runtime/src/events.ts` 的 `#cursor`）在项目库里按安装代次记，项目库换了 Home 打开（示例填充、同步、恢复）就成了孤儿行。改为按 `plugin_uuid` 记，跨 Home 照常延续，不清掉。随第 3 节第 5 行删 `installation_generation` 的那个 PR 做（X，波 3），`apps/local-host/src/demo-seed.ts` 同改。
  - **Skill 去掉版本字段（`BL-skill-version-field-removal`）**：技能声明的 `methods[].version`、内容包里每个技能的 `version`、SDK 打包与解析、公开合同与快照里的技能版本一并删去。并进第 3 节第 15 行（A，波 3），合同改动由合同台合审。
  - 不属于合同、只记一笔：`BL-home-sandbox-library-removal`（签名包的 Home 库与 Home 执行器里的整段，X 随第 3 节第 3、13 行删）；Git 经执行服务每条命令重做两项 `S-53` 检查、慢约 3 倍（交 Git 线修，不改检查）。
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

### 7.1 对账后已收到的请求与答复

**多一类「放宽」**：只去掉 `maxItems`、`maxLength`、上限检查或拒收条件，不删别处还在 import 的导出（如上限常量）。这类不会让 main 编译不过，和新增一样由合同台先合只改合同的小 PR；被引用的常量留到实施 PR 里连同使用处一起删。

| 线 | 请求 | 类别 | 答复 |
| --- | --- | --- | --- |
| S | `PluginDatabaseDeclaration` 只留 `partition`，路径键改 `plugin_uuid` | 删除 + 改形状 | S 在分库原语 PR 里改，连同消费者；`pluginLibraryPath(uuid)` 先随 `113-3A` 进来；S 先写原语，X 再换宿主调用点（第 3 节第 13、23 行） |
| S | 总览、搜索、到期读合同改游标分页，删上限常量 | 改形状 + 删除 | `PageRequest`/`Page<T>` 随 `113-3A` 进来；每个底座一个 S 的 PR，连消费者一起改（第 23 行） |
| S | `PLUGIN_ROUTE_STREAM_LIMITS` 换成流式与 `BlobHandle` | 新增 + 删除 | S 波 2 给出 `BlobHandle` 草案后，合同台按新增先合小 PR（资产 UUID 第 ② 步也用它）；常量在 S 的流式 PR 里删 |
| S | `PERSONAL_SPACE_PROJECT_ID` 拆义 | 改形状 | 85 个文件，占窗口 W2-c（第 4 节） |
| A | `SUP-01` 项目说明长度上限 | 放宽 | 合同台先合小 PR，去掉上限检查；`modules/projects` 里的拒存由 A 自己的 PR 删 |
| A | `SUP-08` 验收证据 `maxItems` | 放宽 | 同上。实际两处：同步副本超过 8 条整行拒收、委托交付超过 8 条截断，都在 A 的实施 PR 里改 |
| A | `SUP-09` 等待处理的审查只记前 10 个 | 放宽 | 合同里只去 `maxItems`；主线里「超过 10 条整组不显示」与 `horizontal/agent-host/src/reviews.ts` 的截断在实施 PR 里改（后者与 R 线分文件，第 8 节第 4 条） |
| K | 创作台合同 | 删除 + 新增 | 旧 DSL 类型（`platform/plugin-builder.ts`）由 K 在波 2 删 DSL 的 PR 里连消费者一起删；Advanced Settings 与沙箱调用的新合同按新增先合（第 12.3 节） |
| X | 删 `plugin-trust.ts`、`publisher_trust`、`provider_ambiguous`/`subject_ambiguous`、`embedded_plugins` 等 | 删除 | 第 3 节第 3、22 行 |
| C（用户裁决） | 资产唯一 UUID 只存引用；验收证据不分档；内部提示词不展示 | 新增 + 删除 | 第 11、12 节；第 3 节第 17～21 行 |
| U | 授权记录加 `source?: GrantSource` 与 `subjectLabel?: TextRef` | 新增 | 进 `113-3A`（第 2.2 节） |
| U | `UnifiedPermissionService.listGrants(caller, query, page?)` | 新增 | 进 `113-3A`（第 2.2 节）；实现归 P |
| U | 不加 `PermissionDecision.prompt.batchable` | 删除（还没落） | 照办，总规范 §2.4 同步删 |
| U → X | 安装预览加 `identity_collision?: { existing_plugin_uuid, existing_name, same_content }` | 新增 | 归 X 波 3 安装预览合同，随契约 ③ 或 X 自己的新增小 PR；`same_content` 为真不问、直接重装，为假问一次是否替换（与 AGENTS.md「撞上已装插件身份且内容不同时问一次」一致） |

## 8. 并行时不互相等、不互相撞的规则

1. **合同租约按字段登记**：改形状、删除、加必填的 PR 开出前，在 #1743 C 线登记评论里写上要动的「合同文件 + 字段 / 类型名」；同一个字段同一时间只有一个租约，同文件不同字段可以并行，后合的一方负责同步。新增类的小 PR 不占租约。
2. **快照冲突不手合**：`tooling/gates/api/`、`tooling/gates/actions/` 冲突一律 `pnpm merge:regenerate`；G 线退役动作快照门禁后只剩 API 快照。
3. **窗口由统筹在 #1743 提前约**：W1 五个、W2 两个、W3 一个；窗口里只合那一个 PR。
4. **`horizontal/agent-host` 两线共写，按文件分、按先后排**：R 线只动换包所需的 `vendor/prologue-sdk/` 与适配层；P 线的删除（委托账本、精确参数记忆、审批 TTL 等适配文件）在 R 的换包 PR 之前合，P 接 Prologue 新权限 Port 的薄适配器在换包之后写。两边动同一个文件时，后合的一方先同步。
5. **`apps/local-host` 按文件分**（按统筹 2026-11-29 对账后的线表）：`plugin-*` 里安装、账本、装配、渲染归 X，做授权判断的（页面授权、任务授权、同意设置、卸载清权，含 `plugin-service-permissions.ts`）语义归 P，X 在 P 那一组开工时让出具体文件；`connector-*` 和不带前缀的连接、出网与资料文件（含 `public-https.ts`、`material-local-page.ts`）归 N，其中 `public-https.ts` 是 `C-04` 的落点，T 补好拒绝测试后才动；`*-authority`/`*-policy`/`*-grants` 归 P；存储原语下沉到 `packages/storage/`（S 写），宿主里的调用点由 X 换；`agent-definitions/` 归 U（提示词资产整片归 U），R 合审。动别人的文件先提小请求（批次文件「必须串行的卡点」）。其余文件批次文件没分，本稿建议按主题归 A，与第 7 条一起登记。
6. **测试目录 `tests/`**：各线只改测自己代码的测试；跨线批量改测试只在窗口里做。
7. **对账后已定的归属**：H 线不再独占文件，条目仍由 H 记账，改动按文件派给所在的线（`B-17`～`B-22` 归 R）；`horizontal/search/` 的索引底座归 S，来源与连接部分归 N；`server/src/sync/`、`tooling/plugin-cli/`、`apps/mcp/src/action-tools.ts` 归 X 线下一名独立写手；`packages/ui-host/` 归 U；Git 相关文件在 `109-2` 合入后随 `plugins/native/git/` 归 B；`apps/mcp` 其余文件、`horizontal/sessions`、`horizontal/runtime-host` 归 P；`apps/sync-worker` 归 X；`apps/cli`、`apps/server` 归 Z（均已于 2026-11-29 登记确认，见第 9 节与 `113.md`）。
8. **资产 UUID 那一串改动按第 11.5 节的先后走**：C 合同 → S 原语 → A 成果库 → B 插件 → A 删旧。B 改 goals、feed、inbox 的流水与待你处理，排在它们迁库之前或同一个 PR 里。

## 9. 已定的点（2026-11-29）

按用户同日定的原则：更简单的做法只要不削弱安全底线、不去掉确有必要的检查、产品逻辑说得通，就直接选，不再问。第 6 点改了用户今天看得到的行为，由统筹用弹窗问过用户；七点都已定。如果后面冒出确实要用户定的问题，写清场景、选项后果和建议，交统筹用弹窗问。

1. **合同改动的先后**：纯新增与「放宽」由合同台先合小 PR；删字段、改形状、加必填，跟着要用它的线的 PR 一起改，合同台合审，同一个字段同一时间只批一个（统筹意见，用户看过无异议）。
2. **波 1 窗口从三项扩到五项**（M-VER、M-AP、M-ID、M-EFF、M-PRN）：每项各一个 PR，窗口内只合这些。
3. **受限 Git 服务对外部插件开放**：不新增询问种类，归入已有的「外部插件要用本机文件／网络，安装时问一次」那一问。
4. **外部 AI 工具里的 Molis 工具名去掉末尾 `__v1`**：在波 3 改，写进 `docs/releases/CHANGELOG.md`。
5. **`modules/` 与 `horizontal/` 本批不合并**：只并掉五个单使用者小包（见[终态包清单](end-state-packages.md)）。
6. **对象移到别的项目时，已固定的版本跟着走**（用户 2026-11-29 定）。把一份演示稿从项目 A 移到 B：B 的成果库列出原有各版，序号接着编；A 的成果库不再列出；A 里引用过它们的地方显示「已移到 B」，点开照样能打开。没选的做法（留在 A）记在第 11.4 节第 3 条。
7. **多台设备离线固定同一对象后序号重排**（按原则直接选）。两版都保留，按「固定时间 ＋ 版本 UUID」排成连续序号；别处记下的旧序号是当时的信息，打开时按 UUID，不会打开错。不为此加锁或跨设备协调。

产物放统一文件存放处还是主人库（第 11.3 节第 6 条）也按原则直接选了存放处：对用户唯一可见的差别是插件卸载后成果仍能用通用方式打开，比放主人库更好，所以不问。

统筹已定（2026-11-29）：`horizontal/project-approvals` 改名 `horizontal/permissions`，在 P 线核心 PR 里一次改完（连同 `AGENTS.md`、`SSOT-MATRIX.md`、`CODEOWNERS`）；W1 五个 PR 按 M-VER → M-AP → M-ID → M-EFF → M-PRN 合入；第 8 节第 7 条提议的归属照登记；第 11.7 节两条拿不准的校验已定（见该节）。

## 10. 预演说明

本稿写作期间没有在任何分支上写 `113-3A` 的实现代码，第 2 节的类型都是草案。`109` 合入后，合同台先在本地分支照第 2.7 节做一遍未合入的预演，确认新增合同对仓内零影响，再开 `113-3A` 的 PR。

## 11. 资产唯一 UUID、别处只存引用：细则（用户 2026-11-29 裁决）

依据：[总规范 §5.9](spec.md) 第 1 条（含同日补充：项目库只存引用、不存产物；多人共享时按 UUID 上传下载）。结论：**走得通**，没有走不通的硬伤；有代价的地方单列在第 11.4 节。

### 11.1 今天是怎么做的（核过的代码）

- **固定成果是全仓唯一的跨库同提交。** form、dataset、pages、ppt、work-brief 五个插件的 `promote`/`fix` 都是同一个形状：`database.transactionProjectRow(id, row => artifacts.join(row, writer => { head = writer.head(...); version = nextPinnedVersion({ recorded: 行上的 artifact_version, pending, head }); writer.publish({...}); row.compareAndSet(...) }))`。成果写进分区主库，插件行写进插件自己的库，两边靠 `packages/storage/src/sqlite-library-transaction.ts` 的 `ATTACH DATABASE` 一起提交。
- 为了这次提交，插件库要退回回滚日志模式（`plugin-home-database-client.ts` 的 `pinnedJournal`，`synchronous=EXTRA`），宿主还要给跨库触发器开一条授权口子（`plugin-artifact-row-sql.ts` 的 `artifactRowReplication`、`rootPrograms`、`rowAuthorizer`），好让插件行的同步触发器在附加库里照常记变更。
- 编号 `nextPinnedVersion = pending ?? max(行上记的版本, 成果库这条线的最新版) + 1`。行上要记一份，是因为对象移到别的项目后，成果留在原项目，新项目的成果线是空的，只能靠行上的数接着编。
- `withSqliteLibraryTransaction` 全仓只有固定成果这一处在用（`packages/storage` 与 `apps/local-host` 共 3 个文件）。
- goals、feed、inbox 另有三处「写别人的库、和自己的行同提交」：项目共享流水 `journal.appendEvent`（每个主人其实只读写自己那份）、`services.attention` 的 `join`、`services.contextLedger`。

### 11.2 合同

第 2.6A 节的 `AssetUuid`、`AssetOwner`、`AssetSnapshot`、`AssetRef`、`AssetResolution` 与 SDK `mintAssetUuid()`，随 `113-3A` 新增。之后各步需要的形状（成果库的登记动作、主人的「列出固定版本」读动作、`BlobHandle`）按第 7 节的提法加：前两个归契约 ④（`S07` 的 `artifacts` 块），`BlobHandle` 归 S。

### 11.3 细则

1. **UUID 从哪来。** 主人创建资产时用 `mintAssetUuid()` 铸造，直接作为这个对象的主键，不另加一列。插件自定的成果编号（如 `"ppt-" + id`）取消。平台模块拥有的资产（导入的文件、置物架条目等）主人写 `system.<模块>`。UUID 全 Home 唯一，移动不变，删除后不复用。现有插件自定的 id 原地改成 UUID（开发前阶段，不迁移）。
2. **固定版本是主人的资产。** 每个固定版本有自己的 UUID。它的**记录**在主人自己的库里（主人的「固定版本」表：版本 UUID、对象 UUID、序号、源修订号、固定时间、内容摘要），它的**产物**（正文与文件）在按 UUID 存取的文件存放处（第 6 条）。「固定为成果」就是：先把产物按版本 UUID 写进存放处（只写一次），再在主人库里一个事务读当前行、写一行固定版本：一个库，一次提交。源行不回写，也不需要跨库 CAS。两步之间崩溃，存放处里留下一份没人登记的产物，随项目删除一起清（第 10 条），不另做清扫。
3. **版本号怎么编。** 序号 = 主人库里这个对象已有固定版本的最大序号 + 1，在同一个事务里算。`recorded`、`pending`、`head` 三方取大没有了，`nextPinnedVersion` 删掉。序号只用来显示，身份是版本 UUID；别处引用里存的序号属于「当时的信息」。
4. **重试与幂等。** 调用方可以自带版本 UUID，同一个 UUID 再来一次，返回第一次的结果。没带的，主人按「对象 UUID ＋ 源修订号」查，已经有这一版就返回它（即今天的 `recovered`）。
5. **成果库是引用索引，可以从主人重建。** 主人提交后，调用成果库的登记动作（输入 `AssetRef`，按版本 UUID 幂等），这只是让它快些出现。成果库的列表以主人为准：主人在 Manifest `artifacts.produces` 声明、并实现统一的「列出固定版本」读动作（游标分页），成果库收到 `invalidate` 或被打开时按需重读。**主人读不到时不清空**：主人停用、卸载（数据保留）或暂时不可用时，重建不删任何已有条目，只把它们标成 `owner_unavailable`，按当时的信息照常列出；只有主人明确答复「没有这条」才移除。登记时不回头向主人核实（列表本来就按主人重建，多核实一次是重复检查；登记了不存在的条目，下次重建自然对掉）。两步之间崩溃，只是晚一点出现，事实不丢。成果库自己的事实（本人加的备注、绑定、连线）以资产 UUID 为键，重建不丢。
6. **产物放哪**（总规范交合同台二选一）：**放按 UUID 存取的统一文件存放处，不放主人的库。** 结构化正文（JSON）和文件字节一样，按版本 UUID 存成一份不可变的产物。存放处在 **Home 级**，路径 `<home>/blobs/<uuid 前两位>/<uuid>`，不按项目分目录，这样对象跨项目移动时文件不用跟着搬；旁边由 S 记一行元数据：`AssetBlobInfo`（摘要、大小、类型、本机有没有）＋ 主人、所属对象的 UUID、创建时所在的分区。由 S 线随 `BlobHandle` 原语提供。**谁能读**：存放处不按项目分目录，所以读取口按「产物现在所在的分区」（元数据里的创建分区，经放置服务 `locate` 换算移动后的位置）走 UnifiedPermissionService 核对：同分区已启用的插件默认放行（`scope_default`）；别的项目空间的插件拿着 UUID 也读不到，除非这是本人亲手做的跨项目引用，或个人空间已勾选该项目（`space:use:*`）。不新建表。这是 `C-11`（跨空间、跨账号隔离）在存放处的落点，T 线给它一条断言拒绝本身的测试。理由有四条：① **不可变由平台保证**：存放处对同一个 UUID 只写一次，再写同摘要算重复、不同摘要拒绝（这是「固定版本」本身的含义，不是新的运行期限制：改了内容就是新的一版、新的 UUID）；放在主人库里，就只能靠每个插件自觉不改。② **主人被移除后照样取得到**：存放处是平台的，插件卸载（数据保留）后，产物仍能按 UUID 读出，按 `media_type` 用通用方式打开或下载。③ **上传下载只有一种东西**：多人共享时按 UUID 传的就是这一份字节，不用分「行里的 JSON」和「文件」两条路。④ **导入的文件也放这里**，主人是 `system.artifacts`，和插件固定的版本一视同仁。代价是主人读自己的历史正文要多读一次文件，不影响列表（列表只用库里的记录）。成果库不复制产物。
7. **「已固定到第几版」怎么显示。** 不再记在源行上。列表页按一页的对象 UUID 批量查一次主人自己的固定版本表；两张表在同一个库里，不跨库。
8. **跨项目移动**（用户 2026-11-29 定，第 9 节第 6 点）。主人移动对象时，把它的固定版本一起移：同一个主人、同一个移动动作，固定版本是它的从属行。序号自然连续，不再需要今天「行上记一份计数」的绕法。移动后主人发 `invalidate`，两个项目的成果库各自向主人重读：原项目不再列出，新项目列出。别处已存的引用凭 UUID，经放置服务的 `locate` 找到新位置；找不到时凭当时的信息显示。跨分区移动被拒后平台把对象移回原处（`S-35`）这条例外不受影响。
9. **同步复制。** 主人的固定版本表随主人自己的同步集合复制，键是资产 UUID，命名空间是 `{ plugin_uuid, collection_id }`。今天为跨库触发器开的口子（`artifactRowReplication`、`rootPrograms`、`rowAuthorizer`）全部删掉。成果库只同步自己以 UUID 为键的事实；引用索引在每台设备上从主人重建，不作为事实复制。产物不随记录走：记录里带摘要，产物按需取（第 11.6 节）。
10. **删除项目。** 由唯一的项目删除服务（`apps/local-host/src/project-deletion-service.ts`）清，引用和产物不需要两个主人分头清：分区库文件随项目整体删除（`project-deleted-owners.ts` 今天已经按文件删分区库）；存放处里属于这个项目的产物一并删除。「属于这个项目」用现成的事实判断，不另存：元数据里创建时在这个分区、且所属对象没有被移走的（放置服务 `locate` 说它还在这里），加上从别处移进这个分区的；所属对象已被删除、`locate` 找不到的，按创建时的分区算。第 2 条与第 11 条的崩溃残留也在这时一起删。不做按主人列表的孤儿清扫：主人停用时列表读不到，清扫会误删本该能打开的产物，而崩溃残留很少，随项目删除足够。成果库在这个分区里的行随分区一起走。别的分区和 Home 级（个人空间总览、置物架、搜索）里指向它的引用**不连带删除**：收到 `invalidate({ partition })` 后显示「原对象已不在」，保留当时的信息，由本人手动移除。Home 级的派生索引（搜索）按分区丢弃。
11. **删除单个对象或固定版本。** 主人删自己的行，固定版本删不删由主人定（今天怎样就怎样）。主人删掉固定版本记录、提交之后，调存放处的 `release(版本 UUID…)` 把产物也删掉；主人取自调用上下文，只能放自己的，按 UUID 幂等。成果库移除本人导入的文件时同样 `release`。`release` 没调到（两步之间崩溃）只会多占磁盘，不会删掉还在用的产物；这类残留在项目删除时清：`locate` 找不到所属对象时，按创建时的分区算。引用方照第 10 条显示。
12. **goals、feed、inbox 的三处同提交。**
   - **流水**：今天写在分区主库的共享流水表，但每个主人只读写自己那份。改成主人自己库里的事件表和幂等表（SDK 给一个同形状的小工具），因为在同一个库，仍和主人的行同提交。`services.project_database.journal` 删掉；分区主库的 `events`、`idempotency_records` 表留给平台模块用。
   - **待你处理**（`services.attention` 的 `join`、`create`、`setStatus`）：主人在自己库里记「需要本人处理」的事实（比如等本人决定的 Goal），在 Manifest `attention` 块（契约 ①，`S04`）声明来源。Attention 按来源列出，只存自己的事实（已读、稍后、已处理），以「主人 ＋ 资产 UUID ＋ 原因」为键。插件不再往 Attention 里写条目。
   - **上下文关联**（`services.contextLedger`）：同理。主人记自己的，平台在提交后按引用登记、按 UUID 幂等，丢了可以从主人重建。
   - 这三处排在它们迁库（risk → inbox → coding → schedule → feed → goals）之前，或放进同一个 PR。
13. **各处引用统一成一种形状。** 今天用 `{ artifact_id, version }`（`ArtifactReference`）的地方——成果库、角色、置物架、宿主与插件运行时、coding、goals、git——改成 `AssetRef`；主线、搜索、总览、放置、待你处理以后存引用时直接用 `AssetRef`。按线的文件分布见第 3 节第 18 行。

做完以后，没有任何库需要跨文件原子提交，全员 `WAL + NORMAL` 不留例外。

### 11.4 有代价的地方（单列）

1. **多台设备离线时固定同一个对象。** 两边各得一个版本 UUID，同步后都保留，但序号会撞。处理办法是按「固定时间 ＋ 版本 UUID」重排成连续的序号。别处引用里存的是当时的序号，可能和重排后的不一致；打开时按 UUID，所以不会打开错（第 9 节第 7 点）。
2. **主人停用或卸载后，只能用通用方式打开。** 产物在平台的存放处，按 UUID 照样读得出，但没有主人的专用视图：成果库按当时的信息列出，按 `media_type` 用通用方式打开（JSON 与文本直接看，文件下载或交给声明了这种类型的别的插件）。重装同一个插件（同一个 UUID）后恢复专用视图。
3. **移动对象时固定版本跟着走，会改变今天的行为。** 今天固定版本留在原项目；用户 2026-11-29 定改成跟着走（第 9 节第 6 点），下面没选的做法留作记录：若留下，做法是：固定版本不随对象移动；主人在源对象的行上记自己的「最后序号」，这是主人自己的事实，不算回写；原项目的成果库照旧列出。这样也走得通。
4. **固定不再改源对象的修订号。** 今天固定时会顺手改源行的 `updated_at` 和 `artifact_version`，源对象的修订号因此加 1。以后不改源行。依赖「固定后修订号会变」的地方要跟着改，比如 ppt `promote` 返回的 `version: current.version + 1`。这由 B 在改插件时处理。
5. **成果可能晚一点出现。** 登记在主人提交之后；两步之间崩溃时，要等下一次 `invalidate` 或打开成果库重建后才出现。不会丢，只是晚。
6. **别处的引用不随对象删除。** 按[跨项目引用不做严格限制](spec.md)的裁决，宁可显示「已不在」，也不做跨库连带删除。
7. **个人空间的残留只增不减。** 个人空间不会被删除，第 2、11 条里两步之间崩溃留下的产物在这里没有清理时机，只会慢慢累积。崩溃本来就少，量很小；真要清，以后加一个本人手动触发的「整理存放处」，不做自动清扫（理由见第 11.7 节）。

### 11.5 谁做、什么顺序

| 步 | 做什么 | 线 | 波 |
| --- | --- | --- | --- |
| ① | `platform/asset-ref.ts` 与 SDK `mintAssetUuid()` | C，`113-3A` | 1 |
| ② | Home 级按 UUID 存取的文件存放处、元数据与 `BlobHandle`；项目删除时按第 11.3 节第 10 条一起删 | S | 2 |
| ②A | 本机同步接产物：任何主人同步集合里的 `AssetBlobInfo` 摘要由平台列进 `attachments` 并上传；按 UUID 解析出 `not_local` 时从服务端按摘要下载进存放处。服务端不改 | S 写（`modules/sync-replication/src/blob-transfer.ts` 是 S 的）；`apps/local-host/src/project-replication-content.ts`、`packages/plugin-runtime/src/sync-binding.ts` 是 X 的文件，S 动之前在 #1743 提小请求，X 合审；X 线同步写手合审协议 | 2～3，在第 ④ 步之前（否则 B 改完插件后第二台设备打不开固定版本） |
| ③ | 成果库改成引用索引：新增登记动作与「按主人重建」，和旧接口并存；`ArtifactReference` 的消费者逐个换成 `AssetRef` | A | 2～3 |
| ④ | form、dataset、pages、ppt、work-brief 改成主人自己存固定版本；feed 的摘录同样改成自己存版本、登记 `AssetRef`；goals、feed、inbox 的流水进自己的库，待你处理与上下文改为按来源登记 | B（A、S 合审） | 3，在迁库之前或同一个 PR |
| ⑤ | 最后一个消费者换完后，同一个 PR 删旧（第 3 节第 17～19 行） | A 出，X、S 合审 | 3 |

和 S 线的先后：五个固定成果插件的 `database.ts`（带 `pinned_rows`）与 `plugin-home-database-client.ts`（`pinnedJournal`）S 也要改（库声明只留 `partition`、路径键换 `plugin_uuid`）。**B 的第 ④ 步先合**，拿掉 `pinned_rows` 与回滚日志分支；S 改库声明的 PR 在它之后，届时这些文件里已经没有固定成果的部分。S 若先到，就只改不涉及 `pinned_rows` 的行，后合的一方同步。

每一步都是先新增、再逐个换、最后删，单个 PR 不超过约 60 个文件，不占机械窗口。

### 11.6 多人共享：本机存引用，服务端存产物（用户 2026-11-29 补充）

用户的话：「本机存uuid引用，服务端可以存上传的真实产物，a用户发布时上传，b用户从服务端根据uuid下载，这样项目库不存产物」。

**核对现状**：同步服务端今天已经有按内容摘要存取、分块上传的产物仓（`server/src/sync/blobs.rs`、`blob_store.rs`，表 `sync_blobs`、`sync_blob_parts`，按 `(space, digest)` 去重），成果同步时大于 64 KiB 的正文和导入原件已经走「附件」上传（`modules/artifacts/src/sync-content.ts` 的 `format: 2`）。所以「按 UUID 上传、按 UUID 下载」不是从零做：服务端仍按摘要存字节（同一份内容只存一次），本机记录里有「资产 UUID → 摘要」，取的时候用 UUID 找到摘要再下载。

**做法**（本机一侧由 S 线接，第 11.5 节第 ②A 步）：

1. A 发布：主人的固定版本记录（含摘要）随同步走；产物按摘要上传到服务端产物仓，并作为这条同步事件的 `attachments` 发出。后者不能省：服务端会回收 24 小时后仍没有任何 `sync_events.attachments` 指向的产物（`server/src/sync/maintenance.rs`），只写在记录正文里的摘要护不住它。今天只有成果库的编码器会发 `attachments`（`sync-content.ts`），所以本机要加一处通用的：任何主人的同步集合，只要记录里带 `AssetBlobInfo`，平台就替它把摘要列进 `attachments`。上传失败可重试，按摘要幂等。
2. B 拿到：同步下来的是记录和引用，`AssetBlobInfo.local` 为 `false`；B 要打开时按 UUID 查到摘要，从服务端下载，存进本机存放处后 `local` 变 `true`。下载前解析引用得到 `AssetResolution` 的 `not_local`，界面照当时的信息显示，并提供「下载」。
3. 同一个人的多台设备也走这条路，不再把正文塞在同步记录里。

**本批范围与会不会返工**：统筹的划分（本批落本机形态与键，服务端流程后续批次）基本可行，但有一处要提前：**同一个人在多台设备间看固定版本，今天已经能用**（靠上面那条附件上传），如果本批把产物移出同步记录、又不接上服务端产物仓，第二台设备就打不开了，这是回退。建议本批就把第 1、2 步接到**现有**的产物仓上（只是把键从「成果编号」换成「资产 UUID → 摘要」，服务端不改，复用它已有的 `attachments` 与分块上传），后续批次只补「项目成员之间」的权限和清理，不改形状。照这样，后面不返工的前提是本批定下四样：`AssetBlobInfo`（含摘要与 `local`）、`not_local` 这个解析结果、同步记录里带摘要不带产物、任何主人集合都能发 `attachments`。前两样在 `113-3A`，后两样是第 11.5 节第 ②A 步。

**统筹点名的四个问题**：

| 问题 | 答 |
| --- | --- |
| 固定版本不可变由谁保证 | 平台的文件存放处：同一个 UUID 只写一次，不同摘要拒绝；记录里的摘要在读取和下载时核对。主人只能新建一版，改不了旧的 |
| 主人插件被移除后（数据保留），引用怎么取到产物 | 产物在平台存放处，按 UUID 直接读；没有主人的专用视图时按 `media_type` 通用打开（第 11.4 节第 2 条）。本机没有就按 UUID 从服务端下载，与主人在不在无关 |
| `artifacts.produces` 声明的导入文件类成果放哪 | 同一个存放处，主人是 `system.artifacts`；成果库记它的引用和本人加的事实，和插件固定的版本一视同仁 |
| 删除项目时引用和产物各由谁清 | 都由唯一的项目删除服务清：分区库、存放处里属于这个项目的产物（按第 11.3 节第 10 条判断，对象移走了的不删）、成果库在这个分区的行一起删；别处的引用不连带删，显示「已不在」（第 11.3 节第 10 条）。服务端产物仓里这个项目的产物，按现有同步保留与清理规则走（`server/src/sync/retention.rs`），项目成员之间的清理规则在后续批次 |

### 11.7 留下的判断，与拿不准的校验

简化去掉的是仪式（跨库同提交、成果编号回写、版本三方取大）；能防住真实错误的判断照留：

| 判断 | 为什么留 | 在哪 |
| --- | --- | --- |
| 引用的 UUID 找不到主人或对象 | 不报错、不删引用，返回 `AssetResolution` 的 `deleted`/`owner_unavailable`/`not_local`，界面凭当时的信息显示并说明原因 | 解析引用处（成果库、放置、主线等） |
| 同一个 UUID 的产物只写一次，不同摘要拒绝 | 「固定版本」不可变的唯一保证；不挡用户，改了内容就是新的一版 | S 的文件存放处 |
| 读取与下载时核对摘要 | 防损坏和传错 | S 的文件存放处、同步下载 |
| 本人决定与验收证据按 `snapshot.sha256` 核对精确版本 | 今天靠成果库是「不可变版本引擎」保证；固定版本记录搬到主人库后，主人能删记录但改不了存放处里的产物，比对摘要就能发现「指的不是那一版了」 | `horizontal/project-approvals`、`modules/acceptance` |
| 登记引用时，主人取自调用上下文，不取自输入 | 防止一个插件冒用另一个主人的名义登记（`C-05` 可信身份从上下文来） | 成果库登记动作 |
| 撤权、取消、停用后不再登记、不再上传 | `C-09` | 登记与上传动作走 `beforeEffect()` |
| UUID 形状无效直接拒 | 输入明显无效 | `isPluginUuid`、`isAssetUuid` |
| 删除项目只由唯一的删除服务清 | 一处清，不会两处各清一半 | `project-deletion-service.ts` |
| 读存放处按产物所在分区走 UnifiedPermissionService：同分区已启用插件默认放行，别的项目空间读不到（本人亲手的跨项目引用、个人空间已勾选的项目除外） | `C-11` 跨空间隔离；存放处是 Home 级的，不核对就等于拿到 UUID 就能跨项目读。T 线写一条断言拒绝本身的测试 | S 的存放处读取口 |
| 主人读不到时重建不删条目，只标 `owner_unavailable` | 主人停用或卸载不等于「没有这条」，清掉会让本人丢掉能凭当时信息找回的入口 | 成果库重建 |
| 不做孤儿清扫 | 主人停用时读不到它的列表，清扫会误删本该能打开的产物；崩溃残留随项目删除清（按「不过分简化」，这是删掉一个会出错的机制，不是删检查） | 第 11.3 节第 10 条 |

原先拿不准的两条，统筹 2026-11-29 按原则定了：

1. **登记引用时不向主人核实「确有此物」**：列表本来就按主人重建，登记只是让它早点出现，多读一次是重复检查；登记了不存在的条目，下次重建自然对掉。
2. **`AssetSnapshot.title` 不要求非空**：空标题不拒，界面用「未命名」这类兜底显示（走三语词条）；拒掉属于替插件把关格式。

## 12. 其他用户裁决的合同落点（2026-11-29）

### 12.1 验收证据不分档（`D-35`）

删的合同在第 3 节第 20 行：`modules/acceptance.ts` 的 `AcceptanceTier`、`AcceptanceCheckKind`、证据上的 `kind`/`tier`，`acceptance_checks` 建表里的约束，以及共享审查合同 `platform/reviews.ts` 里 `ReviewEvidence` 的三档 `tier`。本人逐项认可（今天的 `person_accepted` 那一支）保留，但只作为「本人的决定引用」，不再叫一档。证据只如实记三件事：谁报的、跑了什么、结果如何。「证据层级只能由平台判定」这条规则和对应的不变量一并删除（对账分支已改 `AGENTS.md` 的说法）。这是改形状，由 A 在 `113-6` 的 PR 里连同约 20 个消费者一起改，T 合审拒绝测试。

### 12.2 不面向用户的提示词

2026-11-30 结合[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)（第 `127-1` 批统一把提示词升级为三类枚举 `editable` / `internal` / `user-owned` 与正文哈希去版本）定下衔接口径：**本批 `113` 不引入过渡布尔字段 `internal?: true`，现行 `override_policy?: "editable" | "protected"` 字段名不动，合同只做一次切换（留给 `127-1`）。**

- **本批 `113` 只落行为（U 线）**：标记为 `override_policy: "protected"` 的不面向用户内部提示词，不在设置页列表展示、不随导出输出，并继续在保存、重置、导入、同步覆盖四路一律拒绝（`agent_definitions.prompt_override_protected`）；同 PR 删去已无人使用的 `AgentPromptRevision`。`security-invariants-protected-prompts.test.ts` 将「设置页只读可见」断言改为「不在设置页与导出中出现」，四路写入拒绝断言一条不减（T 合审）。
- **第 `127-1` 批一次完成合同迁移**：合并四类为三类 `class: "editable" | "internal" | "user-owned"`（取代 `override_policy`），并以默认正文哈希取代提示词 `version`。

### 12.3 创作台空窗

K 线在波 2 删旧 DSL 时，同一个 PR 删 `platform/plugin-builder.ts` 里的 DSL 合同与全部消费者（`horizontal/plugin-studio`；`apps/local-host/src/plugin-builder/` 18 个文件，被 `installed-plugin-host.ts`、`project-deleted-owners.ts` 等 X 的文件引用，由 X 合审，X 同期改这几个文件时 K 先合；`apps/workbench` 的创作台页面由 U 合审），`pnpm studio:replay` 随这个 PR 退役，G 线配一个只删对应 CI 步骤的小 PR。新创作台的 Advanced Settings 与沙箱调用合同按新增先合。新创作台写出的插件要等波 3 单扩展进程合入后才能安装试跑；在这之前，合同台不为它加任何过渡合同。
