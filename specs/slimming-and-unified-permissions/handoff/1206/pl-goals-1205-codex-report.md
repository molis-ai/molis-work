# 第 113 批 Goals 插件刷新线交付报告

执行写手为 Codex。工作树为 `113-pl-goals-1205`，分支为 `b/113-pl-goals-1205`。以下文件位置以该工作树为根。X1 的位置单独标出。

Goals 的两个视图已使用统一刷新接口；关系、回收站、输入绑定、交付物等 6 个查询已接游标。目标选择器可以读到第 101 个目标，挂接处理器可以返回第 501 个目标。后者在真实宿主中仍受公共输出合同限制。当前交付为工作树改动和静态自查，浏览器行为、跨包调用和构建均待统筹验收。

## 1. 谁接收刷新，何时重读

| Manifest 声明 | 理由和读取范围 |
| --- | --- |
| `plugins/native/goals/src/manifest.ts:113` 的 `view:stage` | 可见时重读，申报原有 4 秒间隔，覆盖打开的目标正文、列表和关系图。仅指定 Goal 的交付物或成果输入发生变化时，只读可见且显示该 Goal 的正文，其他目标和导航不跟读。 |
| `plugins/native/goals/src/manifest.ts:115` 的 `view:tree` | 同样申报可见时和 4 秒间隔。导航和新建表单使用目录集合投影，无须顺带读取目标正文。 |
| `plugins/native/goals/src/manifest.ts:87` 的 `home` | 首页已有 `presentation.overview` 供数，呈现近期目标与目标树。再次可见时重读 Goals 的本地摘要。首页供数登记见 `plugins/native/goals/src/presentation.ts:41`。 |
| `plugins/native/goals/src/manifest.ts:88` 的 `search.sources` | 搜索复用原有 `goal` 类型和 `goals.search.entries`，重新可见时重新取本插件的索引切片。已有条目的稳定身份和修订号仍由同一动作提供。 |
| `plugins/native/goals/src/manifest.ts:89` 的 `mainline` | 主线已有 `goal` 事项的创建和下一步供数。切回主线时重读本地进展、待决定项及下一步。供数逻辑见 `plugins/native/goals/src/presentation.ts:124`。 |

以上均读本地事实，无远端刷新动作。使用 `revalidate_on_visible`，沿用原行为，不增加焦点触发。Goals 没有另外提供跨空间 `overview_projection` 或 `badges` 源。浏览器里变更共享事实的入口都调用服务端动作，原页从写入回执更新或重读，其他页签由宿主按动作结果通知。

- 订阅和销毁在 `plugins/native/goals/src/browser/page-hooks.ts:330`，`PageHost` 复用公共 `UiPluginClientHost.onRefresh` 和生命周期类型，见 `plugins/native/goals/src/browser/page-host.ts:32`。已对照 X1 的 `packages/plugin-sdk/src/ui/refresh.ts:36` 与 `apps/workbench/src/browser/plugin-frame/child.ts:121`。
- `plugins/native/goals/src/browser/page-refresh.ts:101` 按目标和实际可见窗格读正文，主窗格和分屏副本可分别显示不同的 Goal。`plugins/native/goals/src/browser/page-refresh.ts:182` 分派 `self`、`view:tree` 和 `view:stage`。无 target 时重读整个可见面。每次异步读取回来先检查 signal 和当前选择，再写 DOM，保留脏表单、菜单与目录滚动位置。刷新与本页写入后的重读按序执行。
- `plugins/native/goals/src/browser/momentum.ts:178` 将 signal 传给关系图读取，在页面取消或用户已选其他目标时放弃迟到响应。`plugins/native/goals/src/browser/refresh.ts:75` 在现有目录容器内替换行，`plugins/native/goals/src/browser/page.ts:130` 保留关闭本地对话框后的选择项重读。源码里的归档／恢复跳转仍只在所选目标确实换集合时跟随其地址。
- 插件手册内已记录刷新范围及 6 个新查询的输入输出。见 `plugins/native/goals/README.md:17`、`plugins/native/goals/README.md:19`。

## 2. 每项写动作为何失效

下表的组合是完整的 `invalidates` 值。显式数组取代宿主默认值，涉及聚合面的动作都包含 `self`。共用封装见 `plugins/native/goals/src/contract/goal-action-definition.ts:15`。未列出的普通命令沿用 12 月 5 日决定 7.1，成功时由宿主默认刷新本插件。

| 命令 | 刷新目标 | 依赖该变化的内容 |
| --- | --- | --- |
| `goals.create`、`goals.attach.create`、`goals.items.create` | `self, home, search, mainline` | 三个入口都可能创建 Goal。目录、首页近期目标、搜索成员和可呈现的主线事项均可能改变。见 `plugins/native/goals/src/contract/goal-entry-actions.ts:152`、`plugins/native/goals/src/attach-actions.ts:37`、`plugins/native/goals/src/presentation.ts:23`。 |
| `goals.archive.set`、`goals.trash.set` | `self, home, search, mainline` | 移出当前集合或恢复会改变首页成员、搜索收录和既有主线事项的可用状态。见 `plugins/native/goals/src/lifecycle-actions.ts:24`。 |
| `goals.tree.decide`、`goals.decisions.record` | `self, home, search, mainline` | 已采纳的结构提案可以产生目标或改变层级。目标决定可改变待决定状态、目标下一步和搜索修订。见 `plugins/native/goals/src/contract/goal-entry-actions.ts:142`、`plugins/native/goals/src/contract/goal-entry-actions.ts:150`。 |
| `goals.progress.record`、`goals.events.report` | `self, home, search, mainline` | 进展和带进展的工作报告可改变卡片摘要、搜索修订／摘要及主线下一步。见 `plugins/native/goals/src/contract/goal-actions.ts:38`、`plugins/native/goals/src/event-command-actions.ts:27`。 |
| `goals.decisions.request`、`goals.agreement.set`、`goals.closure.submit`、`goals.work.resume` | `self, home, search, mainline` | 等待本人决定、约定或完成状态变化，会影响目标呈现、搜索修订、主线的下一步或其是否仍可执行。见 `plugins/native/goals/src/event-command-actions.ts:38`、`plugins/native/goals/src/event-command-actions.ts:43`、`plugins/native/goals/src/event-command-actions.ts:46`、`plugins/native/goals/src/event-command-actions.ts:50`。 |
| `goals.events.configure`、`goals.concerns.apply`、`goals.decisions.cite`、`goals.note`、`goals.events.acknowledge`、`goals.inputs.review_change` | `self, search` | 这些写入会留下目标事件。搜索条目的修订由目标更新时间和目标事件游标组成，标题相同也要重读。输入变更评审会留下决定或记录。见 `plugins/native/goals/src/event-command-actions.ts:22`、`plugins/native/goals/src/event-command-actions.ts:34`、`plugins/native/goals/src/event-command-actions.ts:41`、`plugins/native/goals/src/actions.ts:111`、`plugins/native/goals/src/acknowledge-actions.ts:22`、`plugins/native/goals/src/contract/goal-entry-actions.ts:163`。 |
| `goals.relations.add`、`goals.relations.deactivate` | `self, home` | 自己的目录／关系图使用关系，首页层级用 `part_of`；搜索条目和主线下一步不读这张关系表。见 `plugins/native/goals/src/configuration-actions.ts:35`、`plugins/native/goals/src/presentation.ts:66`。 |
| `goals.deliverables.{add,pin,remove}`、`goals.artifact_inputs.{add,pin,remove}` | `[]`；有变化后动态发 `view:stage` 和目标 ID | 只影响这个 Goal 的交付或固定输入。新增、确认、固定或实际移除后通知；相同链接重放、空移除及写入失败均不发。见 `plugins/native/goals/src/deliverable-actions.ts:35`、`plugins/native/goals/src/deliverable-actions.ts:122`、`plugins/native/goals/src/deliverable-actions.ts:176`、`plugins/native/goals/src/plugin.ts:149`。 |
| `goals.demo.seed` | `[]`；实际初始化后动态发 `self, home, search, mainline` | 一次初始化直接调用多个处理器，只有 `seeded` 成立才通知四个消费者，已初始化的项目不重复刷新。见 `plugins/native/goals/src/demo-seed.ts:42`、`plugins/native/goals/src/plugin.ts:241`。 |

例如，单独设置当前 Goal、提交待议提案、绑定／确认／移除普通资料只需宿主默认 `self`。Goals 使用 `services.ui.invalidate` 发实际变化；没有另造前端失效广播或 `view_changed`。

## 3. 游标如何走到使用者

| 动作或入口 | 实现、消费与保留行为 |
| --- | --- |
| `goals.relations.list`、`goals.trash.list` | 输入统一 `PageRequest`，返回 `Page<T>` 并保留 `observed_event_cursor`。SQL 从上一条的排序键继续，关系按创建时间和关系 ID，回收站按优先级降序、创建时间和 Goal ID。两者多读一条判断是否还有下一页。见 `plugins/native/goals/src/configuration-actions.ts:32`、`plugins/native/goals/src/lifecycle-actions.ts:29`、`plugins/native/goals/src/module/repository.ts:160`、`plugins/native/goals/src/module/repository.ts:174`。 |
| `goals.inputs.list`、`goals.deliverables.candidates` | SQLite 先按有效状态、可选 Goal 和 `(created_at,binding_id)` 分页，固定资料再按当前调用者权限还原，筛选后仍有空位就继续读。可固定候选只列已确认且对象主人支持固定的绑定。材料服务每次最多接收 100 份的约束仅用于分批请求。见 `plugins/native/goals/src/input-actions.ts:80`、`plugins/native/goals/src/input-actions.ts:86`、`plugins/native/goals/src/input-actions.ts:107`、`plugins/native/goals/src/module/input-bindings.ts:14`、`plugins/native/goals/src/project-database-goals.ts:120`。 |
| `goals.deliverables.list`、`goals.artifact_inputs.list` | 按 Goal 和关联类型向账本取键，按已确认优先及稳定边键分页，每页只向成果主人取本页的版本标题。HTTP 独立转发已登记版本和可固定候选的游标。收尾表单打开时分别读取两条列表直到末页，再核对表单仍属于同一目标，最后更新选择项。见 `plugins/native/goals/src/deliverable-actions.ts:159`、`plugins/native/goals/src/http/deliverables.ts:14`、`plugins/native/goals/src/browser/event-deliverables.ts:31`。 |
| `goals.list` 与目标选择器 | 公开目录原已有 `limit / after_cursor / goals / next_cursor`，Coding 正在消费此形状。本次把数据读取下推至 SQLite，按更新时间降序、相同时间按 Goal ID 的 SQLite 二进制顺序续读。原先相同时间由 JS 的 `localeCompare` 决定顺序。目录每页至多 100 个，之后可以继续读取；已有 HTTP 选择器逐页取得所有标题才返回。见 `plugins/native/goals/src/goal-event-application.ts:206`、`plugins/native/goals/src/module/repository.ts:150`、`plugins/native/goals/src/project-database-goals.ts:34`、`plugins/native/goals/src/http/deliverables.ts:47`、`plugins/native/coding/src/goals-actions.ts:19`。 |
| `goals.attach.candidates` 及挂接的位置列表 | 统一放置合同要求 `targets` 数组。Goals 读完当前绑定和目标目录的全部游标，已挂接目标排在前面。已删除「5 页 × 100」的插件截断。公共合同尚有限制，见下一节。见 `plugins/native/goals/src/attach-actions.ts:64`、`plugins/native/goals/src/attach-actions.ts:109`。 |
| `goals.search.entries` | 搜索协议原有 `cursor / limit / entries / next_cursor / collection_revision`。为保持集合修订对任一目标的新增、更新、删除均敏感，每页读取当前目标的轻量 ID、标题与修订；只对当前页构造工作状态和正文摘要。见 `plugins/native/goals/src/actions.ts:179`、`plugins/native/goals/src/module/repository.ts:141`。 |
| `goals.resume.summary` | 读完目录游标后计算进度、已完成数与目标明细。建议栏保留主人的 5 项产品语义。共享合同的明细上限列在下一节。见 `plugins/native/goals/src/actions.ts:163`、`plugins/native/goals/src/resume-summary.ts:29`。 |

`Page`、`PageRequest` 均来自 `packages/contracts/src/platform/refresh.ts:60`。插件私有文件 `plugins/native/goals/src/pagination.ts:5` 只提供动作 Schema、默认每页 50、末页判断和排序键读写，未另造公共类型。读口与接线见 `plugins/native/goals/src/contract/goals.ts:332`、`plugins/native/goals/src/contract/goal-inputs.ts:17`、`plugins/native/goals/src/module/query.ts:80`、`plugins/native/goals/src/module/index.ts:97`。

已支持续读的目标事件时间线／历史保留既有游标。`stage.read`、`collection.read`、`snapshot.read`、关系图与目标约定是完整投影，其中目录、关系、选择和正文必须来自同一读取；`states.read`、`presentation.values`、`items.next` 则按调用方所给的对象集合逐一回答。这些没有改成独立列表。`goals.tree.read` 的全列表另列为跨包未决项。

## 4. 删除和交接边界

- 删除浏览器的 4 秒轮询注册、探测 `/api/board/cursor` 的请求、页面私有 `boardCursor`、attention／place-changed 监听、窗口 resize 刷新、分屏 MutationObserver，以及为搜索结束补读设置的计时器。保留用户主动导航和写入后的本页回执。中英日一起删除 `goals.page-refresh.cursor-failed`，没有更改服务端公开的 board cursor 读口。
- 已有 Goals 测试改为观察实际目录行、已应用的 `snapshot.cursor`、正文身份、未提交草稿和写入回执。测试包含末页、重放、空移除、实际第 501 个目标；没有以扫描源码或计数替代业务断言。未录 #2634 金样；服务端模板未改，但浏览器会在原列表容器内替换内容，整页与分屏均需实操。
- **阻塞浏览器联通。** Goals 当前仍由 `plugins/native/goals/src/registration.ts:34` 的 `workbench.pageClient` 装配。X1 在 `apps/workbench/src/browser/plugin-frame/child.ts:121` 把 `onRefresh` 交给隔离帧，X1 的 `apps/workbench/src/scripts/client/editing-graph.ts:129` 构造的现役页面宿主没有这个成员。现有可选订阅在此宿主下不会接到推送。设计稿 `c-manifest-protocol-design-1205.md:219` 列有 Goals 的 `clientFactory`／B1／`recordRow` 依赖。需要统筹使现役宿主接到同一个公共刷新生命周期，或完成通用隔离画面迁移，再验证显隐、同窗分屏、外部写入、断线及取消。不应为 Goals 写宿主专用分支。
- **平台仍可能整组拒收。** `packages/contracts/src/platform/placement.ts:205`、`packages/contracts/src/platform/placement.ts:237` 把 `targets` 上限设为 500。`packages/contracts/src/platform/resume-summary.ts:64` 把 `progress.items` 上限设为 200。当前及所读 X1 的 `packages/kernel/src/action-registered-execution.ts:102` 在启用输出验证时会拒绝超限 query。插件已产出全量，统筹应经真实 ActionService 分别用 501 个候选、201 个接续目标复验。`tests/placement-attach-goals.test.ts:94` 单独验证的是处理器返回的第 501 个目标。
- **首页预览与跨包协议。** 首页保留近期 5 个目标、树摘要 12 个节点，完整目录可继续浏览；共享首页合同没有此切片的游标。若首页本身要能展开全树，须由平台统一增补。见 `plugins/native/goals/src/presentation.ts:80`、`plugins/native/goals/src/presentation.ts:112`、`packages/contracts/src/platform/presentation.ts:16`。账本 `ContextLedgerApi.query.list` 当前也只返回数组，因此每页仍会读取所选 Goal 的两类关联键，成果标题和内容仅按页读取。
- **待统一改的查询。** `goals.tree.read` 不传提案 ID 时读取全部结构提案，当前返回 `proposals`。CLI、MCP 及带 S- 编号的会话／身份用例直接读取该字段，单改 Goals 为 `items` 会破坏跨包验收。保留现状，交由统筹同批调整合同和相关调用方，重点复核 S-17／S-37。见 `plugins/native/goals/src/contract/goal-entry-actions.ts:138`、`plugins/native/goals/src/goal-tree-query.ts:32`、`tests/security-invariants-agent-run-session.test.ts:139`、`tests/management-door-identity.test.ts:47`、`tests/cli-goals-actions.test.ts:88`、`tests/proposal-entry-chain.test.ts:85`。
- **公共手册与快照。** 请在本批手册中区分这些独立列表的 `Page<T>`、既有搜索协议与全量投影，并记入非 iframe 页面的公共刷新入口。公开快照 `tooling/gates/api/plugins/native/goals/contract.txt` 已存在。请在 X1 合入并构建后运行 `pnpm api:update` 并检查 Goals 的差异，本工作树未运行生成器。

## 5. 统筹复验清单

以下 16 个已有测试文件均有本次改动，行号为各自首处改动，可直接按文件运行。

- `tests/artifact-goal-input.e2e.test.ts:41`
- `tests/contextual-pages-goals.e2e.test.ts:276`
- `tests/goal-artifact-inputs.test.ts:71`
- `tests/goal-deliverable-proposals.test.ts:7`
- `tests/goal-deliverables.test.ts:51`
- `tests/goal-event-document.e2e.test.ts:372`
- `tests/goal-pin-authority.test.ts:81`
- `tests/goals-actions.test.ts:230`
- `tests/goals-background-projections.e2e.test.ts:10`
- `tests/goals-configuration-actions.test.ts:49`
- `tests/goals-dialogs.e2e.test.ts:53`
- `tests/goals-lifecycle-actions.test.ts:59`
- `tests/goals-refresh-panes.e2e.test.ts:12`
- `tests/goals-refresh.e2e.test.ts:58`
- `tests/goals-routes.test.ts:19`
- `tests/placement-attach-goals.test.ts:8`

特别检查 `tests/goals-routes.test.ts:128` 的第 101 个目标、`tests/placement-attach-goals.test.ts:94` 的第 501 个目标、`tests/goals-configuration-actions.test.ts:70` 的关系续页、`tests/goal-deliverable-proposals.test.ts:48` 的两页版本与重放／空移除。刷新覆盖目录、两窗格、切换选中目标、读取失败恢复、编辑草稿及外部归档。信号中止后迟到响应、跨页签只重读对应 Goal、501／201 条真实输出都需要宿主集成验证。

另请运行 `tests/goals-query-actions.test.ts`、`tests/goals-query-module.test.ts`、`tests/goals-input-confirm.test.ts`、`tests/goals-tree-actions.test.ts`、`tests/goals-client-bundle.test.ts`、`tests/goals-client-request.test.ts`、`tests/goals-kanban-visibility.e2e.test.ts`、`tests/goals-page-golden.test.ts`、`tests/mcp-resume-view.test.ts`、`tests/system-search-host.test.ts`。金样缺口如需重录由统筹处理。

越过插件写入范围的旧断言有两类，请统筹随平台接线调整后复验。

- `tests/system-materials-actions.test.ts:337`、`tests/work-placement.test.ts:395` 读取 `goals.inputs.list` 旧的 `bindings` 字段；应消费 `items / next_cursor`，保留授权可见性、绑定来源和移除后的业务断言。
- `tests/feed-source-menu-refresh.e2e.test.ts:169`、`tests/workbench-frame-container.e2e.test.ts:49`、`tests/idle-request-budget.e2e.test.ts:25` 使用已删除的私有 `boardCursor` 同步；可观察实际已应用的目录项、目标正文或 `snapshot.cursor`。其中请求预算应按新的可见视图刷新来源核对，保留原性能断言意图。

静态自查使用 Node `v24.15.0`。`git diff --check` 通过，49 个修改或新增的 TypeScript 文件通过仅语法解析，三份译文 JSON 可解析，287 个相对源码引用都能找到文件。仓库内 53 个改动文件均属于 Goals 插件或上述 16 个已有测试文件。按分工，类型检查、构建、单元与浏览器测试、API 快照生成、评审、提交和推送均由统筹执行。
