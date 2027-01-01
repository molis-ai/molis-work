# 规格书怎么放

根目录放：**在做的** spec、**现行规范**、[统一待办清单](BACKLOG.md)（正文在 [`backlog/`](backlog/README.md)）和 [`archive/`](archive/)；除此之外不放散落的临时文档。

接续任务从下面的索引进入对应 spec，读当前状态、验收与证据；「在做的」也包括尚未实现的需求，不表示都已开工。现行规范按规则使用，归档按开头的判定与剩余事项阅读，归档不等于全部完成或用户验收通过。其他使用、开发与维护入口见[文档导航](../docs/README.md)，权威来源的分工见 [SSOT](../docs/SSOT-MATRIX.md#1-文档各管什么)。

## 怎么读

1. **现行规范**：产品、架构或执行规则，仍被 `AGENTS.md`、SSOT、Skill 或包 README 引用；不归档，改规则就改它。
2. **在做的**：已有需求、正在实现或等验收的 spec；状态句、验收和证据以每份 spec 为准，不按本索引猜完成度。
3. **统一待办**：[BACKLOG.md](BACKLOG.md) 是未完成事项的唯一来源；已删除、已并入或只在分支的编号查[墓碑](../docs/backlog-removed.md)。
4. **归档**：已完成、已被取代或只等用户验收的历史 spec；按开头判定读，剩余事项看它指向的待办。
5. **相关族**：同一产品方向下暂未合并的 spec，先看文末「相关 spec 族」，不要当重复需求。

运行 `node scripts/backlog-index.mjs` 查看当前待办总数和分组。按类型、优先级或负责人筛选的用法见[待办索引](backlog/README.md)。

## 在做的

- [按依赖层级精简重复实现](layered-code-reduction/spec.md)：执行中（2026-12-29），按包依赖层级自底向上清理无人调用代码、包内重复与上层副本，接续 `#4546`/`#4578`/`#4588`。
- [花园与陶器（默认皮肤）](garden-pottery/spec.md) 将 `garden-pottery@1` 设为默认皮肤、统一 24 色与浅深配色，并持续跟进控件悬停/对比度复核。
- [工作台和插件体验走查修复](ux-walkthrough-repairs/spec.md) 持续推进逐页走查发现的交互、动线、布局与表达修复。
- [减少插件页面和项目选择页加载的脚本](plugin-frame-resource-budget/spec.md) 持续跟踪合入后工作台、选择页与插件包的资源体积复测与收紧。

- [Agent 执行质量、防走歪与流程控制总纲](agent-execution-governance/spec.md)：2026-12-03 用户弹窗拍板五项口径（[决定 79](post-anticorruption-roadmap/reference/decisions.md#decision-79)）、2026-12-04 增补短期工作记忆上下文压缩体系（[决定 81](post-anticorruption-roadmap/reference/decisions.md#decision-81)）与 2026-12-05 增补真实意图拆解/先探究后选手段及真诚版三明治异议沟通（[决定 83](post-anticorruption-roadmap/reference/decisions.md#decision-83)，验收 `AEG-01` ～ `AEG-16`）——确立反填表与宿主客观事实自动挂接、说人话/决策杠杆与真诚版三明治异议沟通、真实意图拆解（目标/硬约束/授权余地/候选手段）与非强制起步对齐、宏观微观分离治理（复用 `AGENTS.md` 与独立「项目指导」）、TaskBoard 极简骨架与 5 秒纠偏、父子攒批与空闲续跑短窗合流、过程账本黑板/日记/草稿三类分离、T0–T3 分类黑板＋局部时序＋Cache-Safe 同前缀分段快照压缩（按决定 131/139 分段摘要，压缩前不再抢先沉淀长期记忆）、去同源盲视双镜头客观校验、`116` 记忆自然语言反填表校准，以及「声明式三挂口＋4 象限分诊＋翻车即样本＋随模型消融瘦身」低成本演进闭环；不新增独立批次，增量挂入既有批次 [127](post-anticorruption-roadmap/reference/batches/127.md)、[62](post-anticorruption-roadmap/reference/batches/62.md)、[115](post-anticorruption-roadmap/reference/batches/115.md)、[116](post-anticorruption-roadmap/reference/batches/116.md)、[117](post-anticorruption-roadmap/reference/batches/117.md) 与上游 Prologue 窗口 B。

- [Git 插件的 PR、检查、评论和提交签名](git-pull-requests/spec.md)：第 115-9 步的方案，2026-12-23 用户确认（[决定 116](post-anticorruption-roadmap/reference/decisions.md#decision-116)），115-9 五步（`#3836`/`#3896`/`#3905`/`#3913`/`#3925`）已全部合入 `main`（真实 GitHub 实测留待外部验证窗口）；定样记录见 [`docs/design/git-pull-requests`](../docs/design/git-pull-requests/README.md)。

刚合入、等真实 Home 采用或本人验收的项也留在这里，状态写在条目上。


- [unified-account](unified-account/spec.md)：WORK-01 至 WORK-09 的本地隔离实现与 V2 账号统一已完成，并随 [#2013](https://github.com/molis-ai/molis-work/pull/2013)、[#2021](https://github.com/molis-ai/molis-work/pull/2021)、[#2025](https://github.com/molis-ai/molis-work/pull/2025) 合入 main（2026-11-11；合入提交 `ef06fed603`、`93eb5590ac`、`4d025ff4c6`）；真实存量迁移、外部服务与最终全量回归仍待补验。

- [ci-acceleration](ci-acceleration/spec.md)：CI P0/P1 提速，普通文档从 PR 到合并队列走轻量路径，增加单个 PR 分片并按耗时和浏览器容量平衡；2026-11-06 已获实施授权，负责人 Codex；本地实现与验证完成，待云端实测。

- [team-memory](team-memory/spec.md)：独立团队记忆需求（BL-022）；像持续在线的 PMO 观察获准项目、沟通和工作，积累决策、风险、知识、偏好及协作模式，减少人与人／人与 AI／AI 与 AI 的上下文交接，支持主动协作、工作习惯与交付质量改善。发布、收回与管理员维护见该需求第 2 节。形成、融合及使用仍待完整验收。需求维护 Codex，实现待分配；不改变现有记忆 P0 边界。

- [team-collaboration](team-collaboration/spec.md)：团队协作按项目明确共享与成员团队工作台归属——2026-10-28 确立权限隔离底线（成员只访问获准项目，个人空间、私人会话与个人凭据不外露）；[项目权限与负责人交接 v0.3](team-collaboration/project-access.md) 与 [我的工作台与离职交接 v0.4](team-collaboration/workbench.md)（连同团队讨论、团队记忆、团队审批投票与实时协作房间）已在 `server/` 与 `apps/local-host` 落地实施（不变量见 `S-team-project-access`、`S-team-workbench-ownership`、`S-team-discussion`）；后续留待云端 Billing 内部接口联调、去弹窗后的管理入口迁移与真实多设备验收。

- [sessions-rebuild](sessions-rebuild/spec.md) 覆盖外部 AI 工具历史、整理、持续跟进与控制。第 34 批历史、第 35 批引导整理、[131-1](post-anticorruption-roadmap/reference/batches/131.md#batch-131-item-1)（`#3568`，按[已定高保真](../docs/design/external-sessions/README.md)改版页面并接通工作台内整理）、[115-6](post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-6) 控制与交接（`#3703`/`#4323`）及 [115-12](post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-12) 持续跟进与外部派活（`#4762`/`#4851` 等）均已合入 `main`，后续进度与验收见对应 `batches/` 与 `pnpm roadmap:status`。[34](backlog/BL-b34-sessions-acceptance.md)、[35](backlog/BL-b35-acceptance.md) 本人验收另记。

- [product-flow-governance](product-flow-governance/spec.md)：全平台产品与架构系统性审查和优化——覆盖全部功能、入口、设置、交互与公共机制，核功能完整性、流程依赖、AI 效果和检查审查；Onboarding 与服务连接为已暴露案例，全平台覆盖与优化验证后才算专项完成。2026-10-27 首轮静态盘点已完成，具体发现与五批优化顺序见[核查记录](product-flow-governance/audit-2026-10-27.md)；真实路径实操与整改未完成。需求维护/本轮核查 Codex，后续整改统筹待分配。

- [plugin-builder-upgrade](plugin-builder-upgrade/spec.md)：插件创作工作台整体升级；涵盖创作小队、隔离测试沙箱、QA/评测与旧数据副本试换（[114 批](post-anticorruption-roadmap/reference/batches/114.md)主体已分批落地），同时保留场景组装与新能力插件创作；实时交付与后续项见 [114 批](post-anticorruption-roadmap/reference/batches/114.md)与 `pnpm roadmap:status`。与三项场景包／Onboarding 需求独立。

- [content-origins](content-origins/spec.md)：AI 写的内容标明出处、改后撤标、导出干净，并能反查一份资料被哪些内容用过，是第 [123](post-anticorruption-roadmap/reference/batches/123.md) 批第 5 步的设计细节。2026-12-22 [决定 115](post-anticorruption-roadmap/reference/decisions.md#decision-115)本期暂停，方案和样稿留给恢复时用。
- [custom-appearance](custom-appearance/spec.md)：跟助理说一句话做一套新外观、自己改颜色、外部也能管皮肤包，是第 [126](post-anticorruption-roadmap/reference/batches/126.md) 批第 2 步的设计细节，含讨论经过、评审结果和试验差异。2026-12-23 [决定 117](post-anticorruption-roadmap/reference/decisions.md#decision-117)本期暂停，留给恢复时用。
- [memory-redesign](memory-redesign/spec.md)：记忆的需求、现有能力、存储与召回方案总览，是第 [116](post-anticorruption-roadmap/reference/batches/116.md) 批第 2～5 步的设计细节。2026-12-22 用户已定（决定 113）；`116-1`～`116-4` 已合入 `main`，`116-5` 验收及实时状态见 [116 批](post-anticorruption-roadmap/reference/batches/116.md)与 `pnpm roadmap:status`。
- [prologue-memory-strategy](prologue-memory-strategy/spec.md)：以记忆更精准、好用、省 token 为目标；App 自定义分类与读写策略矩阵、Prologue 多策略组合、首期质量闭环及 40 项验收。C0/Q0 已独立交付，Prologue C0 与 S1 已合并。Memory V0 按路线书决定 36 单独成批收口（[#2020](https://github.com/molis-ai/molis-work/pull/2020)）；Memory P1 已随第 31 批落地（有界历史/恢复、Molis 信封 v1 的 `state`/`applies.objects`、通用关联对象、单一写主人）；SDK Export v2/`maxEntries` 分批、显示副本与直接旧 SDK 降写三项边界见 [BL-memory-p1-residuals](backlog/BL-memory-p1-residuals.md)；原验收、历史失败及原 BL-1071～BL-1077（其中 BL-1071/1074/1076/1077 已闭环或关闭，见[墓碑](../docs/backlog-removed.md)）的去向见正文。
- [unified-input-voice](unified-input-voice/spec.md)：平台统一输入组件与本地语音；第 10 批已实现公共组件、首页与助理接入（#1991，2026-11-09 合入 main）；第 11 批 K4 Coding 与 K5「待办」来源随 #2016 合入（2026-11-11），框架页来源按 BL 留待 K6 灵光之前；其余入口与语音待后续批。10-27 已定整体体验归属、插件开放注册与补充／排队／打断操作。
- [observation-collection](observation-collection/spec.md)：观测和采集层，统一记录全平台获准的用户行为、过程、结果与历史条件，供评测和主动助理共用；2026-10-27 从主动助理需求迁出，需求已整理；第 28 批已接入写入面（[#2059](https://github.com/molis-ai/molis-work/pull/2059)、[#2073](https://github.com/molis-ai/molis-work/pull/2073)），第 29 批接入历史查询与证据读取、用途与跨项目权限、暂停与保留清理、空间占用及「设置 › 工作记录」界面与组件板标本（实物验收见 [BL-work-records-acceptance](backlog/BL-work-records-acceptance.md)），第 30 批接入评测样本留存、独立判定与隔离回放（`horizontal/evaluation`；`observation.db` 现行基线为 v1）。需求维护 Codex；实施沿用 C 轨。
- [proactive-assistant](proactive-assistant/spec.md)：个人助理的主动协助、场景 Skill 与后台任务；需求已整理；§13 的 PWA-27／PWA-137 随第 25 批 #2034 实现（2026-11-12）；§14 的 PWA-51～56 最小真实评测路径随第 30 批 #2096 实现；§7.5／§7.5.4／§12.8 的明确交办、结果回流与 Character 对话随第 32 批 #2093 实现（2026-11-16，PWA-127～140、155～159 的工程部分；PWA-132／139／140／147／159 等人工项待本人验收）；其余仍未实现。含工作记忆例程、路由、技能生成与跨源搜索；2026-10-28 补讨论中的诉求识别、对话持续可用、连续交办和任务可视化。明确交办先在阶段 2 接通，主动工作阶段 3 复用；共用采集与维护由 observation-collection 承接，助理与评测分别消费。
- [work-brief](work-brief/spec.md)：项目综合首页与工作简报；10-27 已定可选安装、未安装时的基础首页、共用公开来源／呈现、承接生成页面及 Feed 归属。基础首页已随第 15 批 #2017 实现并合入（2026-11-13，`b819373250`）；第 19 批（#2077，2026-11-14）实现了 Work Brief 本体与首页主区内容（项目简报、个人简报、风险接续）；定时简报（到点写的日报、周报等）由 [`117-4`](post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-4) 交付；living page、使用回顾、交互式报告页与生成页面仍未实现或未验收，界面待本人实物验收（[BL-b19-work-brief-acceptance](backlog/BL-b19-work-brief-acceptance.md)）。需求维护 Codex，实施沿原 E 轨并与 C/D/A 协作。
- [coding-harness-optimization](coding-harness-optimization/spec.md)：Coding 与平台性能；需求已整理。第 12 批已交 Coding 执行与可见状态、项目规则的信任与来源、代码材料进引导并接续到 Coding（#2061，2026-11-14）；第 33 批已交上下文窗口与压缩、完成闭环与收尾报告、环境准备、无上界斐波那契估点与加权进度、子任务预算/重试、轮次材料清单（#2082，`91962f651c`，2026-11-15）；工程与自动化实操已过，本人验收见 [BL-batch33-acceptance](backlog/BL-batch33-acceptance.md)，后续批次照旧。
- [visual-ui-experience](visual-ui-experience/spec.md)：视觉细节、个人助理信息与 UI 性能；59 项验收与 21 组设计机制。原视觉工作实现中，输入框的低频设置与引用（VUX-16 其余、VUX-17）、VUX-33 其余与本人验收未做。2026-11-02 补全产品文案与按需帮助：减少常驻解释，名称、按钮和下一步易懂，与渐进式引导接续（VUX-51～59）；新增需求尚未实现或验收。负责人：Claude（2026-10-19 起接手实现）；本次需求维护：Codex。
- [intelligent-surfaces](intelligent-surfaces/spec.md)：智能呈现与操作层（Intelligent UI）。插件声明对象的字段、形态、操作和允许别人放东西的挂载位；平台的确定组合加上助理在候选内的组合，把插件内容、平台内容、MCP 与 Skill 拼成此刻最合适的展示与操作面，注入插件内、插件之间、对话、项目讨论、首页、Shelf、等你等位置。第一片已随第 15 批 #2017 合入（2026-11-13，`b819373250`）；实际文字、页面授权与项目成员接入已接回，整批验证与本人验收待完成，后续三片仍按路线书推进。
- [work-mainline](work-mainline/spec.md)：主线。事项是平台的轻量容器（可以只起名字，Goal、待办等可以变成事项），用户把手头的事项按自己的分组和顺序排好，从事项线线头的切换器一下切到某件事，工作台状态、相关对象、助理范围与等你随之切换；插件对象的内容仍归插件。
- [work-line](work-line/spec.md)：事项线。工作台底部是当前事项的一条线（已办、现在的输入框、接下来），线上的每一项是事件，由插件和助理按同一份登记放上来（待办、日程、Coding 会话、结果、值得跟的交办、建议）；点事件移到中间展开成卡，点和说都能办；后台任务是事件背后的执行，全部任务在输入框上方的后台任务面板里；输入后助理或所选的 Character 先回应、再写明去处，任务的结果回到它；线头切换事项。线只读各插件的登记、任务板、工作记录与呈现声明，不另存。2026-11-12 需求已整理、用户定四项并入路线书 32-3／36-2／37-2／53／58／64；2026-11-14 用户改方向（线是事件登记能力、任务在背后、面板在输入框上方、结果回流，路线书决定 48）；第一片已随第 32 批 #2093 实现（2026-11-16，WLN-01～18、27～40），WLN-19～26 与事项容器仍随 36、37、53。
- [conversation-execution-ui](conversation-execution-ui/spec.md)：[第 134 批对话内阅读与资料归属](conversation-execution-ui/spec.md#conversation-134)已按[决定 120](post-anticorruption-roadmap/reference/decisions.md#decision-120)接入两端，见[联合验收记录](conversation-execution-ui/spec.md#conversation-134-6-record)和[待试用项](backlog/BL-conversation-reading.md)。第 91 批覆盖 Coding 插件与个人助理执行过程中的对话与流式体验端到端优化——单连接 SSE 增量流、自适应帧率平滑吐字与连续 `.mw-fresh` 波浪渐显、恒定 `20px` 状态环原位流转、200 轮长会话零跳变回滚、思考折行与工具过程实时信号，以及 Prologue／Agent Host 流式热路径减负（验收 CUI-01～09）。折叠摘要、材料来源、子任务进展与用量见 [CUI-10～13](conversation-execution-ui/spec.md#run-and-material-acceptance)。91-3 个人助理的回复、过程播报与输入交互见 [CUI-14～19](conversation-execution-ui/spec.md#assistant-signal-checks)。[91-2T](conversation-execution-ui/spec.md#conversation-board) 交付共用对话任务板，91-3 与 91-4 并行接入，按 [CUI-20～23](conversation-execution-ui/spec.md#conversation-board-checks) 各验整屏、操作和跨轮恢复。2026-11-18 立项并与 `product-experience-polish` 合并排期为路线书[第 91 批（91A）](post-anticorruption-roadmap/reference/batches/91.md)（前置为 35-2、36A、37-2，不等 38～89；决定 54／55）。
- [product-experience-polish](product-experience-polish/spec.md)：全产品界面、空间布局与行为反馈深度打磨及后续开发指引收口——覆盖内置插件、4 个官方集成、生成插件渲染器与入口／账号／市场／侧栏／IM／Artifacts／Sessions 的视觉文案与状态清理、窗格级 `@container` 三档分屏响应与四档居中版心、按钮微交互与 `molisBusy`／宿主 Toast／五态自动保存／轻动效闭环、全套开发指引与插件创作台 Skill 同步更新，以及三层防回归门禁焊死（桌面胶囊已随第 44 批移除。既有验收 UXP-01～19，组件组合、三类表格与图表的新增验收见 [UXP-20～28](product-experience-polish/spec.md#surface-composition-acceptance)）；第 [91（91A）](post-anticorruption-roadmap/reference/batches/91.md)与[第 91B 批](post-anticorruption-roadmap/reference/batches/91b.md)（`91B-0`～`91B-4`）已全部合入 `main`（决定 55），同页视图切换与逐插件细化打磨持续在正文跟进。
- [font-and-skin-system](font-and-skin-system/spec.md)：字体、皮肤与语言系统；A 段与第 16 批 B/C 已随 #2031 合入（2026-11-11，`206884b447`），D（自定义制作、助理外观）现归 126-2，本期暂停（[决定 117](post-anticorruption-roadmap/reference/decisions.md#decision-117)），E 归 126-3；真实模型、胶囊外观与本人验收待，整套未完成。
- [assistant-service-connections](assistant-service-connections/spec.md) 记录服务接入、账号选择与原处接续。基础接入已合入，设置与首次使用要求见 §13.6～13.8。现行入口见[服务连接设置](../apps/workbench/src/settings-connectors.ts)与[连接卡片](../apps/workbench/src/connection-need-card.ts)，分项证据见[覆盖表](assistant-service-connections/coverage.md)。
- [ai-input-receipts](ai-input-receipts/spec.md)：输入回执与会话排队；SDK S1–S4 已在 Prologue main，Molis 现用的过渡包带 S1–S3，Molis 接入（阶段 1）进行中。
- [context-program](context-program/spec.md)：情境动作完整总纲与分期；三份子需求书已并入本目录：[情境浮条](context-program/context-toolbar.md)、[快速创建](context-program/quick-create.md)、[Side Shelf](context-program/side-shelf.md)。W0 原型已实操；W1、W2（浮条取代底栏、Pages 迁移）已在交接分支 #411 里通过工程用例，未验收。接续入口见第 20 节「远端交接」。
- [personal-cloud-sync](personal-cloud-sync/spec.md)：联网个人版同步总纲，记录每账号 100 MB、删除保留 30 天的约定；五份子文档（Goals、关联资产、Pages、插件复制、同步基础）已并入本目录，见总纲的「子文档」。
- [coding-quality-assurance](coding-quality-assurance/spec.md)：Coding 质量保证（已定方向，防腐收尾后做）。2026-10-18 补充多代理 PR 评审、置信分、安全评审、真人批准门、有界迭代与对抗验证。
- [ai-interaction-experience](ai-interaction-experience/spec.md)：跨插件 AI 交互；I0 预览已在工作台框架里按实物重做并走查，待用户看实物；共享组件与产品接入未开始。
- [code-modernization](code-modernization/spec.md)：代码现代化工作流；评估 → 地图 → 业务规则 → 计划批准 → 增量改造 → 行为等价证明 → 报告；2026-10-18 新立，尚未实现。
- [onboarding-coverage](onboarding-coverage/spec.md)：先接通真实文件选择、模型整理、失败恢复与材料进入项目/Coding；再扩场景包、动态引导、全局/项目/任务设置、项目助理团与 AI 交互首页；2026-11-02 补页面帮助与下一步进入引导、复用配置并返回原任务（ONB-47～49）。第 33 批已交 ONB-35～46 的混合材料、大清单、密钥扣留、增量改范围、错误分类、重启接续与 `onboarding.takes`（#2082，`91962f651c`，2026-11-15）；工程与自动化实操已过，本人验收见 [BL-batch33-acceptance](backlog/BL-batch33-acceptance.md)，其余场景与后续批次照旧。F 轨统筹；需求维护：Codex。
- [prologue-strategies](prologue-strategies/spec.md)：Prologue Context、MCP、Skill、Tool 四份策略合并为一份总纲 + 四份子文档；需求已整理，尚未实施。
- [post-anticorruption-roadmap](post-anticorruption-roadmap/spec.md)：防腐后的执行目录，本期 01～129 和 132（含 36A、44B、44C、63A、91B）、[后续独立批次](post-anticorruption-roadmap/spec.md#later-batches)（130 行业规划暂停，131 外部会话、133 助理最大化、134 助理与 Coding 对话内体验单独排期）、服务端批与发行批每项一行；交付详情、需求来源、依赖、轨道、决策、阶段验收及历史分别放在 [reference 分类](post-anticorruption-roadmap/spec.md#reference)。[开发手册](post-anticorruption-roadmap/reference/development-workflow.md)规定每项／每片开工前先讲清具体工作。实时进度运行 `pnpm roadmap:status --all` 或看[自动全景图](https://molis-ai.github.io/molis-work/)（旧认领板 `#1743` 已停用，PR 正文末尾填写 `<!-- delivery ... -->` 回执自动结算）。



## 现行规范

仍被 `AGENTS.md`、SSOT、Skill 或包 README 引为现行规则的 spec。它们不归档；改规则就改它们。

- [slimming-and-unified-permissions](slimming-and-unified-permissions/spec.md)：全仓体验瘦身与统一轻量权限服务层（决定 70）——`C-01`～`C-12` 真安全底线、防线左移、Opt-In Manifest（`S01`～`S22`）、插件大一统（零签名/UUID/独立分库/按档扩展进程/懒加载 `srcdoc`）与 `UnifiedPermissionService`；第 `113` 与 `113.1` 批已合入 `main`。
- [unified-partition-plugins](unified-partition-plugins/spec.md)：统一工作分区（决定 66/72）——个人空间与项目同构、Home 装包一次分区按需启用、发布＋引用式推送、20 个平等内置插件与第三方沙箱包改造矩阵及语义安全不变量；`106`～`111` 批主体已合入 `main`。
- [action-architecture](action-architecture/spec.md)：能力怎样注册、发现、调用、授权（§3「基本合同」）。
- [coding-plugin](coding-plugin/spec.md)：Coding 的单一需求来源，下一阶段见 [next-requirements.md](coding-plugin/next-requirements.md)（2026-10-18 补充 LSP 声明、钩子规则、多代理评审、真人批准门、结构化输出、有界迭代与计划页）。
- [state-machine-platform](state-machine-platform/spec.md)：状态与状态机的平台能力——平台能力状态统一登记、插件按需自愿在 Manifest 申报 `state_machines`（决定 70 `D-07`：仅对真正存在多方协作或防越权流转的业务对象按需申报，简单数据模型可直接省略，零运行期签名/强制上架拦截）、只读登记（`system.state-machines`）、统一家族显示、可选的插件自管流水账；公开家族沿用 21 类。第 26、47 批已交付底座与样板，安装预演展示归 `114-3`，存量迁移见统一待办。
- [ui-craft-floor](ui-craft-floor/spec.md)：界面工艺底线。
- [shell-page-exceptions](shell-page-exceptions/spec.md)：哪些页面可以整页打开；从 artifact-positioning §4 拆出，`AGENTS.md` 与 `tests/shell-page-gate.test.ts` 引用。
- [scene-and-page-contract](scene-and-page-contract/spec.md)：场景与生成页面公共合同（路线书 20 ①）；公共合同、SDK 校验与必要接入已实现并合入（2026-11-09，main `6df7285c31`）。页面运行与真实安全归 37，采用／另存归 45，官方场景包成品归 52。
- [shared-sources-and-surfaces](shared-sources-and-surfaces/spec.md)：公共来源与呈现合同（路线书 05 ②）；C-1 #1894、C-2/C-3 与目录实现随 #1979 合入，组合服务与呈现组件随第 15 批 #2017 合入。后续「接着做」与助理组合分别归第 21／28、64 批。
- [surface-composition](surface-composition/spec.md)：确定组合平台服务（路线书 15 ①）；S-1、公共组件与 S-2 首页随第 15 批 #2017 合入，实际取词、页面授权与项目成员接口的整批验证、本人验收待完成。

## 还没做的事

都在 [BACKLOG.md](BACKLOG.md)（条目正文在 `backlog/`，一项一文件），那是唯一来源。spec 里不再另记「未完成」。

## 相关 spec 族

这些 spec 目前各自保留，因为状态、负责人或验收不同；读之前先看本组关系，不要当成重复需求。

| 族 | 成员 | 读法 |
| --- | --- | --- |
| 个人同步 | [personal-cloud-sync](personal-cloud-sync/spec.md)（含五份子文档） | 已合并为一份总纲 + 五份子文档；子文档管各集合的接入与验证。 |
| Prologue 策略 | [prologue-strategies](prologue-strategies/spec.md)（四份子文档） | 已合并为一份总纲 + 四份子文档，共同消费 SDK；不要按一份的完成度推断其他三份。 |
| 情境与输入 | [context-program](context-program/spec.md)（含情境浮条、快速创建、Side Shelf 三份子文档）、[unified-input-voice](unified-input-voice/spec.md) | 情境三份已并入总纲；统一输入仍独立，状态分别判断。 |
| 工作线 | [work-mainline](work-mainline/spec.md)、[work-line](work-line/spec.md)、[work-brief](work-brief/spec.md)、[intelligent-surfaces](intelligent-surfaces/spec.md) | 主线与事项线各自有 MLN/WLN 验收编号，暂不合并；综合首页与呈现按各自 spec 判断。 |
| 界面与流式打磨 | [workbench-experience-upgrade](archive/workbench-experience-upgrade/spec.md)、[visual-ui-experience](visual-ui-experience/spec.md)、[screen-polish](archive/screen-polish/spec.md)、[conversation-execution-ui](conversation-execution-ui/spec.md)、[product-experience-polish](product-experience-polish/spec.md)、[spatial-transfer](archive/spatial-transfer/spec.md) | 升级方案管全局色彩与动效语法（#2056），VUX 管基础体验与按需帮助，screen-polish（36A）管逐屏静态布局与底栏第十三版，conversation-execution-ui 与 product-experience-polish 合并排入 91（91A）+ 91B（决定 55），分别管动态流式内核与全产品界面／空间布局／行为反馈／开发指引及门禁，spatial-transfer（第 128 批，决定 80）管跨区域/跨 `srcdoc` 插件/AI 协作的平台级空间传递飞入动效能力；各自有独立验收编号，不混判完成度。 |

## 规则

**开工。** 新任务在根目录建 `specs/<task>/spec.md`，第一段写状态句：`状态：<执行中/待验收/…>（日期）。`。进度与证据写在同一份 spec 里，不另开进度文件。验收标准写在标题含「验收」的一节，逐条带编号（见下面「验收编号」）。

**归档。** 任务做完（包括只差用户验收的），在开头补一句归档状态，写明判定、依据和日期，然后整个目录移到 `archive/`：

```
> 归档（YYYY-MM-DD）：判定为**已实现 / 部分实现 / 未实现 / 已被取代 / 已作废**。<依据>。剩余事项已移到统一待办清单：BL-xxx。
```

- 模板照抄：开头的 `>` 引用块和「剩余事项已移到统一待办清单：BL-xxx」那句保留（没有剩余事项就省掉后一句）；判定只用上面五个词，补充说明写在判定后面的依据里，不扩写判定词。
- 判定以 main 上的代码和真实行为为准，不只看原状态句。
- 已被取代的，写明被哪份 spec 或哪个决定取代。
- 部分实现或未实现的，先把剩下的事逐条抽进 [BACKLOG.md](BACKLOG.md)，再归档；只差用户验收的，列进清单的「待你验收」。
- 判断不了的不归档，在 BACKLOG 的「待你决定」里写明缺什么证据。
- 归档时同步改仓库里所有指向它的链接（代码注释、README、`docs/`、`skills/`、测试），再用 `git grep` 确认没有遗留引用（断链检查已随 `113-2` 退役），并跑 `pnpm boundary:check`。

**验收编号。** spec 的验收标准逐条带一个编号，测试引用它；改需求时一查编号，就知道哪些测试要跟着改。

- **写法**：验收标准在标题含「验收」的一节里（`## 验收标准`），每条以编号开头，有序列表、无序列表、表格第一格都行：`1. **DOCK-03** 静止时条目的按钮不可见……`。编号是 2 到 8 个大写字母、一个连字符、2 或 3 位数字。字母是这份 spec 的前缀（目录名的缩写）：一份 spec 一个前缀，一个前缀只属一份 spec，也不用 `BL`、`PMR`（待办与合入后审查的编号）。数字在这份 spec 里往上数。 验收定义集中在权威表。进展可引用编号范围；证据行用 Markdown 链接指回定义，如 `[DOCK-03](#验收标准)`，同一要求的多次验证应保留原始编号。
- **不改号、不复用**：删掉一条标准，把它写成 `~~DOCK-04~~ 已取消：<理由>`，编号继续占着；改一条的内容，编号不变；新加的条目从最大的号往后排。同一个标题下只要有一条带编号，其余的列表项和表格行也都要带。
- **归档以后编号还在**：spec 移进 `archive/` 以后，它的前缀仍然属于它，别的 spec 不能再用；它的编号仍然算「有人定义」，老测试里引用的 `DOCK-03` 不会因此变成没人认的引用。检查读 `archive/<目录>/spec.md` 里的编号，只当定义用：归档的 spec 不要求测试覆盖，也不要求补编号。
- **测试引用编号**：证明这一条的测试，把编号写进测试名（`test("DOCK-03 at rest an entry shows no buttons", …)`），或写在测试旁的注释里。一个测试证明几条就写几个，也可共用前缀逐个列出，例如 `DOCK-01/03` 对应 01 和 03。写成范围（`DOCK-01..05`）只算第一个。JS/TS 读取 `tests/` 下的测试文件和各处的 `*.test.*`；Rust 同测试盘点，读取原生测试函数内的编号。编号证明找到了关联，是否执行及结果查对应测试入口的运行记录；任何 `fixtures/` 目录里的文件都不算，叫 `*.test.*` 也一样（`vendor/`、`node_modules/`、`dist/`、`.impeccable/` 同；这几个目录在仓库根还是嵌在哪一层都一样）。
- **不能用测试证明的**（真机、要人来判断、等用户自己试用）：在那一条里写 `[人工]`，不再要求测试，证据写进 spec 的证据节。
- **整份 spec 没有可编号的标准**（程序性的 spec，验收在别处逐项闭环）：开头状态句附近写一行 `验收编号：不适用（理由）`。
- **检查验收编号**。运行 `node scripts/check-spec-coverage.mjs` 查看缺少编号、缺少测试引用、编号重复等问题。默认只生成报告。加上 `--strict-refs` 可复现 [本机 T1](../package.json) 和 [CI](../.github/workflows/ci.yml) 的检查方式，只有失效的测试引用（`stale-reference`）和重复定义（`duplicate-id`）会使检查失败。加上 `--strict` 则会因报告中的任一问题而失败。

**现行规范** 不归档。规则变了就改原文；一份规范被新 spec 整体取代时，新 spec 成为现行规范，旧的按上面的规则归档。

## 梳理记录

- 2026-12-31（文档与规格书全仓盘点收口 · Phase 2+3）：
  - **晋升「现行规范」**（3 份）：[state-machine-platform](state-machine-platform/spec.md)、[slimming-and-unified-permissions](slimming-and-unified-permissions/spec.md)、[unified-partition-plugins](unified-partition-plugins/spec.md)。
  - **归档 26 份已实现/已被取代 spec**：
    - 第一批（9 份）：[risk-plugin](archive/risk-plugin/spec.md)（`#4741` 合入后按 12-29 用户决定 8 归档）、[coding-review-flow](archive/coding-review-flow/spec.md)、[discussion-side-drop](archive/discussion-side-drop/spec.md)、[workbench-side-regressions](archive/workbench-side-regressions/spec.md)、[bl-product-followups](archive/bl-product-followups/spec.md)、[roadmap-delivery-order](archive/roadmap-delivery-order/spec.md)、[settings-directory](archive/settings-directory/spec.md)、[official-plugin-directory](archive/official-plugin-directory/spec.md)、[language-quality](archive/language-quality/spec.md)。
    - 第二批（17 份，经用户确认 C7a）：[plugin-specials-demotion](archive/plugin-specials-demotion/spec.md)、[prompt-governance](archive/prompt-governance/spec.md)、[project-discussion](archive/project-discussion/spec.md)、[draft-and-return](archive/draft-and-return/spec.md)、[skill-packs](archive/skill-packs/spec.md)、[automation-recommender](archive/automation-recommender/spec.md)、[agent-approval](archive/agent-approval/spec.md)、[ai-development-handbook](archive/ai-development-handbook/spec.md)、[plugin-tab-groups](archive/plugin-tab-groups/spec.md)、[workbench-experience-upgrade](archive/workbench-experience-upgrade/spec.md)、[agent-text-audit](archive/agent-text-audit/README.md)、[character-creation](archive/character-creation/spec.md)、[plugin-recent-and-artifact-read](archive/plugin-recent-and-artifact-read/spec.md)、[feed-bounded-reads](archive/feed-bounded-reads/spec.md)、[plugin-uuid-install](archive/plugin-uuid-install/spec.md)、[account-switch-refresh](archive/account-switch-refresh/spec.md)（移出「现行规范」）、[prologue-adoption](archive/prologue-adoption/spec.md)。
  - **索引与待办收口**：补登 [layered-code-reduction](layered-code-reduction/spec.md)，清理滞留已归档项并补齐 3 份决定 107 归档头与断链；删除 15 条已关闭/过时 BL（入[墓碑](../docs/backlog-removed.md)）并校准 17 条部分解决 BL；更新路线书基线与前置指纹。
- 2026-12-30（12-29 日评收口 · 用户决定 8）：归档 4 份旧已完成/仅待真机验收 spec——[screen-polish](archive/screen-polish/spec.md)、[plugin-equal-standing](archive/plugin-equal-standing/spec.md)、[computer-use](archive/computer-use/spec.md)、[documentation-consolidation](archive/documentation-consolidation/spec.md)，同步清理本索引「在做的」滞留已归档条目并更新全仓 `docs/` 与 `specs/` 相对链接（`specs/risk-plugin` 因在途 PR `#4741` 暂留原地）。
- 2026-12-27 归档[统一目录里的组内操作](archive/directory-group-tools/spec.md)，保留插件盘点和复验记录。[Feed 和 Inbox 已委托验收通过](../docs/qa/2026-12-27/eighth-pass.md)。

- 2026-12-24（全仓审查对账）：归档 11 份已完成的 spec——[studio-icon-connection](archive/studio-icon-connection/spec.md)、[hardcoding-remediation](archive/hardcoding-remediation/spec.md)、[taskboard-refactor](archive/taskboard-refactor/spec.md)、[architecture-review-fixes](archive/architecture-review-fixes/spec.md)、[quality-experience-audit](archive/quality-experience-audit/spec.md)、[bl-next-1212](archive/bl-next-1212/spec.md)、[bl-next-1214](archive/bl-next-1214/spec.md)、[capability-pack](archive/capability-pack/spec.md)、[component-board-refresh](archive/component-board-refresh/spec.md)、[subagent-interaction](archive/subagent-interaction/spec.md)、[spatial-transfer](archive/spatial-transfer/spec.md)。其中 [capability-pack 的合同设计稿](archive/capability-pack/contract-design.md)与 spatial-transfer 仍是现行合同，代码注释与 `DESIGN.md` 引用它们。
- 2026-12-14（全仓评审收口 Wave 3-N）：归档 5 份已实现工作单——[bl-five-1212](archive/bl-five-1212/spec.md)（`#3130`）、[login-arrival](archive/login-arrival/spec.md)（`#3141`）、[audit-3047-resolution](archive/audit-3047-resolution/spec.md)（`#3142`）、[desktop-startup-mark](archive/desktop-startup-mark/spec.md)（`#3151`）与 [bl-next-1213](archive/bl-next-1213/spec.md)（`#3178`），并按用户裁定 #3 整目录归档 [architecture-convergence](archive/architecture-convergence/spec.md)（判定为已被取代／部分实现，`ARCV-01..24` 已分批提交，现行包边界与依赖图以 `docs/SSOT-MATRIX.md`、`docs/system/PACKAGE-BOUNDARIES.md` 与 `pnpm boundary:check` 为准）；全仓活文档与待办入链已同步改指 `specs/archive/`。
- 2026-12-13（全仓审计收口 `P1-29`）：归档 16 份已完成且无外部入链的一次性批次／审查修复工作单——[113-extension-host-sandbox](archive/113-extension-host-sandbox/spec.md)、[113-review-c09](archive/113-review-c09/spec.md)、[audit-followup-dec12](archive/audit-followup-dec12/spec.md)、[batch-113-authorized-work](archive/batch-113-authorized-work/spec.md)、[batch-113-connector-drivers](archive/batch-113-connector-drivers/spec.md)、[batch-113-permission-identity](archive/batch-113-permission-identity/spec.md)、[decision-90-91-import-browser-text](archive/decision-90-91-import-browser-text/spec.md)、[decision-90-91-pr-3018-review](archive/decision-90-91-pr-3018-review/spec.md)、[integrate-audit-dec11](archive/integrate-audit-dec11/spec.md)、[out-tokens](archive/out-tokens/spec.md)、[partition-plugin-pages](archive/partition-plugin-pages/spec.md)、[project-home-dock-choices](archive/project-home-dock-choices/spec.md)、[redundant-code-cleanup](archive/redundant-code-cleanup/spec.md)、[review-fixes-1212](archive/review-fixes-1212/spec.md)、[shelf-subject-extraction](archive/shelf-subject-extraction/spec.md) 与 [structured-handoffs-and-proposals](archive/structured-handoffs-and-proposals/spec.md)；清理已完工僵尸清单 `BL-decision-90-91-codex-sweep`（入 [backlog-removed.md](../docs/backlog-removed.md)）；拆分 `architecture-convergence` 的 `AC-*` 前缀为 `ARCV-*` 消除与 `ai-interaction-experience` 的前缀碰撞；清理现役 `specs/` 全部开发机绝对路径与断链。
- 2026-12-08（第 113.1 批文档收口）：集中归档 16 份已作废／已完成批次复核 spec——[页面客户端生命周期](archive/page-client-lifecycle/spec.md)（已作废，随 `113-6` 删除 `workbench.pageClient`）、[113-refresh-dataset-risk-cognia-lingguang](archive/113-refresh-dataset-risk-cognia-lingguang/spec.md)、[batch-06-call-cost](archive/batch-06-call-cost/spec.md)、[batch-06-runtime-cost](archive/batch-06-runtime-cost/spec.md)、[batch-06-shared-tools](archive/batch-06-shared-tools/spec.md)、[batch-35-audit-fixes](archive/batch-35-audit-fixes/spec.md)、[batch-36-audit-fixes](archive/batch-36-audit-fixes/spec.md)、[batch-61-audit-fixes](archive/batch-61-audit-fixes/spec.md)、[batch-112-review-fixes](archive/batch-112-review-fixes/spec.md)、[b108-review-remediation](archive/b108-review-remediation/spec.md)、[daily-quality-low-a1](archive/daily-quality-low-a1/spec.md)、[feed-product-version-replay](archive/feed-product-version-replay/spec.md)、[sqlite-driver-switch](archive/sqlite-driver-switch/spec.md)、[main-review-1119](archive/main-review-1119/spec.md)、[ci-conflict-reduction](archive/ci-conflict-reduction/spec.md) 与 [plugin-frame-desktop-load](archive/plugin-frame-desktop-load/spec.md)；同步更新 `specs/` 内全部相对入链并补列 `plugin-uuid-install`。
- 2026-12-06：[升级后持续可用](archive/upgrade-continuity/spec.md)归档（已作废）。第 113 批 113-8 删除休眠期 Home 升级、连续性与回滚引擎。
- 2026-11-24：[系统质量复查修复](archive/system-quality-fixes/spec.md)归档。负责人 Codex。10 组反例及评审补充用例见 [PR #2315](https://github.com/molis-ai/molis-work/pull/2315)。

- 2026-11-24：[架构复核整改与验收证据](archive/review-evidence-maintenance/spec.md)归档（已实现，负责人 Codex）。创作台答卷与刷新、验收编号报告及其回归已随 [#2306](https://github.com/molis-ai/molis-work/pull/2306) 合入 `main`。

- 2026-11-24：[插件折叠、连接动效与日程重试](archive/shared-ui-folds/spec.md)归档。负责人 Codex。SCF-01 至 SCF-03 的插件入口与组件板验证见需求书。
- 2026-11-24：[欢迎页语言切换与工作台 503 提示](archive/onboarding-language-503/spec.md)归档（已实现，负责人 Codex）。#2266 已合入 main。
- 2026-11-24：[11 月 21 日三天复核修复](archive/main-review-1121/spec.md)归档（部分实现，负责人 Claude）。#2203 已合入 main。
- 2026-11-24：[第 47 批独立复核修复](archive/batch-47-review-fixes/spec.md)归档（已实现，负责人 Codex）。#2264 已合入 main。

- 2026-11-23：[测试集合审查与 CI 用时](archive/test-suite-audit/spec.md)归档（已实现，负责人 Codex）。逐文件清单用 `node scripts/test-inventory.mjs` 生成，执行结果与已知失败见 [#2281](https://github.com/molis-ai/molis-work/pull/2281)。

- 2026-11-23：[第 42 批 Skill 创作余项](archive/bl-b42-followups/spec.md)归档（已实现，负责人 Codex）。工程验证见 #2271，真实供应商和本人试用见 BL-b42-acceptance。
- 2026-11-23：[D 轨界面收口](archive/d-track-ui-closeout/spec.md)归档（已实现，负责人 Codex）。390px 英文组件板、引导提示和首显阶梯随 [#2277](https://github.com/molis-ai/molis-work/pull/2277) 合入。

- 2026-11-13：个人同步六份、Prologue 四份、情境三份分别合并为一份总纲 + 子文档；原正文保留，子文档开头注明原路径，现行文档的入链已改到新位置，历史研究里的旧 URL 保留。工作线两份保留，见「相关 spec 族」。
- 2026-11-13：文档收口 P0 归档五份已完成 spec：[D0002](archive/daily-quality-d0002/spec.md)（#1970）、[D0071](archive/daily-quality-d0071/spec.md)（#1972）、[D0039](archive/daily-quality-d0039/spec.md)（#1971）、[D0244](archive/daily-quality-d0244/spec.md)（#1974）与 [D0038](archive/daily-quality-d0038/spec.md)（#1982）；五份均判定已实现、无剩余。Feed 有界读取因 #2045 补修在评审，保留在「在做的」。同期立项 [documentation-consolidation](archive/documentation-consolidation/spec.md)，记录审计结论与 P0/P1/P2。
- 2026-11-23：[页面刷新、成果动作和固定变更的 SDK 收口](archive/sdk-contract-closeouts/spec.md)归档（已实现，负责人 Codex）。[#2274](https://github.com/molis-ai/molis-work/pull/2274) 已合入 `main`（`6c2de22521`），三项验收完成。

- 2026-11-10：[D0033 侧栏与打印隔离](archive/daily-quality-d0033/spec.md)归档（已实现）；既有隔离与打印回收专项 42 项通过，Chrome 验收不替代真实桌面 IPC。
- 2026-11-10：[中优先级 A54 修复](archive/daily-quality-medium-20261108/spec.md)归档（已实现）；#2004 经最终 CI、Full 32 分片与正常合并队列通过后合入 main，B/C 未决项仍见对应日评。

- 2026-11-07：[单机构建与测试各三个槽位](archive/machine-slots-three/spec.md)归档（已实现，负责人 Codex）；#1953 经 PR CI 与合并队列通过后合入 main，本机主检出已同步并确认两个三槽池。

- 2026-11-07：[路线书审查复核与修复](archive/roadmap-audit-repair/spec.md)归档（已实现，负责人 Codex）；#1898、#1899、追加授权的 #1897 已合入 main，#1900 已合入 gh-pages 并部署；最终 CI、Full 与队列成功，保留首次失败和验证边界。

- 2026-11-06：[Frame 相机同步修复](archive/frame-camera-pointer-sync/spec.md)归档（已实现，负责人 Codex D 轨）；#1859 已合入 main，真实回归、普通 CI 与保护队列通过，02 组合 Full 的其它首败另由原负责人结算。

- 2026-11-04：[系统性代码与架构防腐整理](archive/repository-anti-corruption/spec.md)归档（部分实现；工程项随 #1725 合入，剩余 BL-928～930，其中 BL-928 已于 2026-11-07 随 #1914 完成）。同批归档本线的三份卫星：[项目库里的插件表](archive/plugin-project-database/spec.md)（已实现，BL-377）、[Home 级插件的库按项目分开](archive/plugin-project-partition/spec.md)（已实现，BL-639）、[双实例](archive/dual-instance-plugins/spec.md)（部分实现，BL-933）。防腐目录里另有早先归档的 6 份历史文件与 `evidence/`；`assistant-service-connections`、`repository-cleanup`、`pr-review-remediation` 不属本线，留在根目录。未实现的 C 端方案与依赖／SDK 方案的剩余在 BL-931、BL-932。
- 2026-11-03：[第 01 批主线核对](post-anticorruption-roadmap/reference/batches/01.md#baseline-01)按合入提交归档三项性能修复、复审修正、双仓清理、状态环、五项 Goals／首页／引导小需求和 Issue V0；历史限制与待本人验收分别保留。
- 2026-10-23：[系统评审问题修复](archive/system-review-fixes/spec.md)归档（本轮已实现，负责人 Codex）；#1018、#1058、#1061、#1062 已合入，#1049 收尾衔接随本 PR 合入。按一骏明确的完成边界，三项偶发测试与安装验收分别转 BL-412、BL-413。
- 2026-10-21：`logic-diagnosis-fixes`、`goal-closure-identity`、`artifact-positioning` 归档（已实现；Goal 按决定 25 完成[第二轮复验](../docs/qa/2026-12-26/second-pass.md)，成果验收见 BL-400）；`project-knowledge` 归档（部分实现，剩余 BL-396～399）。`artifact-positioning` §4 的整页例外清单拆成现行规范 [shell-page-exceptions](shell-page-exceptions/spec.md)。
- 2026-10-17：[合作源码与商业授权](archive/commercial-source-license/spec.md)归档（已实现，负责人 Codex）；#636 已合入 main，许可、分发材料及安装器许可传递通过定向验证、PR CI 和合并队列检查。
- 2026-10-01：全量梳理根目录 193 份 spec。7 份确认为现行规范；186 份归档（已实现 104、已被取代 70、部分实现 8、已作废 4），剩余事项抽进 BACKLOG。逐份判定与依据见 [合入后审查 §8](archive/post-merge-review/spec.md#8-spec-梳理)。
- 2026-10-02：`home-one-screen` 归档（已实现，只差用户试用，BL-111；负责会话确认）。#150 带进根目录的两份归档：`performance-preserving-fixes`（部分实现，BL-109）、`project-management-freeze`（诊断记录，BL-110）。同时把仓库里 109 处指向本机路径（`/tmp`、`/Users/…`、`node_modules`）的链接改成仓库内相对链接；仓库外的只写成路径文本。
- 2026-10-10：`casebook-plugin` 归档（已作废；用户决定删除 Casebook，插件以后重做，防腐整理 §1）。
- 此前两批（158 份）按开头状态句与代码核对归档。
