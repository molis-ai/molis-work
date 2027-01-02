# 防腐后路线书 · 执行目录

状态：执行中（2026-12-31 更新：第 `113`/`113.1` 批、`111` 批、`127` 批、`128` 批、`129` 批、`62` 批（含 `62-4B-2`）、`63` 批、`75-A`、`91`（91A）与 `91B`（`91B-0`～`91B-4`）、`123` 批（除暂停的 `123-5`）、`124` 批、`125` 批、`131` 批、`132` 批、`133` 批与 `134` 批均已合入 `main`，当前推进第 `114`～`122` 批与 `126` 批；实时进度以 `pnpm roadmap:status --all` 为准）。按[决定 85](reference/decisions.md#decision-85)与[决定 86](reference/decisions.md#decision-86)推进：每批开工前强制执行 Step 0 实码拆解与模式评估，按单插件／单独立功能拆清晰独立小 PR 并行（彻底禁止跨插件/跨功能大规模大 PR），允许对互不重叠目录派并发写手子代理；日常 PR 走 T0/T1 精准测试＋Merge Queue 批合并（摘除日常 `full-suite`），废除手工双刷旧认领板 `#1743`，实时进展以开放／合入的 PR 与自动全景图为准（[泳道并行执行手册](reference/batch-runbook.md)）。各批合入记录见下表与对应批次页，本人验收见各批关联待办。

<a id="sample-123-1"></a>
**2026-12-21 · [第 123 批交互定样](reference/batches/123.md#batch-123-review)**　一骏在六项可点样稿上的答复为「确认这六项定样，检查和独立评审通过后合入关闭」。在对比页导出 Word 默认选「对比后」的版本，从普通菜单导出默认选最新固定版。定稿或导出时冻结眼前的图表，想用新数值先刷新。编辑后页末仍能查看出处。本次只交付[设计样稿](../../docs/design/whole-product/index.html#data)与体检，产品实现和验收另计。

**当前入口：[本期 01～129 和 132](reference/batches/) · [后续独立批次](#later-batches) · [泳道并行执行手册](reference/batch-runbook.md) · [本人试用单](reference/acceptance-01.md)。** 批次文件说明排期、前置和验收要求，在途工作看开放 PR。

**从当前已解锁的前置往下做。** 同一批次下，每个独立交付各占一行；点内容看该项产出和前置，点批次号看共同约束、来源、并行和 UI 要求。批次号保持不变；同批无关的子项不互相等待，有先后的写在该项前置里。每批一个文件：开头「给人讲清楚」用大白话说这批做什么、为什么做，末尾「Goal Prompt」可整段交给执行会话。每项开始前按[需求开发流程](reference/development-workflow.md#kickoff-brief)与[决定 86](reference/decisions.md#decision-86) Step 0 先核实实码并拆小，再切工作树写代码。

**12-20 IM 项目讨论。** [第 132 批](reference/batches/132.md)先完成[本地讨论体验](../archive/project-discussion/spec.md)，交第 90 批总验收。1.0 后由团队协作批接续。132-1 到 132-5 落地后的行为写在需求书里，132-6 做联验。先后见[依赖与分工](reference/dependencies.md#deps-2026-12-20-im)。

**12-14 对话任务板。** [91-2T](reference/batches/91.md#batch-91-item-2t) 接在单轮运行流之后，交付个人助理与 Coding 共用的任务板。两端先联合设计，再按[实施顺序](reference/dependencies.md#deps-2026-12-14-conversation-board)并行开发，接入和合入前等共用部分。

**12-12 工作台调整。** [91-0c](reference/batches/91.md#batch-91-item-0c) 保留可选组件和作者指引，强制统一布局不再执行。[91B-1 与 111-3a 共用外壳](reference/dependencies.md#deps-2026-11-22-list-detail-shared-styles)，以[体验规格 §2.3](../product-experience-polish/spec.md#workbench-directory)逐项验收。以下历次排期中依赖旧布局的部分按此替代。

**交付进度只在交付 PR 正文末尾写一次回执块。** 每个交付 PR 转 Ready 合入前按[收尾规则](reference/batch-runbook.md#delivery-status)填写 `<!-- delivery ... -->` 回执（不手改[交付状态表](reference/delivery-status.json)），合入 `main` 后自动结算并同步全景图三个视图；历史基线与手工状态（`暂停`、`无需处理`）保留在[交付状态表](reference/delivery-status.json)。下方目录和各批次文件供查排期、需求及历史证据。

验收编号：不适用（排期文档；验收以各原需求书为准）。

<a id="execution-batches"></a>

## 01～129 和 132

2026-11-18 按未开工批次复查调整（[决定 52](reference/decisions.md#decision-52)）：新增 36A 逐屏打磨（排在 37 前）与 63A 记忆 P2（从 64 拆出），72 并入 77，各批的前提、范围与前置按代码更正，见各批次文件「11-18 复查」一节。同日新增 [91](reference/batches/91.md)（决定 54）并随后合并全产品界面／布局／行为反馈打磨与开发指引收口，拆成紧邻双段 [91（91A）](reference/batches/91.md) 与 [91B](reference/batches/91b.md)（按最大批号编在 90 后，实际前置为 35-2、36A、37-2，不等 38～89；[90](reference/batches/90.md) 仍为整条路线最终交付对账，[决定 55](reference/decisions.md#decision-55)）。

2026-11-18 确认 22 条独立待办的归属。7 条并入 6 个原交付项，另外 15 条编为 92～99。各项按实际前置开工，第 90 批仍负责最终对账。见[正式排期与开工 Prompt](reference/backlog-dispatch-2026-11-18/README.md)。

2026-11-20 按全仓体检与决定 57 两轮红队终校调整（[决定 58](reference/decisions.md#decision-58)）：不砍任何既有批次、不做大规模拆迁、100% 保留全部 AI Harness 与 RSI 工程优化；按最大批号追加 6 个横向修复与硬化正式批次 [100](reference/batches/100.md)～[105](reference/batches/105.md)（按各自真实前置开工，**不等 38～89**），同步校准 [91](reference/batches/91.md)、[91B](reference/batches/91b.md)、[62](reference/batches/62.md) 等批次的红队护栏，第 90 批仍为整条路线最终交付对账。

2026-11-22 按「特殊逻辑平民化 + 统一工作分区」终审合并拍板（[决定 66](reference/decisions.md#decision-66)；决定 64/65 规格已由 `#2259` 确立，`91-0c` 代码实现 PR 排在 `111` 之后、`91A` 与 `91B` 之前合入）：新增 [44B](reference/batches/44b.md)（已随 `#2262`/`#2279`/`#2294`/`#2308` 合入：特殊逻辑平民化，Shelf 剥离插件壳收归纯平台 `modules/shelf` / `system.shelf`、彻底删旧 Alchemist 与 `better-sqlite3`、官方集成驱动化、G1 门禁；两轮复核余项于 2026-11-24 随 `#2311` 增开 [44C](reference/batches/44c.md)）与按 V1 先加后迁再删的 6 个统一工作分区正式批次 [106](reference/batches/106.md)～[111](reference/batches/111.md)（20 个平等内置插件，零 `always_on`/`dual_instance`/普通 `scope:"home"`、星型推送［2026-11-30 [决定 72](reference/decisions.md#decision-72)改为发布 + 引用］、Clean v1、G1～G5 门禁）。在途待合前置 PR（`#2239`、`#2258`、`#2253`～`#2255`、`#2257`、`#2250`、`#2260`）及 `106`（`#2314`～`#2323`）、`107`（`#2325`／`#2329`）均已合入消费；`44B`、`44C` 与 `106`～`113` 排在 `91-0c`、`91A`、`91B`、`104`、`105`、`45`～`90`、`REL-4`、`SRV` 之前，[第 90 批](reference/batches/90.md)仍为整条路线最终交付对账。

2026-11-25 按全量待推进批次逐批方案优化与拍板（[决定 68](reference/decisions.md#decision-68)）：专项新增 [112](reference/batches/112.md)（`112-1` 彻底删除 `jelly-whisper` 与 626 MB Whisper 模型下载链并更名 `molis-material` 补日文 OCR；`112-2` 将 `Jelly` 瘦身为 4 张关系表：日历＋极简随手记，砍除私有 AI 与独立模型台，排在 `108` 与 `54` 之前），结清决定 18、QA 7 项待定与 `BL-812`，在 [63-2](reference/batches/63.md#batch-63-item-2) 增设按需懒加载的图形化「`设置 › 评测`」后台，并按清晰子 PR 校准阶段 2～4、`REL-1`～`5`（M1 `1.0.0` Apple Silicon `arm64` 单架构）及 `SRV-1`～`8` 全线方案。

2026-11-28 按双仓全量体验瘦身、不干涉原则、平台-插件彻底解耦（2026-11-29 硬性要求）、插件彻底大一统与统一长期权限拍板（[决定 70](reference/decisions.md#decision-70) 与[总规范](../slimming-and-unified-permissions/spec.md)）：严守 12 条 Bucket C 硬安全底线（`C-01` ～ `C-12`，含重写后统一单扩展进程+`srcdoc`+分区库边界 `C-10` 与 ~250L 最小 `C-12`）、16 条物理/DoS 安全底线（`L5-01` ～ `L5-16`，`L5-15` 经决定 87 `A4-1` 仅留 64 MiB 磁盘 / 90 天滚动清理）与 5 项保留边界（`D-12` 保留 `111` 星型推送原案［推送方式 2026-11-30 由[决定 72](reference/decisions.md#decision-72)改为发布 + 引用］、`D-13` B 助理摘要开关、`D-40` B 保留首跑向导与桌面二进制全屏更新页本体、`D-54` 不打断在途 `109`、`D-62` 与 `91` 零重复换包，并保留 `.github/workflows/roadmap-board-sync.yml`），正式新增 [113](reference/batches/113.md)（`113-1` ～ `113-8` 共 8 个正交子项，113 增设时活跃总计 120 批 / 297 项，后续 114～127 专项重整与现行总账见[轨道表](reference/tracks.md#section-5-2)，验收 `SLIM-01` ～ `SLIM-20`），排在 [`109`](reference/batches/109.md) 完成之后、[`110`](reference/batches/110.md) 开工之前（`113-1` 纯文档/规范与 Skill 防线前移零等待先行）；确立「不干涉原则（平台不干涉插件 · 插件与平台不替用户做判断）」「平台-插件彻底解耦与 22 场景统一 Opt-In Manifest 协议（`S01..S22`：平台只定义统一 `refresh`/分页/流式/`BlobHandle`/单 SSE 原语，业务能力、刷新策略与业务限额归插件，限额按总规范 §5.7.2 原始清单逐项核对，平台零硬编码插件名与 1-of-20 私有注册钩子）」「插件彻底大一统（100% 删运行期签名/信任分级/吊销、全员独立分库 WAL + 唯一 `PartitionPluginHost`［撤销原 `D-65` 并表］、统一单扩展进程 `ExtensionHost`［A1］、统一按需懒加载 `srcdoc` iframe 无限分屏［A2，废原 `D-66` 双轨］、唯一 `plugin_uuid` 允许同名交 AI 判断、零插件版本与冗余 Schema 校验 + 可选轻量迁移工具包 `supersedes`）＋ Plugin Studio 重塑为特化 Coding Agent（+ `PluginStudioAdvancedSettings` + Isolated Test Sandbox）」「默认长期授权（卸载重装不清理、零人工 TTL、仅显式 `once` 单次）＋域内跨能力默认放行（`via: "scope_default"`）＋行为即授权＋11 个跨时间模块全收口 `UnifiedPermissionService`＋目录两层模型」「双仓 41 项高价值 P0 不必要区分全整合」「运行期限制三问准入门槛」「Zero Dead Code 与 482→62 核心 E2E（含 45 黄金 E2E，14 分片 CI，决定 87 `A4-1` 追认）革命」，并同步校准受影响既有批次、关闭 5 条废弃限制 BL（含覆写决定 16 关闭 `BL-128` 注册硬拒）。

2026-11-29 按创作台专项拍板（[决定 71](reference/decisions.md#decision-71)）：新增 [114](reference/batches/114.md) 创作台专项，把 [48](reference/batches/48.md)、[68](reference/batches/68.md)、[73-A](reference/batches/73.md#batch-73-item-1)、[77](reference/batches/77.md)、[78](reference/batches/78.md)、[82](reference/batches/82.md)、[83-A](reference/batches/83.md#batch-83-item-1)（含 `83-B` 的两条创作路径）与 [91B-1](reference/batches/91b.md#batch-91b-item-1) 的创作台表面合成一批；原批只留编号写去处，`73-B`、`83-B` 全站智能呈现与三语文案、`91B-1` 其余表面留在原批。早先 2026-12-04 曾按[决定 82](reference/decisions.md#decision-82) ① 维持等全前置合入后开工，2026-12-06 [决定 85](reference/decisions.md#decision-85)／[决定 86](reference/decisions.md#decision-86) ③ 与 2026-12-08 [决定 87](reference/decisions.md#decision-87) 已统一 `114` 开工门禁：`114-1` 在真实底座前置（`113` + `91B-0` + `127-1` + `62-4A` + `62-4B-1`；原列的 `W0-P` 按[决定 114](reference/decisions.md#decision-114)不再是前置）合入后即可提前开工（按 `127-1` 骨架起步，`127-3` 成员技能合入后接入、`114-8` 收官前对齐 `127` 全量）并按独立小 PR 推进（详见 [114.md](reference/batches/114.md) 与[依赖图 12-06](reference/dependencies.md#deps-2026-12-06-decision-86-small-prs)）；`126-3`（原 `71-2`）、`73-B`、`121-4`（原 `83-B`）、`89-C` 的相应前置改指 114 的对应步（`86-B` 已并入 `114-9`；原 `67-2` 归 `115-13`，按[决定 76](reference/decisions.md#decision-76) 已解耦他批技能题，不再等 `114-2`）。

2026-11-30 按模块重整后续批次（[决定 73](reference/decisions.md#decision-73)）：平台底座批照原排；原来一批里混着几个主人、几件不相干事的产品功能，按模块收成 12 条专项 [115](reference/batches/115.md) Coding 、[116](reference/batches/116.md) 记忆、[117](reference/batches/117.md) 个人助理、[118](reference/batches/118.md) 引导与场景包、[119](reference/batches/119.md) 情境与 Shelf 、[120](reference/batches/120.md) 输入与回执、[121](reference/batches/121.md) 智能呈现、[122](reference/batches/122.md) 主线、[123](reference/batches/123.md) 文稿与数据、[124](reference/batches/124.md) 资料与外部连接、[125](reference/batches/125.md) 日程待办与提醒、[126](reference/batches/126.md) 外观与语言，每条一个主会话从头做到尾，第一步体检与定样、末步整项验收，跨专项只等写明的那一步。原批保留编号与原文，行尾标出现在归哪一步；[57](reference/batches/57.md)、[76](reference/batches/76.md) 两次阶段验收照留；`86-B` 并入 114 作 `114-9`；第 90 批对账范围改为 01～127。对照表见[依赖图 11-30](reference/dependencies.md#deps-2026-11-30-module-lines)。

2026-11-30 按提示词与文案资产治理拍板（[决定 74](reference/decisions.md#decision-74)）：新增 [127](reference/batches/127.md)，`113` 全部合入后开工，与 `110`、`111` 并行（`127-5` 排在 `111-3` 后）；`104-1`、`123` 与 `126-2` 等 `127-1`，`62-1A`/`62-4B`/`115-2`/`116-3`/`117-2`/`118-2`/`119-2`/`124-3` 等 `127-2`，`115-2`/`119-5` 等 `127-3`（`127-3` 独占 `recipes.ts → Skill`），`126-3` 等 `127-4`，`114-1` 等 `127-1` 起步、就绪后接 `127-3` 技能并在 `114-8` 收官前对齐 `127` 全量（决定 86 ③ / 决定 87）。

2026-12-01 按第 115～127 批逐批产品逻辑、生命周期与跨批架构终审拍板（[决定 76](reference/decisions.md#decision-76)）：上游 `molis-prologue` 窗口 B3（[`62-0`](reference/batches/62.md#batch-62-item-0)）顺车补通用 **Goal 长跑原语**（`SessionObjective` `verifier` 回调 + `Clean Handoff` 携带活跃目标）；在底座批设 [`62-4`](reference/batches/62.md#batch-62-item-4)（按[决定 78](reference/decisions.md#decision-78) 拆为并行 [`62-4A`](reference/batches/62.md#batch-62-item-4a)／[`62-4B`](reference/batches/62.md#batch-62-item-4b)，排在 `114`/`115`/`117` 及各产品专项消费步之前）；同步校准 [115](reference/batches/115.md)～[127](reference/batches/127.md) 全部 13 个专项（Coding 重排 16 步［含 `115-2A`］／删 AI 低风险代批／公开基准评测、记忆方案 B 三层卡片与唯一真值多选范围、个人助理去观察试用加轻量 Goal、情境去材料篮旧称与触控板手势、120/121 交互控件划界、主线升级跨主线关联发现、Schedule 收纯定时触发器／人用日程归 Jelly／全平台通用 `notifications.channels` Manifest、126 精简掉本地字体导入、127 定名 `horizontal/prompts` 并升 `127-4` 死词条为 CI 报错）。

2026-12-01 同日定稿第 113 批任务板重构与对话生命周期（`specs/archive/taskboard-refactor/spec.md`、总规范 §5.9 第 19～32 条）、工作终端收归个人助理 [`117-10`](reference/batches/117.md#batch-117-item-10)（[决定 77](reference/decisions.md#decision-77)）及 113 后 Goal×TaskBoard 正交底座与双仓分窗通用化收口（[决定 78](reference/decisions.md#decision-78)，**严守不打扰在途第 113 批**）：113 交付按对话分板、项目常驻板（`molis-project:<id>`）、单一委派引擎与 `agent.conversation.end` 三态生命周期（无「主对话」与「已关闭」）；原 `62-4` 拆为并行 [`62-4A`](reference/batches/62.md#batch-62-item-4a)（Goal×TaskBoard 通用底座、3+1 插话与即时反馈、共享 `/plan→cells`、中性 `step_pause_mode`、Opt-In 对话板/清理接入、唯一共享 `/` `prompt-commands` 与退役 `ending-review` 二次裁判）∥ [`62-4B`](reference/batches/62.md#batch-62-item-4b)（中性会话底座、`AgentReviewRow`、`agent-host` 二级函数口与单点 `project-guidance` 注入）；`91B` 拆出 [`91B-0`](reference/batches/91b.md#batch-91b-item-0)（`C-10` 隔离、统一侧栏与工作台挂载）→ [`91B-1`](reference/batches/91b.md#batch-91b-item-1)（视觉打磨；5→1 审批卡与 3→1 恢复卡归 [`121-2`](reference/batches/121.md#batch-121-item-2) 独占）；项目常驻板界面并入 [`121-3`](reference/batches/121.md#batch-121-item-3) 与 [`122-2/3`](reference/batches/122.md#batch-122-item-2)（不另建第三张表）；113 任务板提示词在 `127` 登记为 `internal`；`TB-06` 离线回放入 `63-2`；子代理默认采用可配置 `SubagentLimits.maxDepth: 1`（非硬编码禁令）；按 `91B-0 → 91B-1 → 62 → 65-0+116 → 115–126` 推进双仓通用化（`127` 在 `113` 后与 `110`、`111` 并行，`127-2` 先于 `62-1A`），并严守用户 5 项产品取舍（保留 `ask_each_step`［通用化 `step_pause_mode`］、简化 `goal-context-changed`、保留自动划选 Context Bus［切默认模型二级口］、`62-4A` 后退役 `ending-review` 二次裁判、保留独立 `project-guidance`［单点注入］）。

2026-12-03 按 Agent 执行质量、防走歪与流程控制总纲（[决定 79](reference/decisions.md#decision-79)、[总纲](../agent-execution-governance/spec.md) `AEG-01`～`AEG-14`）及同日 113 后全路线交叉审计 5 项用户拍板（`A1`–`A5`）：不新增独立批次，所有执行质量增量挂入既有 [`62-0`](reference/batches/62.md#batch-62-item-0)（`continuationCoalesceMs` 短窗合流＋`NodeAttempt` 回执索引）、[`62-4A`](reference/batches/62.md#batch-62-item-4a)（L2 反填表软指引：工具入参极简、零填表元数据、提供英文 `model_description`）、[`62-4B`](reference/batches/62.md#batch-62-item-4b)（L0/L1＋4 条 L3 对话尾部非阻断轻提醒）、[`127-2`/`127-3`/`127-5`](reference/batches/127.md)（6 类英文执行策略、L4 Coding 技能自检、反填表软指引，且 `127-3` 独占 `recipes.ts → Skill`［`A1`］）、[`115`](reference/batches/115.md)（`115-7`/`115-8`/`115-9` 保留原编号［`A3`］，`115-8` 微观反例＋宏观防腐双镜头替代 0–100 打分）、[`116`](reference/batches/116.md)（`Zone 1` 冻进 `Static system`、`reply_language` 放 `Dynamic system` 尾部，记忆正文改自然语言禁填表，会话临时上下文留 Prologue Session 且不设 7–30 天自动硬删［`A5`］）与 [`117`](reference/batches/117.md)；同步钉死显式无环链 `125-3 → 122-2 → 121-2`（`A2`）与新项目默认预设 `Pages + Todo + Jelly`（`A4`）。

2026-12-03 同日按空间传递动效平台能力拍板（[决定 80](reference/decisions.md#decision-80)、[需求](../archive/spatial-transfer/spec.md)）：新增 [128](reference/batches/128.md)（`128-1`～`128-3` 三个递进 PR，验收 `STF-01`～`STF-15`），把跨表面/跨插件/AI 协作的「原样卡片/缩略图 → 软夹紧（`280–300px`）→ 收拢成小胶囊 → 吸入落点」飞入收纳动效沉淀为全平台平权能力（`UiPageTransfer` 合同、`molisCraft.transfer`、`host.transfer`、`data-mw-transfer-source` 与 12 类逻辑锚点降级链，覆盖 7 大类 31 场景，含中键后台新开标签与克制的 AI 跨插件投影）；`128-1` 排在 [`91B-1`](reference/batches/91b.md#batch-91b-item-1)（含 `91B-0`/`113`/`111`/`91`）之后先出 `/__ui/catalog` 交互定样，绝不打扰在途 `113`，与 `91B-2/3`、`62`、`104`、`105` 并行，不阻塞 `114`～`126` 专项第 1 步定样；`128-3` 另等 [`62-1A`](reference/batches/62.md#batch-62-item-1)；第 `90` 批对账范围扩至 `01～128`。

2026-12-04 按后续批次计划审阅拍板（[决定 82](reference/decisions.md#decision-82)，[依赖图 12-04](reference/dependencies.md#deps-2026-12-04-roadmap-review)）：不新增批次，依赖图无环；① 创作台 [114](reference/batches/114.md) 维持「全部前置合入后开工、中间不停」；② M1 首发带自动更新，原 `SRV-8-A` 提前进发行批作 [`REL-4-D`](reference/batches/rel-4.md#rel-4-item-4)；③ 发行批加 [`REL-4-C`](reference/batches/rel-4.md#rel-4-item-3)（平台自有库的轻量结构变更步骤与协议版本标记，不恢复重型升级引擎）；④ 去掉五处用不上的等待（`125-3` 不等 `125-2`、`121-2` 不等 `123-2`、`119-5` 不等 `124-2`、`123-4` 不等 `123-3`、`76` 不等 `115-4`/`115-7`/`115-8`/`115-9`）；同时校正一批过时与相互矛盾的写法，未定归属的顺序隐患登记在依赖图「遗留」表。

2026-12-05 按后 113 批次保守拆小与「先建旧路再重修」全量防返工复查拍板（[决定 84](reference/decisions.md#decision-84)，[依赖图 12-05](reference/dependencies.md#deps-2026-12-05-rework-slicing)）：**零触碰第 `113` 批**、不新增批次、不松任何跨批门禁（维持 `114` 决定 82 ①、`62-0`/`65-0` 各自一次换包、`56-3`/`57`/`76`/`127-5` 全部门禁与完整范围），全图严格无环；① 对后 113 巨型单 PR 允许在既定交付项内拆成 2～4 个职责清晰的串行小 PR 推进，并将 [`76`](reference/batches/76.md) 与 [`126-3`](reference/batches/126.md#batch-126-item-3) 统一为「缺陷按主人拆独立修复 PR 先合、验收 PR 只交洁净报告」；② 落地 12 条局部依赖边校正（`110 → 127-1 → 91B-0`、`127-3 → 91-2`、`91-0c → 127-5`、`127-4 → 104-2`、`62-1A → 63-1`、`125-3 → 125-4 → 117-4`、`125-3 → 122-2 → 121-2 → 117-2`、`127-3 & 62-4A → 119-3`、`115-6 → 117-7`、`123-3 → 123-5`、`119-5 → 124-5`、`62-4B → 116-4`、`120-2 → REL-2`、`113-6 → REL-3-A`、`73-B → REL-4-B`、`REL-4-C → SRV-1-3`）与 29 项防返工归位（一次性结清 12-04 遗留表除 `113` 内部外的全部 16 项）。

2026-12-06 按本机第 `113` 批 8 天日志取证（`68.1%` Token 成本与 `80.0%` 挂钟耗时耗在测试空转、碎 PR 撞车、等 CI 与多会话协调）拍板 **高效率并行研发与测试治理总纲**（[决定 85](reference/decisions.md#decision-85)，[依赖图 12-06](reference/dependencies.md#deps-2026-12-06-decision-85-parallel)，[泳道并行执行手册](reference/batch-runbook.md)）：**零触碰第 `113` 批**，保留决定 84 全部 29 项真防返工归位，盖过决定 34 禁写手子代理与决定 44 日常 PR 强跑全量，确立 Wave 0 合同冻结、枢纽写锁、栈式分支、T0/T1/T2 三档精准测试＋合并队列分片（日常摘除 `full-suite`）、`createIsolatedPluginHarness` 物理隔离与去仪式自治（PR 粒度由同日[决定 86](reference/decisions.md#decision-86)精化为按单插件/单功能独立小 PR 并行）。

2026-12-06 同日基于全仓实码文件防撞复审（`origin/main` `e9b78216aa`）与已合入的 Merge Queue 批合并（`min=3, max=5`）＋`test-selection` 精准分片能力，用户拍板 **[决定 86](reference/decisions.md#decision-86)**（[实码文件防撞与小 PR 拆解图](reference/dependencies.md#deps-2026-12-06-decision-86-small-prs)）：**零触碰第 `113` 批**，确立「**按单个插件拆、按单个独立功能拆、全部走清晰独立小 PR 并行，彻底禁止跨插件/跨功能大规模大 PR**」与「**每个批次开工前强制拆解与模式评估（Step 0）**」常设关口——① 绝不再打 15～20 插件大横扫 PR、不再混写结构重构与运行期功能（`62-4B-1`／`62-4B-2`）、不再把 Rust+TS+CI 门禁混进一包（`127-4a/4b/4c`）；19 个内置插件基础升级（`111-2`+`104-1b`+`127-2b`+`91B-2/3`）及服务端同步/协同（`SRV-2-B`/`5-A`/`6-B`）改为 **1 插件 = 1 清晰独立小 PR**，谁先合入立刻解锁该插件的阶段 4 专项；② 共享耦合枢纽（`plugin-studio/`、`coding/`、`assistant/*`、`ui-host/mainline/attention`、`apps/desktop/src-tauri` 清单接线、`home-backup.ts`）仍拆成职责单一小 PR，但严格收进单一主人泳道顺序/栈式推进，彻底根除决定 85 中被实码查出的假并行撞车；③ 落 3 组 `<200` 行极薄 Wave 0 解耦 PR（`W0-F` 底座、阶段 4 前 `W0-P`［5 专项合同＋拆 `locales`/提示词注册/`character-star-dispatch.ts`/`archive-safety.ts`；2026-12-22 [决定 114](reference/decisions.md#decision-114) 改为由先用到的那一步逐份先合］、`W0-S` 服务端），阶段关口 `57`/`76`/`90` 实行非阻断三步法；④ **后续每个批次开工前必须强制先做四步实码预评估**（拆小检查 → 文件防撞检查 → Wave-0 解耦检查 → Mode `S/L/P/C` 与 T0/T1/T2 定级），落字确认后再切工作树写代码。

2026-12-08 按第 `113` 批合入后全量只读审计的七项用户拍板（**[决定 87](reference/decisions.md#decision-87)** `A1`–`A5`），在 `batch/113.1-fixes` 完成 **Batch `113.1`** 审校整改收口（Wave 0–3 闭环，Wave 4 留归 `110`/`111`/`114`/`127`）：① 回退无原话放宽 `U-01`（私有外部账号 Feed 须显式声明读许可）与 `U-03`（禁非人类插件新建付费生图配置）；② 补齐实现 `file_handlers`、`ui.icon`（`C-05` 清洗包内 SVG）与 `ui.views[].toolbar_actions` 3 个 Manifest 块、确认其余 7 项由既有平权角色与合同块覆盖，将 `s22-manifest-protocol-design.md` 并入[总规范 §5.7.4](../slimming-and-unified-permissions/spec.md#574-全场景统一-opt-in-manifest--标准插件接口总表s01s2214-核心--8-源码发现场景)并删除；③ 正式追认 **14 分片 CI + 62 条核心 E2E** 与 **8 项 `pnpm health:check` 真护栏**，删除观测 `20,000`/天硬顶（`L5-15` 仅留 64 MiB 磁盘 / 90 天滚动清理，全仓 `L5` = 16 项），解除 `#125 Q4` 暂缓强制 Linux 安全分片 Chrome 硬前置 + `--fail-on-all-skipped`；④ 恢复 `114` 预留槽位 #5（7 个 `as-*` `@keyframes`）、清零客户端 `100_000_000` 硬顶、拆清 `assistant-authority.ts` 与 `prologue-taskboard.ts`、拆除 `modules/acceptance` 三档证据层级、完成 `personal-space/` → `projects/personal/` 改名、按 `#74` 放开个人空间外部代码包、删除 `SKILL_LIMITS` 业务计数顶，并将双仓 `AGENTS.md` 瘦身至 `≤ 14.5 KB`。

2026-12-10 按第 `113` 批全仓评审后的用户弹窗裁定（[决定 93](reference/decisions.md#decision-93)，[依赖图 12-10](reference/dependencies.md#deps-2026-12-10-batch-129)）：新增 [129](reference/batches/129.md)，「只放这三件大迁移」，不是新范围，而是补完第 `113` 批没做完的[总规范](../slimming-and-unified-permissions/spec.md) A1（废 `D-67`）、A2（废 `D-66`）与 `C-02`——`129-1` 内置插件的外部服务读取迁进扩展进程（`ExtensionHost`），`129-2` 内置插件页面改在浏览器隔离框里渲染、与已安装插件一致，`129-3` MCP 客户端凭据从 Home 明文文件移入密钥库（安装器回滚与快照恢复一起改）；三项都在 [`110`](reference/batches/110.md) 合入后实施，互不等待，建议先 `129-3`（约 3～5 天）、再 `129-1`（约 2～3 周），`129-2` 最大、每插件一 PR 可与 `129-1` 并行，各按[决定 86](reference/decisions.md#decision-86)拆独立小 PR；`129-1` 另等已装连接器插件自持 OAuth 与远程 MCP 及评审连接器整改，`129-2` 另等 [`91B-0`](reference/batches/91b.md#batch-91b-item-0)（隔离框管道的主人）及评审插件页面整改，`129-3` 另等评审沙箱整改；本批不挡其他批次，第 `90` 批对账范围扩至 `01～129`。

2026-12-11 按用户弹窗裁定（[决定 94](reference/decisions.md#decision-94)，[依赖图 12-11](reference/dependencies.md#deps-2026-12-11-batch-129-4)）：[129](reference/batches/129.md) 加 `129-4`——授了 `local:network` 的插件不再直接联网，唯一出口是宿主转发口，宿主复用共享地址表按 `C-04` 拒掉云元数据、内网和回环，连到核过的确切地址；走代理的 HTTP/HTTPS 照常，裸 TCP、UDP、QUIC 暂不支持；安装时问一次的授权不变。来自第 `113` 批全仓评审 area-4 P0-1，只等 `110`，与另三项互不等待，不进 `113.3`，合入前登记为已知缺口。

| 批次 | 批次内内容 |
| --- | --- |
| [01](reference/batches/01.md) | [基线、旧成果与在途需求核对](reference/batches/01.md#batch-01-item-1) |
|  | [归档、状态修正与验收单](reference/batches/01.md#batch-01-item-2) |
| [02](reference/batches/02.md) | [遗留事项、主人与唯一待办](reference/batches/02.md#batch-02-item-1) |
|  | [共享核心、SQLite 驱动与合同复位](reference/batches/02.md#batch-02-item-2) |
|  | [版本归一与重建清理](reference/batches/02.md#batch-02-item-3) |
|  | [升级起点与合同规则 U0](reference/batches/02.md#batch-02-item-4) |
|  | [对外许可口径与 BACKLOG 整理](reference/batches/02.md#batch-02-item-5) |
| [03](reference/batches/03.md) | [资料、工作台、输入和创作台主路径定样](reference/batches/03.md#batch-03-item-1) |
|  | [文案帮助、创作断点与角色样例用途](reference/batches/03.md#batch-03-item-2) |
|  | [安静准备、观察试用与部分返工定样](reference/batches/03.md#batch-03-item-3) |
| [04](reference/batches/04.md) | [Onboarding 全程设计](reference/batches/04.md#batch-04-item-1)（已合入 [#1757](https://github.com/molis-ai/molis-work/pull/1757)、[#1784](https://github.com/molis-ai/molis-work/pull/1784)，设计定样，产品实现另归 35、45） |
| [05](reference/batches/05.md) | [升级链 U1 与金样回放 U2](reference/batches/05.md#batch-05-item-1)（已合入 [#1979](https://github.com/molis-ai/molis-work/pull/1979)） |
|  | [资料、目录与呈现公共合同](reference/batches/05.md#batch-05-item-2)（已合入 [#1979](https://github.com/molis-ai/molis-work/pull/1979)） |
|  | [SQLite 第二步切换](reference/batches/05.md#batch-05-item-3)（已合入 [#1979](https://github.com/molis-ai/molis-work/pull/1979)） |
|  | [版本字段与 schema 输入类型](reference/batches/05.md#batch-05-item-4)（已合入 [#1893](https://github.com/molis-ai/molis-work/pull/1893)、[#1909](https://github.com/molis-ai/molis-work/pull/1909)、[#1923](https://github.com/molis-ai/molis-work/pull/1923)、[#1939](https://github.com/molis-ai/molis-work/pull/1939)、[#1951](https://github.com/molis-ai/molis-work/pull/1951)、[#1961](https://github.com/molis-ai/molis-work/pull/1961)、[#1979](https://github.com/molis-ai/molis-work/pull/1979)，按决定 29 本批范围） |
|  | [编辑器字段整理](reference/batches/05.md#batch-05-item-5)（已合入 [#1747](https://github.com/molis-ai/molis-work/pull/1747)） |
| [06](reference/batches/06.md) | [公共资料与 Files 退役](reference/batches/06.md#batch-06-item-1)（已合入 [#2009](https://github.com/molis-ai/molis-work/pull/2009)，按本批工程交付范围，真实 Home 验收另列） |
|  | [文档记录协议与 SDK 共用实现](reference/batches/06.md#batch-06-item-2)（已合入 [#2009](https://github.com/molis-ai/molis-work/pull/2009)，按本批工程交付范围，真实 Home 验收另列） |
|  | [宿主调用整治与缓存核查](reference/batches/06.md#batch-06-item-3)（已合入 [#2009](https://github.com/molis-ai/molis-work/pull/2009)，按本批工程交付范围，真实 Home 验收另列） |
|  | [各包调用成本补齐](reference/batches/06.md#batch-06-item-4)（已合入 [#2009](https://github.com/molis-ai/molis-work/pull/2009)，按本批工程交付范围，真实 Home 验收另列） |
| [07](reference/batches/07.md) | [工作台导航、布局与 Home 插件接入](reference/batches/07.md#batch-07-item-1)（已合入 [#1853](https://github.com/molis-ai/molis-work/pull/1853)、[#1981](https://github.com/molis-ai/molis-work/pull/1981)） |
|  | [页面读取与轮询整治](reference/batches/07.md#batch-07-item-2)（已合入 [#1981](https://github.com/molis-ai/molis-work/pull/1981)、[#2009](https://github.com/molis-ai/molis-work/pull/2009)） |
|  | [Feed 投影归回插件](reference/batches/07.md#batch-07-item-3)（已合入 [#1725](https://github.com/molis-ai/molis-work/pull/1725)） |
| [08](reference/batches/08.md) | [技能包基础能力](reference/batches/08.md#batch-08-item-1) |
| [09](reference/batches/09.md) | [能力包](reference/batches/09.md#batch-09-item-2)（已合入 [#2015](https://github.com/molis-ai/molis-work/pull/2015)、[#2019](https://github.com/molis-ai/molis-work/pull/2019)、[#2030](https://github.com/molis-ai/molis-work/pull/2030)） |
|  | [助理与 Coding 接点](reference/batches/09.md#batch-09-item-1)（已合入 [#2015](https://github.com/molis-ai/molis-work/pull/2015)、[#2019](https://github.com/molis-ai/molis-work/pull/2019)、[#2030](https://github.com/molis-ai/molis-work/pull/2030)） |
| [10](reference/batches/10.md) | [统一输入公共组件](reference/batches/10.md#batch-10-item-1) |
| [11](reference/batches/11.md) | [三入口接入统一输入](reference/batches/11.md#batch-11-item-1)（已合入 [#1991](https://github.com/molis-ai/molis-work/pull/1991)、[#2016](https://github.com/molis-ai/molis-work/pull/2016)） |
| [12](reference/batches/12.md) | [Coding 执行、委派与可见状态](reference/batches/12.md#batch-12-item-1)（已合入 [#2061](https://github.com/molis-ai/molis-work/pull/2061)，历史 Full 汇总未过，合入依据见本批记录） |
|  | [材料进入项目与 Coding 接续](reference/batches/12.md#batch-12-item-2)（已合入 [#2061](https://github.com/molis-ai/molis-work/pull/2061)，历史 Full 汇总未过，合入依据见本批记录） |
|  | [草稿与返回能力](reference/batches/12.md#batch-12-item-3)（已合入 [#1952](https://github.com/molis-ai/molis-work/pull/1952)，随 13 批连接卡交付） |
| [13](reference/batches/13.md) | [服务与模型基础连接](reference/batches/13.md#batch-13-item-1)（已合入 [#1832](https://github.com/molis-ai/molis-work/pull/1832)、[#1865](https://github.com/molis-ai/molis-work/pull/1865)、[#1870](https://github.com/molis-ai/molis-work/pull/1870)、[#1881](https://github.com/molis-ai/molis-work/pull/1881)、[#1886](https://github.com/molis-ai/molis-work/pull/1886)、[#1885](https://github.com/molis-ai/molis-work/pull/1885)、[#1903](https://github.com/molis-ai/molis-work/pull/1903)、[#1952](https://github.com/molis-ai/molis-work/pull/1952)） |
| [14](reference/batches/14.md) | [字体皮肤语言 A 段](reference/batches/14.md#batch-14-item-1) |
| [15](reference/batches/15.md) | [确定组合平台服务](reference/batches/15.md#batch-15-item-1)（已合入 [#2017](https://github.com/molis-ai/molis-work/pull/2017)） |
|  | [公共来源、呈现组件与首批入口](reference/batches/15.md#batch-15-item-2)（已合入 [#2017](https://github.com/molis-ai/molis-work/pull/2017)） |
|  | [基础首页与 Feed 归属](reference/batches/15.md#batch-15-item-3)（已合入 [#2017](https://github.com/molis-ai/molis-work/pull/2017)） |
| [16](reference/batches/16.md) | [真实基线与插件切片验收 B 段](reference/batches/16.md#batch-16-item-1)（已合入 [#2031](https://github.com/molis-ai/molis-work/pull/2031)） |
|  | [现有入口整体切换 C 段](reference/batches/16.md#batch-16-item-2)（已合入 [#2031](https://github.com/molis-ai/molis-work/pull/2031)） |
| [17](reference/batches/17.md) | [风险插件基础完整路径](reference/batches/17.md#batch-17-item-1) |
| [18](reference/batches/18.md) | [Schedule 查询前置](reference/batches/18.md#batch-18-item-1) |
| [19](reference/batches/19.md) | [Work Brief 首页与简报核心](reference/batches/19.md#batch-19-item-1) |
| [20](reference/batches/20.md) | [场景与生成页面公共合同](reference/batches/20.md#batch-20-item-1)（已合入 [#2000](https://github.com/molis-ai/molis-work/pull/2000)） |
|  | [场景包声明](reference/batches/20.md#batch-20-item-2)（已合入 [#2000](https://github.com/molis-ai/molis-work/pull/2000)） |
| [21](reference/batches/21.md) | [观测采集设计与评测案例](reference/batches/21.md#batch-21-item-1) |
| [22](reference/batches/22.md) | [Sessions 来源与历史合同](reference/batches/22.md#batch-22-item-1) |
| [23](reference/batches/23.md) | [同步与团队共同设计 → SRV-1](reference/batches/23.md#batch-23-item-1) |
| [24](reference/batches/24.md) | [Prologue 采用与任务能力核准](reference/batches/24.md#batch-24-item-1) |
|  | [Memory P0 非上游余项](reference/batches/24.md#batch-24-item-2)（2026-11-11 移出本批：独立的 Memory V0 收口批，以 #2020 为基线；P1 在 [31](reference/batches/31.md#batch-31-item-2)，见 [Memory 去向](reference/requirements.md#memory-paused)） |
|  | [逐项交付与证据关联合同](reference/batches/24.md#batch-24-item-3) |
| [25](reference/batches/25.md) | [常驻、休眠与单 Home 执行恢复](reference/batches/25.md#batch-25-item-1)（已合入 [#2034](https://github.com/molis-ai/molis-work/pull/2034)，本人设备验收另列） |
|  | [按主人隔离升级失败 U3](reference/batches/25.md#batch-25-item-2)（已合入 [#2034](https://github.com/molis-ai/molis-work/pull/2034)，本人设备验收另列） |
|  | [回到上一版（U6 的回退，从 26-6 提前）](reference/batches/25.md#batch-25-item-3)（已合入 [#2034](https://github.com/molis-ai/molis-work/pull/2034)，本人设备验收另列） |
| [26](reference/batches/26.md) | [插件升级 U4](reference/batches/26.md#batch-26-item-5)（已合入 [#2079](https://github.com/molis-ai/molis-work/pull/2079)） |
|  | [状态与状态机合同与词表](reference/batches/26.md#batch-26-item-7)（已合入 [#2079](https://github.com/molis-ai/molis-work/pull/2079)） |
|  | [状态词汇门禁与文档](reference/batches/26.md#batch-26-item-8)（已合入 [#2079](https://github.com/molis-ai/molis-work/pull/2079)）（原 27-6）；[47](reference/batches/47.md)消费 26-5、26-7、26-8 |
|  | [发行配置收拢](reference/batches/26.md#batch-26-item-9)（已合入 [#2079](https://github.com/molis-ai/molis-work/pull/2079)） |
|  | 签名公证、正式 OAuth、原生组件预置、日志诊断、U5、U6 移到[发行批](#release-batch)（2026-11-14） |
| [27](reference/batches/27.md) | [基础交互体验债](reference/batches/27.md#batch-27-item-1)（已合入 [#2010](https://github.com/molis-ai/molis-work/pull/2010)，历史 Full、合同复查和本人验收见本批记录） |
|  | [代码／Diff 及性能余项](reference/batches/27.md#batch-27-item-2)（已合入 [#2010](https://github.com/molis-ai/molis-work/pull/2010)，历史 Full、合同复查和本人验收见本批记录） |
|  | [首批文案与帮助](reference/batches/27.md#batch-27-item-3)（已合入 [#2010](https://github.com/molis-ai/molis-work/pull/2010)，历史 Full、合同复查和本人验收见本批记录） |
|  | [Runtime、Goals 与沙箱余项](reference/batches/27.md#batch-27-item-4)（已合入 [#2010](https://github.com/molis-ai/molis-work/pull/2010)，历史 Full、合同复查和本人验收见本批记录） |
|  | [宿主出口、文档门禁与各包清理](reference/batches/27.md#batch-27-item-5)（已合入 [#2010](https://github.com/molis-ai/molis-work/pull/2010)，历史 Full、合同复查和本人验收见本批记录） |
| [28](reference/batches/28.md) | [采集事实接入](reference/batches/28.md#batch-28-item-1) |
| [29](reference/batches/29.md) | [历史查询与记录管理](reference/batches/29.md#batch-29-item-1) |
| [30](reference/batches/30.md) | [最小真实评测路径](reference/batches/30.md#batch-30-item-1) |
| [31](reference/batches/31.md) | [SDK 窗口一](reference/batches/31.md#batch-31-item-1) |
|  | [Memory P1：历史、交换与单一写主人](reference/batches/31.md#batch-31-item-2) |
| [32](reference/batches/32.md) | [主对话持续接单、后台任务控制与结果回流](reference/batches/32.md#batch-32-item-1) |
|  | [逐项产物、认可、返工与复核](reference/batches/32.md#batch-32-item-2) |
|  | [事项线第一片：外壳、线、事件登记、事件卡与后台任务面板](reference/batches/32.md#batch-32-item-3) |
| [33](reference/batches/33.md) | [Coding 任务与环境恢复](reference/batches/33.md#batch-33-item-1) |
|  | [材料、大清单与重启接续](reference/batches/33.md#batch-33-item-2) |
| [34](reference/batches/34.md) | [Sessions 历史实现](reference/batches/34.md#batch-34-item-1) |
| [35](reference/batches/35.md) | [引导接入已有 Sessions](reference/batches/35.md#batch-35-item-1) |
|  | [Coding A 期](reference/batches/35.md#batch-35-item-2) |
| [36](reference/batches/36.md) | [角色设置、生效与恢复](reference/batches/36.md#batch-36-item-1) |
|  | [主线第一片的合同与服务](reference/batches/36.md#batch-36-item-2) |
| [36A](reference/batches/36a.md) | [顶部栏：纸上的页签](reference/batches/36a.md#batch-36a-item-1)（七项工程均已合入，含 #2142、#2218、#2232、#2233、#2235 及复核 #2252，实物验收见批次页；[决定 52](reference/decisions.md#decision-52)） |
|  | [底栏：第十三版](reference/batches/36a.md#batch-36a-item-2)（2026-11-17 改，[决定 53](reference/decisions.md#decision-53)） |
|  | [助理对话框、事件卡与收起态](reference/batches/36a.md#batch-36a-item-3) |
|  | [Coding 逐屏](reference/batches/36a.md#batch-36a-item-4) |
|  | [设置页：一种写法](reference/batches/36a.md#batch-36a-item-5) |
|  | [首页：项目的第一页](reference/batches/36a.md#batch-36a-item-6) |
|  | [动效落地与曲线收口](reference/batches/36a.md#batch-36a-item-7) |
| [37](reference/batches/37.md) | [生成页面运行、采用与恢复](reference/batches/37.md#batch-37-item-1)（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，合后修复 [#2295](https://github.com/molis-ai/molis-work/pull/2295)、[#2298](https://github.com/molis-ai/molis-work/pull/2298)，SPC-10～11、ONB-25～28、WBR-26、S-home-page-*；本人验收 [BL-b37-generated-home-mainline-acceptance](../backlog/BL-b37-generated-home-mainline-acceptance.md)） |
|  | [事项切换与工作台状态](reference/batches/37.md#batch-37-item-2)（[#2288](https://github.com/molis-ai/molis-work/pull/2288)，合后修复 [#2295](https://github.com/molis-ai/molis-work/pull/2295)、[#2298](https://github.com/molis-ai/molis-work/pull/2298)，MLN-01～19／21～23、WLN-19／20／23／24、POLISH-62～64、决定 66；MLN-20 本人验收 [BL-b37-generated-home-mainline-acceptance](../backlog/BL-b37-generated-home-mainline-acceptance.md)） |
| [38](reference/batches/38.md) | [插件配置采用](reference/batches/38.md#batch-38-item-1) |
| [39](reference/batches/39.md) | [授权、人审与统一管理页](reference/batches/39.md#batch-39-item-1) |
|  | [可信决定回平台](reference/batches/39.md#batch-39-item-2) |
| [40](reference/batches/40.md) | [配置、工作交接与使用治理](reference/batches/40.md#batch-40-item-1)（[#2204](https://github.com/molis-ai/molis-work/pull/2204)，PFG-19、PF-A12～15；委托验收通过，见 [BL-b40-governance-help-acceptance](../../docs/qa/2026-12-27/eighth-pass.md)） |
|  | [全产品文案与按需帮助](reference/batches/40.md#batch-40-item-2)（[#2204](https://github.com/molis-ai/molis-work/pull/2204)，VUX-51～56／58～59、ONB-47～48 入口与事实；VUX-57 准备返回接续归 45-1） |
| [41](reference/batches/41.md) | [Skill 选用](reference/batches/41.md#batch-41-item-1) |
|  | [规划方法变成技能](reference/batches/41.md#batch-41-item-2) |
|  | [在设置里写自己的技能](reference/batches/41.md#batch-41-item-3) |
| [42](reference/batches/42.md) | [Skill 创作与改进完整路径](reference/batches/42.md#batch-42-item-1)：已实现并合入 `4cf1c742e6`（[#2107](https://github.com/molis-ai/molis-work/pull/2107)；最终 CI/Full/队列通过）；本人验收保留 |
| [43](reference/batches/43.md) | [`43-1` · 项目助理团执行与交付（独立 PR，排在 111／91／91B 之后）](reference/batches/43.md#batch-43-item-1) （**→ [`117-2`](reference/batches/117.md#batch-117-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`43-2` · Dataset 逐行表（`dataset_rows`）、汇总、追加与问卷去点名自动进表（独立并行 PR）](reference/batches/43.md#batch-43-item-2) （**→ [`123-2`](reference/batches/123.md#batch-123-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
| [44](reference/batches/44.md) | [合同去插件化](reference/batches/44.md#batch-44-item-1) |
|  | [项目指导回平台](reference/batches/44.md#batch-44-item-2) |
|  | [要求与认可：Goals 改为消费平台能力](reference/batches/44.md#batch-44-item-3) |
|  | [终端执行解耦](reference/batches/44.md#batch-44-item-4) |
|  | [其他插件去点名](reference/batches/44.md#batch-44-item-5) |
|  | [宿主与工作台去私路、Goals 可移除](reference/batches/44.md#batch-44-item-6) |
|  | [删除桌面胶囊、CLI 的 Goals 命令与 `goal-advance`](reference/batches/44.md#batch-44-item-7) |
|  | [叙事与命名](reference/batches/44.md#batch-44-item-8) |
| [44B](reference/batches/44b.md) | [P0 安全补洞：全局保留 `io.molis.work.` 前缀与修第三方前缀正则](reference/batches/44b.md#batch-44b-item-0)（已合入 [#2262](https://github.com/molis-ai/molis-work/pull/2262) `de25e3090d`，[决定 66](reference/decisions.md#decision-66)） |
|  | [合同、SDK、纯平台身份与 Clean v1 存储改名（D5+U13）](reference/batches/44b.md#batch-44b-item-1)（已随 [#2294](https://github.com/molis-ai/molis-work/pull/2294) `b57fd115ff` 合入） |
|  | [Shelf 收归纯平台 `modules/shelf`、彻底删除旧 Alchemist、官方集成驱动化与宿主清零](reference/batches/44b.md#batch-44b-item-2)（已随 [#2279](https://github.com/molis-ai/molis-work/pull/2279)、[#2294](https://github.com/molis-ai/molis-work/pull/2294) `b57fd115ff` 及独立复核修复 [#2308](https://github.com/molis-ai/molis-work/pull/2308) 合入；两项测试补缺移交 [106](reference/batches/106.md)） |
| [44C](reference/batches/44c.md) | [统一提供方身份与平台登记](reference/batches/44c.md#batch-44c-item-1)（2026-11-24 加，44B 两轮复核的余项，用户定一次做完；三项一起已随 [#2333](https://github.com/molis-ai/molis-work/pull/2333) `56a094ec0e` 合入，2026-11-26）；[整改 #2354 与本人验收](reference/batches/44c.md#batch-44c-remediation) |
|  | [集成驱动收尾与厂商分支清零](reference/batches/44c.md#batch-44c-item-2)（已合入；偏离 D3 用户 2026-11-26 认可） |
|  | [签名样例、G1 终点与验证欠账](reference/batches/44c.md#batch-44c-item-3)（已合入；PSD-01、PSD-02、PSD-03、PSD-06 部分达成，余项见批次文件） |
| [45](reference/batches/45.md) | [首次／项目／个人空间场景闭环（支持个人空间直接采用或新建项目，接帮助往返 VUX-57 与 `packs.save` 三语报错）](reference/batches/45.md#batch-45-item-1) （**→ [`118-2`](reference/batches/118.md#batch-118-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [官方场景包：行业观察与写作（`Feed+Pages`）、写代码（`Coding+Git+Diff+Todo` 四插件一次配齐）](reference/batches/45.md#batch-45-item-2) （**→ [`118-3`](reference/batches/118.md#batch-118-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
| [46](reference/batches/46.md) | [情境 W4 创建与准备声明（W4-3～W4-7，Lucide 顶栏槽、懒加载守 `context-toolbar` 上限与当前分区候选隔离）](reference/batches/46.md#batch-46-item-1)（单 PR 等 45 合入后推进） （**→ [`119-2`](reference/batches/119.md#batch-119-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [通用任务引导与个人场景保存／复制复用（接 45-1 补问往返与 `zh`/`en`/`ja` 三语）](reference/batches/46.md#batch-46-item-2) （**→ [`118-4`](reference/batches/118.md#batch-118-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
| [47](reference/batches/47.md) | [正式插件交付的平台前置](reference/batches/47.md#batch-47-item-1)（#2239、#2264 已合入） · [BL-586](../../docs/backlog-removed.md) |
|  | [状态机登记与只读查询](reference/batches/47.md#batch-47-item-2)（#2239、#2264 已合入，委托验收通过，见 [BL-b47-acceptance](../../docs/qa/2026-12-27/eighth-pass.md)） |
| [48](reference/batches/48.md) | [新插件创作试用路径 → 并入 114](reference/batches/48.md)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
| [49](reference/batches/49.md) | [个人同步核心 → SRV-2](reference/batches/49.md#batch-49-item-1) |
| [50](reference/batches/50.md) | [团队关键协作 → SRV-3](reference/batches/50.md#batch-50-item-1) |
| [51](reference/batches/51.md) | [双身份协作实证 → SRV-3](reference/batches/51.md#batch-51-item-1) |
| [52](reference/batches/52.md) | [每日简报、平台日历重复规则（每天／每周／每月）、设置与中断恢复（个人空间由个人助理按 `UnifiedPermissionService` 跨空间授权汇总，`Work Brief` 严守单分区隔离）](reference/batches/52.md#batch-52-item-1) （**→ [`117-4`](reference/batches/117.md#batch-117-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [初始日报与工作接续 Skill（三语正式登记）](reference/batches/52.md#batch-52-item-2) （**→ [`117-3`](reference/batches/117.md#batch-117-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [官方场景包：个人事务与每日简报（`Schedule+Work Brief+Todo+Inbox+Jelly` 五插件一次配齐，默认推荐装入个人空间）](reference/batches/52.md#batch-52-item-3) （**→ [`118-5`](reference/batches/118.md#batch-118-item-5)**，[决定 73](reference/decisions.md#decision-73)） |
| [53](reference/batches/53.md) | [`53-1` · 回执与交互余项（独立 PR，等 111／91-3／91B／46）](reference/batches/53.md#batch-53-item-1) · [BL-959](https://github.com/molis-ai/molis-work/blob/ec2620d916523def9ac8cf9450da50bebac3c393/specs/backlog/BL-959.md) 已由 [#2193](https://github.com/molis-ai/molis-work/pull/2193) 结清 （**→ [`120-3`](reference/batches/120.md#batch-120-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`53-2` · 智能呈现第二片（独立 PR，五种卡片、卡叠短动作与跨插件呈现声明，等 111／91／91B／43）](reference/batches/53.md#batch-53-item-2) （**→ [`121-2`](reference/batches/121.md#batch-121-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`53-3` · 主线第二片（独立 PR，按需懒加载「整理主线」表格页与个人空间／项目统一多来源联动，等 111／91B／105-2）](reference/batches/53.md#batch-53-item-3) （**→ [`122-2`](reference/batches/122.md#batch-122-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
| [54](reference/batches/54.md) | [轻量双通道语音输入：系统原生离线听写＋可选通用语音转写接口（免 600MB 下载、零录音残留，前置 `112-1`）](reference/batches/54.md#batch-54-item-1) （**→ [`120-2`](reference/batches/120.md#batch-120-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
| [55](reference/batches/55.md) | [`55-1` · 月／季／年重复与瘦身后 `jelly_series` 迁平台规则（按主人拆 6 个互不等待独立 PR，PR A）](reference/batches/55.md#batch-55-item-1) （**→ [`125-4`](reference/batches/125.md#batch-125-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-2` · Todo 等待按人分组催办与时长（PR B）](reference/batches/55.md#batch-55-item-2) （**→ [`125-2`](reference/batches/125.md#batch-125-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-3` · 待办整理准确率样本集（PR B）](reference/batches/55.md#batch-55-item-3) （**→ [`125-2`](reference/batches/125.md#batch-125-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-4` · 外部判断连接未连接时的降级与补连引导（零服务名硬编码，PR C）](reference/batches/55.md#batch-55-item-4) （**→ [`124-3`](reference/batches/124.md#batch-124-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-5` · 纯平台 Shelf 投放轮盘与全局快捷键（PR D）](reference/batches/55.md#batch-55-item-5) （**→ [`119-3`](reference/batches/119.md#batch-119-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-6` · 工作流查询步骤与结果映射（消费 `43-2`，PR E）](reference/batches/55.md#batch-55-item-6) （**→ [`123-4`](reference/batches/123.md#batch-123-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-7` · 旧版 Office（`.doc`／`.xls`／`.ppt`）离线提取（`BL-397`，`BL-398` 已随 `112-1` 根除，PR F）](reference/batches/55.md#batch-55-item-7) （**→ [`124-4`](reference/batches/124.md#batch-124-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`55-8` · 连续两期场景实操与按需开新期（PR B）](reference/batches/55.md#batch-55-item-8) （**→ [`118-6`](reference/batches/118.md#batch-118-item-6)**，[决定 73](reference/decisions.md#decision-73)） |
| [56](reference/batches/56.md) | [`56-1` · Attention 跨分区唤醒、克制分级角标与系统通知（轨道一：独立功能 PR，等 `111`／`91B-1`）](reference/batches/56.md#batch-56-item-1) · [BL-attention-404-by-code](../../docs/backlog-removed.md)（[#2160](https://github.com/molis-ai/molis-work/pull/2160) 已合入） （**→ [`125-3`](reference/batches/125.md#batch-125-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`56-2` · 阶段 2 新入口中 / 英 / 日三语文案与术语总复核（轨道二：独立收尾 PR，等阶段 2 全新页面合入）](reference/batches/56.md#batch-56-item-2) （**→ [`126-3`](reference/batches/126.md#batch-126-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`56-3` · N22 全量动作输入推导迁移与绝对门禁收口（轨道三：等 `111`／`112` 后按分片独立小 PR + `N22-G`）](reference/batches/56.md#batch-56-item-3) |
| [57](reference/batches/57.md) | [个人工作完整路径：网页端 + macOS 桌面端双端实走个人空间／零 Goals 项目／三套场景包／v1 真实规模造数基准／三语四皮肤（缺陷拆独立小 PR，收口 PR 结项；M1 在 REL-5）](reference/batches/57.md#batch-57-item-1) |
| [58](reference/batches/58.md) | [子代理公共交互组件](reference/batches/58.md#batch-58-item-1)：公共视图与交互端口已实现并合入 `6359987103`（[#2108](https://github.com/molis-ai/molis-work/pull/2108)；最终 CI/Full/队列通过）；本人验收保留 |
| [59](reference/batches/59.md) | [子代理双入口接入](reference/batches/59.md#batch-59-item-1)：助理与 Coding 消费 58 的公共浮窗，真实历史、输入、问卷、审批、回报及重启接续；原目录接续采用 Prologue #134/#135，43-1 的最小业务 SDK 派发随本批交付，完整助理团归 43-1。工程和隔离实操见 [#2115](https://github.com/molis-ai/molis-work/pull/2115)，本人验收单列 |
| [60](reference/batches/60.md) | [`60-1` · 外部会话直接控制与运行中跨工具／转助理交接（串行 2 PR，PR 1：只走公开接口真控，未开放工具给唤起＋转交 Molis 接着做）](reference/batches/60.md#batch-60-item-1) （**→ [`115-6`](reference/batches/115.md#batch-115-item-6)**，[决定 76](reference/decisions.md#decision-76)） |
|  | [`60-2` · 持续跟进增量汇入观测／每日简报与国内外主流工具适配及全表诚实收口（PR 2，等 `60-1`／`52`）](reference/batches/60.md#batch-60-item-2) （**→ [`115-12`](reference/batches/115.md#batch-115-item-12)**，[决定 73](reference/decisions.md#decision-73)） |
| [61](reference/batches/61.md) | [服务矩阵、现有连接与统一搜索](reference/batches/61.md#batch-61-item-1) |
|  | [自动化推荐与采用](reference/batches/61.md#batch-61-item-2) |
|  | [交给 SDK 窗口二的缺口清单](reference/batches/61.md#batch-61-item-3) |
| [62](reference/batches/62.md) | [`62-0` · Prologue 窗口 B 剩余能力补齐（含 Goal 原语）与 SDK 增量换包（PR 1，等 `91-2` 并经用户确认提交）](reference/batches/62.md#batch-62-item-0) |
|  | [`62-1A` · 四策略与 Agent 底座核心接线（PR 2：静态工具面 `act__`、对接 `105-1` 并行波、持久压缩检查点／Clean Handoff、Clean v1 合并双 MCP 流水线）](reference/batches/62.md#batch-62-item-1) |
|  | [`62-3` · 智能组合统一候选目录（独立小 PR，与 `62-4A`/`62-4B-1` 并行）](reference/batches/62.md#batch-62-item-2) |
|  | [`62-2` · 项目模型限制、出站外网边界与局域网服务放行](reference/batches/62.md#batch-62-item-2a) （**→ [`SRV-9`](reference/batches/srv-9.md#srv-9-item-1)**，[决定 106](reference/decisions.md#decision-106)） |
|  | [`62-4A` · Goal × TaskBoard 通用底座、3+1 插话、共享 `/plan→cells`、即时反馈、中性 `step_pause_mode`、Opt-In 对话板/清理接入、唯一共享 `/` `prompt-commands` 与退役 `ending-review`（`agent-host` 单主人顺序小 PR，紧接 `62-1A`、先于 `62-4B-1`，与 `62-3` 并行；[决定 76](reference/decisions.md#decision-76)、[决定 78](reference/decisions.md#decision-78)、[决定 86](reference/decisions.md#decision-86)）](reference/batches/62.md#batch-62-item-4a) |
|  | [`62-4B` · 中性 Agent 会话底座、结构化 `AgentReviewRow`（供 `121-2` 消费）、`agent-host` 二级结构化函数口（同服 `judgment-rules` 与默认模型划选 Context Bus）、类型化 `reason_code` 与单点 `project-guidance` 注入（按[决定 86](reference/decisions.md#decision-86)拆为 `62-4B-1` 运行期功能小 PR［紧接 `62-4A`、与 `62-3` 并行］→ `62-4B-2` Mode C 安静结构重构［排 `62-4B-1` 与 `63-1` 后、阶段 4 `local-host` 泳道前］；[决定 78](reference/decisions.md#decision-78)）](reference/batches/62.md#batch-62-item-4b) |
|  | [`62-1B` · 服务矩阵缺口收口（Feed 默认搜索、操作卡三语字段等）与核心服务真实闭环验收](reference/batches/62.md#batch-62-item-3) （**→ [`124-2`](reference/batches/124.md#batch-124-item-2)**，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
| [63](reference/batches/63.md) | [`63-1` · 运行事件、工具与业务结果归因、统一 SQL 聚合，复用已合入的证据批读，前置见交付行](reference/batches/63.md#batch-63-item-1) |
|  | [`63-2a` · 评测引擎、校准裁判、实验账本与跨批样本库 → `63-2b` ·「设置 › 评测」按需加载后台](reference/batches/63.md#batch-63-item-2) |
| [63A](reference/batches/63a.md) | [`63A-0` · 拆分 106KB `MemoryService` 巨类纯结构重构（有序 3 PR，PR 1：清 `BL-memory-p1-residuals`，等 `111`）](reference/batches/63a.md#batch-63a-item-0) （**→ [`116-2`](reference/batches/116.md#batch-116-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`63A-1` · 记忆形成质量与情景记忆（P2-01，PR 2：修 `sameText` 反转误合并、批量语义比对与形成预算，`MEM-45～63`）](reference/batches/63a.md#batch-63a-item-1) （**→ [`116-3`](reference/batches/116.md#batch-116-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`63A-2` · Dreaming 空闲整理（严守人工优先与分区隔离）、按需查会话原话与 Zone 1 静态常驻层（PR 3，三组对照入评测后台，`MEM-64～75`）](reference/batches/63a.md#batch-63a-item-2) （**→ [`116-4`](reference/batches/116.md#batch-116-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
| [64](reference/batches/64.md) | [`64-4/5` · 五套初始主动场景 Skill 与访谈初始化底座（按主人拆 4 PR，PR 1 先行，等 `111`／`52`／`63A-2`）](reference/batches/64.md#batch-64-item-4) （**→ [`117-5`](reference/batches/117.md#batch-117-item-5)、[`117-6`](reference/batches/117.md#batch-117-item-6)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`64-1/6/7` · 主动发现／周期报告、防抖预算门控材料触发／历史回查与安静准备（PR 2，建议不弹窗、采纳按轻重分级；按决定 76 删观察试用）](reference/batches/64.md#batch-64-item-1) （**→ [`117-7`](reference/batches/117.md#batch-117-item-7)、[`120-4`](reference/batches/120.md#batch-120-item-4)、[`117-8`](reference/batches/117.md#batch-117-item-8)**，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`64-2` · 智能组合第三片：跨插件／MCP／Skill 动态拼操作面与纯文本形态（PR 3，等 `62-3`）](reference/batches/64.md#batch-64-item-2) （**→ [`121-3`](reference/batches/121.md#batch-121-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`64-3` · 主线建议与消费 `108` `overview_projection` 的跨项目个人主线视图（PR 4，零休眠唤醒）](reference/batches/64.md#batch-64-item-3) （**→ [`122-3`](reference/batches/122.md#batch-122-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
| [65](reference/batches/65.md) | [`65-0` · Prologue 窗口 C 双平台 OS 真沙箱、兼容 fake-IP 本地出站域控代理、窗口 C 通用化与 SDK 换包（PR 1，经用户确认提交；已退役 `113-7` 落地的 `C3`）](reference/batches/65.md#batch-65-item-0) |
|  | [`65-1/2` · 公共搜索联网开关、真沙箱命令规则与隔离依赖下载（按决定 76 删除 AI 低风险代批）](reference/batches/65.md#batch-65-item-1) （**→ [`115-2`](reference/batches/115.md#batch-115-item-2)**，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`65-3` · 用户 Hooks 生命周期与 AI 禁改保护及第 `61` 批 `G-09` 自动化建议收口（按决定 76 去掉逐次脚本 SHA-256 哈希硬拦）](reference/batches/65.md#batch-65-item-3) （**→ [`115-3`](reference/batches/115.md#batch-115-item-3)**，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
| [66](reference/batches/66.md) | [`66-1` · Goal 长跑模式、写后报错当轮即时自修与简明检查命令／真实结果证据写回同一验收卡](reference/batches/66.md#batch-66-item-1) （**→ [`115-7`](reference/batches/115.md#batch-115-item-7)**，[决定 76](reference/decisions.md#decision-76)） |
|  | [`66-2` · 默认「本地检查＋1 路综合 AI 评审」（共享缓存前缀 5 路多代理评审／简化与安全专科／对抗验证按需手动开启，PR 2，对齐决定 70 `D-43`）](reference/batches/66.md#batch-66-item-2) （**→ [`115-8`](reference/batches/115.md#batch-115-item-8)**，[决定 73](reference/decisions.md#decision-73)） |
| [67](reference/batches/67.md) | [`67-1A` · `git` 插件提交签名、PR Base 分支防提权清洗与紧凑 PR／CI／评论跟进（支持手动点＋本人 GitHub 评论指令，无 Git 优雅降级）](reference/batches/67.md#batch-67-item-1a) （**→ [`115-9`](reference/batches/115.md#batch-115-item-9)**，[决定 76](reference/decisions.md#decision-76)） |
|  | [`67-1B` · Coding 挂接 `system.computer` 桌面操控、右栏浏览器及三语 OCR 围栏（PR 2，守 Coding 样式零增长）](reference/batches/67.md#batch-67-item-1b) （**→ [`115-4`](reference/batches/115.md#batch-115-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`67-2` · 评测集录入：公开基准（Terminal-Bench／SWE-bench Verified 子集）+ Molis 黄金 E2E 基线（按决定 76 解耦他批技能题）](reference/batches/67.md#batch-67-item-2) （**→ [`115-13`](reference/batches/115.md#batch-115-item-13)**，[决定 76](reference/decisions.md#decision-76)） |
| [68](reference/batches/68.md) | [新插件交付后半与 14 个样例 → 并入 114](reference/batches/68.md)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
| [69](reference/batches/69.md) | [`69-1` · 情境 W5 跨窗格／iframe 防卡死拖放底座与按落点轻重分级放入（串行 2 PR，PR 1：按需懒加载零首屏增长）](reference/batches/69.md#batch-69-item-1) （**→ [`119-4`](reference/batches/119.md#batch-119-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`69-2` · 情境 W6 纯平台 `modules/shelf` 暂存、讨论／Coding 输入框双落点与第 `61` 批 `G-03`（`BL-694`）沙箱导入收口（PR 2，衔接 `55-5`；按决定 76 清「材料篮」旧称并砍自定义触控板手势）](reference/batches/69.md#batch-69-item-2) （**→ [`119-5`](reference/batches/119.md#batch-119-item-5)**，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
| [70](reference/batches/70.md) | [`70-2/3` · Gmail 全文安全清洗与附件 + `rss` 驱动内 YouTube 纯文本字幕轨提取（零音视频下载，PR B）](reference/batches/70.md#batch-70-item-2) （**→ [`124-5`](reference/batches/124.md#batch-124-item-5)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`70-4/5/6/9` · PPT 图片图表（接 `43-2`）、Pages 个人空间模板、固定版逐段差异与后端轻量导出 Word（PR C）](reference/batches/70.md#batch-70-item-4) （**→ [`123-3`](reference/batches/123.md#batch-123-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`70-7/8` · 生成内容可追溯出处与 Cognia 材料更新结论重看清单（PR D）](reference/batches/70.md#batch-70-item-7) （**→ [`123-5`](reference/batches/123.md#batch-123-item-5)、[`124-6`](reference/batches/124.md#batch-124-item-6)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`70-10` · 行业规划技能](reference/batches/70.md#batch-70-item-10)（移交后续 [`130-1`](reference/batches/130.md#batch-130-item-1)，本期暂停） |
| [71](reference/batches/71.md) | [`71-1` · 外观自定义、纯数学可读性弱提示＋一键恢复默认（对齐决定 70 `D-33` 去暖色禁应用与无头 Chrome）、中日文 `0` 字距与助理制作 D 段（串行 2 PR，PR 1）](reference/batches/71.md#batch-71-item-1) （**→ [`126-2`](reference/batches/126.md#batch-126-item-2)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`71-2` · 隔离 Home 全入口中 / 英 / 日三语 × 全部内置与自定义外观无刷新交付 E 段（PR 2，保模型工具说明稳定单语；字体分发核对在 [REL-2](#release-batch)）](reference/batches/71.md#batch-71-item-2) （**→ [`126-3`](reference/batches/126.md#batch-126-item-3)**，[决定 73](reference/decisions.md#decision-73)） |
| [72](reference/batches/72.md) | [复杂场景设计定稿 → 并入 77](reference/batches/72.md#batch-72-item-1)（2026-11-18） |
| [73](reference/batches/73.md) | [`73-A` · 单项分享导入导出 → 并入 `114-5`](reference/batches/73.md#batch-73-item-1)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
|  | [`73-B` · 整份 Home 换机导出导入 `U7`（业务全带＋大日志可选瘦身、保遗忘墓碑、非空先拍快照）与生成插件业务数据回读（本批唯一 PR，等 `114-4`）](reference/batches/73.md#batch-73-item-3) · [BL-knowledge-restore-partial-catalog](https://github.com/molis-ai/molis-work/blob/3a6f2289a0b526d0496481ee060807c23ed337f3/specs/backlog/BL-knowledge-restore-partial-catalog.md)（已合入）、[BL-tests-umask](https://github.com/molis-ai/molis-work/blob/d5dd1fbb6aec214c743e34fba9434f7f131ae6f1/specs/backlog/BL-tests-umask.md)（#2171 已合入） |
| [74](reference/batches/74.md) | [个人同步完整交付 → SRV-5](reference/batches/74.md#batch-74-item-1) |
| [75](reference/batches/75.md) | [`75-A` · 本机使用统计与调用用量、KV-Cache 省钱及诚实费用面板（本批唯一 PR：按需懒加载只读聚合，等 `62-0`／`63-1`／`104-1`）](reference/batches/75.md#batch-75-item-1) |
|  | [`75-B` · macOS 服务菜单、快捷指令与 App Intents 安全送入 Work（PR 2：只收素材禁自动跑命令，未启用插件保底进 `system.shelf` 零丢件）](reference/batches/75.md#batch-75-item-3) （**→ [`119-6`](reference/batches/119.md#batch-119-item-6)**，[决定 73](reference/decisions.md#decision-73)） |
| [76](reference/batches/76.md) | [`76-1` · 阶段 3 全平台与主动效果收官验收（隔离 Clean v1 跨周时间线实测、`设置 › 评测` 与 `75-A` 双向对账、缺陷按主人拆独立修复 PR 先合并且必附 `validation` 零回归证据、最后出洁净验收报告 PR；真人日常观察并行至 `114-8`／`90` 签结，[决定 84](reference/decisions.md#decision-84)）](reference/batches/76.md#batch-76-item-1) |
| [77](reference/batches/77.md) | [手动场景组装 → 并入 114](reference/batches/77.md)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
| [78](reference/batches/78.md) | [个人助理场景组装入口 → 并入 114](reference/batches/78.md)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
| [79](reference/batches/79.md) | [团队身份与访问 → SRV-6](reference/batches/79.md#batch-79-item-1) |
| [80](reference/batches/80.md) | [团队实时协作 → SRV-6](reference/batches/80.md#batch-80-item-1) |
| [81](reference/batches/81.md) | [团队恢复与首版验收 → SRV-6](reference/batches/81.md#batch-81-item-1) |
| [82](reference/batches/82.md) | [Alchemist 与 CGS 场景 → 并入 114](reference/batches/82.md)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
| [83](reference/batches/83.md) | [`83-A` · 创作台通用性、14 个样例改造实测与评测基线 → 并入 `114-8`](reference/batches/83.md#batch-83-item-1)（2026-11-29，[决定 71](reference/decisions.md#decision-71)） |
|  | [`83-B` · 全站 20 插件＋5 纯平台入口智能呈现声明、三语引导文案补缺与 Clean v1 去向清账（本批唯一 PR，等 `114`；两条创作路径的走通并入 `114-8`）](reference/batches/83.md#batch-83-item-3) （**→ [`121-4`](reference/batches/121.md#batch-121-item-4)**，[决定 73](reference/decisions.md#decision-73)） |
| [84](reference/batches/84.md) | [`84-A` · 插件通用 CLI 子命令合同、自动识别终端／脚本的无感非交互 `D1/D7` 与极简一键分叉／只读旁问／脱敏导出／记忆 `C1～C4`（独立并行 2 PR，PR 1）](reference/batches/84.md#batch-84-item-1) （**→ [`115-5`](reference/batches/115.md#batch-115-item-5)**，[决定 76](reference/decisions.md#decision-76)） |
|  | [`84-B` · `E7` Coding 可交互实施计划页（PR 2：复用 `37` 安全页面底座、零私有 CSS 增长、三语，提前解锁 `85`）](reference/batches/84.md#batch-84-item-2) （**→ [`115-10`](reference/batches/115.md#batch-115-item-10)**，[决定 76](reference/decisions.md#decision-76)） |
| [85](reference/batches/85.md) | [`85-1` · 代码现代化完整流程（只读前四步一气呵成进 `84-B` 单页一次拍板、分片改造复用 `66` 独立等价／安全证明挂 `32-2`、零私有 CSS 增长，不等 `84-A`）](reference/batches/85.md#batch-85-item-1) （**→ [`115-11`](reference/batches/115.md#batch-115-item-11)**，[决定 76](reference/decisions.md#decision-76)） |
| [86](reference/batches/86.md) | [`86-A` · Coding 效率三组对照（轻量 Repo-Map／Clean Handoff／`code-mode`）与跨模型提示词剪枝实验（独立并行 2 PR，PR 1：败者代码清零、结果进「`设置 › 评测`」，不等 `114-8`）](reference/batches/86.md#batch-86-item-1) （**→ [`115-14`](reference/batches/115.md#batch-115-item-14)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`86-B` · 插件创作台流程精简同口径对照实验（PR 2：等 `114-8` 创作基线，以 Isolated Test Sandbox 冒烟测试守底）](reference/batches/86.md#batch-86-item-2) （**→ [`114-9`](reference/batches/114.md#batch-114-item-9)**，[决定 73](reference/decisions.md#decision-73)） |
| [87](reference/batches/87.md) | [团队记忆形成与融合 → SRV-7](reference/batches/87.md#batch-87-item-1) |
| [88](reference/batches/88.md) | [团队记忆发布、管理与效果 → SRV-7](reference/batches/88.md#batch-88-item-1) |
| [89](reference/batches/89.md) | [`89-A` · 情境 `W7` 与总纲收口（独立并行 3 PR，PR 1：按需懒加载保首屏预算、零 `goal` 硬编码、剔除已退役 `Files`/`Text stats`、三语）](reference/batches/89.md#batch-89-item-1) （**→ [`119-7`](reference/batches/119.md#batch-119-item-7)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`89-B` · 输入回执阶段 6 剩余场景收口（PR 2：覆盖创作台／`Schedule`／灵光／`Alchemist`／`system.shelf`／引导／`Images`，剔除 `112-2` 已砍掉的 `Jelly` AI 拆解）](reference/batches/89.md#batch-89-item-2) （**→ [`120-5`](reference/batches/120.md#batch-120-item-5)**，[决定 73](reference/decisions.md#decision-73)） |
|  | [`89-C` · 全目录 Skill 评测结果与弱效分级治理（PR 3：各专项随末步与 `114-8` 按 `63-2` 统一格式录题，不再绑定 `115-13`；内置弱效附证据修准或关默认自动，用户自建绝不自动删停）](reference/batches/89.md#batch-89-item-3) |
| [90](reference/batches/90.md) | [`90-1` · 非服务端全路线（`01`～`129` 和 `132`）最终交付对账、精简真护栏与 Bucket C 防回流总核及 M1 前 Clean v1 `version: 1` 封板交接（真缺口禁带病签结）](reference/batches/90.md#batch-90-item-1) |
| [91](reference/batches/91.md) | [`91-0a` · 设计开发 Skill（`skills/molis-design-ui/`）、规范统一与 59→9 存量设计库收口](reference/batches/91.md#batch-91-item-0a)（已合入 [#2221](https://github.com/molis-ai/molis-work/pull/2221)，[决定 60](reference/decisions.md#decision-60)） |
|  | [`91-0b` · 4 套皮肤/F1 字体/材质升级 + 原 `91-1` 底座 + 组件板 93 节 + 设置页 30 页](reference/batches/91.md#batch-91-item-0b)（已合入 [#2222](https://github.com/molis-ai/molis-work/pull/2222) + [#2230](https://github.com/molis-ai/molis-work/pull/2230)，[决定 60](reference/decisions.md#decision-60)） |
|  | [`91-0c` · 可选列表组件与插件指引](reference/batches/91.md#batch-91-item-0c)（#2635 标本保留，目录与发布移交 `91B-1` 和 `111-3a`） |
|  | [Design System 流式、布局与行为反馈统一底座](reference/batches/91.md#batch-91-item-1)（已随 `91-0b` [#2222](https://github.com/molis-ai/molis-work/pull/2222) 提前交付；[决定 54](reference/decisions.md#decision-54)、[决定 55](reference/decisions.md#decision-55)、[决定 60](reference/decisions.md#decision-60)） |
|  | [`91-2` · 平台运行流合同、60 FPS SSE 与 Agent Host 首轮提示词瘦身（4–8K）及热路径减负（对齐决定 70 `D-62`/`D-63`：Prologue 换包已由 `113-7` 一次完成且已删 `A4` 熔断）](reference/batches/91.md#batch-91-item-2) |
|  | [`91-2T` · 个人助理与 Coding 共用对话任务板](reference/batches/91.md#batch-91-item-2t)（按对话持续更新，共用任务板与过程页；样子 12-15 已定稿） |
|  | [`91-3` · 个人助理流式回答、任务板、过程播报与输入交互](reference/batches/91.md#batch-91-item-3) |
|  | [`91-4` · Coding 流式过程、任务板、长会话回看与输入交互](reference/batches/91.md#batch-91-item-4) |
|  | [后续开发指引与插件创作台规范同步更新](reference/batches/91.md#batch-91-item-5)（已随 `91-0a` [#2221](https://github.com/molis-ai/molis-work/pull/2221) + `91-0b` [#2222](https://github.com/molis-ai/molis-work/pull/2222) 与补清小修落稳，[决定 60](reference/decisions.md#decision-60)） |
| [91B](reference/batches/91b.md) | [`91B-0` · 先交付隔离框与统一侧栏，再用一张 PR 收拢分屏、嵌入、原处卡片定位和工作台脚本](reference/batches/91b.md#batch-91b-item-0) |
|  | [`91B-1` · 全局目录、入口、账号、市场、侧栏四视图、IM 与 4 个纯平台表面视觉打磨，补齐决定 63 其余令牌](reference/batches/91b.md#batch-91b-item-1)（`91B-0` 后与 `111-3a` 依次接入。创作台归 [114-2](reference/batches/114.md#batch-114-item-2)，审批与恢复组件归 [121-2](reference/batches/121.md#batch-121-item-2)） |
|  | [`91B-2` · 工作主干 9 插件 + 官方连接器驱动全面打磨（与 `91B-3` 零冲突并行）](reference/batches/91b.md#batch-91b-item-2) |
|  | [`91B-3` · 创作数据 5 + 收集知识 3 + 研发工具（Git/Diff）全面打磨（与 `91B-2` 零冲突并行）](reference/batches/91b.md#batch-91b-item-3) |
|  | [`91B-4` · 全站轻动效收口、残余共享样式混用清零与轻量确定性底线防回归守卫](reference/batches/91b.md#batch-91b-item-4)（`#2258` 已提前结清共享样式去插件名，本项清零残余 7 条混合规则［`form` 3 + `coding` 4］并跑 `113-2` 精简真护栏，[决定 65](reference/decisions.md#decision-65)、[决定 70](reference/decisions.md#decision-70)） |
| [92](reference/batches/92.md) | [把图片下载的漏测命令补进手册](reference/batches/92.md#batch-92-item-1) · [#2144](https://github.com/molis-ai/molis-work/pull/2144) 已合入 |
|  | [把「打开数据库会不会创建文件」写准确](reference/batches/92.md#batch-92-item-2) · [#2145](https://github.com/molis-ai/molis-work/pull/2145) 已合入 |
|  | [让 Goals 测试即使报错也关干净](reference/batches/92.md#batch-92-item-3) · [#2146](https://github.com/molis-ai/molis-work/pull/2146) 已合入 |
| [93](reference/batches/93.md) | [确认页面关掉时，两个正在做的请求各收到自己的取消原因](reference/batches/93.md#batch-93-item-1) · [#2148](https://github.com/molis-ai/molis-work/pull/2148) 已合入 |
|  | [关掉侧栏浏览器后，清掉还没挂好的监听](reference/batches/93.md#batch-93-item-2) · [#2149](https://github.com/molis-ai/molis-work/pull/2149) 已合入 |
| [94](reference/batches/94.md) | [重新安装同版本开发 App 后，用上刚编出来的版本](reference/batches/94.md#batch-94-item-1) · [#2162](https://github.com/molis-ai/molis-work/pull/2162) 已合入 |
| [95](reference/batches/95.md) | [把 Feed 连数据库的旧函数名改准确](reference/batches/95.md#batch-95-item-1) · [#2151](https://github.com/molis-ai/molis-work/pull/2151) 已合入 |
|  | [资讯更新点过「现在做」，睡醒后直接做](reference/batches/95.md#batch-95-item-2) · [#2151](https://github.com/molis-ai/molis-work/pull/2151) 已合入 |
|  | [错过的任务统一留七天，到期一次说清跳过了几件](reference/batches/95.md#batch-95-item-3) · [#2151](https://github.com/molis-ai/molis-work/pull/2151) 已合入 |
| [96](reference/batches/96.md) | [编辑一项定时任务时，只查这一项](reference/batches/96.md#batch-96-item-1) · [#2165](https://github.com/molis-ai/molis-work/pull/2165) 已合入 |
|  | [定时任务失败时，开着的详情立刻显示原因](reference/batches/96.md#batch-96-item-2) · [#2165](https://github.com/molis-ai/molis-work/pull/2165) 已合入 |
| [97](reference/batches/97.md) | [助理只汇报结果时，别占用继续干活的次数](reference/batches/97.md#batch-97-item-1) · [#2176](https://github.com/molis-ai/molis-work/pull/2176) 已合入 |
|  | [同一项目同时办完几件事，助理合起来报一次](reference/batches/97.md#batch-97-item-2) · [#2176](https://github.com/molis-ai/molis-work/pull/2176) 已合入 |
| [98](reference/batches/98.md) | [让两家插件都能提供同一种材料，还能按来源挑](reference/batches/98.md#batch-98-item-1) · [#2154](https://github.com/molis-ai/molis-work/pull/2154) 已合入 |
| [99](reference/batches/99.md) | [在 Coding 的本轮变更里列出确实删掉的文件](reference/batches/99.md#batch-99-item-1)（#2207 已合入） |
| [100](reference/batches/100.md) | [路线书勘误、决定 57/58 落盘与 `100`～`105` 正式入列](reference/batches/100.md#batch-100-item-1)（2026-11-20 加，#2186 已合入，[决定 58](reference/decisions.md#decision-58)） |
|  | [反效果门禁精准松绑与 CI 碎作业合并](reference/batches/100.md#batch-100-item-2)（#2188 已合入） |
| [101](reference/batches/101.md) | [现役 P0 功能故障、英文模式断链与安全异常修复](reference/batches/101.md#batch-101-item-1)（2026-11-20 加，#2189 已合入，[决定 58](reference/decisions.md#decision-58)） |
|  | [零误报死文件清理与热路径/生命周期泄漏止血](reference/batches/101.md#batch-101-item-2)（#2189 已合入） |
| [102](reference/batches/102.md) | [工作台去 Layer 1 双套 iframe、拆插件基础 CSS 与清理前端热路径](reference/batches/102.md#batch-102-item-1)（2026-11-20 加，前置 100-2、36A，不等 38～89，[决定 58](reference/decisions.md#decision-58)；#2216、`#2229` 已合入） |
|  | [沙箱批量 RSS/CPU 监控与 Tauri 桌面壳/端口/CLI 维护硬化](reference/batches/102.md#batch-102-item-2)（#2196、`#2226` 已合入） |
| [103](reference/batches/103.md) | [休眠项目唤醒索引、热点库长连接复用与 `ProjectLine` 纯读并发](reference/batches/103.md#batch-103-item-1)（2026-11-20 加，前置 101，不等 38～89，[决定 58](reference/decisions.md#decision-58)；#2205 已合入 `1faf24dbf0`） |
|  | [Host/MCP/Sessions 热路径去全量扫描、异步化与高收益冗余清理](reference/batches/103.md#batch-103-item-2)（#2211 已合入 `7acf6bea7a`） |
| [104](reference/batches/104.md) | [单次 AI 调用、本人授权的备用模型与逐次请求回执](reference/batches/104.md#batch-104-item-1)（`104-1a` 接 [91-2](reference/batches/91.md#batch-91-item-2)，`104-1b` 按实际调用逐插件核验） |
|  | [面向非技术用户的全站结构化三语（`zh`/`en`/`ja`）大白话报错转译与无损安全重试](reference/batches/104.md#batch-104-item-2) |
| [105](reference/batches/105.md) | [`105-1` · 工作区命令授权与沙箱核验、重启续接和批量审批逐项结算](reference/batches/105.md#batch-105-item-1) |
|  | [单引擎子代理终态缓存核验（113 PR-4 已合二为一）、Mainline 增量校验、「AI 记下的约定」原地修改与预览写按钮禁用](reference/batches/105.md#batch-105-item-2) （其中 ③ **→ [`116-3`](reference/batches/116.md#batch-116-item-3)**，[决定 73](reference/decisions.md#decision-73)、[决定 78](reference/decisions.md#decision-78)） |
| [106](reference/batches/106.md) | [分区根 `partitionRoot()`、保留分区守卫与 `listPartitions()` 全量归类](reference/batches/106.md#batch-106-item-1)（2026-11-22 加，UPP 批 A 只加不删，前置 `44B`，已合入 [#2314](https://github.com/molis-ai/molis-work/pull/2314) 及复查修复 `#2316`～`#2323`，[决定 66](reference/decisions.md#decision-66)） |
|  | [Home 单张安装表、`partition_plugins`、`partitions.plugins.set` 与新每分区装配](reference/batches/106.md#batch-106-item-2)（已合入） |
|  | [新平台基础设施：`person-settings`、`evidence`、到期登记、声明式 `overview_projection` 与 Manifest 新字段](reference/batches/106.md#batch-106-item-3)（已合入） |
| [107](reference/batches/107.md) | [宿主全链路接通新每分区装配；6 个独立库插件迁 `databases.partition`、删业务表 `project_id` 并摘除各自 `personal:true`](reference/batches/107.md#batch-107-item-1)（2026-11-22 加，UPP 批 B1，前置 `106`，已合入 [#2325](https://github.com/molis-ai/molis-work/pull/2325) 及复核修复 [#2329](https://github.com/molis-ai/molis-work/pull/2329)，[决定 66](reference/decisions.md#decision-66)） |
|  | [当波删除 `databases.home.partition` 复用器、清理 6 个顶层旧库登记与清退 `106` 一次性白名单（`project_rows` 与 `artifact_join` 机制留 `109-3` 删除）](reference/batches/107.md#batch-107-item-2)（已合入 [#2325](https://github.com/molis-ai/molis-work/pull/2325)） |
| [108](reference/batches/108.md) | [插件侧接通 `personSettings`／到期回调；Todo、瘦身分表后的 Jelly、Cognia、Images、Issues 迁分区与 `databases.partition`](reference/batches/108.md#batch-108-item-1)（PR [#2348](https://github.com/molis-ai/molis-work/pull/2348) 已合入）（2026-11-22 加，UPP 批 B2，前置 `107`［已合］与 `112`［已合］，[决定 66](reference/decisions.md#decision-66)） |
|  | [个人空间总览上线（承接原 `64-3`，含主库 `attention_entries` 只读投影与助理跨项目授权开关）与门禁 G4](reference/batches/108.md#batch-108-item-2) |
|  | [当波删除 `personal:true` 与 `hidden`，同步快照与安全不变量（普通插件 `runtime.scope:"home"` 与 `projects:reach` 机制留 `109-3` 删除）](reference/batches/108.md#batch-108-item-3) |
| [109](reference/batches/109.md) | [`109-1` · 主库插件删 `project_id` 列，Feed 证据迁 `horizontal/evidence`、Work Brief 迁独立库并接个人空间总览](reference/batches/109.md#batch-109-item-1)（2026-11-22 加，UPP 批 B3，允许拆 3 个串行 PR，前置 `108`，[决定 66](reference/decisions.md#decision-66)；已合入 [#2360](https://github.com/molis-ai/molis-work/pull/2360)） |
|  | [`109-2` · Workspace Git 与 `projects.workspace.writers.*` 迁入 `plugins/native/git`（D6=B）+ Agent Host 开放审查种类与非 Git 目录降级](reference/batches/109.md#batch-109-item-2)（已合入 [#2371](https://github.com/molis-ai/molis-work/pull/2371)） |
|  | [`109-3` · 第三方沙箱包开放 `databases.partition`、全部插件合流唯一每分区装配并彻底删除双实例与旧平行装配](reference/batches/109.md#batch-109-item-3)（已合入 [#2371](https://github.com/molis-ai/molis-work/pull/2371)） |
| [110](reference/batches/110.md) | [放置、搜索、助理个人空间上下文与记忆/角色去 `project_id: null` 业务双轨](reference/batches/110.md#batch-110-item-1)（2026-11-22 加，UPP 批 B4，前置 `109` 与 [`113-8`](reference/batches/113.md#batch-113-item-8)，[决定 66](reference/decisions.md#decision-66)、[决定 70](reference/decisions.md#decision-70)） |
|  | [同步收敛（全插件统一独立分库 `<partition>/libraries/<plugin_uuid>.db` WAL）、分区启用清单独立同步（V4）、零唤醒发现与门禁 G5](reference/batches/110.md#batch-110-item-2) |
|  | [MCP 个人空间首次原地授权确认（接入 `UnifiedPermissionService` 默认长期授权，对齐决定 70 `D-22`）](reference/batches/110.md#batch-110-item-3) |
| [111](reference/batches/111.md) | [`111-1` · 发布与引用式推送引擎（个人空间固定一版带资产 UUID、项目只存引用、按 UUID 只读取用、要改另存，无跨库同提交）](reference/batches/111.md#batch-111-item-1)（2026-11-22 加，UPP 批 C，允许拆 3 个串行 PR，前置 `110`，[决定 66](reference/decisions.md#decision-66)、[决定 70](reference/decisions.md#decision-70)；推送方式 2026-11-30 由[决定 72](reference/decisions.md#decision-72)改定） |
|  | [`111-2` · 全量有业务对象插件一次完成发布声明（按资产 UUID 只读显示、另存成本插件对象；U8，统一 `ExtensionHost` 同一路径）](reference/batches/111.md#batch-111-item-2) |
|  | [`111-3` · 工作台界面定样落地（空间切换、「待发布」与项目引用，确认与占用页按需加载）、G1～G5 全量焊死、清空临时白名单与文档收尾](reference/batches/111.md#batch-111-item-3) |
| [112](reference/batches/112.md) | [`112-1` · 彻底删除 `jelly-whisper` 音视频转写与 626 MB 模型下载链（结清 `BL-122`/`BL-398`），图文提取器改名 `molis-material` 并补日文 OCR](reference/batches/112.md#batch-112-item-1)（2026-11-25 用户专项新增，拆 2 个正交并行 PR；已随 [#2337](https://github.com/molis-ai/molis-work/pull/2337) `d866aa2b57` 合入，2026-11-26） |
|  | [`112-2` · Jelly 彻底瘦身（日历日程＋纯文本/Markdown 极简随手记，砍除私有 AI 拆解/独立模型台/进展页/块级复杂结构）与标准 SQLite 关系分表重构](reference/batches/112.md#batch-112-item-2)（已随 [#2338](https://github.com/molis-ai/molis-work/pull/2338) `17face2867` 合入，2026-11-26；平台模型退役见 [#2342](https://github.com/molis-ai/molis-work/pull/2342)，委托验收通过，见 [BL-b112-acceptance](../../docs/qa/2026-12-27/eighth-pass.md)） |
| [113](reference/batches/113.md) | [`113-1`（PR0）· 路线书、需求图、双仓开发规范与 Skill 防线前移同步](reference/batches/113.md#batch-113-item-1)（**全批 `113-1`～`113-8` 已合入 `main`，且 `113.1` 按[决定 87](reference/decisions.md#decision-87) 完成 Wave 0–3 审校整改收口，解锁 `110-1`**；[决定 70](reference/decisions.md#decision-70)、[总规范](../slimming-and-unified-permissions/spec.md)）。 |
|  | [`113-2`（PR1）· 形式主义门禁、版本/Schema 校验脚本与冗余 CI 前置解绑](reference/batches/113.md#batch-113-item-2)（已合入；`pnpm health:check` 收为 **8 项真护栏**，保留 `roadmap-board-sync.yml`） |
|  | [`113-3`（PR2）· 统一长期权限服务层、行为即授权、跨时间收口与目录两层模型](reference/batches/113.md#batch-113-item-3)（已合入；`113.1` 补清 `assistant-authority.ts`、回退 `U-01`/`U-03` 并按 `#74` 放开个人空间外部代码包） |
|  | [`113-4`（PR3）· 全插件统一独立分库 WAL、Home 69→4 存储收敛、热路径提速与懒加载](reference/batches/113.md#batch-113-item-4)（已合入；`113.1` 完成 `personal-space/` → `projects/personal/` 改名；首屏等待 3 秒、4 路并发读取、隐藏帧保活 4 格归资源调度，框区数量不限只挂可见） |
|  | [`113-5`（PR4）· 插件彻底大一统（零签名/UUID/无版本/单扩展进程/统一懒加载 srcdoc）与去冗余切分](reference/batches/113.md#batch-113-item-5)（已合入；`113.1` 补齐 `file_handlers`/`ui.icon` 清洗 SVG/`toolbar_actions` 3 块、恢复 `114` 槽位 #5 的 7 个 `as-*` 动效并清零客户端 `100_000_000` 硬顶） |
|  | [`113-6`（PR5）· 全栈业务流、聊天/首页/设置/模型大一统、12 类自有资产与工作台桌面松绑](reference/batches/113.md#batch-113-item-6)（已合入；`113.1` 拆除 `modules/acceptance` 三档证据层级、移去 `SKILL_LIMITS` 业务计数顶并同步瘦身双仓 `AGENTS.md`） |
|  | [`113-7`（PR6）· 上游 Molis Prologue 全量松绑、去分类/去版本/长授权与唯一一次换包](reference/batches/113.md#batch-113-item-7)（已合入，上游换包 `cd6db35d22`；`113.1` 拆清 `prologue-taskboard.ts`） |
|  | [`113-8`（PR7）· 全仓 Zero Dead Code 终极清零、升级引擎/签名死码退场、测试革命与 C-07 补强](reference/batches/113.md#batch-113-item-8)（已合入，实盘 **66 工作区包**［保留 `apps/server/`、`horizontal/kit`、`modules/context-ledger`、`modules/attention-resumption` 并新增 dev-only `tooling/design-board`］；经决定 87 `A4-1`/`A4-2` 追认 **62 条核心 E2E + 14 分片 CI** 与 Linux 安全分片 Chrome 硬前置，**正式解锁 `110-1`**） |
| [114](reference/batches/114.md) | [`114-1` · 底座：草稿归个人、小队子代理与角色、QA 浏览器](reference/batches/114.md#batch-114-item-1)（2026-11-29 新增创作台专项，合并 48、68、73-A、77、78、82、83-A 与 91B-1 创作台段；按[决定 86](reference/decisions.md#decision-86) ③ 与[决定 87](reference/decisions.md#decision-87) 统一门禁：`114-1` 等真实底座前置 **`113`（含 `113.1`）+ `91B-0` + `127-1` + `62-4A` + `62-4B-1`** 合入即可开工（原列的 `W0-P` 按[决定 114](reference/decisions.md#decision-114)不再是前置），按 `127-1` 骨架起步、`127-3` 成员技能就绪后接入、`114-8` 收官前对齐 `127` 全量；9 步按决定 86 拆独立小 PR 与单主人顺序小 PR，[决定 71](reference/decisions.md#decision-71)） |
|  | [`114-2` · 新创作台界面与写新插件主链（含动效打磨）](reference/batches/114.md#batch-114-item-2) |
|  | [`114-3` · 安装预演与评测集](reference/batches/114.md#batch-114-item-3) |
|  | [`114-4` · 改已装插件、恢复与导出](reference/batches/114.md#batch-114-item-4) |
|  | [`114-5` · 14 个样例与分享](reference/batches/114.md#batch-114-item-5) |
|  | [`114-6` · 缺插件时去创作台补一个（原「场景组装」，[决定 166](reference/decisions.md#decision-166) 缩小）](reference/batches/114.md#batch-114-item-6) |
|  | [`114-7` · Alchemist 与 CGS（两个 PR 并行）](reference/batches/114.md#batch-114-item-7) |
|  | [`114-8` · 整项验收与评测基线](reference/batches/114.md#batch-114-item-8) |
|  | [`114-9` · 创作台流程精简对照实验（原 `86-B`）](reference/batches/114.md#batch-114-item-9)（2026-11-30 [决定 73](reference/decisions.md#decision-73) ④） |
| [115](reference/batches/115.md) | [`115-1` · 体检与第一波定样](reference/batches/115.md#batch-115-item-1)（2026-11-30 新增 Coding 专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)；含 `115-2A` 共 16 步、两波定样） |
|  | [`115-2` · 联网与下载、工作区外授权和长期命令规则](reference/batches/115.md#batch-115-item-2)（原 `65-1/2`） |
|  | [`115-2A` · TaskBoard 与长程任务执行](reference/batches/115.md#batch-115-item-2a) |
|  | [`115-3` · 用户 Hooks、统一写后校验与 AI 禁改保护](reference/batches/115.md#batch-115-item-3)（原 `65-3`） |
|  | [`115-4` · 桌面操控与右栏浏览器验证（人永远最高优先；一个对话一个页面，电脑排队，[决定 138](reference/decisions.md#decision-138)）](reference/batches/115.md#batch-115-item-4)（原 `67-1B`） |
|  | [`115-5` · 会话分叉、旁问与脱敏导出](reference/batches/115.md#batch-115-item-5)（原 `84-A`，前移） |
|  | [`115-6` · 外部 AI 工具会话直接控制与运行中交接（平台统一会话条）](reference/batches/115.md#batch-115-item-6)（原 `60-1`） |
|  | [`115-7` · Goal 长跑模式、写后即时自修与检查结果进验收卡](reference/batches/115.md#batch-115-item-7)（原 `66-1`，消费 `62-0`/`62-4A` Goal 底座） |
|  | [`115-8` · 默认 1 路 AI 评审与按需深度复查](reference/batches/115.md#batch-115-item-8)（原 `66-2`） |
|  | [`115-9` · Git 插件：提交签名、PR 防提权与 PR／CI／评论工作区](reference/batches/115.md#batch-115-item-9)（原 `67-1A`） |
|  | [`115-10` · 可交互的实施计划页（合并旧 Plan／TaskBoard、确认进切片 Goal）](reference/batches/115.md#batch-115-item-10)（原 `84-B`，先过第二波轻定样） |
|  | [`115-11` · 老代码现代化工作流（只读发现 Skill＋计划页＋切片 Goal）](reference/batches/115.md#batch-115-item-11)（原 `85`） |
|  | [`115-12` · 外部会话持续跟进汇入简报与全厂商适配表](reference/batches/115.md#batch-115-item-12)（原 `60-2`） |
|  | [`115-13` · 公开基准接入与 Molis 黄金 E2E 基线（Terminal-Bench／SWE-bench 子集＋5～6 条黄金 E2E）](reference/batches/115.md#batch-115-item-13)（原 `67-2`，解耦他批技能题） |
|  | [`115-14` · Coding 效率对照实验](reference/batches/115.md#batch-115-item-14)（原 `86-A`） |
|  | [`115-15` · 整项验收](reference/batches/115.md#batch-115-item-15) |
| [116](reference/batches/116.md) | [`116-1` · 体检与定样](reference/batches/116.md#batch-116-item-1)（2026-11-30 新增记忆专项，[决定 73](reference/decisions.md#decision-73)、[决定 75](reference/decisions.md#decision-75)、[决定 76](reference/decisions.md#decision-76)；方案 B 三层知识库模型） |
|  | [`116-2` · 记忆核心按职责拆解与旧债死码清扫](reference/batches/116.md#batch-116-item-2)（原 `63A-0`） |
|  | [`116-3` · 三层卡片模型、唯一真值多选范围、重做「设置 › 记忆」与最省心自动记](reference/batches/116.md#batch-116-item-3)（原 `105 ③`、`63A-1`） |
|  | [`116-4` · Dreaming 空闲整理、统一历史对话检索与 Zone 1 常驻层](reference/batches/116.md#batch-116-item-4)（原 `63A-2`） |
|  | [`116-5` · 整项验收（LongMemEval／LoCoMo 精选子集＋5 条黄金场景）](reference/batches/116.md#batch-116-item-5) |
| [117](reference/batches/117.md) | [`117-1` · 体检与定样](reference/batches/117.md#batch-117-item-1)（2026-11-30 新增个人助理专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)；3 个大白话入口＋轻量 Goal） |
|  | [`117-2` · 项目助理团执行与交付（主助理自动派发＋`@角色`＋轻量 Goal）](reference/batches/117.md#batch-117-item-2)（原 `43-1`） |
|  | [`117-3` · 日报与工作接续技能包](reference/batches/117.md#batch-117-item-3)（原 `52-2`） |
|  | [`117-4` · 定时简报、调度、设置与多日错过合并补跑](reference/batches/117.md#batch-117-item-4)（原 `52-1`） |
|  | [`117-5` · 五套主动场景技能与默认配置](reference/batches/117.md#batch-117-item-5)（原 `64-4`） |
|  | [`117-6` · 认识一下：给助理取名，互相认识](reference/batches/117.md#batch-117-item-6)（原 `64-5`） |
|  | [`117-7` · 主动发现、持续跟进与周期简报](reference/batches/117.md#batch-117-item-7)（原 `64-1`） |
|  | [`117-8` · 安静准备（已删除观察试用 Shadow Trial）](reference/batches/117.md#batch-117-item-8)（原 `64-7`） |
|  | [`117-10` · 助理里的终端（仅限本人，助理可读、接着办，共用底层 PTY 基础设施，[决定 111](reference/decisions.md#decision-111)）](reference/batches/117.md#batch-117-item-10) |
|  | [`117-9` · 整项验收（6～8 条黄金 E2E，含助理终端里做完一步后接着办）](reference/batches/117.md#batch-117-item-9) |
| [118](reference/batches/118.md) | [`118-1` · 体检与定样](reference/batches/118.md#batch-118-item-1)（2026-11-30 新增引导与场景包专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)；30 秒快进轨＋随时跳过） |
|  | [`118-2` · 首次／项目／个人空间场景闭环](reference/batches/118.md#batch-118-item-2)（原 `45-1`） |
|  | [`118-3` · 官方场景包：行业观察与写作、写代码](reference/batches/118.md#batch-118-item-3)（原 `45-2`） |
|  | [`118-4` · 通用任务引导与场景复用](reference/batches/118.md#batch-118-item-4)（原 `46-2`） |
|  | [`118-5` · 官方场景包：个人事务与每日简报](reference/batches/118.md#batch-118-item-5)（原 `52-3`） |
|  | [`118-6` · 连续两期场景实操与按需开新期](reference/batches/118.md#batch-118-item-6)（原 `55-8`） |
|  | [`118-7` · 整项验收](reference/batches/118.md#batch-118-item-7) |
| [119](reference/batches/119.md) | [`119-1` · 体检与定样](reference/batches/119.md#batch-119-item-1)（2026-11-30 新增情境与 Shelf 专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`119-2` · 情境 W4：创建与准备声明](reference/batches/119.md#batch-119-item-2)（原 `46-1`） |
|  | [`119-3` · Shelf 轮盘与快捷键](reference/batches/119.md#batch-119-item-3)（原 `55-5`） |
|  | [`119-4` · 情境 W5：跨窗格拖放与轻重分级](reference/batches/119.md#batch-119-item-4)（原 `69-1`） |
|  | [`119-5` · 情境 W6：纯平台 Shelf 暂存与输入框落点（无独立材料篮、不含触控板手势）](reference/batches/119.md#batch-119-item-5)（原 `69-2`） |
|  | [`119-6` · 从 macOS 其他应用送入](reference/batches/119.md#batch-119-item-6)（原 `75-3`） |
|  | [`119-7` · 情境 W7 与总纲收口（分清「让 AI 记住」vs 建待办/放收件箱/存 Shelf，「问一句」复用 `/btw`）](reference/batches/119.md#batch-119-item-7)（原 `89-A`） |
|  | [`119-8` · 整项验收](reference/batches/119.md#batch-119-item-8) |
| [120](reference/batches/120.md) | [`120-1` · 体检与定样](reference/batches/120.md#batch-120-item-1)（2026-11-30 新增输入与回执专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)、[决定 78](reference/decisions.md#decision-78)；按对话分板由 [113](reference/batches/113.md) 交付，Goal×TaskBoard＋即时反馈＋3+1 插话＋共享 `/plan→cells`＋`/` 命令归 [`62-4A`](reference/batches/62.md#batch-62-item-4a)，交互控件与 5→1 审批/3→1 恢复卡归 [121](reference/batches/121.md)） |
|  | [`120-2` · 语音输入（系统离线听写 + 可选转写服务）](reference/batches/120.md#batch-120-item-2)（原 `54`） |
|  | [`120-3` · 对话输入与对象关联回执](reference/batches/120.md#batch-120-item-3)（原 `53-1` 回执部分） |
|  | [`120-4` · 回执阶段 5：材料触发推进与会话历史回查](reference/batches/120.md#batch-120-item-4)（原 `64-6`） |
|  | [`120-5` · 回执阶段 6：其余场景与增量插件平等收口](reference/batches/120.md#batch-120-item-5)（原 `89-B`） |
|  | [`120-6` · 整项验收](reference/batches/120.md#batch-120-item-6) |
| [121](reference/batches/121.md) | [`121-1` · 体检与定样（含动态下一步推荐按钮双方案高保真对照）](reference/batches/121.md#batch-121-item-1)（2026-11-30 新增智能呈现专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`121-2` · 智能呈现第二片：各类卡片统一挂载、独占 5→1 审批／3→1 恢复卡、对话交互控件与 `acceptance` 收口](reference/batches/121.md#batch-121-item-2)（含 [121-2c「在办」圆钮统一入口、插件与 AI 声明接入及第一层智能 UI](../intelligent-surfaces/spec.md#workbench-status-circle)，原 `53-2`＋`53-1` 交互控件，[决定 78](reference/decisions.md#decision-78)） |
|  | [`121-3` · 自定义首页、跨插件选择与按需「智能整理」](reference/batches/121.md#batch-121-item-3)（原 `64-2`） |
|  | [`121-4` · 全站呈现声明补缺与旧项清账（原三语帮助与 `FSS-40` 总审计移交 `126-3`，[决定 84](reference/decisions.md#decision-84)）](reference/batches/121.md#batch-121-item-4)（原 `83-B`） |
|  | [`121-4A` · 平台统一的智能 UI](reference/batches/121.md#batch-121-item-4a)（项目首页、Work Brief、助理对话和其他插件共用[卡片、图表和交互组件](../intelligent-surfaces/spec.md#shared-intelligent-ui)） |
|  | [`121-5` · 整项验收，含四个入口联验](reference/batches/121.md#batch-121-item-5) |
| [122](reference/batches/122.md) | [`122-1` · 体检与定样](reference/batches/122.md#batch-122-item-1)（2026-11-30 新增主线专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`122-2` · 主线第二片：整理主线与事项变对象](reference/batches/122.md#batch-122-item-2)（原 `53-3`） |
|  | [`122-3` · 跨主线关联发现、智能建议与跨项目个人主线视图](reference/batches/122.md#batch-122-item-3)（原 `64-3`，升级跨主线依赖/阻塞/冲突发现） |
|  | [`122-4` · 整项验收](reference/batches/122.md#batch-122-item-4) |
| [123](reference/batches/123.md) | [`123-1` · 体检与定样](reference/batches/123.md#batch-123-item-1)（2026-11-30 新增文稿与数据专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`123-2` · Dataset 逐行存储、汇总、追加与问卷自动进表](reference/batches/123.md#batch-123-item-2)（原 `43-2`） |
|  | [`123-3` · PPT 图表（草稿一键刷新＋定稿冻结）、Pages 个人模板、版本逐段差异与 Word 导出](reference/batches/123.md#batch-123-item-3)（原 `70-4`、`70-5`、`70-6`、`70-9`） |
|  | [`123-4` · 工作流查询步骤与结果映射](reference/batches/123.md#batch-123-item-4)（原 `55-6`；并进 `124-3b` 一起做，[决定 112](reference/decisions.md#decision-112)） |
|  | [`123-5` · 生成内容出处追溯与可编辑标记（改后退场、导出零残留）](reference/batches/123.md#batch-123-item-5)（原 `70-7`；本期暂停，[决定 115](reference/decisions.md#decision-115)） |
|  | [`123-6` · 整项验收](reference/batches/123.md#batch-123-item-6) |
| [124](reference/batches/124.md) | [`124-1` · 体检与定样](reference/batches/124.md#batch-124-item-1)（2026-11-30 新增资料与外部连接专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`124-2` · 外部服务缺口收口与高频核心连接器＋通用 MCP 真实闭环验收](reference/batches/124.md#batch-124-item-2)（原 `62-1B`） |
|  | [`124-3` · 判断选模型与工作流升级](reference/batches/124.md#batch-124-item-3)（原 `55-4`；[决定 112](reference/decisions.md#decision-112)） |
|  | [`124-4` · 旧版 Office 文件离线提取](reference/batches/124.md#batch-124-item-4)（原 `55-7`） |
|  | [`124-5` · Gmail 全文与附件](reference/batches/124.md#batch-124-item-5)（原 `70-2`；`70-3` YouTube 字幕不做，用户 2026-12-24 定） |
|  | [`124-6` · Cognia 材料变更后结论重看清单（暴露平台通用变更查询口）](reference/batches/124.md#batch-124-item-6)（原 `70-8`） |
|  | [`124-8` · 工作流自己开始、分路与逐条做](reference/batches/124.md#batch-124-item-8)（2026-12-22 新增，[决定 112](reference/decisions.md#decision-112)、[119](reference/decisions.md#decision-119)） |
|  | [`124-7` · 整项验收](reference/batches/124.md#batch-124-item-7) |
| [125](reference/batches/125.md) | [`125-1` · 体检与定样](reference/batches/125.md#batch-125-item-1)（2026-11-30 新增日程待办与提醒专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)；Schedule 纯触发器化＋人用日程归 Jelly＋通用通知渠道 Manifest） |
|  | [`125-2` · 等待分组与时长、待办整理样本](reference/batches/125.md#batch-125-item-2)（原 `55-2`、`55-3`） |
|  | [`125-3` · 全平台通用通知渠道 Manifest（`notifications.channels`）、到期核实与用户自选档位](reference/batches/125.md#batch-125-item-3)（原 `56-1`） |
|  | [`125-4` · 全量 5 种日历重复（日／周／月／季／年）、`Schedule` 收口纯定时触发器、`Jelly` 人用日程与全仓调度器收敛](reference/batches/125.md#batch-125-item-4)（原 `55-1`＋`52-1` 日历重复规则，[决定 84](reference/decisions.md#decision-84)） |
|  | [`125-5` · 整项验收](reference/batches/125.md#batch-125-item-5) |
| [126](reference/batches/126.md) | [`126-1` · 体检与定样](reference/batches/126.md#batch-126-item-1)（2026-11-30 新增外观与语言专项，[决定 73](reference/decisions.md#decision-73)、[决定 76](reference/decisions.md#decision-76)） |
|  | [`126-2` · 结构化配色自定义、可读性温和提示、中日文字距与助理做皮肤（精简掉本地字体导入）](reference/batches/126.md#batch-126-item-2)（原 `71-1`；本期暂停，[决定 117](reference/decisions.md#decision-117)） |
|  | [`126-3` · 全站三语与外观总验收（全局三语＋黄金 E2E 与缺键清零）](reference/batches/126.md#batch-126-item-3)（原 `71-2`、`56-2`） |
| [127](reference/batches/127.md) | [`127-1` · 合同与新包：提示词去版本、三类、单正文与 `reply_language`，正式定名 `horizontal/prompts` 登记与双通道解析，插件声明只剩一种写法](reference/batches/127.md#batch-127-item-1)（2026-11-30 新增，等 `113` 与 `110` 合入后开工，与 `111` 并行；5 项支持批内串行小 PR，[决定 74](reference/decisions.md#decision-74)、[决定 76](reference/decisions.md#decision-76)、[决定 84](reference/decisions.md#decision-84)、[需求](../archive/prompt-governance/spec.md)） |
|  | [`127-2` · 英文化、补登记与去重](reference/batches/127.md#batch-127-item-2) |
|  | [`127-3` · 角色、技能与场景能力收口（对齐 115–126 新结构，搬迁前留一次本机默认模型轻量对照）](reference/batches/127.md#batch-127-item-3) |
|  | [`127-4` · 界面文案侧：平台不点名插件、不走词典的出口收回、二元语言分支清零、未引用词条升 CI 报错](reference/batches/127.md#batch-127-item-4) |
|  | [`127-5` · 开发文档英文化与对账（排在 `111-3b` 后；只收口已落地 `113`/`111` 与可选组件 规范英文终稿与决定 79 反填表软指引，5 份 Opt-In 合同文档由 `91B-0`/`62-4A`/`119-5`/`121-2`/`125-3` 各自同 PR 追加）](reference/batches/127.md#batch-127-item-5) |
| [128](reference/batches/128.md) | [`128-1` · 平台合同、`molisCraft.transfer` 动效内核与 `/__ui/catalog` 交互定样（定样关口）](reference/batches/128.md#batch-128-item-1)（2026-12-03 新增，等 `91B-1` 合入，与 `91B-2/3`、`62`、`104`、`105` 并行；3 项各一个 PR，[决定 80](reference/decisions.md#decision-80)、[需求](../archive/spatial-transfer/spec.md)） |
|  | [`128-2` · 外壳 `spatial-transfer` 锚点引擎、`srcdoc` 安全快照桥接与全平台既有枢纽自动接管（覆盖 A～E、G 类含 `openBehind` 后台开标签）](reference/batches/128.md#batch-128-item-2) |
|  | [`128-3` · AI 跨插件协作与端口联动 SSE `transfer_hint`（克制触发＋叠堆节流）、文档/Skill 同步与全量验收](reference/batches/128.md#batch-128-item-3) |
| [129](reference/batches/129.md) | [`129-1` · 删掉插件种类，内置插件的外部服务读取迁进扩展进程（`ExtensionHost`）（凭据只以限定用途句柄交给插件）](reference/batches/129.md#batch-129-item-1)（2026-12-10 新增，等 `110` 合入，三项互不等待，[决定 93](reference/decisions.md#decision-93)） |
|  | [`129-2` · 内置插件页面改在浏览器隔离框里渲染，与已安装插件一致（先 Issues，再其余主视图、设置页与弹层，最后删 Local Host 侧静态渲染；另等 `91B-0`）](reference/batches/129.md#batch-129-item-2) |
|  | [`129-3` · MCP 客户端凭据移入密钥库，安装器回滚与 Home 快照恢复一起改](reference/batches/129.md#batch-129-item-3) |
|  | [`129-4` · 授了联网权限的插件改走宿主转发口，守住 `C-04`（macOS 与 Linux 各一条回归；2026-12-11 新增，只等 `110`，[决定 94](reference/decisions.md#decision-94)；**2026-12-12 已合入** #3059、#3063、#3066）](reference/batches/129.md#batch-129-item-4) |
|  | [`129-5` · 插件只认 UUID，删掉内置插件的短名（2026-12-12 新增，只等 `110`，[决定 95](reference/decisions.md#decision-95)）](reference/batches/129.md#batch-129-item-5) |
|  | [`129-6` · 内置插件也是标准插件包，删掉内置专用的登记与装配（2026-12-12 新增，等 `129-1`、`129-2`、`129-5`）](reference/batches/129.md#batch-129-item-6) |
| [132](reference/batches/132.md) | [`132-1` · 现状核对与交互定样](reference/batches/132.md#batch-132-item-1) |
|  | [`132-2` · 双入口、阅读与未读](reference/batches/132.md#batch-132-item-2) |
|  | [`132-3` · 输入、草稿与可靠发送](reference/batches/132.md#batch-132-item-3) |
|  | [`132-4` · 话题、查找与来源定位](reference/batches/132.md#batch-132-item-4) |
|  | [`132-5` · 可追溯的结论与按需整理](reference/batches/132.md#batch-132-item-5) |
|  | [`132-6` · 本地联验与团队交接](reference/batches/132.md#batch-132-item-6) |

<a id="later-batches"></a>

## 后续独立批次

独立批次按各项前置安排，不计入本期第 90 批对账。[130-1 暂缓](reference/deferred.md#later-industry-planning)，第 123 批里的 [123-5](reference/batches/123.md#batch-123-5) 和第 126 批里的 [126-2](reference/batches/126.md#batch-126-2) 同样暂缓、不计入第 90 批。131、133、134 分别单独排期，互不等待，也不等 130。

| 批次 | 独立交付项 |
| --- | --- |
| [130](reference/batches/130.md) | [`130-1` · 行业规划技能、工具使用指引与现有插件协作](reference/batches/130.md#batch-130-item-1)（原 `70-10`，含增量评测与三语验收） |
| [131](reference/batches/131.md) | [`131-1` · 外部会话页面改版与工作台内整理](reference/batches/131.md#batch-131-item-1)（[高保真已定](../../docs/design/external-sessions/README.md)，控制与交接留在 [115-6](reference/batches/115.md#batch-115-item-6)） |
| [133](reference/batches/133.md) | [`133-1` · 助理最大化对话界面](reference/batches/133.md#batch-133-item-1)（[仅最大化已定样](../../docs/design/assistant-maximized/README.md)，普通浮窗保持不变） |
| [134](reference/batches/134.md) | [`134-1` · 两端现状核对与联合定样](reference/batches/134.md#batch-134-item-1) |
|  | [`134-2` · 内部说明与可见记录分离](reference/batches/134.md#batch-134-item-2) |
|  | [`134-3` · 两端共用的正文、过程与结果呈现](reference/batches/134.md#batch-134-item-3) |
|  | [`134-4` · 助理的回答与资料归属](reference/batches/134.md#batch-134-item-4) |
|  | [`134-5` · Coding 的回答、改动与检查](reference/batches/134.md#batch-134-item-5) |
|  | [`134-6` · 两端连续操作与实物验收](reference/batches/134.md#batch-134-item-6) |

<a id="server-batch"></a>

## 服务端批

排在 01～129 和 132 总验收及 M1（[`REL-5`](reference/batches/rel-5.md) `1.0.0`）发出之后，开工时间由用户定；本机批次不等它。后续服务端需求继续加在这一批。

| 批次 | 批次内内容 |
| --- | --- |
| [SRV-1](reference/batches/srv-1.md) | [`SRV-1-1` · 主干个人同步底座与 UPP＋`112-2` 瘦身后 4 表 `Jelly` 终态对账（单 PR 先行设计）](reference/batches/srv-1.md#srv-1-item-1) |
|  | [`SRV-1-2` · 身份、项目三档访问与分层协作协议（富文稿实时增量协同＋关系表按行／字段版本化同步，零 SQLite 黑盒化）](reference/batches/srv-1.md#srv-1-item-2) |
|  | [`SRV-1-3` · 同步合同、Outbox（`BL-070`）与接受 `1.0.0` 客户端的 `U5` 跨版本兼容规则](reference/batches/srv-1.md#srv-1-item-3) |
|  | [`SRV-1-4` · 团队记忆访问隔离设计与同步／共享／冲突／实时共编三语定样切片](reference/batches/srv-1.md#srv-1-item-4) |
| [SRV-2](reference/batches/srv-2.md) | [`SRV-2-A` · Rust/WASM 同步传输核心、Outbox、`>256 KiB` 大附件断点续传与冲突双版本保留底座（串行 2 PR，PR 1：附件未完禁报已全同步）](reference/batches/srv-2.md#srv-2-item-1) |
|  | [`SRV-2-B` · 成果库／置物架＋待办／`Pages`／`Schedule`／瘦身 `Jelly` 接入、大日志库留本机＋记忆遗忘墓碑同步与真实云端字节验收（PR 2）](reference/batches/srv-2.md#srv-2-item-3) |
| [SRV-3](reference/batches/srv-3.md) | [`SRV-3-A` · 平台通用实时协同合同、项目三档拦截、在途撤权与 `Pages` 人机共编实现（串行 2 PR，PR 1：零宿主特权、AI 只用发起人模型授权并标明发起人）](reference/batches/srv-3.md#srv-3-item-1) |
|  | [`SRV-3-B` · 两个真实独立身份线上双端联调、断网重启撤权实测与未覆盖插件对象清账（PR 2）](reference/batches/srv-3.md#srv-3-item-2) |
| [SRV-4](reference/batches/srv-4.md) | [`SRV-4-1` · 其余 19 个平等 UPP 分区插件（含瘦身 `Jelly`）及 132 之后的讨论 IM 共享交互与三语定样（决定 86：`SRV-1` 合入即与 `SRV-4-2` 并行零代码设计，不等 `SRV-3-B`；共享项目默认仅启用项目技能）](reference/batches/srv-4.md#srv-4-item-1) |
|  | [`SRV-4-2` · 团队记忆本机有界提炼（云端零模型密钥）、矛盾并列保留分歧与「当轮指令＞公共产物团队约定＞个人汇报偏好」优先级及三语定样（与 `SRV-4-1` 并行独立小 PR）](reference/batches/srv-4.md#srv-4-item-2) |
| [SRV-5](reference/batches/srv-5.md) | [`SRV-5-A` · 剩余约 15 个 UPP 插件按单插件独立小 PR 同步收口（不碰 `pages/`，与 `SRV-3`/`SRV-6-A` 并行）＋ 公开 SDK 插件同步验证 ＋ 整项目复制/云回收站（叠 `SRV-3-A` 后，云满／止损不锁本机；决定 86）](reference/batches/srv-5.md#srv-5-item-1) |
|  | [`SRV-5-B` · 正式云服务限额告警、D1+R2 配对备份／只读止损演练与两台真实 Apple Silicon Mac 跨版本（`1.0.0`↔最新）接续验收（独立线上验收小 PR）](reference/batches/srv-5.md#srv-5-item-3) |
| [SRV-6](reference/batches/srv-6.md) | [`SRV-6-A` · 团队身份、项目共享邀请、三档统一访问拦截与项目讨论 IM 的多人接入（独占 `server/src/im/*`，紧接 `SRV-3-A` 与 `SRV-5-A` 并行，严守 `personal` 分区与私人凭据零泄露；决定 86）](reference/batches/srv-6.md#srv-6-item-1) |
|  | [`SRV-6-B` · 全量 20 个平等 UPP 插件（含瘦身 `Jelly`）分层协同、成员在线光标与人机任务接续（决定 86：按单插件拆 ~20 个独立小 PR 并行，与 `SRV-7` 并行）](reference/batches/srv-6.md#srv-6-item-2) |
|  | [`SRV-6-C` · 在途撤权、自动清退本机共享项目副本（保本人未发离线增量进 `system.shelf`）与两名真实成员完整项目验收（独立验收小 PR）](reference/batches/srv-6.md#srv-6-item-3) |
| [SRV-7](reference/batches/srv-7.md) | [`SRV-7-A` · 共享项目获准来源采集、本机按预算有界提炼（云端零模型密钥）、矛盾并列保留分歧与撤权阻断（串行 2 PR，PR 1）](reference/batches/srv-7.md#srv-7-item-1) |
|  | [`SRV-7-B` · 成员可随时收回团队记忆发布（对齐决定 70 `D-45`）、懒加载三语管理页（安静零通知打扰）、三类交接 Zone 4 消费与接入「`设置 › 评测`」验收（PR 2）](reference/batches/srv-7.md#srv-7-item-2) |
| [SRV-8](reference/batches/srv-8.md) | [`SRV-8-A` · `arm64` 自动更新、后台秒级库级副本彩排与不打断运行中 AI 任务的延后重启／回退（本批现留 `SRV-8-B` ∥ `SRV-8-C` 2 个独立并行 PR）](reference/batches/srv-8.md#srv-8-item-1) （**→ [`REL-4-D`](reference/batches/rel-4.md#rel-4-item-4)**，[决定 82](reference/decisions.md#decision-82)） |
|  | [`SRV-8-B` · 本机端到端加密增量定时在线热备（对齐决定 70 `D-57` SQLite 热备不停写）与非空先拍快照恢复（PR 2：含记忆遗忘墓碑，排除密钥／路径／索引与大日志库）](reference/batches/srv-8.md#srv-8-item-2) |
|  | [`SRV-8-C` · 默认关闭、开启前透明预览脱敏样例的可选崩溃上报（PR 3：复用 `REL-3-A` 的脱敏摘要）](reference/batches/srv-8.md#srv-8-item-3) |
| [SRV-9](reference/batches/srv-9.md) | [`SRV-9-1` · 项目模型限制、出站外网边界、局域网服务放行与模型设置两项（原 `62-2`，不需要服务端，`REL-5` 后独立开工）](reference/batches/srv-9.md#srv-9-item-1) |

<a id="release-batch"></a>

## 发行批

只为对外发行才要的事（2026-11-14 用户定，[决定 45](reference/decisions.md#decision-45)，[发行批总则](reference/release-batch.md)）：开工时间由用户定，本机批次不等它；`REL-5`（M1 `1.0.0`）排在第 `90` 批 Clean v1 封板之后发出，保阶段 3～4 开发全程零历史兼容迁移包袱。

| 批次 | 批次内内容 |
| --- | --- |
| [REL-1](reference/batches/rel-1.md) | [`REL-1-1` · Apple Developer 签名证书与 App Store Connect `.p8` API 公证密钥（替代个人专用密码）](reference/batches/rel-1.md#rel-1-item-1) |
|  | [`REL-1-2` · 公开产品页、覆盖 OAuth 本机存储的隐私政策与服务条款起草与域名验证](reference/batches/rel-1.md#rel-1-item-2) |
|  | [`REL-1-3` · 正式外部连接应用快慢分流（细粒度 GitHub App／Notion／Linear 进 M1，Google CASA／Slack 长审并行不卡发包）](reference/batches/rel-1.md#rel-1-item-3) |
|  | [`REL-1-4` · 自研 `@prologue/sdk` 随安装包再分发内部许可记录落档](reference/batches/rel-1.md#rel-1-item-4) |
|  | [`REL-1-5` · 对外公开 `@molis-ai/molis-work-plugin-sdk` 发布面净身拆分（`SDK-06`）](reference/batches/rel-1.md#rel-1-item-5) |
| [REL-2](reference/batches/rel-2.md) | [`REL-2-1` · Apple Silicon（`arm64` 单架构）逐件重签、接通 `.p8` `api-key` 公证与 `119-6`（原 `75-B`）系统入口声明（决定 86 拆 `REL-2-PREP`［post-`113-8`+`112-1` 早启动］→ `REL-2-FINAL`［等 `120-2`+`119-6`+`REL-1-1`］；不含 `jelly-whisper`/`x64`）](reference/batches/rel-2.md#rel-2-item-1) |
|  | [`REL-2-2` · 瘦身后原生组件（`molis-material` 等，零 626 MB 语音包）随包预置与首次自检恢复（归 `REL-2-FINAL`）](reference/batches/rel-2.md#rel-2-item-2) |
|  | [`REL-2-3` · OFL／三语字体分发核对（归 `REL-2-PREP` 早启动；随决定 70 取消全套随包官方包发布者签名，签名留待未来插件市场独立服务）](reference/batches/rel-2.md#rel-2-item-3) |
| [REL-3](reference/batches/rel-3.md) | [`REL-3-A` · 本机脱敏日志轮转、Node／Rust 崩溃恢复与带导出前透明预览的纯本机诊断包（决定 86：`113-6` 后可提前启动，全程零联网）](reference/batches/rel-3.md#rel-3-item-1) |
|  | [`REL-3-B` · 消费 `W0-A` `DiagnosticLogger` 窄口补记高价值静默 `catch`（决定 86：20L 契约前移 `W0-A`，补记延至 Boy Scout／post-`76` 安静窗口按子系统小 PR，结清 `BL-812`）](reference/batches/rel-3.md#rel-3-item-2) |
| [REL-4](reference/batches/rel-4.md) | [`REL-4-A` · 基于 `90` Clean v1 `version: 1` 封板起点的合同过渡 `U5` 与门禁切换（决定 86：post-`90` 顺序小 PR，覆盖工作流／角色／`Blueprint`／保存操作面／MCP）](reference/batches/rel-4.md#rel-4-item-1) |
|  | [`REL-4-B` · 按需＋APFS `clonefile` 零拷贝库级副本升级演练 `U6` 与退回上一版衔接（决定 86：沿 `home-backup.ts` 单链紧接 `73-B` 早启动、不等 `90`，对齐决定 70 `D-57`）](reference/batches/rel-4.md#rel-4-item-2) |
|  | [`REL-4-C` · 平台自有库的轻量结构变更步骤（按序执行、先拍快照、失败留守）与协议版本标记（post-`90` 紧接 `REL-4-A`+`REL-4-B`；不恢复重型升级引擎）](reference/batches/rel-4.md#rel-4-item-3)（2026-12-04 加，[决定 82](reference/decisions.md#decision-82)） |
|  | [`REL-4-D` · `arm64` 自动更新、后台秒级副本彩排与不打断运行中 AI 任务的延后重启／回退（原 `SRV-8-A`，桌面原生单链末棒，等 `REL-2-FINAL`、`REL-4-B`、`REL-4-C`、`125-3`、`REL-1-1`）](reference/batches/rel-4.md#rel-4-item-4)（2026-12-04 提前进 M1，[决定 82](reference/decisions.md#decision-82)） |
| [REL-5](reference/batches/rel-5.md) | [`REL-5-1` · 等 `90` Clean v1 封板后，无开发环境第二台 Apple Silicon Mac 全套真机验收与 M1（`1.0.0`）正式发行立标（Clean v1 `version: 1` 起点，无历史金样）](reference/batches/rel-5.md#rel-5-item-1) |

<a id="reference"></a>

## 参考

| 要查什么 | 文件 |
| --- | --- |
| 执行边界、同批顺序、字体切换与升级窗口 | [执行规则](reference/execution-rules.md) |
| 每项怎样开工、设计、实施、验证和收尾 | [需求开发流程](reference/development-workflow.md) |
| 批次主会话从开工到合入、收尾逐步做什么（各批 Goal Prompt 的公共部分） | [批次执行手册](reference/batch-runbook.md) |
| 批次完整交付、来源、前置、并行与 UI | 每批一个文件，从 [01](reference/batches/01.md) 起；[服务端批总则](reference/server-batch.md)；[发行批总则](reference/release-batch.md) |
| 原需求、类型、待决与批次映射 | [需求来源](reference/requirements.md) |
| 近期需求 PR 的实际内容与批次去处 | [PR 来源对照](reference/requirement-prs.md) |
| 为什么这样排序、谁依赖谁 | [排期原则与依赖](reference/dependencies.md) |
| 由谁做、哪些文件独占、怎样并行 | [轨道与分工](reference/tracks.md) |
| 每阶段要形成什么、何时可退出 | [阶段与验收](reference/stages-and-acceptance.md) |
| 用户已经定了什么、还缺什么决定 | [决策记录](reference/decisions.md) |
| 暂缓、暂停与条件触发的去处 | [暂缓与条件项](reference/deferred.md) |
| 起点、历史核查与调整来由 | [基线与历史](reference/baseline-and-history.md) |
| 新需求、状态、证据和链接怎样更新 | [维护规则](reference/maintenance.md) |
