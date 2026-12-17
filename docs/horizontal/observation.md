# Observation

**白话：** 把这台电脑上发生的工作——本人在界面上的操作、每次动作调用、各种 AI 的运行、工作流的每一步、定时与后台执行——逐条记下来，留下当时的材料，并如实登记哪些记了、哪些没记、为什么。

**提供：** 工作记录、证据快照、覆盖登记与缺口；系统动作 `observation.report`、读取动作（`records.query`、`evidence.get`、`evidence.list`、`coverage.get`）与统一汇总 `records.summarize`、记录管理与清理动作（`settings.get/set`、`preferences.read/write`、`space.get`、`cleanup.preview/apply`）、评测样本留存动作（`holds.put/release/list`）；用途开关、暂停／恢复、自动与手动清理（含留存豁免）、空间占用与容量提醒线；来源范围 `withObservationSource`、工具尝试范围 `withToolAttempt`。评测样本期望、判分与对比运行归 `horizontal/evaluation`。

**不拥有：** 任何业务事实。记录只说「发生了什么、当时用的是什么」，业务状态永远向主人读。

<a id="integration"></a>

## 开发时先判断要不要补记录

从一个需要复查的结果倒推。比如用户确认了建议，保存却失败。若现有动作记录和业务回执已能分辨选择、失败和重试后的结果，直接复用。若只有插件知道某个版本最终生效，就只补这个事实。范围见[平台化接入要求](../../specs/observation-collection/spec.md#platform-requirements)，后续方向见[长期方案](../../specs/observation-collection/design.md#platform-evolution)。

| 谁能确认这件事 | 接入位置 | 记录范围 |
| --- | --- | --- |
| 动作网关 | [结算出口](../../horizontal/observation/src/exit.ts)自动记录 `action.call` | 只关心这次调用的结果，已有记录够用。无需再报一次调用，也不需要插件覆盖声明 |
| 插件 | 在自己的 Manifest 声明专有事实，通过安装身份上报。[插件写法](../../skills/molis-plugin-dev/elements.md#work-records) | 只记录插件才知道的业务变化。已有平台回执可复用时不重复写 |
| 平台服务或后台任务 | Host 注入对应的 `ObservationSink`，任务开始时绑定原调用或可信后台来源。[模型用量示例](../../apps/local-host/src/host-text-observation.ts) | 相同来源的使用方复用这一次记录。新增服务前缀时同步公开合同和 Host 装配 |
| 工作台 | [界面记录器](../../apps/workbench/src/browser/shell/work-records.ts)记录实际展示、点选和定位 | 不推断用户已读、采纳或保存成功。插件隔离页内部行为只由能看到它的插件按需提供 |

## 三条写入路

1. **动作调用出口。** kernel 结算每一次动作调用时，把输入、结果、起止时间、处理器是否已开始、调用层级（`invocation_id`、`parent_invocation_id`）交给 `CallReports.observed`。宿主把它转给 `ObservationLayer.observed`，记录 `action.call`，相同的成功查询可能合并（见下文「关联」）。什么情况留什么内容，见[设计 §7](../../specs/observation-collection/contract-design.md)。
2. **平台服务的 sink。** 宿主装配时给每个服务一个只认它前缀的 `ObservationSink`。服务在一件事开始时（一轮 Agent 运行、一次唤醒、一次连接器拉取）`bind(origin)`，之后在回调里随时 `record(fact)`：即使那时动作的异步上下文已经结束，身份也不会丢。检索、读取与记忆写入是动作调用，随出口记，不另设 sink。
3. **上报动作。** 外壳只经宿主签发入口凭据的界面阶段路由上报 `ui.*`；插件经 `services.actions.invoke` 调 `observation.report`（能不能调问统一权限服务，第 113 批 P），只能上报以自己 `plugin_id` 开头的事实。一次上报可带齐事实、来源与证据，内容在落盘前脱敏。L5-15（决定 87 `A4-1`）不设上报方每日累计字节或条数限制。观测库总量受 64 MiB 磁盘滚动上限约束，并默认启用 90 天滚动清理（滚出最旧非留存记录与无引用快照）。

重加保留日历库触发的窗口刷新沿用 `scheduler.due_wakeup`，成功刷新记为 `no_action`。分区总览的后台重建完成后，`home.overview_rebuild` 只记成功刷新数和失败数。前台总览查询沿用动作出口的读取记录。

## 接入一种新事实

- **命名与归属。** 按[公开合同](../../packages/contracts/src/services/observation.ts)的 `ObservationFactInput` 给出 `fact` 和 `outcome`。事实名用 `<前缀>.<名字>`，服务取 `OBSERVATION_SERVICE_PREFIXES`，插件取 Manifest 的 `plugin_uuid`。调用者、项目、安装从可信上下文取得，不从业务参数带入。
- **正文走证据**：`detail` 只放码、耗时、计数这类标量；正文放 `evidence`，给 `content`（采集层存快照）或主人自己的固定版本引用。拿不到的写 `missing` 并给原因（`not_obtained`、`truncated`、`redacted`、`forbidden`、`by_rule`），不要不写。
- **条件。** `conditions` 记录实际生效的模型、提示词标识与版本依据、冻结工具名等。`plugin` 和 `skills` 只放各自的 ID。复查当时 Skill 的做法要找到生效正文的证据，不能拿今天的内容代替。
- **关联。** `subjects` 指向对象及已知版本。`work.work_ref` 标识一项业务工作或交付，重试同一件工作沿用它，新交付另用新引用。能确认运行时才传 `work.run_id`。AI 的工具尝试由平台自动连上（见[从一次尝试追到结果](#trace-attempt)），写入方不用传，插件和外壳传了也会被丢掉。只是转交、由别人确认交付时，用 `work.confirmed_by` 写明对方和它的 `work_ref`。`call_id` 关联同次操作，`invocation_id` 标识单次动作调用。一分钟内同一操作的相同成功查询可能[合并](../../horizontal/observation/src/writer.ts)，只保留首条调用编号、合计次数和末次时间。按后续编号查不到时，先看 `coalesced`。AI 的一次工具尝试只和自己合并，每次尝试都留一行可查，相同正文仍只存一份。无法还原每次尝试的对应关系时标为未知，别按时间、标题或当前窗口配对。
- **阶段与结果。** `stage` 描述做到哪一步，`outcome` 描述这一步的结果。例如一次执行失败可用 `executed` 与 `failed`，重试交付成功用 `completed` 与 `succeeded`。实际采用、采用后修改、撤销或返工可分别用 `adopted`、`modified_after_adoption`、`undone`、`reworked`，按实际发生的阶段取用。不要从返回文案推断结果。

### 插件登记自己的事实

内置、创作台生成和外装插件都在自己的 Manifest 声明 `observation.coverage`，由[宿主](../../apps/local-host/src/observation-host.ts)随装卸汇总。插件不改平台覆盖表。所列入口已接通才用 `complete`。已承诺但未接用 `not_connected`，取不到用 `unavailable`，按规则限记用 `by_rule`，不适用用 `not_applicable`，这些状态都给原因键。

### 平台入口与覆盖表

以下登记步骤只用于[平台覆盖表](../../horizontal/observation/src/coverage-plan.ts)中的动作、服务和工作台。宿主按可信上下文区分来源。

- **来源类别**：插件或服务只能说自己批次的 `first_read`、`catch_up`、`imported`；宿主入口用 `withObservationSource` 包住它整件工作（首次同步、补读、导入、自检）。
- **登记覆盖**：外装插件在自己的 Manifest 声明 `observation.coverage`，宿主随插件装卸登记或撤下。平台内置入口在 `OBSERVATION_COVERAGE_PLAN` 加一行（主人、事实、入口、状态）；没接上的写 `not_connected` 和原因键。`tests/observation-coverage-plan.test.ts` 核对这张表与真实装配一致：说完整的事实要有代码以字面量写它，宿主接上的每个 sink 都要在表里。
- **新服务能证明什么**：平台服务要让自己的 `completed`、`adopted` 等阶段计入成果，先在合同的 [`OBSERVATION_BUSINESS_SERVICES`](../../packages/contracts/src/services/observation-summary.ts) 加一行，写明它握有哪些阶段的回执。没登记的照样可查，只是不算任何人的交付。登记一次，评测和统计都跟着生效，不在使用方加名单。
- **运行时换包**：上游每种运行事件在 [`RUN_EVENT_RECORDING`](../../horizontal/agent-host/src/adapters/prologue-event-recording.ts) 都有一行，写「已记录」或不记录的原因。新包多出一种事件，`agent-host` 就编译不过，先决定它记不记。
- **草稿**：动作的输入是本人还没发出的草稿（输入框草稿、写到一半的回答），在定义上写 `draft: true`（沙箱包写在操作上）；出口只记存过，不留输入与结果。

### 业务结果与上报失败

业务决定结果后在原授权范围内上报。只隔离上报自身的错误，不能吞业务错误、延长授权、在撤权后补写或因记录失败重做业务。暂停、拒收或落盘失败时，保持原业务结果。[上报响应](../../horizontal/observation/src/report.ts)中的 `accepted` 不能证明已经落盘。

### 复用现有记录器

- **外壳的界面阶段**：工作台页面脚本 `apps/workbench/src/browser/shell/work-records.ts` 是唯一的发送处（项目页发到 `/projects/<id>/api/observation/ui`，记在该项目下）；别的界面代码拿到它的 `record`、`subject`、`interaction(list)` 来记，不另开请求。高频的停留与滚动按对象每分钟汇总。
- **宿主侧的记录器**：服务不在 Host 对象上时，用 `liveObservation(home)` 找到这个 Home 正在运行的采集层；没有运行层（命令行卸载）时，`recordGrantChanges` 直接开这个 Home 的库写同形记录。授权变化写在保存之后、从不抛错。
- **单次文字模型用量**：`HostCompleteText` 和 `hostTextGeneration` 共用 `onReceipt`。技能起草、修订、回放和插件的 `services.model` 经同一个宿主记录器写 `agent.usage`（`stage: "inference"`）。一次调用里每个实际派出的请求各记一条（[104-1](../../specs/post-anticorruption-roadmap/reference/batches/104.md#receipts-104-1)）：带 Prologue 运行编号、请求句柄 `call_id`、顺序号 `attempt`、种类 `attempt_kind`（首次、重试或备用）、这次发给的模型、供应商报告的模型、失败码、用量来源与缓存口径；派发前被拒的不记。正文交付的末次复查仍单独进行。记录用原调用的项目、入口和调用编号。估算值标明来源，未知数字留空。技能回放与判定标为 `trial`。
- **搜索候选。** [工作台记录器](../../apps/workbench/src/browser/shell/work-records.ts)按传入顺序记录候选，点选记录用同一 `work_ref` 关联列表。[项目回读测试](../../tests/observation-shell-stages.test.ts)覆盖一页 20 项并选中末项的情况。一次打开里每个候选只记一次：「显示更多」追加的下一页和换了顺序的列表只记新出现的（[界面测试](../../tests/global-search-candidates.e2e.test.ts)）。候选在真正画出来之后才记。从别的空间打开的结果，落地页接着用同一 `work_ref` 记定位阶段。列入结果、实际进入视口和点选分别判断。

助理卡片的候选进入视口、本人最终确认时，工作台分别记 `ui.candidates` 的 `presented` 和 `chosen`。真正启用或按原回执撤销技能时，主人另记 `automation.adoption`。按同一项目及 `work_ref` 查询即可区分人看到了什么、选了什么、实际改了什么。

<a id="verify-observation"></a>

## 怎样验证记录可用

按实际用途选一段工作和能揭露误判的分支。比如同一份交付先失败后重试成功，预期看到两次尝试，只能算一份完成。对不改变记录含义的调整，复用现有证据即可。

1. **确认记录。** 在隔离 Home 从真实入口办事。用原项目、获准的 `use` 和已知的工作引用或调用编号调 `observation.records.query`。跨调用时分别按已有身份查，再核对关联。按需取 `observation.evidence.get/list` 回看当时版本，与业务主人实际确认的结果对照。
2. **确认判断。** 涉及计数时用[统一汇总](#summarize)，并拿同一筛选条件的明细核对。执行与完成只认插件和[合同登记过的平台服务](../../packages/contracts/src/services/observation-summary.ts)，按项目、安装、主人和 `work_ref` 去重。同一份交付只由能确认生效的一方报完成，调度方用 `work.confirmed_by` 引用它。不写引用，两边各报一次完成仍会算成两份。两个插件恰好使用同一 `work_ref` 时，也不能据此合并结果。`stage: "completed"` 且 `outcome: "succeeded"` 才计完成。撤销围绕原回执单记，保留当时确实采用过的事实。其他服务的记录可查，也要单独确认消费者是否计入。
3. **排查缺证。** 先查 `observation.coverage.get` 的声明、实际活动、暂停与缺口，再查上报的 `rejected`、身份与用途、写入和读取条件。没展示、反馈窗口未结束、证据不可用均不能算负反馈。调整含义、粒度或保留策略时，同步受影响的查询、评测和验证，注明哪些历史不能再比较。

按需参考[插件重试](../../tests/observation-workflow-steps.test.ts)、[平台运行](../../tests/observation-agent-runs.test.ts)、[阶段判定](../../tests/evaluation-service.test.ts)。仓内[覆盖登记测试](../../tests/observation-coverage-plan.test.ts)仅能识别写入点的字面量。外装插件示例使用动态事实名。内置插件沿用现有写法时可参考[工作流](../../plugins/native/workflows/src/observation.ts)。是否真正接通以实际回读为准。

<a id="trace-attempt"></a>

## 从一次尝试追到结果

AI 每次调工具，宿主都在[绑定执行器的地方](../../horizontal/agent-host/src/adapters/prologue-action-tools.ts)打开一个[范围](../../horizontal/observation/src/attempt-scope.ts)，带上运行时给这次调用盖的两个编号。范围内产生的记录自动带上它们。

| 想查什么 | 怎么查 |
| --- | --- |
| 这一轮做了什么 | `records.query` 传 `run_id`，能同时看到工具尝试、它调的动作、期间上报的业务回执 |
| 某次尝试调了哪些动作 | 再加 `tool_call_id`。一次尝试可能没调动作，也可能调了几个 |
| 动作里又调了什么 | 按 `invocation_id` 和 `parent_invocation_id` 往下找 |
| 动作里另起的模型调用 | 它有自己的 `run_id`，`detail.parent_run_id` 指回这一轮 |
| 失败属于哪一类 | 看 `detail.failure_class`。它只由错误码推出，不含错误原文。`outcome_unknown` 表示已发出、结果不明，先核对再重做 |

工具可能比它调的动作先结束，例如本人取消或等待超时。结束前已经发出的动作，什么时候有结果都仍归这次尝试。结束之后才开始的调用、后台任务和定时器不再带编号，靠父调用的 `invocation_id`、同一操作的 `call_id` 或业务方回执的 `work_ref` 接上。同一轮里模型把一个编号用了两次，就分不清是哪一次，汇总里列为 `ambiguous`。

助理一轮的 Skill 走到哪一步，看 `agent.skill` 的 `stage`：`offered`（能选）、`selected`（选中）、`rejected_over_limit`（选中了，但篇幅放不下）、`effective`（正文给了模型）。

<a id="summarize"></a>

## 统一汇总

要数工作记录，就调 `observation.records.summarize`。评测、用量统计和长期验证共用它，别把明细取回来自己加。它收的筛选条件、权限和用途开关都与 `records.query` 相同，所以数字可以和明细逐条对上。实现只在 [summary.ts](../../horizontal/observation/src/summary.ts) 一处。

- **数什么。** `tools` 是本轮自己的工具尝试。子代理的工具事件宿主读不到，它调的动作照常计入 `actions`，所以 `actions.from_tools` 可能多于 `tools.linked`。`actions` 是动作调用，`model` 是实际发出的模型请求，`skills` 是 Skill 各阶段，`work` 是业务成果。`group_by` 可按项目、天、入口、运行、角色、提示词、插件、提供方、动作、模型、Skill 分组。按天分组时传 `time_zone`，缺省用本机时区。
- **成果按交付计。** 同一回执到几次都算一份。撤销和返工另计，`completed_then_undone` 说明交付后又撤回了多少。写了 `confirmed_by` 的算引用，不另算一份。
- **用量按请求计。** 看到发出和收到回执是同一次请求。失败的、重试的、备用模型的各算各的。回执没写模型时，用量进合计，不放到任何模型名下。
- **分清没调动作和查不到动作。** 会调动作的工具，失败且没有动作记录算 `no_action`，例如本人拒绝了审批。成功了，或已发出但结果不明，却查不到动作，算 `unlinked`，是缺证，先核对再决定要不要重做。`runtime` 指本来就不调动作的工具，以及按规则不记录的调用，例如 AI 查工作记录本身。
- **不知道就写不知道。** 用量分 `reported`（供应商报的）、`estimated`（估的）、`unknown`（没有数）。工具尝试的 `unlinked`、`ambiguous`、引用的 `referenced_unconfirmed` 都是缺证。`gaps` 列出丢失、清理和暂停的时段，先看它再下结论。
- **模拟不混入。** 试用、回放、演示、自检默认不算，本人回看也一样。回放里的撤销和确认只对那次回放有效，不改变真实交付。别的项目里的同名回执也不算确认。要算就传 `include_simulated`、`source_classes` 或 `replay_id`。

统计是否得到本人同意，也只认工作记录的用途开关。[75-A](../../specs/post-anticorruption-roadmap/reference/batches/75.md#usage-consent) 落地时给统计加一项自己的用途，默认关闭。每次汇总都现查开关，关掉后立即读不到，不留旧结果。

## 读取、用途开关与清理

- **统一读取动作**：页面、主动助理、效果评测、工作流、插件与 MCP 共用 `observation.records.query`（按 `work_ref`、`call_id`、`run_id`、`subject`、时间、平台版本或 `after_seq` 增量游标查询，返回 `kind`、`late` 与可选 `subject_status`）、`observation.evidence.get`（按 `record_id` 解封快照或核对主人版本引用）、`observation.evidence.list`（一次最多 100 条记录的批量解封，每条照 `evidence.get` 检查，任一条越界整次拒绝）、`observation.records.summarize`（[统一汇总](#summarize)，同一套边界）与 `observation.coverage.get`（查看覆盖登记、缺口与无活动区分）。
- **跨项目与用途边界**：非本人受众只能读当前 `context.project_id`，不得跨项目或传 `use: "lookback"`；本人跨项目读取由宿主现算当前可读且未关闭的项目集合（`S-observation-records`）。关掉某项用途开关（`assistant`、`evaluation`、`export`）后，对应 `use` 的查询与证据读取立即拒 `observation.use_disabled`。
- **暂停、保留期、手动清理与评测样本留存**：管理、偏好与留存动作（`settings.get/set`、`preferences.read/write`、`space.get`、`cleanup.preview/apply`、`holds.put/release/list`）仅对本人开放。其中 `observation.settings.set` 只负责暂停／恢复与 `uses` 用途开关，**明确拒绝**提交 `retention_mode` 与 `space_reminder_bytes`（报错 `observation.setting_invalid`）；清理期限（`observation.retention`，默认 `90` 天滚动清理）与容量提醒线（`observation.space_reminder`）必须先经 `observation.preferences.read` 取得所见版本，再经 `observation.preferences.write` 按版本提交保存。暂停记录前先刷完已入队记录并记下 `paused_at`，恢复时记一段 `by_rule: recording_paused` 缺口；90 天默认滚动清理、64 MiB 总磁盘滚动上限（`disk_cap`）与手动范围清理均在单事务内删除记录、回收无引用快照并记 `expired` 缺口，其中未过期 `evaluation_holds` 覆盖的记录及其关联快照豁免清理并计入 `preserved.evaluation_samples_count`；项目删除与插件清除仍优先删除；容量提醒线到达后只提醒不删记录、不阻断写入。

<a id="observation-evidence"></a>

**怎样读覆盖结果。** `complete` 表示声明的入口已接上这项事实，仍需核对粒度与实际可读性。例如有候选记录不代表保存了每个候选。判断工作是否成功，先看业务方确认的版本和回执。能关联时再核对运行、工具尝试、提供方和实际动作。缺关联时保留已知结果，尝试归因记为未知。[第 76 批](../../specs/post-anticorruption-roadmap/reference/batches/76.md)验证长期效果。

## 出了问题看哪里

- 记录少了：先看 `coverage_gaps`。写不进去的批次记成 `lost`（`write_failed`、`queue_full`、`store_unavailable`），上次进程没写完就退出的记 `unknown_exit`，密钥取不到的记 `unavailable`。
- 证据打不开：证据用 Home 密钥库里的 `system:observation:evidence:v1` 加密，摘要用 `system:observation:digest:v1`；密钥丢了，旧证据无法打开，新的写入记 `missing: not_obtained`。
- 删了项目还有记录：删项目经 `ProjectDeletedOwner`（`id: "observation"`）清掉，之后对这个项目的写入一律丢弃，直到目录里再有同 id 的项目。
