# 插件要素词典

Manifest 定义在 `packages/contracts/src/platform/plugin-manifest.ts`，仍从 `@molis-ai/molis-work-contracts/platform/plugin` 导入。用不到的块省略。声明了就必须兑现。

## 身份

- **唯一 UUID 身份（决定 70）**：每个插件只有唯一 UUID 身份（官方内置插件保留固定 UUID，仅在展示层带可选 `official` 标签；创作台与外部插件发布即生成新 UUID）。彻底取消反向域名命名空间锁（不再按 `io.molis.work.` 前缀或发布者信任等级拒装），取消 `install_id` SHA-256 哈希与随机 `installation_generation`。`provider_id`、独立分区库名与权限主体键全部统一为插件唯一 UUID。声明了 `ui.locales` 时，文字键第一段避免与 `common`、`workbench` 冲突（[text-and-appearance.md](text-and-appearance.md)）。
- **`name`（允许同名）**：给人看的显示名称，**显式允许多个插件同名**（如官方「文档」与自定义「文档」并行安装运行、零冲突）。助理/AI 发现或调用遇到同名插件或同名能力时，平台一并返回全部候选（含唯一 UUID、显示名、官方标签、摘要与能力）交由 AI 结合上下文判断。
- **No plugin version, no runtime signing, lenient field parsing**: the Manifest has no `version` field and no `upgrade_compatibility`; a plugin is its UUID plus its content digest (the package digest, or the Manifest digest when there is no package). There is no `publisher.signature`, no `manifest_digest` byte-for-byte lock, and no strict `schema_version` / `host_api_version` / `additionalProperties: false` lock. Author and publisher fields are display only and take part in no identity hash, signature check or grant binding (signing is left to a future plugin market service).
- **对象一律开放（第 113 批 W1-b）**：动作输入里没在 schema 写出来的字段，平台在交给处理器之前就丢掉，不报错，所以处理器拿不到调用方夹带的身份或主人字段。
  - **查写错的字段名：** 丢掉不报错，但调用记录里会记下来。Home 下 `logs/action-calls.jsonl` 里那次调用的那一行，会有 `undeclared_fields`，列出被丢掉的字段名（例如 `["ids", "item.owner"]`），只有名字，不记值，也不在界面上显示。调用方字段名写错、调用「没生效」时，先查这里。
  - **缩小范围的字段都可选、缺省就是「全部」的写动作，要自己封闭输入：** 在那层对象上写 `additionalProperties: false`。这样字段名写错时会被拒绝，而不是丢掉后按「全部」执行，删得或发得比本意多（C-08）。真删除或往外发的动作，选择对象的字段应当必填。平台自己的例子是工作记录清理和释放评测留存。
  - 要读的字段一定写进 `input_schema`。
  - **确实要原样带过一层不逐个列名的字段**（例如交给路由或下一跳自己校验）：在那层对象上写 `additionalProperties: true`，平台把这一层整个交给处理器，不丢字段。身份、项目、会话仍只从调用上下文取，不从这层读。
  - `oneOf` / `anyOf` 的几个分支只差「有没有某个字段」也没问题：一个分支不能出现只有别的分支声明的字段，平台会替你补上这条。
  - 输出只查已声明字段，多出的字段原样交给调用方。
  - 不必再写 `additionalProperties: false`。
- `entrypoints[]`：`deployment: "local" | "server"` + `entrypoint` 路径。常用 `./index.js`。
- `kind`：所有插件逻辑完全一致，不再区分 `native` 与 `app` 的运行期特权或信任分级，按实际声明的能力块（views / actions / integrations / methods）统一装配到同一单扩展进程。

<a id="版本升级"></a>
## Upgrades without plugin versions

A plugin has no version number. Its identity is the plugin UUID; its content is the package digest (or the Manifest digest when there is no package). An unchanged digest reuses the installation. Changed content under the same UUID is a replacement the person confirms; there is no version order, no upgrade declaration and no `validateUpgrade` hook.

- **Upgrading means installing a new plugin.** A separate plugin has a new UUID and a new partition library. [Package and install](authoring.md#package-and-install)
- **Database changes need a new UUID.** A plugin library keeps one idempotent baseline (`CREATE TABLE IF NOT EXISTS`); there are no `databases.*.upgrades` steps. A same-UUID replacement of an installed package whose `databases` declaration differs is refused (`plugin.upgrade_validation_failed`).
- **Taking over an older plugin's data (`supersedes`, S14).** To migrate data from an older plugin UUID, declare `supersedes: "<old-plugin-uuid>"` on the new Manifest (app plugins only; never self). The install preview informs the person and records a revocable lasting `plugin:read-predecessor:<old-uuid>` grant on confirm (action-as-grant), plus an opt-in checkbox (`inherit_predecessor_grants`, default off) to copy lasting grants intersected with the new Manifest's declared capabilities (C-11). While granted, the plugin receives `services.predecessor` (`plugin_uuid`, `database(): PluginDatabaseReader | null`, `files: PluginOwnerFilesReader | null`) scoped strictly to the same partition (read-only WAL SQLite and `O_NOFOLLOW` file reads; `null` when absent). Migration timing and UX belong to the plugin; the predecessor and its database stay untouched as backup.
- **Kept data belongs to the UUID.** If the person kept the data when uninstalling, reinstalling the same UUID (with any content) takes it over. To start fresh, the person deletes the data when uninstalling.
- **Uninstalling and reinstalling never clears permissions.** Uninstalling (with or without the data), disabling and reinstalling the same plugin UUID never clears the long-lived grants in `UnifiedPermissionService`. The person can revoke the agreements an uninstalled plugin left, all at once, in Settings › 权限与放行 (`C-09`).

See the [local plugin development guide](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件版本升级) for the whole flow.

## 权限与能力

`permissions[]`：`permission` + `reason`（安装即授权，用户 2026-11-28：一次安装同意给出声明的全部，没有必需与可选之分；写 `required` 会被 SDK 拒绝），并可同时声明可选的 `reason_text`（`TextRef`，无参单行短句，不超过 200 字，面向用户写清「读取/修改什么、用来做什么」，温和直白、无黑话；与 `read_groups[].{title_text,description_text}` 及 `actions[].action.{title_text,description_text}` 沿同一静态目录文字合同校验）。真权限 = Host grant ∩ Manifest 上限。常见：

| permission | 何时 |
| --- | --- |
| `storage:private` | 本机私人库、计数、草稿 |
| `artifact:read` / `artifact:write` | 按类型读写 Artifact |
| `ui:register` | 样例注册 UI（CLI 脚手架） |
| `network:<host>` | 访问该主机 |
| `secret:<name>` | 凭据引用，不要自己存可导出密钥 |

**本机文件与网络（`local_access`，第 113 批）**：插件代码要绕过平台服务、直接读写本机文件或自己联网，在 Manifest 顶层写 `local_access: { files?: true, network?: true, reason_text }`。`reason_text` 写成文字引用（键放进语言文件），白话说清为什么要直接用。安装确认单上单列一行问用户一次（文字就是你的 `reason_text`），同意即长期有效（在 Home 范围记成 `local:files` / `local:network`），重装不再问；用户关掉的那项一直关着，重装也不会打开。只用平台服务（`services.*`）的插件不写它。声明 `terminal:run` 或 `local-tools:read` 的插件也在同一张确认单上同意一次，宿主在装进的空间记成长期允许 `service:<权限>`，规则相同（只记一次、关掉的保持关闭）。确认单与插件设置页上，平台认识的权限按平台的白话名显示，不认识的显示成「插件自己的权限」，你写的 `reason` 以「它说：」引出，所以 `reason` 要写成用户能看懂的一句话。

**平台保留的能力名**：`dir:`、`local:`、`asset:edit:`、`space:`、`tool:`、`action:`、`mcp-tool:`、`exec:`、`trust:`、`sessions:`、`operate:`、`service:` 开头的是平台写入统一权限服务的能力名（写法见合同 `platform/permissions` 的 `capability.*` 与 `RESERVED_CAPABILITY_PREFIXES`），插件的 `permissions[]` 不能用这些前缀：SDK 解析 Manifest 时以 `plugin.permission_invalid` 拒（第 113 批 X-3 起），这些能力只由本人的同意或设置记录。`review:<kind>`、`surface:browser`、`vcs:run`、`workspace:read` 这类平台定义、允许插件声明的权限照常写。

`requires[]`（可选依赖提示）：用于说明推荐配套的能力或插件，不在加载期拒启（`capabilities.consumes` 已删）。消费判断用 `action_scenes`，不再声明旧的判断能力（Feed、Inbox 都已不声明）。

`capabilities.provides` 是契约 id，不是别的插件包名。内部注册与路由按 `(provider_id, capability_id, version, project_id)` 精确索引（其中 `provider_id` 为插件唯一 UUID），允许多个同名插件同时暴露同名能力零冲突；只有同一提供方重复登记同一版本才算重复。引用一律经同一解析（kernel `resolveAction`）：写了 `provider_id` 就找那一个；没写而当前范围只有一个提供方就是它；有多个时报 `actions.provider_ambiguous` 并带全部候选（只按 `provider_id` 排序），平台不替调用方挑。授权清单不同：`required_actions` 里（以及平台给调用的 `allowed_actions` 里）没写 `provider_id` 的条目只认平台自带的提供方，指向任何插件的能力都要写明那个插件的 `provider_id`（插件 UUID）。没写时依赖检查仍按上面的解析找得到它，但插件真去调用时按没授权拒绝（`actions.forbidden`）。

**跨插件与跨能力同域默认放行（`scope_default`，决定 70）**：同一分区内已启用的插件经 `context.services.actions.invoke` 或统一能力目录调用其他已启用插件、工具、平台服务、技能或已连 MCP 时，**默认以插件权限为准放行**，除 `C-01..C-12` 硬安全底线（密钥隔离 `C-02`、路径红线 `C-03`、SSRF `C-04`、真正不可逆外部写 `C-08`、手动撤权 `C-09`、跨分区隔离 `C-11`）外**不做额外授权**——彻底取消 `capabilities.consumes` 二次白名单、目标权限重复申报、`plugin: false` 封禁、`actions:delegate` 门槛与自闭墙（self-only walls）。助理/AI 发现或调用未指定提供方且命中多个同名候选时，平台一并返回全部候选（含唯一 UUID、名称、官方标签、摘要与能力）交由 AI 判断。

## 装的时候用户会被问哪些声明

Manifest 里有两类声明会改变插件在别处的效果，安装或启用时统一由 `UnifiedPermissionService` 处理：

| 声明 | 用户同意的是 | 拒绝后 |
| --- | --- | --- |
| `ports.inputs[].default_source` | 「端口 X 默认读取某插件 UUID 的某输出口」 | 不绑，输入口等人自己连 |
| `ports.input_groups[].default` | 默认用这一组输入 | 不默认 |

写的时候记住：

- **全部插件统一安装流 ＋ 行为即授权（零签名仪式、零官方/第三方双标）**：点击安装/启用即属于**行为即授权**，基础声明能力直接永久生效；涉及高敏能力或额外默认连线时，由平台统一轻量权限服务层（UnifiedPermissionService）在当前抽屉提供一张清晰的**原地一次同意**确认单（支持批量勾选、一次应用，绝不把用户赶去设置页）。只要用户曾授予过该插件 UUID 的权限，**卸载再重装或停用再启用均自动继承并长期有效，不再重复弹窗确认**（仅当新增了此前从未授予过的高危权限时就新增项原地问一次）。
- 拒绝一项不阻止安装，所以被拒时插件仍要能用：别把核心流程建立在默认连线上，输入口要能手动连。
- A grant belongs to the scope, plugin UUID and capability. It survives restarts, replacements and reinstalls until the person revokes it or chose a one-time grant. [Package and install](authoring.md#package-and-install)
- 本人随时可以手动撤销，所有插件一视同仁、立即生效（`C-09`），撤回后立即解绑默认连线并阻断后续写入。撤销与授权变更只有本人能做：agent、MCP、工作流、别的插件都调不到。
- 预览显示的是声明本身（端口名、来源插件名与摘要），不是你另写的说明，所以端口名和插件 `name` 要让人看得懂。

## 按分区启用

内置插件都按分区（个人空间与每个项目）启用，个人空间和项目同构；第 108 批起登记上没有 `personal: true`。完整成员见[生成的插件登记](../../apps/local-host/src/plugin-registry.generated.ts)。

必选输入口会拉上能产出该类型的同伴插件；可选取消口（Diff）不拉同伴。Feed 启用会带上 Inbox：Feed 在 Manifest 的 `dependencies` 里把 Inbox 声明为 `enable_with: true`（第 109 批起，取代原 `registration` 上的 `companions`）。

市场卡片要同时有 catalog 的 `summary` 和一个 `navigator` 或 `island` 视图；没有这两种视图、页面只放在设置里的插件不进内建市场（Characters 是宿主的一节设置，不是插件，不在市场里）。

> 统一工作分区过渡（第 106 批起）：新插件的分区独立库（`databases.partition`）、本人设置（`person_settings`）、总览表（`overview_projection`）、推送声明（`push`）、市场分类（`market`）与通用随启用依赖（`dependencies`／`enable_with`）一律以 [partitions.md](partitions.md) 为准。

<a id="manifest-scenarios"></a>
## 平台协作场景按需适配（S01..S22）与自控刷新 / 限额

**核心解耦铁律（2026-11-29 硬性要求 · 严格 Opt-In）**：平台在全部 **22 类**跨插件聚合与协作场景（`S01..S22`）中，**只定义统一可序列化 Manifest 声明块、标准插件接口与基础设施原语**（统一 `refresh` 动作与事件、游标分页、二进制流式与 `BlobHandle` 旁路、单条复用 SSE、精准作用域 `invalidate(target)`、Bucket C `C-01..C-12` 与 14 条真物理/DoS 底线），**严禁**在平台代码或语言包中硬编码具体插件名、新增仅服务少数内置插件的编译期私有注册钩子（如 `pageClient`、`clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`default_enabled`、`surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`clientAssetSpecifiers`、`settingsClient`、`PLUGIN_OFFERS`、`INTEGRATION_DRIVERS`）、固定业务轮询周期、业务条数/长度/字节/速率硬顶或静默数据截断。

- **严格按需（Opt-In）**：插件只声明自己真实参与的场景块；未声明即零参与、零唤醒、零报错、零副作用，绝不填占位空壳。只要声明，官方内置、自造、创作台与外部安装插件享受 100% 平等协议与唯一 `plugin_uuid` 路由（零版本号、零运行期签名、零 `output_schema` / `additionalProperties: false` 硬拒）。
- **刷新主权归插件**：是否自动刷新、按什么策略刷新、点刷新钮只重读本地还是拉远端、哪些变更失效哪些聚合面，全部由插件在 Manifest 声明与运行期控制。
- **业务限额主权归插件**：除 14 条真安全/物理底线（压缩炸弹比、ZIP/gunzip 膨胀防护、清单与 OAuth 正则 ReDoS 步限、JSON/令牌嵌套栈深、LCS 步数预算、POSIX 路径与文件名上限、Node 单块连续 `Buffer` 上限、JS `2^31-1` 定时器夹紧、SQLite `busy_timeout`、幂等环表与 `C-01..C-12`）外，平台不强加任意业务大小/条数/长度/速率硬顶，也不静默 `.slice()` 截断数据。

### 1. Refresh and invalidation

Declare `refresh` on a view, the home slice, a search source, the overview projection, the mainline slice or badges. Each policy field is optional. A surface with an `onRefresh` handler can receive its plugin’s invalidations even without a policy. A containing page can also receive the object `kind` and `id` from a captured embedded installation in the same partition. Use these references to read changes with the current page’s permissions.

```ts
const refresh: PluginRefreshPolicy = {
  action: "notes.refresh",
  revalidate_on_visible: true,
  triggers: ["host.workspace.changed"],
};
```

- `interval_ms` runs while visible. The only ceiling is the JavaScript timer maximum of 2^31 − 1 milliseconds. Visibility and focus refreshes are independently opt-in through `revalidate_on_visible` and `revalidate_on_focus`. List event types already in `events.subscribes` or in `HOST_EVENT_TYPES`. Plugin-owned timers remain available.
- For a manual, interval, visible, focus or event trigger, `refresh.action` names the plugin’s own capability. ActionService passes `PluginRefreshInput` with `topics`, optional `subjects` and the trigger. The plugin chooses a local read or a remote fetch. Return `changed` and the ISO timestamp `refreshed_at`. An optional opaque `revision` identifies the slice, and `invalidated_topics` defaults to the input topics. An unchanged result or a matching revision skips delivery. Without an action the surface rereads directly.
- A successful command defaults to `invalidates: ["self"]` when the field is omitted. Set `action.invalidates` to precise topics, or use `[]` to suppress that refresh in place of `view_changed: false`. For a change known only after execution, call `services.ui.invalidate(target?)` or `host.invalidate(target?)`. The default target is the plugin’s own views. Other topics are `view:<id>`, `home`, `overview`, `search`, `mainline` and `badges`. Add `subjects` or `revision` when available. The host supplies the plugin and partition from the caller. With no receiver the call completes silently. Deactivation still revokes it (C-09).
- A running plugin with no declared views may call `services.ui.invalidate` silently. After deactivation the same service call is refused. An iframe uses its own page grant to call `host.invalidate`; the shell derives the plugin, partition and originating page. A sibling page of the same plugin can receive the change.
- Register `host.onRefresh(handler)` and keep the returned unsubscribe function. Each `RefreshEvent` includes a `trigger`, optional `target` and an `AbortSignal`. An invalidation rereads directly without calling the refresh action again. The originating page handles its own read and receives no echo. The shell delivers one handler at a time, merging later topics and subjects into one pending read. A whole-surface request wins, and a hidden surface receives its pending read once visible. Stop work on abort when the surface unmounts, its partition changes, or its authority ends.
- The shell forwards the shared stream to matching surfaces. Non-iframe surfaces receive `molis-work:view-refresh` on their root element without bubbling. On a replay gap, only visible surfaces with an `onRefresh` handler receive an `invalidated` event without a target. Aggregates mark revisioned slices dirty for their next opening. A directory frame updates membership in place.

**Build-time advisories.** Use `action.invalidates` on commands. Queries never send a refresh on success. An unrecognized topic is ignored individually. If every topic is ignored, the command has an explicit empty list and refreshes nothing. The checker points to each unrecognized entry in the authored manifest.

The checker also points to an unsubscribed, non-host event in `refresh.triggers`, a `refresh.action` missing from this plugin’s `actions`, or an `interval_ms` below 1,000. One second is a suggestion. When package code is available, a direct `services.ui.invalidate()` or `host.invalidate()` call without a declared view or aggregate gets a note with the file name. All six notes are for authors. Building, trying and installing a plugin can proceed with them.

### 2. 平台 5 项去限额基础设施原语（取代业务硬顶与静默截断）

1. **统一游标分页原语**：列表、总览、搜索、到期项、文件列表、SQLite 读取、主线与数据导出统一采用 `{ cursor: string | null, page_size?: number } -> { items, next_cursor, total? }`，无平台业务总数硬顶，页大小由插件或调用方自定。
2. **统一二进制流式与 `BlobHandle` 旁路**：HTTP 路由支持原生 `ReadableStream` / multipart 上传与无累计字节/行数强杀的背压 NDJSON/SSE 流；动作、事件、模型图片、`owner_files`、导出与推送的大对象统一走 `BlobHandle` 引用，消除 JSON+base64 缓冲上限与内置/沙箱不平权。
3. **零静默截断**：禁止平台在协议、存储、索引或渲染层静默截断业务文本或记录；视觉溢出 100% 交给 CSS（`text-overflow` / `-webkit-line-clamp` / 虚拟滚动），超长文档按块建立搜索索引。
4. **插件自主声明资源与生命周期偏好**：插件可按需在 Manifest 声明超时（如 timeout_ms）、后台并发（concurrency）、常驻/空闲回收偏好（`lifecycle` 的 keep_warm / idle_timeout_ms / stop_timeout_ms）与隐藏视图保活（`keep_alive`），配合协作 `AbortSignal` 与流式心跳取代机械 SIGKILL。
5. **动态能力派生配额**：模型最大输出 token 与上下文窗口从当前所选模型元数据动态派生；云同步配额由服务端套餐与增量 Delta 协议协商，客户端零硬编码配额锁。

### 3. 全部 22 类平台聚合与协作场景（`S01..S22`）怎么参与

协议设计稿：`specs/slimming-and-unified-permissions/s22-manifest-protocol-design.md`。22 类不是 22 套机制，只有四种形状；没写就零参与、零唤醒、零副作用。

**一条规则：参与写在动作上，策略写在块上。** 要让平台「读你的数据 / 让你做事」，就在自己 `actions[]` 的某个动作上声明角色（或用对应的 `defineXxxAction`），平台按动作目录找到它、以调用者身份经 ActionService 调、权限只问统一权限服务。Manifest 的块（`home`、`mainline`、`badges`、`overview_projection`、`ui.views[]`）只写这个面怎么刷新，不放指向动作的指针。平台能参与的面列在合同的 `PLUGIN_CONTRIBUTION_POINTS` 里（`@molis-ai/molis-work-contracts/platform/refresh`），`contributionPolicies(manifest)` 列出一份 Manifest 参与了哪些面。

| 形状 | 你写什么 | 场景 |
| --- | --- | --- |
| **甲 动作角色** | 动作上的角色：`search_source`（S02，自己的 `refresh` 也写在这里）、`intake` / `attach`（S05 新建、随手记、放入；S19 引导接收 `code_root` / `documents` / `drafts`；S07「从这一版继续」收 `artifact`）、`composer_source`（S06 `+` 来源）、`placement_relation` 与搬运/复制协议（S17）；类型标签：首页读数 `definePresentationOverviewAction`（S01）、后台任务 / 工作事件 / 运行记录（S04、S08）；判断场景 `action_scenes`（S20） | S01 S02 S04 S05 S06 S07 S17 S19 S20 |
| **乙 投影行** | `overview_projection { kinds, rolling_window?, event_window_days?, title_text?, refresh? }`（S03）、`attention { subjects, waiting? }`（S09），运行时用 SDK 写行；平台读行时不启动你的插件 | S03 S09 |
| **丙 按类型交换** | `artifacts` / `process_items`（S07）、`ports`（S16）、`events`（S15）、`sync` / `push`（S13）；按类型 ID 配对，不按插件；列表用 `Page`，大对象用 `BlobHandle`（随 S 线原语到位） | S07 S13 S15 S16 |
| **丁 服务声明** | `background { jobs, wakeups }` 与 `services.due`（S08）、`actions` / `methods` / `agent` / `memory_scene`（S12）、`terminal:run`（S18）、`connections` / `connection_services` / `integrations` / `image_generation` / `local_tools` / `local_access`（S21）、`ui.help` / `state_machines` / `observation.coverage`（S22） | S08 S12 S18 S21 S22 |
| **刷新（横切）** | 面上的 `refresh`、命令上的 `invalidates`、`host.onRefresh`、`services.ui.invalidate(target?)`，见本节第 1 小节 | S01–S04 S09 S11 S15 |

**The home page is the person's (S01, batch 113 home cut 1).** Your `overview` action and object presentations are all the home needs from you. The person arranges the page as blocks: each plugin gets one block, hidden until the person shows it, with the rows or cards and the number of rows shown first chosen by the person (the layout is `surfaces.home-layout.*@1`, kept per person in the project). Do not add a home entry, a pinned order or your own row limit for the home; page through your overview and let the person choose how much shows.

**Paging, not ceilings.** Readers of `overview.read` (S03) page until `next_cursor` is null. A positive `event_window_days` sets the owner’s recurring-event horizon; omit it to leave the horizon open. Installations page their own due entries (S08) with `services.due.list({ cursor, page_size })`. The work-terminal route reads the full text of each authorized `ui.subject_context` provider (S06) for copying or explicit PTY input; model consumers budget text against their model window.

**外壳与你的页面（S02、S11）。** 页签图标、视图、深链别名、能就地打开的记录种类、新建入口，都从你的 Manifest 现算进外壳的目录投影；外壳不进你页面的文档。视图上：

- `deep_link_aliases`：别的深链名也打开这个视图。
- `record_kinds`：这个视图就地打开哪些种类的记录。外壳打开这类记录（搜索命中、恢复页签、链接）时打开该视图并发 `open-record { kind?, id?, text?, reason }`；页面用 `host.onOpenRecord((request, signal) => …)` 接，显示出来就返回 `true`，有 `text` 时可调 SDK 的 `markRecordText(root, text)` 标出命中文字（`@molis-ai/molis-work-plugin-sdk/open-record`）。返回 `false` 或抛错，外壳给一句轻提示。没注册时，平台把 id 当作页面的选择交给它（页面自己的 `molis-work:select-item` 处理，或声明的行），页面以当前对象报出这条记录才算显示。`reason: "restore"`（重新载入后恢复上次开着的记录）可以不理。
- `embeddable: true`：允许别的插件按你的 UUID 在 `ui.embedded_plugins` 里嵌这个视图。
- `keys`（只用于 `side` 视图）：从任何分区打开它的全局快捷键，宿主分配并处理冲突。
- `keep_alive`：隐藏时尽量保留，是偏好、不保证常驻。

目录投影还带两样不用你另写的东西：你的 `plugin_uuid`（`?openPlugin=<plugin_uuid>` 与项目里的插件键一样能打开你，跨项目读到的行就这样链回你的页面），以及 `uses`——你的 Manifest 里声明的平台服务块（`image_generation`、`connections`、`local_tools`……）和申请的许可（如 `sources:pull_connector`）。平台页面要指向「做这件事的插件」时按 `uses` 找第一个声明了的，不按插件名，也没有另一份「提供什么」的名单。

**不存在的块**（别写，写了会被忽略）：`capture`、`context_providers`、`file_handlers`、`data_export`、`scheduling`、`settings`、`acceptance`、`ui.icon`、`ui.assets`、`toolbar_actions`、`home.widgets`，以及 `search.sources`、`mainline.events_action` / `tasks_action`、`badges.query_action`、`migration_action`。它们的需要分别由上表的角色、已有块或你自己页面里的界面覆盖。徽标的读数角色随 125-3 交付；前代迁移直接在 Manifest 顶层写 `supersedes` 并使用 `services.predecessor`。

### 4. Plugin Studio Advanced Settings

Plugin Studio's Coding Agent works by a set of development standards the person controls (`PluginStudioAdvancedSettings`, `horizontal/plugin-studio/src/settings.ts`). Every standard can be turned off, set to another level or rewritten in the person's own words, and the person can add rules of their own. `renderStudioStandardsPrompt(settings, role)` turns them into one Markdown section of the builder's system prompt for every round. They are guidance only: the Host never refuses a save, a build, a trial install or an install because one is not met, and never removes code the Agent wrote.

What an author working in Studio sees in the builder's prompt, by group (ids in brackets; all on by default):

- **Code and data**: indexes and cursor pagination (`indexes-and-pagination`); `scheduling: "concurrent"`, `caller.signal` and `beforeEffect()` for long work (`abort-signal`); degrade gracefully when an optional service is missing (`optional-capabilities`); `state_machines` at level `off`, `when-needed` (default) or `strict` (`state-machines`).
- **Interface and experience**: semantic CSS variables (`semantic-tokens`), light and dark (`dark-mode`), narrow split panes (`narrow-panes`), accessibility basics (`accessibility`), and explicit permission to keep a visual style of its own (`own-visual-style`).
- **Language and wording**: `current-only` (default) or `all` three locale files (`locales`); warm, brief, jargon-free text (`gentle-wording`).
- **Testing in the sandbox**: build and start in the sandbox's ExtensionHost after each change (`sandbox-smoke`); tests for core actions run against the sandbox's own database (`core-path-tests`); look at the views once in the preview, without needing a local browser (`preview-self-check`).
- **Working with the platform** (`platformIntegration`): opt into only the `S01..S22` Manifest blocks the plugin needs (`manifest-capabilities`); declare a refresh policy, implement `refresh` and `host.onRefresh`, invalidate precisely, keep `invalidates` to commands and intervals to a second or more (`refresh-discipline`, the same rules the build advisories above report); cursor pages, streams or `BlobHandle` for large content, and CSS for visual overflow (`pagination-and-streaming`).
- **The person's own rules** (`custom_instructions`) come last and take precedence over every standard.
- **Agent preferences**: model and reasoning effort inherit the workbench's unless set; 40 turns by default.

Settings have a Studio-wide layer and an optional layer per role (`roles[<role_id>]`), so a later Studio team can give each member its own standards, rules and model. A role's layer changes only what it names. The settings are read and saved through `plugin_builder.settings.get`, `.save` and `.reset` (saving and resetting are the person's alone, since every round follows them); `get` also returns the effective standards and the exact prompt section, so nothing the Agent is told is hidden. Saving accepts any shape: an unknown standard or level is kept and the default is used.

In the Studio, the builder works in the draft's own folder with the same file tools as Coding and checks its work in the Isolated Test Sandbox: `plugin_builder.build` bundles the draft, `plugin_builder.sandbox.test` starts the build the way an installed plugin starts (the Home's ExtensionHost, an empty library of its own, the Manifest's permissions granted in memory only) and reports its actions, views and any error with its stack, `plugin_builder.sandbox.invoke` calls one of the plugin's actions and reports the refresh targets it sent, and `plugin_builder.sandbox.reset` starts over empty. The sandbox never touches the person's data, and nothing it reports blocks a trial install or an install. A plugin written outside the Studio meets the same contract, so the same entry (`index.mjs` default export with `start`) and Manifest work in both.

## UI

- `ui.locales`：`{ default, available }` 声明随包提供的语言文件（`locales/<语言>.json`，推荐覆盖 `en`/`zh`/`ja` 并向 N 语种扩展；禁止写二元 `zh`/`en` 逻辑分支），详见 [text-and-appearance.md](text-and-appearance.md)。
- `ui.contributions`：contribution id 列表。
- `ui.views`：`view_id`、`slot`、`title`、`contribution_id`、`icon`（优先取平台图标集；未知图标名在 `molis-work plugin pack` 构建期告警，运行期优雅回退为默认 `package` 图标，不拒装整份清单）、`order`。可选 `accepts_objects`：这个插件的标签能按 id 打开一个对象，插件收 `molis-work:select-item`。工作台对象标签名单由宿主从运行中各插件 Manifest 写入页面的 `plugin_directory` 动态派生（BL-388 已落地），内置与运行时安装的插件声明后均可按对象开标签；不声明的，命中打开插件页。要在自己页面里就地打开某种记录，在视图上写 `record_kinds` 并用 `host.onOpenRecord` 接（见上文「外壳与你的页面」）；`searchRow` 是自带插件的旧登记，各插件改完后删。
- **槽（合同五选一）**：`navigator` 一级入口（底栏插件切换与 Dock）、`stage` 工作区工具面、`settings` 全局设置目录、`island` 底栏右侧的个人常驻入口（项目圆钮旁）、`side` 侧栏里的一个标签（见 [ui.md](ui.md#侧栏标签side)）。不要发明第六个。
- 没有 `ui.commands`：界面命令没有一处调用，已取消（BL-363），Manifest 写了会被拒。
- 贡献 descriptor 的 HTML Slot：`workbench.directory` / `workbench.main` / `workbench.overlay` / `workbench.settings` / `workbench.side`。`settings-page` 只能挂 settings。
- `kind`：`primary-page` | `embedded` | `overlay` | `settings-page`。

构建期 Native：第 44B 批起已没有。  
经 Plugin Runtime 启动的插件（`app`，以及 Images 这样的 `native`）：`start()` 返回的 `views` 必须覆盖 Manifest 每一条，否则启动失败。

所有 framed 插件页面由宿主统一下发 `<80 KB` 基础样式表 `molis-work-plugin-base.css`（含 `@container plugin-stage` 容器查询、四档版心/主从左栏令牌、`mw-*` 纸面控件与 `.mw-section-well` / `.mw-inset-group` / `.mw-inset-row` / `.mw-tabs__list--underline` / `.mw-glyph-status` / `.mw-signal` 原语）与共享微交互脚本（`molisBusy`、`molisToast`、`molisAutosave`、`molisEnhanceDateInputs`、`molisCopy`、`molisReflow`、`molisStreamText`、`molisFollow`）；完整视觉、动效与布局规范见 [UI 与视觉设计 Skill](../molis-design-ui/SKILL.md)。

## HTTP

两条路径，不要抄错：

1. **Manifest `routes`（第三方插件与新的内置插件）**：`routes[]`（`route_id`、method、`path` 带 `:name`）。Host 挂 `/api/plugins/<plugin_id>/`，处理器用 `bindPluginActionRoute` 转调动作。未声明路径到不了插件。经 Plugin Runtime 启动的插件必须兑现每条 `routes[].handle`；现役默认请求体上限为 12 MiB（每个项目里的实例都一样），要收得更少就声明更小的 `max_body_bytes`，要收更大的内容（如导入文件）可声明至多 96 MiB（100 663 296 字节，`packages/plugin-sdk/src/manifest.ts` 的 `MAX_ROUTE_BODY_BYTES`，超过的 Manifest 解析时被拒）；第 `113-4`/`113-5` 批起全面收口为原生二进制流式（`ReadableStream` / multipart、无累计字节/行数强杀的背压 NDJSON/SSE）与 `BlobHandle` 旁路原语，业务大小限额归插件自控（仅守 Bucket C 与物理安全底线）。
2. **构建期 Native**：第 44B 批起已没有（最后的 `/api/alchemist` 随旧炼金术士删除）。新的内置插件走第 1 条。`project_id` 由 Host 从当前项目注入，不要从 body / MCP schema 收。

写操作要 revision / 幂等；冲突可恢复。handler 用注入的 Module/端口，不 import 别的插件实现。

## actions / action_scenes

新插件通过 `actions` 提供查询、判断或操作，通过 `action_scenes` 贡献真实消费入口。不能仅写一个场景标签或让 Host 增加判断去向枚举。定义和公开类型在 contracts/platform/actions，SDK 的 `defineAction` 用同一份定义生成 manifest 与 handler 引用。

- 动作：身份与版本、名称、输入输出、语义类型、权限、作用域、允许入口。`required_scene` 可声明触发入口依赖的已启用判断绑定。
- 场景：事件触发、对象种类、提供的输入和接受的结果、作用域与权限。`event_schema` 和 `prepare` 将业务事件转换为函数上下文；私有 `state` 留给消费方。不同插件可以用同一个 `scene_id@version`，各自的场景并存、互不影响（用户决定 94）；平台场景的号（如首页 Dock）插件不能用，登记时报 `actions.scene_duplicate`。
- 兑现：运行实例提供 `bindings`、`bind`、`consume`；需要时提供 `prepare` 和 `failed`。绑定数据保留在原业务 owner。消费前核对业务对象；共同内核负责绑定修订、提供方实例和权限重查。
- 发现：Host 场景客户端根据注册合同判断兼容性，并从真实绑定反查使用位置。新场景无需更新 Host ID 名单。完整系统管理 UI 与部分旧编辑器尚在迁移，不能把注册成功等同于所有产品入口完成。

Manifest 里没有 `behaviors`、`function_scenes`、`judgment_subjects`（2026-10 删除）。可调用能力用 `actions`，消费判断用 `action_scenes`；Home、Inbox、Feed 的判断都已走共同场景。详情见 [Host 接线](host.md#接到统一判断场景) 和 [开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#统一动作与消费场景)。

## MCP（对外贡献）

方向：人/Agent → 本插件。插件对外的能力就是它声明的 `actions`：动作的 `audiences` 含 `mcp`，用户在「能力 → 对外接入」为某个客户端授权后进入 MCP 目录（授权默认长期有效，去除多余 `__v1` 版本后缀，不同插件暴露同名能力时以插件 UUID 短后缀区分并在描述中带上插件名与摘要供外部 AI 判断）。不另外登记 MCP 工具，没有按名称的开关。

- 动作输入只放业务字段；`project_id`、数据库路径、Web 地址、操作者身份都由 Host 注入。
- 插件的动作用 `scope: "project"`：插件在个人空间和每个启用它的项目各跑一份，分区由 Host 注入为 `project_id`（个人空间是 `personal`）；个人数据也是个人空间这个分区的，不写 `scope: "home"`（分区独立库与随本人设置分工见 [partitions.md](partitions.md)）。

`agent.mcp` 是反方向：插件里的 Agent 能不能调**外面**的 MCP。



## Artifacts / ports

- 成果库是平台界面与动作服务，不是可启停插件，也不能登记 `artifacts` 项目键或平台成果界面 id。提供方 `system.artifacts` 及既有能力引用不变；插件用同一套 SDK 动作读写成果，不依赖成果 UI 实现。
同步工作中草稿与只发布 Artifact 是不同需求。可选 `sync` 集合声明和本地快照适配见 [sync.md](sync.md)；它不自动开启上传或注册 Runtime 同步处理器。

- `artifacts.produces/consumes`：成果，人要留存、引用的固定版本，进成果库。`artifact_type_id` + `schema_version`。消费方按类型匹配，不指定生产者插件。
- 每种 `artifacts.produces` 写 `title`（显示名，如「文档」）与 `preview`（用 `defineArtifactPreviewAction` 定义、`bindArtifactPreview` 绑定的动作：只把这一版的 payload 转成 Markdown、CSV、文本或位图，不读存储）。工作对象能当场固定成一版的（Goal 收尾时交付），再写 `pin`：用 `defineArtifactPinAction(id, version, 对象种类, 显示名, 权限)` 定义，输入 `{subject_id}`，输出 `{artifact, recovered}`，内部就是你的「存为成果」；每种对象至多一个 owner；能当场固定的类型还要写 `compare`（`defineArtifactCompareAction` + `bindArtifactCompare`：读自己的对象、只比内容字段，答 same、changed、moved、missing（对象不在这个项目里时，`bindArtifactCompare` 的第五个参数告诉成果库它是否还在别处：移走不是删除），成果库据此提示「原对象之后改过了」「原对象已移到别处」）。能从已有成果新建对象的插件，在对应命令的 `intake.accepts` 声明 `{ kind: "artifact", artifact_types, file? }`。清单声明通过后，宿主还按 Home 检查成果类型和链接种类的唯一主人；内置目录另检查固定者与继续入口的覆盖。
- 自己的对象能链接到成果库里的某一版（文档正文里的版本链接）的，加一个 `defineArtifactReferrersAction(id, version, 对象显示名, 读权限)` 查询：输入 `{reference}`，返回链接到这一版的对象（`subject`、`title`、`open`）。正文里认链接用 `linksToArtifactVersion(body, reference)`。成果详情的「被谁引用」按协议问每个声明了它的插件，不写名单（例：`pages.artifacts.referrers`）。
- 在 Manifest `artifacts.links` 里声明了链接种类（自己的对象把某一版记为输入或产出，边写进上下文关联）的，再加一个 `defineArtifactLinkSubjectsAction(id, version, 对象显示名, 读权限)` 查询：输入 `{ids}`，返回这些 id 里现在还在、调用者读得到的对象（`id`、`title`、`open`），读不到的不返回（一个读不到的 id 不能让整批失败）；一次最多 200 个 id，`open` 只能指向你自己的 surface。受众由这个函数定成与 `artifacts.links` 相同，因为它以那个调用者的身份被问。「被谁引用」把你的对象列在你的插件名下，名字和打开位置就从这里来；没有这个动作，你的对象只显示 id（例：`goals.artifacts.link_subjects`）。
- `process_items.produces/consumes`：过程项，插件之间交换的数据（快照、变更集、回执），记在生产插件名下，不进成果库、侧栏文件和搜索。一种类型要么是成果、要么是过程项。端口发布一律记成过程项；直接记用 `services.processItems.record`。几个插件可以声明同一种过程项类型（例：研究和写作插件都交「研究摘录」）；每一份记的生产插件由平台按运行身份写。接收方用 `services.artifacts.listConsumable()` 不带条件取全部有权读取的，带 `{ producer_plugin_id }` 只要某一家、带 `{ artifact_type_id }` 只要某一类；条件只缩小，不放宽声明与授权。成果类型仍只有一个属主（S-82）。
- **新类型先写合同**（如 `packages/contracts/src/modules/workspace-artifacts.ts` 或该插件的 `modules/<id>.ts`），再声明 `produces`。只写端口、合同里没有这个类型，连不上。
- `copy_out: true`（写在 `artifacts.produces` 或 `process_items.produces` 的某个类型上）：本人可以把这类成果或过程项的正文带出项目，放进自己的 Shelf。宿主只把标了的类型给 Shelf，且只给标记的这一家产出的那几份；正文经你的文档或预览角色读（`defineArtifactDocumentAction` 或 `produces` 上的 `preview`）。不标就不能带出。只能写 `true`，`consumes` 上不能写。
- `ports.inputs/outputs`：按 Artifact 类型连接，不指定生产者插件。声明输出口必须同时 `artifact:write` 且类型在 `process_items.produces`（或固定后再选择的成果在 `artifacts.produces`）。输入同理 `artifact:read` + `consumes`。
- 输入口默认必选。项目启用时会拉上能产出该类型的同伴插件；可选取消口（Diff）不拉同伴。不会永远有生产者就不要声明必选入口。
- 缺绑定仍然可以 `start`。状态是 `missing`，Host 不会调用 `onUpstreamReady`。整份构建里没有产出者时，解析只记 `port_type_unsatisfiable`，插件不因此进 `blocked`。挡住启动的是必需 Capability、依赖成环，或依赖的插件被挡住。
- 产品里没有通用连线页：输入口由默认连线（下一条）接上，或由人在成果库详情把某一版接给插件输入（`artifacts.plugin_inputs.bind`，只对人开放）。`PluginWiringApi.bind` / `selectInputGroup` 在 Runtime 里。Local Host 没有挂 `/api/plugins/:id/ports`。
- 默认连线由消费方自己的 Manifest 声明：输入口写 `default_source: { plugin_id, port }`（指向目标插件唯一 UUID 的输出口，类型必须相同），有输入组的写一个 `default: true` 的组（至多一个）。宿主在两个插件都在分区里运行、这个口什么也没读时按 `UnifiedPermissionService` 授权自动接上（人选过的来源或固定成果版本不被覆盖；来源插件不在、没有那个口或类型不同就不接）。所有插件一视同仁——**不绑定发布者签名或清单摘要**，点击安装/启用行为即授权或原地一次同意后**默认长期有效**（卸载重装不清理），本人随时可手动撤销并解开默认连线，人选的来源不动。
- 输出口：`services.outputs.publish`、`invalidate(port, 给人看的原因)`、`retain(引用)`。同一轮输入是否算一组，由 Host 创建 client 时附上 `scope_key`。`publish` 参数里没有这个字段。
- `input_groups`：组之间换着用；选中的那一组端口生效，其余不绑也不算失败。
- 完整输入一次送达 `onUpstreamReady`；失效走 `onUpstreamUnavailable`。Host 不投递半套。
- 输入状态的 `missing.reason` 区分未选择和已失效，界面保留 waiting/unavailable 的语义。输入通知刷新当前投影，不是一次性业务命令。`onUpstreamReady(inputs, context)` 接到可用且未归档的固定版本；异步读取后、更新投影前调用 `context.beforeEffect()`，并把 `context.signal` 传给可取消操作。Host 从已提交的领域 journal 发现失效/归档并重算既有输入图。新实例重新读取当前输入，不能把重启通知当作再次执行外部操作的授权。

## 插件事件总线（不是判断场景）

三件都叫「事件」，别混：

| 叫法 | 是什么 | 给谁 |
| --- | --- | --- |
| 判断场景 | 首页 / Inbox / Feed 上判断亮哪颗按钮 | `action_scenes` |
| 插件事件总线 | 插件之间打招呼 | Manifest `events` + `onEvent` |
| Integration Signal | 外部世界进来的消息 | Connector → Feed Item |

总线规则：

- `events.publishes` / `subscribes`。订阅必须列出 `from_plugin_ids`。来源没装只是不匹配，不算激活失败。宿主事件（`host.review.settled@1`、`host.workspace.changed@1`、`host.assistant.work.changed@1` 等，见 `HOST_EVENT_TYPES`）例外：不写来源，不落库；`host.review.settled` 只投给发起审查的那个安装，`host.workspace.changed` 广播给声明并持有 `workspace:read` 的订阅者，`host.assistant.work.changed` 只投给拥有相关对象种类的安装，写法见 `host.md`。
- 正文上限 16 KiB。更大的走 Artifact 引用。
- 禁止发布 `molis.` / `host.` 命名空间的事件；订阅只能订宿主登记过的那几种。
- **事件 id 放合同**，不放发布者插件包。Coding 的 `file-changed` 在 `workspace-artifacts` 合同里，Git 只点名 id，不 import Coding 实现。
- `PluginDefinition.event_types` 的 `validate` 必须覆盖自己 publishes 的每一种；Host 只存校验通过的。
- 发布：`context.services.events.publish({ event_type_id, type_version, payload })`。没声明 publishes 就没有 `services.events`。
- 接收：`start()` 返回的 contribution 上写 `onEvent(event, delivery)`（Git 用来刷工作区）。使用订阅安装自己的身份及 `delivery.signal`，每次异步等待后、写入前调用 `delivery.beforeEffect()`；传给 Host 端口时继续传该控制，不能长期保留原发布 Action 的临时授权。
- 落分区库，按 (订阅者 UUID, 来源 UUID) 串行。同一分区里跑在不同实例的插件（比如有自己分区库的 Coding 与主库组里的 Git）照样互通：一个实例接受的事件由宿主递给同分区的其他实例，各用各的游标；不跨分区。重启续接未派出的工作，重装同一插件不清理其 `UnifiedPermissionService` 长期权限。
- 处理前持久记录 delivering，确认前重查实例与订阅。处理器已开始但崩溃或被手动撤销，结果未知则隔离，不能自动重试；启动失败且没有派出处理器时可以恢复。普通处理器异常记录后不自动重投，不能声称任意副作用 exactly-once。Host 关闭先 `await events.close()` 再关闭数据库。
- 隔离事件由人从项目「插件 → 待核对的插件通知」核对后明确 retry/skip（重试存在重复副作用的可能，须在确认中说明）。插件不能给自己恢复；手动撤权（`C-09`）立即生效并阻断后续写入。

**总线只在 Plugin Runtime（`createPluginPlatform`）启动的插件里跑**：登记上有 `project_runtime` 或 `runtime` 的内置插件，以及已安装插件。构建期 Native 已没有；给它们抄 Coding 的 `events:` 块，运行时不会投递。

对照：Git 订阅 Coding 的文件变更；Coding 发布 file-changed / workspace-invalidated。

## agent 块

仅 Agent 驱动才需要。至少有一个角色。`execution`：`read-only` | `text-edit` | `workspace-write`，省略等于只读，启动后不能自己放宽。只读角色（包括定时任务、后台任务里跑的那一轮）按空间默认就能读本项目的只读查询（同域默认放行，决定 D-23）：没有逐任务的读取授权要声明，也没有授权区域要在页面上留位置。

每个角色写 `role_id`、`name`，用 `prompts` 点名自己的提示词，用 `host_tools` 点名能叫的 Host 工具。不写 `prompts` 时，运行组合会把本插件声明的全部提示词交给这个角色；解析器同时要求有一条与 `role_id` 同名的 Prompt，否则 Manifest 无效。只读角色点名自己的那几条。

一个插件有几种用途（规划、执行、讨论……）时，每种用途是一个独立角色。角色定义（`AgentRoleDeclaration`）不再支持旧的按角色 `skills: { allowed, default }` 字段（已于第 09 批移除）；技能统一在 `agent.skills`（供本插件 Agent）或顶层 `methods`（供其他 Agent）声明，执行权限仍由角色的 `host_tools` 与平台授权约束。

提示词层级是 `base` | `role` | `project`，省略等于 `role`。`task` 是用户这一次写的，插件声明会被拒绝。提示词正文放在 `PluginDefinition.agent_prompts`，Skill 正文放在 `PluginDefinition.agent_skills`，不进 Manifest；Manifest 声明的每段 Prompt、`compaction` 与 `ending_review` 都要在 `agent_prompts` 里有正文，否则开跑时角色是空的。所有插件在统一单扩展进程里由 Host 从 Manifest 的 `agent` 与定义的正文统一登记（内置、创作台与外部插件同一条路，PG-051），停下后按「未运行」留在设置里，作者不必再另接一份 catalog。正文与缺失检查见 [authoring.md](authoring.md#sdk)。

`subagent_workspaces: "required"` 只放在只读父角色上（Coding 的协调者、并行写入）。Working folders are Host facts: read the project's folders, each read-only or read-write with exactly one default working directory, through `projects.directories.get` (see "当前项目设置能力" below); a parallel writer's own worktree is made by the Host and known by its `worktree_id`, and is not one of the project's folders.`directory_input_port` 不会让 Host 采信目录。

今天三例：`plugins/native/coding`（kind `app`），以及 `plugins/native/schedule`、`plugins/native/todo`（kind `native`）。不要把 Coding 的 agent 块抄到普通内容插件。合同里还有 `compaction`、`ending_review`、`text_sources`、`skills`，只有 Coding 用了 `compaction`、`ending_review` 与 `skills`，先不要写成必填。`ending_review` 指向自己 `prompts` 里的一条：仅当可写的一轮在回复中**显式声称完成了写入**、却零写工具调用时，宿主才用它对照事实核对收尾（普通问答零二次模型调用；用户可在「设置 › 提示词」调整）；不声明就不核对。

## Integration

`kind: "integration"`。`definePollingIntegrationPlugin`：Manifest + `createProvider(context, binding)` → 每个来源一对 Connector Driver + Signal Adapter；Manifest 的 `connection_services`、`integrations` 声明它的服务与用途。Host 只看 Contract 和 Receipt。细节：[integrations.md](integrations.md)。

## 当前项目设置能力

Project folders follow the **two-layer model (decision 70, batch 113 D-10)**: folders the operating system has granted to Molis Work are readable by default; on top of that, each folder linked to a project has exactly one switch, read-only (只读) or read-write (可读写). Folders the person adds start read-write; a folder a tool brought in starts read-only until the person confirms it. There is no single output folder and no slot limit, and the same folder may be linked to several projects at once (another project's default location included). Each project has exactly one **default working directory** (默认工作目录): where a round, a terminal or a write that names no folder goes. It is always read-write and cannot be removed; it starts as the project's default location `outputs/<project_id>/`. Import `projectDirectoryActions` from `contracts/modules/projects`; an enabled plugin in the same partition may call `invoke(projectDirectoryActions.get, {})` (empty input; nothing listed in the Manifest) and gets the current project's `{ project_id, directories, source_links, instructions, revision }`: each entry of `directories` has `workspace_id`, `canonical_path`, `display_name`, `access` (`"read"` | `"read_write"`), `default` (boolean) and `state` (`ok`, `missing`, `not_created`). Writing or starting a process in a read-only folder is refused with `projects.directory_read_only`; reading is always allowed. A read-only terminal (one that may start in a read-only folder but not write) is not built yet: terminals still refuse read-only folders. Never pass a project_id; the Host answers only the current project's folders.`projectSettingsCapabilities` 现在只剩 Agent 运行时的两项（`runtime`、`selectRuntime`）。

There is no "browsing folder" setting: which folder a page looks at is the page's own state and is not written back to the project. A write is allowed by whether the folder is read-write now, kept in the unified permission service as `dir:write:<workspace_id>` (the `C-03` sensitive-path and `../` lines still hold). Linking folders and flipping the switch are the person's, through protected entries: a plugin page may call `host.workspaces.add(path)` to ask to link a folder, or `host.workspaces.setReadWrite(workspaceId)` for the 「改成可读写」 button beside a `projects.directory_read_only` refusal; the Host confirms in its own dialog.Coding 并行写手的独立工作树由宿主建、按 `worktree_id` 认，不是项目的目录。

`settings` 槽只放页面，不给其他插件读权；`storage:private` 只存自己的偏好。项目指导（原项目说明）已于第 44 批迁归平台 `modules/projects`（`projects.guidance.*`），不再属 Goals。归属与例子见 `docs/platform/PROJECT-SETTINGS.md`。

生产事件要从事实 owner 的提交或回执接出，不能从审批通过或一次历史查询推断新执行。Coding `run-updated`、Git `operation-updated` 是刷新提示，包含失败/未知状态；不冒充旧的 review 失效或 file-changed 协议。Host 按项目和 activation 装配、停止时注销；提示到 Git 后只失效视图 revision。可靠业务副作用仍需要自己的提交一致性，不能由 UI revision 冒充持久 outbox。
