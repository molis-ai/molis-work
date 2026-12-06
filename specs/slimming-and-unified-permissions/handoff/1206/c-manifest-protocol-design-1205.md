# C 线 · S01..S22 统一 Manifest 能力协议设计稿（重点：刷新与失效）· 12-05

- 作者：113 批 C 线只读设计员（统筹代存，原文照录）。
- 基线：本地 `02eb0f5c69`；`origin/main` `9c29eb1388` 只多纯文档提交 #2629，本稿引用的代码文件两边一样。
- 约束：不推翻已定决定；凡和已定决定冲突的地方，都写在 §7 交统筹。
- 统筹裁定与要问用户的：见文末「统筹处理（12-05）」。

## §1 一页结论

**Manifest（只新增 2 样，全部可选，不写就零参与）**
- **M1 `refresh` 子块（`PluginRefreshPolicy`）**：挂在 6 处：`ui.views[]`、首页块（终态 `home`；现在首页卡片由 `presentation` 供数，见 §8-8）、`search.sources[]`、`overview_projection`、`mainline`、`badges`。只写「除失效通知外还要在什么时候自动重读」与「点刷新时调我的哪个动作」。
- **M2 动作字段 `ActionMetadata.invalidates?: InvalidateTopic[]`**：命令成功后宿主替插件发一次失效通知。取代「命令成功后自动刷新」和 `view_changed:false`。

**SDK/宿主接口（4 个）**
- I1 `services.ui.invalidate(target?: InvalidateTarget)`（服务端）：精准失效；不传 = `{topics:["self"]}`。
- I2 `host.onRefresh(handler)`（前端帧）：手动、失效通知、定时、可见、焦点、订阅事件都汇到这里。
- I3 `host.invalidate(target?)`（前端帧）：取代 `invalidateView()`，与 I1 同一条链。
- I4 统一 refresh 动作角色：`PluginRefreshInput` → `PluginRefreshOutput`，普通动作走 ActionService，没有新权限。

**宿主内部（插件不直接用）**
- H1 `/api/events`：唯一一条 SSE，由 attention SSE 扩展；浏览器 `navigator.locks` 选主 + BroadcastChannel 分发；Last-Event-ID 补发。
- H2 `molis-work:view-refresh` DOM 事件：给不在 iframe 里的面用，取代对 `select-item` 的借用。
- H3 切片缓存：按 `(plugin_uuid, partition_id, revision)`，供首页、主线、搜索、徽标。

**要删的 9 样**
- `/api/plugins/<id>/view-revision` 长轮询与 `PluginViewRevisions`
- `parent.ts:308-323` 的 1500ms 帧轮询
- `UiClientScope.watchRevision`（2000ms）
- `select-item` 事件里的 `invalidate`
- `UiPageView.refreshShell()` 与 `refresh-shell` 消息
- `UiPluginClientHost.invalidateView()` 与 `view-invalidate` 消息
- `workbench-pane-invalidate`、`workbench-view-invalidate` 中继
- 命令成功后的自动刷新：`partitionCommandCompleted`、`homePlugins.invalidateView`、无条件 `search.changed`
- `view_changed:false`（4 处：`scheduler.ts:75`、`plugin-scheduler-owner.ts:78,81`、feed `source-actions.ts:150`、feed `runtime-wake.ts:36`）

**刀序**：C1 只加合同 → X1 落新链（新旧并存，产品照常能用）→ B1/B2 按插件改用新链 → C2+X2 删旧链 → U 动态目录 → N 服务定义进 Manifest。

## §2 刷新与失效协议的精确合同

### 2.1 `packages/contracts/src/platform/refresh.ts`（终态）

```ts
import type { ActionSubject } from "./action-subject.js";

/** 失效范围。"self" = 本插件在当前分区的全部视图；view:<id> = 其中一个视图；其余 = 本插件在对应聚合面里的那一片。 */
export type InvalidateTopic = "self" | "home" | "overview" | "search" | "mainline" | "badges" | `view:${string}`;

/** 刷新是被什么触发的。前端和服务端共用这一套。 */
export type RefreshTrigger = "manual" | "invalidated" | "interval" | "visible" | "focus" | "event";

/**
 * 挂在参与的 Manifest 块上，可选。
 * 不写也照样能收到「本插件自己发出的失效通知」（前提是前端注册了 onRefresh，或者聚合面有这个插件的切片）；
 * 这里写的只是额外的自动触发。
 */
export interface PluginRefreshPolicy {
  /** 可见时按这个周期重读，单位毫秒。隐藏时暂停。平台不设下限，只把值夹到 2^31-1（L5 定时器夹紧）。构建期对过小的值给提示。 */
  readonly interval_ms?: number;
  /** 切回可见时重读一次。默认 false。 */
  readonly revalidate_on_visible?: boolean;
  /** 拿到焦点时重读一次。默认 false。 */
  readonly revalidate_on_focus?: boolean;
  /**
   * 这些事件到达时重读。只能填两类：本 Manifest 在 events.subscribes 里已经订阅的事件类型，
   * 或者 HOST_EVENT_TYPES（host.workspace.changed、host.connection.changed）。
   * 不另开订阅通道；不满足时构建期告警。
   */
  readonly triggers?: readonly string[];
  /**
   * 本插件自己的某个动作的 capability_id，按 PluginRefreshInput → PluginRefreshOutput 实现。
   * 写了：手动、定时、可见、事件这几种触发，先经 ActionService 调这个动作（插件自己决定只读本地还是去拉远端），再按它的输出发失效通知。
   * 不写：只重读切片或通知前端帧。
   */
  readonly action?: string;
}

export interface PluginRefreshInput {
  readonly topics: readonly InvalidateTopic[];
  readonly subjects?: readonly ActionSubject[];
  readonly trigger: Exclude<RefreshTrigger, "invalidated">;
}

export interface PluginRefreshOutput {
  /** false 时宿主不发失效通知，命中切片缓存。 */
  readonly changed: boolean;
  /** 插件自己定的不透明版本号。和缓存里的一样，就跳过重读和扇出。 */
  readonly revision?: string;
  /** ISO 时间，给界面显示「上次刷新于」。 */
  readonly refreshed_at: string;
  /** 默认等于输入里的 topics。 */
  readonly invalidated_topics?: readonly InvalidateTopic[];
}

/** 不带 plugin_uuid，也不带 partition_id：范围只能取调用方自己的上下文，没法扩大（C-11）。 */
export interface InvalidateTarget {
  /** 默认 ["self"]。 */
  readonly topics?: readonly InvalidateTopic[];
  /** 让接收方只重读这些对象。不填 = 整个 topic 都重读。 */
  readonly subjects?: readonly ActionSubject[];
  readonly revision?: string;
  /** 只进诊断和观测，不给人看。 */
  readonly reason?: string;
}

export interface RefreshEvent {
  readonly trigger: RefreshTrigger;
  /** 不填 = 整面重读（manual、interval、visible、focus、reset 时都是这样）。 */
  readonly target?: InvalidateTarget;
  readonly signal: AbortSignal;
}

export interface PageRequest { readonly cursor?: string | null; readonly page_size?: number }
export interface Page<T> { readonly items: readonly T[]; readonly next_cursor: string | null; readonly total?: number }
```

### 2.2 挂接点（改 C 线的合同文件）

- `ui-views.ts:35` 的 `UiViewDeclaration` 加：`refresh?: PluginRefreshPolicy`；`keep_alive?: boolean`（隐藏后保活的偏好；保活上限仍归第 91B 批资源参数）；`deep_link_aliases?: readonly string[]`（取代 `surfaceAliases`）。
- `plugin-overview.ts:145` 的 `PluginOverviewProjectionDeclaration` 加 `refresh?`。
- `search-sources.ts:22` 的 `SearchSourceDeclaration` 加 `refresh?`。
- 新块 `home`、`mainline`、`badges`：形状照 spec §5.7.4，各带 `refresh?`。`home.refresh_action` 收进 `refresh.action`（§7.7）。
- `actions.ts` 的 `ActionMetadata` 加 `invalidates?: readonly InvalidateTopic[]`。
- `plugin-host-services.ts:24-34`：`PluginUiClient.invalidate(target?: InvalidateTarget): void`。
- `ui.ts`：`UiPluginClientHost` 加 `onRefresh`、`invalidate`；C2 删 `invalidateView()`（:594）、`watchRevision`（:574）、`UiPageView.refreshShell()`（:45）。
- `dom-events.ts`：新增 `molis-work:view-refresh`（detail `{ trigger, target? }`，在元素上发、不冒泡）；C2 删 `select-item` detail 的 `invalidate?`（:358-360）。
- 新文件 `platform/shell-events.ts`（宿主与外壳之间，插件看不到）：

```ts
export type ShellEventFrame =
  | { readonly seq: number; readonly kind: "invalidate"; readonly partition_id: string | null; readonly plugin_uuid: string;
      readonly topics: readonly InvalidateTopic[]; readonly subjects?: readonly ActionSubject[]; readonly revision?: string;
      /** 发起的那个页面。它自己会重读，所以不再通知它（BL-131 回声豁免）。 */
      readonly origin_page?: string }
  | { readonly seq: number; readonly kind: "attention"; readonly partition_id: string | null }
  | { readonly seq: number; readonly kind: "directory"; readonly partition_id: string | null }   // 插件成员变了，给 U 用
  | { readonly seq: number; readonly kind: "reset" };                                            // 断线超出补发范围，见 §7.4
```

spec 写的载荷 `{scope, plugin_uuid, topics, revision, subjects}`：`scope` → `partition_id`，另加 `seq`、`origin_page`。

### 2.3 语义

1. **失效通知四个来源，汇成一条链**：(a) 服务端 `services.ui.invalidate`；(b) 前端 `host.invalidate` 经 `POST /api/plugins/<uuid>/invalidate`，凭页面授权，`origin_page` 记本页；(c) 带 `invalidates` 的命令执行成功；(d) refresh 动作返回 `changed: true`。都在宿主变成同一个 `invalidate` 帧，发出前按事件循环合并一次（同 `attentionChanged`），写进 `/api/events`。
2. **`invalidates` 发帧条件**：只对 `operation: "command"` 且成功时；定时唤醒发起的命令等调度器核对回执后才发（保留 `plugin-scheduler-owner.ts` 顺序）；撤销或取消的不发；`subjects` 取本次调用对象；`origin_page` 取 `commandFromPluginPage(caller)`；没声明不发；只在有变化时才失效的（取代 `view_changed:false`）由动作执行中自己调 `services.ui.invalidate`。
3. **前端分发**：主页签收帧后经 BroadcastChannel 发给所有页签和侧栏文档；外壳只转给 `plugin_uuid` 与 `partition_id` 都匹配的面——iframe 帧经父子端口发 `{type:"refresh"}`，子端 SDK 调 `onRefresh`；非 iframe 面发 `molis-work:view-refresh`；聚合面只重读该插件那一片。topics：`self` 匹配本插件所有视图，`view:<id>` 只匹配那一个，`home/overview/search/mainline/badges` 只作用对应聚合面。跳过 `origin_page`。帧没注册 `onRefresh` 的什么都不送。
4. **前端合并（不是限速）**：每帧同一时间最多跑一个 handler；跑的过程中又来触发就合并成一个待办（topics、subjects 取并集；有一个不带 target 则合并结果不带 target）；隐藏时只记待办，切回可见一次送达；`interval_ms` 只在可见时走。
5. **refresh 动作**：宿主经 ActionService 调，权限只问 UnifiedPermissionService（同域默认放行）；同一 `(plugin_uuid, partition_id, topics)` 同时只跑一个，后来的合并成一个后续；`changed:false` 或 revision 同缓存则不发帧。
6. **切片缓存**：插件给过 revision 才按 revision 缓存；没给的聚合面每次打开都重读（现行为），平台不猜 TTL；删 `freshMs`。
7. **断线补发**：每个 Home 保留最近若干帧的环形缓存（资源参数），重连带 Last-Event-ID 补发；缺口超出环则发 `reset`（§7.4）；所有页签隐藏时断开（沿用 `attention.ts`）。

### 2.4 C-09 在这条链上怎么守

- 宿主发帧时现场核对插件在该分区仍启用，否则丢帧；停用后调 `services.ui.invalidate` 仍拒（现行为）。
- refresh 动作的 `AbortSignal` 接 `onRevoked`；中止后才回来的输出不发帧、不写切片缓存。
- 前端：插件停用、离开分区、帧卸载或隐藏超过 `keep_alive`，外壳中止 `RefreshEvent.signal`、丢待办、注销 handler。
- 被拒或被取消的命令不发帧（现行为）。

### 2.5 C-11 在这条链上怎么守

- `InvalidateTarget` 无 `plugin_uuid`、`partition_id`，范围只取调用方上下文。
- 跨插件更新只走 `events.publishes/subscribes` + `refresh.triggers`，沿用现有订阅校验；没有「替别的插件失效」口子，不新增 `consumes` 式白名单。
- `/api/events` 沿用 `attention-http.ts:81-89` 守卫：回环、Origin、CSRF（C-01）；插件页与 home-page-bound 请求一律 403（C-10）；每个 Home 会话一条连接，不跨账号。
- 外壳只把帧转给同插件同分区的帧；嵌入插件见 §8-4；个人空间与项目隔离（D-13）见 §8-2。
- 切片缓存键带 `partition_id`。

### 2.6 与 L5 底线的关系

只用一条：`interval_ms` 夹到 2^31-1。补发环大小、首页并发读数、等待预算算资源参数（§7.10）。不新增任何限额、冷却或强杀。

## §3 S01..S22 逐类表

| S | 现状（文件:行） | 终态 | 私有钩子去向 |
|---|---|---|---|
| S01 首页 | `editing-graph.ts:158` refreshHome；`tab-workspace-plugins.ts:262-270` 向所有面广播 select-item invalidate；`home-plugins.ts:43,120` invalidateView；`surfaces/values.ts:8-9` | `home{widgets,refresh}`；读切片缓存；收 `home` 帧 | `home_dock_default`（inbox，`plugin-registration.ts:191`）按 S20 删（已定）；`home_store`（无人用，:152）删 |
| S02 搜索 | `search/index.ts:49,220,376` freshMs；`project-host.ts:792` 无条件 changed；`text-search-index.ts:28,321` 400 候选上限 | `search{sources[{kinds,list_action,query_action,refresh}]}`；kinds 已有（`ActionMetadata.search_source`，`search-sources.ts:22`）；游标分页 | `searchRecordKinds`（feed，:116）→ `sources[].kinds`；`searchRow`（12 个插件，:112）→ `open-record{id?,text?}` + `onOpenRecord`（已定，960 行） |
| S03 总览 | `plugin-overview.ts:12,24,26,189`；`personal-tasks.ts:75` 每 750ms 重试 | `overview_projection{kinds,refresh,rolling_action,title_text}`（块已有，`plugin-manifest.ts:267`）；重建完成发 `overview` 帧 | 无钩子；常量见 §4 |
| S04 主线 | `mainline/index.ts:251` 每来源 5s | `mainline{events_action,tasks_action,item_sources,refresh}`；切片缓存；迟到切片补推 | 无 |
| S05 快捷新建 | todo `personalTaskCaptureRoute`（`plugin-registration.ts:44`） | `capture{quick_entries,drop_targets,commands}` | → `capture.quick_entries` |
| S06 上下文 | `ui.subject_context`；`plugin-manifest.ts` 的 `UI_SUBJECT_CONTEXT_LIMIT=12_000`、`_PLUGINS=4` | `context_providers` | 两常量按 L1 删（S/N 线） |
| S07 成果、文件 | `artifacts`、`process_items` 已有 | `artifacts` + `file_handlers` + `data_export` | `clientAssetSpecifiers`（pages，:99）→ `ui.assets` |
| S08 定时 | `due-registry.ts:47` 1000 条上限；`background` 已有 | `scheduling` | `default_enabled`（schedule，:184）：U 先做新项目预设 D-01 再删（已定） |
| S09 通知、徽标 | `attention` 已有（`plugin-manifest.ts:301`）；SSE 在 `attention-http.ts` | `attention` + `badges{query_action,refresh}` + `services.ui.setBadge`；`attention` 帧并入 `/api/events` | 无 |
| S10 设置 | `settings_entries`、`person_settings` 已有 | `settings{schema,entries,person_keys,view_id}` | `settingsClient`（coding，:100）→ `settings.view_id` |
| S11 视图、标签 | `ui-views.ts:35`；`tab-workspace.ts:34` PLUGIN_TAB_ICON；`plugin-directory.ts:9` | `ui.views[].{refresh,keep_alive,toolbar_actions,deep_link_aliases}`；`ui.icon`；U 动态目录 | `surfaceAliases`（feed，:114）→ `deep_link_aliases`；`pageClient`（goals，:111）→ 先改 `clientFactory`（X）再删；`clientUses`（coding，:78）、`clientMounts`、`clientServed`、`frameStyleFeatures`、`stylesheet*` → `ui.assets`，由 X 加载器读；`reopenRecord`（feed，:118）、`recordRow`（inbox/goals/feed，:123）→ `onOpenRecord`（已定）；PluginRegistration 只剩 4 个字段（已定，963 行） |
| S12 动作 | `actions` 已有（`plugin-manifest.ts:319`） | `actions[].invalidates`（新） | 删 `view_changed`（4 处）；删自动刷新（`project-host.ts:786-800`） |
| S13 同步、推送 | `sync`、`push` 已有；registration 里还有 `sync` | 已有 | registration 的 `sync` 并进 Manifest |
| S14 迁移 | 无 | `supersedes` + `migration_action` | 无 |
| S15 事件 | `events` 已有（`plugin-manifest.ts:246`）；`HOST_EVENT_TYPES`（`plugin-events.ts:42`） | 已有，加 `refresh.triggers` 引用 | 不新建 `host.refresh.requested`（§7.8） |
| S16 端口 | `ports` 已有 | 已有 | 端口的 `outputs.invalidate` 是另一个概念，Skill 写清 |
| S17 放置 | 部分在 `ActionMetadata.placement_relation` | `placement` | 无 |
| S18 | — | 不设 `work_terminals`（决定 77） | Skill `elements.md:170,214` 还写着，要删 |
| S19 引导 | 两处 `demo_seed`：Manifest 一个，registration 一个（diff/git/work-brief，:186） | `onboarding_intakes` + `adopts`（已有） | `demo_seed` 删 |
| S20 场景、验收 | `action_scenes` 已有 | `action_scenes` + `acceptance` | `home_dock_default` 删 |
| S21 集成 | `INTEGRATION_DRIVERS`（`plugin-registry.generated.ts:52`）；`PLATFORM_CONNECTION_SERVICES`（`platform-connection-services.ts:10`） | `integrations`、`connection_services`、`local_tools`、`image_generation`（都已有） | 按 C7：合同归 C、加载归 X、名单归 N；N9 把 35 个服务定义放进 Manifest |
| S22 帮助、观测 | `ui.help`、`state_machines` 已有；registration 的 `observation.coverage`（schedule、workflows，:137） | `observation{facts}` 进 Manifest | → Manifest |
| 其他 | `catalog_order`（20 个，:181）、`project_plugin_id`（20 个，:61）、`specimens`（diff、coding，:17）、`BUILTIN_PLUGIN_IDS`（`plugin-registry.ts:116`）、`PLUGIN_OFFERS`（`plugin-directory-words.ts:46`） | 排序交用户和 U 预设；`plugin_uuid`（W1-f 窗口） | `specimens`、`PLUGIN_OFFERS` 见 §8-5 |

## §4 聚合页怎么用

- **首页**：每插件一片，按 `(uuid, partition, revision)` 缓存；只在收到 `home` 帧、用户点刷新（声明了 `refresh.action` 先调它）、插件声明的定时或可见时重读这一片；删向所有面广播 select-item（`tab-workspace-plugins.ts:262`）；`DEADLINE_MS=3000` 保留（用户决定），`PARALLEL_READS=4` 保留为资源参数，加迟到补推（§7.10）。
- **总览**：删 `OVERVIEW_ROW_LIMIT`、`OVERVIEW_READ_LIMIT` 换游标分页；`OVERVIEW_EVENT_WINDOW_DAYS` 改插件声明（§7.9）；`OVERVIEW_KINDS` 改插件声明；750ms 重试改等 `overview` 帧。落地 S 线。
- **搜索**：删 `freshMs`；删 `MAX_CANDIDATES=400` 截断换游标分页；只按 `search` 帧和 revision 判断重列（§7.2）。
- **主线**：`EVENT_SOURCE_MILLISECONDS=5000` 保留为等待预算，迟到切片补推。
- **标签页**：`MAX_VIEWS=32`、`MAX_COMPANIONS=32` 删（U）；`MAX_ENTRIES` 两处不一致（`plugin-directory.ts:9` 200、`plugin-directory-read.ts:6` 1000），按「界面不自己写上限，读合同里的一份」统一，保留则算资源参数；`KEPT_PANE_FRAMES=4`、`FRAMED_AREA_LIMIT=4` 保留（91B 资源参数，已定 954 行），保活优先给声明 `keep_alive` 的视图；`DUE_ENTRY_LIMIT=1000` 换游标分页（S 线）；`DRAFT_SAVE_DEADLINE_MS` 保留（第 102 条用户决定）。

## §5 分刀与分工

| 刀 | 线 | 内容 | 改动量 | 合进 main 后产品还能用吗 |
|---|---|---|---|---|
| C1 | C | §2 全部类型只做加法：`refresh.ts` 终态、`ui-views`、`ActionMetadata.invalidates`、`PluginUiClient.invalidate(target?)`（参数可选，无参调用照常）、`onRefresh`、`host.invalidate`、`shell-events.ts`、`view-refresh` 事件登记；SDK 公开类型；`api:update` | 约 300 行；不改插件 | 能用，无行为变化 |
| X1 | X | `/api/events`（由 attention SSE 扩展）、补发环、前端选主与 BroadcastChannel、父子端口 `refresh` 消息、子端 `onRefresh` 与 `host.invalidate`、DOM 事件、失效帧四个来源、切片缓存、删 `freshMs`；旧 view-revision 链暂不动 | 约 1200～1800 行 | 能用，新旧并存；命令刷新可能重复一次，无害 |
| B1/B2 | B，按插件分组并行 | 各插件补 `refresh`、`invalidates`，改用 `onRefresh`：`watchRevision`（schedule、coding、git）；`invalidateView`（inbox、feed ×4）；`refreshShell`（goals）；服务端 `ui.invalidate`（schedule `plugin.ts:27`、`runtime-wakeups.ts:36`；coding `session-lifecycle.ts:49`；git `plugin.ts:38`）；`view_changed`（feed、schedule）；goals `page-refresh.ts:242` 整页重载；SDK `poll` 迁走（§7.11）；每个靠自动刷新的命令补 `invalidates` | 每插件约 50～300 行 | 能用 |
| C2+X2 | C 和 X 同一 PR | 删 §1 列的 9 样旧机制与对应合同字段（谁删字段谁在同 PR 改完全部 Manifest） | 约 600 行，以删为主 | 能用，前提 B 全部完成 |
| U | U | 动态目录：`ui.icon`、views；删 PLUGIN_TAB_ICON 与 MAX_*；用 `directory` 帧取代插件成员变化后的整页重载（§7.6） | 中等 | 能用 |
| N | N | N9：35 个服务定义进 `connection_services`；`INTEGRATION_DRIVERS` 名单；`host.connection.changed` 可被 `refresh.triggers` 引用 | 中等 | 能用 |

- 顺序：C1 → X1 → B（4～5 组并行）→ C2+X2。U 在 X1 后可与 B 并行；N 在 C1 后可与 X1、B 并行。符合 113.md「20 插件适配刷新」「动态目录」排在 113-5 对应部分之后。
- 单写手冲突点：
  - goals：等 X #2517、X `clientFactory`、B1 迁库；`recordRow` 必须赶在 Goals 搬进隔离画面之前删（已定）；refresh 改造排 B 最后一组。
  - feed：等 P #2613/#2628、B1 迁库；改动最多（`invalidateView` ×4、`view_changed` ×2，外加 `surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`recordRow`、`searchRow`、`clientMounts`）；等 #2628 合进去再开工。
  - schedule：等 P `task-grants.ts`、B2 #2625、B2 迁库；另有 `watchRevision`、`default_enabled`（等 U 的 D-01）、`observation`。
  - inbox：等 S #2604、B1 迁库；另有 `invalidateView`、`home_dock_default`、`recordRow`。
  - coding：等 B1 #2622、P、A；另有 `watchRevision`、`clientUses`、`settingsClient`、`specimens`、`mcp.ts:248` 重载、`mcp.ts:287` 定时器。
  - 原则：迁库窗口按 113.md:138 顺序；同一插件的 refresh 改造与迁库由同一写手先后做，不并行。

## §6 要改的手册与 Skill

- `skills/molis-plugin-dev/elements.md:90-137` 按 §2 改终态（去 `mode`、`push`，加 `action`、`invalidates`、`RefreshTrigger`、回声豁免、合并规则、C-09 中止）；:170、:214 删 S18 `work_terminals`（与决定 77 冲突）；:181 `official?: true` 可留但注明只用于展示；§4 的 `platformIntegration` 加「声明 `invalidates`」「`triggers` 只能引用已订阅事件」两条提示。
- `authoring.md:27`、`:29`：写清 `outputs.invalidate` 是端口概念，与刷新协议不同。
- `SKILL.md:150-153、169、190`；`host.md:15`；`ui.md:29、193`：删 `whenVisible`/`poll` 轮询写法，改 `onRefresh`。
- `ui.en.md:35`、`generated-code.md:35`、`generated-code.en.md:10` 同步。
- 创作台 Advanced Settings `platformIntegration`：代码里还没实现，只在 Skill 里（§8-6）；软指引与 Skill 一致，不阻断试装。
- 构建期告警（要新建，§8-6）：`invalidates` 写在 query 动作上；`triggers` 引用没订阅的事件；`refresh.action` 指向的不是本插件动作；`interval_ms` 过小；调了 `invalidate` 但没有任何视图或聚合块来接。

## §7 要统筹或用户定的事（设计员原文）

**7.1 命令成功后，宿主不再自动刷新该插件页面，改成插件自己声明（改变产品行为，改动 109 批用户决定）**
- 现状：2026-11-28 用户定，命令成功后该插件在 Home 和项目里的页面都要重读，插件不用调 `services.ui.invalidate`（`project-host.ts:786-800`）。
- 用户看到的差别：官方 20 个插件由 B 补 `invalidates`，看不出变化；第三方、自造、创作台插件没写 `invalidates` 也没调 `invalidate` 的，一个窗口做完命令后其他窗口和首页卡片不自动更新；发起命令的页面照旧自己重读（BL-131）。
- 选项：A 严格 Opt-In；B 命令类动作没声明时默认 `["self"]`。推荐 A（Opt-In、BL-command-refresh-manifest-opt-in，创作台软指引与构建期告警兜底）。**推翻用户决定，需要用户点头。**

**7.2 「每个成功命令都让搜索重列」改为只在声明了 `search` 时才重列**：现状 `project-host.ts:792` 无条件 `search.changed`，`horizontal/search/src/index.ts:49,220,376` 猜的 `freshMs=3000`。正确性不变；没参与的插件每次搜索都重列（慢一点），声明了的走缓存。推荐删 `freshMs`，只按失效通知和 revision 判断。

**7.3 插件没声明任何视图时调 `services.ui.invalidate` 现在被拒（`ui_host.plugin_denied`，`plugin-host-services.ts:24-34`），终态改静默不做 + 构建期告警（属拒绝放开）**：用户看不出差别，只是插件日志少一条错误。推荐 A 静默（不对应任何 C 底线）。「停用后再调就拒」保留（C-09）。

**7.4 SSE 断线超出补发范围时发一次 `reset`，可见面各重读一次**：睡眠醒来或断网恢复后正在看的页面自己更新一次。A 发 `reset`（只让可见且注册 `onRefresh` 的面重读）；B 不发，靠插件 `revalidate_on_visible`。推荐 A；字面接近「无差别全局失效广播」，需统筹确认口径。

**7.5 合并哪些 SSE**：现有约 7 条（attention、appearance、account、scene-onboarding、blueprint、web-sessions、插件帧 pageEventSource）。本批必须合的只有 attention + 刷新，加 S21「OAuth 完成走单 SSE」；其余进 backlog。

**7.6 `location.reload()` 分类**：保留——切语言（第 93 条）`language-entry.ts:125`、`im-ui locale.ts:71,76`；设置页保存、改名、重启服务（`settings.ts:47,298`、`project-settings.ts:27,254`、`settings-web-service.ts:83`）；升级（`upgrade-opening.ts:21`）。改掉（改变行为）——插件加入、移出、重启后整页重载：`plugin-membership.ts:23`、`side-view-document.ts:152`、`initialization.ts:419`、`home-plugin-page.ts:78`、`coding/.../settings/mcp.ts:248`、`plugin-frame/parent.ts:581`（refresh-shell），改为 U 动态目录 + SSE `directory` 帧原地增删；用户看到启用或停用插件时页面不再闪，草稿和滚动位置保得住。由 B 处理：goals `page-refresh.ts:242`，改 `onRefresh` 里自己重建。

**7.7 刷新合同比 spec §5.7.1 再收紧（代码零影响，`refresh.ts` 无人 import）**：① 删 `mode` 和 `"push"`（失效通知总会送到，策略只追加自动触发）；② `home.refresh_action` 收进 `refresh.action`；③ `PluginRefreshInput` 的 `scope`/`view_id` 换 `topics`，触发统一 `RefreshTrigger`。推荐全部照做。

**7.8 spec S15 写的 `host.refresh.requested` 不新建**：用户点刷新就是经 ActionService 调 `refresh.action`，`trigger:"manual"`；再加事件等于两条链。推荐从 spec 删这个名字。

**7.9 删总览 90 天事件窗口 `OVERVIEW_EVENT_WINDOW_DAYS`（`plugin-overview.ts:26`，改变产品行为）**：总览能往前翻到 90 天以前，翻页改游标分页，首屏仍一页。A 平台不设窗口，插件在 `overview_projection` 自己声明；B 保留 90 天。推荐 A；同批删 `OVERVIEW_ROW_LIMIT=500`（:24）、`OVERVIEW_READ_LIMIT=2000`（:189）换游标分页，`OVERVIEW_KINDS`（:12）改插件声明（S 线的活）。

**7.10 等待时间常量**：首页整体等 3 秒（`horizontal/surfaces/src/values.ts:8`，11-13 用户定）、主线每来源等 5 秒（`horizontal/mainline/src/index.ts:251`）、首页最多同时读 4 个（`values.ts:9`）。推荐三个保留为等待预算和资源参数（口径同 spec 954 行），加一条：超时没赶上的切片算好后经 SSE 补推，不再丢。用户看到慢的卡片过一会儿自己出现。需确认「资源参数，不算业务限额」口径。

**7.11 ui-host SDK 的 `poll`/`whenVisible` 进度轮询（17 个插件在用）**：平台只把自己 SDK 的轮询辅助改成「`onRefresh` + 后台任务进度主动 `invalidate`」；插件自己写的定时器不拦，只给构建期提示（todo `events.ts:135` 到期提醒时钟、ppt `present.ts:97`、coding `mcp.ts:287` 正当）。需确认 AGENTS「严禁固定轮询」只约束平台。

## §8 没查清的（设计员原文）

1. 成员共享项目：宿主有没有一个项目多个成员各自打开？有则 SSE 帧要按成员再过滤（C-11）。只确认了 attention SSE 按 Home 会话鉴权（`attention-http.ts:81-89`）。
2. 个人空间默认看不见项目（D-13）时外壳收到项目分区帧怎么处理：设计是只在外壳内按分区转发给帧，不在服务端按分区过滤；需 X 确认外壳是否会把项目数据给到个人空间的面。
3. 同一插件 Home 实例与项目实例（`home-plugins.ts:43,120`）在帧里的 `partition_id` 写 `null` 还是 Home 自己的分区 id？
4. 嵌入插件要不要收被嵌入插件的失效通知（`plugin-page-authority.ts:341` 现允许读其 view-revision）；倾向「是」。
5. 私有钩子去向需 B/X 判断：`specimens`（diff、coding）倾向挪测试夹具；`PLUGIN_OFFERS`（`packages/ui-host/src/plugin-directory-words.ts:46`）真实语义；`OFFICIAL_CODING_PACK`（`horizontal/agent-host/src/adapters/prologue-node-kit.ts`、`code-intelligence/coding-tools.ts`）是插件钩子还是 Agent 工具包。
6. 构建期告警与创作台 `platformIntegration` 代码里都还没有（无 manifest lint、无 Advanced Settings 实现），需统筹指定哪条线建。
7. 20 个插件里多少命令类动作靠自动刷新、需 B 补 `invalidates`，没逐个数。
8. S01 首页卡片现在由哪个声明供数（`presentation`，`presentation-declaration.ts:118`？），终态 `home` 块与 `presentation` 怎么分工，没读 surfaces 拼装代码。
9. Last-Event-ID 环形缓存留多少条，需 X 按内存估（资源参数）。
10. 定时与可见触发时用谁的身份调 refresh 动作（runtime 还是 user，`actor_kind`），影响权限求交，需 P 确认。
11. `/api/attention/events` 的使用方不止外壳：`assistant-board-frame.ts`、`browser/board/assistant-frame.ts` 也在用，合并后怎么接没细看。

## Critical files

- `packages/contracts/src/platform/refresh.ts`
- `packages/contracts/src/platform/ui-views.ts`
- `packages/contracts/src/platform/actions.ts`
- `apps/local-host/src/attention-http.ts`（及 `apps/workbench/src/scripts/client/attention.ts`）
- `apps/local-host/src/project-host.ts`（786-800 行，命令成功后的自动刷新）

## 统筹处理（12-05）

对照本批初衷 14 点审过：整体方向对（Opt-In、单 SSE、单链失效、范围只取调用方上下文、零新限额、拆旧 9 样）。X1 阶段新旧两条链并存只在本批内过渡，C2+X2 同批删干净，可接受。

**统筹按原则裁定（非用户原话，可改）**
- 7.2 照做：删 `freshMs`，搜索只按 `search` 帧与 revision 判断重列。
- 7.4 取 A，但收窄：`reset` 只是断线补发失败时的协议恢复帧，不是业务失效；只送给「可见且注册了 `onRefresh`」的面，以 `trigger:"invalidated"`、不带 target 送达；不触发任何聚合面全量重读，聚合面只把有 revision 的切片标脏、下次打开时核对。
- 7.5 照做：本批只合 attention + 刷新 + S21 OAuth 完成；其余 5 条 SSE 进 backlog（各自主人）。
- 7.7、7.8 照做。spec §5.7.1 与 S15 的文字由 C1 同 PR 改。
- 7.10 照做：3 秒、5 秒、并发 4 算等待预算与资源参数（同 spec 954 行口径），加迟到切片经 SSE 补推。
- 7.11 照做：「严禁固定轮询」约束平台；插件自己的定时器不拦，只给构建期提示。
- 7.1、7.3、7.6、7.9：改用户决定、由拒变放或改产品行为，问用户（结果补在下面）。

**§8 没查清的分派**
- X：2（个人空间面会不会收到项目帧）、3（Home 实例的 `partition_id`）、4（嵌入插件收不收）、9（补发环条数）、11（attention SSE 其他使用方）——X1 方案里先答。
- P：10（定时/可见触发调 refresh 动作用谁的身份），并核 1（成员共享项目的帧过滤）。
- B：5（`specimens`、`PLUGIN_OFFERS`、`OFFICIAL_CODING_PACK` 去向）、7（逐个数要补 `invalidates` 的命令）。
- K：6（构建期 Manifest 告警 + 创作台 Advanced Settings 的 `platformIntegration` 软指引，归 K 与 Advanced Settings 一起建）。
- X/U：8（首页卡片 `presentation` 与终态 `home` 块分工）。

**用户 12-05 弹窗答复（用户原话选项）**
- 7.1 选「没写也默认刷新」：命令类动作没声明 `invalidates` 时，成功后宿主默认按 `["self"]` 发失效帧（保留 11-28 决定的效果）；声明了就按声明（可写 `[]` 表示不刷新，取代 `view_changed:false`）。B 线仍给官方插件按需写精确 topics；C2 删的是旧自动刷新链，不是这条默认。
- 7.9 选「去掉限制」：删 `OVERVIEW_EVENT_WINDOW_DAYS`，插件可在 `overview_projection` 自己声明；同批游标分页。
- 7.6 选「改成原地更新」：插件启用/停用走 U 动态目录 + `directory` 帧，不整页重载。
- 7.3 选「安静不做，开发时提醒」：无视图时 `services.ui.invalidate` 静默 + 构建期告警；停用后再调仍拒（C-09）。
