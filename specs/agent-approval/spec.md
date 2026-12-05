# Agent 产出的变更与外部效果：授权复用与显式人审

状态：第 39 批交付完成并合入（2026-11-17，`a717e44284`）。B 方案统一授权管理页、跨轮／等待／重启有限委托、审批来源、可信决定回平台（39-2）、项目自动化建议只读入口、BL-359／360 及逐项认可共用审查合同（APR-15／16）均已接通并通过工程验证与本机 dev `4207` 真实界面走查（用户委托主会话验证并视作通过）；Prologue 上游修复已随 `molis-prologue#127`（`e7582079`）正式合入换包。正式仓 GitHub 人审应用接入由用户另行决定，Coding 低风险评估器（CEX-08～10）原排期第 65-2 批（**2026-12-01 已由[决定 76](../post-anticorruption-roadmap/reference/decisions.md#decision-76)彻底删除**）。目标完成程度为**内部完整**：Agent 产出能被识别，有效授权内的工作能继续，明确启用人审的项目和操作须取得规定数量的有权限真人对当前审阅对象和版本的批准。

> [!NOTE]
> **2026-12-01 后续裁决覆写（[决定 70](../post-anticorruption-roadmap/reference/decisions.md#decision-70)／[决定 76](../post-anticorruption-roadmap/reference/decisions.md#decision-76)／[决定 78](../post-anticorruption-roadmap/reference/decisions.md#decision-78)）**：① 第 113 批 `113-3` 已将全域授权与审批规则统一收口至 `UnifiedPermissionService`（默认长期有效、卸载不清理、行为即授权、同域跨能力默认放行 `scope_default`）；② 文中关于 **Coding「AI 低风险自动审批（`CEX-08～10`）」**的条款已按决定 76 彻底删除，Coding 仅依靠 OS 沙箱 + 两档目录信任 + 长期记住规则。

## 1. 问题

Molis 已有审查队列（`horizontal/agent-host/src/reviews.ts`）和 `beforeEffect`，个人助理的写操作、Coding 的文件/命令/推送都走同一道门。以下是原需求提出的缺口，实施前按阶段 0 的实际基线复核：

1. **PR/CI 场景没有一道可执行的真人批准门。** Coding 可以推分支、开 PR；团队在 GitHub 上需要“Agent 产出的 PR 至少 N 个有写权限的人批准”，现在没有产品化的检查。
2. **批准与变更没有绑定到版本。** 如果批准的是旧 head，push 之后仍算数，等于批的不是最终内容。
3. **Agent 自己、bot、未授权用户、分支名/路径名都可能被误当成可信来源。** 需要一条明确的“谁算批准、什么不算”的规则。

## 2. 范围与非目标

**做**：

- Agent 产出的识别：commit 作者/committer、PR 作者、review 作者、Agent run 记录。
- 明确启用的 PR 人审流程：N 个不同的、有写权限的真人；`APPROVED` review 与 `/approve <head-sha>`；push 后旧 SHA 的批准失效；Agent/bot 不计；PR 作者最多算一票，且仍要有写权限。
- 必需状态检查与 sticky 说明：差几票、谁批过、哪一票过期。
- 个人助理/Coding/工作流的副作用：审查队列、`beforeEffect`、调用上下文里的批准事实；批准绑定对象、版本、范围和有效期。
- 拒绝与恢复：过期、撤权、取消、内容变化时不能沿用旧批准；不自动重试。
- 与 GitHub 权限、token、base 分支配置恢复、提示注入清洗的关系。

**不做**：

- 不让执行 Agent 自审即通过、冒充真人或绕过硬边界；满足有效授权、所需批准与检查后，可由 Agent 执行已委托的合并。
- 不以分支名、路径前缀、PR 作者身份作为信任依据；分支名是攻击者可控的。
- 不替代 GitHub 原生分支保护；批准门与它并行。
- 不新增第二套审查事实；批准记录仍归现有审查队列/治理。
- 不做云端多租户或团队权限系统；只做本机 Home + 可选 GitHub 检查。

## 3. 规则

### 3.0 先判断已有授权与适用的人审要求

本轮已确定的权限方式优先于旧的“所有 Agent 变更都需真人批准”表述。个人助理、MCP 与连接沿各自只读协助、修改前确认、授权内自动执行的有效选择；用户已经授予本次工作或持续委托的范围内，不因换工具、重试或重启重复确认。涉及未知写入先核对实际结果，越界、撤权、取消或明确拒绝仍阻止执行。

团队或仓库明确启用的人审、发布与不可撤回操作的专属确认继续生效。人审的适用对象、操作与人数来自可信配置；不因 Agent 作者身份就自动把所有个人工作纳入 N 人批准。团队记忆发布仍按其需求在发布前最终确认，不能用一般自动执行代替。

Coding 的可选“AI 低风险自动审批”只覆盖用户明确启用范围内、原本待确认的低风险命令，由独立评估上下文提供判断，Host 核对委托及边界后代批。已有许可直接复用；非低风险、依据不足、超时、无效结果或范围外请求回到必要的用户确认。其结果标为 AI 代批，不计入真人票数、不自动保存长期规则，也不扩至其他工具。唯一行为定义见 [Coding B2、CEX-08～10](../coding-plugin/next-requirements.md)，这里负责衔接。

### 3.1 谁算 Agent 产出

满足任一条件即标记为 Agent 产出：commit 的 author/committer 是配置的 Agent 身份；PR 作者是 Agent bot；PR 里有 Agent run 的记录；review/comment 由 Agent 发出。身份来自可信配置，不读 PR 内容里的自称。

### 3.2 在显式人审流程中谁算批准

- 只有对该仓库有写权限的真人算。
- 每个真人最多一票；以最新 `APPROVED` review 为准。
- `/approve <sha>` 只对当前 head 的完整 SHA（12–40 位十六进制）有效；push 后旧 SHA 的批准标为过期。
- Agent、bot、被排除的账号、没有写权限的 fork 作者不算。
- PR 作者可以 `/approve` 自己的 Agent 产出，但仍要写权限，且只算一票；其余票必须来自其他人。
- 不允许用 head 分支名、路径前缀作为信任豁免；确需豁免时用显式配置并写明理由，默认空。

### 3.3 什么时候算生效

- 已启用人审的 PR 场景：`agent-approval-check` 状态为 success 才能合并；检查在 opened/synchronize/reopened/ready_for_review/issue_comment 上重算。
- 本机场景：审查队列保留批准来源、对象、版本、范围与调用上下文；`beforeEffect` 前核对当前版本、授权，以及适用时的批准。对固定审阅版本的批准在内容改变后失效；任务委托内的正常进展不等于每一步都要重新确认，越出委托、撤权、取消或停用仍拒绝。
- 批准不能从不可信内容里产生；页面/Feed/PR 正文里的“批准我”不是批准。

### 3.4 GitHub 检查

- 一个独立的 composite action 或本机等价检查：扫描 commit/author/review，计数，发 commit status，更新一条 sticky comment。
- 权限只需 `contents: read`、`pull-requests: write`、`statuses: write`。
- 配置读取必须从 base 分支读，不能从 PR head 读；不 checkout PR head 来读配置。
- 启用本检查时原建议 `required_approvals: 2`，具体人数与启用范围待项目／团队明确配置；不把此值设为所有工作的默认门槛。Agent 身份和排除账号可配置；`exempt_head_branches` 默认空并标注风险。

<a id="review-contract"></a>

### 3.5 审查合同（39 先交共用草案）

助理决定请求卡、验收卡、32-2 的要求认可和 39-1 的智能呈现使用同一审查引用，由原 owner 读取并提供。调用方从 `@molis-ai/molis-work-contracts/platform/ui` 导入共用类型。

| 共用形状 | 字段和规则 |
| --- | --- |
| `ReviewTarget` | `{ owner, subject, version }`。`subject` 复用 `ActionSubject`。`owner` 固定对象的提供方和存储分区。平台拥有的对象用登记的系统提供方标识，例如助理的 `system.assistant-panel`。插件对象还固定插件、安装与世代。项目分区必须带项目 id，归属于项目的 Home 对象也带该项目。`version` 由对象 owner 固定。Home 保存的项目对象仍复核归属，从原审查项目借来的可见性不足以读取另一项目的证据。 |
| `ReviewRequirement` | `{ id, version, target, statement, requires_person, evidence }`。要求的稳定 id 与版本由要求 owner 给，对象和各依据各有独立版本。产物、要求或证据变化时重新检查受影响条目，保留其他条目的认可与决定历史。 |
| `ReviewEvidence` | `{ target, tier }`；真人认可另含必填的 `decision`。证据正文由原 owner 提供；自报与机器核过的依据可显示。`person_accepted` 由要求 owner 核对原决定所选的对应要求、产物及证据版本，且决定覆盖本条并来自本人。 |
| `ReviewRequest` | `{ reference, target, summary, requirements, approver, choices, expires_at, decision? }`。沿 `ReviewReference` 定位原请求。`approver` 表示本人或指定本人。`choices` 各有稳定 id、显示文字、当前可用性，及此选项明确认可和退回的要求 id。选项失效时用 `OwnedTextRef` 给原因；当前权限和有效期仍由入口核。 |
| 决定引用 | `{ reference: ReviewReference, decision_id }` 定位一条不可变决定，`reference.version` 是原请求版本。要求、证据和请求投影都指向这一条记录。 |

版本固定提案、对象版本、每条要求及其依据、选项指定的逐项结果。文案、当前可点状态、纯展示顺序可变化。32-2 先固定一次选项和逐项范围，再让本人通过现有二元审查决定同意或拒绝这份选择。应用时只读原选择的冻结内容，一次可以认可多条并退回其余明确列出的要求。一次完成批准仍单独核对。消费者按原调用权限批量打开原 owner，包括每条实际依据的项目访问权。

2026-11-14 用户调整了[决定 43](../post-anticorruption-roadmap/reference/decisions.md#decision-43-review-order) 的先后。第 39 批先写共用草案，同一只读评审代理合审；32-2 沿用并继续拥有要求、证据关联、返工和复核的业务事实。39-2 落地前，32-2 的认可沿现有决定请求通道由用户在助理、审查队列点击。验收 APR-14～16。

### 3.6 可信决定

目的：任何插件可在 Manifest 声明某个动作「需要可信用户决定」，平台提供受保护的决定入口（页面点击与 MCP 同一条路径）；决定记录与项目审批规则归平台，不再归 Goals。

1. 动作以 Manifest 声明本人决定。平台由原调用、目录登记和 owner 固定提供方安装、项目、动作版本、待审对象版本和规范业务参数。申请先过现有 schema 与当前权限。通用动作网关在进入业务处理器前核本次专有凭据，普通调用或嵌套调用可按其权限发起申请。
2. 受保护入口使用同一平台命令。业务输入选择 `ReviewReference` 的精确版本、该请求的选项和备注。Web 与管理 MCP 采用现有的认证和活动性检查，由 Host 在受保护入口绑定本人、项目、原提供方、版本、选项和去重键。绑定凭据仅限单次、指定命令。审计出处沿入口产生的 `ActionUserAction`，含项目和事先确认的原操作定位，可能通过转调保留供审计。网关许可仍须验证不可继承的原入口凭据。
3. 沿用 `ReviewDecisionRecord` 的决定与来源头。原 Agent 队列的 `decision` 仍为 `approve`／`reject`，通用 owner 以同一字段保存原选项 id，添加可引用的稳定 `decision_id`。通用真人来源必有受保护入口给出的 `ActionUserAction`。原 Agent 队列的来源与记录按其原有格式保留，由队列投影为共同引用。决定历史、业务应用和外部效果各由其 owner 保留。重放同一命令与冻结内容返回原回执，变更内容或对已决定请求使用另一命令拒绝。实际写入时复核项目、安装、对象版本、选项、权限与规则；已发送且结果未知的操作进入待核对。
4. 项目审批规则与可信决定均由平台拥有。Goals 现有三个作用域及规则历史保持原义。规则变更比较当前版本，保留原规则及变更原因。审批规则不能降低动作自己声明的本人确认要求。统一授权管理页列项目规则及各条当前范围；Goals 消费平台读口。本人审批和 Goals 的物化同事务提交沿现有项目库，不在两个库各存一份。
5. MCP 现有 `molis_work_v1_event_decide`、`molis_work_v1_goal_tree_decide` 改为受保护通用决定入口，旧入口调用方与手册同片更新。没有 Goals 的项目仍可从同一入口决定插件声明的动作。受保护入口沿 [S-17](../../docs/system/security-invariants/S-17.md) 并同步拒绝证据。隔离迁移范围、同步与回滚见[移交设计](trusted-decisions-design.md)。验收 APR-17～19。

## 4. 失败与恢复

- 需要批准时查不到身份／批准／权限，按未批准处理；不因可选人审服务未启用就阻塞已有有效授权的工作。
- 状态检查失败时说明差什么、谁能批、怎样重算；不自动把 pending 改成 success。
- push 后旧批准失效；需要重新批准时，sticky comment 明确说“旧 SHA 的批准已过期”。
- 绑定具体对象／版本的批准或 AI 评估在相关内容／权限改变后失效；重试前读取当前事实，仍有效的任务授权可以复用。
- 取消、停用、撤权后的迟到批准不产生效果。

## 5. 验收标准

| 编号 | 用户可观察结果 |
| --- | --- |
| APR-01 | 一个含 Agent commit 的 PR 被识别为 Agent 产出；本检查仅处理明确启用人审的范围，其他 PR 仍遵守原有授权与检查 |
| APR-02 | 已启用人审且要求 N 票时，只有 N 个不同的、有写权限的真人批准才变绿；Agent/bot/无写权限用户不计；同一人多次批准只算一票 |
| APR-03 | `/approve <sha>` 只对当前 head 有效；push 后旧 SHA 的批准显示过期，需要重新批准 |
| APR-04 | PR 作者可以批准自己的 Agent 产出，但只算一票且要有写权限；其余票必须来自其他人 |
| APR-05 | 分支名、路径前缀、PR 标题/正文里的“批准”不产生信任；豁免只来自显式配置，默认空 |
| APR-06 | 批准门作为必需状态检查挂上后，未达标不能合并；sticky comment 说明差几票、谁批过、哪票过期 |
| APR-07 | 本机审查队列里的批准绑定对象、版本、范围和调用上下文；内容变化、撤权、取消、停用后旧批准不能再用 |
| APR-08 | `beforeEffect` 前重新核对当前版本、授权与适用的批准要求；不一致时拒绝执行并说明原因，不静默放行 |
| APR-09 | 配置从 base 分支读取，不从 PR head 读取；PR 作者不能通过修改配置或分支名绕过批准门 |
| APR-10 | `[人工]` 在真实 PR 上验证：Agent commit、N 票批准、push 后过期、重新批准、合并；另在本机助理/Coding 各验证一次明确需人审的副作用在批准前不发生 |
| APR-11 | 在授权内自动执行模式下，助理／Coding 续轮、重试与重启使用仍有效委托，不重复要求批准；改范围、撤权、取消和效果未知时按真实状态处理 |
| APR-12 | Coding 已启用的低风险 AI 审批与人工批准来源可区分；不能计入真人票数、越过硬边界或扩到其他工具，具体执行与恢复同时满足 CEX-08～10 |
| APR-13 | 一般自动执行不能替代明确配置的人审或团队记忆发布最终确认；未启用人审流程时，不因可选批准检查缺失阻塞有效委托内工作 |
| APR-14 | 要求、证据和决定请求使用 §3.5 的共用形状。32-2、助理与验收卡引用同一个 owner；旧产物版本的证据或认可不能证明当前版本。 |
| APR-15 | 39-2 落地前，32-2 在助理决定请求和原审查队列由用户本人点击认可。单测与调用链核对没有 Goals 依赖。 |
| APR-16 | 智能呈现的决定请求与验收卡用同一个 `ReviewReference` 打开 owner 的事实和当前可决定性，包括过期决定、无权限和已应用历史。 |
| APR-17 | 在没有装 Goals 的实际项目中安装使用普通插件，声明需本人决定。页面与管理 MCP 走同一命令；有效决定应用一次，重复及错误安装或版本均不执行。 |
| APR-18 | 执行 Agent、调用参数里的自报身份、页面／Feed／PR 正文均不能产生可信决定；验 Web 与 MCP 的真实身份、过期、撤权、内容变化和拒绝后零业务写入。 |
| APR-19 | 批准记录与项目规则归平台；隔离旧库移交后 Goals 只消费。验证旧主键、关系、原始来源、规则作用域、同步和回滚；不可信历史保留但没有执行权限。 |

> 2026-11-16 用户明确委托主会话在 dev `4207` 代验并视作通过（未由用户逐项手点）；APR-15 及 §7.4 的“本人点击”以这条委托记录为准。GitHub 试验 PR 的两轮 `/approve` 由用户账号发出，无法从 GitHub 区分本人手点与会话代发。

## 6. 关联

- Coding 的评审与推送：[coding-quality-assurance](../coding-quality-assurance/spec.md)、[coding-plugin](../coding-plugin/spec.md)
- 可信决定与受保护入口：本文 3.6，归平台决定服务（39-2）；要求与认可：平台要求—认可能力（32-2）。Goals 的历史做法见 [goal-closure-identity](../archive/goal-closure-identity/spec.md)
- 动作授权与 `beforeEffect`：[action-architecture](../action-architecture/spec.md)
- 安全边界：[SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md)
- 代码：`horizontal/agent-host/src/reviews.ts`、`apps/local-host/src/assistant/assistant-authority.ts`、`packages/kernel/src/action-service.ts`

<a id="batch-39-kickoff"></a>

## 7. 第 39 批开工记录（2026-11-13）

本批唯一进度记录是 [认领板 #1743](https://github.com/molis-ai/molis-work/issues/1743#issuecomment-6842964105)；本节记录范围、决定、设计依据与验收计划。基线 `58af6ece64114c8a16a76e6df713fb56a9f77301`，隔离工作树 `batch/39-design`，不修改供真实 Home 使用的主检出。第 02 批政策收口 `aebfc943e`、第 13 批 `ad25b414e0`、第 24 批 `63631c6a5` 都是基线祖先。24 的 Memory 单独继续，不作为本批隐含前置。

### 7.1 使用场景、范围与顺序

用户在助理或任务中明确允许一项工作后，可以跨轮次、等待和重启继续；在「授权与审批」查看谁可做什么、何时结束，并收窄或撤销。明确需要人工批准的操作仍先得到当前对象与版本的有效批准；被撤权或失去原执行方的请求撤下批准按钮。原插件停用、卸载或收到撤权通知时，仍待审的操作立即撤回并释放目录；已派出的写入只核对原执行回执。可选 AI 代批、沿用用户授权与人本人批准分别显示。

范围含 APR-01～13、服务接入 ASC-51/52 的授权共用部分、H1 统一管理、AUT-01～08 只读建议闭环，以及智能呈现的审查引用与 BL-359/360。Coding CEX-08～10 的低风险评估器、联网与命令执行本身归 [65-2](../post-anticorruption-roadmap/reference/batches/65.md#batch-65-item-2)，本批提供它要消费的来源与约束合同，不能声称已完成该评估器。决定请求／验收卡的通用视觉标本按决定 38 归第 32 批，本批不复制其事实和组件。

按依赖依次形成子分支：①核账、定样与合同稿；②经合审后的合同、快照；③审查与授权复用服务（含 BL-359/360）；④管理与已有执行入口、引导只读建议消费者；⑤最终统一验证与小修。一个批次 PR；合同仅在实际有快照排队或其他批次等待时按路线规则提前切出。最终头上的全量交 CI，不在本机跑全量。各子分支开始前更新本节的对应实现检查，不以设计稿替代代码检查。

复杂度决定：复用 Agent 审查队列、动作授权与最终复核、已有任务只读授权、Prologue 存储与当前恢复回执；管理页只汇聚主人事实。当前必须补持久的有限委托、可信批准来源、可决定性与跨入口读取；不建立第二个治理中心、不重写后台任务授权、不增加通用审批流程编排器。后续 AI 评估器及团队身份系统不提前实现。

### 7.2 已核实的实现与缺口

| 对象 | 当前证据与本批处理 |
| --- | --- |
| 审查事实 | `horizontal/agent-host/src/reviews.ts` 已持有请求、决定、一次消费及执行回执；适配器的 session index 持久保存决定。沿原 owner 扩展，不创建不存在的 `modules/governance` |
| 命令复用 | `#standing` 仅在进程内；相同 session/plugin/argv/cwd/env 与边界才命中，越界命令不会生成规则。持久复用不能放松这个精确匹配 |
| BL-359 | `#authorities` 只增不删；当前 `observeReviewSettlements` 还读取 origin 来通知原安装及工作区变更。旧待办建议在 `decide` 立即删除会丢结算通知，必须按拒绝／取消与执行结算分别释放 |
| BL-360 | 队列恢复的插件请求没有 authority，批准被拒；真实 Git 适配器还会取消未派发的旧等待，Agent 历史未决定项也恢复为 cancelled。无 handler 时 respond 连拒绝也不能执行。可决定性须同时读状态、handler 与 authority，不能只用「恢复＝只能拒绝」；已结束项不提供决定 |
| 后台任务只读授权 | `agent.task_grants.*` 已绑定项目、安装、任务 key、动作版本及提供方，保存在 Host 的 MCP 授权文件。统一页读取原记录并调用原修改动作，不复制、不变成可写任务权限 |
| 助理执行 | `assistant-authority.ts` 按当前目录和提供方检查，连接授权另核账户／工作 revision。它们是要复用的边界，不等于已存在一个跨重启的通用工作委托 |
| 未知效果 | Prologue 审批桥先记录决定，再唤醒执行方；已批准历史恢复时标已消费。继续保留「已批准」「实际发生」「结果未知」「送达失败」的区别，不重放写入 |
| 自动化建议 | 当前 `project-arrival.ts` 只是到达顺序和简介，不是项目扫描器。不能把它当成 AUT 已实现；扫描、已注册能力匹配、报告和项目偏好都须补齐或接现有 owner |

### 7.3 开工前检查（15 项）

| # | 本片判断与后续约束 |
| --- | --- |
| 1 事实主人 | 审查与 Agent 委托归 `horizontal/agent-host`；现有 MCP／后台任务 grants 归现有 Host owner；账户与连接归 connector-host；工作结束归工作主人；Goal 验收归 Goals。统一投影不能成为第二份事实 |
| 2 插件同等待遇 | Agent 委托和审查走公开平台合同，同样核当前安装与权限；不按 Coding／助理名给后门，不新增 built-in HTTP 私路 |
| 3 能力注册 | 使用公开动作目录；新增管理命令只给可信用户入口，执行 Agent 不获得给自己授权的动作。身份、项目、安装由上下文提供；模型或外部调用用 concurrent，写前 beforeEffect |
| 4 合同 | 拟改审查来源、可决定性、有限委托及共享审查引用；设计细节见[合同稿](batch-39-design.md)。M1 前一次改完消费者，无兼容读取；未通过 C 合审不改源码／快照 |
| 5 包与分层 | 复用 agent-host 的审查和运行时存储；Host 只适配可信入口与现有 owner；Workbench 只显示。真正需要新增平台服务时按 horizontal 放置，不塞进 Host，须在实现前补明确职责 |
| 6 表与存储 | 现有审查决定在 Prologue session index；任务授权在 MCP 设置文件。设计优先新记录 kind 保存有限委托，避免复制存量。记录格式、升级接点和 owner 在合同合审时落定，不能凭本表直接建库 |
| 7 兼容与迁移 | 当前不增加。若必须改变旧决定持久格式，先列具体字段与升级步骤并请求用户批准；旧记录缺来源不能猜成真人批准 |
| 8 安全边界 | 涉及撤权、安装生命周期、对象版本、可信来源及最后执行检查；配 S-17/S-50 等现有边界的真实拒绝用例，新增不变量随实现登记 |
| 9 调用次数 | 管理首屏目标为一个批量投影请求；每 owner 复用本次读取，不按条目重新发现／开库；已有详情本地展开，敏感详情只读当前展开项，更新返回新投影；失焦不轮询。执行授权须重新核对，不能拿首屏缓存作许可 |
| 10 升级与数据 | 已有授权继续按原 owner 读取；从未持久化的会话规则不伪造恢复；新委托记录用现有 storage 版本控制。真实 Home 更新及旧格式维护均未授权 |
| 11 成果与过程项 | 审查记录／委托／扫描中间结果不进入成果库；仅用户明确保存的建议报告作为有声明的固定成果。自动扫描不写项目或 Goal 事实 |
| 12 页面与文字 | B 布局挂现有设置及工作台表面，不开产品独立整页；组件用共享 kit，产品文字用 owner 稳定键，中英同查；不按译文做判断。产品资源新增或 >10KB 增长需先报实际预算并获批准 |
| 13 错误 | 沿 `agent.*` 与各 owner 的 defineErrorCodes；可决定性返回稳定原因码和可翻译文字引用，界面不解析错误字符串。不新增 Error 子类 |
| 14 冲突面 | 核账时 #2009/#2020 涉及 agent-host 合同和快照，#2017 涉及 platform/actions。用户 2026-11-13 允许本批隔离修改与 #2009/#2020 相交的 agent-host 合同/快照、恢复与最终关闭文件，收尾统一处理冲突，不改其他分支；platform/actions 仍按原规则核认领交接 |
| 15 全局最优 | 插件共用同一审查合同；平台保留现有动作目录与 beforeEffect；助理无页面也复用委托；连接器/MCP/工作流各守原授权，呈现只引用审查；32/40/64 接同一来源与管理能力。相比只修某个按钮，多补公共投影，但避免每个消费者各猜一套 |

有限委托合同片实施检查（2026-11-13）：上述 15 项全部适用。先落已合审的有限字段类型与 SDK 校验/提取，再落委托 owner、运行时与消费者；不先开放一份仅有标签的授权。动作声明的纯类型归 contracts，运行校验归公共 SDK，注册/安装/执行共用，不加私有依赖、不新增表或旧格式读取。名称读取复用 presentation.values，不建第二套目标目录；平台动作提供方与目标 owner 分别固定，不把 Pages 安装身份当 Goals 身份。首批 Pages 非空 Goal 因无最终 owner 校验继续明确人审，精确参数也不绕过；交互命令尚无原 gate，在新模式下明确不可用，普通与后台命令接真实最终检查。具体范围、工作模式、每个真实派发口、管理旧新入口的并发约束与拒绝证据见[已合审的有限委托合同](delegation-contract-design.md)。#2017 已合入，最新认领未显示 platform/actions 新占用；只改本批工作树，统一合批时处理主线差异。工程/实操/本人验收仍分列，合同实现不冒充整个授权闭环完成。

### 7.4 决策与验收账

助理工作到 Pages 实际执行片（`batch/39-work-delegation`）：沿 §7.3 和[有限委托合同 §1、§2、§3、§5](delegation-contract-design.md)，优先验证本人选文稿和编辑范围、保存、后续轮次实际修改、读回可信来源、撤销时拒绝在途写入的完整路径。助理工作、安装目录、Pages 和 Agent 委托分别保有原事实。以工作 owner 固定主体，以原 action registration、目标提供方和实际参数判断范围。沿原 SDK pending/Effect 保存一次来源再回答，同一执行控制到 Pages 写入。持续选择由原存储读取，进程重启后不恢复旧 Run 或重发未知效果。无新表、兼容或迁移；管理操作走既定动作目录，复用 Pages 批量展示读取和项目原权限。整批保留既有工作方式、B 界面、其他调用入口和验收。当前板上第 39 批仍由本会话认领，#2009/#2020 已合入主线；按原批准在隔离分支接线，最终统一处理重叠。认领板自动审批限制仍待解除。

该片工程证据（2026-11-14）：`tests/security-invariants-assistant-pages-permissions.test.ts` 六条通过。临时 Home 走真实动作目录、Prologue 审查与 SQLite，用脚本模型验证 APR-07/08/11/12/13、ASC-51/52 的 Pages 路径。授权前核对文稿名称，跨轮和重启沿用原授权；写前撤销后 Pages 业务行零变化，越界移动停在原待批；停止后拒绝旧工作和迟到回答，明确新授权后可再次写入。原可撤销路径用同一个 SDK 待批保存策略来源，真实 Todo 写入前已能读到决定，重启后仍可核对。旧撤销回执可按当前版本重试收口。统一管理页、Coding/MCP 等入口及最终产品实操与本人验收仍待完成。

原观察目标接缝片实施检查（`batch/39-surface-target`）：沿 §7.3 全部 15 项及用户批准的[合同 §2.6](delegation-contract-design.md#surface-original-target)。SDK 仍唯一拥有 observation/plan/effect，Molis 只转交同一次 expected 与取消检查，不能保存第二份原目标账；BrowserPage 与原生 helper 在实际读／输入前核自身事实。公共 HostSurfaceDriver 参数和快照一次同步消费者，可信进程内参数不进入模型、页面、日志或持久记录；无新表、迁移、兼容或动作。审查元数据及本轮许可从 exact pending 读取原提案，同一上下文租约不替换。恢复沿原效果，不重派未知输入；资源拒绝释放自身 stage。只跑本片新增用例，统一回归留收尾；OS 窗口变化与审批保存不能声称原子化，最终原生输入、实操与本人体验分别验。

原观察目标接缝片工程证据（2026-11-14）：当前采用 SDK 源 `d81e7432ac16c27e5345fd8657c66e7c289fefcb` 的 47 个新增用例、构建和 API 检查通过，两次独立打包字节一致。本批三份原目标测试文件共 29 个用例通过，含 SDK 到真实 Host 的审查和派发、实际隔离 Chrome 的可编辑控件与封闭 shadow root，以及原生输入提交夹具。Agent Host、contracts、local-host 构建和公开快照已核。同一 GPT-6.1 high 只读评审代理通过 SDK 与 Host 的代码和公共合同复核。真实 macOS 输入、文件接收、最终产品实操与本人验收均待完成。

候选 `5f33146393` 的原生助手已从测试工作台经 LaunchServices 启动。macOS 实际返回辅助功能、屏幕录制、输入监控均未授权。临时 Home 的「电脑」侧栏显示「需要系统授权」和这三项，桌面驱动以 `driver-unavailable` 拒绝开始。工作台没有进入操作状态，执行记录为零。测试结束时已核对该助手退出。实际原生输入和文件接收仍需在候选助手获授系统权限后验证。

浏览器与桌面原轮派发片实施检查（`batch/39-driver-round`）：沿 §7.3 的 15 项和合同 §2.4；事实仍归 BrowserPage、ComputerDesk、原 Surface round 与各自传输，不建新表、不注册新动作、无兼容与迁移。新增状态仅是当前 context 的短期节点/截图/活动和已确认监视代次，复用原连接，按职责拆观察与输入，原轮退出即失效。Home 浏览器进程和项目页面分为各自 owner 文件；桌面按原 context 保留目标和记录，元数据命名不取租约。纯读等待后和每个真实 send 前核原轮；发送结果未知保留 partial，不重发业务输入，仅对原手势做释放。输入许可不来自页面参数，截图/节点不转成果；错误沿 browser owner；调用次数只增加同步检查，不增加目录发现或持久库。当前在途 PR 的浏览器驱动和 native 输入文件无重叠，root index 与 README 受 #2020/#2047 影响已获隔离分支批准；认领板写入仍待原自动审批拒绝解除，不改其他分支。先跑这片新增协议测试，最终再跑原浏览器、电脑与 Host 必跑回归；真实设备、用户视觉体验仍需独立验收。

浏览器／电脑驱动局部工程证据：本片四份新增测试文件共 43 个用例通过，含实际隔离 Chrome 焦点读取与捕获事件的原生 Swift 路径；定向 Host 构建及新用例类型检查通过。覆盖同连接监视失效后重新确认、原输入清理、同网址文档变化、失去权限与文件写前撤销；原设备输入及完整产品体验未验。同一代理仅通过 driver 内部边界复核，SDK 到驱动的原目标接缝按已批准 §2.6 继续实现，不将局部证据当作全链路通过。

BL-359 实施检查（2026-11-13）：同一只读评审代理已通过[生命周期状态表](review-contract-design.md#41-bl-359-生命周期)，范围限现行队列与 caller 释放，不改合同、动作或持久格式。原 owner 决定执行事实，批准仍允许一次消费，deliveryFailed 不等同未执行；当时覆盖拒绝、取消、成功/失败结算、unknown 后核对及真实 Host caller 生命周期。第 113 批起，原执行方等候时，请求持续待审。认领 `reviews.ts`、`plugin-callers.ts` 与新增生命周期用例；最终 Host dispose 接线原待 #2009/#2020 交接；用户后续允许在隔离分支实施，整批收尾处理冲突。其他 15 项沿 §7.3，完整合同未通过部分继续修订，不能以此窄片通过替代。

BL-360 工程证据：`agent-review-decisions.test.ts` 验证逐决定可用性、原 owner 存活、批量等待后的当前授权与 SDK 等待、迟到失效请求不写决定；`agent-review-http.test.ts` 覆盖通用及 Assistant 真实 HTTP 的撤权、Web 会话到期、归档、电脑注入和跨项目读取拒绝；`prologue-git.test.ts` 与 `prologue-checkpoints.test.ts` 覆盖真实 SDK 重启不重派及关闭交错。`agent-review-presenters.e2e.test.ts`、`workbench-browser-targets.e2e.test.ts` 和 `companion-client-lifecycle.e2e.test.ts` 验证同 ID 撤下按钮时保留正文、展开、草稿与焦点；电脑原生画面/控制源及通用页响应为夹具，不作为真实桌面产品验收。合同新增 `AgentReviewDecisions`、`AgentReviewRow`、队列 `decisions/readMany`，Assistant 待审投影必带 `decisions`；调用方读取当前投影，不用 pending 字样自行推断按钮。无新插件动作、无读取兼容。原站点设置仍先保存，再提交固定原审批 ID。局部源码及两份合同快照由同一评审代理合审通过，最终 PR 头仍须合审。到当前实现的本批新增用例和 `health --base origin/main` 通过；整批构建、回归、实操和本人验收留在最终合批阶段。

- 2026-11-13 用户同意：主会话用当前 Codex，评审用 GPT-6.1 high，替代环境中不存在的指定 Claude 模型；按最新决定 34 主会话独立实现，只保留一个只读评审子代理。
- 2026-11-13 用户允许：在本批隔离分支修改与 #2009/#2020 重叠的 agent-host 公共合同及快照、存储恢复接线和最终关闭入口，整批收尾统一处理冲突；不改其他分支。该许可不含 vendor、CI/门禁与其他轨道独占文件。
- 2026-11-13 用户扩展上述隔离修改许可至在途 #2047（第 31 批）：包括 `prologue-node-kit.ts`、`prologue-run.ts` 等执行入口，只改本批隔离分支，整批收尾统一处理冲突；原 vendor、CI/门禁等红线不变。
- 2026-11-13 用户批准 [有限委托合同 §2.5](delegation-contract-design.md#25-sdk-surface-最终释放提案需用户批准红线例外) 的 SDK Surface 生命周期修复例外：从当前采用的准确源码建立隔离工作树，增加最终释放接口与拒绝测试，经同一 GPT-6.1 high 代理评审后更新本批 vendor 包及来源/完整性/依赖记录；不发布、不改版本号、不动真实 Home，不带入无关上游更新。其他上游与 vendor 改动仍在原红线内。
- 2026-11-14 用户批准 [有限委托合同 §2.6](delegation-contract-design.md#surface-original-target) 的补充 SDK 修复：把原观察目标与单条取消检查贯穿观察、审批及最终输入；只在当前版本的隔离源码实施，同一代理合审后更新本批 vendor 与来源记录，不发布、不改版本号、不动真实 Home。
- 2026-11-13 用户选择 **B：列表加详情栏，窄屏上下排列**；[原型与走查](../../docs/design/archive/authorization-review/README.md)。A 仅保留对照，不进入产品。此次确认是布局定样，不是最终产品验收。
- 2026-11-13 用户同意同一个 GPT-6.1 high 只读评审代理提前审合同设计，并代做公共合同合审，最终再审完整 PR。合同稿评审通过后进入实现。2026-11-14 起，按[决定 44](../post-anticorruption-roadmap/reference/decisions.md#decision-44)，本批主会话负责最终入队。
- 2026-11-15 用户批准更新两处门禁：Goals 原审批入口的检查改为禁止旧路径复出、验证 CLI 和 MCP 使用通用决定并沿原身份及常驻宿主；同步只接受已有实际升级与金样回放证据的 `project_goals@2`，其他无移交步骤的版本变化继续拒绝。
- 2026-11-15 项目选择页去掉助理脚本的注释和行首缩进，浏览器脚本门禁继续核对原源码。相对 `653cf456d4`，中英文冷首屏缩小 21,679／21,730 B，热首屏缩小 30,651／30,620 B。独立的能力脚本增量和两个更新后的工作台词包仍按原资源门禁申请。
- 2026-11-15 桌面目标读取在 helper 重连或原监视失效后等新的监视确认。提交核对的是批准时捕获的原窗口，原应用退出时拒绝派发。协议回归断言确认前仅发送监视请求，未读目标或派发输入，20 条桌面轮次测试通过。
- 2026-11-15 助理停止按原 SDK Run 已提交的结束事件收口，已派发的效果可继续待核对。真实 SDK 回归先检查旧工作授权或原提案被拒，然后用同一派发许可结算原执行方的成功回复。已完成的业务写入保持一次，停止后没有加发结果关系，明确重新授权后才开下一轮。真实 HTTP MCP 丢失回复的用例验证停止与重启后仍显示同一轮、同一审批和结果未知。输入被拒后，下一次模型请求仍收到原能力的参数合同。
- 2026-11-15 同步 main `6c3e004ba5`，保留 U4 签名插件升级与本批审批附带写入各自的提交许可。升级 Worker 复用同一 SQLite 检查与升级执行，不载入内置目录或审批迁移，原内存和执行时间上限不变。11 份定向回归共 207 条通过，覆盖签名插件升级、撤权后零写入、原审批回执、旧库移交及获批门禁。SDK 已领许可但动作未派出时可结算为未执行，关闭后送到旧宿主的回复继续待核对。
- 2026-11-15 合入主线 `4e2d506adc` 的 Work Brief。候选 `7be84e6d9d` 完成构建、边界与健康检查，Chromium 通过授权设置、自动化建议及工作简报三份定向用例，六套旧库通过正常升级入口回放。以相同的源、语言及缓存口径比较，能力脚本增加 13,074 B，工作台常规和全部插件场景的中英文冷首屏各增加 19,000／19,038 B，热首屏各增加 7,362／7,408 B。能力脚本的增量和两个内容指纹词包仍待资源许可。
- 2026-11-15 用户批准[第四项 SDK 修复](delegation-contract-design.md#sdk-recovery-durable-projection)并经同一代理复审。写入失败时原效果仍待核对，同一证明可重试，写入成功后重开能读回终态，派发仍只有一次。并发的迟到回复读取已保存的当前状态。SDK 全量类型、148 条定向与 92 条原 Surface 单测通过，独立源码和底座加补丁的归档一致。
- 2026-11-15 Git 手动核对在证据提交时重新核对原请求、页面、账号与宿主。拒绝后原加密记录逐字节相等，重启后继续待核对。有效请求保存原证据，再由原派发记录结算，普通刷新不会抢先发布。首次准备与刷新共享同一项目的读取。八份 Git、HTTP 及回退定向回归共 102 条通过，同一评审代理通过该片复审。
- 2026-11-15，已吸收第 41 批的隔离候选 `77b0eec841` 在真实工作台通过 12 条专用浏览器用例，覆盖授权管理、项目规则断线恢复、签名 Skill 建议、Skill 选择与 Work Brief。以同一 Host 采样口径对照 main `4c5ec3589d`，项目选择页中英文冷载均缩小约 24 KB，工作台冷载最多增长 16,061 B，热载最多增长 7,408 B。已按用户批准登记实测值（历史 `tooling/gates/page-asset-allowances/batch-39-authorizations.json`，已于第 100 批退役）。
- 2026-11-15 用户确认接手后的四项收尾决策：（A1）由用户在[私有试验 PR #1](https://github.com/molis-ai/batch39-approval-lab/pull/1) 投首票，授权本会话为试验 App `5765361` 临时生成一把新私钥完成两轮验证，收尾时轮换并删净全部试验钥与本机文件，并允许向试验仓及 `batch/39-trusted-decisions` 推送；（A2）鉴于 Team 套餐下仅公开仓提供合并队列，批准在 `molis-ai` 下新建纯合成、零业务代码的临时公开试验仓，仅安装试验 App、开启 `SQUASH` 合并队列与 `merge_group` 事件，实测入队、缺票拦截、原头证明放行与合并，取证后立即删除该临时仓（不动正式仓 `main`）；（A3）等第 32 批（`origin/batch/32`）先合入 `main`，本批同步 `main` 后在 `batch/39-trusted-decisions` 直接接通 APR-15／16 并请用户本人点击认可；2026-11-16 用户改为委托主会话在 dev `4207` 代验并视作通过（未由用户逐项手点），该委托记录见认领板与 `specs/BACKLOG.md`；（A4）本机 `8787`／`4207` 已空闲，克隆 `molis-ai/auth` 到 `~/code/auth` 并在隔离临时 Home 启动测试账号与服务供验收，由用户给候选 `Molis Work Computer Helper.app` 开启辅助功能、屏幕录制、输入监控三项 macOS 权限。

| 验收组 | 已取得的证据 | 尚待验证的行为与依赖 |
| --- | --- | --- |
| APR-01～06、09、10 GitHub | 用例覆盖 Agent 来源、真人权限、当前目标分支政策及原 head 的有效票。`scripts/agent-approval-squash-proof.mjs` 完成 squash 合并组单父节点、无属性三路合并树、提交标题编号、入队与推送时序及 `filteredCount` 强推时间线证明，并在纯合成临时试验仓 `molis-ai/batch39-mq-lab`（`repoId=1458609687`，规则集 `27305064` 固定 `integration_id=5765361`）实测通过：缺票 PR `#3`（`6b933d27`）入队被拒，获批 PR `#1`（`7faaab3c`）与 `#2`（`3b652faf`）经真实 `merge_group` 运行 `43698572683`／`43698573429` 生成双成员队列提交 `62d00711`／`e18fd9ea`，证明原头并发布 `success` 后自动 squash 合并入 `main`（取证后已关闭 `#3` 并收窄为私有）。该仓与运行现已删除/不可访问，**这项外部证据只保留验收账自述，标为未独立复核**；本仓 #2105 的合并队列 `44062467002` 不能替代“审批检查挡缺票”的验收。[私有试验 PR #1](https://github.com/molis-ai/batch39-approval-lab/pull/1) 完成完整两轮闭环：首轮本人批准（`#issuecomment-6892104879`、`e3206cbe` → `CLEAN`）→ 推新提交 `6db35a11` 后旧票过期回退 `BLOCKED` → 第二轮本人重新批准（`#issuecomment-6894563889`、`6db35a11` → `CLEAN`／`agent-approval-check: SUCCESS`），同一[固定说明](https://github.com/molis-ai/batch39-approval-lab/pull/1#issuecomment-6888231876)（`IC_kwDOVt0jMs8AAAABmpITxA`）原地更新并保留过期票记录；本机临时 `.pem` 与试验仓克隆已删净 | 待用户在 GitHub App 设置页轮换删净试验公钥并删除临时合并队列试验仓；正式仓是否接入由用户另行决定 |
| APR-07～08、11～13、ASC-51/52、BL-359/360 | 隔离 Home 已验证 Pages 真写入、会话与 SDK 恢复、原目标切换拒绝、调用方释放、迟到 stdio 回复的处理及由人批准与由原委托允许的来源。四项获批 SDK 修复已通过 [molis-prologue#127](https://github.com/molis-ai/molis-prologue/pull/127) 合入上游 `main`（`e7582079`），vendor 包 `sha256: 5701942422...` 与 provenance 一致，`tests/vendor-provenance.test.ts` `79/79` 通过；两次独立打包字节一致只有换包记录自述，仓库只留一份 tgz。候选 macOS `Molis Work Computer Helper.app` 在开启辅助功能、屏幕录制、输入监控三项系统权限后完成本机实测：真实 Cocoa 窗口读取与截图、`input.text`／`input.key` 原生输入、标题变更后 `window.changed` 零写入拒绝、锁屏闲置拒绝、真人接管中途停止，以及 `Observe.swift` 安全 `odoc` 向 `TextEdit.app` 免弹窗文件投递与 `Presence.swift` 远程桌面心跳过滤（`tests/security-invariants-computer-original-window.test.ts`、`tests/security-invariants-computer-round.test.ts` 全绿）。2026-11-16 在本机 dev `4207` 真实界面走通助理人审卡、权限选择、收窄后自动编辑与越界重新人审、Coding 宿主内联 diff 审查（设置弹层遮挡时自动隐藏、关闭后恢复、真实点击写 `README.md` 一次） | 用户 2026-11-16 委托主会话验证并视作通过（未由用户手点）；macOS 系统授权为用户自述、无独立留档；第 65-2 批拥有 CEX-08～10 的低风险评估器 |
| APR-14～16、智能呈现 | [#2069](https://github.com/molis-ai/molis-work/pull/2069) 已合入共用形状。第 32 批合入主线后，本批把 `modules/acceptance`（`acceptance.review@1`、`acceptance.decide@1` `requires_trusted_decision: true`、`/api/acceptance/decide`）及助理后台任务决定（`assistant.background.decide`）统一接到 39-2 受保护决定入口 `decideProjectReview`。认可结果在 `acceptance.db`、平台决定在项目库：QEA-84–86／117 整合后以同一连接 ATTACH 两库、同一 `decision_id` 单次 COMMIT，最终提交失败两边均回滚；原 `<Home>/acceptance/commit-intents/` 已存意向仍在启动/读取时幂等恢复，新操作不再产生意向。`tests/security-invariants-acceptance.test.ts`、`tests/assistant-delegation-acceptance.test.ts`、`tests/work-line-acceptance.e2e.test.ts` 及本机 dev `4207` 真实界面 Flow 4 验证任务决定卡、概况与要求栏携带完全相同的 `ReviewReference`，`v1`→`v2` 换版仅失效受影响条目，过期与无权限均拒绝，「授权与审批 › 审批来源」显示 `交付 v1`／`交付 v2` 本人决定 | 用户 2026-11-16 委托主会话验证并视作通过 |
| APR-17～18 | 隔离 Home 中，普通插件、系统 `acceptance` 与 Goals 的事件／目标树同走 Web、`review-decide` CLI 与管理 MCP（`molis_work_v1_review_request`／`molis_work_v1_review_decide`）受保护通用决定入口；伪造 `user_action`、Agent/插件越权、跨项目、过期及内容变化均拒绝且零业务写入；在途嵌套调用保留 WeakSet 受保护入口身份（`hasProtectedWebAction`）。实际签名沙箱中，提交许可发出前失权令业务和决定一起回滚；许可后读不到回执提示核对，恢复权限以原编号取回唯一结果 | 用户 2026-11-16 委托主会话验证并视作通过 |
| APR-19 | Goals v1～v4 的源结构、原身份、规则作用域、失败回滚及备份已核。由第 41 批生成的 v4 隔离副本迁到 v5 后可重开，七套金样含新增 v4 均通过现行升级和签名插件回放。升级拒绝为缺字段的原事件生成摘要。双 Home 验证迟到决定、原结果及损坏收件、恢复重试和正常同步。在 dev `4207` 实际设置页核对审批来源、授权撤销、规则一次保存及断线恢复。用户已批准精确版本门禁登记和 v4 金样入库 | 真实 Home（`~/.molis-work`）与已启用同步的云端交接按维护窗口另行确认 |
| H1、AUT-01～08 | B 布局操作授权和审批来源（`/settings/authorizations`），覆盖 1440／1024／390、中英、深浅色、无横向溢出、「所有项目」可读文案、未改动时禁用「保存收窄」、撤销、设置错误和焦点。dev `4207` 980px 窄视口从助理新对话区直开「项目自动化建议」，启用签名 Skill `review-tests`、`/review-tests` 斜杠调用核对模型请求含技能正文、关闭后斜杠菜单移除且请求不含技能正文；建议可保存为真实 Pages 文稿。[项目自动化建议的证据](../automation-recommender/spec.md#第-39-批证据) | 用户 2026-11-16 委托主会话验证并视作通过（未由用户手点） |

2026-11-15 合入主线 `ddd7ba3f80` 后，候选 `0dd01fe109` 的构建、边界、健康门禁、动作快照和页面预算通过。生成测试核实新 Goals 库为 v5，并拒绝伪称 v6 的清单。七套金样均通过当前构建的升级和重开，每套的签名插件及 Home 级样例均完成回放。实际工作台的授权设置、助理审批与建议启停，以及连接器和双 Home 同步通过定向回归。stdio 夹具以 SDK 允许的裸命令名 `node` 启动真实管道，复验重启后的同范围授权、参数或工具变化、撤权和迟到回复待核对。命令路径限制的原拒绝测试通过。

同一 SDK 合批候选复跑 9 份授权与审查来源用例共 143 条，覆盖签发方失效、重开、原人审来源、助理交回及关闭。5 份 Git 回归共 68 条通过。引入短暂回执读取故障时，暂存和工作树操作保留待核对并拒绝再次批准。恢复读取后，同一 Host 对原回执结算，关闭等待这次读取，执行仍只有一次。缺失回执的工作树在重开后仍提示待核对，并拒绝重发。

同步 [#2074](https://github.com/molis-ai/molis-work/pull/2074) 和 [#2075](https://github.com/molis-ai/molis-work/pull/2075) 后，以主线 `8d1771839e` 对同一工具链构建的两边实测。授权按钮只读取一次原审查编号，工作台脚本净增 2,932 B，工作台中英文冷首屏最多净增 15,994 B。64 个实际下发资源和首屏均通过现有许可。12 份定向回归共 81 条通过，覆盖 B 授权设置、签名 Skill 建议、助理文稿、项目审批、旧库升级、Coding 引导和合同快照。[给旧调用方的升级说明](../../docs/releases/CHANGELOG.md)

候选 `370494755d` 与同一主线用 `pnpm visual:compare` 核对共享界面。两边各通过 13 条采集断言。1440／1024／390 宽度的深浅主题共对比 66 张截图，61 张逐像素一致。1440 的助理和设置两种主题共四张，差异分别来自「项目自动化建议」和「授权管理」入口。待办的 1440 深色图在筛选下拉边缘另有 8 个像素差异，每个色彩通道的变化最多为 1。22 份计算样式报告也有差异，多数发生在按元素位置配对时前后节点已不同。像素比较保留原始结果，任一差异都会使比较命令以非零状态退出。[共享界面采集用例](../../tests/visual-surfaces.e2e.test.ts)

同步第 41 批补修 [#2083](https://github.com/molis-ai/molis-work/pull/2083) 后，候选 `70fa42a0a1` 和主线 `f1512d52cf` 各完成构建。包边界、健康门禁、64 个实际下发资源和首屏预算通过。工作台主脚本和按需能力脚本分别净增 2,932 B 和 13,074 B，英文工作台冷、热首屏分别最多净增 16,001 B 和 7,408 B。十份定向测试共 42 条通过，覆盖独立设置页、统一项目规则、Skill 选择和建议、Goals 事件页、英文复数及打包安装升级。

用同一个候选准备有明确人审要求、带旧决定和规则的隔离项目、可撤销的签名 Skill、助理工作和 Coding 工作。先通过正常升级与同步入口读取原历史，再按顺序操作助理与 Coding 的批准前后行为、授权与规则管理、签名 Skill 的实际调用与撤销。GitHub 私有试验按同一 PR 的两个 head 收齐检查和固定说明，再用有队列能力的已授权环境核验实际入队、旧票失效、重新通过与合并。沿用同一候选、同一测试状态的有效回执，按上表登记本人观察的结果。

合入第 41 批后的候选与 Auth 源码 `3cef81ac6433da41b7e7a80f3a6c512f77454418` 一起跑过 `scripts/account-installation.test.mjs`。专用 Chromium 连接动态回环端口上的实际安装宿主、Auth Worker 与临时 D1，测试手机验证码由本机模拟投递。登录、A/B/A 切换读回原项目、重复登录、重启恢复、旧会话拒绝和退出后重新登录均通过。固定 dev 端口上的本人体验仍待用户通知测试窗口。

补验 APR-07／08／11 时，原 HTTP 设置入口按已读取的授权版本撤权。问卷写入、Home 判断规则和 Goals 便笺三条真实调用均拒绝在途旧授权，并核对原业务记录。Coding 路由测试核对先结束原工作授权，再归档执行会话；重试可补齐本地归档，重复请求仍拒绝。对应测试为 `tests/mcp-effect-authority.test.ts`、`tests/mcp-scene-effect-authority.test.ts`、`tests/goals-mcp-actions.test.ts` 和 `tests/coding-session-effect-control.test.ts`。

H1／APR-11 的 Pages 权限动线在实际工作台、临时 Home 和本机脚本模型上通过。助理提出编辑原文稿并移动到指定文件夹。权限弹层显示两个操作和实际对象名称，保存后结束原待批，原文稿保持原样。管理页用中英文读到相同的授权，收窄只保留编辑并在重开后读回。下一轮正文写入一次，移动留待审批。撤销后再次编辑也留待审批，两次拒绝后均读回同一版文稿。回归入口为 `tests/authorization-settings.e2e.test.ts`。

APR-12 的审批来源页根据原本人决定记录列出作出本次决定的人。沿用授权、自动策略和 AI 代批显示各自来源。原授权人或规则设置人保留在原记录中。中英文来源、旧记录、审批恢复和工作台授权页三份定向用例共 41 条通过。AI 来源用合同形状的测试记录验证；实际低风险评估与执行由第 65-2 批接入。

同一授权预览和保存都核对原插件为空目标提供的名称。`tests/security-invariants-assistant-pages-permissions.test.ts` 验证无名称的空目标不可授予，拒绝后授权状态未变，合法默认名称可授予。实际 Pages 根目录和不关联 Goal 的词从原安装读出，两种语言的候选摘要一致。

APR-10 的隔离实操用本机脚本模型发起两种待审操作。`tests/assistant-text-html.e2e.test.ts` 在专用 Chromium 读取原工作台卡片，确认待审及拒绝后无待办、批准后只写一条。请求等待期间，批准和拒绝按钮暂停提交，权限按钮保持启用。`tests/coding-git-diff-product.test.ts` 在临时 Git 工作区用实际 SDK 发起写入，批准前文件和暂存区保持原内容，批准后只改原文件，另行批准的暂存读取同一份审查结果。2026-11-16 用户委托主会话完成 dev `4207` 走查并视作通过（未由用户逐项手点）；私有试验 PR #1 的两轮 `/approve` 由用户账号发出，GitHub 记录分不清本人手点与会话代发。

2026-11-16：上游 [molis-prologue#127](https://github.com/molis-ai/molis-prologue/pull/127) 合入 `main`（`e75820791e862c2605c2ff169720b6189ed9a109`）并更换正式包（`sha256: 5701942422e9e5732967580cf502463ab21cc5e44b88bbb6848c841c08e40c47`）；同步第 32 批与最新 `origin/main`（`0dceaca097`）后，完成 APR-15／16 逐项认可接入平台通用可信决定入口（收口 `BL-acceptance-first-slice-limits` 第 ③ 项的 39-2 平台入口；Goals 消费仍归 44-3），并在本机 dev 环境（Auth `8787` + Work `4207`，隔离 Home）通过四条完整真实界面走查（21 张实测截图零溢出；截图留在会话本机目录，未入库）；用户指示由主会话完成验证并视作验收通过。`BL-359`、`BL-360` 已完成删除并记入 `docs/backlog-removed.md`。

## 8. 2026-11-20 防链式 RCE 与审批硬化修订（[决定 57](../post-anticorruption-roadmap/reference/decisions.md#decision-57) ③、[决定 58](../post-anticorruption-roadmap/reference/decisions.md#decision-58)）

- **第 105 批（[105-1](../post-anticorruption-roadmap/reference/batches/105.md#batch-105-item-1)）**：对命令前缀免批与规则匹配补齐 4 层防链式 RCE 硬护栏（黑名单 shell／解释器／包装器如 `bash`/`sh`/`python`/`node`/`env`/`xargs` 不可生成前缀免批；拒绝危险执行参数与链式操作符绕过；安全敏感路径硬排除）；补齐分类跨重启审批续接与（衔接第 62 批 `invokeAll` 后）并行工具波原子审批。所有拒绝路径登记至 `docs/system/SECURITY-INVARIANTS.md` 并附断言拒绝本身的测试。
- **第 65 批（[65-2](../post-anticorruption-roadmap/reference/batches/65.md#batch-65-item-2)）**：受限命令、长期规则与可选 AI 低风险审批共同严守上述 4 层防链式 RCE 与防提示词注入护栏（按解析结果逐段判、AI 只批单条普通命令、外部内容不算许可、许可绑确切命令），独立审计上下文并入第 63 批评测样本。
