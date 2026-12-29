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

- [共用阅读目录](pages-reading-outline/spec.md) 覆盖 Pages、助理、Coding、资料与简报的章节或轮次定位。
- [内置插件页面的语言工具](plugin-frame-text/spec.md) 说明页面如何复用工作台的翻译与格式化工具，以及独立 SDK 的验证范围。
- [12 月 26 日评审的十项复核与修复](archive/review-fff6/spec.md) 列出各项修改的验证入口和桌面启动测试的计时方式。
- [全局设置直达](settings-directory/spec.md) 将七个页面按用途放进个人、AI 和本机分组，按类别列出技能与工具，支持 @ 多个技能。

- [花园与陶器（默认皮肤）](garden-pottery/spec.md) 将 `garden-pottery@1` 设为默认皮肤、统一 24 色与浅深配色，并持续跟进控件悬停/对比度复核。
- [工作台和插件体验走查修复](ux-walkthrough-repairs/spec.md) 持续推进逐页走查发现的交互、动线、布局与表达修复。
- [减少插件页面和项目选择页加载的脚本](plugin-frame-resource-budget/spec.md) 持续跟踪合入后工作台、选择页与插件包的资源体积复测与收紧。

- [官方插件统一目录](official-plugin-directory/spec.md) 覆盖工作台搜索、正文完整列表与插件专用视图。

- [三语用户文案与模型指令治理](language-quality/spec.md)
- [角色设置里的侧影与编辑](character-creation/spec.md) 覆盖名单预览、新建、编辑原件与项目角色、保存和撤销。

- [首页最近与成果正文读取](plugin-recent-and-artifact-read/spec.md) · [引用、工作树与技能目录](bl-product-followups/spec.md)。两项的工程验证和本人体验验收分别查各自记录。
- 相关已交付工作见[硬编码整改](archive/hardcoding-remediation/spec.md)。G 组另归第 127 批。

- [全仓体验瘦身与统一轻量权限服务层](slimming-and-unified-permissions/spec.md)：2026-11-28 [决定 70](post-anticorruption-roadmap/reference/decisions.md#decision-70) 批准的双仓瘦身总规范——只守 12 条 Bucket C 真安全底线（`C-01` ～ `C-12`），确立防线左移、不干涉原则、平台-插件彻底解耦（`S01` ～ `S22` Opt-In Manifest）、插件大一统（零签名/UUID/无版本/独立分库/按档隔离扩展进程［A9，≤4 进程］/懒加载 `srcdoc`）、目录极简两层模型、`UnifiedPermissionService`（22→1 收口＋默认长期/行为即授权/跨时间收口/同域默认互通）、Plugin Studio 特化 Coding Agent、Zero Dead Code 与测试/门禁/CI 革命，严守 `D-12`/`D-13` B/`D-40` B/`D-54`/`D-62` 与保留 `roadmap-board-sync.yml`；第 `113` 批（`113-1` ～ `113-8`，验收 `SLIM-01` ～ `SLIM-20`）与 `113.1` 批已合入 `main`。

- [任务板重构：上游给与粒度无关的能力，Work 按对话用（已归档）](archive/taskboard-refactor/spec.md)：2026-12-01 用户确认的第 113 批任务板方案（[总规范 §5.9](slimming-and-unified-permissions/spec.md) 第 24、27 ～ 30 条）——上游只提供与粒度无关的任务板能力，Work 一个对话一张板、项目常驻板每个对话一格，规矩用一份有主人的提示词讲给 AI；含上游与 Work 的接口、工具、切法、删除清单与验收编号。

- [提示词与文案资产治理](prompt-governance/spec.md)：2026-11-29 用户确认的 12 条口径——提示词升格为独立包 `horizontal/prompts`、模型侧统一英文单份正文、回复语言调用时注入、正文哈希替代版本、改温和提醒照存、四类分工（场景能力收口到 Skill、装配给 Character）、开发文档改英文；附[文案资产盘点](prompt-governance/inventory.md)；路线书[第 127 批](post-anticorruption-roadmap/reference/batches/127.md)，`113` 之后、与 `110`、`111` 并行、`114` 之前（[决定 74](post-anticorruption-roadmap/reference/decisions.md#decision-74)，验收 `PRM-01` ～ `PRM-18`）。

- [Agent 执行质量、防走歪与流程控制总纲](agent-execution-governance/spec.md)：2026-12-03 用户弹窗拍板五项口径（[决定 79](post-anticorruption-roadmap/reference/decisions.md#decision-79)）、2026-12-04 增补短期工作记忆上下文压缩体系（[决定 81](post-anticorruption-roadmap/reference/decisions.md#decision-81)）与 2026-12-05 增补真实意图拆解/先探究后选手段及真诚版三明治异议沟通（[决定 83](post-anticorruption-roadmap/reference/decisions.md#decision-83)，验收 `AEG-01` ～ `AEG-16`）——确立反填表与宿主客观事实自动挂接、说人话/决策杠杆与真诚版三明治异议沟通、真实意图拆解（目标/硬约束/授权余地/候选手段）与非强制起步对齐、宏观微观分离治理（复用 `AGENTS.md` 与独立「项目指导」）、TaskBoard 极简骨架与 5 秒纠偏、父子攒批与空闲续跑短窗合流、过程账本黑板/日记/草稿三类分离、T0–T3 分类黑板＋局部时序＋Cache-Safe 同前缀融合快照压缩（含 `beforeCompaction` 预沉淀）、去同源盲视双镜头客观校验、`116` 记忆自然语言反填表校准，以及「声明式三挂口＋4 象限分诊＋翻车即样本＋随模型消融瘦身」低成本演进闭环；不新增独立批次，增量挂入既有批次 [127](post-anticorruption-roadmap/reference/batches/127.md)、[62](post-anticorruption-roadmap/reference/batches/62.md)、[115](post-anticorruption-roadmap/reference/batches/115.md)、[116](post-anticorruption-roadmap/reference/batches/116.md)、[117](post-anticorruption-roadmap/reference/batches/117.md) 与上游 Prologue 窗口 B。

- [Git 插件的 PR、检查、评论和提交签名](git-pull-requests/spec.md)：第 115-9 步的方案，2026-12-23 用户确认（[决定 116](post-anticorruption-roadmap/reference/decisions.md#decision-116)），第一步「看」已经做好；样稿在 [`docs/design/git-pull-requests`](../docs/design/git-pull-requests/README.md)。

- [空间传递动效平台能力（Spatial Transfer）（已归档）](archive/spatial-transfer/spec.md)：2026-12-03 用户拍板的平台级跨区域/跨插件/AI 协作飞入收纳动效能力——覆盖 7 大类 31 个场景（置物架、右侧栏、跨插件搬运、主线事项、统一输入框、后台新开标签 `openBehind` 与克制的 AI 跨插件协作）、三阶段「原样卡片/缩略图 → 软夹紧（`280–300px`）→ 收拢成小胶囊 → 吸入落点」纯合成层编排、跨 `srcdoc` iframe 安全快照（守 `C-05`/`C-10`）与 `host.transfer` / 12 类逻辑锚点降级链；路线书[第 128 批](post-anticorruption-roadmap/reference/batches/128.md)（`128-1`～`128-3`），排在 `91B-1` 之后、`128-1` 先在 `/__ui/catalog` 交付交互标本定样（[决定 80](post-anticorruption-roadmap/reference/decisions.md#decision-80)，验收 `STF-01` ～ `STF-15`）。

- [组件板与颜色板改版（已归档）](archive/component-board-refresh/spec.md) · [组件板收口与设计 Skill（已归档）](archive/catalog-consolidation/spec.md)。通用设计要求见[设计指南](../docs/design/DESIGN.md)，正式页面的采用情况按对应任务核实。

- [按 UUID 安装插件包](plugin-uuid-install/spec.md)：按唯一 `plugin_uuid` 安装内容包或代码包、零运行期/安装期验签与替换确认（`UUID-01`～`UUID-10`，113 X 线推进）。

刚合入、等真实 Home 采用或本人验收的项也留在这里，状态写在条目上。


- [workbench-experience-upgrade](workbench-experience-upgrade/spec.md) 工作台体验走查与升级方案。含现状截图、界面样稿、交互动效和六项待评审决定。2026-11-13 方案整理，需求维护 Codex；第一轮全局设计语言（色彩搭配、动效语法、组件板分章）已随 #2056 合入（2026-11-13），五项设计决定用户已采纳，其余实施待分配。
- [documentation-consolidation](documentation-consolidation/spec.md)：文档状态、索引与事实来源收口；2026-11-13 审计后立项，P0 状态修正、五份已完成 spec 归档与批次回填已完成；P1 主体完成、P2 主体完成（工作线保留两份），见正文。

- [state-machine-platform](state-machine-platform/spec.md)：状态与状态机的平台能力——平台能力状态统一登记、插件按需自愿在 Manifest 申报 `state_machines`（决定 70 `D-07`：仅对真正存在多方协作或防越权流转的业务对象按需申报，简单数据模型可直接省略，零运行期签名/强制上架拦截）、只读登记（`system.state-machines`）、统一家族显示、可选的插件自管流水账；公开家族沿用 21 类。第 26、47 批已交付底座与样板，安装预演展示归 `114-3`，存量迁移见统一待办。

- [插件同等地位](plugin-equal-standing/spec.md)：第 44 批 #2155 已合入，外壳页面状态、通用样式分别经 #2219、#2258 收口。PEQ-11 待一骏实物验收，剩余外壳引用见 [BL-shell-goals-leftovers](backlog/BL-shell-goals-leftovers.md)。
- [特殊逻辑平民化](plugin-specials-demotion/spec.md)：第 44B 批已合入保留前缀（#2262）、删除旧 Alchemist（#2279）、Shelf 平台化和官方集成驱动化（#2294）。独立复核修复已随 [#2308](https://github.com/molis-ai/molis-work/pull/2308) 合入，同步衔接见 #2260。
- [unified-partition-plugins](unified-partition-plugins/spec.md)：统一工作分区——废除个人/项目插件分类，个人空间（保留右栏 IM 与双层自写 Skill）与项目同构、Home 装包一次分区按需启用、个人空间→项目单向推送（2026-11-30 决定 72 改为发布 + 引用：个人空间固定一版带资产 UUID、项目只存引用）、干净 v1 清零双轨；含 20 个平等内置插件与第三方沙箱包改造矩阵、同步规则、语义安全不变量、V1～V15、R1～R22 与 UPP-01～36。2026-11-22 用户已拍板，`106`～`111` 批（含 `111-3a`/`111-3b`）主体已合入 `main`（实时状态见 `pnpm roadmap:status`）。

- [unified-account](unified-account/spec.md)：WORK-01 至 WORK-09 的本地隔离实现与 V2 账号统一已完成，并随 [#2013](https://github.com/molis-ai/molis-work/pull/2013)、[#2021](https://github.com/molis-ai/molis-work/pull/2021)、[#2025](https://github.com/molis-ai/molis-work/pull/2025) 合入 main（2026-11-11；合入提交 `ef06fed603`、`93eb5590ac`、`4d025ff4c6`）；真实存量迁移、外部服务与最终全量回归仍待补验。

- [ci-acceleration](ci-acceleration/spec.md)：CI P0/P1 提速，普通文档从 PR 到合并队列走轻量路径，增加单个 PR 分片并按耗时和浏览器容量平衡；2026-11-06 已获实施授权，负责人 Codex；本地实现与验证完成，待云端实测。

- [team-memory](team-memory/spec.md)：独立团队记忆需求（BL-022）；像持续在线的 PMO 观察获准项目、沟通和工作，积累决策、风险、知识、偏好及协作模式，减少人与人／人与 AI／AI 与 AI 的上下文交接，支持主动协作、工作习惯与交付质量改善。发布、收回与管理员维护见该需求第 2 节。形成、融合及使用仍待完整验收。需求维护 Codex，实现待分配；不改变现有记忆 P0 边界。

- [IM 项目讨论](project-discussion/spec.md)（[132](post-anticorruption-roadmap/reference/batches/132.md)）覆盖个人一人群和本地项目的阅读、发言、公开话题、搜索、引用和结论。1.0 前按第 90 批验收，团队协作接续多人差异。[132-1 已定样](project-discussion/spec.md#im-01-sample)，132-2～5 已落到产品，[结论](project-discussion/spec.md#im-conclusion-sample)目前由人记录。

- [team-collaboration](team-collaboration/spec.md)：团队协作按项目明确共享，首版需要多人实时共同编辑，整体参考 Codex Projects；2026-10-28 已定成员只访问获准项目内容，个人空间、其他项目与个人外部 AI 会话不自动公开；工作记录、简报与 AI 输出遵守相同边界。首版查看／编辑／管理三档、后续插件／资产粒度，以及成员发布／管理员管理团队记忆已定；团队记忆已另立需求，本需求保留身份与访问衔接；实时编辑、人与 AI 共同工作及恢复已纳入目标，协作协议、覆盖清单与细粒度规则待细化，尚未实现或验收。需求维护 Codex，实现待分配；阶段 1 与个人同步共同设计，阶段 2 验关键并发与恢复，阶段 3 收拢方案、阶段 4 完整实施。

- [sessions-rebuild](sessions-rebuild/spec.md) 覆盖外部 AI 工具历史、整理、持续跟进与控制。第 34 批历史和第 35 批引导整理已合入。[131-1](post-anticorruption-roadmap/reference/batches/131.md#batch-131-item-1) 的[页面改版](../docs/design/external-sessions/README.md)与工作台内整理已随 [#3568](https://github.com/molis-ai/molis-work/pull/3568) 合入。[隔离环境验证](../docs/qa/2026-12-26/backlog-acceptance.md)与真实工具、模型试用分别记录。控制与交接归 [115-6](post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-6)，持续跟进归 [115-12](post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-12)。[34](backlog/BL-b34-sessions-acceptance.md)、[35](backlog/BL-b35-acceptance.md) 本人验收另记。

- [product-flow-governance](product-flow-governance/spec.md)：全平台产品与架构系统性审查和优化——覆盖全部功能、入口、设置、交互与公共机制，核功能完整性、流程依赖、AI 效果和检查审查；Onboarding 与服务连接为已暴露案例，全平台覆盖与优化验证后才算专项完成。2026-10-27 首轮静态盘点已完成，具体发现与五批优化顺序见[核查记录](product-flow-governance/audit-2026-10-27.md)；真实路径实操与整改未完成。需求维护/本轮核查 Codex，后续整改统筹待分配。

- [plugin-builder-upgrade](plugin-builder-upgrade/spec.md)：插件创作工作台整体升级；首要解决用户至今未跑通的端到端交付与整体体验，平台同时提供手动／个人助理共用的场景组装能力，保留新能力插件的创作，Alchemist 并为完整落地场景；2026-10-27 需求已整理，尚未实现。需求维护 Codex，实现待分配；与三项场景包／Onboarding 需求独立。

- [content-origins](content-origins/spec.md)：AI 写的内容标明出处、改后撤标、导出干净，并能反查一份资料被哪些内容用过，是第 [123](post-anticorruption-roadmap/reference/batches/123.md) 批第 5 步的设计细节。2026-12-22 [决定 115](post-anticorruption-roadmap/reference/decisions.md#decision-115)本期暂停，方案和样稿留给恢复时用。
- [custom-appearance](custom-appearance/spec.md)：跟助理说一句话做一套新外观、自己改颜色、外部也能管皮肤包，是第 [126](post-anticorruption-roadmap/reference/batches/126.md) 批第 2 步的设计细节，含讨论经过、评审结果和试验差异。2026-12-23 [决定 117](post-anticorruption-roadmap/reference/decisions.md#decision-117)本期暂停，留给恢复时用。
- [memory-redesign](memory-redesign/spec.md)：记忆的需求、现有能力、存储与召回方案总览，是第 [116](post-anticorruption-roadmap/reference/batches/116.md) 批第 2～5 步的设计细节。2026-12-22 用户已定（决定 113）；116-2 已合入，116-3 的方案、原型和代码 2026-12-24 完成（决定 122）。
- [prologue-memory-strategy](prologue-memory-strategy/spec.md)：以记忆更精准、好用、省 token 为目标；App 自定义分类与读写策略矩阵、Prologue 多策略组合、首期质量闭环及 40 项验收。C0/Q0 已独立交付，Prologue C0 与 S1 已合并。Memory V0 按路线书决定 36 单独成批收口（[#2020](https://github.com/molis-ai/molis-work/pull/2020)）；Memory P1 已随第 31 批落地（有界历史/恢复、Molis 信封 v1 的 `state`/`applies.objects`、通用关联对象、单一写主人）；SDK Export v2/`maxEntries` 分批、显示副本与直接旧 SDK 降写三项边界见 [BL-memory-p1-residuals](backlog/BL-memory-p1-residuals.md)；原验收、历史失败及原 BL-1071～BL-1077（其中 BL-1071/1074/1076/1077 已闭环或关闭，见[墓碑](../docs/backlog-removed.md)）的去向见正文。
- [unified-input-voice](unified-input-voice/spec.md)：平台统一输入组件与本地语音；第 10 批已实现公共组件、首页与助理接入（#1991，2026-11-09 合入 main）；第 11 批 K4 Coding 与 K5「待办」来源随 #2016 合入（2026-11-11），框架页来源按 BL 留待 K6 灵光之前；其余入口与语音待后续批。10-27 已定整体体验归属、插件开放注册与补充／排队／打断操作。
- [observation-collection](observation-collection/spec.md)：观测和采集层，统一记录全平台获准的用户行为、过程、结果与历史条件，供评测和主动助理共用；2026-10-27 从主动助理需求迁出，需求已整理；第 28 批已接入写入面（[#2059](https://github.com/molis-ai/molis-work/pull/2059)、[#2073](https://github.com/molis-ai/molis-work/pull/2073)），第 29 批接入历史查询与证据读取、用途与跨项目权限、暂停与保留清理、空间占用及「设置 › 工作记录」界面与组件板标本（实物验收见 [BL-work-records-acceptance](backlog/BL-work-records-acceptance.md)），第 30 批接入评测样本留存、独立判定与隔离回放（`horizontal/evaluation`；`observation.db` 现行基线为 v1）。需求维护 Codex；实施沿用 C 轨。
- [proactive-assistant](proactive-assistant/spec.md)：个人助理的主动协助、场景 Skill 与后台任务；需求已整理；§13 的 PWA-27／PWA-137 随第 25 批 #2034 实现（2026-11-12）；§14 的 PWA-51～56 最小真实评测路径随第 30 批 #2096 实现；§7.5／§7.5.4／§12.8 的明确交办、结果回流与 Character 对话随第 32 批 #2093 实现（2026-11-16，PWA-127～140、155～159 的工程部分；PWA-132／139／140／147／159 等人工项待本人验收）；其余仍未实现。含工作记忆例程、路由、技能生成与跨源搜索；2026-10-28 补讨论中的诉求识别、对话持续可用、连续交办和任务可视化。明确交办先在阶段 2 接通，主动工作阶段 3 复用；共用采集与维护由 observation-collection 承接，助理与评测分别消费。
- [work-brief](work-brief/spec.md)：项目综合首页与工作简报；10-27 已定可选安装、未安装时的基础首页、共用公开来源／呈现、承接生成页面及 Feed 归属。基础首页已随第 15 批 #2017 实现并合入（2026-11-13，`b819373250`）；第 19 批（#2077，2026-11-14）实现了 Work Brief 本体与首页主区内容（项目简报、个人简报、风险接续）；周期报告、living page、使用回顾、交互式报告页、定时生成与生成页面仍未实现或未验收，界面待本人实物验收（[BL-b19-work-brief-acceptance](backlog/BL-b19-work-brief-acceptance.md)）。需求维护 Codex，实施沿原 E 轨并与 C/D/A 协作。
- [coding-harness-optimization](coding-harness-optimization/spec.md)：Coding 与平台性能；需求已整理。第 12 批已交 Coding 执行与可见状态、项目规则的信任与来源、代码材料进引导并接续到 Coding（#2061，2026-11-14）；第 33 批已交上下文窗口与压缩、完成闭环与收尾报告、环境准备、无上界斐波那契估点与加权进度、子任务预算/重试、轮次材料清单（#2082，`91962f651c`，2026-11-15）；工程与自动化实操已过，本人验收见 [BL-batch33-acceptance](backlog/BL-batch33-acceptance.md)，后续批次照旧。
- [visual-ui-experience](visual-ui-experience/spec.md)：视觉细节、个人助理信息与 UI 性能；59 项验收与 21 组设计机制。原视觉工作实现中，输入框的低频设置与引用（VUX-16 其余、VUX-17）、VUX-33 其余与本人验收未做。2026-11-02 补全产品文案与按需帮助：减少常驻解释，名称、按钮和下一步易懂，与渐进式引导接续（VUX-51～59）；新增需求尚未实现或验收。负责人：Claude（2026-10-19 起接手实现）；本次需求维护：Codex。
- [intelligent-surfaces](intelligent-surfaces/spec.md)：智能呈现与操作层（Intelligent UI）。插件声明对象的字段、形态、操作和允许别人放东西的挂载位；平台的确定组合加上助理在候选内的组合，把插件内容、平台内容、MCP 与 Skill 拼成此刻最合适的展示与操作面，注入插件内、插件之间、对话、项目讨论、首页、Shelf、等你等位置。第一片已随第 15 批 #2017 合入（2026-11-13，`b819373250`）；实际文字、页面授权与项目成员接入已接回，整批验证与本人验收待完成，后续三片仍按路线书推进。
- [work-mainline](work-mainline/spec.md)：主线。事项是平台的轻量容器（可以只起名字，Goal、待办等可以变成事项），用户把手头的事项按自己的分组和顺序排好，从事项线线头的切换器一下切到某件事，工作台状态、相关对象、助理范围与等你随之切换；插件对象的内容仍归插件。
- [work-line](work-line/spec.md)：事项线。工作台底部是当前事项的一条线（已办、现在的输入框、接下来），线上的每一项是事件，由插件和助理按同一份登记放上来（待办、日程、Coding 会话、结果、值得跟的交办、建议）；点事件移到中间展开成卡，点和说都能办；后台任务是事件背后的执行，全部任务在输入框上方的后台任务面板里；输入后助理或所选的 Character 先回应、再写明去处，任务的结果回到它；线头切换事项。线只读各插件的登记、任务板、工作记录与呈现声明，不另存。2026-11-12 需求已整理、用户定四项并入路线书 32-3／36-2／37-2／53／58／64；2026-11-14 用户改方向（线是事件登记能力、任务在背后、面板在输入框上方、结果回流，路线书决定 48）；第一片已随第 32 批 #2093 实现（2026-11-16，WLN-01～18、27～40），WLN-19～26 与事项容器仍随 36、37、53。
- [screen-polish](screen-polish/spec.md)：逐屏打磨第一轮。顶部栏、事项线、首页、助理对话框、Coding 和设置页逐屏的流程、交互、动效与视觉方案，样稿在 [`docs/design/screen-polish/`](../docs/design/screen-polish/README.md)。历史方案稿（2026-11-16）：顶部（纸上的页签）、底部（一张纸 · 景深）、首页（项目的第一页）方向已定并被后续 `91A`/`91B` 与 `128` 批吸收，待按归档规程核对收口。
- [conversation-execution-ui](conversation-execution-ui/spec.md)：[第 134 批对话内阅读与资料归属](conversation-execution-ui/spec.md#conversation-134)已按[决定 120](post-anticorruption-roadmap/reference/decisions.md#decision-120)接入两端，见[联合验收记录](conversation-execution-ui/spec.md#conversation-134-6-record)和[待试用项](backlog/BL-conversation-reading.md)。第 91 批覆盖 Coding 插件与个人助理执行过程中的对话与流式体验端到端优化——单连接 SSE 增量流、自适应帧率平滑吐字与连续 `.mw-fresh` 波浪渐显、恒定 `20px` 状态环原位流转、200 轮长会话零跳变回滚、思考折行与工具过程实时信号，以及 Prologue／Agent Host 流式热路径减负（验收 CUI-01～09）。折叠摘要、材料来源、子任务进展与用量见 [CUI-10～13](conversation-execution-ui/spec.md#run-and-material-acceptance)。91-3 个人助理的回复、过程播报与输入交互见 [CUI-14～19](conversation-execution-ui/spec.md#assistant-signal-checks)。[91-2T](conversation-execution-ui/spec.md#conversation-board) 交付共用对话任务板，91-3 与 91-4 并行接入，按 [CUI-20～23](conversation-execution-ui/spec.md#conversation-board-checks) 各验整屏、操作和跨轮恢复。2026-11-18 立项并与 `product-experience-polish` 合并排期为路线书[第 91 批（91A）](post-anticorruption-roadmap/reference/batches/91.md)（前置为 35-2、36A、37-2，不等 38～89；决定 54／55）。
- [product-experience-polish](product-experience-polish/spec.md)：全产品界面、空间布局与行为反馈深度打磨及后续开发指引收口——覆盖内置插件、4 个官方集成、生成插件渲染器与入口／账号／市场／侧栏／IM／Artifacts／Sessions 的视觉文案与状态清理、窗格级 `@container` 三档分屏响应与四档居中版心、按钮微交互与 `molisBusy`／宿主 Toast／五态自动保存／轻动效闭环、全套开发指引与插件创作台 Skill 同步更新，以及三层防回归门禁焊死（桌面胶囊已随第 44 批移除。既有验收 UXP-01～19，组件组合、三类表格与图表的新增验收见 [UXP-20～28](product-experience-polish/spec.md#surface-composition-acceptance)）；2026-11-18 与 `conversation-execution-ui` 合并排期为路线书[第 91 批（91A）](post-anticorruption-roadmap/reference/batches/91.md)与[第 91B 批](post-anticorruption-roadmap/reference/batches/91b.md)（不等 38～89；决定 55）。
- [draft-and-return](draft-and-return/spec.md)：草稿与返回（路线书 12 第三项）。平台共用的「回程」：从哪里进的设置、配好后回到哪里、回来后只接着做依赖新配置的那一步；插件页面用 `host.returns`，普通链接自动得到回到原处，第 13 批⑤是第一个消费者。R0～R4 已实现并随 #1952 合入（2026-11-08，`ad25b414e0`）；DRT-21 的实操与本人验收见 [BL-draft-return-acceptance](backlog/BL-draft-return-acceptance.md)。
- [font-and-skin-system](font-and-skin-system/spec.md)：字体、皮肤与语言系统；A 段与第 16 批 B/C 已随 #2031 合入（2026-11-11，`206884b447`），D（自定义制作、助理外观）现归 126-2，本期暂停（[决定 117](post-anticorruption-roadmap/reference/decisions.md#decision-117)），E 归 126-3；真实模型、胶囊外观与本人验收待，整套未完成。
- [assistant-service-connections](assistant-service-connections/spec.md)：助理统一服务接入；Codex 实施中，交互切片和连接侧首组回归已完成，37 项整体验收仍未完成；2026-10-18 补充内容层连接器占位符与未支持工具的接入路径（ASC-38–44，未验证）；2026-10-27 补服务连接页面的默认直接连接、技术配置收起及连接后可用要求（ASC-45～50，需求阶段）。
- [subagent-interaction（已归档）](archive/subagent-interaction/spec.md)：个人助理与 Coding 的子代理固定入口、直接对话和父子动线；明确 Prologue/Molis Work 分工。58 的公共交互组件已随 [#2108](https://github.com/molis-ai/molis-work/pull/2108) 合入（`6359987103`，工程与隔离 frame 证据见 spec §11.7）；助理/Coding 真实双入口与 SAI-01～15 归 59，本人验收待。
- [ai-development-handbook](ai-development-handbook/spec.md)：内部 AI 能力开发手册；context over control、prompt/Skill/context/tool 分工、基础实现与评测方法，手册正文已写入 `docs/platform/PROLOGUE-AI.md` 第二部分（2026-10-16），存量清理清单已做完。2026-10-18 补充技能包渐进披露、从一次过程生成 Skill、评测循环与作者侧校验，正文 2026-10-19 写入（第 13.2、13.5、16.6、16.7 节），一个技能包在两处各用一次那条等技能包实现；用户验收随新批次进行（原 BL-320 已于 2026-12-09 裁定关闭，见[墓碑](../docs/backlog-removed.md)）。
- [ai-input-receipts](ai-input-receipts/spec.md)：输入回执与会话排队；SDK S1–S4 已在 Prologue main，Molis 现用的过渡包带 S1–S3，Molis 接入（阶段 1）进行中。
- [feed-bounded-reads](feed-bounded-reads/spec.md)：Feed 完整快照改为分页与按需读取；#2026 已合入（2026-11-11，`96a1c70c37`）；#2045 的 FBR-08～11 补修已随 PR 合入，待验收核对。
- [prologue-adoption](prologue-adoption/spec.md)：Prologue 完整能力采用——原 1–23 项及存储/预算决定，加 TaskBoard 统一协作与零模型外部等待；P1–P4、A0、A1、A2-1、A2-2、A2-3 已合；采用线 2026-10-20 交接，换包 #887 已合，接续见 spec 开头的「交接（2026-10-20）」与 [BL-306](backlog/BL-306.md)（原 BL-302 已完成、BL-307/308 已移至远期，见[墓碑](../docs/backlog-removed.md)）；A5 已按 main 重核（2026-11-11，[A5 重核](prologue-adoption/a5-recheck-2026-11.md)）。
- [context-program](context-program/spec.md)：情境动作完整总纲与分期；三份子需求书已并入本目录：[情境浮条](context-program/context-toolbar.md)、[快速创建](context-program/quick-create.md)、[Side Shelf](context-program/side-shelf.md)。W0 原型已实操；W1、W2（浮条取代底栏、Pages 迁移）已在交接分支 #411 里通过工程用例，未验收。接续入口见第 20 节「远端交接」。
- [personal-cloud-sync](personal-cloud-sync/spec.md)：联网个人版同步总纲，记录每账号 100 MB、删除保留 30 天的约定；五份子文档（Goals、关联资产、Pages、插件复制、同步基础）已并入本目录，见总纲的「子文档」。
- [coding-quality-assurance](coding-quality-assurance/spec.md)：Coding 质量保证（已定方向，防腐收尾后做）。2026-10-18 补充多代理 PR 评审、置信分、安全评审、真人批准门、有界迭代与对抗验证。
- [risk-plugin](risk-plugin/spec.md)：专门记录风险的插件（风险已移出 Goals）。
- [plugin-tab-groups](plugin-tab-groups/spec.md)：既有插件组已合入，PTG-10 待本人看实物；现行标签合同保留，统一分屏、右栏与底栏按产品治理在 03／07 接续。
- [ai-interaction-experience](ai-interaction-experience/spec.md)：跨插件 AI 交互；I0 预览已在工作台框架里按实物重做并走查，待用户看实物；共享组件与产品接入未开始。
- [computer-use](computer-use/spec.md)：个人助理的完整 Computer Use——操作 macOS 桌面应用，过程与结果在侧栏的「电脑」「文件」与对话里交给用户（等真机验收，BL-325）。能力切片已合入，门禁与全量由 CI 证明；二十步、带截图的 Shelf、五类拒绝和同进程 sheet 等真机验收。
- [capability-pack（已归档）](archive/capability-pack/spec.md)：能力包——技能、提示词、角色、工具、MCP 的声明与元数据进同一份聚合目录，执行仍走原机制；在技能包之上扩展；2026-11-08 新立，第 09 批已实现（#2015 + 收尾 #2019，2026-11-11）；余项自组包（[BL-kit-user-packs](backlog/BL-kit-user-packs.md)）等见 BACKLOG；CPK-11 的搜索、使用范围、用量与编辑见[委托实测记录](../docs/qa/2026-12-26/backlog-acceptance.md)。
- [skill-packs](skill-packs/spec.md)：技能包（内容包）与个人助理 / Coding 的装配；只有内容、没有运行时/动作/存储的包可以安装，两边共享一份目录；第 08 批基础能力由 Codex 接续完成并随 #1984 合入，消费方随第 09 批（#2015 + 收尾 #2019，2026-11-11）接入同一目录、按精确版本冻结；SKP-11 随第 42 批（#2107，`4cf1c742e6`，2026-11-17）合入，草稿、已知答案回放、采用、版本恢复与通用技能定制有效，原草稿与版本验收条目 BL-b42-acceptance 已随第 113 批去版本关闭（保存即生效的验收见 [BL-b41-acceptance](backlog/BL-b41-acceptance.md)，墓碑见[已删编号](../docs/backlog-removed.md)）；SKP-10 的 Coding「自动」档 2026-11-11 审计整改补做（原 BL-coding-skill-auto 已补做并删除，见[墓碑](../docs/backlog-removed.md)），SKP-09 脚本沙箱记 [BL-skill-scripts-sandbox](backlog/BL-skill-scripts-sandbox.md)；SKP-12 的真实项目/卸载/业务事实与本人验收 2026-11-10 以「视作我通过了」免走验收（未实际走查，11-11 追认范围），技能包已委托验收通过（[BL-skill-packs-acceptance](../docs/qa/2026-12-27/eighth-pass.md)）。
- [agent-approval](agent-approval/spec.md)：Agent 变更的授权复用与显式人审；有效委托内持续执行，明确启用的人审按人员与版本校验（AI 代批已按[决定 76](post-anticorruption-roadmap/reference/decisions.md#decision-76)取消）；第 39 批已交有限委托、Layout B 统一管理页、可信决定回平台、原 BL-359/360（已完成并删除，见[墓碑](../docs/backlog-removed.md)）与共用审查合同（工程/实操/委托代验，见 [验收账](agent-approval/spec.md#batch-39-kickoff)）；`CEX-08`～`10` 归第 `65-2` 批，真实 Home/云端交接待维护窗口。
- [automation-recommender](automation-recommender/spec.md)：项目自动化建议；只读扫描项目，按 hooks/技能包/MCP/子代理/命令各推荐 1–2 个，有证据、可保存、不自动安装；第 39 批已交只读建议、忽略偏好与 Pages 报告（AUT-01～08，见 [证据](automation-recommender/spec.md#第-39-批证据)），第 61 批扩展推荐与采用。
- [code-modernization](code-modernization/spec.md)：代码现代化工作流；评估 → 地图 → 业务规则 → 计划批准 → 增量改造 → 行为等价证明 → 报告；2026-10-18 新立，尚未实现。
- [onboarding-coverage](onboarding-coverage/spec.md)：先接通真实文件选择、模型整理、失败恢复与材料进入项目/Coding；再扩场景包、动态引导、全局/项目/任务设置、项目助理团与 AI 交互首页；2026-11-02 补页面帮助与下一步进入引导、复用配置并返回原任务（ONB-47～49）。第 33 批已交 ONB-35～46 的混合材料、大清单、密钥扣留、增量改范围、错误分类、重启接续与 `onboarding.takes`（#2082，`91962f651c`，2026-11-15）；工程与自动化实操已过，本人验收见 [BL-batch33-acceptance](backlog/BL-batch33-acceptance.md)，其余场景与后续批次照旧。F 轨统筹；需求维护：Codex。
- [prologue-strategies](prologue-strategies/spec.md)：Prologue Context、MCP、Skill、Tool 四份策略合并为一份总纲 + 四份子文档；需求已整理，尚未实施。
- [post-anticorruption-roadmap](post-anticorruption-roadmap/spec.md)：防腐后的执行目录，本期 01～129 和 132（含 36A、44B、44C、63A、91B）、[后续独立批次](post-anticorruption-roadmap/spec.md#later-batches)（130 行业规划暂停，131 外部会话、133 助理最大化、134 助理与 Coding 对话内体验单独排期）、服务端批与发行批每项一行；交付详情、需求来源、依赖、轨道、决策、阶段验收及历史分别放在 [reference 分类](post-anticorruption-roadmap/spec.md#reference)。[开发手册](post-anticorruption-roadmap/reference/development-workflow.md)规定每项／每片开工前先讲清具体工作。实时进度运行 `pnpm roadmap:status --all` 或看[自动全景图](https://molis-ai.github.io/molis-work/)（旧认领板 `#1743` 已停用，PR 正文末尾填写 `<!-- delivery ... -->` 回执自动结算）。
- [agent-text-audit](agent-text-audit/README.md)：Agent 阅读的开发文档精简与可执行化审计台账（`P0`–`P2`、`inventory.jsonl`、`ledger.jsonl` 与交接说明 [HANDOFF.md](agent-text-audit/HANDOFF.md)）。
- [desktop-startup](archive/desktop-startup/spec.md)（已归档）：桌面首次安装与启动顺序、20 秒就绪等待上限（`S-14`）与默认环境选择工作单。
- [roadmap-delivery-order](roadmap-delivery-order/spec.md)：需求全景图按交付顺序阅读的静态页面与 PR 回执结算需求。



## 现行规范

仍被 `AGENTS.md`、SSOT、Skill 或包 README 引为现行规则的 spec。它们不归档；改规则就改它们。

- [account-switch-refresh](account-switch-refresh/spec.md)：单活动账号与平台刷新规范；工程、本机与用户桌面候选操作的证据分开记录，当前更新见第 13 节，最终 CI、合并队列及 main 核对以 [PR #1932](https://github.com/molis-ai/molis-work/pull/1932) 实际记录为准。
- [action-architecture](action-architecture/spec.md)：能力怎样注册、发现、调用、授权（§3「基本合同」）。
- [plugin-platform-v2](archive/plugin-platform-v2/spec.md)：插件能声明什么、宿主怎么装配、插件之间怎么交换。2026-10-18 补充 Skill Pack、目录元数据、hooks 与 LSP 声明。
- [molis-work-architecture-reorganization](archive/molis-work-architecture-reorganization/spec.md)：架构与包重组基线。
- [coding-plugin](coding-plugin/spec.md)：Coding 的单一需求来源，下一阶段见 [next-requirements.md](coding-plugin/next-requirements.md)（2026-10-18 补充 LSP 声明、钩子规则、多代理评审、真人批准门、结构化输出、有界迭代与计划页）。
- [craft-finish](archive/craft-finish/spec.md)记录各轮界面工艺与取舍。当前共享的界面、交互和组件设计统一查[设计指南](../docs/design/DESIGN.md)。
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
| 界面与流式打磨 | [workbench-experience-upgrade](workbench-experience-upgrade/spec.md)、[visual-ui-experience](visual-ui-experience/spec.md)、[screen-polish](screen-polish/spec.md)、[conversation-execution-ui](conversation-execution-ui/spec.md)、[product-experience-polish](product-experience-polish/spec.md)、[spatial-transfer](archive/spatial-transfer/spec.md) | 升级方案管全局色彩与动效语法（#2056），VUX 管基础体验与按需帮助，screen-polish（36A）管逐屏静态布局与底栏第十三版，conversation-execution-ui 与 product-experience-polish 合并排入 91（91A）+ 91B（决定 55），分别管动态流式内核与全产品界面／空间布局／行为反馈／开发指引及门禁，spatial-transfer（第 128 批，决定 80）管跨区域/跨 `srcdoc` 插件/AI 协作的平台级空间传递飞入动效能力；各自有独立验收编号，不混判完成度。 |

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
- 2026-11-13：文档收口 P0 归档五份已完成 spec：[D0002](archive/daily-quality-d0002/spec.md)（#1970）、[D0071](archive/daily-quality-d0071/spec.md)（#1972）、[D0039](archive/daily-quality-d0039/spec.md)（#1971）、[D0244](archive/daily-quality-d0244/spec.md)（#1974）与 [D0038](archive/daily-quality-d0038/spec.md)（#1982）；五份均判定已实现、无剩余。Feed 有界读取因 #2045 补修在评审，保留在「在做的」。同期立项 [documentation-consolidation](documentation-consolidation/spec.md)，记录审计结论与 P0/P1/P2。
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
