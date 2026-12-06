# 插件要素词典

Manifest 定义在 `packages/contracts/src/platform/plugin-manifest.ts`，仍从 `@molis-ai/molis-work-contracts/platform/plugin` 导入。用不到的块省略。声明了就必须兑现。

## 身份

- **唯一 UUID 身份（决定 70）**：每个插件只有唯一 UUID 身份（官方内置插件保留固定 UUID，仅在展示层带可选 `official` 标签；创作台与外部插件发布即生成新 UUID）。彻底取消反向域名命名空间锁（不再按 `io.molis.work.` 前缀或发布者信任等级拒装），取消 `install_id` SHA-256 哈希与随机 `installation_generation`。`provider_id`、独立分区库名与权限主体键全部统一为插件唯一 UUID。声明了 `ui.locales` 时，文字键第一段避免与 `common`、`workbench` 冲突（[text-and-appearance.md](text-and-appearance.md)）。
- **`name`（允许同名）**：给人看的显示名称，**显式允许多个插件同名**（如官方「文档」与自定义「文档」并行安装运行、零冲突）。助理/AI 发现或调用遇到同名插件或同名能力时，平台一并返回全部候选（含唯一 UUID、显示名、官方标签、摘要与能力）交由 AI 结合上下文判断。
- **零插件版本号、零运行期签名、宽容字段解析**：取消插件 SemVer `version`、`publisher.signature`、`manifest_digest` 逐字比对与严格的 `schema_version` / `host_api_version` / `additionalProperties: false` 硬锁。作者/发布者信息仅作展示用途，不参与任何身份哈希、验签或授权绑定（签名留待未来插件市场独立服务）。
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
## 升级与可选迁移（无插件版本号）

**插件不设版本号，升级视作安装新插件（决定 70）**：彻底取消插件 SemVer 解析、`upgrade_compatibility`、`compatible_from_versions`、`migratable_from_versions`、`validateUpgrade` 与原地升级/回滚引擎（官方内置、创作台与外部插件全部一致，零内置 `HOST_BUILD_TRUST` 特权分支）。

- **升级 = 新 UUID ＋ 新独立分区库**：发布新版即分配全新插件 UUID，安装后拥有自己独立的分区库，与旧插件并行共存、互不破坏，彻底消灭跨代版本兼容崩溃。
- **轻量可选迁移工具**：仅当新插件确有数据迁移需求时，由新插件在 Manifest 主动声明所替代的旧插件 UUID（`supersedes`），并调用平台提供的轻量可选迁移工具——受控只读读取旧插件的独立分区库与文件，并可选引导用户一键继承旧权限；旧插件与旧库保持原样不动，作为天然备份。
- **同插件卸载与重装绝不清理权限**：卸载（无论是否清除业务数据）、停用与重新安装同一个插件 UUID，均**绝不清理 `UnifiedPermissionService` 中已授予的长期权限**；若卸载时选择保留业务数据，重装同一 UUID 直接无缝重连原有独立分区库，零版本比对、零重复弹窗。

完整流程见[本地 Plugin 开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件版本升级)。

## 权限与能力

`permissions[]`：`permission` + `reason`（安装即授权，用户 2026-11-28：一次安装同意给出声明的全部，没有必需与可选之分；写 `required` 会被 SDK 拒绝），并可同时声明可选的 `reason_text`（`TextRef`，无参单行短句，不超过 200 字，面向用户写清「读取/修改什么、用来做什么」，温和直白、无黑话；与 `read_groups[].{title_text,description_text}` 及 `actions[].action.{title_text,description_text}` 沿同一静态目录文字合同校验）。真权限 = Host grant ∩ Manifest 上限。常见：

| permission | 何时 |
| --- | --- |
| `storage:private` | 本机私人库、计数、草稿 |
| `artifact:read` / `artifact:write` | 按类型读写 Artifact |
| `ui:register` | 样例注册 UI（CLI 脚手架） |
| `network:<host>` | 访问该主机 |
| `secret:<name>` | 凭据引用，不要自己存可导出密钥 |

**本机文件与网络（`local_access`，第 113 批）**：插件代码要绕过平台服务、直接读写本机文件或自己联网，在 Manifest 顶层写 `local_access: { files?: true, network?: true, reason_text }`。`reason_text` 写成文字引用（键放进语言文件），白话说清为什么要直接用。安装时会问用户一次，同意即长期有效（记成 `local:files` / `local:network`），用户可随时撤销。只用平台服务（`services.*`）的插件不写它。SDK 现在只核形状，安装时那一问在第 113 批后续步骤接上。

**平台保留的能力名**：`dir:`、`local:`、`asset:edit:`、`space:`、`tool:`、`action:`、`mcp-tool:`、`exec:`、`trust:`、`sessions:`、`operate:` 开头的是平台写入统一权限服务的能力名（写法见合同 `platform/permissions` 的 `capability.*` 与 `RESERVED_CAPABILITY_PREFIXES`），插件的 `permissions[]` 不要用这些前缀，第 113 批后续步骤起安装时会被拒。`review:<kind>`、`surface:browser`、`vcs:run`、`workspace:read` 这类平台定义、允许插件声明的权限照常写。

`requires[]`（可选依赖提示）：用于说明推荐配套的能力或插件，不再强制同步写入 `capabilities.consumes` 或在加载期拒启。消费判断用 `action_scenes`，不再声明旧的判断能力（Feed、Inbox 都已不声明）。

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
- **授权永久有效且不绑定签名或清单摘要**：授权记录统一保存在 `UnifiedPermissionService`，主键为稳定 `(scope, plugin:<uuid>, capability)`——**彻底移除 `manifest_digest`、`publisher.signature` 与倒计时 TTL 绑定**。重启、卸载重装或兼容调整均不作废既有授权；只有用户显式选「仅允许本次」或主动手动撤销才失效。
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

### 3. 全部 22 类平台聚合与协作场景（`S01..S22`）Opt-In Manifest 速查表

> 下表列出第 `113-4`～`113-6` 批收口后的终态统一 Opt-In Manifest 块；插件仅声明自己参与的行，未声明即零成本、零唤醒。

| 场景 | 平台聚合 / 协作场景 | Opt-In Manifest 块与核心字段（按需申报） | 标准插件接口与自控刷新 / 限额要点 |
| :---: | --- | --- | --- |
| **S01** | Home cards and refresh | `home.refresh` | The optional `refresh.action` refreshes the plugin’s slice. Publish to the `home` topic and page its records by cursor. |
| **S02** | 全局搜索与 `⌘K` | `search`（sources：支持索引同步 list_action 与免落库实时直查 query_action，可配 refresh） | 按块索引零 32K 截断、游标分页零 400 候选顶；变更时经 `invalidate`（topics 含 search）增量更新，经 `MessagePort` 支持跨 `srcdoc` 定位高亮 |
| **S03** | 跨项目总览 / 个人空间汇总 | `overview_projection`（开放可扩展 kinds、refresh、rolling_action、title_text） | 全员统一独立分库单表 `molis_overview_rows`，游标分页去 500 行 / 90 天硬顶；完成经外壳单 SSE 推就绪事件，彻底消除 750ms 轮询 |
| **S04** | 主线、事项线与后台运行状态 | `mainline`（events_action / tasks_action / item_sources / refresh）与 `background`（jobs / concurrency） | 平权开放后台作业与并发声明；按 `(plugin_uuid, partition_id, revision)` 切片缓存 ＋ 渐进流式聚合，经 `invalidate`（topics 含 mainline）增量推送 |
| **S05** | 快捷新建、选区、拖放与指令面板 | `capture`（quick_entries / drop_targets / commands，统一吸收 `intake` / `attach`） | 接收 text / url / files(mime/ext) / artifact / selection，文件走流式 `BlobHandle` 零 4000 字截断，取代首页私有随手记与桌面硬编码拖放 |
| **S06** | 资料引用、上下文注入与 `@` 提及 | `context_providers`（subject_context / mention_sources / composer_sources） | 统一 `EntityRef` 引用，去 4 插件硬顶与 12K 静默截断，按当前模型窗口动态分段加载正文 |
| **S07** | 成果库、文件预览与导入导出 | 统一 `artifacts`（以 visibility 合并 `process_items`，默认开放 `copy_out`）＋ `file_handlers` ＋ `data_export` | 流式导出独立分库全部表与 `owner_files`（NDJSON/tar 零 5000 行 / 2 MiB 截断与第三方禁令），支持按扩展名/MIME 注册预览与导入导出 |
| **S08** | 定时、到期提醒与计划运行总览 | `scheduling`（wakeups / due_reminders / missed_policy / retry_policy / missed_retention_days） | 单表调度统一 `onDue` 回调与游标分页列表，去 1000 条与 500 字截断，跨时间权限直走 `UnifiedPermissionService` |
| **S09** | 通知、待你处理与未读徽标 | `attention`（脱离主库事务、分库全员平权）＋ `badges`（query_action / refresh） | 插件经统一徽标接口自主推/更新 Dock、标签与侧栏红点/计数，随单 SSE 实时刷新，去 500 条与 4KB 硬顶 |
| **S10** | 设置与偏好面板 | `settings`（schema 声明式自动表单 / entries / person_keys / view_id 自定义 `srcdoc` 页） | 对齐 Device / Home / Project 三层，统一 `services.settings`（去 64 键 / 16KB 限额与 `settingsClient` 内置特例） |
| **S11** | 分屏、标签、深链、图标与顶栏动作 | `ui`（icon 支持内置名或包内清洗 SVG；views 支持 refresh / keep_alive / toolbar_actions / deep_link_aliases；assets / locales / help） | 全员统一按需懒加载 `srcdoc` iframe（无限分屏仅挂可见 N 格并尊重 `keep_alive`），Tab/图标/深链 100% 运行期动态目录驱动，零静态烘焙表 |
| **S12** | 助理工具发现、同名消歧与角色技能 | `actions`（去 `@1` / `output_schema` / `additionalProperties: false`）＋ `methods` ＋ `agent`（无签名角色模板）＋ 热注册 `memory_scene` | 目录按 `(plugin_uuid, capability_id, partition_id)` 索引，同名全返 `{ plugin_uuid, name, official?, summary, capabilities }` 交 AI 消歧，模型预算动态派生 |
| **S13** | 跨分区推送与云同步 | `sync`（collections，命名空间 `{ plugin_uuid, collection_id }`）＋ `push`（kinds，去 16/32/16 顶） | 全员独立分库平权接入增量 Delta 同步与跨库星型推送，大对象走 `BlobHandle`，删除客户端 100MB 硬顶 |
| **S14** | 可选数据自迁移 | `supersedes`（前代 `plugin_uuid`）＋ `migration_action`（普通插件省略） | 平台按需提供轻量只读迁移工具访问前代分库与 `owner_files` 并可选复制长期授权，旧库保留作天然备份，零 SemVer 与重型升级引擎 |
| **S15** | 插件间事件总线与精准失效广播 | `events`（publishes / subscribes，去版本锁、支持宽容来源订阅与 `BlobHandle` 大载荷） | 统一精准作用域 `invalidate(target)` 打通服务端事件 → 壳层单 SSE → 目标前端帧/首页切片，消除全局失效风暴 |
| **S16** | 插件间类型化端口连线 | `ports`（inputs / outputs / input_groups） | 取消 `default_source` 内置特权与签名锁，按类型与 `plugin_uuid` 对等连线，同分区默认放行 `scope_default` |
| **S17** | 对象放置与跨项目搬运/复制/转成 | `placement`（convertible_from / copy_adapter / relations） | 复用推送/同步对象导出原语，流式项目复制零 50K / 512MiB 硬顶与静默标题截断，遇未启目标插件支持原地一键启用 |
| **S18** | Terminals and object context (decision 77) | No `work_terminals`. Object context goes through `ui.subject_context` (`S06`); plugins run terminals with `services.terminal` (`terminal:run`). | The assistant can invoke a plugin's terminal-backed action; plugin and assistant terminals share one underlying host. |
| **S19** | 项目引导与场景蓝图采纳 | 通用 `onboarding_intakes` ＋ `adopts`（删除 `demo_seed` / `regenerable_demo` 特殊种姓） | 去 30/80 硬顶与封闭 Schema 锁，引导文案按发现的 `manifest.name` 动态插值，绝不硬写具体插件名 |
| **S20** | 判断规则消费场景与成果验收 | `action_scenes`（含可选默认规则，全员平权无 `host` 保留键）＋ `acceptance`（subject_kinds） | 统一经标准事件挂接平台逐项审阅栏，去硬编码条数上限与 `home_dock_default` 特例 |
| **S21** | 外部账号连接、集成驱动与本机工具 | `integrations`（开放 source / document_import / web_search / mailbox / repository 全驱动类型）＋ `connection_services` ＋ `local_tools` | 移除平台封闭服务表与沙箱禁令（按 `C-04` 源策略校验），流式代理零 256KB/512KB 硬顶，OAuth 完成走单 SSE，生图并入统一模型提供方 |
| **S22** | 按需帮助、自愿状态机与观测覆盖 | `ui.help` ＋ 自愿按需 `state_machines` ＋ 可序列化 `observation` | 去 16/12/12 与 32/64/256 硬顶，运行期仅拦越权非法状态转移，所有插件平等通过 Manifest 声明观测覆盖（迁出编译期 `registration`） |

```ts
// 终态 UnifiedPluginManifest 按需装配骨架（省略不参与的块）
export interface UnifiedPluginManifestSkeleton {
  readonly plugin_uuid: string;
  readonly name: string;
  readonly official?: true; // Display badge only.
  readonly entrypoints: readonly { readonly deployment: "local" | "server"; readonly entrypoint: string }[];
  readonly permissions?: readonly PluginPermissionDeclaration[];
  readonly databases?: { readonly partition?: PluginPartitionDatabaseDeclaration };
  readonly owner_files?: PluginOwnerFilesDeclaration; // entries + read/write permissions; the folder is named for plugin_uuid
  readonly routes?: readonly PluginRouteDeclaration[];
  readonly lifecycle?: { readonly keep_warm?: boolean; readonly idle_timeout_ms?: number; readonly stop_timeout_ms?: number };
  readonly background?: { readonly jobs?: readonly PluginJobDeclaration[]; readonly concurrency?: number };
  // 以下 S01..S22 均严格 Opt-In：
  readonly ui?: { readonly icon?: string | { readonly svg_path: string }; readonly views?: readonly unknown[]; readonly assets?: readonly string[]; readonly locales?: unknown; readonly help?: unknown };
  readonly home?: { readonly refresh?: PluginRefreshPolicy };
  readonly presentation?: { readonly objects?: readonly unknown[] };
  readonly search?: { readonly sources: readonly SearchSourceDeclaration[] };
  readonly overview_projection?: { readonly kinds: readonly string[]; readonly refresh?: PluginRefreshPolicy };
  readonly mainline?: { readonly events_action?: string; readonly tasks_action?: string; readonly refresh?: PluginRefreshPolicy };
  readonly capture?: { readonly quick_entries?: readonly unknown[]; readonly drop_targets?: readonly unknown[]; readonly commands?: readonly unknown[] };
  readonly context_providers?: { readonly subject_context?: readonly unknown[]; readonly composer_sources?: readonly unknown[] };
  readonly artifacts?: unknown;
  readonly scheduling?: { readonly wakeups?: readonly unknown[]; readonly due_reminders?: boolean; readonly missed_policy?: "run_now" | "skip" | "ask" };
  readonly attention?: unknown;
  readonly badges?: { readonly query_action?: string; readonly refresh?: PluginRefreshPolicy };
  readonly settings?: unknown;
  readonly actions?: readonly unknown[];
  readonly methods?: readonly unknown[];
  readonly agent?: unknown;
  readonly memory_scene?: string;
  readonly sync?: unknown;
  readonly push?: unknown;
  readonly supersedes?: string;
  readonly migration_action?: string;
  readonly events?: unknown;
  readonly ports?: unknown;
  readonly placement?: unknown;
  readonly adopts?: readonly unknown[];
  readonly action_scenes?: readonly unknown[];
  readonly acceptance?: { readonly subject_kinds: readonly string[] };
  readonly integrations?: readonly unknown[];
  readonly connection_services?: readonly unknown[];
  readonly local_tools?: unknown;
  readonly local_access?: { readonly files?: boolean; readonly network?: boolean; readonly reason_text: unknown };
  readonly state_machines?: readonly unknown[];
  readonly observation?: unknown;
}
```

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
- `ui.views`：`view_id`、`slot`、`title`、`contribution_id`、`icon`（优先取平台图标集；未知图标名在 `molis-work plugin validate` 构建期告警，运行期优雅回退为默认 `package` 图标，不拒装整份清单）、`order`。可选 `accepts_objects`：这个插件的标签能按 id 打开一个对象，插件收 `molis-work:select-item`。工作台对象标签名单由宿主从运行中各插件 Manifest 写入页面的 `plugin_directory` 动态派生（BL-388 已落地），内置与运行时安装的插件声明后均可按对象开标签；不声明的，命中打开插件页，有 `searchRow` 的再点那一行。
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

- `events.publishes` / `subscribes`。订阅必须列出 `from_plugin_ids`。来源没装只是不匹配，不算激活失败。宿主事件（`host.review.settled@1`、`host.workspace.changed@1`）例外：不写来源，不落库；前者只投给发起审查的那个安装，后者广播给声明并持有 `workspace:read` 的订阅者，写法见 `host.md`。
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

仅 Agent 驱动才需要。至少有一个角色。`execution`：`read-only` | `text-edit` | `workspace-write`，省略等于只读，启动后不能自己放宽。

每个角色写 `role_id`、`version`、`name`，用 `prompts` 点名自己的提示词，用 `host_tools` 点名能叫的 Host 工具。不写 `prompts` 时，运行组合会把本插件声明的全部提示词交给这个角色；解析器同时要求有一条与 `role_id` 同名的 Prompt，否则 Manifest 无效。只读角色点名自己的那几条。

一个插件有几种用途（规划、执行、讨论……）时，每种用途是一个独立角色。角色定义（`AgentRoleDeclaration`）不再支持旧的按角色 `skills: { allowed, default }` 字段（已于第 09 批移除）；技能统一在 `agent.skills`（供本插件 Agent）或顶层 `methods`（供其他 Agent）声明，执行权限仍由角色的 `host_tools` 与平台授权约束。

提示词层级是 `base` | `role` | `project`，省略等于 `role`。`task` 是用户这一次写的，插件声明会被拒绝。提示词正文放在 `PluginDefinition.agent_prompts`，Skill 正文放在 `PluginDefinition.agent_skills`，不进 Manifest；Manifest 声明的每段 Prompt、`compaction` 与 `ending_review` 都要在 `agent_prompts` 里有正文，否则开跑时角色是空的。所有插件在统一单扩展进程里由 Host 从 Manifest 的 `agent` 与定义的正文统一登记（内置、创作台与外部插件同一条路，PG-051），停下后按「未运行」留在设置里，作者不必再另接一份 catalog。正文与缺失检查见 [authoring.md](authoring.md#sdk)。

`subagent_workspaces: "required"` 只放在只读父角色上（Coding 的协调者、并行写入）。工作目录是 Host 事实：项目的输入目录和输出目录用 `projects.directories.get` 读（见下面「当前项目设置能力」），并行写手的独立工作树由宿主建、按 `worktree_id` 认，不是项目的目录。`directory_input_port` 不会让 Host 采信目录。

今天三例：`plugins/native/coding`（kind `app`），以及 `plugins/native/schedule`、`plugins/native/todo`（kind `native`）。不要把 Coding 的 agent 块抄到普通内容插件。合同里还有 `compaction`、`ending_review`、`text_sources`、`skills`，只有 Coding 用了 `compaction`、`ending_review` 与 `skills`，先不要写成必填。`ending_review` 指向自己 `prompts` 里的一条：仅当可写的一轮在回复中**显式声称完成了写入**、却零写工具调用时，宿主才用它对照事实核对收尾（普通问答零二次模型调用；用户可在「设置 › 提示词」调整）；不声明就不核对。

## Integration

`kind: "integration"`。`definePollingIntegrationPlugin`：Manifest + `createProvider(context, binding)` → 每个来源一对 Connector Driver + Signal Adapter；Manifest 的 `connection_services`、`integrations` 声明它的服务与用途。Host 只看 Contract 和 Receipt。细节：[integrations.md](integrations.md)。

## 当前项目设置能力

项目的目录采用**两层轻模型（决定 70）**：操作系统已授权给 Molis Work 的本机目录默认可读；在此之上，项目内每个关联目录各自拥有独立的「只读 / 可读写」两档开关（取消「唯一输出目录」与 4 目录槽硬限）。从 `contracts/modules/projects` 导入 `projectDirectoryActions`，同分区已启用插件默认有权直接调用 `invoke(projectDirectoryActions.get, {})`（输入是空对象，无需在 `capabilities.consumes` 做二次白名单），返回当前项目的 `{ project_id, directories, source_links, revision }`：`directories` 每项带 `workspace_id`、`canonical_path`、`display_name`、`roles` 与 `state`（`ok`、`missing`），支持挂接多个可读写目录，也支持以只读方式挂接其他项目的目录或在只读目录打开只读终端。不可传 project_id，Host 只回当前项目的目录。`projectSettingsCapabilities` 现在只剩 Agent 运行时的两项（`runtime`、`selectRuntime`）。

没有「浏览目录」这项设置：页面在几个目录里看哪一个是页面自己的状态，不写回项目；写入操作按该目录当前是否为「可读写」判断，由统一轻量权限服务层裁决（仍严守 `C-03` 敏感路径与 `../` 越界红线），不再因“只能有一个输出目录”阻断多目录开发。目录关联与读写切换归本人通过受保护入口操作，插件页面可调 `host.workspaces.add(path)` 等入口发起请求，由宿主在原地轻确认。Coding 并行写手的独立工作树由宿主建、按 `worktree_id` 认，不是项目的目录。

`settings` 槽只放页面，不给其他插件读权；`storage:private` 只存自己的偏好。项目指导（原项目说明）已于第 44 批迁归平台 `modules/projects`（`projects.guidance.*`），不再属 Goals。归属与例子见 `docs/platform/PROJECT-SETTINGS.md`。

生产事件要从事实 owner 的提交或回执接出，不能从审批通过或一次历史查询推断新执行。Coding `run-updated`、Git `operation-updated` 是刷新提示，包含失败/未知状态；不冒充旧的 review 失效或 file-changed 协议。Host 按项目和 activation 装配、停止时注销；提示到 Git 后只失效视图 revision。可靠业务副作用仍需要自己的提交一致性，不能由 UI revision 冒充持久 outbox。
