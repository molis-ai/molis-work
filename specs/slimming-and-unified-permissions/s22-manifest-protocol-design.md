# S01..S22 统一 Opt-In Manifest 协议 · 合同设计稿（第 113 批 C 线）

状态：统筹 12-05 审过、形状认可；三条用户决定已答（§8.1，记入总规范 §5.9 第 132–134 条）。C3 合同收口在做（§7）。全部分刀落完后并入 [总规范](spec.md) §5.7.4 并删本文件。设计时只读核对 `origin/main` `829aab052a`（X1 #2646 合入后）。

- 依据：[AGENTS.md](../../AGENTS.md)「不干涉原则」「平台-插件彻底解耦与统一 Manifest 能力协议」「插件完全一致」「五大核心主链」；[总规范](spec.md) §1.1、§1.3、§5.7、§5.9（第 62、69、122、126 条，`recordRow`/`searchRow` 改 `open-record`，`PluginRegistration` 只剩四个字段）；[113.md](../post-anticorruption-roadmap/reference/batches/113.md) 波 3、波 4 与线分工。
- 样板：X1 留下的刷新协议（`packages/contracts/src/platform/refresh.ts`、`shell-events.ts`、SDK `@molis-ai/molis-work-plugin-sdk/refresh`、`manifest-refresh.ts`、`manifest-advisories.ts`、宿主 `apps/local-host/src/{plugin-refresh,refresh-action,aggregate-slices,shell-events}.ts`）。
- 前一份 C 线稿（共享笔记 `c-manifest-protocol-design-1205.md`）只管刷新，其裁定与用户 12-05 答复全部沿用，本稿不重开。

---

## §0 一页结论

**22 类不造 22 套。按「平台跟插件怎么打交道」只有四种形状，外加一条横切的刷新链：**

| 形状 | 一句话 | 插件写什么 | 平台怎么发现 | 覆盖场景 |
|---|---|---|---|---|
| **甲 动作角色** | 平台要插件「给我读 / 替我做」一件事 | 在自己的 `actions[]` 某个动作上声明角色（`search_source`、`intake`、`placement_relation`……），用 SDK 的 `defineXxxAction` 写 | 动作目录 `client.discover(caller)` 按角色过滤，调用走 ActionService，权限只问统一权限服务 | S01 首页读数、S02 搜索、S04 主线、S05 新建与放入、S06 上下文与 `+` 来源、S07 预览/接续/导入、S09 徽标（125-3）、S17 放置、S19 引导接收、S20 判断场景 |
| **乙 投影行** | 插件自己写几行汇总，平台不叫醒它就能读 | 声明 `overview_projection` / `attention`，运行时用 SDK 写行 | 宿主按 Manifest 读分区库里的投影表，不启动插件 | S03 总览、S09 待你处理 |
| **丙 按类型交换** | 插件之间、分区之间交换数据，按「类型」配对、不按「哪个插件」 | 声明产出/消费的类型：`artifacts`、`process_items`、`ports`、`events`、`sync`、`push`、`supersedes` | 宿主按类型 ID 配对，大对象走 `BlobHandle`，列表走 `Page` | S07 成果与导出、S13 推送同步、S14 迁移、S15 事件、S16 端口 |
| **丁 服务声明** | 插件要用平台的一项服务 | 声明要用的服务块（`background`、`connections`、`integrations`、`local_tools`、`agent`、`observation`……）与许可 | 服务自己按声明 + 统一权限服务判一次，不按来源分叉 | S08 定时、S12 助理与 AI、S18 终端、S21 连接与工具、S22 帮助/状态机/观测 |
| **横切 刷新** | 上面任何一个聚合面需要变新 | 在该面的块上写 `refresh`，命令上写 `invalidates` | X1 已落：唯一 SSE、`invalidate` 帧、切片缓存 | S01–S04、S09、S11、S15 |

**外壳侧只有一份运行期目录投影**（`data-plugin-directory`，U1 已起头）：页签图标、视图、深链别名、能否就地打开记录、可新建的东西、设置页入口，全部从已启用插件的 Manifest 现算，经 `directory` 帧原地更新。外壳不跑插件代码，和插件页面只说三句话：`refresh`（X1 已有）、`open-record`（新，取代 `searchRow`/`recordRow`/文字定位）、`intake`（已有）。

**合同层只做四件事：**
1. 立一条规则写进合同注释和 Skill：**「参与」声明在动作上（角色），「策略」声明在块上（`refresh` 等），块里不再放指向动作的指针。**X1 加的 `mainline.events_action/tasks_action`、`badges.query_action`、`search.sources[]` 都没有消费方或是第二条路，删。
2. 一张接入点表 `PLUGIN_CONTRIBUTION_POINTS`（contracts），宿主刷新绑定、SDK 读取器、构建期提醒、Skill 速查表都从它派生；以后加场景 = 加一行 + 一个类型，不再在宿主里手写列表（今天 `plugin-refresh.ts:10-13,41-43` 是手写的）。
3. 补四处缺口：`open-record` 帧消息与 `host.onOpenRecord`；`intake` 能收文件（`kind: "file"`，经 `BlobHandle`）；视图的 `record_kinds` 与 `embeddable`；`observation` 从登记搬进 Manifest。
4. 删私有钩子：`PluginWorkbenchRegistration` 整个删，`PluginRegistration` 收到总规范定的四个字段（S 线再把 `create`/`package_name`/`factory_export` 换成随应用自带的代码包，最后只剩 `manifest`）。

**不新开的块**：spec §5.7.4 表里设想的 `capture`、`context_providers`、`file_handlers`、`scheduling`、`settings`（改名）、`acceptance`、`ui.icon`、`ui.assets`、`toolbar_actions`、`home.widgets` 都**不建**——要么已有角色能覆盖，要么今天没有消费方（零死代码），要么统筹已裁定不加。理由逐条在 §4。

**要用户拍板的 3 条**（§8.1）：个人待办与随手记不再绑 Todo；端口默认来源对外装插件放开；删演示项目的「可重建演示」。其余按原则给了推荐。

---

## §1 不变量：怎么保证「没声明就零参与、零唤醒、零副作用」

1. **参与名单只从 Manifest 来。** 宿主列参与者只有三种读法：动作目录按角色过滤（甲）、读已启用安装的 Manifest 块（乙丙丁）、读目录投影（外壳）。没有第四种：不读 `PluginRegistration` 的私有字段、不读生成的静态表、不按插件名或 UUID 写死。
2. **不调用就不唤醒。** 插件进程（终态是唯一 ExtensionHost 里的实例）只在两种情况下被拉起：它声明的动作被调用；或宿主向它声明过的接收口投递（`events.subscribes` 的事件、`background.wakeups` 的唤醒、`ports` 的上游就绪、它自己登记的到期项）。投影行（乙）和目录投影都不启动插件。
3. **宿主→插件只有两条通道。** ① 动作，经 ActionService；② 投递到插件定义里已声明的接收函数（`onEvent`、`onDue`、`onUpstreamReady`），每一种都由 Manifest 里的一项声明打开。不再有登记里的函数钩子（`specimens`、`workbench.contributions` 的渲染函数、`pageClient`）。
4. **外壳→插件页只有帧消息。** `refresh`、`open-record`、`intake` 三种，经父子端口；外壳不进插件文档的 DOM（今天 `global-search.ts:271` 进侧栏 iframe 的 DOM 找文字，删）。
5. **未知字段**：一般块按 §5.9 Q5 运行期忽略、开发时提醒；安全相关块（`permissions`、`local_access`、`routes`、`owner_files`、`connections`）按口径（四）仍拒。
6. **不新增任何运行期限额、确认或强杀。** 声明本身的条数与字数不设业务上限；只保留 L5（正则 ReDoS 步限、嵌套栈深、定时器夹紧）。展示溢出归 CSS。

### C-01..C-12 在这套协议上守在哪

| 底线 | 守在哪（不随场景分叉，一处） |
|---|---|
| C-01 回环/Origin/CSRF | 唯一 `/api/events` 与插件路由沿用 `attention-http.ts` 守卫；`open-record` 只经已授权的帧端口，不开新 HTTP 口 |
| C-02 密钥隔离 | Manifest 与目录投影里不出现凭据；连接按槽位引用（`connections.slots`），凭据只在宿主 |
| C-03 路径 | `intake` 收文件只拿 `BlobHandle`，不拿路径；包内文件只认包根下相对路径 |
| C-04 SSRF | 集成驱动放开后按来源策略核对（N 线），不按服务白名单 |
| C-05 指令/数据分层、XSS | Manifest 文字一律 `TextRef`，外壳转义后画；角色声明是数据、不授权；`open-record.text` 只作纯文本定位 |
| C-08 不可逆外发 | 动作的 `effect`/`external` 声明照旧走副作用单链；角色不改变动作的效果等级 |
| C-09 撤权零写入 | 停用即从动作目录、目录投影、投递名单中移除；在途调用的 `AbortSignal` 接 `onRevoked`；迟到结果不写切片缓存、不发帧（X1 已守） |
| C-10 进程与分区库隔离 | 所有角色动作在同一 ExtensionHost 里跑；投影行读插件自己的分区库，不跨库 |
| C-11 求交只收窄、跨空间 | 调用者身份从上下文取；`InvalidateTarget`、`open-record` 都不带插件或分区参数；个人空间跨进项目只经统一权限服务的勾选 |
| C-12 | 不涉及 |

---

## §2 现状盘点（main `829aab052a`）

### 2.1 总体

- **发现方式已经有两种在用，第三种要清掉。**
  - 甲「动作角色」是主力且好用：首页、搜索、主线、新建、`+` 来源、放置、引导都按动作目录的类型标签找参与者（如 `horizontal/search/src/index.ts:636-647`、`horizontal/mainline/src/index.ts:133-135,242`、`packages/kernel/src/contextual/destinations.ts:44-50`、`horizontal/placement/src/index.ts:788-808`）。
  - 块声明也在用：`overview_projection`（`apps/local-host/src/home-overview.ts:46-60`）、`attention`（`attention-reader.ts:50-63`）、`sync`、`events`、`ports`、`integrations`、`settings_entries`。
  - 第三种是私有登记与生成表，见 2.3。
- **没有任何插件 UUID 写死在平台代码里**（四个盘点都确认）。真正的写死是：登记私有字段、生成的静态表、服务名单（`"image-api"`、`PLATFORM_CONNECTION_SERVICES`、`CONNECTOR_REQUEST_SERVICES`、`INTEGRATION_DRIVERS`）、`OFFICIAL_CODING_PACK`、桌面拖放转盘。
- **X1 加的块大半是空的。** `home`/`search`/`mainline`/`badges` 四块没有一个自带插件声明；`mainline.events_action`、`mainline.tasks_action`、`badges.query_action`、`search.sources[].query_action` 有类型、有解析、没有消费方；`search.sources[].list_action` 只被 `packages/plugin-runtime/src/action-provider.ts:42` 拿来把来源抄到动作上，是 `action.search_source` 的第二条写法。
- **刷新接入点在宿主里手写两遍**：`plugin-refresh.ts:10-13`（`refreshCapability`）与 `:41-43`（`refreshOnDelivery`）。

### 2.2 逐类现状

| S | 今天怎么做（文件:行） | 偏离 Opt-In / 写死 / 平台限额 |
|---|---|---|
| S01 首页 | 内容：`presentation.overview` 指向一个读动作，且须有唯一匹配的读者（`horizontal/surfaces/src/home.ts:73-80`）；刷新：`home.refresh`；切片：`surface-actions.ts:91`、`surface-home-http.ts:224` | 随手记走 `workbench.personalTaskCaptureRoute`（只有 Todo，`apps/workbench/src/project-home.ts:16-17`）；首页停靠规则走 `home_dock_default`（只有 Inbox，`home-actions.ts:46-62`）；`PRESENTATION_LIMITS`（`presentation.ts:9-21`，overview_subjects 5、outline_nodes 12 等）。没声明 overview 的插件只画名字卡片、不调用（`home.ts:172`），算零唤醒 |
| S02 搜索 | 角色 `search_source`（`actions.ts:361`），17 个插件用 `defineSearchEntriesAction` | 结果定位走 `searchRow`/`searchRecordKinds`（`plugin-workbench.ts:206-207`、`plugin-catalog.ts:92-97`、`search-rows.ts`）+ 页面里写死的 `SEARCH_ROWS`/`SEARCH_RECORD_KINDS`；文字高亮进 iframe DOM（`global-search.ts:267-312`）；`MAX_CANDIDATES` 400、`SEARCH_INDEX_CONTENT_CHARS` 32 000（`text-search-index.ts:28,321`、`services/search.ts:205`）|
| S03 总览 | 投影行，按 `overview_projection.kinds` 读，不启动插件（`home-overview.ts:46-60`） | 个人待办只留 Todo 的行（`personal-tasks.ts:46-54`，`taskOwner` 来自私有字段）；750ms 重试（`:75`）；`OVERVIEW_KINDS` 闭集 6 项、500/2000/90 天（`plugin-overview.ts:13,25,27,191`）——后三项 #2641 在做 |
| S04 主线 | 角色：后台任务、工作事件、运行记录的类型标签（`horizontal/mainline/src/index.ts:133-135,242,332`、`missed-runs.ts:13`） | `mainline` 块的两个动作指针无人用；每来源等 5 秒（资源参数，已定）；后台授权 200ms 监视（`background-service.ts:59`，P 线） |
| S05 新建/放入/拖放/⌘K | 角色 `intake`/`attach`（`actions.ts:379,381`），kernel 按目录找（`destinations.ts:44-50`） | 随手记绑 Todo（同 S01）；⌘K「新建」走未声明的页面钩子 `createCommand`，只有 Goals（`initialization.ts:129`、`goals/src/browser/page-hooks.ts:420`）；拖放转盘写死置物架与 4 个配方（`apps/desktop/adapters/tauri/src/drop_wheel.rs:138-142`、`shelf_http.rs:439`）；`intake` 不能收文件；帧桥把 `intake_id` 截到 40（声明上限 50，`plugin-frame/intake.ts:27`）、正文截 4000（`context-bus.ts:199,247`）|
| S06 上下文/`+`/`@` | `ui.subject_context` 块指针（`plugin-manifest.ts:169,245`）；`+` 来源是角色 `composer_source`（`actions.ts:365`、`composer-sources-http.ts:35,90-94`）；`@` 由本插件帧自己答（`composer-parent.ts:157`）| 对象上下文只轮询**正在运行**的插件、到 4 家就停（`subject-context-http.ts:59-64`），12 000 字截断（#2641 在做）；产品里暂无调用方，决定 77 留给 117-10 助理终端 |
| S07 成果/导出/预览 | `artifacts`/`process_items` 声明，按类型配对（`artifact-type-registry.ts:153-181`）；预览调声明的动作；接续 = `intake` 收 `artifact` | `copy_out` 只交给平台部件（置物架，`home-plugin-executor.ts:139`），这是平台部件的用途、不算写死插件；`clientAssetSpecifiers` 只读自带插件（`web-assets.ts:233-239`）；导出 5000 行/500 文件/256KB/2MB（`plugin-data-export.ts:30-33`）|
| S08 定时/到期 | `background.wakeups` 声明（`plugin-scheduler-owner.ts:37-39`）；`onDue` 是插件定义里的接收函数（`partition-plugin-host.ts:375`）；`task_subjects` | `default_enabled`（只有 Schedule，`plugin-registry.ts:247`、`plugin-catalog.ts:77`）；`DUE_ENTRY_LIMIT` 1000（#2641 在做）；`services.due` 凡有分区库就给（不用就无副作用，可接受）|
| S09 通知/徽标 | `attention` 投影行（`attention-reader.ts:50-63`）| `badges` 块全空，归 125-3（统筹已裁定 113 不做）|
| S10 设置 | `settings_entries` 声明式（`web-catalog-settings.ts:143-157`）；`slot:"settings"` 视图 + `settings_data`；`person_settings` | `settingsClient`（只有 Coding，`plugin-workbench.ts:174,225`、`settings-renderer.ts:72-79`）；设置页按贡献物而非 Manifest 找（`plugin-settings-catalog.ts:62-105`）；`PERSON_SETTING_LIMITS` 64 键/16KB |
| S11 视图/页签/深链/图标 | `ui.views[]`；U1 已把图标、保活改读目录投影（`apps/workbench/src/plugin-directory.ts:106-160`）| `PLUGIN_MANIFEST_IDS`/`RECORD_ROWS`/`SURFACE_ALIASES`/`NO_REOPEN_RECORDS`（`tab-workspace.ts:35`，只读自带登记）；`deep_link_aliases` 有字段无消费方，别名走 `surfaceAliases`（Feed）；`page_routes` 只扫自带插件（`apps/local-host/src/page-routes.ts:9-10`，外装插件的页面路由不生效）；`pageClient`（Goals）、`clientUses`（Coding→Git）、`clientMounts`/`clientServed`/`clientAssets`/`clientFactory`/`stylesheet*`/`frameStyleFeatures`；`rail: core/extend` 只对自带插件生效（`ui.ts:226-230` 注释）；图标闭集 `PLUGIN_ICON_NAMES` |
| S12 助理/同名 | 动作目录按 `audiences` 过滤（`prologue-action-gateway.ts:142`）；注册键带提供方（`capability-registry.ts:47-48`），同名不冲突 | 约 14 处 `found !== "one"`（如 `action-subjects.ts:193`、`surface-placement.ts:38`）；`OFFICIAL_CODING_PACK`（`prologue-node-kit.ts:215`、`coding-tools.ts:29,37`，C8）|
| S13 推送/同步 | `sync` 声明式（`sync-activation.ts`、`plugin-sync-library.ts` 等）| `PluginRegistration.sync` 无插件用（只有置物架这个平台部件）；`partitionSync` 只给宿主内插件（`partition-plugin-host.ts:333`，S 线统一）；`push` 无消费方（111）；100MB 字面量 11 处（110）|
| S14 迁移 | 已落地 `supersedes` 与 `services.predecessor`（统筹 12-06 口径：不加 `migration_action`）；按安装时同意落 `plugin:read-predecessor:<旧 UUID>` 长期授权，可选勾选按新 Manifest 求交继承旧授权 | `upgrade_compatibility` 与库 `upgrades` 已删 |
| S15 事件 | `events` 声明式（`packages/plugin-runtime/src/events.ts:287-300`、`host-events.ts:103-113`）| 订阅必须写 `from_plugin_ids`（`plugin-events.ts:141`）；载荷 16 KiB（`:15`）|
| S16 端口 | `ports` 声明式（`plugin-default-bindings.ts:43-66`）| `default_source` 只在随宿主发的插件之间生效（`plugin-wiring.ts:58-60`，用户 10-16 定「装插件时的同意流程有了再议」）；`SystemOutputSource.signature`（#2656）|
| S17 放置 | 角色 `placement_relation` 与搬运/复制协议类型（`horizontal/placement/src/index.ts:788-808`）| `PLACEMENT_RELATION_LIMITS`（500 目标/200 字等，`placement.ts:205`）|
| S18 终端 | `services.terminal` + `terminal:run`（`plugin-terminal-service.ts:60-81`）；对象终端一层已删 | 外装包被拒（`plugin-package.ts:35-38`），决定 69 已定放开；无插件声明 |
| S19 引导/蓝图 | 接收方 = `intake` 收 `code_root`/`documents`/`drafts`（`onboarding-takers.ts:28-55`）；`adopts` | 两处 `demo_seed`：Manifest（Feed、Goals）+ 登记 `demo_seed:false`（Git、Diff、Work Brief 反向退出，`demo-plugin-seed.ts:18`）；`regenerable_demo`；引导页 800/1000/1500/1800/5000ms 轮询（`context-onboarding.ts:544-820`）|
| S20 判断/验收 | `action_scenes` 声明式；验收按许可 `acceptance:report/read` 参与 | `home_dock_default`（Inbox）；默认规则键按自带插件保留（`scene-rule-admission.ts:14-19`）；外壳写死 `"home.dock"`（`judgment-rules/client.ts:147,201`）|
| S21 连接/集成/工具 | `connections`/`connection_services`/`integrations`/`image_generation`/`local_tools` 声明 | `INTEGRATION_DRIVERS` 生成段（`plugin-registry.generated.ts:52`）；`PLATFORM_CONNECTION_SERVICES`（`platform-connection-services.ts:10-30`）；`CONNECTOR_REQUEST_SERVICES`（`services/connector-host.ts:233+`）；`"image-api"` 约 12 处；`local_tools` 外装被拒（`plugin-declared-services.ts:30`）；`PLUGIN_OFFERS` 闭集两项（`plugin-directory-words.ts:46`）|
| S22 帮助/状态机/观测 | `ui.help`（20 个插件都有）；`state_machines`（无插件声明） | `observation.coverage` 在登记里（Schedule、Workflows，`observation-host.ts:191-205`）；`UI_HELP_LIMITS`、`STATE_MACHINE_DECLARATION_LIMITS`；观测 60 次/分、2 万/天（`observation-types.ts:3-24`）|

### 2.3 私有登记字段与静态表去向

| 字段 / 表 | 谁设 | 去向 | 归谁 |
|---|---|---|---|
| `catalog_order` | 全部 20 个 | 目录排序改按名称；用户自己的排序与新项目预设（D-01）归 U；生成脚本不再读 | U |
| `default_enabled` | Schedule | 新项目预设 D-01 先到位再删（已定） | U |
| `demo_seed: false`（登记）+ Manifest `demo_seed` | Git/Diff/Work Brief；Feed/Goals | 都删，连同 `regenerable_demo`（§8.1-③） | X + B |
| `home_dock_default` | Inbox | 删；默认停靠规则从各插件 `action_scenes[].default_rule` 里声明加入 `home.dock` 的那几条合成（§4 S20） | C 合同、A（judgment-rules）宿主、B Inbox |
| `observation.coverage` | Schedule、Workflows | 搬进 Manifest `observation.coverage`（形状不变） | C + B |
| `sync`（登记） | 无插件；置物架用 | 从 `PluginRegistration` 删；`HostSurfaceRegistration` 保留（平台部件） | C |
| `project_runtime.keys` | Issues | 搬进 Manifest：`ui.views[].keys`（打开该侧栏视图的全局快捷键，宿主照旧分配与查重） | C + X |
| `project_runtime.create/package_name/factory_export` | 全部 | 保留到 S 线把自带插件打成代码包，再删 | S |
| `workbench.personalTaskCaptureRoute` | Todo | 删；个人随手记列出本空间收文字的 `intake`（§8.1-①） | U + B |
| `workbench.searchRow` / `recordRow` / `searchRecordKinds` / `reopenRecord` | 12 / 3 / Feed / Feed | 删；换 `open-record` 帧消息 + `host.onOpenRecord` + 视图 `record_kinds`（已定顺序：C → B 十五个插件 → X 删钩子，赶在 Goals 进隔离画面之前） | C、B、X |
| `workbench.surfaceAliases` | Feed | 换 `ui.views[].deep_link_aliases`（字段已在） | B Feed + U |
| `workbench.pageClient` | Goals | Goals 进 srcdoc（X、B） | X + B |
| `workbench.clientUses` | Coding→Git | 嵌入走 `ui.embedded_plugins` + `host.clients` 按 UUID（统筹 12-05 裁定 a）；Git 的视图声明 `embeddable`（§4 S11） | C2+X2 |
| `workbench.settingsClient` | Coding | 设置视图进 srcdoc（统筹裁定 c，C2+X2） | C2+X2 |
| `workbench.clientFactory/clientMounts/clientServed/clientAssets/clientAssetSpecifiers/stylesheet*/frameStyleFeatures/order/contributions` | 多个 | 随 S 线「自带插件打成和外装同格式的代码包」整体删：页面脚本、样式、资源都是包内文件，由宿主静态托管（不新开 `ui.assets`，统筹已裁定）| S + X |
| `workbench.specimens` | Coding、Diff | 组件板不进生产包（BLIND-27，U） | U |
| 生成表 `PLUGIN_MANIFEST_IDS`/`RECORD_ROWS`/`SURFACE_ALIASES`/`NO_REOPEN_RECORDS`/`SEARCH_ROWS`/`SEARCH_RECORD_KINDS` | 生成 | 全部改读目录投影 | U |
| `INTEGRATION_DRIVERS` | 生成 | 从 Manifest 加载驱动（已定：合同 C、加载 X、名单 N） | C/X/N |
| `PLATFORM_CONNECTION_SERVICES`、`CONNECTOR_REQUEST_SERVICES`、`"image-api"` | 平台 | 统一模型供应商记录（D5-06）与按来源核对（N） | N |
| `PLUGIN_OFFERS` | 平台 | 删闭集；目录说明改为「列出它声明用到的平台服务」，从 Manifest 现算（`image_generation`、`connections`、`local_tools`、`local_access`……） | U |
| `OFFICIAL_CODING_PACK` | agent-host | 平台中立的工作区符号工具口（C8，R/A 线 113-8）| R/A |
| 拖放转盘配方 | 桌面 Rust | 转盘 = 置物架（平台部件）+ 本空间收文件的 `intake`（§4 S05，可排后） | U |

---

## §3 四种形状与刷新链的精确合同

### 3.1 规则：参与在动作上，策略在块上

- **动作角色**（`ActionMetadata` 上的一个可选字段，或 `input_type/output_type` 类型标签）回答「这个动作能在哪种场合被谁调」。任何消费方（外壳、助理、工作流、MCP）都按同一个角色发现它，权限只问统一权限服务。
- **块**（Manifest 顶层或 `ui.views[]` 上）只回答「这个插件在某个聚合面上的策略」：刷新、排序、展示偏好。**块不再放指向动作的指针**；需要「点刷新时调哪个动作」的只有 `refresh.action`，它本身就是策略。
- 保留的既有指针（不改，免得空转改名）：`presentation.overview`、`artifacts.produces[].preview/pin/compare`、`ui.views[].stage_data/settings_data`、`background.wakeups[].action`。它们是「某一类型、某一视图自己的读法」，一一对应、不是参与名单。新协议不再增加这种指针。

### 3.2 接入点表（新，`packages/contracts/src/platform/contribution-points.ts`）

```ts
import type { InvalidateTopic } from "./refresh.js";

/** One aggregate or shell surface plugins can opt into. Host bindings, SDK readers, advisories and the Skill table derive from this list. */
export interface ContributionPoint {
  /** Stable id, also the invalidate topic when `topic` is set. */
  readonly id: "home" | "search" | "overview" | "mainline" | "badges" | "views";
  /** Where the policy block lives in the Manifest. */
  readonly block: "home" | "search" | "overview_projection" | "mainline" | "badges" | "ui.views[]";
  /** The topic a slice of this point is invalidated by; `views` uses `view:<id>` and `self`. */
  readonly topic?: Exclude<InvalidateTopic, "self" | `view:${string}`>;
  /** How participants are found: an action role, rows the plugin writes, or the view list. */
  readonly participation: "action-role" | "projection-rows" | "views";
}

export const PLUGIN_CONTRIBUTION_POINTS: readonly ContributionPoint[] = [
  { id: "home", block: "home", topic: "home", participation: "action-role" },
  { id: "search", block: "search", topic: "search", participation: "action-role" },
  { id: "overview", block: "overview_projection", topic: "overview", participation: "projection-rows" },
  { id: "mainline", block: "mainline", topic: "mainline", participation: "action-role" },
  { id: "badges", block: "badges", topic: "badges", participation: "action-role" },
  { id: "views", block: "ui.views[]", participation: "views" },
];

/** Every policy block a Manifest may carry for a point, read the same way. */
export function contributionPolicies(manifest: PluginManifest): ReadonlyArray<{ point: ContributionPoint; refresh?: PluginRefreshPolicy; view_id?: string }>;
```

- 消费方改读它：`apps/local-host/src/plugin-refresh.ts` 的 `refreshCapability`、`refreshOnDelivery`；SDK `manifest-refresh.ts` 的读取器与 `manifest-advisories.ts` 的「没有接收面」判断；Skill 速查表；创作台 `platformIntegration`。
- 这是平台协议表，列的是聚合面，不是插件名。

### 3.3 块的终态形状（全部可选）

```ts
// plugin-manifest.ts（只列变化）
home?: {
  readonly refresh?: PluginRefreshPolicy;
};
// search 块整块删：来源、kinds 与该来源自己的 refresh 都在动作的 search_source 上（一个插件可有多个来源）
mainline?: { readonly refresh?: PluginRefreshPolicy };           // 删 events_action / tasks_action（无消费方）
badges?: { readonly refresh?: PluginRefreshPolicy };             // 删 query_action；读数角色由 125-3 定义在动作上
overview_projection?: PluginOverviewProjectionDeclaration;       // 已有 refresh?；kinds 开放（§4 S03）
observation?: { readonly coverage?: readonly PluginObservationCoverageDeclaration[] }; // 从登记搬来，形状不变
```

- 搜索是例外中的常例：一个插件可以有多个来源，策略跟着来源走，写在动作的 `search_source.refresh` 上（已有字段）。`horizontal/search` 判断「来源会通知变化」原来读 `search_source.list_action`（`action-provider.ts:42` 从块抄来的标记），改为只看 `search_source.refresh` 或有命令 `invalidates` 含 `search`。
- `home` 与 `presentation.overview` 两处是否合一：推荐**不动**（`presentation.overview` 同时供首页与置物架，搬走反而要两处读）；Skill 写清「首页内容看 `presentation.overview`，刷新看 `home.refresh`」。

### 3.4 新增或补齐的动作角色与类型

```ts
// item-intake.ts：intake 能收文件（S05 拖放、S07 导入共用）——C3 不加：BlobHandle 原语还没有，先加类型就是收不到文件的空声明；随 S 线原语与 U 线拖放一刀落
export type PersonMaterial =
  | { readonly kind: "text" }
  | { readonly kind: "artifact"; ... }      // 不变
  | { readonly kind: "file";
      /** Lower-case extensions with the dot, or MIME types; omitted means any file. Matching is a hint for listing, never a grant. */
      readonly extensions?: readonly string[]; readonly mime_types?: readonly string[] };
// 投递给动作的是 { files: BlobHandle[] }（BlobHandle 归 S 线原语），不给路径（C-03）。

// actions.ts：对象上下文改成角色（S06），取代 ui.subject_context 指针
readonly subject_context?: { readonly subject_kind: string };
// 输入 { <subject_kind>_id }，输出 { source_context: string } | null —— 与今天一致，只是声明位置从块挪到动作。
```

- `subject_context` 角色与宿主新读法同 PR 落（X4），C3 不先加合同，免得两种声明并存。
- 不新增 `search_query`（实时直查）角色：今天无插件需要，按零死代码等第一个使用方（N 线）带进来。
- `subject_context` 的宿主读法改为「动作目录按角色列出 → 按需启动 → 全部返回（`Page`）」，删「只问正在运行的、到 4 家就停」（`subject-context-http.ts:59-64`）；12 000 字截断由 #2641 删。

### 3.5 视图上补的三个字段（`ui-views.ts`）

```ts
/** Record kinds this view opens in place when the shell sends `open-record` (replaces searchRecordKinds / searchRow / recordRow). */
readonly record_kinds?: readonly string[];
/** Other plugins may embed this view by plugin UUID (§5.9 第 62 条); omitted means not embeddable. */
readonly embeddable?: true;
/** `side` views only: the chord (`Mod+Shift+<letter>`) that opens this view from anywhere; the Host assigns and resolves clashes. */
readonly keys?: string;
```

- `deep_link_aliases`（已有，无消费方）由 U 读进目录投影，取代 `surfaceAliases`。
- `rail`、`pinned_default`：删「只对自带插件生效」的分支（`ui.ts:226-230` 注释所说），对所有插件同样生效；新项目默认摆什么由 D-01 预设决定，不由插件自报（归 U）。

### 3.6 帧消息 `open-record`（外壳 → 插件页，取代行选择器与 DOM 定位）

```ts
// ui.ts / plugin-frame 端口协议
export interface OpenRecordRequest {
  readonly kind?: string;          // 记录种类；省略 = 插件自己认
  readonly id?: string;
  /** Plain text to locate and highlight inside the record (search hit). Never HTML. */
  readonly text?: string;
  /** Why the shell asks: a search hit, a tab restored after reload, or a link. The page may ignore "restore". */
  readonly reason: "search" | "restore" | "link";
}
// SDK（页面）：
host.onOpenRecord(handler: (request: OpenRecordRequest, signal: AbortSignal) => boolean | Promise<boolean>): () => void;
// SDK 另给一个可选的定位辅助：在本帧文档里用 CSS.highlights 标出 text 并滚到可见。
```

- 外壳规则：目录投影里**提供该记录的插件**（命中的 provider `plugin_uuid`）自己的某视图声明了该 `kind` 的 `record_kinds` → 打开那个视图并发 `open-record`；否则照旧开对象页签。只按 kind 字符串、不认插件的匹配不成立：别的插件声明同名 kind 也收不到（#2662 安全评审跟进）。处理函数返回 `false`、抛错或没注册 → 外壳给一句轻提示（已定）。
- `reopenRecord:false`（Feed）没了：外壳恢复页签时一律发 `reason:"restore"`，插件自己决定理不理。
- 外壳不再读插件文档的 DOM。

### 3.7 目录投影（外壳读，宿主现算）

在 U1 的 `ClientDirectoryEntry`（`apps/workbench/src/plugin-directory.ts:106-122`）上补：

| 字段 | 来自 | 取代 |
|---|---|---|
| `deep_link_aliases` | `ui.views[].deep_link_aliases` | `SURFACE_ALIASES`、`surfaceAliases` |
| `record_kinds` | `ui.views[].record_kinds` | `RECORD_ROWS`、`SEARCH_ROWS`、`SEARCH_RECORD_KINDS`、`NO_REOPEN_RECORDS` |
| `starts` | 该插件带 `intake.start` 的动作 | ⌘K 的 `createCommand` 页面钩子、首页随手记的写死 |
| `drop_accepts` | 收 `file` 的 `intake` 的扩展名/MIME | 转盘写死配方（桌面可排后） |
| `settings_view` | `slot:"settings"` 的视图 | `settingsClient`、按贡献物找设置页 |
| `keys` | `ui.views[].keys` | `project_runtime.keys` |
| `uuid` | `plugin_uuid` | `PLUGIN_MANIFEST_IDS` |

- 投影只放展示与路由事实，不放凭据、路径、内容（C-02/C-03）；文字是 `TextRef`，外壳转义后画（C-05）。
- 首次随页面下发，之后由 X1 的 `directory` 帧原地更新（U2 在做）；停用的插件随帧移出（C-09）。

### 3.8 刷新链（X1 已落，本稿只补两条）

- 接入点从 §3.2 的表派生（`plugin-refresh.ts` 不再手写列表）。
- `InvalidateTopic` 不为新场景加主题：只有带切片缓存的聚合面才有主题；`+` 来源、上下文、新建入口每次现读，目录变化走 `directory` 帧。以后要加主题 = 在接入点表加一行，`isInvalidateTopic` 与 SDK 读取器从表派生（今天 `shell-events.ts:37-40` 与 `manifest-refresh.ts:5-7` 各写一份闭集，合成一份）。

---

## §4 S01..S22 逐类终态

每行写：Manifest（新增/保留/删）· SDK 接口 · 宿主协议 · 原语 · 零参与怎么保证 · 底线 · 删什么。「同上」指 §1 的通则。

### S01 首页聚合
- **Manifest**：保留 `presentation.overview`（内容）、`home.refresh`（刷新）。不加 `home.widgets`（U 线核对 X1 已按此落地）。
- **SDK**：`definePresentationOverviewAction`；`host.onRefresh`；`services.ui.invalidate({ topics: ["home"] })`。
- **宿主**：按 `presentation.overview` 与读者角色找参与者（`horizontal/surfaces/src/home.ts`）；切片缓存按 `(plugin_uuid, partition_id, revision)`；首屏 3 秒、4 路（资源参数，已定）；迟到切片经 SSE 补推（X1）。
- **零参与**：没声明 overview 的插件只画名字卡片，不调用、不唤醒。
- **删**：`personalTaskCaptureRoute`（→ S05）；`home_dock_default`（→ S20）；`PRESENTATION_LIMITS` 的业务条数（overview_subjects 5、outline_nodes 12 等）交 #2641/L 线，渲染改 CSS 裁剪。

### S02 全局搜索与 ⌘K
- **Manifest**：角色 `action.search_source`（已有）；块 `search: { refresh? }`；删 `search.sources[]` 及 `action-provider.ts:42` 的抄写分支（无插件用）。视图 `record_kinds`（§3.5）。
- **SDK**：`defineSearchEntriesAction`（已有，游标分页 `Page`）；`host.onOpenRecord` + 定位辅助（§3.6）。
- **宿主**：`horizontal/search` 按角色列来源（已是）；只按 `search` 帧与 revision 重列（X1 已做）；命中后外壳按目录投影的 `record_kinds` 决定就地打开还是开对象页签，经 `open-record` 带 `text` 定位。
- **零参与**：没有 `search_source` 动作的插件不被列出、不被叫醒。
- **底线**：`open-record.text` 只作纯文本（C-05）；外壳不进帧 DOM（C-10）。
- **删**：`searchRow`、`recordRow`、`searchRecordKinds`、`reopenRecord`、`SEARCH_ROWS`、`SEARCH_RECORD_KINDS`、`RECORD_ROWS`、`NO_REOPEN_RECORDS`、`global-search.ts:267-312` 的跨帧 DOM 高亮与 150ms 重试。`MAX_CANDIDATES`/32K 截断归 N/L（分块索引 + 分页）。

### S03 跨项目总览与个人空间汇总
- **Manifest**：`overview_projection { kinds, rolling_window?, title_text?, refresh? }`（已有）。`kinds` 开放为任意小写词：平台认识的 6 种（task、event、notification、brief、background_task、scheduled_run）照现有方式画，其余按通用行画。
- **SDK**：`overviewRows`（已有）写行；读侧 `overview.read` 用 `Page`（#2641）。
- **宿主**：按 Manifest 读投影表，不启动插件（已是）；行变更由 SDK 写入后发 `overview` 失效，取代 750ms 重试（S/L 线）。
- **零参与**：没声明就不在 `overviewManifests` 名单里（已是）。
- **删**：`personal-tasks.ts:46-54` 的 `taskOwner` 过滤（§8.1-①）；`OVERVIEW_KINDS` 闭集校验；500/2000/90 天（#2641 与用户 12-05 已定）。

### S04 主线与后台任务
- **Manifest**：角色（后台任务表、工作事件、运行记录的类型标签，已有）；块 `mainline: { refresh? }`，删两个动作指针；`background.jobs` 对所有插件开放（随 ExtensionHost 统一，不新加字段）。
- **SDK**：`defineBackgroundTasksAction`、`defineWorkEventsAction`（已有，`Page`）。
- **宿主**：`horizontal/mainline` 按角色读（已是）；每来源等 5 秒为资源参数、迟到切片补推（X1）。
- **零参与**：没打标签的动作不被读。
- **删**：后台授权 200ms 监视改 `onRevoked`（P 线，C-09）。

### S05 快捷新建、随手记、拖放、⌘K
- **Manifest**：**不建 `capture` 块。** 全部用已有角色 `intake`/`attach`：
  - 一句话新建 / ⌘K「新建…」= 带 `intake.start` 的 `intake`；
  - 随手记 = 本空间收 `text` 的 `intake`；
  - 拖放文件 / 导入 = 收 `file` 的 `intake`（§3.4 新增）；
  - 放进已打开对象 = `attach`。
  `ui.commands` 已于 BL-363 取消，不恢复。
- **SDK**：`defineIntakeAction` 家族（已有）；页面里 `host.intake`（已有）。
- **宿主**：kernel `destinations.ts` 按角色列候选（已是）；目录投影带 `starts`、`drop_accepts` 给外壳与 ⌘K；文件经 `BlobHandle` 交给动作。
- **零参与**：没声明 `intake` 的插件不出现在任何新建、随手记或拖放清单里。
- **底线**：文件只给句柄不给路径（C-03）；动作照常经统一权限服务。
- **删**：`personalTaskCaptureRoute`；Goals 的 `createCommand` 页面钩子与 `initialization.ts:129`；⌘K 写死的「首页/设置/市场」快捷项保留（平台自己的面，不是插件）；帧桥 `intake_id.slice(0,40)` 与正文 4000 截断（L）；拖放转盘写死配方（U，可排到 113 之后，§7 刀 6）。

### S06 资料引用、上下文、`@` 与 `+`
- **Manifest**：`subject_context` 从 `ui.subject_context[]` 挪到动作角色（§3.4）；`composer_source` 角色（已有）；`@` 由本插件帧自答（已有，不是聚合）。**不建 `context_providers` 块。**
- **SDK**：`defineSubjectContextAction`（由现有 `subjectContextAction` 改名收口）；`composer_source` 的 `Page`。
- **宿主**：按角色列出 → 按需启动 → 分页返回全部；不再只问正在运行的、到 4 家就停。
- **零参与**：同上。
- **底线**：输出是不可信数据，进模型时按指令/数据分层（C-05）；个人空间读项目对象只经跨空间勾选（C-11）。
- **删**：`ui.subject_context`、`UI_SUBJECT_CONTEXT_PLUGINS`；`UI_SUBJECT_CONTEXT_LIMIT` 归 #2641。
- **注**：spec 说的 `EntityRef` 代码里不存在；本协议统一用 `ActionSubject { kind, id }` + 提供方 `plugin_uuid` 作对象引用，7→1 引用收口（D2-03）归 A/S，不在本稿。

### S07 成果库、文件导入导出与预览
- **Manifest**：`artifacts`、`process_items`（已有，按类型配对）；导入 = `intake` 收 `file` 或 `artifact`（§3.4）；预览 = `artifacts.produces[].preview`（已有）。**不建 `file_handlers`、`data_export` 块**：导出默认流式导出分区库全部表与 `owner_files`，插件无需声明（今天已是声明式读 `pluginDataSectionsFromManifest`）。
- **原语**：导出走 NDJSON/tar 流 + `BlobHandle`（S 线原语）。
- **零参与**：没声明产出类型就不进成果库类型表。
- **删**：导出 5000 行/500 文件/256KB/2MB（L）；`clientAssetSpecifiers`（随 S 线代码包）。`artifacts` 与 `process_items` 合一（D2-01）归 S/A，不在本稿。
- **不改**：`copy_out` 由产出方声明、置物架（平台部件）消费——平台部件用平台能力，不算写死插件。

### S08 定时、到期提醒与计划运行
- **Manifest**：沿用 `background { jobs, wakeups }`；到期提醒是 `services.due` + 插件定义里的 `onDue`（不用就零副作用）。**不建 `scheduling` 块**（`missed_policy`、`retry_policy` 今天无消费方）。
- **SDK**：`services.due`、`onDue`；运行记录角色（`isRunsSource`）用 `Page`。
- **零参与**：没声明 `wakeups` 不会被唤醒；没登记到期项不会收到 `onDue`。
- **删**：`default_enabled`（D-01 后）；`DUE_ENTRY_LIMIT`（#2641）；`task_subjects` 私有授权表并进统一权限服务（P 线，D-23）。

### S09 通知、待你处理与徽标
- **Manifest**：`attention { subjects, waiting? }`（已有，投影行）；`badges { refresh? }`。
- **徽标**：归 125-3（统筹已裁定）。本稿只定一条以保持形状一致：125-3 把「读徽标数」定义成动作角色（如 `output_type` 标签 `badge-reading`），**不**用 `badges.query_action` 指针，也不建 `setBadge`；参考 `u4-badges-design-1205.md`。本稿的 C 刀先删 `badges.query_action`（无消费方）。

### S10 设置与偏好
- **Manifest**：保留三样，**不改名成 `settings` 块**：`settings_entries`（声明式表单）、`slot:"settings"` 视图（自定义页，在 srcdoc 里）、`person_settings`（跟人走的偏好）。三样已经各管一层，改名只有空转。
- **宿主**：设置目录按 Manifest 的 `slot:"settings"` 视图找，不按贡献物找（`plugin-settings-catalog.ts:62-105`）。
- **删**：`settingsClient`、`settingsStylesheet`（C2+X2，已定）；`PERSON_SETTING_LIMITS` 的 64 键/16KB（L）。

### S11 分屏、标签、深链、图标、标题栏与保活
- **Manifest**：`ui.views[]` 补 `record_kinds`、`embeddable`、`keys`（§3.5）；`deep_link_aliases`、`keep_alive` 已有。`ui.embedded_plugins` 改成填 UUID（嵌入方引用被嵌视图，被嵌方须 `embeddable: true`；同名由助理或本人选，第 62 条）。
- **宿主/外壳**：全部从目录投影读（§3.7）；`page_routes` 对外装插件同样生效（改 `apps/local-host/src/page-routes.ts:9-10` 只扫自带插件的毛病，X）。
- **不加**：`ui.icon`（统筹已裁定）、`ui.assets`（统筹已裁定）、`toolbar_actions`（插件在自己页面里画工具栏即可，今天无外壳侧需求，零死代码）。包内 SVG 图标见 §8.2-①。
- **删**：§2.3 表里 `workbench.*` 全部、四张生成表、`rail`/`pinned_default` 的自带插件分支、`project_runtime.keys`。

### S12 助理、工具发现、同名消歧与角色技能
- **Manifest**：`actions`（`audiences` 含 `agent`）、`methods`、`agent`、`memory_scene` 照旧；本稿不加字段。
- **宿主**：`find-capabilities` 按页返回 `{ plugin_uuid, name, official?, summary, capabilities }`；约 14 处 `found !== "one"` 改为返回候选交调用方（助理或本人）选（A 线）。
- **删**：`capabilities.consumes`（#2613）；`OFFICIAL_CODING_PACK` 写死（R/A，113-8）。

### S13 跨分区推送与云同步
- **Manifest**：`sync`、`push`（已有）。本稿只删 `PluginRegistration.sync`（无插件用；置物架的留在 `HostSurfaceRegistration`）。
- **其余归属**：`partitionSync` 对外装代码包放开（S 线，其方案已列为由拒变放）；`push` 消费方与 `PLUGIN_PUSH_LIMITS` 归 111；100MB 字面量归 110。

### S14 可选数据迁移（`supersedes`）
- **合同**（本稿给形状，落地见 §8.2-②）：
```ts
supersedes?: readonly PluginUuid[];   // 前代插件
// services.migration（只在声明了 supersedes 时给）：
//   readPredecessor(uuid): 前代分区库只读连接 + owner_files 只读客户端
//   copyGrants(uuid): 经统一权限服务复制前代的长期授权到本插件（本人一次确认）
```
- 不要 `migration_action`：新插件第一次启动时自己判断要不要导入（读自己库里的一个标记），平台不另外调它。
- **零参与**：没声明就没有这个服务。**底线**：前代库只读（C-10）；复制授权只复制、不扩权（C-11）。
- **删**：`upgrade_compatibility`（#2656 去版本时）。

### S15 插件间事件
- **Manifest**：`events.subscribes[].from_plugin_ids` 改 `from_plugin_uuids?: PluginUuid[] | "*"`（省略或 `"*"` = 同分区任何声明发布该事件类型的插件）；去 `type_version`。
- **原语**：载荷超出事件帧的走 `BlobHandle` 引用；16 KiB 事件载荷上限归 L（是否保留为传输帧大小、超出转句柄，由 L 定）。
- **零参与**：没订阅就不投递（已是）。`refresh.triggers` 只能引用已订阅事件（X1 已有构建期提醒）。
- **不建** `host.refresh.requested`（前稿 7.8 已定）。

### S16 插件间端口
- **Manifest**：`ports`（已有）；`default_source` 对所有插件同样生效（§8.1-②）；`SystemOutputSource.signature` 随 #2656 删。
- **宿主**：`plugin-default-bindings.ts` 去掉「两边都随宿主发」的条件；默认绑定仍需同意账本（已有）。

### S17 对象放置与跨项目搬运/复制
- **Manifest**：角色 `placement_relation` 与 `defineObjectMove/Copy/Export/Put/Remove`（已有）。**不建 `placement` 块**——角色已覆盖，且宿主已按目录找。
- **删**：`PLACEMENT_RELATION_LIMITS` 的 500 目标/200 字标题/2000 字摘要（L，改 `Page` + CSS）。spec 写的 50K 条/512MiB 复制上限代码里找不到，不再列。

### S18 终端
- **Manifest**：`permissions` 里的 `terminal:run`；对象终端一层不设（决定 77）。
- **宿主**：外装包按决定 69 放开（安装确认单一行同意），删 `plugin-package.ts:35-38` 的拒绝（X）。给助理终端带对象上下文用 S06 的 `subject_context` 角色。

### S19 项目引导与蓝图采纳
- **Manifest**：接收方 = `intake` 收 `code_root`/`documents`/`drafts`（已有，spec 说的 `onboarding_intakes` 不新建）；`adopts`（已有）。
- **宿主**：引导页的 800–5000ms 轮询改等 `attention`/`directory` 帧（U）；引导文案按 `manifest.name` 插值（已是，仅注释与词条点名，C9 归 U）。
- **删**：Manifest `demo_seed`、登记 `demo_seed:false`、`regenerable_demo` 与 `acceptDemoRequirements` 演示缝（§8.1-③）。

### S20 判断规则与验收
- **Manifest**：`action_scenes`（已有）。首页停靠的默认规则：插件在自己某个场景的 `default_rule` 里声明 `joins: ["home.dock"]` 与它贡献的 `subject_kinds`/`options`，宿主把所有声明加入 `home.dock` 的合成默认规则——取代 `home_dock_default`，任何插件同等可用。
- **验收**：靠许可 `acceptance:report/read` 参与，**不建 `acceptance` 块**（声明许可即参与，已满足 Opt-In）。
- **删**：`home_dock_default`；默认规则键按自带插件保留（`scene-rule-admission.ts:14-19`）改为按 `plugin_uuid` 命名空间归属，任何插件同等；外壳写死的 `"home.dock"`（`judgment-rules/client.ts:147,201`）改读平台常量 `HOME_DOCK_SCENE_ID`（平台自己的场景，不是插件名）。

### S21 外部连接、集成驱动、生图、本机工具
- **Manifest**：`connections`、`connection_services`、`integrations`、`image_generation`、`local_tools`、`local_access`（已有）。
- **宿主**：驱动从 Manifest 加载（`INTEGRATION_DRIVERS` 生成段、`builtin-drivers`、`./drivers` 扫描同一个 PR 换完，已定）；服务名单换按来源核对（C-04，N）；`image-api` 并入统一模型供应商（D5-06，N）；`local_tools` 外装放开（决定 69，X）；OAuth 完成经唯一 SSE（前稿 7.5 已定）。
- **删**：`PLUGIN_OFFERS` 闭集（U，改为从 Manifest 现算的「用到的平台服务」）。

### S22 帮助、自愿状态机与观测
- **Manifest**：`ui.help`、`state_machines`（已有）；`observation { coverage }` 从登记搬来（§3.3）。
- **宿主**：`observation-host.ts:191-205` 改读 Manifest，外装插件同样能登记覆盖。
- **删**：`PluginRegistration.observation`；`UI_HELP_LIMITS`、`STATE_MACHINE_DECLARATION_LIMITS` 的条数（L，保留 id 字符规则）；观测的 60 次/分与 2 万/天熔断改 90 天滚动清理（D-64，观测主人）。

---

## §5 五条主链对照

| 主链 | 22 类里谁走它 | 本稿确保没有第二条 |
|---|---|---|
| 权限 `UnifiedPermissionService` | 所有角色动作的调用、服务使用、跨空间读取、迁移复制授权 | 角色只是发现，不授权；不新建任何 `*-grants`；`task_subjects` 私有授权表并进（P） |
| 插件 `ExtensionHost` + `srcdoc` | 所有插件代码与页面 | 删 `pageClient`、`settingsClient`、`clientUses`、登记里的渲染与组件板函数；外壳不进帧 DOM |
| 模型 `horizontal/agent-host` | S12 | 不涉及新增；`OFFICIAL_CODING_PACK` 解绑（R/A） |
| 动作 ActionService | 甲形状全部；刷新动作；迁移导入由插件自己调 | 删块里的动作指针（第二种发现路）与 `action-provider.ts:42` 抄写 |
| 刷新 SSE + `refresh` | S01–S04、S09、S11 | 接入点从一张表派生；目录变化走 `directory` 帧；不加新 SSE |

---

## §6 要同步改的文档与 Skill

- `skills/molis-plugin-dev/elements.md` §3 速查表与骨架：按 §0 四形状重写，删 `capture`/`context_providers`/`file_handlers`/`scheduling`/`settings`/`acceptance`/`ui.icon`/`ui.assets`/`toolbar_actions` 等不建的块；写清「参与在动作上，策略在块上」。按决定 74 终态重写直接写英文单份（随 C 刀改的段落先改中文对应处，113-5 ⑦ 统一终写）。
- `skills/molis-plugin-dev/search.md`、`ui.md`、`ui.en.md`：`searchRow`/`recordRow` → `onOpenRecord` 与 `record_kinds`。
- `skills/molis-plugin-dev/host.md`：宿主→插件两条通道；登记只剩 Manifest。
- `skills/molis-plugin-dev/contextual.md`、`placement.md`：`intake` 收文件；`subject_context` 改角色。
- `docs/platform/PLUGIN-PLATFORM.md`、`docs/system/EXTENSION-POINTS.md`：接入点表与四形状。
- 创作台 Advanced Settings `platformIntegration`：从接入点表派生选项（K 线建 Advanced Settings 时用）。
- spec §5.7.4 表：本稿批准后按 §4 改写对应行（C1 同 PR 改文字的做法照旧）。

---

## §7 落地切分

前提：只动 contracts/SDK 的刀可以现在开；动宿主与外壳的刀排在对应在途 PR 后。每刀「谁删字段谁在同 PR 改完全部声明」。

| 刀 | 线 | 内容 | 删的旧路 | 等谁 | 能否与 S/B 并行 |
|---|---|---|---|---|---|
| **C3 合同收口** | C | §3.2 接入点表与 `contributionPolicies`；§3.3 删死指针（`search` 块整块、`mainline.*_action`、`badges.query_action`）与 `action-provider.ts:42` 抄写分支，`horizontal/search` 的「会通知变化」改读 `search_source.refresh`；`isInvalidateTopic` 合一份；§3.5 视图三字段；§3.6 `open-record` 类型与 SDK `createOpenRecordHandler`、`markRecordText`；`observation` 进 Manifest（类型）；`plugin-refresh.ts` 与 SDK 提醒改读接入点表；`pnpm api:update`。**挪出**：`intake` 收文件（等 `BlobHandle`）、`subject_context` 角色与 `events.from_plugin_uuids`（X4，合同与宿主同 PR） | 死指针（无插件声明，零 Manifest 改动） | 无（#2654 只改插件 Manifest 的刷新声明，不撞 contracts 这些文件；开工前再比一次文件表） | 能。只动 `packages/contracts`、`packages/plugin-sdk`、`apps/local-host/src/plugin-refresh.ts`，与 S 线（宿主装配、marshal）和 B 线（插件目录）不撞 |
| **X4 宿主接新角色** | X（C 供合同） | `subject_context` 角色合同 + 按角色、按需启动、分页；`events.from_plugin_uuids` 合同 + 路由；`page_routes` 对外装生效；`observation-host` 读 Manifest；`default_source` 去自带条件（等 §8.1-②）；`terminal`/`local_tools` 外装放开（决定 69） | `ui.subject_context` 宿主读法；`PluginRegistration.observation`、`.sync` | C3；#2627、#2656 合入（同文件） | 与 S 线撞 `partition-plugin-host.ts`、`plugin-declared-services.ts`：排在 S 线第 1 步之后，或由 S 线写手顺带 |
| **B 十五个插件** | B（按现有分组） | 各插件实现 `onOpenRecord`、声明 `record_kinds`；Feed 用 `deep_link_aliases`；Schedule/Workflows 把 `observation` 挪进 Manifest；Feed 的 `subject_context` 改角色；Inbox 改 `joins: ["home.dock"]` | — | C3 | 与 B 刷新组同一写手先后做，不并行（前稿原则）；与 S 线不撞 |
| **U5 外壳改读投影** | U | §3.7 投影补字段；外壳 `open-record` 路由；⌘K「新建…」与首页随手记读 `starts`；设置目录按视图；`PLUGIN_OFFERS` 现算；`"home.dock"` 读常量 | 四张生成表、`createCommand` 钩子、`personalTaskCaptureRoute` 的读取、`settingsClient` 读取 | C3、B 对应插件；随手记那半等 §8.1-① | 不撞 S/B 代码文件；撞 `tab-workspace.ts`/`global-search.ts` 的只有 U 自己 |
| **C4+X5 删登记** | C+X 同 PR | `PluginWorkbenchRegistration` 整个删、`PluginRegistration` 收到四个字段；生成脚本同步；`home_dock_default`、`default_enabled`、`demo_seed` 两处、`catalog_order`、`project_runtime.keys` 一起删 | §2.3 全表 | B 全部、U5、U 的 D-01 预设、Goals 进 srcdoc、S 线代码包格式（`clientFactory` 等随它） | 必须在 S 线「自带插件打成代码包」之后或与之同 PR——它们删的是同一批字段，推荐**并进 S 线第 2 步那个 PR**，C 线供合同那一半 |
| **N 驱动与服务名单** | N（C 供合同、X 加载） | 已定方案，本稿不展开 | `INTEGRATION_DRIVERS`、服务白名单、`image-api` | 已排 | 已排 |
| **刀 6（可排后）** | U | 桌面拖放转盘读 `drop_accepts` | 转盘写死配方 | C3、U5 | 可以留到 113 之后，出口对账写明 |
| **125-3** | — | 徽标角色 | — | 决定 82 | 不在 113 |

顺序：C3 → （X4 ∥ B ∥ U5）→ C4+X5（与 S 线第 2 步同 PR）。C3 预计约 400 行（加法为主，删死字段），不改插件。

---

## §8 要拍板的点

### 8.1 要用户拍板（改产品语义或改已有用户决定）

> **用户 12-05 已答**（经统筹弹窗）：① 选「列出所有插件报上来的任务，按插件分组（推荐）」；② 选「放开，和自带插件一样（推荐）」，外装插件安装确认单列出默认接线，本人同意后生效、随时能断开；③ 选「直接删」，连同演示通道与相关测试，不先做蓝图替代。记入总规范 §5.9 第 132–134 条。下面是当时的问题原文。

1. **个人待办和随手记不再绑定 Todo。** 场景：今天个人空间首页的「待办」列表只显示 Todo 插件的任务，随手记也只记进 Todo，靠一个只有自带插件能用的私有接线。改后：
   - A（推荐）列表显示本空间所有插件报上来的「任务」，按插件分组；随手记列出本空间所有能「一句话新建」的插件，默认用你上次选的那个。第三方或自己做的待办插件也能进来。
   - B 加一个设置让你选「个人待办用哪个插件」，默认 Todo。
2. **端口默认接线对外装插件也生效。** 用户 2026-10-16 定过「暂只在随宿主发的插件之间；装插件时的同意流程有了再议」。现在外装插件安装时已经有一次同意（§5.9 第 69 条，X-3 #2627 在做安装同意单）。推荐：放开，所有插件同样能声明默认来源，仍要你同意接线那一步（同意账本不变）。不涉及 C-01..C-12。
3. **删掉「可重建的演示项目」的演示种子。** spec S19 已写删 `demo_seed`/`regenerable_demo`，但这会让演示项目不再自动铺好 Feed、Goals 的示例数据、示例验收。推荐：删（演示改由蓝图采纳铺数据，任何插件都能参与）；如果演示项目还要保留示例内容，需要先有蓝图替代再删。请确认。

### 8.2 统筹定（不改产品语义，给了推荐）

> **统筹 12-05 裁定**（非用户原话，可改）：1 同意，本批自定义图标用视图 `icon` 取平台图标集，包内 SVG 记入批次页遗留；2 同意，零死代码；3 同意，A 线无会话，由 C 线自核并在实施 PR 写依据；4 同意，C 线与 S 线约好分工，不两边同时删；5 同意，属宿主界面入口。

1. **包内 SVG 图标**：spec S11 写「支持包内清洗 SVG」，统筹已裁定不加 `ui.icon`。推荐：本批不做，视图图标仍用平台图标集（未知名回退 `package`）；以后要做按 C-05 清洗后以 `<img>` 画。
2. **`supersedes` 什么时候落**：今天没有插件需要迁移。推荐：本稿合同形状先写进 Skill（让作者知道有这条路），代码等第一个使用方（预计 114 起 Studio 改插件时）再落，免得空接口。若统筹要求波 3 出口就有，C3 里加约 150 行合同 + X 约 200 行只读连接。
3. **`home.dock` 的合成方式**（§4 S20）：插件在场景 `default_rule` 里写 `joins` 是我推荐的形状；需 A 线（judgment-rules）确认 `home-actions.ts:44-74` 能直接改读这份声明。
4. **C4 并进 S 线第 2 步那个 PR**：两边删同一批登记字段，分开会有「字段删了、自带插件还没变成代码包」的空档。请统筹和 S 线定。
5. **⌘K「首页/设置/市场」快捷项**是平台自己的面，保留不算写死插件——请统筹确认口径。

### 8.3 没查清的

1. `subject_context` 在产品里目前没有调用方（只有测试），117-10 才用；改成角色后要不要等 117-10 再动宿主那半（只改合同）。倾向：X4 一起改，免得旧读法留成死路。
2. 首页停靠规则 `home_dock_default` 的 `options` 与 `action_scenes.default_rule` 的形状是否能直接对上，没细读 `home-actions.ts:44-74`。
3. `PresentationDeclaration` 的业务条数（overview_subjects 5 等）是否在 #2641 范围内，需与 L1 对一下。
4. 拖放转盘从桌面读目录投影要经哪条已认证通道（`shelf_http.rs` 那条原生通道是有意设计，§5.9 不许随意合并），归 U 设计时定。
