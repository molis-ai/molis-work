# 路线书维护

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-9"></a>

## 怎样维护这份路线书

- `spec.md` 只维护批次顺序、每项独立交付一行的内容和 reference 分类入口。完整交付、来源、前置、并行、UI、进展与证据只写在对应批次详情，不把长说明重新堆回目录。

- 每批及每片开工前先按[开发流程 §2.1](development-workflow.md#kickoff-brief)用大白话讲清楚做什么、解决什么问题、做完能看到什么、为什么排在这里、需要用户做什么，再说明交付与验收、边界和前置；范围或依赖变了先同步同一份 spec 与执行表，再继续受影响部分。
- 每批一个[批次文件](execution-rules.md)（`batches/NN.md`、`batches/srv-N.md`、`batches/rel-N.md`）：新增批次时同时写好「给人讲清楚」、多项批次的「粒度与决定 86 预评估摘要」（按[决定 86](decisions.md#decision-86) 写清按单个插件／单个独立功能拆出的清晰独立小 PR、`Mode S/L/P/C`、Wave-0 解耦需求、共享耦合 Hub 单主人排队顺序及开工前必过 Step-0 四步实码评估，严禁跨插件/跨功能大 PR，见[批次与泳道执行手册](batch-runbook.md)与[开发流程第 8.4 节](development-workflow.md#batch-grouping)）和「Goal Prompt」（只写本批特有的：批号与标题、原需求、交付清单、界面要求，以及比[批次与泳道执行手册](batch-runbook.md)更多或更严的要求；通用步骤只在手册里写，不抄进批次文件，规则变了只改手册，[决定 44](decisions.md#decision-44) / [决定 85](decisions.md#decision-85) / [决定 86](decisions.md#decision-86)）；交付、前置、顺序或 UI 要求变了，在同一个改动里同步这两节；定样定下也算，第五节写明已定和原型位置，别的批次复用它的也写；移到服务端批的编号留一个只写去处的文件。调整顺序时，批次之间的上一批／下一批链接一起改。
- 每批按原需求记录实现、工程验证、真实操作和本人验收，不能互相替代；只完成同批一部分时保留其余交付。做完的条目从 BACKLOG 删掉（在提交说明里写编号），归档做完的 spec，在[执行目录](../spec.md#execution-batches)链接的对应批次详情补日期、PR 和剩余项（收尾、暂停或交接时一次补，见[开发流程第 8.4 节](development-workflow.md#batch-grouping)）；整段完成后再更新阶段总览。
- 新需求先进 BACKLOG 或原 spec，再按[排期原则](dependencies.md#section-2)的三条和[依赖图](dependencies.md#section-4)的依赖并入[执行目录](../spec.md#execution-batches)对应批次：目录增加或调整交付行，批次详情更新来源、前置、并行和 UI 要求，需求映射补来源／类型／未决入口；阶段总览只在目标或退出条件变化时更新。需要调整顺序时在这张完整表内调整，并核对所有批次引用，不另起补充编号或聊天排期；要服务端的需求进[服务端批](server-batch.md#server-batch)，片号接着编（用户 2026-11-03 定）。一项需求从立项到收尾怎样走，见[需求开发流程](development-workflow.md)。原需求完成后才移除[需求映射](requirements.md#section-3-9)对应行。
- **实时进展唯一真相（决定 85 / 决定 88 A11 已退役并关闭 `#1743`）**：开放/合入的 PR、泳道分支与自动生成的[需求全景图](https://molis-ai.github.io/molis-work/)是唯一实时进展源；开工前只需跑 `git fetch -q origin main`、`git worktree list` 与 `gh pr list --state open` 确认独占目录无撞车，不再维护已关闭的历史认领板 `#1743`。排期仍以[执行目录](../spec.md#execution-batches)为准。每项交付合入后的结果记在[交付状态表](delivery-status.json)：一个锚点一行，写状态（已合入、部分合入、暂停、无需处理）和合入 main 的 PR 编号。全景图只读这张表、GitHub 的合入记录与开放 PR，不读正文；表中 PR 没有合入 main 的显示「待核实」，未记录的交付显示「待认领」。
- **单行长度约束（防工具截断，P1-28）**：`decisions.md` 与 `batches/*.md` 中的 Markdown 表格单行不得超过 **2,000 字符**；超长决定或交付详情须在表格行保留原锚点与摘要链接，把正文拆为下方分节列表。
- 轨道独占文件或交接变了就更新[轨道表](tracks.md#section-5)，交付行增删或改名时同步[批次与轨道对照](tracks.md#section-5-2)；为判断冲突而重测的热点记入历史，不在执行规则里累计旧统计。
- 全部阶段及已纳入交付的服务端批、发行批都走完，或者本文被新的排期取代时，按 [specs/README.md](../../README.md) 的规则归档。
