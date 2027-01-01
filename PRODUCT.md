# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

主要用户是在本机用 Molis Work 处理日常工作的个人开发者、产品负责人和小团队：用项目插件推进目标、会话、信息流和代码，用个人插件管日程、笔记、待办、文档与知识，并与 Codex、Claude Code、Cursor 等 AI Runtime 在同一份内容上协作，不必靠聊天记录猜当前状态。

V1 首先服务单设备、单 Home 的本地使用场景：一个 Home 里有个人空间和多个项目。用户在正在对话的外部 Runtime 中经 MCP 接入 Molis Work，按已授权的动作目录读取项目状态、上报工作事实或操作已启用的插件（第 44 批已删除原 `goal-advance` 统一 Skill，外部 Runtime 靠动作描述发现能力）。CLI 是管理和调试入口。Web 是查看与确认界面，也是可信用户决定的入口；对 Runtime 推进工作来说它不是必经步骤。插件的界面只在工作台里使用，插件登记的动作则按各自声明的调用方与授权，同样提供给助理、工作流和外部 MCP 客户端。macOS App 与浏览器打开同一套 loopback Web 工作台。打开页面不会自动绑定 Session，Molis Work 仍不派单。

## Product Purpose

Molis Work 是本地优先的 **Agent OS**、**人机与团队协作工作台**及**多插件能力基座**。

- **Agent OS**：提供一个 Home 的常驻宿主、统一动作目录与授权护栏、插件运行时、同一个 Prologue AI 运行时（内置个人助理、子代理、后台任务、记忆、工作记录与评测、技能与能力包），以及外部 AI 开发工具会话的接入与治理。
- **协作工作台**：工作台外壳围绕项目、主线与事项线组织人机持续协作（明确交办、结果回流、项目指导、平台可信用户决定与审批规则、要求/证据/逐项认可、项目讨论 IM），并向个人同步与多人实时团队协作演进（当前以单 Home 本机协作为主，团队共享项目与团队记忆仍在演进中）。
- **多插件基座**：业务内容与事实归插件或 Module，每项事实只有一个主人（完整归属见 `docs/SSOT-MATRIX.md`）。项目按需启用插件，新项目可以单独添加 Goals。个人空间和项目可以分别启用日历、待办、文档和知识库，各自保存内容。置物架 Shelf 由平台提供。

成功意味着：人与多个 AI 在同一个工作台里找得到、读得懂、推进并核对得了自己的工作，清楚每项内容的归属与授权边界；新增一个插件不必改平台，它的能力经同一个动作目录、同一套授权被页面、助理、工作流和外部 MCP 客户端使用。

## Platform and Plugins

<!-- 2026-10-07 按代码现状改写（用户更正：产品是插件基座加多插件，Goals 是其中一个内置插件）；2026-11-19 第 44 批收口插件同等地位。只写已从代码核实的事实。 -->

- **一个 Home，一个常驻宿主。** `~/.molis-work` 下只有一个执行进程，管项目数据库、插件、动作目录和 AI 运行时。浏览器和 macOS App 打开同一个 loopback 工作台；CLI 与 MCP 入口不自己执行，转发给常驻宿主。
- **项目按插件组织。** 当前随产品交付的插件由各包声明，[构建脚本](scripts/build-builtin-plugins.mjs)生成标准包和预装清单。安装范围和数据归属见[事实归属表](docs/SSOT-MATRIX.md)。
  - 每个分区从同一目录按需启用插件（新建项目时可以说明用途、选择模板或创建空项目；`Schedule` 在界面中承担「自动」页，统一列出与管理会自己运行的任务［决定 126 ④］；按决定 146 ⑧，`Issues` 与风险［`Risk`］在插件市场退到二线分组降噪，保留代码，待后续实现 PR 调整分组）。插件移除后保留数据，重新启用后恢复。协作类插件包括 Goals（拥有 Goal 的事实；新项目不默认装，与其余项目插件同等地位）、Inbox、Feed、Schedule、风险，以及 Coding 一族（Coding、Git、Diff）。原来的参考插件 Text stats 已退役删除，插件作者的样板是 `examples/plugin-sample`，平台端口连线的测试用 `tests/fixtures/` 下的夹具。项目文件夹的浏览、阅读和固定快照、选区是平台的资料服务（侧栏与主区的「资料」），不是插件；原来的 Files 插件第 06 批退役。
  - 个人空间和项目可以分别启用这些插件，各自保存内容：Cognia、图片、Jelly、灵光、待办、Issue、Pages、Forms、Dataset、PPT、工作流与 Work Brief。Work Brief 将本分区的简报摘要提供给平台总览。成果库、插件创作台与置物架 Shelf 是平台能力（Shelf 第 44B 批起是平台部件，入口在右栏）；角色（Character）是设置里的一节。
  - 个人空间里的东西可以发布给项目：项目只读引用固定的一版，有新版时自己决定换不换，要改就另存一份。本人可以撤回发布。
- **每项事实一个主人。** 项目指导归平台项目服务（`modules/projects`），可信用户决定与项目审批规则归平台审批服务（`horizontal/permissions`），要求/证据/逐项认可归平台认可模块（`modules/acceptance`），插件终端服务归宿主装配（`services.terminal`，底层 PTY 宿主归 `horizontal/runtime-host`）；Goal、关系和工作事件历史归 Goals，来源配置归来源（Sources）、信息流条目归 Feed、需要用户介入的事项归 Inbox；固定版本由产出它的插件自己保存，成果库只列出指向它们的引用，本人导入的文件和从工作资产包还原的版本由成果库自己保存；内容插件各管自己的内容（日历归 Jelly，随手记统一归灵光［按决定 146 ⑧，待后续实现 PR 收口移除 Jelly 笔记］，待办归待办插件，知识库归 Cognia，文档归 Pages，演示稿归 PPT，等等），内容保存在启用它的分区里。其他插件不复制这些事实；完整归属与成熟度以 `docs/SSOT-MATRIX.md` 为准。
- **能力注册一次，到处可用。** 插件把查询和操作登记到动作目录；页面、工作流、Agent 和外部 MCP 客户端从同一目录发现并调用，权限按调用方和每个 MCP 客户端的授予裁决，执行过的调用留下记录。被取消或撤权的调用不再产生任何写入。
- **AI 经同一运行时。** 文字、结构化判断、图片与 Agent 运行都经 Home 的 Prologue Runtime；模型、凭据与预算在同一处设置。Agent 的副作用进入审查队列，由人决定。
- **平台产品服务。** 记忆、放置、系统搜索、项目资料、呈现组合、能力包目录与 Home 外观等跨插件的产品策略由平台产品服务持有，但不拥有业务事实；对象的内容总向它的主人读取。清单与分类以 `docs/system/ARCHITECTURE.md` §3 为准；情境排序已迁出内核至宿主（`apps/local-host/src/contextual/ranking.ts`），不再在内核保留单消费者例外。
- **Coding 是参照应用。** 围绕代码的讨论、执行、子任务委派与审查保留连续的任务记录，能在沙箱仓库里开真实 PR。
- **一处搜索全部内容。** 工作台 ⌘K、个人助理、工作流和外部 MCP 客户端都用同一个 `search.query`，按“本项目与个人 / 仅本项目 / 仅个人”搜索已接入插件的真实内容（包括没打开过的对象），只返回调用者当前能读的来源；本人在工作台按 ⌘K 时默认是「全部」：所有打开着的项目加个人内容，没打开的项目列名说明这次没搜（这项跨项目只给本人，助理、工作流、MCP 与插件不能用）。点击结果先由原插件核对再打开并定位命中，别的项目里的结果直接跳到那个项目打开。索引是可重建的本地缓存，不是任何事实的来源（`specs/archive/system-search/spec.md`）。
- **用户可以做自己的插件。** 插件创作台是平台能力，已有自然语言设计与沙箱构建入口。完整的试用、修正、安装及独立使用体验仍待端到端验收。旧炼金术士已在[第 44B 批](https://github.com/molis-ai/molis-work/pull/2279)删除，原 BL-377 所涉及的研究场景按[第 114 批创作台专项](specs/post-anticorruption-roadmap/reference/batches/114.md)重新建设。
- **界面**采用默认皮肤 `garden-pottery@1`（视觉规范与色板见 [DESIGN.md](docs/design/DESIGN.md)）。桌面端的[顶栏](apps/workbench/src/immersive-shell.ts)用于开关目录、前进后退、管理标签页和分屏。底栏提供项目与事项切换、插件入口和右栏工具，[事项线](specs/work-line/spec.md)承载助理输入与待处理事项。

## Positioning

Molis Work 不是另一个 Kanban，也不是替人分派工作的 Agent 调度器：它不给 Goal 派单，平台也不替人选择谁来做。本人指定的角色就是主 agent；没指定，用本人给新工作定的默认角色。本人交给 AI 的活，由这个主 agent 决定要不要把其中一块分给帮手，或者交给本人放在这个空间里的一个角色、一个能接活的插件（第一次交给插件前先问本人）：能用的不超过它自己，本人看得到、答得上、停得下。Schedule 只在用户设定的时间运行用户建好的任务。作为平台，它的差异机制是：

- 能力注册一次，由动作目录供页面、工作流、Agent 和 MCP 使用，不另写名单或宿主分支；
- 每项事实一个主人，插件之间不依赖彼此的实现，也不复制彼此的事实；
- 模型调用只经同一个 Prologue Runtime，Agent 的副作用进入审查队列，由人决定；
- Runtime 自己读取和上报，Molis Work 不派单。

## Operating Context

V1 在本机一个 Home（`~/.molis-work`）中运行：平台级记录统一存于 `home/home.db`，每个分区（含个人空间 `projects/personal/` 与各项目）有自己的主库 `molis-work.db`，有状态插件一律使用各自独立的分区 WAL SQLite 库（`<partition>/libraries/<plugin_uuid>.db`，`WAL + synchronous=NORMAL`、懒打开长连接），每项事实只由它的主人写入；CLI、MCP 和 Web UI 经同一个常驻宿主使用同一套动作。

安装默认只把自包含程序、开发用 Skill 与稳定启动器写入 `~/.molis-work`，不会修改项目或 Runtime 配置，也不会创建项目、关联 Session 或启动服务。Runtime 接入、项目管理和 Session 关联是安装后的独立显式流程，不能再用一个“安装后启用/启动项目”的总动作混在一起。Runtime 接入统一使用 adapter 的 `detect → plan → confirm → apply → validate → remove` 链路；当前配置 adapter 支持 Codex、Claude Code、OpenCode、Pi Agent 和 Grok Build；MCP 会话协议本身仍支持其他 Runtime。Pi 的 MCP 写入 `~/.pi/agent/mcp.json`，供官方推荐的 pi-mcp-adapter 读取。预览不返回用户配置全文，写入只管理 MCP 配置（第 44 批删除了 `goal-advance` Skill，不再往外部 Runtime 写 Skill 链接，接入收据遵循发布前 Clean v1 基线），失败自动回滚，移除只撤销 Molis Work ownership receipt 证明仍属于自己的字段和链接。macOS 常驻 Web 同样先预览再确认，使用 LaunchAgent 的 RunAtLoad/KeepAlive 和可诊断日志，并显式提供安装时 Node 的 PATH；“已加载”和“进程正在运行”必须分别判断。用户在外部 Runtime 经 MCP 连接后，Molis Work 优先读取单次 MCP 调用元数据中的 Session ID，其次使用 Claude Code 等 adapter 的稳定 Session 信号；工作目录作为独立 workspace 用于查找用户以前明确关联过的项目，不伪装成 Session ID，也不是项目身份。当前目录本身或它上面任何一层文件夹关联的项目合起来只有一个时，新 Session 直接连上它；有两个或更多时不连接，列出全部候选（离当前目录最近的在前），由人选一个（用户决定 2026-12-10）。项目名称不参与这个判断。MCP 连接支持显式传入 `binding_scope=workspace_default` 将所选项目保存为当前工作目录的默认项目（后续在该目录开启的新 Session 会在首次调用时自动衔接，显式 `session` 绑定仍可覆盖）；普通选择则记录 workspace 历史候选。用户明确拒绝一个建议时，只在能识别该 Session 时记录本 Session 的拒绝；选择、切换、解绑和删除仍各自需要明确确认。每个项目拥有自己的分区目录与 SQLite 库（CLI `demo` 子命令已退役）。普通卸载先预览，只撤销 ownership receipt 仍能证明属于 Molis Work 的接入和程序，保留用户项目、catalog、备份与日志；永久清除用户数据必须再确认精确 home 和用户项目数量。Web 可选；Runtime 不因为 Web 未打开而停止推进工作。服务或项目连接不可用时，Runtime 报告事实，不自行创建另一个真相源、猜测项目或改写配置。

## Goals Plugin

Goals 是一个普通的项目内置插件，新项目不默认安装，可按需添加或移除（移除后数据保留，重新添加恢复），是 Goal 的唯一主人。项目指导、可信决定、要求与认可已归平台能力，Goals 仅作消费方；Goals 不再用终端（决定 77）。本节是 Goals 作为插件的产品说明，不是整个产品的定义。

### Purpose

Goals 把用户意图逐步整理成可理解、可执行、可验收的 Goal 树，并清楚显示：

- 最终想实现什么；
- 当前为什么做这一步；
- 哪些 Goal 现在可以继续；
- 哪些依赖、未解决的问题（Concern）或待决定正在阻塞；
- 最近做成了什么、依据是什么、还差什么；
- 当前约定、真实支持和适用阻塞满足后，才由显式收尾写入完成。

成功意味着用户不读技术协议也能在几秒内回答“现在目标是什么、接下来做什么、为什么还不能完成”。

### Positioning

Goals 的差异机制是：

- 叶子 Goal 是 Goal 树里可独立交付和验收的结果；用户要推进的事项由待办插件管理，待办可以关联到 Goal，但两者不是同一条记录；
- Goal 列表、依赖画布和看板都是同一份 Goal 与关系的派生视图；Coding 的计划与任务板属于 Coding 会话，不是 Goal 的视图；
- 接受后的业务 Goal 不被静默改写；
- 依赖、未解决的问题和有效决定仍是授权与完成边界。普通事件支持不自动完成；显式收尾才写入完成；
- 执行中发现的新需求由 Runtime 以结构提案（新建 Goal 或关系变更）提交，用户确认后才进入 Goal 树。

### Flow and the Goal page

典型流程：用户在当前 Runtime 经 MCP 连接并确认项目（项目启用了 Goals 时）→ 新意图直接保存，可以不选规划、从局部类型开始 → 要求与认可挂在平台能力上（`modules/acceptance`），核对报告经平台 `acceptance.reports.submit` 记录（验收证据不分档，只如实记录并显示谁报的、跑了什么检查、结果如何，由人结合上下文认可），Goals 普通报告只记录工作进展和来源、不替代认可结论，普通支持不自动完成 → 读取当前约定、差距与历史 → 需要用户决定时由 Host Web/管理受保护入口经平台决定服务记录；Runtime 可以请求和引用已有有效决定，不能自填 user 身份；已有有效同范围授权不重复问 → 显式收尾检查当前约定、真实支持和适用阻塞；已记录与完成生效分开。无要求时可以工作，但不能宣称完成。所有 Goal 都用事件记录，没有旧草稿、Claim/Run 或转交入口。

在工作台底栏选择项目，从插件菜单打开 Goals。Goals 插件提供目标目录和可平移、缩放的 Goal 依赖画布。从 Goal 节点的打开入口或列表项进入工作区后，内容贴齐当前标签页下的整块面板；左侧返回入口恢复原画布视角与节点布局，工作区不能拖动。打开 Goal 先看到它的文档（概览）：标题、预期结果、当前状态说明、要求和时间线，事件在时间线里就地展开。记录模板、目标与要求、完成要求和表单沿用同一工作表面，固定标题与操作，长内容内部滚动；返回后恢复原入口。窄屏按需覆盖显示信息与记录内容，避免把信息和时间线同时挤进页面。时间线仅保留「记一笔」，展开后说明备注、进展、问题三种用途；待决定仍按需显示，记录模板移入更多菜单，移除「设为当前 Goal」。需要本人判断时，在决定卡片里查看问题、作决定的原因、建议依据和每个选择的影响。

### Authority and Proposal Rules

- 用户可以直接手工录入 Goal。新意图默认用 `goals.create` 保存；保存意图不经澄清会话，也不需要领取。
- Runtime 发现新需求时只提交结构提案（新建 Goal 及其关系），由用户确认后才写入 Goal 树；接受新 Goal 不等于同意它阻塞当前 Goal。
- 用户创建 Goal 时亲自指定的 `parent / depends_on` 可以直接成为 active。用户明确选择进行 Goal Tree 拆分或关系提案时，Runtime 发现的拆分、依赖或关系变化仍只能先成为 Proposal；这不是 Goal 开始记录的强制前置。
- 依赖 Proposal 不由 Molis Work 扫描代码自动产生。Runtime 可以先用合适的拆解方法（技能目录里「规划与拆解」的技能），再结合 Contract、代码、文档、测试、数据结构、业务顺序、影响冲突和风险策略，说明哪项产出被哪项工作消费；依赖方向由这条产出—消费关系推导，不能只凭时间先后或主观直觉连接。
- 拆解与规划的方法不属于 Goals：它们是技能目录里随系统自带的「规划与拆解」技能（按元方法、工作类型、专业领域、行业和跨行业场景叠加层分的 37 个），由个人助理按任务选用，在设置的技能目录里统一管理；人也可以在那里写自己的技能。助理用方法拆解之后，要不要把结果写进 Goals，由它用 Goals 自己的动作提交提案。Goals 不保存、不采用方法，也不会因为方法改写 Goal Tree。
- 每轮拆分和关系变更都必须通过同一套整图检查：不存在缺失端点、自依赖、重复关系、父子循环、依赖循环或父子与依赖组合形成的执行循环。通过后，Goals 的规划层按拓扑层级、可解锁下游数量和最长后续链给出执行顺序与理由，不再由各 Runtime 各排一套顺序。
- 用户提出新要求时，Runtime 先分析直接受影响的 Goal、依赖它的下游和仍可复用的工作，只对受影响子图提交 Proposal；确认后再重新计算整图顺序。历史有效且不受影响的 Goal 不重拆、不重做。
- 正式 Dependency Proposal 必须说明 `from_goal_id`、`to_goal_id`、类型、原因、`basis`、`evidence_refs`、`impact_if_rejected`、`confidence`，以及为什么方向是 A → B 而不是 B → A。
- 已确认依赖仍是完成的硬门禁：显式收尾检查适用依赖。代码变化只能触发重新核对或关系提案，不能静默删除或反转 active dependency。
- 新 Goal 开始记录不以澄清或 Contract 补全为前置；在已有授权内通过约定结果说明与类型配置动作（`goals.agreement.set` / `goals.events.configure`）及返回版本维护当前约定（要求与认可走平台 `acceptance.*`），历史保留。
- 复杂 Goal 拆解完成前须对照原始需求核对五层通用结果链（最终结果、实际流程、核心能力、基础能力与基建、质量与持续交付）及对应领域的必需维度，核心能力与基础能力分属不同 Goal 时须写明产出—消费依赖。预计并行执行的复杂项目（技术与非技术同理）应先核对根 SSOT 与正交单元划分（纵向可独立验收结果轴 + 横向多消费者共享能力轴；不共同写入或决定同一权威区），实现 Goal 只硬依赖真实消费的提供者契约或结果。
- 一条叶子 Goal 只能承诺一个可独立交付和验收的主要结果（在“可单独交付、可单独验收、可独立返工”中满足至少两项时须继续拆分，边界或验收未写清时保持开放拆分）；阶段性暂停须保留“仍需拆分”状态与下一步，仅当关键路径均有明确归属且无开放子树时父 Goal 才成为 `closed_compound`。

上述规则是产品 Contract。现阶段已具备事件工作入口、结构提案（新建 Goal 与关系）与用户原子确认、完整 Dependency Proposal，以及只含连接工具和已授权动作的 MCP 暴露面。普通 Runtime 读取、配置/上报事件、请求决定和显式收尾，不能自行裁决 Goal 树，也不能自填 user 身份。

父 Goal 的完成不能从子 Goal 数量直接证明，父 Goal 记录自己的整合或验收结果。`abstract / frontier_open` 表示拆分尚未确认结束，即使当前列出的子 Goal 全部完成，父 Goal 也只表示“现有子项已完成，等待确认是否覆盖整个父目标”，不能自动完成。标为 `closed_leaf` 却同时包含生效子 Goal 属于结构冲突，需要先确认它究竟是独立结果还是复合父 Goal。新增子 Goal 让已完成复合父 Goal 重新打开后，同样必须再次确认扩展后的拆分完整性。

用户或 Runtime 发现结果不符合预期、逻辑错误、体验阻塞或其他会让完成结论失真的问题时，必须把它带回 Goal 生命周期，不得只留在聊天或实现备注中。先查是否已有 Goal 负责：直接影响当前验收时保持未完成，并记录失败依据或真实阻塞；已有 Goal 覆盖时更新其下一步，不重复创建；需要独立交付或验收时提出纠正 Goal 并准确关联原 Goal；只有尚未发生、可能影响完成的情况才记为问题（Concern）。该规则适用于代码、设计、内容、研究、运营等所有任务。

反证只更新相关要求；完成仍须显式收尾。

### Constraints

- Goal 必须包含面向人的 `business_logic`，不用技术术语解释业务闭环。
- Goal 逐步拆解，不要求一开始列出所有远端实现任务；但每轮暂停都要保留开放边界，正式收口前必须确认产品关键路径没有被近期讨论主题淹没。
- 父 Goal 可以记录整合事实，不再把 `closed_compound` 当作完成算法。
- 拆解与规划方法已收口为随系统自带的技能包（`plugins/content/planning-methods`，第 41 批，SLIM-09 并入 `plugins/content/`），由助理按技能目录选用，Goals 不再持有规划方法库；Goals 保留关系图检查与需求变化影响分析，仍通过 Proposal 与用户确认改变 canonical Goal 树，不把建议变成自动派单或静默改树。
- 要求可以设为“必须由人验收”，Runtime 报告不能替代这个决定。
- Goal 画布保留真实依赖和已完成节点，箭头方向为产出提供者 → 消费者，父子归属单独表达。紧凑节点可拖动，展开工作区固定并保留桌面 18px、窄屏 10px 边距；一次只展开一条 Goal。Goal 信息与时间线各自可滚动（工作终端为平台能力，不再绑定在 Goal 页面）；事件正文就地展开，不设成果/决定筛选或独立正文列。配置与表单覆盖左侧，窄屏覆盖整个工作区；被覆盖内容退出键盘操作，返回后恢复焦点。
- 「目标与要求」承载目的、范围、有效决定、资料引用，以及关系与 Goal 级规则；已绑定资料保留原来源链接、状态、原因和 snapshot_digest。约定的修改走事件约定入口（`goals.agreement.set`）。「记录模板」在 Goal 信息更多菜单中承载类型与规划，「完成要求」承载当前事件要求、原验收标准（如有）及 Artifact 精确版本。「记一笔」提供带用途说明的「随手备注」「同步进展」「问题与风险」（后者记录 Concern）；承诺、授权或完成要求变化走事件表单或可信决定。
- 当前 Goal 画布工作区的交付等级是 3（本地功能可用）：真实画布、记录读写与时间线接通并完成定向验证。本次未验证安装、打包或发布，不据此称为可发布。
- 项目 Goal 主工作区从同一份 Goal 与 active 关系派生依赖画布。`depends_on` 显示为“前置提供者 → 消费者”，`part_of` 用归属说明表达；完成节点保留并弱化。画布位置与视角只属于本地界面状态，不改变关系、排期、完成判断或 Runtime 所有权；空项目和加载失败提供真实创建或重试入口。
- Web UI 必须能查看 Goal 树、当前事件状态、待决定的结构提案与事件历史。所有待决定事项先说明用户要回答的问题、为什么现在要回答和各选择的后果；没有可靠依据时不得假装给建议；最近一次处理后才生成的待决定项必须标为新事项。

## Projects and working directories

Project 是内容范围。用户先选择项目，再在项目根目录中使用平级的插件与工作目录；全局 `/sessions` 与 `/workspaces` 不提供管理页面。

Sessions 插件（Session 目录、普通消息、跨 Runtime 交接、会话搜索与首页「说一句」）已于 2026-10-23 下线，其原能力重做路线见 [Sessions 需求](specs/sessions-rebuild/spec.md)与 `specs/BACKLOG.md` 的 BL-177。其中外部 AI 会话的只读接入与治理能力现已作为平台产品服务 `horizontal/sessions` 落地（索引存于 `home/home.db`，经统一权限服务的单开关授权读取，在 `@session` 引用时支持按需带入脱敏后的实时正文，仍受范围、项目 AI 读取开关与脱敏边界约束，不自动建项目，归属本身不授予工具访问或执行权限；详见 `docs/SSOT-MATRIX.md`）。现在 Runtime 仍可经 MCP 把自己的工作入口绑定到项目，绑定只记 Runtime 与项目的关系，不保存对话内容。旧的 `<home>/sessions/` 数据留在原处，不再被读取；备份仍包含它，卸载时选择清除用户数据才删除，单独清理另做。

工作目录管理路径健康与显式 Project 关系；它不是 Project 身份（目录默认项目仅在用户显式设置 `workspace_default` 时启用）。本机目录采用两层轻模型：操作系统已授权目录默认可读，项目内仅按目录独立配置「只读 / 可读写」开关（废弃原输入只读/唯一输出目录双角色模型）。另一台设备上引用的文件夹，在这台电脑上指定对应的文件夹后才读得到。

## Sources, Feed and Inbox

来源、Feed 与 Inbox 是一条信息流上的三个不同对象。来源管理账号和接入源、连接状态、配置以及手动或定时拉取计划，并采用与 Goal 相同的目录—详情工作台；Feed 保存所有来源拉取到的完整消息事实；Inbox 只保存需要用户介入的引用或内部事项，必须说明进入原因、关联对象、当前状态与下一步。Feed Item 可以手工或经明确规则进入 Inbox，也可以保存为资料、升格 Goal 或忽略；Inbox Entry 处理完成后退出默认待处理列表，但原 Feed Item、来源、Goal 和权威事件仍可追溯。桌面保持目录与详情并列，窄屏按目录、当前列表、详情逐层推进。

Molis Work 直接注册、暂停、恢复和同步公开 RSS/Atom、网页查询、YouTube，以及 GitHub/Gmail 账号来源；所有同步均有本地运行状态、幂等键、失败收据和中断恢复。保存为资料只改变 Item 的本地处理状态；在启用了 Goals 的项目中，“转为目标”（`feed.items.promote`）通过“挂到…”的创建动作请 Goals 用条目标题新建目标，把原条目关联为输入。已有可用目标时直接复用。详情里的“转成别的…”只列出能接收这条消息的其他去处。外部标题、摘要、正文、链接、资料和来源元数据始终是不可信输入，不得直接成为 Goal、系统或 Runtime 指令。窄屏下 Feed Workbench 在 Item 列表与详情之间切换，不把两栏同时挤进视口。

## Capabilities and Constraints

- V1 是单设备、单 Home、本地优先产品：一个 Home 里有个人空间和多个项目。
- SQLite 是权威存储（各分区持有主库，声明独立库的插件在启用它的分区各有一份库）；JSON/Markdown 只用于导入、导出和可读快照。
- Runtime-neutral。网页和 App 都可以托管用户显式打开的本地 TUI 视口，平台仍不派单，也不替本人选择谁来做。打开页面不等于启动 Runtime，也不自动绑定 Session。
- Molis Work 是 pull-based 平台：Runtime 自己读取和回传，不由 Molis Work 分发任务；所有 Goal 都走事件入口。
- 项目默认工作规则属于项目设置，不混在单条 Goal 的完整记录里；单条 Goal 只能增加自己的额外要求。全局设置默认先进入项目，不把 AI Runtime 或 coding 工具当成所有项目的默认语境。
- V1 不包含云端多租户、复杂权限系统、第三方项目管理同步和完整 Runtime 运维。
- 用户身份以中央账号登录为准；各入口的可信调用者身份由宿主注入 `ActionCallContext`，不接受本地自声明身份（[决定 88 补充 A8](specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。

## Brand Commitments

产品名使用 Molis Work。界面支持中文、英文、日文（`zh`/`en`/`ja`）三语切换，默认中文；必要的协议字段保留简短英文。Goal 标题和用户正文保持原文，不随界面语言改写。

语言必须直接、具体、简洁、专业：状态名用“进行中”“等待”“需要你”“受阻”这类短标签，需要解释时再说完整句子；避免幼稚化、过度解释，也避免“赋能、范式、编排中枢、智能协同”等空泛表达。视觉可以有鲜明个性，但不能牺牲任务、状态和操作的可读性。

工作台当前默认皮肤为 `garden-pottery@1`（`packages/design-system/resources/skins/garden-pottery.json`，色板与浅深视觉规范见 [DESIGN.md](docs/design/DESIGN.md)），保持连续工作面、克制的层次与统一控件（保留 `pure-studio`、`soft-workbench`、`warm-atelier`、`folio` 可选皮肤）。顶部负责导航，底部保留事项线，临时操作尽量贴近原内容。新建 Goal 与 Frame 内容选择用居中弹窗；Feed 的任务配置在 Feed 页面内的设置面板里；设置里的关系与交接编辑贴靠右侧边缘；临时编辑仍保留模态焦点保护和取消返回。搜索和确认可以保留紧凑弹窗，空间画布节点保留真实卡片形态。

目前没有确认的 Logo、品牌字体、客户案例或商业数据，不得虚构。

## Evidence on Hand

- `docs/modules/goals.md`、`horizontal/permissions`、`modules/acceptance`：Goals、平台可信决定与项目审批规则、平台要求与认可的现行实现与合同；MVP 时期的 Work Order、Domain 与 Coordinator 合同已归档在 `specs/archive/goalboard-mvp/`。
- `modules/` 与 `apps/local-host/`：业务事实、跨模块用例装配与 Clean v1 SQLite 存储基线（幂等 `CREATE TABLE IF NOT EXISTS`、单 Home 独占写锁与多端真并发冲突出口 `C-12`，开发前阶段无版本拒开与旧库升级链）。
- `apps/desktop/launchers/cli/main.ts` 与 `apps/desktop/launchers/mcp/server.ts`：V1-only CLI/MCP 入口及 Runtime/management audience 边界。
- `apps/workbench/` 与 `plugins/native/goals/`：Goal Tree 与事件正文工作区。Workbench 只做通用呈现装配；完成判断不另算在 UI。
- `plugins/native/feed/`、相关 Modules 与官方 Integrations：Feed Workbench 的 Item、来源、资料、处理状态、公开来源与账号连接器运行时，以及加密本地存储。
- `apps/desktop/`：可选 macOS App 壳，复用同一套带 TUI 的 Web 工作台。
- `tests/v1.test.ts`、`tests/mcp.test.ts`、`tests/feed.test.ts`、`tests/web.test.ts`：状态门禁、权限和 UI 数据流证据。
- 平台层（「Platform and Plugins」一节）：`docs/SSOT-MATRIX.md`（包清单与负责方）、`specs/action-architecture/spec.md`（动作注册、发现与调用合同）、`docs/platform/PROLOGUE-AI.md`（AI 经 Prologue 的接入）、`apps/workbench/src/plugin-catalog.ts`（内置插件目录）。

## Product Principles

1. 先让人看懂，再让机器执行。
2. 结果和验收优先于活动记录。
3. 每项事实一个主人，多个清晰视图。
4. 只展开眼前需要的 Goal，远端按条件再拆。
5. 所有阻塞和完成判断都要能解释原因。
6. 插件提供内容，平台提供位置、动作目录和授权；能力注册一次，到处可用。

## Accessibility & Inclusion

Web UI 必须支持键盘操作、清晰焦点、语义化结构、可读对比度、响应式布局和减少动态效果偏好。颜色不能成为区分待办、进行中、等待、需要你、受阻、完成和取消等状态的唯一方式。
