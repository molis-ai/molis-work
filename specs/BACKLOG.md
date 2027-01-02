# 统一待办清单

2026-10-27 需求归并：原 BL-376（Alchemist 独立重做）已并入 BL-377 的[工作台升级](plugin-builder-upgrade/spec.md)，不再单独排期，编号不复用；其他文档里的历史编号由此转到现行需求。旧业务验收、记忆和结构化生成由 BL-010、BL-035、BL-306 承接，均不因此视为完成。

这里是仓库里**还没做的事**的唯一来源。2026-10-01 全量梳理 `specs/` 时，从各 spec 正文、`implementation.md`、决策记录和合入 PR 的说明中抽取、归并而来。梳理过程与逐份判定见 [合入后审查 §8](archive/post-merge-review/spec.md#8-spec-梳理)。

用法：

- 新发现的未做事项写在 [backlog/](backlog/) 的独立条目里，不再写进各自 spec 的「未完成」小节；spec 归档时，剩下的事项移到这里，并在 spec 开头注明条目编号。
- 做完一条就删掉对应条目文件，在提交说明里写编号。不改编号，不复用编号。
- 只抽取与归并，不重新设计需求。几处说法冲突的，列在「待你决定」。

新增条目使用 `BL-<语义名称>.md`，不争抢连续编号；旧编号不改、不复用。每个文件保留分组和原来的八列信息。统一查看：`node scripts/backlog-index.mjs`（摘要、分组计数、`--group/--type/--priority/--owner/--list` 筛选），逐条字段见 `node scripts/backlog-index.mjs --json`；不提交重复汇总表。以下各节保留分组说明，正文都在独立条目里。条数以 `backlog-index` 现算为准。已删除、已并入或只在分支的历史编号见[移除记录](../docs/backlog-removed.md)。

类型：**待你验收**（做完了、等用户本人试用）、**待你决定**（要用户拍板）、**未实现**、**部分实现**、**明确后续做**（原 spec 写明了留到以后）、**已知缺口**（实现里如实标注的限制）。

优先级：**高**＝影响正在用的功能或对外开放；**中**＝下一轮该做；**低**＝有需要再做。负责人按[轨道分工](post-anticorruption-roadmap/reference/tracks.md)及[事实主人](../docs/SSOT-MATRIX.md)注明维护职责。已有认领保留到实际交接；只确定了负责范围的写「执行会话待分配」。创作台、Sessions 和团队仍可整体待分配，相关轨道是协作者。

2026-11-18 确认的 22 条独立工作中，7 条并入原有交付，15 条进入第 92～99 批。见[逐条归属、估时与开工 Prompt](post-anticorruption-roadmap/reference/backlog-dispatch-2026-11-18/README.md)（历史 `first-round.md` 及分项开工稿已移至 Git 历史 `a45ddf09fc`）。

## 1. 待你验收

第 91-3 批个人助理待一骏实机体验。用中文、日文输入法在桌面端选词、换行、发送和补话，在触屏上展开过程、核对原文再回来。离开长任务后重开，不展开详情，五秒内判断成果、进展、异常和待决定事项。见[对话验收 CUI-17～19、23](conversation-execution-ui/spec.md#run-and-material-acceptance)。

第 44C 批的置物架真机、服务卡、Google Docs 导入顺序和组件板由一骏体验后逐项登记。[BL-b44c-acceptance](backlog/BL-b44c-acceptance.md)

第 111 批已按委托验收通过。桌面端已验证中断后继续设置、随手记切换去向、文稿与表格同时发布、项目引用换版与撤销、另存副本和撤回。见 [BL-b111-3a-acceptance](../docs/qa/2026-12-27/eighth-pass.md)。

第 124-7 步的资料读取、知识库重看、信息流转换、工作流核对和评测记录已通过[委托验收](../docs/qa/2026-12-27/eighth-pass.md)。真实账号的连接与撤权仍按第 124-2 步跟踪。

第 124-2 步还要试 Google 三项、Tavily 和 Brave 的真实连接，以及服务端撤权后的恢复。[BL-b124-2-acceptance](backlog/BL-b124-2-acceptance.md)

第 40 批设置、判断规则与按需帮助的委托验收已通过，见 [BL-b40-governance-help-acceptance](../docs/qa/2026-12-27/eighth-pass.md)。第 91 批前置段（`91-0a` / `91-0b`）四套皮肤、F1 字体、共享底座、组件板与设置页已通过委托验收，见 [BL-b91-0b-acceptance](../docs/qa/2026-12-27/eighth-pass.md)。第 91 批 `91-4` 的 Coding 手感、触屏、五秒看懂、引用往返和引用在真实模型下的残留见 [BL-b91-4-acceptance](backlog/BL-b91-4-acceptance.md)。

[第十轮委托验收进度](../docs/qa/2026-12-29/tenth-pass.md)（2026-12-29 暂停）。41 项均已登记进度，其中 7 项优先代验。记忆右栏、风险复查和读取重试的本地修复已通过定向回归，尚待更新签名隔离包。5 个测试文件未通过，31 个尚未启动，详见记录中的复测清单。

[第九轮委托验收](../docs/qa/2026-12-28/ninth-pass.md)逐条复核了第八轮剩余的 44 项。本轮已移除 3 项，另有 41 项仍有未完成的检查。

按[第 01 批本人试用单](post-anticorruption-roadmap/reference/acceptance-01.md)逐项试：已有实现与前置条件分别写明。分项记录见[首轮委托验收](../docs/qa/2026-12-26/backlog-acceptance.md)与[第二轮复验](../docs/qa/2026-12-26/second-pass.md)。[第三轮复验](../docs/qa/2026-12-26/third-pass.md)已核实桌面多目录选择、角色停用确认和 Inbox 详情修复。多目录、场景设置撤销和第 123-6 步已代验通过。角色生效与 Feed 到文稿的完整流程仍保留。BL-010 仍需验证完整创作场景，BL-013 仍需真实团队试用，BL-929 留待真实 Home 体验。第 16 批外观、首屏与组件板已委托验收通过，见 [BL-b16-appearance-acceptance](../docs/qa/2026-12-27/eighth-pass.md)；第 19 批 Work Brief 本人验收见 [BL-b19-work-brief-acceptance](backlog/BL-b19-work-brief-acceptance.md)；第 41 批 Skill 选用与自写技能见 [BL-b41-acceptance](backlog/BL-b41-acceptance.md)；第 33 批 Coding 与材料恢复闭环本人验收见 [BL-batch33-acceptance](backlog/BL-batch33-acceptance.md)；第 32 批事项线、交办与结果回流、逐项认可见 [BL-b32-acceptance](backlog/BL-b32-acceptance.md)；第 34 批 Sessions 历史实现本人验收见 [BL-b34-sessions-acceptance](backlog/BL-b34-sessions-acceptance.md)。第 58 批子代理公共对话部件已通过委托验收，见 [BL-b58-subtask-acceptance](../docs/qa/2026-12-28/ninth-pass.md)。第 59 批助理与 Coding 的真实入口与恢复体验见 [BL-b59-subtask-acceptance](backlog/BL-b59-subtask-acceptance.md)。第 47 批创作台、安装和管理、损包恢复及跨空间隔离已按现行规则委托验收通过，见 [BL-b47-acceptance](../docs/qa/2026-12-27/eighth-pass.md)。不要把本节整体当作可立即验收或已获认可。

第 39 批验收见[授权、人审与统一管理页的验收表](archive/agent-approval/spec.md#batch-39-kickoff)和[项目建议的 Skill 使用与撤销](archive/automation-recommender/spec.md#第-39-批证据)：本机 `4207` 真实界面的四条验收动线（授权收窄撤销与审批来源、Coding 内联审查、签名 Skill 建议启用与撤销、逐项认可 APR-15／16）于 2026-11-16 由用户委托主会话实测通过并视作验收通过（未由用户逐项手点）。GitHub 试验 PR `#1` 的两轮 `/approve` 由用户账号发出，GitHub 记录分不清本人手点与会话代发；macOS `Helper.app` 系统授权只有用户自述，未留独立授权记录；合成合并队列仓已按计划删除，缺票拦截/原头证明无法再独立复核。**待你确认 macOS 系统授权或补记录后，本行才能移出「待你验收」。**


## 2. 待你决定


## 3. 助理、记忆与动态交互

### 统一输入


## 4. 搜索、放置与工作流

### 调用次数


## 5. 插件


## 6. 连接、来源与 Onboarding


## 7. 平台与架构

[BL-hardcoding-reaudit-1211](backlog/BL-hardcoding-reaudit-1211.md) 记录按附录 B 复查 main 后还剩的几处小项，碰到同一文件时顺手改。

第 113 批收口完成后集中优化波的架构清理项见 [BL-post113-giant-unit-refactor-and-pr-advisory](backlog/BL-post113-giant-unit-refactor-and-pr-advisory.md)（巨型类与超长客户端函数拆分及非阻断 PR 增量提醒）与 [BL-post113-local-host-slimming-and-narrow-exports](backlog/BL-post113-local-host-slimming-and-narrow-exports.md)（`apps/local-host` 持续瘦身与目录子域归组；`export *` 窄入口已于 2026-12-26 完成）；原 `BL-post113-platform-plugin-names-and-reload-cleanup` 经实测已满足并移入[移除记录](../docs/backlog-removed.md)。

第 `91B-1` 批（工作台整体设计落地）合入后登记的三项交接余项见 [BL-b91b1-characters-edit-permission-actions](backlog/BL-b91b1-characters-edit-permission-actions.md)（本人明确要求助理修改指定角色即授权本次修改，无需单独设置权限）、[BL-b91b1-side-files-binary-original-export](backlog/BL-b91b1-side-files-binary-original-export.md)（工作台文件阅读器与助理共读，主内容区查看原件，助理按需读取 Markdown 正文并引用原文）与 [BL-b91b1-sessions-workbench-organize-entry](../docs/qa/2026-12-26/backlog-acceptance.md)（[131-1](post-anticorruption-roadmap/reference/batches/131.md#batch-131-item-1) 的项目内整理已在隔离环境代验，真实工具与模型另验）。

118-3 的场景包新旧版本差异对比（ONB-55）用户定为发 1.0 前再定，见 [BL-scene-upgrade-diff](backlog/BL-scene-upgrade-diff.md)。

第 111 批 111-3b（成果库的版本一律是引用）合入时登记的三项：[BL-library-orphan-bodies](backlog/BL-library-orphan-bodies.md)（成果库自存的正文没有行指向时由谁放掉）、[BL-work-assets-large-export](backlog/BL-work-assets-large-export.md)（接近 256 MiB 的资产包导出可能超时）、[BL-studio-sandbox-fixed-versions](backlog/BL-studio-sandbox-fixed-versions.md)（Studio 沙箱里试不了固定版本和发布）。

### 状态与状态机


## 8. 交给第二步（防腐整理）

本轮按「没有旧用户」清除兼容逻辑、统一装配路径。下列是梳理时看到、属于第二步范围的具体对象；第二步的完整清单在 [合入后审查 §12](archive/post-merge-review/spec.md#12-交给第二步的清单)。


## 9. 平台小项与工程流程

按[需求清单 §7](post-anticorruption-roadmap/reference/requirements.md#section-3-7)归组。只移动仍在清单里的事项，原编号、依赖与认领继续有效。

### 统一输入


### 翻译与界面用词

第 16、56 批按贡献与合同逐项处理。第 113 批收口完成后集中优化波的文案审计清零（`audit-ui-copy --strict` 剩余基线与 CI 评估；`en.json` `round`→`turn` 与未引用词条清理均已完成）见 [BL-post113-ui-copy-audit-and-i18n-hygiene](backlog/BL-post113-ui-copy-audit-and-i18n-hygiene.md)。


### 首屏加载与资源

历史数据见[字体皮肤语言的首屏实测与资源预算方案](font-and-skin-system/resource-budget.md)。第 113-2 批起，页面资源和首屏字节改为[按需实测](../docs/cli-and-development.md#first-screen-bytes)。涉及首屏加载的改动按浏览器实际请求核对清单，分别记录冷启动和再次打开时的字节数。


### Prologue 上游

随第 31、62 批处理。换包另等实际窗口。


### 记忆误记与默认设置

Memory P0 已随 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入 main；Memory P1（有界历史与恢复、SDK 侧 Export v2、历史正文权威单一写主人与通用关联对象适用条件；Molis 信封保持 v1）及短合同已随第 31 批落地。暖读延迟 [BL-1072](backlog/BL-1072.md)、总 token [BL-1073](backlog/BL-1073.md) 与[本人走查](backlog/BL-memory-own-app-walkthrough.md)继续跟踪；两项产品边界（Molis 信封内嵌 SDK Export v2／`maxEntries` 分批、直接旧 SDK 降写；显示副本已随 116-2 去掉）记 [BL-memory-p1-residuals](backlog/BL-memory-p1-residuals.md)；P2 的整理、去重和长期不用的收起已随第 116-4 步合入，规模一项按 [BL-memory-p2-scale](backlog/BL-memory-p2-scale.md) 的触发条件登记，主题导览按 [BL-memory-topic-guide](backlog/BL-memory-topic-guide.md) 触发。插件自己的对话页里哪句是本人打的，现在由插件说，开放安装别人做的插件之前要改由平台确认，见 [BL-memory-plugin-conversation-words](backlog/BL-memory-plugin-conversation-words.md)。


### 模型本身的能力

保留观察。按已定边界，平台不为模型输出写特例。


### 工程流程

工程验证与排期由碰到它的批次主会话接续。产品体验仍由各自的主人验收。

第 113 批收口完成后集中优化波的工程与测试治理项见 [BL-post113-floating-promises-cross-package-gate](backlog/BL-post113-floating-promises-cross-package-gate.md)（构建后跨包 `noFloatingPromises` 清理与盲区收口）、[BL-post113-ratchet-tail-zeroing-and-gate-slimming](backlog/BL-post113-ratchet-tail-zeroing-and-gate-slimming.md)（近零代码长尾清零与 `scripts/gates/` 过渡脚本收拢）及 [BL-post113-test-hygiene-typecheck-and-ts-strictness](backlog/BL-post113-test-hygiene-typecheck-and-ts-strictness.md)（`tests/` 类型报错、深导入、慢等待、碎片文件、动作输入推导与 TS 严格编译选项评估）。
