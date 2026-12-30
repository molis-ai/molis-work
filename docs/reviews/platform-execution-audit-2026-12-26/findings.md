# 分叉逐项对照

[阶段一总表](report.md)　·　以下记录对应报告中的固定版本（原始离线包取回与校验见总表）。

[回总表](report.md)　全部证据（`evidence.tsv`，原始明细表已移出工作树）　下一检出行号（包内 `evidence-delta.tsv`）　[实施条件](pr-sequence.tsv)

Work 的代码定位以 V 为准，Prologue 为 P。首版行为对照实跑于 W 或 P，增量实跑范围详见总表。X07 仅保留复核轨迹，已退出实施顺序。K01 至 K03 是互补职责举证。

## P01　护栏终态在回放中消失

**Prologue 内部 · P1 公开观测分叉**　能力组 33　｜　实跑 · Node Host

**路径 A**　createRuntime → startAgentRun → guardrail 发 tripped。Run.state、collectRun、audit 都认终态。

**路径 B**　classifyTerminal 只认三种，checkReplay 只能沿用它，TerminalClass 不能表达第四种。

**同一意图的差异或反证**　输入 stop_here，事件为 prompt、tripped。运行与收集均为 tripped，回放 terminal 为 undefined。差异在分类字段，与期望设为什么无关。

**归属建议**　session 的 TERMINAL_RUN_STATES 与 isTerminalEventType 唯一判定 Run 终态。回放明示是否覆盖所有 Run。

**删除和保留**　若采全量语义，删 fixtures 三值联合及手写判断，复用 TerminalRunState。Work 压缩器手写四值可用现有导出。保留受阻和护栏异常的区别。

**授权边界**　公开返回类型和对外行为

**验证条件**　输入、输出命中，护栏自身失败，正常、失败、取消和无终态各一例。核对重开历史、审计、回放和 Work 展示。

**序列位置**　03

- **运行与收集**　`P:packages/sdk/src/session/core/run.ts:58 模块级` · `P:packages/sdk/src/session/core/run.ts:70 isTerminalRunState` · `P:packages/sdk/src/session/core/run.ts:83 isTerminalEventType` · `P:packages/sdk/src/session/core/collect-run.ts:90 run.subscribe ⊂ collectRun` · `P:packages/sdk/src/agent/core/loop.ts:54 trip ⊂ driveAgentLoop` · `P:packages/sdk/src/model/core/types.ts:475 模块级` · `P:packages/sdk/src/model/core/event-validation.ts:82 模块级` · `P:packages/sdk/src/observability/core/audit.ts:275 project`
- **回放和公开面**　`P:packages/sdk/src/observability/core/fixtures.ts:5 模块级` · `P:packages/sdk/src/observability/core/fixtures.ts:46 classifyTerminal` · `P:packages/sdk/src/observability/core/fixtures.ts:68 checkReplay` · `P:packages/sdk/src/index.ts:179 模块级` · `P:packages/sdk/src/index.ts:575 模块级` · `P:packages/sdk/src/index.ts:577 模块级` · `P:packages/sdk/src/experimental.ts:70 模块级`
- **展示与候选旁支**　`W:horizontal/agent-host/src/adapters/prologue-stream.ts:652 applyTripped` · `W:horizontal/agent-host/src/adapters/prologue-round-lifecycle.ts:44 createPrologueCompactor` · `W:horizontal/agent-host/src/adapters/prologue-round-lifecycle.ts:81 startRun ⊂ create ⊂ sessions` · `W:horizontal/agent-host/src/adapters/prologue-subagents.ts:345 模块级` · `W:horizontal/agent-host/src/adapters/prologue-subagents.ts:361 childLedgerFacts` · `W:horizontal/agent-host/src/adapters/prologue-subagents.ts:367 attempts.map ⊂ childLedgerFacts` · `W:horizontal/agent-host/src/adapters/prologue-subagents.ts:368 events.some ⊂ attempts.map ⊂ childLedgerFacts` · `W:horizontal/agent-host/src/adapters/prologue-subagents.ts:391 }) => ref.id !== child.unstartedRun).map ⊂ childView` · `P:packages/sdk/src/model/core/tool-generation.ts:75 withToolPreviews` · `P:packages/sdk/src/model/core/tool-generation.ts:95 withToolPreviews` · `P:packages/sdk/src/composition/core/assemble-domains.ts:257 run.subscribe ⊂ call ⊂ assembleDomains` · `P:packages/sdk/src/composition/core/assemble-domains.ts:461 onRunSettled ⊂ sessionDeps ⊂ assembleDomains`

## P02　任务板结束条件有六份副本

**Prologue 内部 · P2 同义规则**　能力组 40 113　｜　静态 · 现值相同

**路径 A**　任务板变更、所有权和回收走 taskboard-contract.isTerminal。

**路径 B**　交接、崩溃归还、会话恢复、提前取消、系统工具和投递排序各自写三态。

**同一意图的差异或反证**　同一 cancelled 步从 board 和任一次恢复进入，今天均算结束。若只改主表，重启时可能继续归还主表已认定结束的步骤。属于维护反例。

**归属建议**　在 orchestration 内部出口提供现有 isTerminal。跨层仅在现行依赖方向允许时复用。

**删除和保留**　删 finishedStep、两处 finished、局部 terminal、工具内数组和 envelope-scope 的 ENDED。移除无人再用的内部重导出。保留 generation、active attempt 和授权检查。

**授权边界**　内部，先核对模块依赖

**验证条件**　遍历 TaskNode 合法状态，实板复验交接、任务重开、取消与旧代次回写。不能将 needs-reconciliation 当作已完成。

**序列位置**　01

- **权威判定**　`P:packages/sdk/src/orchestration/core/taskboard-contract.ts:1052 模块级` · `P:packages/sdk/src/orchestration/core/taskboard-contract.ts:1064 isTerminal` · `P:packages/sdk/src/orchestration/core/taskboard-graph.ts:18 nodes.filter ⊂ prune` · `P:packages/sdk/src/orchestration/core/taskboard-graph.ts:29 nodes.filter ⊂ prune` · `P:packages/sdk/src/orchestration/core/taskboard-graph.ts:293 moveTo` · `P:packages/sdk/src/orchestration/core/taskboard-ownership.ts:49 BoardOwnership.serially ⊂ BoardOwnership.handOver` · `P:packages/sdk/src/orchestration/core/taskboard-ownership.ts:138 BoardOwnership.serially ⊂ BoardOwnership.resume`
- **转交、恢复及取消**　`P:packages/sdk/src/orchestration/core/subagent-placement.ts:10 finishedStep` · `P:packages/sdk/src/orchestration/core/subagent-placement.ts:153 SubagentPlacement.undo ⊂ SubagentPlacement.giveStep` · `P:packages/sdk/src/orchestration/core/subagent-placement.ts:178 SubagentPlacement.mayPass ⊂ SubagentPlacement.undo ⊂ SubagentPlacement.giveStep` · `P:packages/sdk/src/orchestration/core/subagent-placement.ts:211 mayPass ⊂ handBackStep` · `P:packages/sdk/src/orchestration/core/index.ts:156 模块级` · `P:packages/sdk/src/orchestration/core/attempt-recovery.ts:116 finished` · `P:packages/sdk/src/orchestration/core/attempt-recovery.ts:129 handBack` · `P:packages/sdk/src/composition/core/session-recovery.ts:25 finished` · `P:packages/sdk/src/composition/core/session-recovery.ts:45 assertStepHeld` · `P:packages/sdk/src/orchestration/core/continuations.ts:695 prepareWaitStepCancellation` · `P:packages/sdk/src/orchestration/core/continuations.ts:706 terminal ⊂ prepareWaitStepCancellation`
- **工具与投递**　`P:packages/sdk/src/agent/core/system-tools-collaboration.ts:412 session ⊂ collaborationTools` · `P:packages/sdk/src/orchestration/core/envelope-scope.ts:199 模块级` · `P:packages/sdk/src/orchestration/core/envelope-scope.ts:208 deriveEnvelopeScope` · `P:packages/sdk/src/orchestration/core/envelope-scope.ts:239 rank ⊂ deriveEnvelopeScope` · `P:packages/sdk/src/composition/core/answer-continuation.ts:79 [origin.node, child].some ⊂ checkParent ⊂ answerAndContinue`

## P03　装配时同一标识算法出现十次

**Prologue 内部 · P2 冗余**　能力组 06　｜　静态 · 现值相同

**路径 A**　assemble-orchestration 已有 nextDomainId，递增同一 cells.nextId，再向同一随机源取数。

**路径 B**　五个装配文件中另有九段同形代码。sub- 前缀的分配还承载命名域。

**同一意图的差异或反证**　同一 Runtime 交错创建资源和工具，现状各用一次递增及随机取值。只改其中一处将使同一序列的格式分裂。无碰撞事故证据。

**归属建议**　保留一个 composition 内部生成函数，以现有 cells 和 random 为输入。在首次分配前即可用。

**删除和保留**　删九段创建体，能直接传已有回调的地方不留转发。不要改变取数顺序、种子和 sub- 域。

**授权边界**　内部

**验证条件**　交错建立资源、工具、任务和子代理，校验引用可读、无复用、重启可追溯。无需为纯等价去重伪造失败测试。

**序列位置**　02

- **装配**　`P:packages/sdk/src/composition/core/assemble-orchestration.ts:100 newId ⊂ assembleSubagents` · `P:packages/sdk/src/composition/core/assemble-orchestration.ts:309 domainId ⊂ assembleSessionState` · `P:packages/sdk/src/composition/core/assemble-orchestration.ts:327 newId ⊂ assembleSessionState` · `P:packages/sdk/src/composition/core/assemble-orchestration.ts:491 newId ⊂ assembleDeliveryAndWaits` · `P:packages/sdk/src/composition/core/assemble-orchestration.ts:616 nextDomainId` · `P:packages/sdk/src/composition/core/assemble-domains.ts:507 newId ⊂ sessionDeps ⊂ assembleDomains` · `P:packages/sdk/src/composition/core/assemble-integrations.ts:436 newId ⊂ assembleModelSurfaces` · `P:packages/sdk/src/composition/core/assemble-storage.ts:239 createManagedResourceStore ⊂ assembleStorage` · `P:packages/sdk/src/composition/core/assemble-storage.ts:270 newId ⊂ assembleStorage` · `P:packages/sdk/src/composition/core/assemble-storage.ts:482 createModelCatalog ⊂ assembleCatalogs` · `P:packages/sdk/src/composition/core/assemble-tooling.ts:448 newNonce ⊂ buildInvoker ⊂ assembleToolDeps` · `P:packages/sdk/src/composition/core/assemble-tooling.ts:608 newId ⊂ makeMutator ⊂ assembleMutation`

## P04　同一响应的 Retry-After 在两个 Host 产生不同决定

**Prologue 内部 · P2 Host 一致性**　能力组 49 100　｜　实跑 · Node Host 与 Tauri 原生命令层分别请求本机 HTTP

**路径 A**　Node Host 用 Number 和 Date.parse。503 返回空值时记 0，返回 2099-01-01T00:00:00Z 时记距该时刻的毫秒数。

**路径 B**　Tauri 原生 RetryVerdict 先解析秒数，再解析 IMF 日历格式，这两种输入都记无值。两侧还各维护一份相同的七状态码表。

**同一意图的差异或反证**　两个真实 HTTP 调用面逐一发同样四组输入。7 都记 7000 毫秒，soon-ish 都为空。空串与 ISO 日期分歧如上。后两项都不是规范的 HTTP 日期。在其他重试条件成立时，无值走退避，0 立即，超出剩余时限会停止。这段决策由源码确认，未真的等待多年。

**归属建议**　以 SDK Host 合同统一可接受的秒数和日期。优先在传输层保留事实、运行时归一判定。若不改原生协议，两个语言实现共享一套规范与跨端向量，沿用已要求接受的小数秒。

**删除和保留**　删 Node 对空串和非约定日期的宽泛解释，去掉分散状态码表的独立维护。只有批准调整 IPC 才考虑移除原生解析，不将整份响应头暴露到上层。保留已发、无答、明确额度耗尽与取消差异。

**授权边界**　重试行为和可能的 Host 接口变化需确认

**验证条件**　相同本机响应对照缺失、空、0、小数秒、合法日期、非标准日期及已过期时间。对 401、429、503、余额耗尽、外部截止前取消分别验证 inspect、是否重发、等待和用量。

**序列位置**　02a

- **Node Host**　`P:packages/sdk/src/host/plugin/node-network.ts:176 模块级` · `P:packages/sdk/src/host/plugin/node-network.ts:212 parseRetryAfter` · `P:packages/sdk/src/host/plugin/node-network.ts:216 parseRetryAfter` · `P:packages/sdk/src/host/plugin/node-network.ts:220 parseRetryAfter` · `P:packages/sdk/src/host/plugin/node-network.ts:806 NodeNetwork.execute` · `P:packages/sdk/src/host/plugin/node-network.ts:808 NodeNetwork.execute` · `P:packages/sdk/src/host/plugin/node-network.ts:820 NodeNetwork.execute`
- **Tauri 原生及桥**　`P:crates/prologue-host-tauri/src/network_calls.rs:69 PROVIDER_SAYS_RETRY` · `P:crates/prologue-host-tauri/src/network_calls.rs:73 RetryVerdict::from_response` · `P:crates/prologue-host-tauri/src/network_calls.rs:78 RetryVerdict::from_response` · `P:crates/prologue-host-tauri/src/network_calls.rs:98 parse_retry_after` · `P:crates/prologue-host-tauri/src/network_calls.rs:100 parse_retry_after` · `P:crates/prologue-host-tauri/src/network_calls.rs:118 http_date_ms` · `P:crates/prologue-host-tauri/src/network_calls.rs:131 http_date_ms` · `P:crates/prologue-host-tauri/src/lib.rs:2164 model_network_execute` · `P:crates/prologue-host-tauri/src/lib.rs:2209 model_network_execute` · `P:packages/sdk/src/host/plugin/tauri.ts:190 inspectModelNetwork ⊂ createTauriHost`
- **重试决策**　`P:packages/sdk/src/model/core/attempts.ts:351 sendOnce` · `P:packages/sdk/src/model/core/attempts.ts:352 sendOnce` · `P:packages/sdk/src/model/core/retry.ts:67 decideRetry` · `P:packages/sdk/src/model/core/retry.ts:90 decideRetry` · `P:packages/sdk/src/model/core/retry.ts:95 decideRetry`

## X01　忙碌接续有两套退避和记账

**跨仓接缝 · P1 推进所有权**　能力组 42 103　｜　实板普通接续，双时钟为不同装配，未见同时触发

**路径 A**　SDK 接受 later.again，按会话 2 到 30 秒退避，可合并、重新领取或 held。

**路径 B**　Work askLater、takeUp、kept、oneAtATime 负责计时和重取，startContinuation 只向上回传 code，refused 也改为 later。 115-2A 已把普通接续移至 goOn。只剩本人排队仍有 onContinue，不能把它算回普通接续。

**同一意图的差异或反证**　同一个暂忙结果，直连 Host 由 SDK 到点再问，Work 组合由适配器自己的表和计时器再问。现有转换阻止同一响应同时启动两只表，未证双启动。

**归属建议**　SDK 负责有效请求键的领取、回退与时钟。Work 只判断所有者、权限、停手及产品拒绝语义，并在条件改变时通知。

**删除和保留**　先原样传暂缓重问。等价后移除 AGAIN_MS、again 定时表、askLater、takeUp 的 timer 分支和重复在途判断。untold、按安装过滤及本人确认须另有等价承接。

**授权边界**　暂缓可用现成接口，拒绝及重新领取需决策

**验证条件**　占用中又有两件到期，交错释放、插件恢复、主动停手与重启。检查 requestKey、代次、一轮一次、拒绝不自启和未交付结果。

**序列位置**　10

- **原生所有权**　`P:packages/sdk/src/orchestration/core/collaboration-host.ts:83 模块级` · `P:packages/sdk/src/orchestration/core/collaboration-host.ts:91 模块级` · `P:packages/sdk/src/orchestration/core/collaboration-host.ts:103 模块级` · `P:packages/sdk/src/orchestration/core/collaboration-host.ts:106 模块级` · `P:packages/sdk/src/orchestration/core/collaboration-host.ts:108 模块级` · `P:packages/sdk/src/orchestration/core/waits.ts:217 模块级` · `P:packages/sdk/src/orchestration/core/waits.ts:221 模块级` · `P:packages/sdk/src/orchestration/core/continuations.ts:12 模块级` · `P:packages/sdk/src/orchestration/core/continuations.ts:115 askLater ⊂ createContinuationDriver` · `P:packages/sdk/src/orchestration/core/continuations.ts:445 askAgain ⊂ createContinuationDriver` · `P:packages/sdk/src/orchestration/core/continuations.ts:517 startWithHost` · `P:packages/sdk/src/orchestration/core/continuations.ts:632 startWithHost` · `P:packages/sdk/src/orchestration/core/continuations.ts:636 startWithHost` · `P:packages/sdk/src/orchestration/core/continuations.ts:669 readAnswer`
- **适配与恢复**　`W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:54 模块级` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:64 createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:74 createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:84 oneAtATime ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:90 askLater ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:96 ask ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:102 all.every ⊂ ask ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:106 ask ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:118 ask ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:125 ask ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:132 takeUp ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:163 serve ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:168 ownerRuns ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:175 again ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:185 asked ⊂ createContinuationStarts` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:238 createCollaborationHost` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:244 startContinuation ⊂ createCollaborationHost` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:249 startContinuation ⊂ createCollaborationHost` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:285 bounded` · `W:horizontal/agent-host/src/adapters/prologue-node-port.ts:145 模块级` · `W:horizontal/agent-host/src/adapters/prologue-node-port.ts:171 createNodeRuntime` · `W:horizontal/agent-host/src/adapters/prologue-node-port.ts:720 serveStarts ⊂ ownerRuns ⊂ read` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:1048 continuationOf ⊂ createPrologueWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:1055 due ⊂ createPrologueWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:1061 gathering ⊂ createPrologueWaits`
- **业务起点**　`W:apps/local-host/src/agent-continuation-starts.ts:37 failedStart` · `W:apps/local-host/src/agent-continuation-starts.ts:69 agentContinuationStarts` · `W:apps/local-host/src/agent-continuation-starts.ts:91 startOf ⊂ agentContinuationStarts` · `W:apps/local-host/src/agent-continuation-starts.ts:101 gate ⊂ serve` · `W:apps/local-host/src/assistant/assistant-continuations.ts:198 AssistantContinuations.startWork` · `W:apps/local-host/src/partition-plugin-host.ts:309 PartitionPluginHost.continueRound` · `W:apps/local-host/src/agent-works.ts:293 AgentWorks.goOn` · `W:apps/local-host/src/assistant/executor-handed.ts:328 goOnHanded`
- **115-2A 新接线**　`W:apps/local-host/src/agent-host-composition.ts:304 agentContinuationStarts.through` · `W:apps/local-host/src/partition-plugin-host.ts:319 continueRound` · `W:apps/local-host/src/plugin-platform.ts:453 continueRound` · `W:apps/local-host/src/agent-host-composition.ts:380 goOn` · `W:horizontal/agent-host/src/rounds/going-on.ts:16 goOn` · `W:horizontal/agent-host/src/rounds/going-on.ts:30 goOn` · `W:horizontal/agent-host/src/rounds/going-on.ts:41 goOnNow` · `W:horizontal/agent-host/src/rounds/going-on.ts:58 pickedSince` · `W:horizontal/agent-host/src/rounds/going-on.ts:82 begin` · `W:plugins/native/coding/src/plugin.ts:70 onContinue` · `W:plugins/native/coding/src/waits.ts:86 startQueued` · `W:plugins/native/coding/src/waits.ts:151 collaboration.control`

## X02　同轮归并在上下游各判一次

**跨仓接缝 · P2 汇合逻辑**　能力组 41　｜　静态 + 混合批次既有测试

**路径 A**　SDK armBackgroundWake 使用 all、settled、early，失败或新问题可提前，停止不单独触发。

**路径 B**　Work 为角色重挂 app wait，roundsTogether 重算同轮及是否该等，把已满足投影为 waiting，把 eligible 投影为 armed。

**同一意图的差异或反证**　同轮一个原生帮手结束，另一个角色仍工作。SDK 可结束它掌握的组，Work 挡住整轮。两者组的范围不同，直接删 Work 会提前续跑。

**归属建议**　SDK 负责条件结算。Work 提供同轮成员、父轮归属、待本人回答及依赖就绪事实。先证明单个组能完整描述两种来源。

**删除和保留**　仅在混合组覆盖后删重挂、重复失败或取消判断及第二次状态投影。保留跨轮隔离、本人停止与 ready 依赖。

**授权边界**　可能需要组合同及换包

**验证条件**　原生与角色同批、纯同类、跨轮、早失败、待审批、部分取消、全部停止、新依赖就绪、重启。逐项断言实际接续次数和材料。

**序列位置**　05、12

- **SDK 等待**　`P:packages/sdk/src/orchestration/core/run-collaboration.ts:369 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:389 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:413 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:425 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:432 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/waits.ts:49 模块级` · `P:packages/sdk/src/orchestration/core/waits.ts:59 模块级` · `P:packages/sdk/src/orchestration/core/waits.ts:339 judgeWait` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:201 judgeObserved` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:213 judgeEarly` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:231 createObserver` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:243 createObserver` · `P:packages/sdk/src/agent/core/system-tools-collaboration.ts:255 dispatchSubagent ⊂ collaborationTools`
- **Work 汇合与投影**　`W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:139 createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:156 cancelOwn ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:165 unfinished` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:166 waitForParts ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:170 waitForParts ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:181 partEnded ⊂ serially ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:192 askAgain ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:196 createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:298 wakeMixed ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:320 runtime.boards.subscribe ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:913 returnedChildren` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:949 roundsTogether` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:954 waitsForOthers ⊂ roundsTogether` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:969 gathering ⊂ roundsTogether` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:991 waitingRound` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:1029 waitView` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:1077 held.flatMap ⊂ sessionView ⊂ createPrologueWaits` · `W:horizontal/agent-host/src/adapters/prologue-collaboration.ts:102 all.every ⊂ ask ⊂ createContinuationStarts`

## X03　托管模型分两套推进，SDK 也有原生重试

**Work 内部及跨仓 · P1 重试所有权**　能力组 49　｜　静态 + 实跑现有计数测试

**路径 A**　单次由 runManagedWithRetry 重做调用，标记避免外层重复。Agent 由 executeManagedAttempts 重新 prepare，自己维护 handle 和回退。

**路径 B**　SDK sendModelAttempts 已带 modelAnswers、读帧、预算和重试。Work 对托管 handle 返回 retryable=false，再通过 Node 响应观察器提取信息。

**同一意图的差异或反证**　相同网关明确可重试的 429，两条 Work 路径都实际发送三次，等待、进度和取消归不同对象。没有九次叠加的证据。

**归属建议**　Work 唯一维护费用、租约与显式许可条件，SDK 单一执行发出、次数、退避与取消。优先对接现有 ModelAnswerReader。

**删除和保留**　等价后删两套重发循环、单独计时器、标记、分开抑制、响应拦截和仅服务旧路的状态。保留请求级观察、账单依据和每次发出前的身份复验。

**授权边界**　重试节奏、无应答及进度语义需确认

**验证条件**　实际回环统计每次请求。覆盖有费用、费用值不明、未明确许可、首字节、断线、退避时换号、撤权、取消和租约失效。普通模型、子轮和摘要分别比较。

**序列位置**　07、13

- **普通调用**　`W:horizontal/models/src/managed-models.ts:636 模块级` · `W:horizontal/models/src/managed-models.ts:638 模块级` · `W:horizontal/models/src/managed-models.ts:714 模块级` · `W:horizontal/models/src/managed-models.ts:738 模块级` · `W:horizontal/models/src/managed-models.ts:741 isManagedRetryableFailure` · `W:horizontal/models/src/managed-models.ts:753 managedModelRetryControl` · `W:horizontal/models/src/managed-models.ts:775 abortableWait` · `W:horizontal/models/src/managed-models.ts:790 progressTracker` · `W:horizontal/models/src/managed-models.ts:801 runManagedWithRetry` · `W:horizontal/models/src/managed-models.ts:832 markManagedRetryClient` · `W:horizontal/models/src/host-complete-text.ts:561 lease ⊂ infer ⊂ completeTextRequest` · `W:apps/local-host/src/agent-host-composition.ts:877 inferenceClient` · `W:apps/local-host/src/agent-host-composition.ts:878 completeText ⊂ runManagedWithRetry ⊂ inferenceClient` · `W:apps/local-host/src/agent-host-composition.ts:879 completeTextResult ⊂ runManagedWithRetry ⊂ inferenceClient` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:290 completeTextResult ⊂ createPrologueInference` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:445 withInferenceImages ⊂ run ⊂ bounded` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:472 completeTextResult ⊂ createPrologueInference`
- **托管 Agent**　`W:apps/local-host/src/system-agent-service.ts:164 localHost.ensureAgentService ⊂ ensureSystemAgentService` · `W:horizontal/agent-host/src/adapters/prologue-node.ts:358 initializePrologueNodeAdapter` · `W:horizontal/agent-host/src/adapters/prologue-node.ts:458 initializePrologueNodeAdapter` · `W:horizontal/agent-host/src/adapters/prologue-node-port.ts:161 createNodeRuntime` · `W:horizontal/agent-host/src/adapters/prologue-node-port.ts:163 createNodeRuntime` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:65 createManagedResponseMetadata` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:93 managedGatewayErrorMetadata` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:117 parseGatewayErrorBody` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:138 observeManagedRequest` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:189 observeManagedRequest` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:217 executeManagedAttempts` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:253 executeManagedAttempts` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:279 withManagedResponseMetadataHost` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:291 prepareModelNetwork ⊂ withManagedResponseMetadataHost` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:303 executeModelNetwork ⊂ withManagedResponseMetadataHost` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:320 inspectModelNetwork ⊂ withManagedResponseMetadataHost` · `W:horizontal/agent-host/src/adapters/prologue-managed-metadata.ts:325 inspectModelNetwork ⊂ withManagedResponseMetadataHost`
- **SDK 尝试**　`P:packages/sdk/src/composition/core/runtime.ts:1353 模块级` · `P:packages/sdk/src/composition/core/runtime.ts:1357 模块级` · `P:packages/sdk/src/model/core/attempts.ts:53 模块级` · `P:packages/sdk/src/model/core/attempts.ts:54 模块级` · `P:packages/sdk/src/model/core/attempts.ts:60 模块级` · `P:packages/sdk/src/model/core/attempts.ts:152 sendModelAttempts` · `P:packages/sdk/src/model/core/attempts.ts:168 sendModelAttempts` · `P:packages/sdk/src/model/core/attempts.ts:203 sendModelAttempts` · `P:packages/sdk/src/model/core/attempts.ts:231 readAnswer` · `P:packages/sdk/src/model/core/attempts.ts:264 sendOnce` · `P:packages/sdk/src/model/core/attempts.ts:330 sendOnce` · `P:packages/sdk/src/model/core/attempts.ts:352 sendOnce` · `P:packages/sdk/src/model/core/retry.ts:53 canSendAgain` · `P:packages/sdk/src/model/core/retry.ts:67 decideRetry` · `P:packages/sdk/src/model/core/retry.ts:90 decideRetry` · `P:packages/sdk/src/host/core/contract.ts:308 模块级` · `P:packages/sdk/src/host/core/contract.ts:314 模块级` · `P:packages/sdk/src/host/core/contract.ts:317 模块级` · `P:packages/sdk/src/host/core/contract.ts:327 模块级`

## X04　同一题的日期和精度规则不同

**跨仓接缝 · P2 校验不同**　能力组 46　｜　实跑 · 两个公开校验函数

**路径 A**　Work questionProblems 以 Date.UTC 校验年份，以 Date.parse 的毫秒比较时刻。

**路径 B**　SDK validateQuestionnaireAnswer 用 setUTCFullYear 和纳秒余数，Agent 的 answerProblems 调它。

**同一意图的差异或反证**　0099-01-01 在 Work 为 bad-date，在 SDK 通过。上限 2026-01-01T00:00:00.123456700Z，多 1 纳秒时 Work 通过，SDK 为 too-late。

**归属建议**　运行时问卷规则归 Prologue。Work 处理控件取值、引用重新授权和错误呈现。公开共用要符合包依赖和浏览器可用性。

**删除和保留**　共用判定后移除 realDate、momentKey、momentOrder 的等价部分。先保留作者 API、表单独有校验和 ownedReferences。

**授权边界**　公开校验行为及依赖边界

**验证条件**　正反日期、闰日、跨时区、无偏移、亚毫秒、选项、多选、空值与引用撤回。Form 已发现调用只接选择追问，不推断日期页故障。

**序列位置**　06、14

- **本机校验**　`W:packages/plugin-sdk/src/question-rules.ts:20 questionAnswer` · `W:packages/plugin-sdk/src/question-rules.ts:134 realDate` · `W:packages/plugin-sdk/src/question-rules.ts:138 realDate` · `W:packages/plugin-sdk/src/question-rules.ts:146 momentKey` · `W:packages/plugin-sdk/src/question-rules.ts:152 momentKey` · `W:packages/plugin-sdk/src/question-rules.ts:160 momentOrder` · `W:packages/plugin-sdk/src/question-rules.ts:165 referenceFlaw` · `W:packages/plugin-sdk/src/question-rules.ts:182 valueFlaw` · `W:packages/plugin-sdk/src/question-rules.ts:204 choiceFlaw` · `W:packages/plugin-sdk/src/question-rules.ts:230 questionProblems` · `W:packages/plugin-sdk/src/question-rules.ts:302 questionSetFlaw` · `W:packages/plugin-sdk/src/index.ts:80 模块级` · `W:plugins/native/form/src/actions.ts:104 模块级` · `W:plugins/native/form/src/actions.ts:145 answered ⊂ createFormDrafting` · `W:plugins/native/form/src/actions.ts:147 answered ⊂ createFormDrafting`
- **运行校验**　`W:horizontal/agent-host/src/adapters/prologue-questions.ts:56 projectQuestion` · `W:horizontal/agent-host/src/adapters/prologue-questions.ts:72 answerProblems` · `W:horizontal/agent-host/src/adapters/prologue-questions.ts:92 ownedReferences` · `W:horizontal/agent-host/src/adapters/prologue-questions.ts:193 answerPending` · `W:horizontal/agent-host/src/adapters/prologue-questions.ts:212 answerPending` · `P:packages/sdk/src/index.ts:106 模块级` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:225 isRealDate` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:232 isRealDate` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:246 momentOf` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:260 momentOf` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:273 momentOrder` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:288 valueFlaw` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:315 valueFlaw` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:340 referenceFlaw` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:373 choiceFlaw` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:403 choiceFlaw` · `P:packages/sdk/src/effect-policy/core/questionnaire.ts:430 validateQuestionnaireAnswer`

## X05　同一子问题按等待观察或按轮接纳记账

**跨仓接缝 · P1 回传消重**　能力组 114　｜　实板四组，参数分流，未见漏投或重复

**路径 A**　SDK heardQuestions 接受成功与提前失败的等待，限定会话、板、步骤、代次并按子节点存问题引用。

**路径 B**　Work nativeBack 另扫历史尝试和等待，只计 agent + satisfied 的等待，按 ID 并在一起，循环里不再比较 scope.generation。

**同一意图的差异或反证**　直接 Coding 与工作流审批后交 Coding 均重现。兄弟失败和提问在父轮收尾前并存时，启动参数的 delivered_questions 分支各进 1 次；先提问、父轮接回中才失败时各进 0 次。两种时序的下一轮模型均见一份问题材料。重启后各还有一个未答问题。未证明重复启动或吞答。

**归属建议**　SDK 负责同代等待观察，Work 负责父轮实际接纳。先写保留两个事实的对照测试，确认现有 SDK 能否提供必要的只读投影。

**删除和保留**　取得同范围、同代次的 SDK 观察事实后，才可删 Work 对等待历史的重复遍历。保留取消、拒绝过滤与父轮材料收件，不能按时间补推。

**授权边界**　读取能力或对外语义需确认

**验证条件**　实板并发失败与追问，分别卡在送达前、父轮接纳后和重启后。核查同一问题只触发应有的一次处理，旧代次不吞新问题。

**序列位置**　04、11

- **原生消重**　`P:packages/sdk/src/orchestration/core/wait-observations.ts:9 heardQuestions` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:14 heardQuestions` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:16 heardQuestions` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:19 previous.on.forEach ⊂ heardQuestions` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:142 check ⊂ look ⊂ assess` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:143 check ⊂ look ⊂ assess` · `P:packages/sdk/src/orchestration/core/wait-observations.ts:213 judgeEarly` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:413 armBackgroundWake` · `P:packages/sdk/src/orchestration/core/run-collaboration.ts:432 armBackgroundWake`
- **消费侧消重**　`W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:221 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:244 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:250 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:252 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:253 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:258 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:277 nativeBack ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:361 returned ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:750 returned ⊂ asking ⊂ createWorkGraphs` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:667 link.delegations.dispatches.placeRound ⊂ startFreshAssistantRound` · `W:horizontal/agent-host/src/dispatch/plugin-scene.ts:152 PluginDispatches.round`
- **送达与尝试**　`W:horizontal/agent-host/src/index.ts:720 AgentHost.start` · `W:horizontal/agent-host/src/index.ts:811 AgentHost.start` · `W:horizontal/agent-host/src/adapters/prologue-run-start.ts:108 startInput` · `W:horizontal/agent-host/src/adapters/prologue-run.ts:566 startBoundRound` · `W:horizontal/agent-host/src/dispatch/returns.ts:130 material` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:253 nativeBack`

## X06　累计用量预览先倒退再恢复

**跨仓接缝 · P2 流式用量**　能力组 52 50　｜　实跑 · 两次 Node Host 回环与 Work 事件处理器

**路径 A**　SDK 把同一调用的累计快照交给 mergeUsageSnapshot。已报字段取较大值，保留 total。usage-recorded 有 callId。

**路径 B**　SDK 同时向外发出原始 usage。Work 在 applyRunEvent 内用 mergeUsage，已报字段直接覆盖，丢弃 total，还按值相同推断迟到预览。

**同一意图的差异或反证**　本机固定流首帧 input=100，收尾帧 input=0、output=7。直接 Session 和 Agent 两次均看到 Work 输入 100→0→100。SDK 两次最终都是 100，含缓存每次共 132。未见最终多扣，也未检验界面是否来得及绘出中间值。

**归属建议**　SDK 负责同一调用的累计语义，Work 保留分类展示、覆盖状态与最终回执。优先让 SDK 公开现有纯函数，若现有事件没有稳定身份，另核实是否需要调用引用。

**删除和保留**　去掉 mergeUsage 的第二份算法。只有当事件具备可靠身份才移除 sameReceipt、receiptAttemptKey 等猜测。保留按 callId 接受终账和摘要与正文分账。禁止深引上游私有文件。

**授权边界**　公开导出、改变事件语义或换包须批，压缩统计口径单列

**验证条件**　复用本地回环，设置同步屏障停在收尾帧。核对两条路径中间值、终值、历史、累计预算。加两次用量相同的独立请求、迟到快照、估算、仅 total、缓存和取消。

**序列位置**　08a、14a

- **SDK 解析与结算**　`P:packages/sdk/src/model/plugin/anthropic-compatible.ts:355 consumeLine ⊂ createAnthropicCompatibleParser` · `P:packages/sdk/src/model/plugin/anthropic-compatible.ts:359 consumeLine ⊂ createAnthropicCompatibleParser` · `P:packages/sdk/src/model/core/attempts.ts:254 call.prepare ⊂ prepareTarget` · `P:packages/sdk/src/model/core/attempts.ts:258 call.prepare ⊂ prepareTarget` · `P:packages/sdk/src/model/core/attempts.ts:388 sendOnce` · `P:packages/sdk/src/model/core/usage.ts:137 mergeUsageSnapshot` · `P:packages/sdk/src/model/core/usage.ts:141 count ⊂ mergeUsageSnapshot` · `P:packages/sdk/src/model/core/usage.ts:145 mergeUsageSnapshot` · `P:packages/sdk/src/model/core/usage.ts:156 usageTokens` · `P:packages/sdk/src/model/core/types.ts:581 模块级` · `P:packages/sdk/src/model/core/types.ts:594 模块级` · `P:packages/sdk/src/agent/core/budget.ts:155 record ⊂ budgetWithPendingCharges`
- **Work 预览与终账**　`W:horizontal/agent-host/src/adapters/prologue-stream.ts:160 emptyPrologueStreamState` · `W:horizontal/agent-host/src/adapters/prologue-stream.ts:718 模块级` · `W:horizontal/agent-host/src/adapters/prologue-stream.ts:760 applyRunEvent` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:21 updateUsage` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:72 sameReceipt` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:82 receiptAttemptKey` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:107 mergeUsage` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:110 known ⊂ mergeUsage` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:123 applyUsage` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:128 recorded.some ⊂ applyUsage` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:139 applyUsageRecorded` · `W:horizontal/agent-host/src/adapters/prologue-stream-helpers.ts:149 applyCompactionUsageRecorded` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:346 withInferenceImages ⊂ run ⊂ bounded` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:350 false, write: false } },
        }).then ⊂ withInferenceImages ⊂ run` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:375 onEvent ⊂ withInferenceImages ⊂ run` · `W:horizontal/agent-host/src/inference.ts:252 reportedTokenTotal`
- **闲时与轮内摘要的投影边界**　`W:horizontal/agent-host/src/adapters/prologue-compact-session.ts:69 counted ⊂ reportUsage ⊂ compactConversation` · `W:horizontal/agent-host/src/adapters/prologue-compact-session.ts:72 settle ⊂ compactConversation` · `W:horizontal/agent-host/src/adapters/prologue-compact-session.ts:76 spent ⊂ receipts.reduce ⊂ settle` · `W:horizontal/agent-host/src/adapters/prologue-compact-session.ts:79 deps.index.update ⊂ settle ⊂ compactConversation` · `W:packages/contracts/src/services/agent-conversations.ts:91 模块级` · `W:horizontal/agent-host/src/adapters/prologue-round-lifecycle.ts:96 createPrologueCompactor` · `P:packages/sdk/src/context/core/summary-run.ts:78 run.subscribe ⊂ collectSummary` · `P:packages/sdk/src/context/core/summary-run.ts:80 run.subscribe ⊂ collectSummary`

## X07　显式 mcp_tools 与目录的合同边界

**跨仓接缝 · P2 双入口**　能力组 23 106　｜　合同双入口，随包 Coding 同轮双列不成立

**路径 A**　项目服务的已发现工具注册为 mcp.external.*，由 registerMcpTool → library.call → callMcpTool → SDK 工具执行。Home 连接器走不同作用域与连接池。

**路径 B**　agent.run.start 另接 mcp_tools，frozenMcp 验证后 round-setup 调用 adoptMcpTools，把它与 actionTools 一同装配。原生调用走 roundMcp.prepare，二者底下共用 holdMcpTool。

**同一意图的差异或反证**　直接调用 AgentHost.start 的 reader 测试可显式选 mcp_tools。随包 Coding 实际交的是 mcp_sources，资源选择没有变成显式工具；工作流交接也不开放单独工具参数。未证同一授权、同一工具在这两个产品入口重复。

**归属建议**　优先以 Work 项目动作目录确定产品可见名称、所有者、权限与用途，SDK 唯一发出。显式挑选若有独立需求，转换为同一提供方内的选中集合，只投影一次。

**删除和保留**　本轮不删资源，也不据此删上游合同。仅当未来出现同一调用者同一引用重复投影，才在选取处以明确身份互斥。

**授权边界**　保留合同边界；撤出本轮实施序列

**验证条件**　按同一项目与工具版本，分别只配动作、只配原生、两者都配和只配资源。比对真实模型请求的工具目录、执行次数和接续轮，覆盖更换配置、撤回和已发未知。若同一主体不能同时到达，降为职责互补。

**序列位置**　无

- **项目动作**　`W:apps/local-host/src/agent-host-composition.ts:323 composeAgentHost` · `W:apps/local-host/src/agent-host-composition.ts:355 refreshExternalMcp ⊂ composeAgentHost` · `W:apps/local-host/src/agent-host-composition.ts:437 mcpChanged ⊂ registerAgentCompositionActions` · `W:horizontal/connectors/src/outbound-mcp-external.ts:146 registerMcpTool` · `W:horizontal/connectors/src/outbound-mcp-external.ts:165 registerMcpTool` · `W:horizontal/connectors/src/outbound-mcp-external.ts:184 bindActionHandler ⊂ options.set.ensure ⊂ registerMcpTool` · `W:horizontal/connectors/src/outbound-mcp-external.ts:326 externalCapabilityId` · `W:horizontal/connectors/src/outbound-mcp-external.ts:358 registerExternalServerTools` · `W:horizontal/connectors/src/outbound-mcp-external.ts:369 invoke ⊂ call ⊂ registerExternalServerTools` · `W:horizontal/connectors/src/outbound-mcp-external.ts:386 createExternalMcpDirectory` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:277 holdMcpTool` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:692 call ⊂ createPrologueMcpLibrary` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:697 holdTool ⊂ createPrologueMcpLibrary` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:713 callMcpTool` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:746 withDispatchGuard ⊂ callMcpTool` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:752 onDispatch ⊂ withDispatchGuard ⊂ callMcpTool` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:767 withDispatchGuard ⊂ callMcpTool` · `W:horizontal/agent-host/src/adapters/prologue-mcp.ts:769 withDispatchGuard ⊂ callMcpTool`
- **显式选择**　`W:packages/contracts/src/services/agent-host-capabilities.ts:226 模块级` · `W:packages/contracts/src/services/agent-host-capabilities.ts:254 模块级` · `W:packages/contracts/src/services/agent-host-capabilities.ts:255 模块级` · `W:packages/contracts/src/services/agent-host-capabilities.ts:503 模块级` · `W:packages/contracts/src/services/agent-host-capabilities.ts:506 模块级` · `W:horizontal/agent-host/src/capability-registration.ts:567 register ⊂ registerAgentHostCapabilities` · `W:horizontal/agent-host/src/capability-registration.ts:573 register ⊂ registerAgentHostCapabilities` · `W:horizontal/agent-host/src/capability-registration.ts:574 register ⊂ registerAgentHostCapabilities` · `W:horizontal/agent-host/src/index.ts:508 AgentHost.mcpLibrary` · `W:horizontal/agent-host/src/index.ts:510 AgentHost.mcpLibrary` · `W:horizontal/agent-host/src/index.ts:668 AgentHost.start` · `W:horizontal/agent-host/src/index.ts:707 AgentHost.frozenMcp ⊂ AgentHost.start` · `W:horizontal/agent-host/src/index.ts:773 AgentHost.start` · `W:horizontal/agent-host/src/run-start.ts:397 frozenMcp` · `W:horizontal/agent-host/src/run-start.ts:403 frozenMcp` · `W:horizontal/agent-host/src/run-start.ts:408 validated.map ⊂ frozenMcp` · `W:horizontal/agent-host/src/adapters/prologue-round-setup.ts:362 roundCharacter` · `W:horizontal/agent-host/src/adapters/prologue-round-setup.ts:369 roundCharacter` · `W:horizontal/agent-host/src/adapters/prologue-round-setup.ts:374 roundCharacter` · `W:horizontal/agent-host/src/adapters/prologue-run.ts:240 sdkStart` · `W:horizontal/agent-host/src/adapters/prologue-run.ts:378 startBoundRound` · `W:horizontal/agent-host/src/adapters/prologue-round-gateway.ts:190 handler ⊂ roundGateway` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:130 roundMcp` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:163 prepare ⊂ roundMcp` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:169 prepare ⊂ roundMcp` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:172 prepare ⊂ roundMcp`
- **独立对象**　`W:apps/local-host/src/project-host.ts:278 MolisWorkLocalHost.MolisWorkLocalHost` · `W:horizontal/connectors/src/outbound-mcp.ts:158 registerConnectorMcpEntry` · `W:horizontal/connectors/src/outbound-mcp.ts:163 registerConnectorMcpEntry` · `W:horizontal/connectors/src/outbound-mcp.ts:173 observeConnectorCall ⊂ call ⊂ registerConnectorMcpEntry` · `W:horizontal/connectors/src/mcp-transport.ts:626 withConnectorRequest ⊂ env.serialized ⊂ runMcpConnectionImpl` · `W:horizontal/connectors/src/mcp-transport.ts:695 callMcpConnectionTool ⊂ createConnectorMcpHost` · `W:apps/local-host/src/work-executor.ts:118 WorkExecutor.setup` · `W:plugins/native/coding/src/executor.ts:132 action ⊂ codingExecutor`
- **资源与工具选择**　`W:plugins/native/coding/src/route-entry.ts:155 mcpSources` · `W:plugins/native/coding/src/route-entry.ts:159 mcpSources` · `W:plugins/native/coding/src/start-round.ts:330 startRound` · `W:plugins/native/coding/src/start-round.ts:363 startRound` · `W:plugins/native/coding/src/start-round.ts:373 startRound` · `W:horizontal/agent-host/src/run-start.ts:410 frozenMcp` · `W:horizontal/agent-host/src/run-start.ts:414 frozenMcp` · `W:horizontal/agent-host/src/adapters/prologue-round-setup.ts:363 roundCharacter` · `W:horizontal/agent-host/src/adapters/prologue-round-setup.ts:365 roundCharacter` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:131 roundMcp` · `W:horizontal/agent-host/src/adapters/prologue-mcp-dispatch.ts:132 roundMcp`
- **产品实际入参**　`W:plugins/native/coding/src/route-entry.ts:155 mcpSources` · `W:plugins/native/coding/src/start-round.ts:330 startRound` · `W:plugins/native/coding/src/start-round.ts:373 startRound` · `W:horizontal/agent-host/src/index.ts:707 frozenMcp` · `W:horizontal/agent-host/src/index.ts:773 AgentHost.start` · `W:horizontal/agent-host/src/rounds/goes-on-like.ts:52 nextRound` · `W:tests/agent-capability-acceptance.test.ts:101 reader 显式传 mcp_tools`

## W01　委派写入的核对结论仍用时间判交付

**Work 内部 · P1 回传**　能力组 44　｜　静态 · 时间反例

**路径 A**　普通结果和问题以 receiptOf、questionReceipt、handouts.tell 确认，未读保留。

**路径 B**　DispatchReturns.material 的 news 判断 at > latest.started_at。writesOf 读取 review_id，但只传类型、结果与时间，toldOf 又移去时间。

**同一意图的差异或反证**　交付材料快照之后才有核对结论，时间等于父轮启动时刻。快照没带它，下轮比较又为假。结果正文有回执仍可能看不到后补的写入结论。

**归属建议**　Work 按原委派、review 及不可变的核对事实标识记已交付。复用现有回传存储及真实接纳点，核实同一 review 是否可多次核对。

**删除和保留**　删 news 及三处时间筛选，去掉仅用于比较的 at 传递。内部键不进入给模型的材料。保留未读、失权和未知。

**授权边界**　优先内部。需要改持久结构或合同即暂停

**验证条件**　同毫秒、先读后核对、先核对后迟读、一项无权、父轮启动失败与重启，检查已接纳的结论只出现一次且不触发重做。

**序列位置**　17

- **主交付路径**　`W:horizontal/agent-host/src/dispatch/parts.ts:56 receiptOf` · `W:horizontal/agent-host/src/dispatch/returns.ts:12 questionReceipt` · `W:horizontal/agent-host/src/dispatch/returns.ts:15 handedTo ⊂ told.flatMap` · `W:horizontal/agent-host/src/dispatch/returns.ts:72 DispatchReturns.readItself` · `W:horizontal/agent-host/src/dispatch/returns.ts:81 DispatchReturns.back` · `W:horizontal/agent-host/src/dispatch/returns.ts:87 DispatchReturns.back` · `W:horizontal/agent-host/src/dispatch/returns.ts:101 DispatchReturns.back` · `W:horizontal/agent-host/src/dispatch/returns.ts:102 DispatchReturns.back` · `W:horizontal/agent-host/src/dispatch/returns.ts:128 DispatchReturns.material` · `W:horizontal/agent-host/src/dispatch/returns.ts:153 DispatchReturns.material` · `W:horizontal/agent-host/src/dispatch/returns.ts:155 DispatchReturns.[...returned, ...helpers].map ⊂ DispatchReturns.material` · `W:horizontal/agent-host/src/adapters/prologue-session-index.ts:328 update ⊂ tell ⊂ createSessionIndexStore`
- **按时刻过滤**　`W:horizontal/agent-host/src/dispatch/returns.ts:137 DispatchReturns.news ⊂ DispatchReturns.material` · `W:horizontal/agent-host/src/dispatch/returns.ts:138 模块级` · `W:horizontal/agent-host/src/dispatch/returns.ts:139 DispatchReturns.material` · `W:horizontal/agent-host/src/dispatch/returns.ts:148 DispatchReturns.back.map ⊂ DispatchReturns.material` · `W:horizontal/agent-host/src/dispatch/part-writes.ts:23 writesOf` · `W:horizontal/agent-host/src/dispatch/part-writes.ts:31 writesOf` · `W:horizontal/agent-host/src/dispatch/part-writes.ts:35 writesOf` · `W:horizontal/agent-host/src/dispatch/part-writes.ts:44 toldOf ⊂ writes.map`
- **消费者**　`W:apps/local-host/src/assistant/assistant-round-materials.ts:237 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:239 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:691 startFreshAssistantRound` · `W:horizontal/agent-host/src/dispatch/plugin-scene.ts:143 PluginDispatches.round` · `W:horizontal/agent-host/src/dispatch/plugin-scene.ts:152 PluginDispatches.round` · `W:horizontal/agent-host/src/dispatch/plugin-scene.ts:157 PluginDispatches.roles ⊂ PluginDispatches.check ⊂ PluginDispatches.started`

## W02　运行等待用旧版本配新视图

**Work 内部 · P2 视图版本**　能力组 36　｜　实跑 · 纯函数；等待交错待证

**路径 A**　主运行 runViewVersion 只计问题数。waitForRunChange 先算版本，再补读详细视图，返回原版本。Coding 的 drawn 再次只计数量。

**路径 B**　子会话 waitForSubagentChange 先订阅、读当前历史、检查取消，再按返回视图定版。

**同一意图的差异或反证**　其余字段相同，p1 换 p2 或同一 pending_revision 从 1 到 2，运行版本实测不变。补读期间状态变化还可能返回不同版本快照。未证永久漏通知。

**归属建议**　主运行与补读共享能反映 pending_id 和 revision 的稳定标记，版本随返回视图计算。保留子会话独立的历史读取。

**删除和保留**　删补读成功时沿用旧标记和重复的数量判据。不把高频文本流改为每帧整对象散列，不为两个数据模型抽空壳。

**授权边界**　内部，若公开 version 有格式承诺另报

**验证条件**　实板换题同数量、原题新版本、补读时关页或取消，核对等待响应、下一次 since 和 Coding 页面更新。超时仍返回最新视图。

**序列位置**　19

- **主运行**　`W:horizontal/agent-host/src/run-wait.ts:9 runViewVersion` · `W:horizontal/agent-host/src/run-wait.ts:13 view.activity.map ⊂ runViewVersion` · `W:horizontal/agent-host/src/run-wait.ts:24 waitForRunChange` · `W:horizontal/agent-host/src/run-wait.ts:32 finish ⊂ waitForRunChange` · `W:horizontal/agent-host/src/run-wait.ts:34 finish` · `W:horizontal/agent-host/src/run-wait.ts:37 adapter.observe ⊂ waitForRunChange` · `W:horizontal/agent-host/src/capability-registration.ts:282 register ⊂ registerRunActions` · `W:horizontal/agent-host/src/capability-registration.ts:290 register ⊂ registerRunActions` · `W:plugins/native/coding/src/start-round.ts:61 followRound ⊂ follow` · `W:plugins/native/coding/src/start-round.ts:68 view.activity.map ⊂ followRound ⊂ follow`
- **子会话**　`W:horizontal/agent-host/src/run-wait.ts:44 waitForSubagentChange` · `W:horizontal/agent-host/src/run-wait.ts:48 port.subscribe ⊂ waitForSubagentChange` · `W:horizontal/agent-host/src/run-wait.ts:61 read ⊂ waitForSubagentChange` · `W:horizontal/agent-host/src/capability-registration.ts:226 register ⊂ registerSubagentActions` · `W:horizontal/agent-host/src/capability-registration.ts:233 register ⊂ registerSubagentActions` · `W:plugins/native/coding/src/routes.ts:227 a.route ⊂ subtaskConversationRoutes` · `W:plugins/native/coding/src/delegation.ts:233 followOne ⊂ codingSubtaskFollow`

## W03　不补跑以后仍保留两套错过记录消费

**Work 内部 · P2 半迁移**　能力组 93　｜　静态 · 生产者与导出

**路径 A**　项目索引 scheduledRunsOf 只累积 upcoming，missed 与 expired 恒空。

**路径 B**　runtimeOverview 继续合并这两组，Home 动作合同也允许返回。助理、Feed、日程都返回空，助理另发错过通知。

**同一意图的差异或反证**　过期任务不会进入可补跑列表，项目消费循环无数据可处理。仍可由公开提供方按现有合同提供字段，不能假定全系统永远为空。

**归属建议**　DueRegistry 和原拥有者决定到期，面板只展示真实能力。项目按当前决定列将来项，Home 合同和通知另保留。

**删除和保留**　若批准收窄项目导出，删项目空容器及三段消费循环。全局 decide、expired、通知和第三方合同暂不删。untilCancelled 待确认调用方再动。

**授权边界**　HomeScheduledRuns、scheduledRunsOf 已经导出

**验证条件**　项目错过不补跑，Home 可返回真实合同样本，页面有权过滤，手动决策和取消读取各验一次。

**序列位置**　22

- **项目投影与消费**　`W:apps/local-host/src/home-overview.ts:335 模块级` · `W:apps/local-host/src/home-overview.ts:340 homeScheduledRuns` · `W:apps/local-host/src/home-overview.ts:349 scheduledRunsOf` · `W:apps/local-host/src/home-overview.ts:352 scheduledRunsOf` · `W:apps/local-host/src/home-overview.ts:365 scheduledRunsOf` · `W:apps/local-host/src/runtime-overview-http.ts:28 runtimeOverviewPorts` · `W:apps/local-host/src/runtime-overview-http.ts:31 projectRuns ⊂ runtimeOverviewPorts` · `W:apps/local-host/src/runtime-overview-http.ts:89 handleRuntimeOverviewHttp` · `W:apps/local-host/src/runtime-overview.ts:65 runOf` · `W:apps/local-host/src/runtime-overview.ts:76 rowsOf` · `W:apps/local-host/src/runtime-overview.ts:98 untilCancelled` · `W:apps/local-host/src/runtime-overview.ts:108 runtimeOverview` · `W:apps/local-host/src/runtime-overview.ts:122 runtimeOverview` · `W:apps/local-host/src/runtime-overview.ts:128 views.map ⊂ ports.within ⊂ runtimeOverview` · `W:apps/local-host/src/runtime-overview.ts:140 runtimeOverview` · `W:apps/local-host/src/runtime-overview.ts:143 runtimeOverview` · `W:apps/local-host/src/index.ts:389 模块级`
- **既有生产者**　`W:apps/local-host/src/assistant/assistant-line-actions.ts:454 模块级` · `W:apps/local-host/src/assistant/assistant-line-actions.ts:477 bindActionHandler ⊂ registerAssistantRuleActions` · `W:apps/local-host/src/assistant/assistant-line-actions.ts:478 bindActionHandler ⊂ registerAssistantRuleActions` · `W:apps/local-host/src/assistant/assistant-followups.ts:211 模块级` · `W:apps/local-host/src/assistant/assistant-followups.ts:303 AssistantFollowUps.runsOverview` · `W:apps/local-host/src/assistant/assistant-followups.ts:308 AssistantFollowUps.decideMissed` · `W:apps/local-host/src/assistant/assistant-followups.ts:315 followUpRuns` · `W:apps/local-host/src/assistant/assistant-followups.ts:327 followUpRuns` · `W:plugins/native/feed/src/platform-actions.ts:139 模块级` · `W:plugins/native/feed/src/platform-actions.ts:142 feedRunsOverview` · `W:plugins/native/feed/src/platform-actions.ts:151 feedRunsOverview` · `W:plugins/native/schedule/src/runs-overview.ts:25 bindActionHandler ⊂ createScheduleRunsHandlers` · `W:packages/contracts/src/platform/work-schedule-types.ts:348 模块级` · `W:packages/contracts/src/platform/work-schedule-types.ts:378 defineRunsOverviewAction` · `W:horizontal/mainline/src/index.ts:31 isRunsSource` · `W:horizontal/mainline/src/index.ts:157 untilCancelled`

## W04　同步冲突翻页按两种快照失效

**Work 内部 · P2 游标**　能力组 104　｜　实跑 · 文件副本与两种分页原语

**路径 A**　readOwnerConflictPage 走 readReplicaConflictPage，文档索引含所有者、可见性和行内容，变化会回首页。

**路径 B**　回退 conflictPage 全量重排，仅看 key 和 waiting。SDK 与 journal 各自复制相同排序，窗口上限有 100 与 101 前瞻两种表达。

**同一意图的差异或反证**　实盘 101 行，正常翻页都到 k100。只改变可见性版本，索引重回 k000，数组仍到 k100。是同一输入的算法对照，同一真实 owner 没有被证明线上切路。

**归属建议**　sync-journal 统一分页、重启、排序和前瞻。各 owner 负责当前可见窗口与有效快照。先定义版本变化但可见集未变时的产品要求。

**删除和保留**　去 progress.conflictPage 的平行算法，复用窗口读取和无索引的可见行路径。保留分区授权、SQLite 有界查询、编码差异与快照复验。

**授权边界**　内部算法可整理，失效语义与导出要确认

**验证条件**　测试 0、100、101 行，变换 waiting、同键不同原因、只换可见版本、稀有 Unicode、单分区与跨分区。读取不得推进复制游标。

**序列位置**　21

- **入口和数组**　`W:modules/sync-replication/src/index.ts:348 PersonalSync.r.withReplica ⊂ PersonalSync.registrations.map ⊂ PersonalSync.status` · `W:modules/sync-replication/src/index.ts:349 PersonalSync.registrations.map ⊂ PersonalSync.status` · `W:modules/sync-replication/src/index.ts:414 PersonalSync.listConflicts` · `W:modules/sync-replication/src/partitioned-replica.ts:9 readOwnerConflictPage` · `W:modules/sync-replication/src/partitioned-replica.ts:55 options.withPartition ⊂ readPartitionedConflictPage.set ⊂ partitionedReplica` · `W:modules/sync-replication/src/progress.ts:10 conflictPage` · `W:modules/sync-replication/src/progress.ts:11 [...conflicts].sort ⊂ conflictPage` · `W:modules/sync-replication/src/progress.ts:14 ordered.map ⊂ conflictPage` · `W:modules/sync-replication/src/progress.ts:16 ordered.filter ⊂ conflictPage` · `W:modules/sync-replication/src/progress.ts:18 conflictPage`
- **日志与索引**　`W:packages/sync-journal/src/replica-conflict-page.ts:22 模块级` · `W:packages/sync-journal/src/replica-conflict-page.ts:29 readReplicaConflictPage` · `W:packages/sync-journal/src/replica-conflict-page.ts:41 compare` · `W:packages/sync-journal/src/replica-conflict-page.ts:51 mergeWindow` · `W:packages/sync-journal/src/replica-conflict-page.ts:61 visibleWindow` · `W:packages/sync-journal/src/replica-conflict-page.ts:71 registerPartitionConflictPages` · `W:packages/sync-journal/src/replica-conflict-page.ts:85 options.withPartition ⊂ readers.set ⊂ registerPartitionConflictPages` · `W:packages/sync-journal/src/replica-conflict-page.ts:142 registerReplicaConflictPage ⊂ registerProtectedConflictPages` · `W:packages/sync-journal/src/replica-conflict-page.ts:181 readWindowRows` · `W:packages/sync-journal/src/replica-conflict-page.ts:195 registerReplicaConflictPage` · `W:packages/sync-journal/src/replica.ts:736 createSqliteReplica` · `W:packages/sync-journal/src/replica.ts:741 createSqliteReplica` · `W:packages/plugin-sdk/src/sync-document.ts:186 compare` · `W:packages/plugin-sdk/src/sync-document.ts:191 createSyncConflictIndex` · `W:packages/plugin-sdk/src/sync-document.ts:199 createSyncConflictIndex` · `W:packages/plugin-sdk/src/sync-document.ts:201 createSyncConflictIndex` · `W:packages/plugin-sdk/src/sync-document.ts:215 createSyncConflictIndex` · `W:packages/plugin-sdk/src/sync-document.ts:285 documentReplica` · `W:packages/plugin-sdk/src/sync-document.ts:295 documentReplica`
- **实际消费**　`W:apps/local-host/src/declared-plugin-sync.ts:203 use ⊂ createSyncConflictIndex` · `W:apps/local-host/src/declared-plugin-sync.ts:345 createSyncConflictIndex ⊂ passivePartitionSync` · `W:apps/local-host/src/sync-owner-connections.ts:98 pagedPartitionedReplica` · `W:apps/local-host/src/sync-owner-connections.ts:122 versionedSyncRegistration` · `W:apps/local-host/src/plugin-sync-database.ts:557 createSyncConflictIndex ⊂ adapter ⊂ pluginSyncLibrary`

## W05　同一已取消动作得到两种错误

**Work 内部 · P2 入口顺序**　能力组 21 102　｜　实跑 · 真 ActionService 空目录

**路径 A**　invokeAction 在 admit 和查找前 throwIfAborted。

**路径 B**　invokeActionSync 先走 admitSync、actionDefinition，已注册处理器还有自己的取消检查。

**同一意图的差异或反证**　空注册表、同一已取消调用和不存在的目标，invoke 返回 AbortError，invokeSync 返回 actions.missing。未执行处理器，未证明取消后写入。

**归属建议**　动作内核统一在可报告的准入起点检查取消。同步仍只服务允许的事务调用，不能等待异步准入。

**删除和保留**　把共同的先后顺序放在现有准入位置。保留 settleCallSync、同步拒绝、beforeEffect、撤权与提供方重载检查，不做异步化。

**授权边界**　取消和查找错误优先级待确认

**验证条件**　同一入口组合已取消与缺失、可用、不可用目标，核对错误、记账一次、处理器调用数和零业务写。真实事务插件补验。

**序列位置**　20

- **异步与同步**　`W:packages/kernel/src/action-service.ts:135 ActionService.invoke` · `W:packages/kernel/src/action-service.ts:140 ActionService.invokeSync` · `W:packages/kernel/src/action-service-execution.ts:141 invokeAction` · `W:packages/kernel/src/action-service-execution.ts:151 settleCall ⊂ invokeAction` · `W:packages/kernel/src/action-service-execution.ts:153 settleCall ⊂ invokeAction` · `W:packages/kernel/src/action-service-execution.ts:163 state.registry.invoke ⊂ outsideDirectoryPass ⊂ settleCall` · `W:packages/kernel/src/action-service-execution.ts:171 invokeActionSync` · `W:packages/kernel/src/action-service-execution.ts:179 settleCallSync ⊂ invokeActionSync` · `W:packages/kernel/src/action-service-execution.ts:180 settleCallSync ⊂ invokeActionSync` · `W:packages/kernel/src/action-service-execution.ts:181 settleCallSync ⊂ invokeActionSync` · `W:packages/kernel/src/action-service-execution.ts:187 settleCallSync ⊂ invokeActionSync` · `W:packages/kernel/src/action-settlement.ts:199 settleCall` · `W:packages/kernel/src/action-settlement.ts:213 settleCallSync` · `W:packages/kernel/src/action-execution-context.ts:348 registerActionExecution` · `W:packages/kernel/src/action-execution-context.ts:378 assertCurrent ⊂ outsideDirectoryPass ⊂ registerActionExecution`
- **本地入口**　`W:apps/local-host/src/local-host.ts:65 LocalHost.admitSync` · `W:apps/local-host/src/local-host-calls.ts:54 admitSyncCall` · `W:apps/local-host/src/local-host-calls.ts:73 createSyncActionClient` · `W:apps/local-host/src/local-host-calls.ts:82 invokeSync ⊂ createSyncActionClient` · `W:apps/local-host/src/plugin-callers.ts:117 verifiedCaller`

## W06　中断写入按能力和时间推测是否发出

**Work 内部 · P1 结果可信度**　能力组 111　｜　条件实测 · 合成 unknown 输入，真实待审批停止未出现错判

**路径 A**　settleSteps 用 run_id 和 call_id 对照真实步骤，trackUnsettled 可带 step，保留未知结果。

**路径 B**　noteDispatched 只存每项工作的最近 200 条 capability_id 与时间，settleUnsent 用同能力且时间不早于起点推断。标记还早于账户解析和真正 invoke。

**同一意图的差异或反证**　固定同一条合成的 unknown 记录。真实第二轮调用前判 interrupted，之后变 unknown，换工作或追加 200 个其他标记后又是 interrupted。实际第一轮在审批时停止，旧记录前后均为 not-authorized。未证该输入在真实取消时自然出现。

**归属建议**　Work 对同一 run、call 使用原派发和效果回执，先区分未发、已发、无法确认，再呈现。缺证据保持未知。

**删除和保留**　删除进程时间下限、滑动数组和基于能力的 some 判断，清理仅为它传递的 dispatched 回调。保留真实未决调用的后续结算。

**授权边界**　优先内部，缺底层身份则申请窄合同

**验证条件**　实 Host 两次同能力、不同提供方、晚读、超过 200 条、重启和取消。先核对 SDK 效果事实再核对页面，绝不自动重发。

**序列位置**　16

- **按能力猜测**　`W:apps/local-host/src/assistant/assistant-http.ts:246 assistantRoundActions ⊂ authority` · `W:apps/local-host/src/assistant/assistant-http.ts:247 assistantRoundActions ⊂ authority` · `W:apps/local-host/src/assistant/assistant-round-actions.ts:408 invokeRoundAction` · `W:apps/local-host/src/assistant/assistant-round-actions.ts:446 invokeRoundAction` · `W:apps/local-host/src/assistant/assistant-round-actions.ts:452 accountChoice ⊂ invokeRoundAction` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:418 模块级` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:420 模块级` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:422 AssistantDispatch.noteDispatched` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:425 AssistantDispatch.noteDispatched` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:428 AssistantDispatch.settleUnsent` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:435 AssistantDispatch.sent.some ⊂ AssistantDispatch.round.activity.map ⊂ AssistantDispatch.rounds.map`
- **按调用标识与呈现**　`W:apps/local-host/src/assistant/assistant-dispatch.ts:441 AssistantDispatch.settleSteps` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:444 AssistantDispatch.kept.find ⊂ AssistantDispatch.settleSteps` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:449 AssistantDispatch.settleSteps` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:457 AssistantDispatch.trackUnsettled` · `W:apps/local-host/src/assistant/assistant-present.ts:267 doubtfulStep` · `W:apps/local-host/src/assistant/assistant-present.ts:272 presentActivity` · `W:apps/local-host/src/assistant/assistant-present.ts:283 activity.flatMap ⊂ presentActivity` · `W:apps/local-host/src/assistant/assistant-present.ts:297 activity.flatMap ⊂ presentActivity` · `W:apps/local-host/src/assistant/assistant-service.ts:172 AssistantService.rounds` · `W:apps/local-host/src/assistant/assistant-service.ts:312 AssistantService.checkSteps` · `W:apps/local-host/src/assistant/assistant-work-reads.ts:773 readWorkView` · `W:horizontal/agent-host/src/adapters/prologue-unknown-writes.ts:79 settleOnBoard` · `W:horizontal/agent-host/src/adapters/prologue-unknown-writes.ts:95 settledOnBoard`
- **停止后输入归属**　`W:apps/local-host/src/assistant/assistant-http.ts:483 assistantPanelActions` · `W:apps/local-host/src/assistant/assistant-service.ts:628 executeAssistantSend` · `W:apps/local-host/src/assistant/assistant-service.ts:629 executeAssistantSend` · `W:horizontal/agent-host/src/delegations.ts:566 WorkDelegationStore.#open`
- **原夹具边界**　`W:tests/assistant-business-gateway.test.ts:1128 stopped round test` · `W:tests/assistant-business-gateway.test.ts:1137 stopped round test` · `W:tests/assistant-business-gateway.test.ts:1142 stopped round test`

## W07　卡片与收回任务没有和其他材料同样的交付依据

**Work 内部 · P1 一次性材料**　能力组 112　｜　静态 · 时间反例

**路径 A**　撤销按 undo_id、未决变更按 change_id、作业按节点 ID 记录实际交付。

**路径 B**　roundMaterials 对已处理卡片用 updated_at、收回任务用 taken_back_at，均比较上一轮 started_at，却标记 told_once。

**同一意图的差异或反证**　材料读取后卡片才落定，下一轮的时间界限已越过事件。也可能一条结果包含在启动材料里，但更新时刻晚于起点，下轮重复带入。

**归属建议**　Work 的材料编排统一以已接纳轮次中的稳定事件键判定。卡片多次合法变化应区分不同结果。

**删除和保留**　删两项 since 过滤，沿用 markTold 或轮次自带的回执，不建旁表。保留事件时刻用于人可读的时间显示和历史查询。

**授权边界**　事件语义与持久字段待核

**验证条件**　卡片完成、撤回、收回任务同毫秒，启动失败再发、并发接管和重启。每个可见结果仅交一次。

**序列位置**　18

- **一次性材料**　`W:apps/local-host/src/assistant/assistant-round-materials.ts:171 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:213 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:215 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:216 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:220 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:227 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:234 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:239 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:257 AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-round-materials.ts:262 AssistantRoundMaterials.settled.map ⊂ AssistantRoundMaterials.roundMaterials` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:687 startFreshAssistantRound` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:688 startFreshAssistantRound` · `W:apps/local-host/src/assistant/assistant-store.ts:126 模块级` · `W:apps/local-host/src/assistant/assistant-store.ts:345 AssistantStoreEntries.markTold` · `W:apps/local-host/src/assistant/assistant-jobs.ts:199 AssistantJobs.material` · `W:apps/local-host/src/assistant/assistant-jobs.ts:203 AssistantJobs.steps.filter ⊂ AssistantJobs.material`

## W08　TaskNode 的三种结束状态在 Work 也抄了五处

**Work 内部及跨仓 · P2 同义规则**　能力组 113　｜　静态 · 现值相同

**路径 A**　Work conversation-board 已有 ENDED_CELL。SDK 内部 taskboard-contract.isTerminal 是源。

**路径 B**　dispatch/parts、work-graphs、confirmed-plan、adapters/prologue 另列相同三值，SDK 当前顶层未提供同义节点谓词。

**同一意图的差异或反证**　succeeded、failed、cancelled 在五处现值一致。不能为消除副本误把另含 needs-reconciliation 的 OVER 合入，否则待核对工作会被当作正常结束。

**归属建议**　优先同仓复用一个无循环依赖的内部节点判断，若批准 SDK 公共能力，随 P02 落地后从上游直接消费。

**删除和保留**　内部方案删四处平行集合，公开方案再移除 Work 最后一份。保留操作资格与未知结果条件。

**授权边界**　内部可做，一次消除双仓副本要公开出口与换包

**验证条件**　实板对照计划、会话、派发、任务概览各入口。确认待核对阻断可执行性但仍可见。

**序列位置**　08、15

- **Work 三态判断**　`W:horizontal/agent-host/src/dispatch/parts.ts:19 模块级` · `W:horizontal/agent-host/src/dispatch/parts.ts:29 openSteps ⊂ steps.filter` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:122 模块级` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:165 unfinished` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:190 lookedAt ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:320 runtime.boards.subscribe ⊂ createWorkWaits` · `W:horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:62 模块级` · `W:horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:201 claimOf` · `W:horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:258 nodes.filter ⊂ summary` · `W:horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:494 recordFact ⊂ run ⊂ progressTool` · `W:horizontal/agent-host/src/adapters/prologue-conversation-board.ts:30 模块级` · `W:horizontal/agent-host/src/adapters/prologue-conversation-board.ts:169 unfinished ⊂ board.nodes.some ⊂ createConversationBoards` · `W:horizontal/agent-host/src/adapters/prologue-conversation-board.ts:203 settleCell ⊂ createConversationBoards` · `W:horizontal/agent-host/src/adapters/prologue-conversation-board.ts:238 sync ⊂ createConversationBoards` · `W:horizontal/agent-host/src/adapters/prologue.ts:64 board.nodes.filter ⊂ readOpenStepCounts`
- **保留更宽的业务状态**　`W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:27 模块级` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:71 view ⊂ createWorkJobs` · `W:horizontal/agent-host/src/adapters/prologue-work-graphs.ts:958 waitsForOthers ⊂ roundsTogether` · `W:packages/contracts/src/services/agent-host-runtime.ts:280 isTerminalAgentPhase` · `W:packages/contracts/src/services/agent-host-runtime.ts:298 isTerminalOrReconcilingAgentPhase` · `W:packages/contracts/src/services/agent-host-runtime.ts:309 agentRoundOver`

## W09　一次性推理把图片格式表再写了一次

**Work 内部 · P2 同义规则**　能力组 53　｜　静态 · 现值相同

**路径 A**　会话图片走 createPrologueImageIntake，按材料合同 CONVERSATION_ATTACHMENT_IMAGE_TYPES 校验。材料目录也从这张表生成。

**路径 B**　单次推理 withInferenceImages 在 batch.add 后另写相同四项字面量。SDK intake 已识别实际媒体类型。

**同一意图的差异或反证**　同一 PNG 目前都能进入。只在材料合同调整允许列表，推理仍按旧四项。未证当前格式拒绝不同。

**归属建议**　如果两处承诺都是 Work 可输入图片格式，直接复用现有只读常量。SDK 始终负责识别真实类型、限制容量和发布。

**删除和保留**　只删字面量列表。一个是每张私有暂存，另一个是调用方只读目录按根分组，禁止把目录授权、清理或错误语义合进通用包装。

**授权边界**　内部等价条件下可做，若产品有意将二者分开则保留

**验证条件**　两入口逐格式读真实文件。覆盖伪扩展名、第二张失败、部分已发布后取消、引用撤销和临时文件清理。

**序列位置**　23

- **材料合同和会话**　`W:packages/contracts/src/services/conversation-attachments.ts:29 模块级` · `W:packages/contracts/src/services/materials.ts:11 模块级` · `W:packages/contracts/src/services/materials.ts:283 模块级` · `W:packages/contracts/src/services/materials.ts:295 模块级` · `W:horizontal/agent-host/src/adapters/prologue-images.ts:17 createPrologueImageIntake` · `W:horizontal/agent-host/src/adapters/prologue-images.ts:50 intake ⊂ createPrologueImageIntake` · `W:horizontal/agent-host/src/adapters/prologue-images.ts:52 intake ⊂ createPrologueImageIntake` · `W:horizontal/agent-host/src/adapters/prologue-images.ts:55 intake ⊂ createPrologueImageIntake` · `W:horizontal/agent-host/src/adapters/prologue-images.ts:58 release ⊂ createPrologueImageIntake`
- **一次性推理**　`W:horizontal/agent-host/src/adapters/prologue-inference.ts:78 withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:91 withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:96 withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:97 withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:103 withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:115 batch.items.map ⊂ batches.map ⊂ withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:116 batches.map ⊂ withInferenceImages` · `W:horizontal/agent-host/src/adapters/prologue-inference.ts:295 withInferenceImages ⊂ run ⊂ bounded` · `P:packages/sdk/src/resource/core/intake.ts:69 beginIntake` · `P:packages/sdk/src/resource/core/intake.ts:154 add ⊂ beginIntake`

## W10　插件轮和创作台重复构造子任务预约

**Work 内部 · P2 同义规则**　能力组 38　｜　静态 · 现值相同

**路径 A**　普通插件在 startAuthority 内把 subject、session、grant.version 构成预约，再取本人的 dispatchSlots 并复核调用方和授权。

**路径 B**　创作台 rounds 又按同样顺序构造并复核。助理 helperSlot 用另一种父工作标识，会检查收回、暂停和会话归属。

**同一意图的差异或反证**　同一安装主体、子会话与授权版本进入两条插件路径时，今天预约一致。若只改一处编码，重启后可能认不回同一次占位。不存在这两条路径各自维护一套人数的证据。

**归属建议**　在本仓负责装配 sessionInstallation 的内部模块共用插件预约构造。保留每个发起者自己的存活检查，继续交给同一 DispatchSlots。

**删除和保留**　删除重复的键生成与相同的 grant.assertCurrent 组合。若只能靠增加跨包转发才能省下两行，限于 local-host 内部共享。保留助理父工作身份、Home 限额、根占用与恢复复核。

**授权边界**　内部等价，不改预约格式

**验证条件**　同一授权与换授权各重启一次，跨项目设一位与零位，混合角色、Coding 和 Studio，断言同一占位不会开启两个孩子，取消后按实际归还推进。

**序列位置**　24

- **普通插件与创作台**　`W:apps/local-host/src/agent-host-composition.ts:728 childSlot ⊂ startAuthority` · `W:apps/local-host/src/agent-host-composition.ts:729 childSlot ⊂ startAuthority` · `W:apps/local-host/src/agent-host-composition.ts:730 childSlot ⊂ startAuthority` · `W:apps/local-host/src/agent-host-composition.ts:732 childSlot ⊂ startAuthority` · `W:apps/local-host/src/plugin-studio/rounds.ts:284 PluginStudioRounds.childSlot ⊂ PluginStudioRounds.#authority` · `W:apps/local-host/src/plugin-studio/rounds.ts:285 PluginStudioRounds.childSlot ⊂ PluginStudioRounds.#authority` · `W:apps/local-host/src/plugin-studio/rounds.ts:286 PluginStudioRounds.childSlot ⊂ PluginStudioRounds.#authority` · `W:apps/local-host/src/system-agent-service.ts:216 slots ⊂ limits ⊂ localHost.ensureAgentService` · `W:apps/local-host/src/assistant/assistant-store.ts:377 AssistantStore.dispatchSlots` · `W:apps/local-host/src/assistant/assistant-store.ts:378 AssistantStore.limit ⊂ AssistantStore.dispatchSlots`
- **助理与恢复**　`W:apps/local-host/src/assistant/assistant-delegation.ts:72 assistantScene` · `W:apps/local-host/src/assistant/assistant-dispatch.ts:316 AssistantDispatch.childSlot ⊂ AssistantDispatch.startAuthority ⊂ AssistantDispatch.dispatch` · `W:apps/local-host/src/assistant/assistant-work-subtasks.ts:639 AssistantSdkSubtasks.this.delegations.dispatches.helperSlot ⊂ AssistantSdkSubtasks.resume` · `W:apps/local-host/src/assistant/assistant-work-subtasks.ts:790 AssistantSdkSubtasks.childSlot ⊂ AssistantSdkSubtasks.this.delegations.dispatches.helperSlot ⊂ AssistantSdkSubtasks.this.withSubtaskInput` · `W:horizontal/agent-host/src/dispatch/dispatch.ts:98 Dispatches.helperSlot` · `W:horizontal/agent-host/src/dispatch/dispatch.ts:99 Dispatches.helperSlot` · `W:horizontal/agent-host/src/dispatch/dispatch.ts:100 Dispatches.this.scene.slots.slot ⊂ Dispatches.helperSlot` · `W:apps/local-host/src/plugin-subagent-recovery.ts:28 assertActive ⊂ bindPluginDispatches` · `W:apps/local-host/src/plugin-subagent-recovery.ts:77 started.then ⊂ recoverPluginSubagents` · `W:apps/local-host/src/plugin-subagent-recovery.ts:96 resume ⊂ started.then ⊂ recoverPluginSubagents` · `W:apps/local-host/src/plugin-subagent-recovery.ts:106 childSlot ⊂ resume` · `W:horizontal/agent-host/src/dispatch/slots.ts:37 DispatchSlots.reserve` · `W:horizontal/agent-host/src/dispatch/slots.ts:95 DispatchSlots.slot`
- **SDK 准入与根占用**　`W:horizontal/agent-host/src/adapters/prologue-round-children.ts:149 watchChild` · `W:horizontal/agent-host/src/adapters/prologue-round-children.ts:161 watchChild` · `W:horizontal/agent-host/src/adapters/prologue-round-children.ts:162 watchChild` · `W:horizontal/agent-host/src/adapters/prologue-subagent-continuation.ts:364 continueSubagentAttempt` · `W:horizontal/agent-host/src/adapters/prologue-subagent-continuation.ts:469 resumeQueued ⊂ nodeSubagentsPort` · `P:packages/sdk/src/composition/core/agent-run-admission.ts:102 admitAgentStart` · `P:packages/sdk/src/composition/core/agent-run-collaborators.ts:362 wireRunCollaborators` · `P:packages/sdk/src/composition/core/agent-run-collaborators.ts:367 wireRunCollaborators` · `P:packages/sdk/src/orchestration/core/subagent.ts:171 assertCanDispatch ⊂ createSubagentTracker` · `P:packages/sdk/src/orchestration/core/subagent.ts:702 occupyRoot ⊂ createSubagentRegistry`

## W11　交给同一插件后，空会话复用和认回已开轮有两套判据

**Work 内部 · P2 接受工作与重试归属**　能力组 118　｜　静态对照，独立行为用例，两路未共用请求

**路径 A**　Workflows → agents.start → AgentWorks.#withPlugin。以插件、项目和请求认领，再看原地点、角色、目录及任务指纹。原会话若已被本人使用或归档，不按空会话重用。丢失答复时检查第一轮是否由 Host 发起。

**路径 B**　Git → executors.handed.run → WorkExecutor。按交出插件、项目和请求认领，仍能读取同一承接插件的原会话就可沿用。丢答时取调用前不存在的最后一轮。

**同一意图的差异或反证**　同一承接插件第一次开轮被拒，刚打开的会话被本人使用，此后原请求重试。在没有其他限制先拦下时，AgentWorks 排除已被本人使用的会话，交修入口依然会尝试沿用可读会话。两个 API 的请求空间不同，没有证实同一业务单双发。

**归属建议**　由 Work 管理接活身份。建议复用 AgentWorks 的原始意图和所属轮校验，接收方共用一次开轮认领。Git 特有的分支、文件归属、无人值守清单、撤权监视和本人 Stop 继续由本域处理。

**删除和保留**　先确定本人已接管时的语义。统一后再删除重复的 opening、#starting、已受理回包丢失的差集猜测与重复记账。禁止合并不同授权、跨插件回执和对外视图。

**授权边界**　须确认产品取舍、持久化方案与合同影响

**验证条件**　真实插件拒绝后本人先用／归档，双击、同请求异载荷、受理丢回复、跨重启再试，断言原轮归属与后台撤权。现有用例验证各自规则，不把组合反例写成已实测。

**序列位置**　25

- **工作流发起**　`W:plugins/native/workflows/src/execute.ts:277 work` · `W:plugins/native/workflows/src/execute.ts:282 reach.hand` · `W:plugins/native/workflows/src/plugin.ts:60 agents.start` · `W:apps/local-host/src/plugin-agent-service.ts:71 start` · `W:apps/local-host/src/agent-works.ts:112 AgentWorks.start` · `W:apps/local-host/src/agent-works.ts:120 AgentWorks.start` · `W:apps/local-host/src/agent-works.ts:127 AgentWorks.start` · `W:apps/local-host/src/agent-works.ts:130 AgentWorks.start` · `W:apps/local-host/src/agent-works.ts:172 #withPlugin / permitWork` · `W:apps/local-host/src/agent-works.ts:178 #withPlugin / sameAs` · `W:apps/local-host/src/agent-works.ts:183 #withPlugin` · `W:apps/local-host/src/agent-works.ts:201 #accepted` · `W:apps/local-host/src/agent-works.ts:212 #firstRound` · `W:apps/local-host/src/agent-works.ts:217 #unused` · `W:apps/local-host/src/agent-works.ts:222 #assertNotTheirs` · `W:apps/local-host/src/agent-works.ts:227 read` · `W:apps/local-host/src/agent-works.ts:248 stop` · `W:apps/local-host/src/agent-works.ts:283 goOn` · `W:apps/local-host/src/agent-works.ts:422 #follow` · `W:apps/local-host/src/agent-works.ts:466 askedAs` · `W:apps/local-host/src/agent-works.ts:468 sameAs` · `W:apps/local-host/src/agent-works-store.ts:45 settleAgentWork`
- **Git 交修**　`W:plugins/native/git/src/pull-fixes.ts:61 takers` · `W:plugins/native/git/src/pull-fixes.ts:124 workOf` · `W:plugins/native/git/src/pull-fixes.ts:212 start` · `W:plugins/native/git/src/pull-fixes.ts:225 stop` · `W:apps/local-host/src/assistant/executor-handed.ts:109 run` · `W:apps/local-host/src/assistant/executor-handed.ts:110 run / request` · `W:apps/local-host/src/assistant/executor-handed.ts:117 run / #find` · `W:apps/local-host/src/assistant/executor-handed.ts:119 WorkExecutor.bind` · `W:apps/local-host/src/assistant/executor-handed.ts:123 run / left` · `W:apps/local-host/src/assistant/executor-handed.ts:125 run / #keep` · `W:apps/local-host/src/assistant/executor-handed.ts:127 executor.start` · `W:apps/local-host/src/assistant/executor-handed.ts:128 #begun` · `W:apps/local-host/src/assistant/executor-handed.ts:143 #begun` · `W:apps/local-host/src/assistant/executor-handed.ts:144 #begun` · `W:apps/local-host/src/assistant/executor-handed.ts:150 #watch` · `W:apps/local-host/src/assistant/executor-handed.ts:181 read` · `W:apps/local-host/src/assistant/executor-handed.ts:192 stop` · `W:apps/local-host/src/assistant/executor-handed.ts:289 executorHandedRegistration` · `W:apps/local-host/src/assistant/executor-handed.ts:321 goOnHanded` · `W:apps/local-host/src/assistant/executor-handed.ts:333 onwardHanded`
