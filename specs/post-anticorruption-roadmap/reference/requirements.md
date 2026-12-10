# 需求来源与批次映射

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-3"></a>
<a id="section-3-9"></a>

## 从原需求找到交付批次

2026-11-30 起，下表「由哪批交付」里已收进专项的原批，后面用「（现 115～126 中的某几批）」标出去处，具体到哪一步按[依赖图 11-30 的对照表](dependencies.md#deps-2026-11-30-module-lines)读（[决定 73](decisions.md#decision-73)）；原批只部分收进的（56、62、65、70、75、89），只在需求落在收走那部分时才标。这里只维护“原需求 → 批次”、类型和决策；实施顺序、逐项交付与前置以批次详情为准，同步、智能呈现、升级三段「怎样接进来」只说明各片落在哪条轨道。类型与决策（直接做／要决策：什么）的写法见[需求开发流程 §1.2](development-workflow.md#12-分类与决策)，每行都标；新需求立项时一起标。原需求书仍是行为与验收的依据，表中有去处不代表已实现。历史核查状态移到[基线与历史](baseline-and-history.md#source-status-history)。

<a id="section-3-1"></a>

### 核回、归档与待验收来源

[01 按最终主线逐项结算](batches/01.md#baseline-01)；[本人操作单](acceptance-01.md)。

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| [diff-frame-performance](../../archive/diff-frame-performance/spec.md)、[long-turn-performance](../../archive/long-turn-performance/spec.md)、[attention-aggregate-performance](../../archive/attention-aggregate-performance/spec.md) | 体验与效果（性能） | [01](batches/01.md) | 已核对并归档 |
| [pr-review-remediation](../../archive/pr-review-remediation/spec.md) | 底层与架构 | [01](batches/01.md) | 已归档 |
| [repository-cleanup](../../archive/repository-cleanup/spec.md) | 底层与架构 | [01](batches/01.md) | 已归档 |
| [status-ring-system](../../archive/status-ring-system/spec.md) | 横向能力（公共组件）、体验与效果 | [01](batches/01.md) | 工程归档；本人看实物 BL-945 |
| [plugin-tab-groups](../../plugin-tab-groups/spec.md) | 产品线（工作台） | [01](batches/01.md) | 既有工程已合；现行合同及新增整合保留，PTG-10 待本人 |
| [empty-goal-create](../../archive/empty-goal-create/spec.md)、[quiet-home-refresh](../../archive/quiet-home-refresh/spec.md)、[onboarding-intake-progress](../../archive/onboarding-intake-progress/spec.md)、[onboarding-model-link](../../archive/onboarding-model-link/spec.md)、[onboarding-folder-places](../../archive/onboarding-folder-places/spec.md) | 体验与效果、产品线（引导、Goals） | [01](batches/01.md) | 五项均已承接并归档；BL-946～950 分开试 |
| [issue-home-v0](../../archive/issue-home-v0/spec.md) | 产品线（Issue 插件） | [01](batches/01.md) | BL-149 已随 #819 合入，已归档 |
| [computer-use](../../computer-use/spec.md) | 产品线（助理） | [01](batches/01.md) | 要决策：BL-325 真机验收（你）；BL-326／327 留 Backlog |
| [ai-development-handbook](../../ai-development-handbook/spec.md) | 横向能力（AI 方法） | [01](batches/01.md)、[09](batches/09.md)、[42](batches/42.md) | 要决策：BL-320 你验收；ADH-20 的 13.5 随 42（[#2107](https://github.com/molis-ai/molis-work/pull/2107) 已合入）补了产品路径（`[人工]` 部分待走）；ADH-23 的工程核对随 09 做完，`[人工]` 部分 2026-11-10 以「视作我通过了」免走验收（**未实际走查**，2026-11-11 追认范围含 SKP-12 的真实项目/卸载/业务事实），BL-321 记录已删 |
| 防腐线自己的四份：repository-anti-corruption、[plugin-project-database](../../archive/plugin-project-database/spec.md)、[dual-instance-plugins](../../archive/dual-instance-plugins/spec.md)、[plugin-project-partition](../../archive/plugin-project-partition/spec.md) | 底层与架构 | [01](batches/01.md) | 四份已归档，部分实现的余项仍在 BACKLOG |
| BACKLOG「待你验收」BL-001～017、105、109、111、320、325、400、401、929、940 及本批新增本人项 | 跨线 | [01](batches/01.md) | 按条件试；已接受、已委托和须等真实 Home 的项目单列 |
| [prologue-memory-strategy](../../prologue-memory-strategy/spec.md) | 横向能力（记忆）、底层与架构 | [24](batches/24.md)、[31](batches/31.md)、[62](batches/62.md)、[63](batches/63.md)、[63A](batches/63a.md)（现 [116](batches/116.md)）、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[76](batches/76.md) | 暂停已于 2026-11-11 解除。P0 收口（#2020）已合入，P1 随第 [31](batches/31.md#收尾检查) 批交付；P2 由 [63A](batches/63a.md) 独立成批（[决定 46](decisions.md#decision-46) 11-18 确认，落点按[决定 52](decisions.md#decision-52) ④；上游 `AuthenticatedEnvelopes` LRU + Host Scope 区间列行落第 [62](batches/62.md) 批窗口 B 供 63A 消费，[决定 58](decisions.md#decision-58)），P2-06、语义召回与规模仍按触发条件；换包、搬迁正文、真实 Home 仍逐项要你批，见下 |
| 右栏选一段放进文稿（产品建议 F1；#712、#720） | 产品线（工作台）、横向能力（落点） | [01](batches/01.md) | 要决策：BL-952：真实材料和 QA-030 复验后再定下一个落点 |

<a id="memory-paused"></a>

**Memory 当前范围。** P0 已合入（[#2020](https://github.com/molis-ai/molis-work/pull/2020)），P1 随 [31-2](batches/31.md#batch-31-item-2) 交付有界历史、恢复与权威正文。SDK 有 Export v2 和分批能力，产品仍使用 v1 信封，余项见 [P1 残留](../../backlog/BL-memory-p1-residuals.md)。原性能与 token 差距及本人走查见[P0 验收边界](../../prologue-memory-strategy/spec.md#p0-收尾与验收边界2026-11-13)。

P2-01～05 已由[决定 46](decisions.md#decision-46)、[决定 52](decisions.md#decision-52) 与[决定 58](decisions.md#decision-58)排批。[110-1](batches/110.md#batch-110-item-1) 与 [111](batches/111.md) 明确本人及分区作用域；62 窗口 B 交 LRU 与按 scope 列行，63 登记样本；63A 负责形成、候选公平、获准原文、整理与常驻，承接 BL-memory-p2-consolidation、dedup、decay。64-5 消费常驻，64-6 复用原文查询，76 核长期效果。P2-06 主题导览、广义语义召回与额外规模优化仍按各自待办的证据触发。换包、搬迁正文、真实 Home 按原授权边界执行。[批次顺序](dependencies.md#recall-delivery-order) · [Memory 需求](../../prologue-memory-strategy/spec.md#dreaming-comparison)

<a id="section-3-2"></a>

### 已有工作与后续余项

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| [visual-ui-experience](../../visual-ui-experience/spec.md)；VUX-16～18、VUX-33、VUX-35、VUX-51～59 | 体验与效果、横向能力（文案与按需帮助） | [03](batches/03.md)、[10](batches/10.md)、[16](batches/16.md)、[27](batches/27.md)、[40](batches/40.md)、[56](batches/56.md)（现 [126](batches/126.md)）、[57](batches/57.md)、[76](batches/76.md)、[83](batches/83.md)（现 [114](batches/114.md)、[121](batches/121.md)）、[91（91A）](batches/91.md)、[91B](batches/91b.md) | 40 已交方案 A 公共合同、4 项组件板标本与全站／24 插件／生成插件按需帮助及操作前事实（VUX-51～56、58～59，[#2204](https://github.com/molis-ai/molis-work/pull/2204)，[第 40 批收尾检查](batches/40.md#收尾检查)），VUX-57 准备返回机制归 [45-1](batches/45.md#batch-45-item-1)（现 [`118-2`](batches/118.md#batch-118-item-2)），实物待本人验收（[BL-b40-governance-help-acceptance](../../backlog/BL-b40-governance-help-acceptance.md)）；要决策：本人验收、性能缺口保留；VUX-13／14／26 流式衔接与全产品视觉反馈收口见 [91](batches/91.md)／[91B](batches/91b.md)（[决定 55](decisions.md#decision-55)） |
| [ai-input-receipts](../../ai-input-receipts/spec.md)；BL-314、BL-315、BL-316、BL-317、BL-319、BL-148、BL-162、BL-318 | 产品线（助理）、横向能力（回执） | [32](batches/32.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[89](batches/89.md)（现 [120](batches/120.md)） | 直接做；阶段 6 各场景写小 spec 时再定 |
| [prologue-adoption](../../prologue-adoption/spec.md)；BL-302、BL-307、BL-308、BL-306 | 横向能力（AI 运行时）、底层与架构 | [09](batches/09.md)、[24](batches/24.md)、[31](batches/31.md)、[62](batches/62.md)、[114](batches/114.md) | 直接做：按换包窗口 |
| [ai-interaction-experience](../../ai-interaction-experience/spec.md)；BL-341、BL-343、BL-344、BL-345、BL-340、BL-342 | 产品线（助理、各插件）、横向能力（卡片撤销合同） | [11](batches/11.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[66](batches/66.md)（现 [115](batches/115.md)） | 要决策：同排推荐看实物（BL-344）；其余按已定合同直接做 |
| [context-program](../../context-program/spec.md) 及 [context-toolbar](../../context-program/context-toolbar.md)、[quick-create](../../context-program/quick-create.md)、[side-shelf](../../context-program/side-shelf.md)；BL-330、BL-331、BL-332、BL-333、BL-174、BL-334、BL-335、BL-336、BL-337、BL-338、BL-339 | 产品线（工作台、各插件）、横向能力（落点、情境动作） | [46](batches/46.md)（现 [118](batches/118.md)、[119](batches/119.md)）、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[55](batches/55.md)（现 [118](batches/118.md)、[119](batches/119.md)、[123](batches/123.md)、[124](batches/124.md)、[125](batches/125.md)）、[69](batches/69.md)（现 [119](batches/119.md)）、[89](batches/89.md)（现 [119](batches/119.md)） | 要决策：W4 起各片的界面定样 |
| [assistant-service-connections](../../assistant-service-connections/spec.md)（产品建议 A3）；ASC-38～44、BL-060、BL-062、BL-180、BL-181、BL-690 | 横向能力（服务接入）、产品线（助理） | [13](batches/13.md)、[26](batches/26.md)、[61](batches/61.md)、[62](batches/62.md)（现 [124](batches/124.md)） | 61 原实现已合入（[#2133](https://github.com/molis-ai/molis-work/pull/2133)）：[服务矩阵](../../assistant-service-connections/service-matrix.md)、ASC-38～40、ASC-54～55、§13.7 按用途对照与默认网页搜索；[复核修复](../../archive/batch-61-audit-fixes/spec.md)覆盖技能账号选择、Feed 与网页搜索。Coding 接入默认搜索归 [65-1](batches/65.md#batch-65-item-1)（现 [`115-2`](batches/115.md#batch-115-item-2)）。ASC-41～44 与真实账号验收按[缺口清单](../../assistant-service-connections/service-matrix.md#gaps-for-62)交 62。要决策：正式 OAuth 与真实账号（你办），只挡对应服务 |
| [coding-plugin 下一阶段](../../coding-plugin/next-requirements.md)；BL-050；Q1～Q8 已定，E2～E5／ACP 沿[暂缓项](deferred.md#section-8) | 产品线（Coding） | [12](batches/12.md)、[33](batches/33.md)、[35](batches/35.md)、[54](batches/54.md)（现 [120](batches/120.md)）、[65](batches/65.md)（现 [115](batches/115.md)）、[66](batches/66.md)（现 [115](batches/115.md)）、[67](batches/67.md)（现 [115](batches/115.md)）、[84](batches/84.md)（现 [115](batches/115.md)） | 直接做：Q1～Q8 已定；35 交 A 期（`/init`、命令模板、图片输入、审查卡检查行与代码理解一行，[#2123](https://github.com/molis-ai/molis-work/pull/2123)），CLS-02 下载按[决定 51](decisions.md#decision-51) 移到 65，K-4 待上游（[BL-b35-k4-workspace-images](../../backlog/BL-b35-k4-workspace-images.md)），本人与真实模型验收记 [BL-b35-acceptance](../../backlog/BL-b35-acceptance.md) |
| 个人云同步（main 的 `specs/personal-cloud-sync/` 总纲 + Goals、关联资产、Pages、插件复制、同步基础五份子文档；`personal` 分支的原同路径是历史来源）；范围与旧分支状态在原需求，隔离分项通过不等于正式交付 | 横向能力（同步）、底层与架构、产品线（同步） | [SRV-1](batches/srv-1.md)、[SRV-2](batches/srv-2.md)、[SRV-5](batches/srv-5.md) | 要决策：服务端批何时开工（[决定 24](decisions.md#decision-24)）；合入方式（[决定 13](decisions.md#decision-13)）；部署与账号（你办） |
| CGS 自媒体创作（`codex/cgs-formal-integration-20261013` 分支的 `specs/cgs-formal-integration/`） | 产品线（自媒体场景）、横向能力（技能包、场景组装） | [114-7](batches/114.md#batch-114-item-7)（82 已并入 114） | 已定（2026-11-18，[决定 14](decisions.md#decision-14)）：插件本体放下，七项 Skill 改成内容技能包、可提前做，场景在 114-7 |

**个人云同步怎样接进来。** 它要服务端（账号、Worker、云上存储），和团队协作、团队记忆、M2 一起放进[服务端批](server-batch.md#server-batch)，排在 01～128 之后，开工时间由你定（用户 2026-11-03）。它和防腐收尾撞在同一处：同步适配写在各插件的存储上，而防腐线把插件的表改成 Manifest 声明（PG-020、PG-021）、Home 插件按项目分库、同一插件分出 Home 与项目两个实例。所以不把分支整个变基进来，而是按收尾后的形状重接，原来的适配和用例当参照：

1. SRV-1：拿当时的 main 对一遍分支，列出哪些适配还成立、哪些要重写；你定合入方式（[决定 13](decisions.md#decision-13)）。再与团队实时协作共同设计身份、对象版本、访问、并发与断线恢复，然后定个人同步合同，避免把整对象覆盖当作所有内容的协作语义。同步合同单独一个 PR——插件在 Manifest 里声明哪些表、哪些对象要同步，平台提供同步服务，不按插件名单接（插件同等待遇）；Outbox（BL-070）随它一起定。这时 M1 已经发出，同步声明按合同变更流程的过渡期加，带读取兼容。
2. SRV-2：平台同步服务、账号、Worker，加核心插件（Goals、待办、文稿、成果库）的声明。字体皮肤语言的切换已在 16 完成，声明直接按新格式写，不再有切换窗口。
3. SRV-5：其余插件的声明、整项目复制与回收、两台真电脑验收。部署正式 Worker、开真实账号只能你办。

完整个人同步也是团队产品的前置；批内的共同设计与关键协作验证不等个人同步全部交付：[sync-replication](../../../docs/modules/sync-replication.md) 和 [identity-team-access](../../../docs/modules/identity-team-access.md) 两个模块都还没有实现，团队那份副本要建在个人同步上（[重做、场景与团队需求](#section-3-4)）。

<a id="section-3-3"></a>

### 平台与产品需求

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| [unified-input-voice](../../unified-input-voice/spec.md) | 横向能力（输入组件）、产品线（助理、Coding、首页）、体验与效果 | [03](batches/03.md)、[10](batches/10.md)、[11](batches/11.md)、[54](batches/54.md)（现 [120](batches/120.md)） | 要决策：界面定样；助理对外用词 H4 在 10 开工前定；其余 10-27 已定 |
| [skill-packs](../../skill-packs/spec.md) | 横向能力（技能包、合同） | [08](batches/08.md)、[09](batches/09.md)、[42](batches/42.md)、[114-5](batches/114.md#batch-114-item-5)（原 73-A） | 直接做；08、09 已合入；42 已合入（[#2107](https://github.com/molis-ai/molis-work/pull/2107)，`4cf1c742e6`）做完 SKP-11（从对话起草、回放、采用、版本恢复与通用技能定制，BL-166 随之关闭，本人验收 BL-b42-acceptance）（09 = #2015 + 收尾 #2019）；消费方随 09 接入，SKP-10 的 Coding「自动」档 2026-11-11 审计整改补做（[第 09 批收尾检查](batches/09.md#batch-09-closing-check)，测试 `tests/coding-auto-skills.test.ts`），SKP-09 脚本沙箱记 [BL-skill-scripts-sandbox](../../backlog/BL-skill-scripts-sandbox.md)；11-10 用户「视作我通过了」的范围含 SKP-12 的真实项目/卸载/业务事实（未实际走查，11-11 追认）；剩 73 的导入导出、本人验收（BL-skill-packs-acceptance） |
| [capability-pack](../../capability-pack/spec.md) | 横向能力（能力包：技能、提示词、角色、工具、MCP 的声明与目录） | [09](batches/09.md)；消费者 [62](batches/62.md)、[73](batches/73.md)、[75](batches/75.md) | 已合入（第 09 批 #2015 + 收尾 #2019，2026-11-11；定样 A、名称「能力包」／`kit` 用户已定；能力包页用户 11-10 以「视作我通过了」免走验收、**未实际走查**，11-11 追认该范围含 SKP-12 的真实项目/卸载/业务事实）；余项自组包（BL-kit-user-packs）等，见待办；消费者批次照旧 |
| [prompt-governance](../../prompt-governance/spec.md)（附[文案资产盘点](../../prompt-governance/inventory.md)）；`PRM-01`～`PRM-18` | 横向能力（提示词、技能与角色装配、界面文案）、底层与架构（合同、新包 `horizontal/prompts`）、开发文档 | [127](batches/127.md)（`127-1`～`127-5`）；消费者 [104-1](batches/104.md#batch-104-item-1)、[114](batches/114.md)、[126-3](batches/126.md#batch-126-item-3) | 已定：用户 2026-11-29 弹窗定 12 条口径、2026-11-30 定排在 `113` 之后与 `110`、`111` 并行（[决定 74](decisions.md#decision-74)）；要决策：`127-1` 开工前确认合同精确改动与包名，`127-4` 未引用词条改报错属改门禁先问；需求 spec 第四节 8 条先写进 `113-1` |
| [work-brief](../../work-brief/spec.md) | 产品线（首页与简报）、横向能力（公共来源与呈现） | [15](batches/15.md)、[19](batches/19.md)、[37](batches/37.md)、[52](batches/52.md)（现 [117](batches/117.md)、[118](batches/118.md)）、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)） | 15 已合入（#2017）：基础首页由组合服务读各插件呈现，Feed 归属与计数随之改正（[第 15 批收尾检查](batches/15.md#收尾检查)）；剩本人验收（[BL-surface-home-acceptance](../../backlog/BL-surface-home-acceptance.md)）；19 的简报核心已做完（#2077）：Work Brief 插件（项目简报、个人简报）、首页主区内容 `overview.lead`、风险接续（[第 19 批收尾检查](batches/19.md#收尾检查)）；37 已交生成页面挂载与默认第一页回退（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，WBR-26，Work Brief 开头在上、已采用生成页面作正文、删细栏「看基础首页」，[第 37 批收尾检查](batches/37.md#收尾检查2026-11-23pr-2288)，本人验收 [BL-b37-generated-home-mainline-acceptance](../../backlog/BL-b37-generated-home-mainline-acceptance.md)）；未做/未验：WBR-01／08／09／13～16／19～20／28（WBR-20 待排批），界面待本人验收（[BL-b19-work-brief-acceptance](../../backlog/BL-b19-work-brief-acceptance.md)）、决定卡（39-2）、定时生成（52） |
| [观测和采集层](../../observation-collection/spec.md) | 横向能力（采集）、底层与架构 | [21](batches/21.md)、[28](batches/28.md)、[29](batches/29.md)、[30](batches/30.md) | 21 已定样；28 已合入写入面（#2059、#2073）；29 已实现历史查询、用途与跨项目权限、暂停与保留清理、占用提醒、组件板两个标本与「设置 › 工作记录」四个页签（[第 29 批收尾检查](batches/29.md#batch-29-closing-check)）；30 已实现评测样本留存豁免清理（`observation.db` v1→v2、`observation.holds.*@1`、OCL-12）与下游评测读取／回放隔离／不可覆盖依据链（OCL-13、OCL-14、OCL-17，[第 30 批收尾检查](batches/30.md#收尾检查)）；剩本人实物与连续工作验收（[BL-work-records-acceptance](../../backlog/BL-work-records-acceptance.md)），后续入口随 36、53、64 接入 |
| [平台端到端效果评测](../../proactive-assistant/spec.md#14-molis-work-的端到端效果评测) | 横向能力（评测） | [21](batches/21.md)、[30](batches/30.md)、[63](batches/63.md)、[76](batches/76.md) | 直接做；30 已实现最小真实评测路径：独立 `horizontal/evaluation` 服务（`evaluation.db` v1、9 个 `evaluation.*@1` 动作）、三种判定来源与不可覆盖人工复查、未知与失败分离、跨版本六阶段对比、隔离回放及隔离 Home 可复现命令 `pnpm eval:run`（PWA-51～56，[第 30 批收尾检查](batches/30.md#收尾检查)）；63 维护 [PWA-160 共用周报样本](../../proactive-assistant/spec.md#recall-workflow)，63A、64、76 与 89-3 按各自范围复用；76 验长期效果 |
| [proactive-assistant](../../proactive-assistant/spec.md)及 [#1730 增量][PAEXT]（合入状态开工时核回） | 产品线（助理）、横向能力（后台任务） | [03](batches/03.md)、[21](batches/21.md)、[24](batches/24.md)、[32](batches/32.md)、[42](batches/42.md)、[52](batches/52.md)（现 [117](batches/117.md)、[118](batches/118.md)）、[57](batches/57.md)、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[76](batches/76.md) | 32 已交明确交办、后台任务与结果回流（PWA-127～140、144～147、155～159，[#2093](https://github.com/molis-ai/molis-work/pull/2093)），结果回流余项见 BL-work-line-result-return-followups；42 已合入（[#2107](https://github.com/molis-ai/molis-work/pull/2107)）交了 Skill 的草稿、回放、采用与恢复（PWA-14、103、105）；其余批次的交互切片仍要决策界面定样；Memory 暂停只挡相关能力 |
| [coding-harness-optimization](../../coding-harness-optimization/spec.md) | 体验与效果（性能、可靠性）、产品线（Coding） | [12](batches/12.md)、[33](batches/33.md)、[43](batches/43.md)（现 [117](batches/117.md)、[123](batches/123.md)）、[66](batches/66.md)（现 [115](batches/115.md)）、[67](batches/67.md)（现 [115](batches/115.md)）、[86](batches/86.md)（现 [114](batches/114.md)、[115](batches/115.md)）、[114](batches/114.md)、[91](batches/91.md) | 直接做；12 已合入（#2061），33 已做完（[#2082](https://github.com/molis-ai/molis-work/pull/2082)：R4 上下文窗口与历史保留、R5 四节收尾报告与未知命令对账、R6 环境准备与工作树、R14 估点与进度、子任务预算与重试来源、轮次材料清单，见[第 33 批收尾检查](batches/33.md#收尾检查)；本人验收记 [BL-batch33-acceptance](../../backlog/BL-batch33-acceptance.md)），200 轮流式与回滚响应（CHO-14～16／R7 动态部分）随 [91](batches/91.md) 一并收口，后续各批照旧 |
| [agent-approval](../../agent-approval/spec.md) | 横向能力（授权与人审）、底层与架构 | [02](batches/02.md)、[24](batches/24.md)、[32](batches/32.md)、[39](batches/39.md)、[44](batches/44.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[65](batches/65.md)（现 [115](batches/115.md)）、[66](batches/66.md)（现 [115](batches/115.md)） | 共用审查合同已合入 [#2069](https://github.com/molis-ai/molis-work/pull/2069)；39 已做完有限委托、Layout B 统一授权与审批来源管理、可信决定回平台（39-2）、BL-359／360 与逐项认可共用审查引用（APR-01～19，[第 39 批收尾检查](batches/39.md#收尾检查)）；Coding 低风险评估器（CEX-08～10）的执行器在 65-2，后续质量门在 66 |
| [subagent-interaction](../../subagent-interaction/spec.md) | 产品线（助理、Coding）、横向能力（Prologue 子代理） | [31](batches/31.md)、[58](batches/58.md)、[59](batches/59.md) | 58 已实现公共组件及交互端口并合入 `6359987103`（[#2108](https://github.com/molis-ai/molis-work/pull/2108)；最终 CI/Full/队列通过）（[证据与边界](../../subagent-interaction/spec.md#117-公共实现与分层证据2026-11-16)）；59 以 [#2115](https://github.com/molis-ai/molis-work/pull/2115) 交付真实助理与 Coding 双入口，隔离安装包已验证，复用 58 的公共组件。Prologue #134/#135 提供原目录和原答案接续（[原需求 §12.10](../../subagent-interaction/spec.md#1210-重启后-coding-原目录接续2026-11-17)）。43-1 最小业务 SDK 派发移入 59，完整助理团归 43-1。合后修复及验证见[原需求 §13](../../subagent-interaction/spec.md#13-第-59-批合后审计修复)。SAI-12/13 本人实物验收单列。 |
| [coding-quality-assurance](../../coding-quality-assurance/spec.md) | 产品线（Coding） | [66](batches/66.md)（现 [115](batches/115.md)） | 直接做 |
| [automation-recommender](../../automation-recommender/spec.md) | 产品线（Coding） | [39](batches/39.md)、[61](batches/61.md) | 直接做；39 已交只读扫描、建议格式、忽略偏好与 Pages 报告保存（AUT-01～05 与 AUT-07 的基础交互，[第 39 批收尾检查](batches/39.md#收尾检查)），61 原推荐与采用已合入（[#2133](https://github.com/molis-ai/molis-work/pull/2133)：连接候选按服务声明线索、助理主动触达、本人采用与撤销，§7）；[复核修复](../../archive/batch-61-audit-fixes/spec.md)覆盖 AUT-06～08 的本人确认、持续建议、补偿和撤销。Hooks、命令两组与角色仍是缺口（G-09、G-10）；45 只以 39 为批次前置，未单列 automation 消费 |
| [code-modernization](../../code-modernization/spec.md) | 产品线（Coding） | [85](batches/85.md)（现 [115](batches/115.md)） | 直接做 |
| [product-flow-governance](../../product-flow-governance/spec.md) | 跨线：体验与效果、横向能力（资料、目录、工作台） | [03](batches/03.md)、[05](batches/05.md)、[06](batches/06.md)、[07](batches/07.md)、[12](batches/12.md)、[13](batches/13.md)、[33](batches/33.md)、[36](batches/36.md#batch-36-item-1)、[39](batches/39.md)、[40](batches/40.md)、[57](batches/57.md) | PFG-19 的角色设置与生效随 36-1；40 已交判断规则一步发布启用、工作流默认直传、能力包与设置简化提示词编辑、助理额度档位（2026-12-10 撤销，现只展示用量）与本机禁区应用选择器（PFG-19、PF-A12～15，[#2204](https://github.com/molis-ai/molis-work/pull/2204)，[第 40 批收尾检查](batches/40.md#收尾检查)，本人验收 [BL-b40-governance-help-acceptance](../../backlog/BL-b40-governance-help-acceptance.md)）。要决策：改变现行规则的整改 |
| [onboarding-coverage](../../onboarding-coverage/spec.md) | 产品线（引导）、横向能力（场景与设置） | [04](batches/04.md)、[12](batches/12.md)、[13](batches/13.md)、[20](batches/20.md)、[33](batches/33.md)、[35](batches/35.md)、[36](batches/36.md)、[37](batches/37.md)、[38](batches/38.md)、[40](batches/40.md)、[43](batches/43.md)（现 [117](batches/117.md)、[123](batches/123.md)）、[45](batches/45.md)（现 [118](batches/118.md)）、[46](batches/46.md)（现 [118](batches/118.md)、[119](batches/119.md)）、[57](batches/57.md)、[73](batches/73.md) | 要决策：首日旅程的界面定样（04 已定）；场景闭环是否拆分见[决定 19](decisions.md#decision-19)；12 已合入（#2061），33 已做完（[#2082](https://github.com/molis-ai/molis-work/pull/2082)：ONB-35～46 材料核对、大目录清点、疑似密钥保护、增量改范围、模型错误分类与重启接续，见[第 33 批收尾检查](batches/33.md#收尾检查)；本人验收记 [BL-batch33-acceptance](../../backlog/BL-batch33-acceptance.md)），36 做完 §3.9／3.11～12 的角色设置、生效与恢复（[#2111](https://github.com/molis-ai/molis-work/pull/2111)，方案 C；ROLE-14 本人验收记 [BL-b36-roles-acceptance](../../backlog/BL-b36-roles-acceptance.md)），35 在已有项目一轮加「AI 工具里的会话」来源（[#2123](https://github.com/molis-ai/molis-work/pull/2123)）；37 已交 §3.10 生成页面校验／隔离、方案 B 预览采用、版本恢复、人工修改保护与默认第一页回退（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，ONB-25～28、SPC-10～11，ONB-24 本人验收记 [BL-b37-generated-home-mainline-acceptance](../../backlog/BL-b37-generated-home-mainline-acceptance.md)）；38 的逐项采用、原主人写入、部分成功、继续与撤销覆盖 ONB-21/22/28～30 及 SPC-05/09 的设置路径，见[第 38 批证据](batches/38.md#收尾检查)；40 已交 ONB-47～48 的帮助入口与执行前事实（[#2204](https://github.com/molis-ai/molis-work/pull/2204)，准备返回接续归 45-1）。签名场景包升级归 45，体验记 [BL-b38-settings-adoption-acceptance](../../backlog/BL-b38-settings-adoption-acceptance.md) |
| [font-and-skin-system](../../font-and-skin-system/spec.md) | 横向能力（外观与语言）、体验与效果 | [14](batches/14.md)、[16](batches/16.md)、[56](batches/56.md)（现 [126](batches/126.md)）、[71](batches/71.md)（现 [126](batches/126.md)）、[127-4](batches/127.md#batch-127-item-4)（二元语言分支、写死区域与不走词典的出口） | 要决策：皮肤方向定样；资源／字体与维护条件（[决定 23](decisions.md#decision-23)）；首批语种已定：只做中文和英文（[需求书 §12](../../font-and-skin-system/spec.md#12-决策记录)，2026-11-04） |
| [state-machine-platform](../../state-machine-platform/spec.md) | 横向能力（共享核心）、底层与架构 | [26-7](batches/26.md#batch-26-item-7) 合同与词表、[26-8](batches/26.md#batch-26-item-8) 只报告门禁与文档；[47](batches/47.md) 兑现（启动核对、生命周期样板、`state_machines.list@1`／`get@1`、生成插件申报，[#2239](https://github.com/molis-ai/molis-work/pull/2239)）、[114-3](batches/114.md#batch-114-item-3) 预演（原 48）；迁移片进[统一待办](../../backlog/BL-state-machine-migration.md) | 26-7／26-8 随 [#2079](https://github.com/molis-ai/molis-work/pull/2079) 交付，沿 #1979 的 21 类家族。文档写回已确认，新增检查先只报告；第三方最终强制随市场开放（暂缓项） |
| [plugin-equal-standing](../../plugin-equal-standing/spec.md) | 底层与架构（合同、宿主装配、存储归属）、横向能力（项目指导、可信决定、要求认可、终端）、产品语义 | [44](batches/44.md)；片 3 在 [39-2](batches/39.md#batch-39-item-2)（已随第 39 批做完），片 4 在 [41-2](batches/41.md#batch-41-item-2)（已合入 [#2078](https://github.com/molis-ai/molis-work/pull/2078)）；平台要求认可能力在 [32-2](batches/32.md#batch-32-item-2)（已合入 [#2093](https://github.com/molis-ai/molis-work/pull/2093)，并在 39-2 接通通用决定入口） | 已决策：D1～D10、D6b（[决定 42](decisions.md#decision-42)）与 Option A 发布前 v1 拍平（2026-11-19）；第 44 批 8 项与 PEQ-01～10/12～17 已在 PR [#2155](https://github.com/molis-ai/molis-work/pull/2155) 完成并通过只读评审（见[第 44 批收尾检查](batches/44.md#收尾检查)），待合入与本人实物验收 PEQ-11 |
| [risk-plugin](../../risk-plugin/spec.md) | 产品线（风险插件） | [03](batches/03.md)、[17](batches/17.md)、[19](batches/19.md) | 17 已合入（#2058）：记录、总览、关联、复查与给 Work Brief 的公开来源（[第 17 批收尾检查](batches/17.md#收尾检查)）；19 已做完（#2077）：简报按公开来源读风险（WBR-17／18）；剩本人验收（RISK-06、RISK-09 的人工核对）与 [BL-risk-review-history-adopt](../../backlog/BL-risk-review-history-adopt.md) |
| [prologue-strategies](../../prologue-strategies/spec.md) | 横向能力（AI 运行时） | [41](batches/41.md)、[42](batches/42.md)、[61](batches/61.md)、[62](batches/62.md)、[91A](batches/91.md)、[63](batches/63.md)、[89-3](batches/89.md#batch-89-item-3) | 41 已合入（[#2078](https://github.com/molis-ai/molis-work/pull/2078)：Skill 选用的点名优先、自动／仅手动、依据与基础恢复；完整上游策略在 62）。SKL-17／18 跟到目录前后位、实际读取与成品增益，TOL-17 跟到选工具、参数和业务结果；交接见[实施顺序](dependencies.md#recall-delivery-order)。要决策：四份子策略整体评审（[决定 9](decisions.md#decision-9)）；引用声明的语义一致（[决定 16](decisions.md#decision-16)，已由[决定 70](decisions.md#decision-70)关闭注册硬拒仅留构建期警告） |
| [intelligent-surfaces](../../intelligent-surfaces/spec.md) | 横向能力（呈现与组合）、产品线（工作台、助理） | [03](batches/03.md)、[05](batches/05.md)、[15](batches/15.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[63](batches/63.md)、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[76](batches/76.md)、[83](batches/83.md)（现 [114](batches/114.md)、[121](batches/121.md)）、[114](batches/114.md) | 15 已合入（#2017）：组合服务 `horizontal/surfaces`、SDK 四种形态与读取协议、插件挂载位，首页、讨论、助理材料与等你共用一份组合（[第 15 批收尾检查](batches/15.md#收尾检查)）；剩本人验收（[BL-surface-home-acceptance](../../backlog/BL-surface-home-acceptance.md)）与 53 起各片；负责人（沿原安排至明确交接） |
| [work-mainline](../../work-mainline/spec.md) | 产品线（工作台）、横向能力（主线服务） | [03](batches/03.md)、[36](batches/36.md)、[37](batches/37.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[SRV-5](batches/srv-5.md) | 切换器已定（列表 2026-11-03；位置与展开方式按[决定 53](decisions.md#decision-53) ① 在窗口左上角「项目 › 事项」那一格，对齐[决定 66](decisions.md#decision-66) 个人空间置顶与 R21 右栏 IM）；36 已交主线第一片的合同与服务（[#2111](https://github.com/molis-ai/molis-work/pull/2111)，MLN-12～14／18／22，见[第 36 批收尾检查](batches/36.md#收尾检查)）；37 已交左上角切换器、就地新建、放进事项、整理主线、按事项工作台状态与每件事项主对话、轻量事项第一页与右栏「这件事的东西」（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，MLN-01～19／21～23，见[第 37 批收尾检查](batches/37.md#收尾检查2026-11-23pr-2288)；MLN-20 本人验收记 [BL-b37-generated-home-mainline-acceptance](../../backlog/BL-b37-generated-home-mainline-acceptance.md)） ；37 的逐项复验与本人验收状态见[独立复核修复](../../archive/b37-review-fixes/spec.md)。 |
| [work-line](../../work-line/spec.md) | 产品线（工作台、助理）、横向能力（事件登记、主线服务的线读取与安放、后台任务总表、呈现形态）、体验与效果 | [32](batches/32.md)、[36](batches/36.md)、[37](batches/37.md)、[53](batches/53.md)（现 [120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)）、[58](batches/58.md)、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)） | 32 已交第一片（[#2093](https://github.com/molis-ai/molis-work/pull/2093)，WLN-01～18、WLN-27～40；定样方案 E，用户 2026-11-14 定）；36 做了 WLN-21、22 的服务部分（MLC-09、10）与「放进另一件事项」服务（MLC-11）（[#2111](https://github.com/molis-ai/molis-work/pull/2111)）；37 已交 WLN-19、20、24 和 WLN-23 的事项范围与较早事件读取、按事项读线、事项来源事件及在办清单每行所属事项（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，见[第 37 批收尾检查](batches/37.md#收尾检查2026-11-23pr-2288)）；WLN-23 整条线的时间线与点击聚焦、WLN-25 和 26 随 53；三处已定项的改动用户 2026-11-12 已确认（[决定 38](decisions.md#decision-38)） |
| [screen-polish](../../screen-polish/spec.md) | 体验与效果、产品线（工作台、助理、Coding、设置、首页） | [36A](batches/36a.md)、[37](batches/37.md) | 36A 全部 7 项工程交付已合入 main：P0（[#2110](https://github.com/molis-ai/molis-work/pull/2110)）、设置页第一段（[#2127](https://github.com/molis-ai/molis-work/pull/2127)）、第一轮统一合入（[#2142](https://github.com/molis-ai/molis-work/pull/2142)）与合后修复（[#2190](https://github.com/molis-ai/molis-work/pull/2190)）、壳层对话批 36A-3（[#2218](https://github.com/molis-ai/molis-work/pull/2218)，`DESIGN.md` 已按 11-21 确认改完）、首页 36A-6（[#2232](https://github.com/molis-ai/molis-work/pull/2232)，[决定 61](decisions.md#decision-61)，POLISH-76～83）、Coding 后半 36A-4b（[#2233](https://github.com/molis-ai/molis-work/pull/2233)，[决定 62](decisions.md#decision-62) ④）、动效曲线收口 36A-7（[#2235](https://github.com/molis-ai/molis-work/pull/2235)，[决定 61](decisions.md#decision-61) ③、[决定 62](decisions.md#decision-62) ②）；POLISH-62～64 讲事项的部分（清单里的事项、换事项整页都换、页签按事项分）随第 37 批（[#2288](https://github.com/molis-ai/molis-work/pull/2288)）交付；余本人实物验收（POLISH-36、37、75 见 [BL-dialog-36a3-acceptance](../../backlog/BL-dialog-36a3-acceptance.md)；首页 POLISH-76～83 见 [BL-home-36a6-acceptance](../../backlog/BL-home-36a6-acceptance.md)；第 37 批见 [BL-b37-generated-home-mainline-acceptance](../../backlog/BL-b37-generated-home-mainline-acceptance.md)）与各拆出的 Backlog |
| [conversation-execution-ui](../../conversation-execution-ui/spec.md) | 体验与效果（流式动画、滚动物理、运行时热路径）、横向能力（Design System 原语、平台运行流合同、Agent Host 流）、产品线（助理、Coding） | [91（91A）](batches/91.md)（上游包未单换时并入 [62](batches/62.md)） | 按[决定 54](decisions.md#decision-54)、[决定 55](decisions.md#decision-55)与[决定 60](decisions.md#decision-60)拆段推进：共享流式/状态环/滚动底座原语（原 `91-1`，CUI-03～05、07 基础）已随 `91-0b`（[#2222](https://github.com/molis-ai/molis-work/pull/2222)，[收尾检查](batches/91.md#收尾检查)）提前合入；窗口 A 换包已由[决定 58](decisions.md#decision-58) 批准；余 `91-2`/`91-3`/`91-4` SSE 实时流与热路径按[决定 66](decisions.md#decision-66)排在第 111 批之后，其余前置见[91A 交付表](batches/91.md#交付与前置)。[CUI-10～13](../../conversation-execution-ui/spec.md#run-and-material-acceptance) 随 91-3／91-4 实施，CUI-09 待本人走查 |
| [product-experience-polish](../../product-experience-polish/spec.md) | 体验与效果（全产品视觉、文案、空间布局、行为反馈与轻动效）、横向能力（Design System／Plugin Frame／SDK 底座、统一列表—详情标准容器与标签组联动、共享样式零插件名剥离、生成插件渲染器、开发指引与创作台 Skill）、产品线（入口、账号、市场、侧栏、IM、Artifacts、Sessions、23 现役内置插件与 4 个官方订阅源集成） | [91（91A）](batches/91.md)（`91-0a`/`91-0b` 已合、`91-0c` 底座与片 1、`91-4` 增补与片 2）、[91B](batches/91b.md)（全产品表面收口、片 3 样式迁回与片 4 确定性底线门禁）、[101](batches/101.md)（提前抢修 5 个真 P0 与 4 个文档壳微交互补挂） | 与 `conversation-execution-ui` 合并为紧邻双段，不等 38～89；显式剔除 44-7 已删桌面胶囊（[决定 55](decisions.md#decision-55)、[决定 58](decisions.md#decision-58)、[决定 60](decisions.md#decision-60)、[决定 63](decisions.md#decision-63)、[决定 64](decisions.md#decision-64)、[决定 65](decisions.md#decision-65)）。`91-0a`（[#2221](https://github.com/molis-ai/molis-work/pull/2221)）与 `91-0b`（[#2222](https://github.com/molis-ai/molis-work/pull/2222) + [#2230](https://github.com/molis-ai/molis-work/pull/2230)）已交付设计 Skill、四套皮肤与 F1 字体、UXP-01～05 共享底座、组件板 93 节、设置页 30 页 P5 统一与 UXP-11 开发指引（[收尾检查](batches/91.md#收尾检查)，本人实物验收记 [BL-b91-0b-acceptance](../../backlog/BL-b91-0b-acceptance.md)）；`91-0c`（UXP-15～18）统一列表—详情标准舞台容器（`.mw-stage-list-detail`）与标签页联动，并与 `91-4`、`91B-1`～`91B-4` 按四段切片正式承接 `BL-b44-shared-styles-plugin-names`（UXP-19，剥离 22 个共享样式模块中全部插件专属类名、压降首屏共享 CSS 并在 `plugin-styles.mjs` 焊死防回流门禁）；`91B-4` 改门禁前复核清单，[UXP-20～28](../../product-experience-polish/spec.md#surface-composition-acceptance) 分别归 91B-1～3，91B-4 汇入 UXP-14 本人实物走查 |
| 全仓体检与 Harness 红队终校横向修复（[决定 57](decisions.md#decision-57)、[决定 58](decisions.md#decision-58)） | 底层与架构、横向能力（门禁、前端壳层、沙箱/Tauri、存储/调度、非 Agent AI、审批安全） | [100](batches/100.md)、[101](batches/101.md)、[102](batches/102.md)、[103](batches/103.md)、[104](batches/104.md)、[105](batches/105.md) | 不砍任何既有批次、不做大规模拆迁、100% 保留全部 AI Harness & RSI；`100`～`105` 按各自真实前置推进、不等 `38～89`；`100-2` 改门禁/CI 红线先审批清单，[90](batches/90.md) 统一对账 |

**字体、皮肤与语言分五段**（[实现方案](../../font-and-skin-system/implementation-plan.md) 第 11 节）：

| 段 | 做什么 | 去处 |
| --- | --- | --- |
| A 合同与共享文件工具 | 文件格式、文字引用、快照与资源协议进 UI 与插件合同；SDK `/ui` 与共享工具；从现有值提出完整的基线文件 | 1·D（合同先行，赶在 M1 之前） |
| B 基线与真实切片 | 宿主一侧、首屏、共同组件与规格板、Soft 与 Folio、字体，加一个插件的切片，在隔离 Home 的真实工作台上验 | 1·D（16）；方案里创作台那一片挪进创作台重做（阶段 4），因为创作台本轮不迁 |
| C 全入口与文案转换 | 现存插件、嵌入、稳定键、目录与状态、公开 SDK；各包分头准备，整合后一次切换 | 1·D（16）：B 段验完即一次切换（用户 2026-11-03 定前移，不按插件逐个切），翻译余项一起清；前提是防腐线的 PG-070、PG-071 已落；此后新入口直接按新格式写 |
| D 自定义与助理 | 编辑、导入、库、校验、预览、应用、撤销、恢复；助理的制作 Skill | 3·D |
| E 整体交付 | 全量回归、所有入口、发行物与手册；真实 Home 的存量维护（先备副本，动手前弹窗问） | 3·D 末 |

动作文字与结果摘要（FSS-40、FSS-41）你 10-23 定暂不实现。语言覆盖和翻译缺口记在该 spec 的 §6.1，随 C 段一起收。按实现方案 §12.2，14 先给资源登记／预算方案与实测节省，16 前确定 Folio 真实字体及分发依据；中英文完整覆盖（首批语种已定：只做中文和英文，[需求书 §12](../../font-and-skin-system/spec.md#12-决策记录)，2026-11-04），额外语种未指定就保留未指定，不能宣称完成。新增资源／门禁和真实 Home 文案转换分别沿原批准边界，71 核最终发行物；这些待决只暂停依赖的部分（[决定 23](decisions.md#decision-23)）。

**智能呈现怎样接进来。** 按 [intelligent-surfaces](../../intelligent-surfaces/spec.md) §13 的四片排，前两片只用确定组合，不等模型、技能包或采集：

1. **1·C1/C3/D/B/E，A 落对话那处**：
   - C1 在 05 先交呈现声明和组合服务的公开合同，在 Manifest 里自成一段声明（[轨道规则](tracks.md#section-5) 1）；作者和平台共用的声明校验工具放 SDK。14 的文字合同就绪后，C3 在 15 建独立 `horizontal/` 组合服务包，确定组合在该服务内完成，宿主只装配；服务先于本批各位置与插件消费者，均排在 M1 之前；
   - D 做名字片、行、卡片、速览四种形态与组件板「呈现形态」一节，和 Work Brief、基础首页要的公共呈现组件是同一套，与 1·C/D 那份公共来源／呈现一起设计，不做两套；
   - Goals、Inbox 的声明在 E，Coding 的声明在 B；
   - 对话里的对象引用由 A 落（规则 7）；项目讨论（`packages/im-ui`，不归任何轨道独占）和等你随 D 落。
2. **2·D/E，A 接决定请求与验收卡**：
   - D 做活卡、嵌入、证据链、交接卡、决定请求、验收卡，以及首页、Shelf 与插件之间的挂载位；
   - E 补 Pages、Dataset、待办、Feed、工作流程的声明；
   - 决定请求与验收卡接 2·C 的显式人审合同和个人助理的逐项交付与返工，由 A 接进对话；
   - 证据链读 2·C 接通的采集与历史；
   - 声明里的显示文字从第一片起就用 `ui.messages` 的稳定键，C 段切换窗口里 E 不改这些声明（规则 3）。
3. **3·C2/C3/A/E**：
   - C3 在 64 扩展 15 已有的组合服务，助理组合经 C2 的 `horizontal/agent-host` 调模型；不新开第二套组合服务或把确定组合搬回 SDK；
   - 跨插件与 MCP、Skill 的操作面要等技能包与 MCP、Tool 两份策略，并与 3·A 主动助理用同一份交付体验；
   - 外部 Agent 读到的文本形态随动作目录一起出；
   - 3·C 的端到端评测接住「呈现、采用、纠正」；
   - 其余插件的声明在 3·E 补完。
4. **3·D/E 到阶段 4**：
   - 生成插件与创作台声明呈现，要等创作台与生成插件迁到 Plugin Runtime（图中 PBR）；
   - 操作面保存成视图或生成页面，复用 2·C 的生成页面运行时；
   - 导出形态和创作台整体升级一起在阶段 4 收尾。

每片落完，按该 spec §14 的 IUI 编号验收；`[人工]` 几条在每片末尾的本人验收单里。

<a id="section-3-4"></a>

### 重做、场景与团队需求

同步与团队的模块入口：[同步复制](../../../docs/modules/sync-replication.md)、[身份与访问](../../../docs/modules/identity-team-access.md)；实现与覆盖开工时核回。

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| [Sessions 重做](../../sessions-rebuild/spec.md)（BL-177） | 产品线（Sessions）、横向能力（会话历史与控制） | [22](batches/22.md)、[34](batches/34.md)、[35](batches/35.md)、[60](batches/60.md)（现 [115](batches/115.md)） | 22（合同与标本）与 34（历史发现、读取、搜索、自动归属与建议及工作台界面；本人验收见 [BL-b34-sessions-acceptance](../../backlog/BL-b34-sessions-acceptance.md)）已交付；35 交引导接入已有会话（SRB-09，以项目 AI 身份经公开动作读、许可由本人在引导里开，[#2123](https://github.com/molis-ai/molis-work/pull/2123)）；60 待推进（控制与交接交互仍按[决定 11](decisions.md#decision-11)） |
| 首日旅程（产品建议 A6、I1、I10） | 产品线（引导） | [04](batches/04.md)、[45](batches/45.md)（现 [118](batches/118.md)） | 要决策：界面定样（并入 Onboarding，不另建需求） |
| [插件创作工作台升级](../../plugin-builder-upgrade/spec.md)（BL-377）；BL-010、035、306；BL-040、055、113、114、125、132、245、373、551、712 与 BL-341 的创作台部分 | 产品线（创作台）、横向能力（场景组装） | [03](batches/03.md)、[47](batches/47.md)（产物只走签名包、创作台归平台 `horizontal/plugin-studio`，[#2239](https://github.com/molis-ai/molis-work/pull/2239)）、[114](batches/114.md)（2026-11-29 合并 48、68、72、73-A、77、78、82、83-A，[决定 71](decisions.md#decision-71)） | 要决策：合同与交互（该 spec 第 7 节）；原负责人保留 |
| [团队协作首版](../../team-collaboration/spec.md)（产品建议 I8；BL-071、BL-013） | 产品线（团队）、横向能力（同步与实时编辑）、底层与架构 | [SRV-1](batches/srv-1.md)、[SRV-3](batches/srv-3.md)、[SRV-4](batches/srv-4.md)、[SRV-6](batches/srv-6.md) | 要决策：服务端批何时开工（[决定 24](decisions.md#decision-24)）；协作协议与细粒度规则（[决定 11](decisions.md#decision-11)） |
| [团队记忆](../../team-memory/spec.md)（BL-022） | 产品线（团队）、横向能力（记忆） | [SRV-1](batches/srv-1.md)、[SRV-4](batches/srv-4.md)、[SRV-7](batches/srv-7.md) | 要决策：随服务端批开工（[决定 24](decisions.md#decision-24)）；形成、融合与使用策略（[决定 11](decisions.md#decision-11)）；所需 Memory 已具备且原暂停解除 |
| 分享做法与成品（产品建议 G3、I2） | 横向能力（导入导出） | [70](batches/70.md)（现 [123](batches/123.md)）、[114-5](batches/114.md#batch-114-item-5)（原 73-A）、[73](batches/73.md)（整份 Home） | 直接做；公开页与市场仍暂缓 |

<a id="section-3-5"></a>

### 发布与系统集成

发布原要求见 [C 端 M1／M2](../../archive/repository-anti-corruption/c-end-readiness.md)，本表不另设发行门槛。只为对外发行的事 2026-11-14 起在[发行批](release-batch.md#release-batch)（[决定 45](decisions.md#decision-45)），开工由你定；发行时才换的值收在 [26-9](batches/26.md#batch-26-item-9) 的发行配置里。

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| 签名与公证（BL-021；产品建议 A1） | 发布、系统能力 | [26-9](batches/26.md#batch-26-item-9)（三档配置、检查和开发签名）、[REL-1](batches/rel-1.md)、[REL-2](batches/rel-2.md) | 配置与开发签包随 [#2079](https://github.com/molis-ai/molis-work/pull/2079) 交付。要决策：凭据接入（你办）；现有个人 Apple 账号已定 |
| [升级持续可用 U0～U7](../../archive/upgrade-continuity/spec.md)；BL-413、BL-487 随真实 Home 重建核回；原 BL-581／583 的旧目录维护已随 2026-11-07 的整体备份与搬开完成；BL-157 已移出 Backlog | 底层与架构、升级 | [02](batches/02.md)、[05](batches/05.md)、[25](batches/25.md)、[26](batches/26.md)、[113](batches/113.md)、[REL-4](batches/rel-4.md)、[REL-5](batches/rel-5.md)、[73](batches/73.md)、[SRV-8](batches/srv-8.md) | 2026-11-28 [决定 70](decisions.md#decision-70) 覆写：第 `113-2`/`113-5`/`113-8` 批彻底删除插件版本号体系、8 个插件升级文件、22 个休眠 Home/SQLite 升级连续性文件与重型恢复日志，仅留 ~250L 最小 `C-12` 护栏、~350L 轻量 SQLite 热备/APFS 克隆（`D-57`）与可选插件迁移工具包，同时严守 `D-40` B 保留桌面二进制全屏更新确认页本体 |
| 运行条件：常驻、休眠后补跑、错过的怎样显示（产品建议 A5；BL-030、BL-645、BL-352） | 发布、系统能力 | [25](batches/25.md) | 直接做 |
| 对外许可口径（产品建议 A4，在官网仓库） | 发布、系统能力 | [02](batches/02.md) | [A4](decisions.md#policy-a4) 文案已合入官网 main。用户 11-04 决定，官网正式发布与线上验收留到产品完整开发后安排 |
| 原生组件随包预置与首次自检（产品建议 H14） | 发布、系统能力 | [REL-2](batches/rel-2.md)、[54](batches/54.md)（现 [120](batches/120.md)）（开发阶段用本机已装组件） | 直接做 |
| 「需要你」的菜单栏角标与系统通知（产品建议 B3），连同 Attention 还没有的稍后提醒与定时唤醒（[attention-resumption](../../../docs/modules/attention-resumption.md)） | 发布、系统能力 | [56](batches/56.md)（现 [125](batches/125.md)） | 要决策：界面定样 |
| [合同兼容起点](../../../docs/system/CONTRACT-CHANGES.md)：M1 外发时记录版本、日期与提交 | 发布、系统能力 | [REL-5](batches/rel-5.md) | 要决策：M1 的范围（[决定 18](decisions.md#decision-18)） |
| 在别的应用里选中送进 Work：macOS App Intents、服务菜单、快捷指令（产品建议 F3） | 发布、系统能力 | [75](batches/75.md)（现 [119](batches/119.md)） | 直接做 |
| 本机诊断（C-5A，M1）：结构化脱敏日志、落盘／轮转、Node／Rust 崩溃捕获、发布符号与诊断包 | 发布、系统能力 | [REL-3](batches/rel-3.md)、[REL-5](batches/rel-5.md) | 直接做：本机能力核回后补缺；日志端口沿 BL-812 决定，不等联网方案 |
| 自动更新、定时在线备份、可选崩溃上报（M2；BL-115；自动更新 2026-12-04 按[决定 82](decisions.md#decision-82)提前进 M1） | 发布、系统能力 | [SRV-8](batches/srv-8.md)；自动更新在 [`REL-4-D`](batches/rel-4.md#rel-4-item-4) | 要决策：服务端批何时开工（[决定 24](decisions.md#decision-24)）；账号与服务你办 |
| 经同意、存在本机的使用统计（产品建议 I9；BL-169），建在工作记录上 | 发布、系统能力 | [75](batches/75.md) | 直接做 |

**升级后持续可用怎样接进来。** [upgrade-continuity](../../archive/upgrade-continuity/spec.md) 承诺：装上新版本后，旧 Home、库、插件和保存的引用都接着能用。用户 11-02 同意，库的升级链从统一起点（真实 Home 清空重建、各库回到第 1 版）起算，不等 M1；动作与 Manifest 仍按[对抗式审查台账](../../../docs/reviews/adversarial-review-2026-11-01.md) N35 的决定，阶段一在原版本上直接改，从 M1 起开过渡期。分八片：

2026-11-05 一骏确认，[第 02 批③的版本归一与清理](batches/02.md#origin-reset-preflight)在隔离候选上立即实施和验证。真实 Home 的切换及 U0 起点仍按维护清单的现场前置登记。

1. **阶段 0（C1）——U0 规则。** 与版本归一、真实 Home 重建同一批，改合同变更流程 §3 第 4 条、`AGENTS.md`、c-end-readiness C-2 的起点。
2. **阶段 0 末到 1 前段，统一起点后第一次改库结构之前必须就位：**
   - **U1 升级链机制（C1，`packages/storage`）：** 宿主启动与打开库的那几处按规则 4 一起落；
   - **U2 金样 Home 与回放（C1 写回放，F 管发版留金样）：** 样本准备与 U1 设计可并行，实现由 C 轨写手按 storage 共用文件排队，门禁等 U1 合入后再打开。
3. **阶段 1 后段：**
   - **U3 按主人隔离、较新的库只拒绝这一个（C1 与 D）**；
   - **U4 插件声明升级段（C1）：** [26-5](batches/26.md#batch-26-item-5) 随 [#2079](https://github.com/molis-ai/molis-work/pull/2079) 交付，使用已签名插件包的安装确认和现有 U3 失败说明。
4. **阶段 2，M1 之前就位：**
   - **U5 合同过渡期（C1；A、E 接各自的保存引用；发行批 REL-4）：** M1 当天生效，可独立设计；实现与 U1～U4 按同一份合同快照排队；
   - **U6 演练与回退（F；发行批 REL-4）：** M1 的前置，与签名公证同在 F 轨；「回到上一版」已在 25-3。
5. **阶段 3：**
   - U6 接自动更新（发行批 `REL-4-D`，原 `SRV-8-A`）；
   - **U7 整份导出与导入（F 与 C1）：** 和引导的完整导入导出一起。

依赖：U0 → U1 → U3、U4、U6 → M1；U2 样本可与 U1 设计并行，回放依赖 U1；U5 没有等待 U1～U4 全部完成的功能依赖，但共享合同与实现不能并写，M1 前会合。换包窗口（规则 2）要先过金样回放；个人同步（服务端批）的协议要接受上一版客户端。

<a id="section-3-6"></a>

### 体验债与插件小功能

| 原需求／来源 | 类型 | 对应批次 | 决策 |
| --- | --- | --- | --- |
| [产品建议第一批](../../../docs/product-operations/产品优化建议.md)；Feed 失败提示露原码与两个提示框 BL-094、添加来源的按钮与默认源 BL-095、露内部值 BL-096、首次打开慢 BL-097、Inbox 刷新整页重画 BL-131、刷新失败少一句 BL-134、过程文字露内部标识与夹英文 BL-091、BL-103、窄屏面板盖住确认卡 BL-102、Jelly 日程被叫成文件 BL-092、搜索结果在指针下移动 BL-112、记忆开关的说明（产品建议 H23）、出网清单（H18）、灵光把「不可信」声明写在用户可改的指令里 BL-183、#784 QA 记录里还开着的 QA-029～034（#784 合入时把它新加的 BL 号改到不和现有的撞） | 体验与效果、产品线（各插件） | [27](batches/27.md) | 直接做：独立片，照组件板已有控件改 |
| [产品建议第二批](../../../docs/product-operations/产品优化建议.md)；按月/季/年重复（H10、J3）、在等的按人分组与等了几天（J2、J4）、Dataset 汇总行与追加行（H12、H21）、问卷存成数据表后自动追加（H15）、没连 TypeSafe 时的判断规则（H13）、Dataset 大数据性能（harness R9）、Shelf 轮盘与快捷键 BL-053、「以上期要求新建一期」（D1；先用现有能力连做两期，摩擦成立再做）、待办整理准确率的样本集（J1）、工作流的查询类步骤 BL-043、项目资料的旧 Office 格式与关窗不停下载 BL-397、BL-398 | 体验与效果、产品线（各插件） | [43](batches/43.md)（现 [117](batches/117.md)、[123](batches/123.md)）、[55](batches/55.md)（现 [118](batches/118.md)、[119](batches/119.md)、[123](batches/123.md)、[124](batches/124.md)、[125](batches/125.md)） | 直接做：独立片，照组件板已有控件改 |
| [产品建议第三批](../../../docs/product-operations/产品优化建议.md)；本机规则版脱敏（H9）、Gmail 附件与全文（H11、H19）、PPT 图片与图表（H16）、Pages 个人模板（H17）、YouTube 字幕（H20）、固定版之间的逐段差异（D6）、出处一路跟到底（D3）、材料变了哪些结论要重看（D2；先做 Cognia 内部的只读清单）、导出 Word 与按固定版导出（D4）、规划方法扩行业 BL-056 | 体验与效果、产品线（各插件） | [70](batches/70.md)（现 [123](batches/123.md)、[124](batches/124.md)） | 直接做：独立片，照组件板已有控件改 |

<a id="section-3-7"></a>

### 平台小项与审查来源

| 来源 | 对应批次／条件 | 决策 |
| --- | --- | --- |
| 翻译：BL-118、BL-455～457、BL-459～464、BL-545、BL-546、BL-567 | [16](batches/16.md)、[56](batches/56.md)（现 [126](batches/126.md)） | 直接做 |
| 写后检查：BL-160、BL-171、BL-220、BL-390，以及 BL-302 | [24](batches/24.md)、[31](batches/31.md) | 直接做 |
| Prologue 上游：BL-031、BL-137、BL-172、BL-173、BL-175、BL-176 | [31](batches/31.md)、[62](batches/62.md)；最近的实际换包窗口 | 直接做 |
| 记忆误记与默认：BL-037、BL-093 | [24](batches/24.md)、[31](batches/31.md)；[Memory 去向](#memory-paused) | 直接做 |
| 模型能力：BL-089、BL-104 | 沿“模型能力问题不打补丁”，不单独排 | 直接做 |
| [术语表](../../../docs/system/GLOSSARY.md) §5～6 的 R-A／R-B／R-C 与文档旧称 | [02](batches/02.md)、[27](batches/27.md)；R-A 按所在包改；R-B1～8 不做，R-B9 存量随真实 Home 重建、不迁移 | 直接做 |
| 助理对外用词（H4）：工作、工作简报、任务、受托工作、子工作 | [10](batches/10.md)；实施前定并写术语表 | 要决策：用词在 10 开工前定，写进术语表 |
| 工程流程：W2-16 与新成员从零上手（[并行开发 §12](../../../docs/system/PARALLEL-DEVELOPMENT.md)） | [02](batches/02.md)；不占产品轨道 | 直接做：所在批次的主会话做 |
| [对抗式审查台账 R1～R8／N1～N56](../../../docs/reviews/adversarial-review-2026-11-01.md)、版本归一与重复调用整治 | [01](batches/01.md)、[02](batches/02.md)、[05](batches/05.md)、[06](batches/06.md)、[07](batches/07.md)、[27](batches/27.md)、[47](batches/47.md)、[56](batches/56.md)（N22 余片）；N12／N14 先定主人／合同，N3／N16 范围已定，分别在 27／06 实施；#1727 实际采用先核回，N56 与宿主首片同 PR；[PR 对照](requirement-prs.md#recent-requirement-prs) | 要决策：N12 文档记录协议归谁、N14 版本字段的合同、N47 由 Runtime 主人定；N34 复位 0.1.0 前你先删 GitHub 旧 release 与 tag；其余按台账已定的做 |

<a id="section-3-8"></a>

### BACKLOG 其余条目

<a id="backlog-dispatch-22"></a>

2026-11-18 确认的 22 条可独立实施工作如下。正式映射以此表和对应交付行核回，原 BL 记录实施状态与验收。

| 来源 | 范围 | 执行项 | 依赖与未决 |
| --- | --- | --- | --- |
| [BL-959](https://github.com/molis-ai/molis-work/blob/ec2620d916523def9ac8cf9450da50bebac3c393/specs/backlog/BL-959.md) | 步骤报告作者 | [53-1](batches/53.md#batch-53-item-1)（现 [`120-3`](batches/120.md#batch-120-item-3)） | 随 [#2193](https://github.com/molis-ai/molis-work/pull/2193) 合入，BL 已结清；53-1 其余照旧 |
| [BL-knowledge-restore-partial-catalog](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-knowledge-restore-partial-catalog.md)、[BL-tests-umask](https://github.com/molis-ai/molis-work/blob/d5dd1fbb6aec214c743e34fba9434f7f131ae6f1/specs/backlog/BL-tests-umask.md) | 离线恢复两项回归 | [73-3](batches/73.md#batch-73-item-3) | 两项离线恢复切片均已合入（#2171 等）并销号，U7 单独验收 |
| [BL-586](../../../docs/backlog-removed.md) | 安装身份与视图 | [47-1](batches/47.md#batch-47-item-1) | 已交付（[#2239](https://github.com/molis-ai/molis-work/pull/2239)，范围「Home 一份＋项目一份」，用户 2026-11-22 定）；同一范围仍只装一家，另记待办 |
| [BL-973](https://github.com/molis-ai/molis-work/blob/80fab4017eb064684f9422209e2ab8f1d0335b17/specs/backlog/BL-973.md)、[BL-980](https://github.com/molis-ai/molis-work/blob/27b46f17ab93dabdb75a4a80e665aa5d1b2ca05d/specs/backlog/BL-980.md)、[BL-1017](https://github.com/molis-ai/molis-work/blob/80fab4017eb064684f9422209e2ab8f1d0335b17/specs/backlog/BL-1017.md) | 文档与测试小修 | [92-1](batches/92.md#batch-92-item-1)、[92-2](batches/92.md#batch-92-item-2)、[92-3](batches/92.md#batch-92-item-3) | 三项分别由 #2144、#2145、#2146 合入 |
| [BL-1006](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-1006.md)、[BL-browser-socket-close-pending-bind](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-browser-socket-close-pending-bind.md) | 关闭页面与连接 | [93-1](batches/93.md#batch-93-item-1)、[93-2](batches/93.md#batch-93-item-2) | 分别随 [#2148](https://github.com/molis-ai/molis-work/pull/2148)、[#2149](https://github.com/molis-ai/molis-work/pull/2149) 合入，两条 BL 已结清 |
| [BL-feed-sql-driver-name](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-feed-sql-driver-name.md)、[BL-feed-run-now-missed-again](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-feed-run-now-missed-again.md)、[BL-missed-runs-never-expire](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-missed-runs-never-expire.md) | Feed 与错过任务 | [95-1](batches/95.md#batch-95-item-1)、[95-2](batches/95.md#batch-95-item-2)、[95-3](batches/95.md#batch-95-item-3) | 第 95 批一个 PR 完成，三条 BL 已删 |
| [BL-375](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-375.md) | 多插件共用材料类型 | [98-1](batches/98.md#batch-98-item-1) | 98 已交（本批 PR，验收 BL375-01～07 见 [98.md](batches/98.md#batch-98-progress)） |
| [BL-coding-changeset-deleted-kind](https://github.com/molis-ai/molis-work/blob/b428472f46/specs/backlog/BL-coding-changeset-deleted-kind.md) | Coding 删除清单 | [99-1](batches/99.md#batch-99-item-1) | 99 已交（[#2207](https://github.com/molis-ai/molis-work/pull/2207)，验收 DEL-01～08 见 [99.md](batches/99.md#acceptance)）；命令删除留 [BL-coding-command-path-receipts](../../backlog/BL-coding-command-path-receipts.md) |


保留编号用于核回；历史已交项先找实际成果，不重新实现。每项实现与验收仍由原需求及所在包负责。决策：直接做，按轨道填空；工程流程由所在批次的主会话做；BL-128 已随[决定 70](decisions.md#decision-70)关闭并入[墓碑](../../../docs/backlog-removed.md)（仅留构建期警告，覆写[决定 16](decisions.md#decision-16)）。

| 来源组 | 条目 | 批次／条件 |
| --- | --- | --- |
| 随防腐线收 | BACKLOG §8 全部：BL-080、081、085、086、088、117、121～124、127、324、531、532、635、637～639、646、647、657、680、695；§5、§7 里挂着防腐切片或 PG 的：BL-072、130、136、178、375、378、381、382、386、500、505、507、508、520、522、525～527、530、550、568、575～577、579～582、584、586～589、616、617、619～623、625～628。其中 BL-130 随 W6-03 的 Skill 重写一起核；11-03 新加进 §8 的 BL-927、928、930～944 与 §1 的 BL-929 同样在内，逐条去处写在 [02](batches/02.md) 第 1、3 项 | [01](batches/01.md)、[02](batches/02.md) |
| A 助理与输入 | BL-033（确认卡与建议卡的 Tab 顺序，2026-11-30 走查并修好运行后卡头被推出可见区，已删除）、BL-393（输入法用例，已随 T-044 做完）；BL-032（只说不做时续做一次）、BL-042（真实模型跑搜索）；BL-038（动态交互的待定参数）、BL-101（侧栏浏览器的输入） | [10](batches/10.md)、[32](batches/32.md)、[64](batches/64.md)（现 [117](batches/117.md)、[120](batches/120.md)、[121](batches/121.md)、[122](batches/122.md)） |
| B Coding | BL-246（问卷回执一闪而过）、BL-310～313（QA-009～012 的真实链路证明）、[BL-566 已落实](../../plugin-recent-and-artifact-read/spec.md)（成果正文的读取边界）；BL-051（子任务预算与重试）、BL-182（重试记成本人的补充）、BL-222（命令结局与步骤进度）、BL-540（判断一轮被切断的时间界限）已在 33 做完（实物走查见 [BL-batch33-acceptance](../../backlog/BL-batch33-acceptance.md)）；BL-141（Coding 客户端翻译）已做（11-04 提前作为 B 轨真缺陷做掉，键仍是现行的 `coding.*`，16 的 C 段照常一起切换） | [12](batches/12.md)、[16](batches/16.md)、[33](batches/33.md) |
| C 平台与 Prologue | BL-323（`remember` 待认可时的工具结果）、BL-367（插件 `stop` 钩子没有时限）、BL-569（安全不变量门禁漏扫 e2e 用例）已在 27 做完、BL-392（Runtime 显示名散在几处）；BL-371（运行时能力加会话间发信，随子代理）、BL-034（没接的 Prologue 能力，按窗口清单逐项挑）；BL-052（五家原生 Agent 实操，随 Sessions 重做）、BL-128（引用声明的语义一致性，已随[决定 70](decisions.md#decision-70)取消注册硬拒仅留构建警告并入[墓碑](../../../docs/backlog-removed.md)） | [24](batches/24.md)、[27](batches/27.md)、[31](batches/31.md)、[60](batches/60.md)（现 [115](batches/115.md)）、[62](batches/62.md)、[113](batches/113.md) |
| D 外观与语言 | BL-041（无项目时没有搜索入口）、BL-138（窄问卷卡的标题）已在 27 做完、等你看实物（[BL-batch27-acceptance](../../backlog/BL-batch27-acceptance.md)），BL-543（设置地址把查询参数原样带过去）、BL-544（侧视图插件框没加载完就能点）已在 27 核回；BL-139（「开始」译成 Started）随 C 段 | [07](batches/07.md)、[16](batches/16.md)、[27](batches/27.md) |
| E 插件 | BL-129（首页事项不分撤不回，随情境 W4）；BL-039（片段级动作只有四个插件提供，随 W5、W6） | [46](batches/46.md)（现 [118](batches/118.md)、[119](batches/119.md)）、[69](batches/69.md)（现 [119](batches/119.md)） |
| F 首次使用与发布 | BL-106、BL-107（引导里的项目简介与后台继续，随 onboarding-coverage）、BL-108（MCP 启动器找不到 Home 的服务；已随第 25 批 #2034 做完，编号不复用）；BL-110（桌面里管理项目导航卡住）、BL-126（维护六收尾核对，随真实 Home 维护） | [04](batches/04.md)、[25](batches/25.md)、[26](batches/26.md)、[45](batches/45.md)（现 [118](batches/118.md)）、[57](batches/57.md) |
| 服务端批（[服务端批](server-batch.md#server-batch)） | BL-070（Outbox，随同步合同） | [SRV-1](batches/srv-1.md) |
| 工程流程（不归轨道） | BL-142、BL-143、BL-412（偶发失败的用例）、BL-565（共享核心 PR 的全量证据进 required CI）、BL-328（真实模型小评测的命令，已在 [30](batches/30.md) 落地 `pnpm eval:run` 并收口删除） | [02](batches/02.md)、[30](batches/30.md) |
| 平台能力通用化（11-14 审查） | [审查报告](../../../docs/reviews/platform-capability-audit-2026-11-14.md) 的 10 项：接收声明、对象引用与打开、后台工作状态、「等你」来源、设置声明、对话附件、数据分段、重复规则、起步入口、按角色发现 | [32](batches/32.md#batch-32-platform-audit)、[35](batches/35.md#batch-35-platform-audit)、[38](batches/38.md#batch-38-platform-audit)、[44](batches/44.md#batch-44-platform-audit)、[52](batches/52.md#batch-52-platform-audit)、[56](batches/56.md#batch-56-platform-audit)；消费者见[依赖](dependencies.md#section-4-1114-platform) |
| 11-03 补点名 | BL-880：Feed 投影随 #1725 迁回插件，门禁改动用户 2026-11-04 确认接受，07-3 已完成；BL-900：05 区分非持久编辑器字段与持久化结果合同后整理，原 R-B 不改决定保留；BL-925：已随 2026-11-22 [决定 66](decisions.md#decision-66) 废除 `dual_instance` 正式退役删除（见 [已删除 BL 墓碑](../../../docs/backlog-removed.md)） | [05](batches/05.md)、[07](batches/07.md) |
| 11-22 特殊逻辑平民化与统一工作分区 | [特殊逻辑平民化](../../plugin-specials-demotion/spec.md)（`PSD-01～08`）、[统一工作分区](../../unified-partition-plugins/spec.md)（`UPP-01～37`）、[合并实施总纲](../../plugin-specials-demotion/implementation-plan.md)：Shelf 收归纯平台 `modules/shelf`、删旧 Alchemist、官方集成驱动化、20 个平等分区插件、星型版本化 Push、Clean v1 与 G1～G5 门禁（[决定 66](decisions.md#decision-66)） | [44B](batches/44b.md)（已合入）、[44C](batches/44c.md)（已合入 #2333）、[106](batches/106.md)～[111](batches/111.md)（[109](batches/109.md) 已合入 #2360、#2371）；第 44C 批的发行者决定、资源登记及分项实测见[44C 收尾与整改记录](batches/44c.md)。 |
| 11-25 退役 `jelly-whisper` 与 Jelly 瘦身分表 | 删除 `jelly-whisper` 音视频转写与 626 MB WhisperKit 模型链（结清 `BL-122`／`BL-398`）、更名 `molis-material` 补 `ja-JP` OCR；`Jelly` 瘦身为 4 张关系表（日历日程＋极简随手记，清退私有 AI 拆解与 `JellyCommand`）（[决定 68](decisions.md#decision-68)）。后续复验见[收尾记录](batches/112.md#batch-112-closeout) | [112](batches/112.md)（已合入 #2337、#2338）、[54](batches/54.md)（现 [120](batches/120.md)）、[90](batches/90.md)、[108](batches/108.md)、[111](batches/111.md)、[89](batches/89.md)（现 [119](batches/119.md)、[120](batches/120.md)）、[REL-2](batches/rel-2.md) |
| 11-03 补点名（连接器与门禁） | BL-914（安全不变量门禁核对「代码」列点名的文件存在、证据片段出现在点名的测试里，与 BL-569 同片）、BL-919（Feed 的测试夹具与 e2e 改按记录绑定驱动账号来源，只动测试）、BL-920（连接用途报告显示插件名、槽的用途说明和项目名）：27，三项已做完；BL-917（Feed 的目录连接器账号来源，如 Notion）：原实现随 [#2133](https://github.com/molis-ai/molis-work/pull/2133)合入，现行可用路径见[矩阵 G-02](../../assistant-service-connections/service-matrix.md#g-02) | [27](batches/27.md)、[61](batches/61.md) |
| 11-02 补点名 | PG-011、PG-017 的 BL-491、493、710～714、916 已在 01 [核回](batches/01.md#baseline-01)；BL-814 已在 02 [核回夜间耗时](batches/02.md#r72-timing)；BL-701、910、915、918（沙箱包的可选权限、终端、卸载、生图上限）、BL-901（插件包 `./contract` 的 API 快照）、BL-911（委托调用的受众）、BL-913（终端记录的坏值）已在 27 做完，BL-910、915 等你看实物；BL-812（平台包吞掉的错误）收归发行批 [REL-3](batches/rel-3.md)；BL-692～694（外部集成，随服务接入收尾）；BL-912（Home 包在标签条上的图标）；BL-803、819、821（Goals 认本人、读坏时的报错）已在 27 做完 | [01](batches/01.md)、[27](batches/27.md)、[61](batches/61.md)、[62](batches/62.md)、[REL-3](batches/rel-3.md) |
| 11-28 全仓体验瘦身、不干涉原则、平台-插件彻底解耦、插件彻底大一统、默认长期权限收口与开发规范前移 | [全仓体验瘦身、插件大一统与统一长期权限服务层总规范](../../slimming-and-unified-permissions/spec.md)（`SLIM-01` ～ `SLIM-20`）：只守 12 条 Bucket C 硬安全底线（`C-01` ～ `C-12`，含统一单扩展进程+`srcdoc`+分区库边界 `C-10` 与 ~250L 最小 `C-12`）与 16 条物理/DoS 安全底线（`L5-01` ～ `L5-16`）；确立**不干涉原则（平台不干涉插件 · 插件与平台不替用户做判断）**并系统清零 `A-01..70` / `BP-01..364` / `BM-01..1346` 越权干涉；确立**平台-插件彻底解耦与 22 场景统一 Opt-In Manifest 能力协议（2026-11-29 硬性要求，`SLIM-20`：`S01..S22` 平台只定义统一 `refresh`/分页/流式/`BlobHandle`/单复用 SSE 原语，业务能力、刷新策略与 241 项越权业务限额主权 100% 归插件，清零 `RF-01..RF-57`/`GAP-1..GAP-8` 轮询耦合与 `C1..C11` 平台硬编码插件名/11 个 1-of-20 私有注册钩子）**；插件彻底大一统（100% 删运行期签名/信任分级/吊销、全员独立分库 WAL + 唯一 `PartitionPluginHost`［撤销原 `D-65` 并表］、统一单扩展进程 `ExtensionHost`、统一按需懒加载 `srcdoc` iframe 无限分屏［废原 `D-66` 双轨］、唯一 `plugin_uuid` 允许同名交 AI 判断、零插件版本与冗余 Schema 校验 + 可选迁移工具包 `supersedes`）＋ **Plugin Studio 重塑为特化 Coding Agent（+ `PluginStudioAdvancedSettings`［含 `platformIntegration`］软指引 + Isolated Test Sandbox 实时预览与随时安装）**；默认长期授权（卸载重装不清理、零人工 TTL、仅显式 `once` 单次）＋**域内跨能力默认放行（`via: "scope_default"`，`XC-W01..W50`/`XC-P01..P28`）**＋10 类行为即授权＋11 个跨时间模块薄三口收口 `UnifiedPermissionService`＋目录两层模型；整合双仓 41 项高价值 P0 不必要区分（29 Work + 12 Prologue）与终检 28 项全端补盲（`BLIND-01` ～ `BLIND-28`）；严守 5 项保留边界（`D-12`/`D-13` B/`D-40` B/`D-54`/`D-62` 及 `roadmap-board-sync.yml`）；`B-01` ～ `B-22`、12 类自有资产 `D-16`、上游 Prologue 唯一换包、Zero Dead Code 与 482→62 核心 E2E（45 黄金 + 7 Bucket 2A 安全 + 1 共享 Chrome + 9 夜间视觉）＋ **14 分片 CI**（[决定 70](decisions.md#decision-70)、2026-12-08 [决定 87](decisions.md#decision-87) `A4-1` 追认，且 `L5-15` 仅留 64 MiB 磁盘 / 90 天滚动清理）；同步关停删除 5 条废弃限制 BL（`BL-128`、`BL-r7-counting-gates`、`BL-golden-replay-gate-trust`、`BL-connection-card-image-key-check`、`BL-b16-hardcoded-appearance-check`）入[墓碑](../../../docs/backlog-removed.md)（10 条升级连续性关联待办与 `S-upgrade-*` 文档随休眠引擎于 `113-2`/`113-8` 退场） | [113](batches/113.md)（`113-1..8` 已合入 `main` 且 `113.1` 按[决定 87](decisions.md#decision-87) 完成 Wave 0–3 整改收口，正式解锁 `110-1`）及受影响既有批次 |
| 11-30 提示词与文案资产治理 | [提示词与文案资产治理](../../prompt-governance/spec.md)（`PRM-01`～`PRM-18`）：提示词与角色提示词升格为独立包 `horizontal/prompts`；模型侧统一英文、每段一份正文，回复语言调用时注入，一份改写覆盖所有语言；正文哈希替代版本；拒存改提醒；类别合成 `editable`／`internal`／`user-owned`（修订决定 67 ④）；场景能力收口到 Skill、装配给 Character；`AGENTS.md`、开发 Skill 与手册改英文单份（按决定 87，`113` 已完成 3 份英文手册 + 3 套 Skill + 提示词，其余手册统一于 `127-5` 转英文单份）；平台词包不点名插件、不走词典的出口收回（[决定 74](decisions.md#decision-74)） | [127](batches/127.md)；[104-1](batches/104.md#batch-104-item-1) 等 `127-1`，[114-1](batches/114.md#batch-114-item-1) 等 `127-1` 起步、`114-8` 收官前对齐 `127` 全量（决定 86 ③ / 87），[126-3](batches/126.md#batch-126-item-3) 等 `127-4` |
| 12-03 空间传递动效平台能力 | [空间传递动效平台能力](../../spatial-transfer/spec.md)（`STF-01`～`STF-15`）：跨表面/跨插件/AI 协作的「原样卡片/缩略图 → 软夹紧（`280–300px`）→ 收拢成小胶囊 → 吸入落点」平台动效能力，覆盖 7 大类 31 个场景（含置物架、右侧栏、跨插件搬运、主线事项、统一输入框、后台新开标签 `openBehind` 与克制的 AI 跨插件读写/端口联动），开放 `UiPageTransfer` 合同、`molisCraft.transfer`、`host.transfer`、`data-mw-transfer-source` 与 12 类逻辑锚点降级链，严守 `C-05`/`C-10` 与不干涉原则（[决定 80](decisions.md#decision-80)） | [128](batches/128.md)（排在 `91B-1` 后、`128-3` 另等 `62-1A`，不阻塞 `114`～`126` 专项第 1 步；`128-1` 先出 `/__ui/catalog` 真样定手感） |

[PAEXT]: https://github.com/molis-ai/molis-work/blob/bd6090ab468522ce57092e3d240e7e8254cd0b16/specs/proactive-assistant/spec.md
