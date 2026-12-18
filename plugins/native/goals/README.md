# 目标用例与原生界面

Goals 是普通的内置项目插件（新项目不默认安装、可按需添加与移除，移除后数据保留、重新添加恢复），是 Goal 的产品 owner；Goal 事实本身由本包的 `src/module/` 保存（见 [SSOT-MATRIX](../../../docs/SSOT-MATRIX.md)），本插件在它之上组合。它把 Goal 的当前约定、工作事件历史、关系图与结构提案组合成可操作的工作流，提供目标目录、时间线、树结构和历史正文界面；项目指导、可信决定、要求与认可均已归平台能力，Goals 仅作消费方；其他插件经它公开的动作读取，不碰它的存储。

包名：`@molis-ai/molis-work-plugin-goals`。工作区内部包，通过仓库构建和 Host 装配使用。

历史迁移目标：`goal-reorg-f2`、`goal-f826dfb8-bf63-4e98-b6b7-57f6b4b7c3b8`、`goal-reorg-gw1`、`goal-reorg-gw2`、`goal-reorg-gw3`、`goal-reorg-gw4`、`goal-reorg-gw5`、`goal-reorg-ex3`、`goal-reorg-ex4`（gw1–gw3、ex3 随 Goal 与 Governance 两个模块并入本包，S9-3）。当前完整迁移范围以 `specs/action-architecture/spec.md` 为准。

## 一次典型调用

Host 注入各 Module 的公开端口，Goals 用 `createGoalsApplication` 在包内组装自己的应用（内部类不从 `index.ts` 导出）。其中 `goalEvents` 连接创建、普通笔记、类型与要求、上报、决定、收尾和明确继续；`goalQueries` 提供项目指导和历史读取。提案的提交与决定写完后各自结算对应 Goal 的决定提醒（Inbox 只读这条引用）；项目打开时 `projectOpened` 补对一次，页面请求与 Inbox 列表不再对账。HTTP handler 与 UI contribution 将同一当前事实交给各 App，目录和正文无需重建旧 Claim/Run 动作状态。

项目 Runtime 的首页概况和呈现字段经同一 Goals 读窗读取原记录及事件状态；仅真实验收待决显示为等你验收。舞台沿同次集合读窗收集当前目标的呈现状态，树用 SDK 的 `chip` 显示同一标题和状态；归档和回收保留原历史展示。原树状态列、选择、折叠、拖动与关系保留。开始入口选择原画布的创建表单，提交仍走原 Goals 创建动作。

列表、画布、看板和归档、回收站页打开一个目标，都是同一张占满插件页的详情（91B-2）：880px 一栏，标题、状态、建立日期和「记一笔」在页头，「···」（记录模板、打开工作框、归档、移入回收站）在详情栏右上；「属于」和「子目标」在同一页换成那个目标。返回键写明回到哪里（列表、画布、看板、归档、回收站，从目录、首页、搜索等别处来时写 Goals），返回后视图和滚动位置不变，键盘焦点落在最后看的那个目标上，按 Tab 继续浏览。列表始终是整页列表，不在详情旁留窄列。画布保留当前缩放，平移时让键盘焦点避开顶部视图切换栏和底部缩放栏。工具条和列表在 1152px 的同一根轴上，画布和看板铺满窗格。

## 从哪里读代码

页面在项目内声明当前、归档、回收站的列表和单目标共六条地址。从工作台目录、首页或搜索打开目标进它的详情（单独标签里返回键回到 Goals 页）；工作框从详情的「···」、画布上双击节点或节点上的「打开工作框」进入。从归档或回收站页的目录选择当前目标时，沿目标自己的地址打开。历史列表里的记录仍在原集合中阅读。宿主依据 `goals.stage.read` 返回的 `presentation` 设置标题、是否打开舞台及地址栏目标。工作台根据 `presentation.collection` 把当前、归档或回收站的集合标识写入 `data-board-view`，找不到记录时返回 `route_error`。页面首次打开用 `host.view.initial`，后续用 `host.view.readData({ input, signal })` 重读同一动作。当前列表保留活动目标的选中状态，点开或恢复工作区时才读正文、历史和关联成果。切回列表、看板或画框时取消尚未完成的正文读取。迟到的正文和错误都不会改动新视图。双击目标或打开历史关联时按目标 ID 导航，标题超过标签长度上限时省略可选标签名，页面保留完整原文。指定目标的深链、归档和回收站仍随首屏读取所选正文。地址只提供 `collection` 和 `goal_id`，`view`、`projection` 和 `route_kind` 只用于舞台重读。项目身份、授权、可创建类型和成果版本均由宿主提供。目标决定和提案决定携带原审阅版本，提交时仍由受保护的决定入口复核。

`route_kind` 可选 `refresh`、`document`、`momentum`。`projection: "collection"` 在刷新列表和创建选项时跳过所选目标的正文。Goals 页面经 `host.onRefresh` 接收刷新。目录失效时重读集合，指定 Goal 的交付物或成果输入发生变化时只重读显示该 Goal 的正文。完整刷新保留选中目标和未提交的表单，取消的读取会在更新画面前退出。舞台和导航接收变更推送，并在重新可见时刷新，首页、搜索和主线在可见时重读本插件提供的本地数据。页面暂时用不上的变更（正文不可见、菜单或表单正在使用、读取失败）会记下，等关闭菜单、离开表单、窗格或窗口重新显示时补读一次，不靠定时器。

`goals.relations.list`、`goals.trash.list`、`goals.inputs.list`、`goals.deliverables.list`、`goals.deliverables.candidates` 和 `goals.artifact_inputs.list` 接受 `cursor`、`page_size`，返回 `items` 和 `next_cursor`。省略游标从第一页读起，返回 null 表示读完。关系和回收站还返回当前记录游标 `observed_event_cursor`。收尾表单分别读完交付物和可固定的资料，固定资料的来源按读取者当前权限还原。

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/goal-event-application.ts](src/goal-event-application.ts) | 当前事件工作流与紧凑状态回执 |
| [src/goal-query-application.ts](src/goal-query-application.ts) | 目标读取 |
| [src/goal-tree-decision.ts](src/goal-tree-decision.ts) | 目标树确认 |
| [src/document-collection.ts](src/document-collection.ts) | 文档列表投影 |
| [src/page/index.ts](src/page/index.ts) | 插件内部组合目录、树、看板、动量、正文、历史、关系、状态、规则、提案及弹窗。子路径 `./page` 只提供浏览器绘制工具。 |
| [src/browser/workbench.ts](src/browser/workbench.ts) | 在 `host.root` 写入首屏，按请求更新集合、正文或动量。 |
| [src/stage-action.ts](src/stage-action.ts) | 在同一数据窗口内读取集合、所选目标、状态和审阅版本。 |
| [src/http/index.ts](src/http/index.ts) | 页面操作的路由处理 `goalsRoutes`：[src/manifest.ts](src/manifest.ts) 的 `routes` 每声明一条，这里一个处理（PG094-09）；页面经插件前缀 `/api/plugins/<plugin_uuid>/<路径>` 调它们，Runtime 分发核对安装授权（S-15），宿主不再有旧地址 `/api/<路径>` 的改写 |

可对照现有调用方 [src/plugin.ts](src/plugin.ts) 阅读装配方式。

完成卡的「去 Goals 确认」定位到本次提案；列表中的待确认区也包含未关联现存 Goal 的提案。采用或退回仍由原受保护决定入口处理，刷新后已决定提案离开待确认区，原 Goal 详情入口继续可用（context-program W4-2-13）。

## 接入与边界

窄窗中，创建、筛选、切换视图、规则和帮助共用一行。工具条按隔离框的可用宽度居中，保留创建按钮的文字和右侧按钮的点击范围。

`goalsActions` 的项目动作由 Manifest 声明并在项目动作服务中注册（调用方从动作目录读取当前版本、受众和权限，本人通过平台的受保护入口审批）；没有 Home 动作（原 `personalPlanningActions` 两个已随方法库删除）：

- 本地管理：`goals.board.initialize`（输入只有 `idempotency_key`，项目的名字是项目目录的，Goals 的看板不再记它，S8），只接受可信 management 用户上下文。第 44B 批起没有管理入口调它（插件不再声明管理动作，CLI 与管理 MCP 只有平台的审阅操作）；看板在项目首次打开时由 Goals 自己建。原初始化回执与禁止覆盖保持。V3 导入已删（2026-10-04，用户决定不留旧数据入口）。
- 目录、创建、便笺：`goals.list`、`goals.create`、`goals.note`。
- 对象上下文、搜索与片段：`goals.subject.read`（目标上下文，供调用者明确引用）、`goals.search.entries`（系统搜索条目）、`goals.fragment.offers`（按选中的片段准备本插件真实动作的参数，不执行）。选区上的「记录进展」和「拆成步骤」共用这次只读查询。运行拆分卡片时，`goals.fragment.split` 才调用一次模型；步骤先进入结构提案，本人确认后才创建目标。只使用登记的可编辑指令 `goals.fragment.split`，跟随当前回复语言。选中的各段原文通过 `PromptCall.materials` 传入，来源标为 `selection`。运行时为材料加围栏，并在同一次调用下登记资料规则。若模型回答不符合 schema，卡片显示完整原文，不创建提案。这三项与 `goals.list`、`goals.note` 同样向已安装插件开放。
- 资料与成果输入：`goals.inputs.bind`、`goals.inputs.release`、`goals.inputs.list` 把文档、演示稿、问卷、数据表、Shelf 材料等记为目标的绑定资料，不复制、不移动原对象；`goals.inputs.confirm` 由拥有来源的插件（目前是 Feed 的「升格为 Goal」）调用，让 Goals 记下：这条来源按确认时内容的摘要，是这个目标的输入（重复确认返回原记录，写的是 Goals 自己的回执，记在调用者的身份下）。它是普通的 Goals 命令（权限 `goals:write`，受众 user、agent、workflow、mcp，声明 `authorship: "session"`），可单独授权、被 MCP 与内置 Agent 直接调用；只有用户（本人）调用时记为已确认，助理、Agent、工作流和外部工具调用只记为待确认（`proposed`）。本人直接调用 Feed 的升格、Feed 经动作目录转来的调用（S-43）也算本人：Goals 只看 Host 在委托调用上设的 `delegated_by`、`delegated_audience`，不看输入；场景运行、两跳委托和 Feed 自己的定时调用不算（`personAsked`，`goals.create` 的创建渠道同样只许本人指定），与成果库的条目一样；待确认的输入由本人在 Goals 里认可（`goals.inputs.accept`，受众只有 user，`proposed` 记为 `confirmed`）或用 `goals.inputs.release` 移除（它也能停用来源材料的输入；已确认的来源输入只有用户能移除，其他调用者只能撤回待确认的提议），Goal 的输入列表写「待确认／已确认」并给「认可这条输入」「移除」两个按钮（页面经 `POST /api/plugins/<plugin_uuid>/goals/{id}/inputs`）；本人对一条还在待确认的来源再调 `goals.inputs.confirm` 会被拒绝（`goals.input_proposed`），要先认可；Goals 不核对来源是否存在，也不核对摘要真伪，只收严格形状的输入：摘要必须是 `sha256:` 加 64 位小写十六进制，理由 1–300 字，名称与来源标识各 1–200 字，来源种类目前只有 `feed_item`；`goals.deliverables.add`、`.remove`、`.list`、`.pin`、`.candidates` 与 `goals.artifact_inputs.add`、`.remove`、`.list`、`.pin` 把成果库里的一版记为目标的交付物或输入，或固定资料当前内容，再记入所属插件返回的版本。助理、Coding、工作流或 MCP 调用时只记为提议（可附理由），等用户确认；本人可以移除已确认的关联或拒绝提议，其他调用者只能撤回待确认的提议。移除关联保留成果本身。
- 结构提案使用 `goals.tree.submit`、`goals.tree.read`、`goals.tree.check`、`goals.tree.review` 和 `goals.tree.decide`。提交只保存提案，检查保存检查结果并回滚预检变更。平台先读取提案当前是否可审批，再将本人确认的选择交给 Goals 执行。已决定的提案保持可读。
- 目标生命周期：`goals.active.set`、`goals.archive.set`、`goals.trash.set`、`goals.trash.list`。当前目标不启动工作；任何状态的目标都可归档；移入回收站在页面上先说明影响，可附原因（选填）；从回收站恢复即时生效，宿主提示里可撤销（UXP-09）；保留阻塞、完整历史及关系恢复结果。
- MCP 可按授权调用 `goals.relations.list` 和 `goals.policy.resolve` 查询关系列表和生效规则。本人可用 `goals.relations.add` 和 `goals.relations.deactivate` 建立或解除关系，模型走结构提案。
- 项目长期说明不归 Goals：第 44 批移到平台（`projects.guidance.*`，`modules/projects`），没装 Goals 的项目照常有。
- 工作记录与状态写入：`goals.events.configure`、`goals.events.report`、`goals.progress.record`、`goals.concerns.apply`、`goals.decisions.request`、`goals.decisions.cite`、`goals.agreement.set`、`goals.closure.submit`、`goals.work.resume`。
- 同一台设备上，两个窗口先后登记事件类型或绑定要求，两次有效改动都按提交顺序保存。Goals 在写事务内分配配置版本，报告记录当时的配置版本。两台设备各自改动后再同步时，由个人空间同步处理副本冲突（C-12）。
- 项目规划：`goals.planning.impact`、`goals.planning.graph.check`。只剩关系图检查与影响分析；规划方法是技能目录里的技能，不归 Goals（第 41 批）。
- 完整资料（`goals.snapshot.read`、`goals.contract.read` 与下面的 `goals.collection.read` 的看板不带 `title`，S8）：`goals.snapshot.read` 返回项目快照（目标、关系与目标树提案），`goals.contract.read` 返回单个目标的约定、上级约定覆盖、关系、生效规则与目标树提案。CLI/typed 快照均调用共同动作；网页 Session 交接同时读取授权约定与当前状态，失败不创建交接包。
- 完整集合由 `goals.collection.read` 返回，包含当前、归档与回收站的目标、历史、覆盖和输入与规则绑定。舞台读取复用同一集合投影。
- `goals.document.read` 组合当前状态、原始说明、混合历史首屏、关系、关注项与继续方式。舞台和 MCP 使用同一正文投影，归档和回收站保留历史。
- 当前状态与目录项：`goals.state.read`、`goals.directory.read`。
- 进展保存回执：`goals.progress.receipt`，按可信调用者、目标和原幂等键读取；不存在时返回 null，不接受指定其他作者。
- 用户决定：`goals.decisions.record` 由平台按原审查引用执行。项目库在同一事务写入平台决定、Goals 事件和业务结果。
- 事件原文与索引：`goals.events.list`（正序）、`goals.events.latest`（倒序）、`goals.events.read`、`goals.timeline.list`（紧凑索引），分页使用数字事件游标。
- `goals.history.list` 合并事件与 Journal 记录，按返回的字符串游标翻页。`goals.history.read` 返回索引、原事件或可展示的日志字段、相关要求原文、被回应记录的作者类型和对应运行时的显示名称。浏览器按当前语言绘制和转义正文，历史条目不存在时返回 null。

查询需要 `goals:read`，普通工作写入需要 `goals:write`；MCP 客户端须显式授权精确动作。输入不接受 project、actor 或权限，Host 从项目与调用上下文绑定。有幂等合同的写入沿用原事务及 idempotency key，各入口读写同一记录；记录便笺不代表完成目标或作出用户决定。输出合同包含完整类型定义、报告原文和历史状态字段。

对应 typed Capability、Coding 目标目录/状态/进展、项目恢复目录与焦点查询、Web 创建/便笺/工作操作/状态/事件/历史已经转调统一动作（桌面胶囊与 `goals.capsule.menu.read` 已于第 44 批删除）。MCP 只经动作工具（`molis_work_v1_action_goals.<动作>`）调用 Goals，逐客户端授权、由常驻 Host 执行；旧的 30 个兼容名称已删除（#269），不再有通过名称指定数据库或自填作者的入口。Runtime 的写入保留可信 Runtime Session 作者及原幂等域，其他调用保留客户端作者；权限始终按客户端与项目判断。可信调用者未记录 actor kind 时保持未知分类，不补写成用户身份。

Coding 的进展回执查询也转入统一动作，保留原保存回执和重启恢复行为。进展附带的成果来源是提交者的引用，不表示系统已验证成果内容，也不构成用户授权。

用户决定的 Web、CLI 和管理 MCP 共用平台的审查引用。管理 MCP 通过 `molis_work_v1_review_request` 读取原请求，由本人选定后用 `molis_work_v1_review_decide` 提交。Host 固定本人、项目、动作、待审批版本、选择和操作出处。Goals 保留事件及物化效果。

管理入口（CLI、管理 MCP）只走平台的审阅操作，本人决定由 Host 固定记本机这个人（`LOCAL_PERSON_ACTOR_ID`、`user`），身份不从输入读。结构提案的提交、检查、决定和用户决定带身份字段会以 `actions.input_invalid` 拒绝；提交另拒 `submitted_session_id`，结构决定另拒 `audit_actor_id`、`runtime_actor_id`。CLI 先核项目，管理 MCP 保留原数据库/项目绑定和参数选择顺序。首次引导经平台的 Web 入口（`bindWebEntryActions`）调登记为工作项创建的插件动作（现为 `goals.create`，创建渠道 `onboarding`）。项目长期说明（项目指导）第 44 批已归平台：Run、助理轮次与外部入口读它走平台动作 `projects.guidance.read`（钉死平台提供方，只授 `projects:guidance-read`），Goals 不再提供或读取它。

W3-07 PR-5 删除了余下十个 Goals typed 桥及注册/出口：初始化、快照、创建意图、用户决定、结构提案提交/读取/检查/决定、项目说明读取和设当前目标。旧 v1 引用由公开 Host/SDK 拒绝为 `actions.dependency_missing`，调用方自造描述符或去掉 `host_only` 不能恢复；`tests/goal-management-identity.test.ts` 走真实 Host/SDK 验十四个 literal 都被拒绝（原 `checkNoGoalTypedAdapters` 形状扫描已按用户 12-01 决定 ① 删除，由拒绝用例与平台不 import 插件的通用门禁兜底）。现行管理动作的身份、证据、幂等和重启由 `tests/management-door-identity.test.ts`、`tests/proposal-entry-chain.test.ts` 走实际 CLI/MCP 验。PR-8 已删除 Coding 的另外四个 typed 协议与注册。Coding 按动作 id 与版本调用这些动作（`plugins/native/coding/src/goals-actions.ts`，PG-111 起不再与 Goals 共用合同）；约定、状态、进展与回执要求当前宿主运行的内置实例，撤资格、停用或重启前的旧对象均不能继续调用。`tests/typed-registry-inventory.test.ts` 核实际 Host 剩余注册和动作目录。

动作输入的调用者与项目由 Host 绑定。结构提交的 Runtime 会话来自实际调用，结构检查的领域输入 `GoalTreeProposalCheckInput` 由动作处理器补作者。管理决定的范围和版本见 [平台审查合同](../../../specs/agent-approval/spec.md#review-contract)。`BoardSnapshot`、`GoalContractView` 保留事实 owner 的记录形状。初始化输出 `InitializeBoardOutput` 归 `src/library-actions.ts`。用原操作编号重试时读取同一人的原决定回执。Runtime 动作保留自己的 Session 作者。

Goals 消费统一授权管理页的项目审批规则。「完成前必须你点头」要求当前轮次和约定下的 `complete` 授权。否则收尾回执会写 `goals.event_closure.human_approval_required`。要求认可单独对应所选要求和依据。重新打开或继续工作会开始新的完成批准周期。

文档页完整集合和所选正文已共用动作；Host 仅组合已授权资料。初始化管理入口也已转入动作；与其他插件的剩余消费和系统生命周期仍待全量审计。MCP 连接恢复摘要已使用当前客户端的精确动作授权与常驻服务；typed 恢复和 MCP 共用原目录/焦点组合，缺权限或服务不可用时返回缺失内容原因，连接状态保持真实。同步事务和历史合并内部继续使用原业务 owner。

请求或引用决定不等于作出用户决定。普通动作不接受 actor/authority 等身份授权字段；项目规划保存/采用的 user_confirmed 只保留原业务确认前提，不产生用户决定权；用户验收、放宽约定和接受风险仍执行原领域校验。标准公共动作拒绝未授权调用，管理模式也不能自填用户作者。

项目规划的方法详情/编辑、规划页与设置规划页已随第 41 批删除；项目库升级段与 Home 库删除见下文。

生命周期的 Web API、CLI 当前目标与回收站组合动作已转入动作。删除/恢复固定操作方向，拒绝输入 trashed 覆盖；work_state 从本次原回执生成，后续排队写入不会改写它。`goals.active.set` 只收 goal_id、reason、idempotency_key，身份和项目由已授权连接绑定；删除与恢复共享同一授权；原领域数据和回执保留。

Goals 的原动作处理目标树的提交、查询、检查和决定，保留幂等、事务、基线冲突及修订语义。新输入只允许 goal/create、relation/create|deactivate。part_of 为子目标到父目标，depends_on 为消费目标到前置目标。修订条目须使用新的稳定 item_id，修订后的提案仍需审批。原提案的业务 schema 由插件维护。

结构与事件决定由平台通用入口记录。Web、CLI `review-request`／`review-decide` 和管理 MCP `molis_work_v1_review_request`／`molis_work_v1_review_decide` 使用同一已阅请求、选择和重放键，原动作在实际提交时核对一次许可。本人、项目与原操作出处由 Host 提供。Goals 继续拥有提案条目、事件、逐项结果和物化效果。升级前的决定保留原出处供追溯。

动作提交的 submitted_session_id 从可信 ActionCallContext.runtime_session_id 注入，经常驻网关保持，插件 Agent 的一轮取宿主在启动时核过归属的那条会话（审计作者 `agent:<runtime_id>:<会话>`，幂等按会话分开）；管理入口背后没有 Runtime 会话，提案记 `submitted_session_id: null`。业务输入不能覆盖它。原始用户身份和整组提示由 user_action 提供，审计 Runtime 身份不能替代用户。

项目规则的创建、撤回和历史查询由统一授权管理页调用 `project.approvals.rules.read` 和 `project.approvals.rules.change`。Goals 的详情读取适用规则，显示生效结论和授权管理页入口。

第 41 批（2026-11-14）起 Goals 没有方法库，也没有 Home 那一半：方法目录、读取、保存、个人方法和事件配置里的「采用」都已删除，`planning` 只剩关系图检查（`goals.planning.graph.check`）与影响分析（`goals.planning.impact`）。Goals 私有库保持现行 Clean v1 基线（不含 `planning_method_packs` 表与 `adopted_planning_json` 列），不再有 Home 库 `goals/goals.db`。

## 开发要求

看板可见性修复沿用 [界面体验规范](../../../specs/visual-ui-experience/spec.md)：隐藏时刷新不把零宽度当成手机布局，宽板显示前展开所有列；窄板由人折叠的列在隐藏刷新和再次显示后保持折叠。布局仍取看板所在容器的宽度，不改断点、滚轮方向或 Goal 事实。范围为 `src/browser/momentum.ts`；真实浏览器验证原样回归 `tests/attention-journey.e2e.test.ts` 的列内滚动。

固定输入和交付物的动作等待 owner，因此声明并发调度；委托保留原调用的授权、取消和生命周期，owner 返回后再次检查原 beforeEffect、同步授权和 Goal 是否归档/移入回收站，再写 Ledger 关联。owner 已提交的成果保留。收尾表单遇到固定回执未知时先核对清单，同一意图不自动再次固定；已有版本可沿 reference 关联。再次明确要求固定时，由资料所属插件核对当前内容，可能返回匹配的固定版本。

`goals.deliverables.pin`、`goals.artifact_inputs.pin` 声明 `delegation: "confirmation-only"`：对象 owner 固定当前内容时可能读取它自己的动态关联，外层输入不能固定这个目标，因此不能以完整参数匹配获得可复用自动委托。人工确认后的调用、原授权和业务检查保留。声明提取证据见 `tests/security-invariants-pages-delegation.test.ts`；实际自动委托消费由 agent-host 接线。

问题的解决/推翻提交后续事件 `supporting_event_ids` 或已有可信用户决定，拒绝时保留输入。Goal 规则只展示现行项目默认和事件记录中的完成要求。要求修改沿事件表单，项目默认沿统一授权管理页。

页面运行在标准不透明 `srcdoc` 帧。入口 [src/browser/factory.ts](src/browser/factory.ts) 经 `tsconfig.browser.json` 检查，用 esbuild 生成浏览器 ESM `dist/client.mjs`，由 `workbench.clientFactory` 登记模块 URL。主区和导航共用一份页面声明，局部组件由插件直接组合。样式按需加载，沿用 `artifact-embed`、`document-dialogs`、`focus-sections`、`tree-document`。框内引用通过 `host.frameAssets.readBlock` 读取有权限的记录或成果版本，再由 SDK 绘制。业务操作使用 `molisWorkRequest` 和 `UiPluginClientHost`，页面文字归本插件词典。[单测构建脚本](scripts/build-test-pieces.mjs) 另为独立挂载的交互组件生成测试包。

- 负责：Goals 的导航、界面、按需样式（`goals.css`）、命令与组合，以及 Goals 与 Governance 的分区独立库表声明（Manifest 的 `databases.partition`、`src/project-database.ts`）。`src/module/` 拥有 Goal 约定、工作事件历史、关注项、关系图、规则生效计算、生命周期、关系图检查与影响分析。`src/governance/` 拥有 Goal Tree 结构提案和物化结果。
- 不负责：平台拥有项目指导（`modules/projects`）、审批规则与可信决定记录（`horizontal/permissions`）、要求与认可（`modules/acceptance`）。Goals 不带终端：推进一个 Goal 的说明在 `goals.subject.read` 的正文里（决定 77）。拆解与规划方法归自带技能包（`plugins/content/planning-methods`），由助理选用。Goals 支持跨模块来源引用。Artifact、Project 与 Session 的事实归各自主人。Goals 的项目表读写登记见 `tooling/gates/table-owners.json`。
- 公开入口：`@molis-ai/molis-work-plugin-goals`。Goal、事件、状态、动作和治理协作的类型与 schema 在 `@molis-ai/molis-work-plugin-goals/contract`，平台合同在 `@molis-ai/molis-work-contracts/platform/plugin`。CLI、MCP、Coding、Feed 按动作 id 与版本调用，按需就地声明字段。宿主与工作台沿现有依赖边界取类型。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。方向：只依赖合同、SDK 与声明过的 Service/UI 包；不导入 Module 实现包，也不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1、2 节）。
- 不变量：
  - 状态变化只经 `src/module/` 的公开入口，页面不另算完成。
  - 要求与认可归平台：Goal 的要求挂在平台的认可上（`acceptance.requirements.set`，对象 `{ provider_id: "<Goals 的 plugin_uuid>", subject: { kind: "goal", id } }`），交付、核对报告与逐项认可都在平台的要求栏里做；验收证据不分档，平台如实记录并展示报告方、执行检查与客观结果，由本人经受保护入口决定（`S-acceptance-person-decides`）。Goals 只记它挂了哪几条、出处和绑定的事件类型（`goal_requirement_links`），`goals.events.report` 不再带判断。建 Goal 时挂的要求在写入提交之后才送平台（`src/plugin-acceptance.ts`），失败时页面列出「要求未挂上」；命令在写窗口之前以 Goals 自己的授权读平台的认可，读到的交给处理器作第三个参数，依据要求的命令没读到就拒绝（`goals.event_requirement.unread`）。完成要所有要求都满足，收尾记下它依据的交付轮次（`acceptance_round`）；之后要求有变不自动重开，页面显示「完成之后要求有变」。
  - CLI 与管理 MCP 使用同一 owner 动作；有幂等合同的写入沿用原事务与幂等键。
  - 移入回收站由本人在页面上确认，恢复即时生效并可撤销；`goals.trash.set` 可恢复，因此声明为写而不是不可撤销，并且不进生成插件。
  - MCP 只经动作工具（逐客户端授权、常驻 Host）调用 Goals，不能指定数据库或自填作者、创建渠道。
  - Goals 管理业务只走注册动作，没有 typed 管理写入桥；输入类型不含 `actor_id`、`actor_kind` 或决定 authority，结构提交不含 `submitted_session_id`，结构决定不含 `runtime_actor_id`。真实 CLI/MCP 由 Host 私有管理工厂固定本人和出处；通用入口固定选项与当前原提供方。`tests/management-door-identity.test.ts` 核公开入口和动作输入类型，`tests/goal-management-identity.test.ts` 核十四个旧 v1 引用即使伪造描述符也拒绝，AST 门禁不许恢复 typed 定义/注册/导出/消费者。Coding 在自己的 `goals-actions.ts` 里按动作 id 与版本就地声明（`GOALS_ACTIONS`，不 import Goals 合同）；四项受限读写核当前内置实例资格，身份仍取原调用上下文，其余测试用现行动作验证业务。
  - Feed 升格为 Goal 经 `goals.directory.read`、`goals.create`、`goals.inputs.confirm` 写 Goals（升格动作用 `required_actions` 声明了这三项，授权设置要一起授权），Feed 不写 Goals 的表；Goals 不在项目里时升格不可用，Feed 的入口也不再出现。
  - `src/module/`（原 `modules/goals`）的不变量：
    - Repository 只由包内装配；公开 Module、查询服务和只读装配不提供 `repository` 成员，调用方通过命令、查询、事件及生命周期服务工作。
    - `events` 是当前工作状态与完成效果的唯一写入者。
    - 从回收站恢复沿同一关系图校验，在原事务内逐边恢复；冲突或事件写入失败整体回滚。另一端仍在回收站的关系保持 pending，改正图后原请求可重试。定向回归：`tests/goals-lifecycle-actions.test.ts`。
    - 实质承诺变化须引用对具体变化的有效授权，不能靠改类型绑定或自填操作者绕过；版本缺失或过期在副作用前拒绝。
    - 完成只经显式收尾：普通支持不自动完成，无关笔记不重开已完成的 Goal。
    - 本人从可信入口（`audience` 为 user 的本人调用）点「完成」即生效：未满足的项目随完成作为提示记在收尾回执和历史里，只有两类仍不成立——本人此前对这次完成的明确拒绝（当前有效决定拒绝 `complete`），和下一条的项目规则「完成前必须你点头」。Agent 和其他自动调用方的完成照旧：有任何未满足项都只记「完成报告但未生效」。收尾、继续与处理 Concern 的理由选填；收尾的两个版本号可省，省略时以当前版本为准（后写为准），给了而过期仍拒绝。建立、解除关系与结构提案的逐项决定理由也选填（BP goals）。
    - 项目规则「完成前必须你点头」进入完成检查：打开时，完成前要有这一轮、这份约定的可信用户结论（点头）；点「完成」的人是用户，本身不算，管理入口把收尾记成本机这个人也不算。点头有两种：某条要求上已接受且仍然成立的结论，和针对 `complete` 的最近一条决定（要是授权）。两种按同一个办法判断，看写下结论的那份决定：它是在这一轮工作里做出的（Goal 被继续或重新打开之后，更早的授权和接受都不再放行），并且它记下的整份约定的承诺（授权 `complete` 和接受要求的决定都记整份：结果说明、每条要求的原文、是否需要用户验收、绑定的事件类型）和现在的约定逐字相同（有一处变了就不放行，不论谁改；改了又改回，逐字相同就又放行）。要求上的结论是否还在，仍是要求自己的规则：要求被改写、退休、结果说明被改写（每条要求的结论都过期）、结论之后被拒绝，结论就没了，改回原文也不恢复。授权按决定的效果判断，不按范围里写的动作：范围里写了 `complete`、效果只有接受要求的决定是接受，不是授权。被别的原因挡住的收尾和成立的收尾都不会用掉点头，同一轮同一份约定里可以再收尾。带「需要用户验收」的要求本身不受影响（结论还成立就算已验收），项目规则另外要点头，授权不能代替那条要求自己的验收。`tests/goal-events-state.test.ts` 守着这条，管理入口那一面在 `tests/goal-management-identity.test.ts`（`specs/archive/goal-closure-identity`）。
    - 关系图合法性、授权与事务在正式入口检查，页面和 MCP 只呈现结果。
    - 结果合同只认现行取值；开发前阶段直接改 v1 基线与所有消费者，不做旧数据迁移、读取不兜底历史取值。
    - 库里存的项目 JSON（`policy_json`、`in_scope_json`、`pack_json`、`source_refs_json`、`baseline_versions_json`、`scope_json` 等）读不出来时抛 `goals.storage.record_unreadable`（`internal`），不按空值处理；SQL NULL 仍用备用值。解码只经 `src/stored-json.ts` 的 `storedJson(row, 表, 列, 备用值)`：读它的语句都投影 `rowid AS stored_row`（漏了第一次读就报错），错误详情正好是 `{ storage: { table, column, row_ref } }`（`row_ref` 是这一行的 rowid，十进制字符串，只在当前这份库里有效，重建后会变），不带存的原文、解析器的报错、业务键（各种 id）和路径（BL-821，用户 2026-11-09 定）。
  - `src/governance/`（原 `modules/governance-collaboration`）的不变量：
    - 本包直接声明并抛出共同 `ActionError`；装配不注入错误工厂，现行用户来源拒绝与聚合输入详情由本包保留。
    - 记录谁在什么来源下批准了哪一项变化，不替 Goals 计算完成。
    - Runtime 不能用自填的 `actor_kind=user`、`user_confirmed` 或对话摘要作为授权；不同范围的授权不能互相复用。
    - 跨 owner 写入走实际的决定事务，UI 与 MCP 不另写批准或完成规则。
    - 历史 self-verifier 不能展示为用户验收，旧决定不能变成当前任意变更的授权。
- 改动后必跑：`node scripts/run-tests.mjs tests/goals-actions.test.ts tests/goals-workbench-registration.test.ts tests/goals-command-actions.test.ts tests/goals-library-actions.test.ts tests/goal-event-create-flow.test.ts tests/goals-tree-actions.test.ts tests/goal-progress-plugin-identity.test.ts tests/goal-management-identity.test.ts tests/proposal-entry-chain.test.ts tests/management-door-identity.test.ts tests/goals-input-confirm.test.ts tests/goal-artifact-inputs.test.ts tests/feed-goal-promotion.test.ts tests/goals-command-module.test.ts tests/goal-events.test.ts tests/goal-events-state.test.ts tests/goals-query-facts.test.ts tests/goals-stored-json.test.ts tests/governance-collaboration-module.test.ts tests/governance-provenance.test.ts tests/security-invariants-plugin-installations.test.ts`

- 改页面绘制（`src/page/`，T-116）必跑：`node scripts/run-tests.mjs tests/goals-page-golden.test.ts tests/goals-declared-stage.test.ts tests/goals-stage.e2e.test.ts tests/goals-frame-blocks.test.ts tests/goals-document-routes.test.ts tests/goals-context-ui.test.ts tests/goals-dialogs-ui.test.ts tests/goals-document-ui.test.ts tests/goals-kanban-ui.test.ts tests/goals-momentum-ui.test.ts tests/goals-policy-ui.test.ts tests/goals-relation-ui.test.ts tests/goals-status-ui.test.ts tests/goals-tree-ui.test.ts tests/status-ring.test.ts tests/workbench-ui-platform.test.ts tests/package-boundary-must-contain.test.mjs tests/workbench-registration-boundaries.test.mjs`。`goals-page-golden` 使用构建后的实际浏览器入口核对中英文首屏及局部更新，并验证日文创建对话框。`goals-stage.e2e` 通过公共测试套件及独立浏览器验证创建、键盘关闭弹窗、深链、刷新、看板、历史详情与画框中的固定成果版本。涉及共享代码时先完成工程构建。
- 相关手册：[docs/modules/goals.md](../../../docs/modules/goals.md)、[docs/modules/governance-collaboration.md](../../../docs/modules/governance-collaboration.md)、[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)、[PRODUCT.md](../../../PRODUCT.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

共享的五个 Goals 插件动作合同与schema在 `plugins/native/goals/src/contract/goal-actions.ts`，由 Goals 自己的动作注册引用（`src/actions.ts`、`src/event-command-actions.ts`）；Coding、CLI、MCP 不 import 它，按动作 id 与版本调用、用到的字段就地声明（Coding 在 `plugins/native/coding/src/goals-actions.ts`；MCP 的描述与字段从宿主自带的 Goals 定义读，与登记进动作目录的是同一份，提供方按 BL-501 固定，不查运行时目录）。contract/state/progress/receipt的plugin受众要求Host实际登记且仍有效的内置caller，项目、操作者与安装都须一致；输入不提供资格。list与note保留原plugin边界。四个Goals context/progress typed协议已移除，Host与SDK均答不可用，不通过伪造描述符恢复。

规划检查/影响与树检查/决定的输出携带现行 goals.planning.* issue，四个动作版本为1；其他动作版本保持。review_action指向goals.planning.impact，固定旧版本的调用方需重新发现/授予当前动作。当前错误码按goals.<原前缀>.<原因>，缺Goal为goals.not_found；业务事件goal.trashed/goal.archived等保持。

## Attachment and resume reads

Attachment candidates include every live, unarchived goal. Already attached goals sort first with stable IDs within each group. Resume progress pages the directory by goal ID. The focus and counts describe the complete directory on each read.
