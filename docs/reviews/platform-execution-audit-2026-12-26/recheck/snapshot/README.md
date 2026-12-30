# #4161 阶段一报告复查

> **第一次复查的历史快照**　以下记录写于 #4168、#4172 和 #4162 合入之前。版本、PR 状态与本地保存说明仅对应当时。后续安排见[更新的收敛方案](../README.md)和[新版顺序表](../pr-sequence.tsv)。原文和探针文件原在 `recheck-4161.zip`（已移出工作树，SHA-256 见[复查页](../README.md#verification)）。

2026-12-26 · [审查对象](https://github.com/molis-ai/molis-work/pull/4161) · [原报告](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/report.md) · [原决策](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/decisions.md) · [原顺序](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/pr-sequence.tsv)

**建议保留固定版本归档，在用它安排实施之前补一页主干增量。** 原始 111 项、分支计数、历史 SHA 和压缩包都值得保留。以下是可单列的增量内容。#4161 的合并无需等相关产品 PR，实施次序则取决于这些 PR 的实际落点。

## 一、需要改判断的地方

### X05 的旧分支差异已不能作为当前删除依据

[原说明第 198–210 行](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/findings.md#L198-L210)和[原实测第 60 行](https://github.com/molis-ai/molis-work/blob/1fb1b43d74314ce2ef44e16f2424677ee2eaea1b/docs/reviews/platform-execution-audit-2026-12-26/report.md#L60)适用于原取证版本。[#4142](https://github.com/molis-ai/molis-work/pull/4142) 与 [#4167](https://github.com/molis-ai/molis-work/pull/4167) 合入后，[heardOf](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L219-L240) 读取同板、同节点、同会话的成功或失败等待，已没有原来的 agent 限定。[askedIn](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L954-L957) 仍要求相应问题观察为 satisfied。[nativeBack](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L265-L275) 会合并历史等待和未拒绝、未取消的已接纳尝试。

|同一份原探针，按运行顺序|原报告 V 启动参数分支|本次运行版启动参数分支|本次下一父轮问题材料|本次重启后未答问题|
|---|---:|---:|---:|---:|
|工作流审批交 Coding，父轮结束前失败与提问都已发生|1|0|1|1|
|工作流审批交 Coding，先提问，接回中才失败|0|0|1|1|
|直接 Coding，父轮结束前失败与提问都已发生|1|0|1|1|
|直接 Coding，先提问，接回中才失败|0|0|1|1|

两处 V8 条件范围分别是 [startBoundRound](https://github.com/molis-ai/molis-work/blob/be77fb05e664df6655ef34c31f2485e8e3de1e46/horizontal/agent-host/src/adapters/prologue-run.ts#L566) 和 [startInput](https://github.com/molis-ai/molis-work/blob/be77fb05e664df6655ef34c31f2485e8e3de1e46/horizontal/agent-host/src/adapters/prologue-run-start.ts#L108)。两处计数一致。四例父轮问题材料数序列均为 0、0、0、0、1。观察到的材料和未答问题均无漏投或重复迹象。没有测到每种重新领取、撤权与代次变更的排列。

[SDK heardQuestions](https://github.com/molis-ai/molis-prologue/blob/a89454233c371a1b5cb8aa7a1e83cabc883c6cdc/packages/sdk/src/orchestration/core/wait-observations.ts#L9-L24) 还核对代次、提前结束条件及子节点。Work 选择活跃帮手时有代次判断，历史读取没有直接复用这套筛选。**建议将顺序 04 和 11 标为条件项。** 先隔离代次改变、拒收后再领、同一轮多个子节点以及等待已观察但父轮未接纳的情形。保留父轮实际收件事实，有失配证据再讨论 SDK 出口。

复跑时两名帮手看到的工具数由原 T 样本的 14 和 14 变为 4 和 3。原探针仅在提示中找到角色标识时才指定角色。[#4156](https://github.com/molis-ai/molis-work/pull/4156) 移除了 Coding 固有评审角色，[#4170](https://github.com/molis-ai/molis-work/pull/4170) 已把共享名额测试改用通用帮手。后续应分别记录通用帮手和明确选用的 Character。这里无法从新旧计数单独推断哪一个提交导致分支变化。

### X02 旁边应列一项独立的重启验证

原探针等两轮都完成后再重启。根据 [#4167 记录的 ⑫](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/specs/backlog/BL-long-work-small-gaps.md#L7)，本次让两个帮手都已进入本机模型应答、父轮已完成、两个帮手尚未返回，再正常关 Host 并用同一临时 Home 重开。直接 Coding 和审批交 Coding 各跑两遍，第二遍额外读取协作等待。

|时点|任务板两个帮手|原父轮的等待|Coding 会话列表|流程步骤|
|---|---|---|---|---|
|关闭前|running × 2|waiting，pending × 2|queued|running|
|重启并复读|cancelled × 2|waiting，pending × 2，background_stopped 为真|queued|held|
|直接 Coding 再说一句，第二轮完成，列表离开 running 后复读|cancelled × 2|仍指向第一轮，两个条件仍 pending|queued|仅直接入口追加此步|

这里能确认协作等待和列表状态保留。补话确实能执行。没有验证真实桌面、通知送达、长时间后是否自愈或强杀进程。工作流的 held 可能是预期暂停，单独记录，不作为故障判据。

[onlyStopped](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L1024-L1030) 识别全停，[waitView](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L1084-L1086) 暴露全停和等待状态。[接续取件](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/rounds/goes-on-like.ts#L59-L63) 在全停时不取子结果，[Coding](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/plugins/native/coding/src/session-observation.ts#L66-L78) 仍把开放等待且没有活动轮的会话投影为 queued。建议沿原待办追查关闭与恢复时谁应结束旧等待，把「全部停止后不自行开轮」「恢复后旧等待可结束」「另一同会话等待不受影响」分开验证。现有证据无法确定应该改 SDK 恢复还是 Work 结束旧等待的条件。不能据此删光等待、按时间判完成或把问题归给 W02。

[AEG-04](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/specs/work-line/contract-design.md#L228) 已规定同一批结果默认一起接回，提前接回限于失败、等待回答或审批、依赖步骤就绪。[roundsTogether](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-work-graphs.ts#L996-L1022) 承担产品归并。顺序 05、12 要保留这三种约束和同会话多轮隔离。

## 二、与其他 PR 的实施关系

|项|本次核到的边界|建议|
|---|---|---|
|X01、X03，顺序 07、10、13|[#4135](https://github.com/molis-ai/molis-work/pull/4135) 将常规忙碌重问交给 SDK，保留已接纳但尚未告知的处理，也替换两条托管重试路径。该版本普通 CI 通过，[Full suite](https://github.com/molis-ai/molis-work/actions/runs/51974522507) 有失败，GitHub 当时报告有冲突。|先核对最终合入版本，剩余缺口才独立排单。重试未决、撤销与已扣费响应仍须分开验。|
|X03 与计费|[#4172](https://github.com/molis-ai/molis-work/pull/4172) 给同一次发送附任务编号和用途，在 [host-complete-text.ts](https://github.com/molis-ai/molis-work/blob/79871f608d4c03b600f7e3e1ad4d690c7cd704ed/horizontal/models/src/host-complete-text.ts#L558-L568) 包装 [#4135 拟移除](https://github.com/molis-ai/molis-work/pull/4135/files) 的 runManagedWithRetry，两个 PR 有 8 个同路径文件。|把任务编号、用途及响应入账带到最终单一发送链。验证同一任务的重试和附属调用不串账。避免保留旧循环来接新计费。|
|包与等待、模型|[#4168](https://github.com/molis-ai/molis-work/pull/4168) 仍是草稿，与 #4135 同路径 12 个文件。它拟引入的上游已到 #294，含对话与恢复变化。上游 [#295](https://github.com/molis-ai/molis-prologue/pull/295) 的长结果摘要仍是独立草稿。|按源码提交和包摘要重跑交错与长结果压缩。#4168 的返回结果重复修复，不能直接销掉子问题接纳或双帮手重启。|
|X06|[#4106](https://github.com/molis-ai/molis-work/pull/4106) 合并了单次调用的计量等逻辑。[Work 流式预览](https://github.com/molis-ai/molis-work/blob/8674d9705e48fcce56e09e3038f34dd933db9e4a/horizontal/agent-host/src/adapters/prologue-stream-helpers.ts#L107-L128) 在本机两版 SDK、model 与 agent 两种入口都显示输入 100 → 0 → 100。最终输入 100，输出 7。|保留预览问题。最终入账一致，无重复扣费证据。|
|W02、W11 与跨轮交接|[#4162](https://github.com/molis-ai/molis-work/pull/4162) 处理等待期间本人更新目标后的后继轮内容。#4167 修正等待期间的提示。|后继轮应拿到新目标。两项改动都不足以证明旧视图版本或跨入口认回问题已解决。|

**其余抽查。** P01 的运行和收集均为 tripped，分类与回放未识别。X04 保留早期年份和亚毫秒边界差异。W02 同数量问题替换后版本未变，W04 两种冲突分页对同修订变更处理不同，W05 已取消且动作不存在时两入口错误不同。W06 仅确认原探针断言通过，未扩展已发出推断。信件回流两组、资源排队两组的结构化结果均与 T 一致。P04 跨 Host、其他未列的候选和全部 111 组合本次没有全量重跑。

## 三、版本、强度与附件

|范围|版本|
|---|---|
|归档 [#4161](https://github.com/molis-ai/molis-work/pull/4161)，19 个文件|`1fb1b43d74314ce2ef44e16f2424677ee2eaea1b`|
|原 Work 分支观察 V / 增量 T|`94753ec7ddc6184b92fcf6a99cf461284342943f` / `b58bf87f05bb5d8e8c4817fd7d0c71b48e377a93`|
|本次 Work 构建和行为|`be77fb05e664df6655ef34c31f2485e8e3de1e46`|
|本次 Work 主干静态核对终点|`8674d9705e48fcce56e09e3038f34dd933db9e4a`|
|Work 实装 SDK 源码 / tgz SHA-256|`654115d8280d1aefe64ec27f1a79730feb25c058` / `da607ce5770d6b2d1ac3f19af9ba3d1a26dbb9b91302f7d7281ea43e6dbe30ef`|
|独立构建的最新 Prologue / #4168 拟用 tgz SHA-256|`a89454233c371a1b5cb8aa7a1e83cabc883c6cdc` / `07787d0230716933149b73ffadc8a59266735acb98ea86530296dfe7dbc47b7a`|

两包版本号均为 rc.4。Work 的实际 vendor 未变。行为版本之后的八笔 Work 提交只做增量源码核对，包括 #4170 的测试更新和 #4157 的草稿修订。最后三笔为 #4140、#4144、#4145。[#4140](https://github.com/molis-ai/molis-work/pull/4140) 在 prologue-stream.ts 删除了从桌面事件正文推断 ID 的旧路径，只使用结构化元数据。这项瘦身已落地。X06 的流式用量累计、X05 的观察和等待、Coding 会话投影及 SDK 包在这八笔中未变。

- 归档头 [CI](https://github.com/molis-ai/molis-work/actions/runs/51969608143) 和 [Roadmap](https://github.com/molis-ai/molis-work/actions/runs/51969608115) 通过。复查时没有评审线程、评审意见或评论。[开放 PR 快照](open-prs.tsv) 涵盖 Work 30 个含本 PR，Prologue 1 个。其余 Work PR 与报告文件路径交集为零。路径相交不代表行为重复。
- [提交对照](commits.tsv) 包含自 T 起 Work 39 个提交和自实装源码起 Prologue 7 个。定位对照（`locations.tsv`，原始明细表已移出工作树）包含 21 个根因候选和已降级的 X07，共 683 条引用，按仓库与路径去重为 163 个文件。45 个文件有提交触及。676 条文本行可对齐，另外 7 条手工重新定位。原行仍在也可能被新调用方式改变。这里不含 K 类保留边界。
- 本次重新构建 Work 和独立 SDK。真实隔离 Host、任务板、已装插件与本机固定模型应答。第一轮 5 文件 11 例，追加读等待 1 文件 2 例，均完成。探针通过仅表示执行完毕和现有断言成立。重启后的状态是观察值。没有重跑 T1、Full、T2、真实模型和真实账号。
- [运行记录](observations.json) 中 `coding` 取 Coding HTTP 列表的 `state`。补充探针里的布尔值 `queued` 仅记录可选字段是否返回，不能代替 `coding`。`waits[].stopped` 取自 `background_stopped`。见[分支计数](branches.tsv)和[复跑方法](reproduce.md)。

这份复查仅保存在本地。未改 PR、主工作树、产品代码、包或公开合同，未进入阶段二。
