# Agent Host

## Memory 管理分页

`AgentMemoryCapability.page` 直接委托当前 SDK 的 `MemoryStore.page`；沿原可信 caller 和执行控制，只转换 `scan_limit` 与字段命名，不先 list、不推算总数、不自行解释游标。SDK 的原条目版本与穷尽/停止事实保持原样；整页只经一次记忆授权（每个操作问一次），授权的复核在返回前由 SDK 同步再问。没有集合读取优化或新缓存接口。条件改类继续复用现 `setMeta/update`，不建立第二写入口。专项见 `tests/memory-authorize-per-operation.test.ts` 与 `tests/memory-classification-edit.test.ts`。

## Memory 维护命令边界

依 spec §9.4，Memory Capability 的 `previewMutation` 只将带原版本与原操作号的 update/pause/disable/resume/remove 真实命令交同一 SDK management.preview，不写条目，不替代执行时的当前授权。`tombstone` 委托 SDK 逻辑 remove，返回实际条目版本与原操作重放结果；现 `remove` 仍委托物理 purge。两口沿原 caller/ExecutionControl，不增加第二写主人、查询授权或恢复账。App 的维护补账只接受实际 SDK 提交确认；缺失、同文或版本加一不能作为成功证明。验证使用公开 Adapter 与真实隔离 Node 存储，覆盖取消/撤权、原操作重放和后继版本冲突。

Agent Runtime 的注册、能力矩阵、启动授权，以及宿主拥有的副作用 Review 队列。

Surface 每轮创建新的 SDK target，`HostSurfaceContext` 固定原轮检查与驱动租约身份。临时拒绝不释放独占浏览器；接受停止或实际终态才永久释放。SDK `detach` 清掉活 target/observation/plan，原 effect/pending 仍由 SDK 保存与结算。审批卡展示完整输入和原目标；原权限丢失、目标/焦点/正文不可读只保留可拒绝的摘要，不能批准或记住本轮许可。关闭时 Surface 失败仍执行原关闭链，依赖 SDK 的 owner 失败则保留 Runtime；已确认在关库后抛出的原 Surface 错误不能被一次空 shutdown 冲掉。工程拒绝证据见 [S-surface-round](../../docs/system/security-invariants/S-surface-round.md)；实际 CDP、桌面 helper 和最终用户操作仍须另验。

Node 适配器类型与运行时都要求明确的绝对 `storageRoot`；缺失、空值、相对路径以 `agent.storage_root_invalid` 在 SDK 与磁盘初始化前拒绝，不回退到 cwd 或用户默认目录。适配器通过 storage 的同一 SQLite 独占端口取得所有权，或借用本 Home Host 已持有的 opaque owner；没有另一套锁、同 PID 放行或可复制的 proof。获取或第二借用失败报告 `agent.storage_busy`，不读取恢复记录。只有实际 SDK 关闭成功才归还借用；失败关闭保留所有权，下一次明确 close 可以重试。初始化失败先清理已创建的 Runtime 资源再归还自己的部分，父 Host 继续持锁。跨进程入口转发给常驻 Host，不能用多个 Runtime 直接共享目录。回归：`tests/security-invariants-home-storage-sdk.test.ts`、`tests/security-invariants-home-storage-host.test.ts`。

`createPrologueNodeAdapter(options)` 返回可等待的初始化句柄，`await` 仍取得原 adapter；从创建时保留该句柄，其 `close()` 即使初始化拒绝也可继续清理。初始化失败后的清理再次失败会继续占锁，显式重试只处理未完成项，全部成功才归还 borrow/独立 owner。成功 adapter 的 `close()` 复用同一入口；同次并发共享结果，失败后可以明确重试。Local Host composition 在初始化前保存句柄，dispose 总能关闭它；失败后的显式 ready 先完成旧实例清理，再创建新实例，关闭中的实例不登记为可用。回归：`tests/security-invariants-agent-initialization-cleanup.test.ts`。

包名：`@molis-ai/molis-work-service-agent-host`。工作区内部包，由 Host 装配使用。

## 它拥有什么

- **一次 Run 何时结束**。从 `@molis-ai/molis-work-contracts/services/agent-host` 导入 `isTerminalAgentPhase` 判断终态。轮询、通知等需要在待核对时也停下的调用方使用 `isTerminalOrReconcilingAgentPhase`。`reconcile-required` 表示仍有副作用需要裁决。两个查询对未知阶段均返回假。
- **哪些 Runtime 可用，以及它们真实支持什么**。能力矩阵由 adapter 如实申报；不支持的能力显示为真实不可用，不伪造成功。
- **一次 Run 允许在什么权限下开始**。角色必须是插件 Manifest 声明过的；角色需要的能力 Runtime 必须真的支持；目录必须是宿主授权且已核过 realpath 的。三条都过了才会把请求交给 Runtime。
- **Runtime 不能自己扩权**。启动后返回的冻结角色权限若与 Manifest 不一致，该 Run 会被立刻取消。
- **副作用的批准与回执**。批准是一次性的：消费过就不能再授权第二次写入；拒绝和取消都会关闭原等待；停止一个 Run 会撤回它名下仍在等待的条目。

`AgentReviewQueue.decisions/readMany` 即时读取已有回执、决定处理器及原安装授权，供 Host 审查界面显示当前可决定的动作；它不是授权，也不写状态。最终决定与 Effect 派发仍复核。重启原等待的撤回归各 Adapter，界面不推断恢复。回归：`tests/git-operation-review.test.ts`、`tests/agent-review-http.test.ts`、`tests/agent-review-availability.e2e.test.ts`。

## 它不拥有什么

编码任务的业务含义、模型选择、凭据，以及批准决定本身——那是用户在宿主审查面里做的。
adapter 只报告事实并执行已批准的工作。

工作记录（第 28 批，`specs/observation-collection/contract-design.md` §4）由可选 `observeRun` Host 回调接上：每一轮开始时用会话的主人与起它的调用（`frozen.call_id`）绑定一个记录器，`src/adapters/prologue-run-observation.ts` 从运行时的事件流记 `agent.*`：开始（冻结版本与任务）、实际给出的各段提示词与 Skill 正文、人中途加的话、按一次模型调用合起来的回复与模型给出的推理、工具（动作工具只记关联，输入与结果归动作出口）、用量连同模型、整理、记忆召回、拦截、等待、重试、换模型、改动的文件和结束。重放的重复帧不记；记录器出错不影响这一轮。模型实际收到的完整请求另经运行时的 `onModelRequest`（Prologue #119）交来：节点组装把听的人挂在一轮的状态上（`RoundState.modelRequests`），运行库按 run 交给跟着这一轮的记录器，记成 `agent.model_request`（交给 Host 的原字节，附件仍是占位；没发出去的不留正文），用 `model_call_id` 与同一次调用的 `agent.usage` 连起来；压缩摘要的请求运行时不交，覆盖登记写「按规则」。这一轮派出的子代理：父一轮记 `agent.subagent`（开始与结局）；子运行的请求按运行库的派出登记（`runLineage`）交给最近一个被跟着的上级一轮，记成子运行自己的 `agent.model_request`（带 `parent_run_id`）；子运行自己的事件流运行时不交给 App，覆盖登记写「暂不可用」。回归：`tests/observation-agent-runs.test.ts`。

记忆使用投影由可选 `memoryUsage` Host 回调接收真实 SDK Context 回执，保留原 Session/Run、条目版本、retrieval receipt 与模型 call。`prepared` 不算派发；`dispatched-or-unknown` 与 `response-observed` 分开，后者也不证明模型采用。回调失败只报告 `memory.receipt_unrecorded`，不重发模型；读取原 Run 可再交同一事实，关闭 Runtime 时等待在途投影。历史事件到只读视图由 `prologue-restored-session.ts` 持有，SDK 存储读取与原不可恢复控制不变。验证：`tests/prologue-memory-run-context.test.ts` 使用真实 Node/SQLite/本机 HTTP 覆盖 ledger 故障、原 Run 重读和零网络补账；`tests/memory-use-receipts.test.ts` 覆盖单调摘要与遗忘屏障。

同一 `memory-recalled` 的可选 `retrieval.attempts/cost` 由 `prologue-memory-stream.ts` 显式映射到既有 `retrievals`：保留尝试顺序、`fallback_from`、错误、脱敏成本及 `complete: false`，未知物理读取不变零，未报 token 不补值。保存及 Session 重开沿原事件/Run 投影，不设第二本账；检索成功不改变 `memory-context` 的真实派发判定。产品默认配方仍是 keyword，不新增设置；公共 Adapter 已有 `PrologueMemoryOptions.policy` 注入点，测试仅在这里配置显式 vector 不可用后 keyword 备用，保留原授权与 taxonomy。后继 SDK 采用并统一构建后再运行上述公共回放测试；此前源码和语法检查不代表动态通过。

## 记忆晋升与可信原件桥

`AgentMemoryTools` 的保存、建议、查询与停用回调必须接收本次可信执行控制。gateway 保留实际工具/Run 的取消信号，并为一次执行生成固定操作号；模型参数或 tool-call id 不授予操作身份。LocalHost 将此控制贯穿实际 Host 提交与 ledger，未提供控制的旧直接调用拒绝；不新增跨重启工具重放保证。

形成沿 `memory.candidates.form` 委托同一 SDK 候选主人；Host extractor 只在既有 `memory-extractor` 槽执行一次提炼。固定 slots、replacement 原版本与 canonical 来源由 SDK 校验，Adapter 仅投影 snake case，不产生候选或批准。已有记忆（最多 30）及待审候选（最多 20）的授权展示快照随这次 ALS 调用传给 extractor，正文只传一次，不成为来源证明，不存第二份账；快照不能替代后续来源、权限、期限与目标 CAS。进程内 `validate_context` 与 caller/context 分开保存在本次 ALS 中，在真实模型 before_dispatch 前复核原 ref/version 与当前读取许可，不序列化、不落盘、不发模型；`none` 零调用。逐项 created/replayed/rejected/unknown、部分成功、取消和未知用量完整返回。正常返回的 reported usage 先交 SDK，再由来源与实际存储门拒绝迟到写入；Host 自身拒绝结果或取消竞速尚未交回结果时，usage 保持 unknown，不推算为零。`trigger:none` 委托 SDK 零来源/模型读取；缺 extractor 明确 unavailable。验证使用公开 Adapter、真实 Node 存储与本机 HTTP，不宣称真实模型质量已验收。

补充原件证明由 Host 绑定实际 install、Action 和 `send.<input_id>`；无证明的 Action 输入按 host 来源处理，不因自报 person 升权。混合输入的 raw 原件只原位保存，外层正文仍是唯一模型材料；初始输入与补充输入的证明用途隔离，不能互换。Adapter 只投影已核验原件，不从组合正文或分隔符反推本人原话。

已经接受的 Run 停止时，当前控制调用先通过原权限检查并持久化停止意图；随后取消和 SDK 终态收尾经现有 effects.detach 脱离该短调用。终态仍由 SDK 保存并发布，界面不提前伪报停止；普通迟到业务写仍受原调用检查。

SDK 已提交的执行终态不等待 Host 的显示时间元数据保存，也不因该保存失败退回 running 或阻止同 Session 下一轮。时间仍只写原 run_id 一次，迟到回执只更新原轮次；没有原时间的恢复保留未知。关闭仍等待已接受的时间保存。验证：`tests/prologue-run-timing.test.ts` 的延迟/失败交错及 `tests/prologue-recovery.test.ts` 的真实 Node 存储重启路径（QEA-19/20）。

进程里持有的会话与轮次（`prologue-run-store.ts`）不随常驻 Host 一直增长：一个会话所有轮次都已结束并存好时间、没人在跟、也没有开始或恢复在进行，且 `IDLE_SESSION_MS`（5 分钟）没人读过，下一次读别的会话时就放下它；再读时由运行时 `sessions.restore` 从原 ledger 恢复，与重启后一样。没有 `restore` 的运行时不放下。跟着一轮的监听者每次拿到自己的视图副本；流式正文最多每 `STREAM_NOTIFY_MS`（50 ms）交一次，阶段、工具、问题等变化立即交；没人在跟时不复制。回归：`tests/prologue-status-projection.test.ts`。长会话的内存与耗时用 `node --expose-gc --import tsx scripts/bench-coding-long-session.mts` 量（每 25 轮记一次整理后仍占用的堆）。

已派发的业务动作可能在停止时仍等回执。工作权限的终止以原 Run 已提交的结束事件为准，效果继续待核对。原 ActionService 调用成功返回时，Host 用原 SDK 派发许可结算原效果。原调用方能证明尚未调用 ActionService 时，原效果可结算为未派出。宿主关闭时只等已受理的本地回执落盘。其余待核对效果在重启后仍归原轮和原审批。助理仅在当前授权有效时发布动作结果卡、后台工作和结果关系。

Host 可注入版本化 `memory.promotion`，Adapter 将候选、来源、正式变更与 App 历史回执转换为纯 AgentHost DTO，只有这里依赖 SDK 类型。`decide` 只读返回 promote/hold；`undo.prepare` 保存当前操作的准备，`undo.record` 以 SDK 已提交的 canonical entry 补历史及撤销身份。回调首参只能来自当前 `withCaller` 的独立调用上下文，或 SDK 请求对应的可信 Session owner；prepare/record 没有来源上下文时要求原调用绑定仍在，缺失即拒绝，不从模型参数恢复身份，不新建操作账。 App 的 prepare/record 写账也复用原调用的 `PrologueEffects`：异步身份解析和 `beforeEffect` 后紧邻写入核 `assertCurrent` 及本次 `signal`，任一等待中取消不再调用 App 写账；撤权后不能留下准备历史，正式已提交而补账被拒时沿原操作恢复。

SDK 仍拥有来源、权限、期限、取消与正式 CAS 门。App 的回执必须保持原 operation、候选原版本、policy/version 和实际 memory/version；Adapter 不伪造成功，也不证明 App 的历史事务已实际可撤销。已提交而 record 未完成时，SDK 的 `MEMORY_PROMOTION_RECORD_PENDING` 映为 `agent.memory_promotion_record_pending`（conflict），保留`operation_id` 与无正文 `committed: { memory_id, version }`，可用完整原请求重试，不能报成零写入。未装完整晋升实例仍不可用。

`AgentTurnSteer` 和 `AgentQueuedInput` 仅复制 SDK 可证明的 `acceptedAtMs` 为可选 `accepted_at_ms`，不把新 Run 或读取时刻当作原件时间；SDK 没给就省略。steer 的 `source` 同样从 SDK 原件投影，app 映为 host，peer 保持 peer，不凭 user-role 判断本人。carry、取消与重启不另造输入身份。

SourcePort 也只接 AgentHost 的 snake_case 引用、身份与短期正文快照，调用方来自同一可信绑定；来源内容不由模型自报。当前产品通过 SDK form/extractor 复用唯一 HostTextGeneration 提炼；来源与候选持久化仍由 SDK 核验。此桥不接第二模型循环或第二来源/历史表。回归使用公开 Node Adapter 与隔离真实存储，覆盖创建、替换、hold、故障补账、撤权及取消。

## 插件怎么够到它

有界模型结果由 SDK `collectRun` 从同一 Run 收集；Host 的 `completeTextResult` 返回原引用、终态、实际模型和 typed usage，并可显式请求结构校验或观察文字/用量进度。失败保留可用的运行回执，不自动重试格式。模型设置的连通检查用同一推理客户端的 `probeModel`：Prologue `runtime.probeModel` 的一条固定最小请求，不开会话、不起 Run、不落库；尚未保存的密钥只为这次探测写入 Prologue 凭据库、结束即销毁，免密钥（`credential_ref` 为空，D-30）的不带凭据。失败按状态码给 `MODEL_HTTP_ERROR`（带 `status`），其余为 `MODEL_NETWORK_FAILED`。公共模型绑定、Coding 草稿、Cognia 的具体例子见 [AI 手册](../../docs/platform/PROLOGUE-AI.md)。

插件不持有 Agent Host，只能调它登记的动作：运行时列表、角色可用性、方法库与 MCP、会话创建与读取、
Run 的启动/读取/控制/等待、接续的等待。每一条只给插件、不要权限，宿主先检查插件在 Manifest 里声明消费了它；
是谁的会话、角色、方法库，只按调用者算，输入里不带插件名（R8）。

注册入口是 `registerAgentHostCapabilities`，已由 Local Host 的生产装配调用，Coding 经 `services.actions` 使用。
`agent.run.reviews` 按当前项目、原 Session、Run 和原生产者插件与安装（`plugin_id` + `install_id`）读取这一轮的审查与原回执，也带上以这一轮为来源、把成果整合回主工作区的审查（它们没有自己的 Run，来源写在审查文档里）；读取先刷新 SDK 原恢复事实，失败明确报不可用。
它不会批准、派出或结算副作用。固定成果的保存与阅读由消费插件通过原 Artifact 服务完成，批准仍属于宿主审查面。

**批准刻意不是插件可调的动作**：那是用户在宿主审查面里的动作；开成插件可调的能力，
就等于让插件批准自己的副作用。

审查决定只经异步 `AgentReviewQueue.respond`：输入带显示时的提案 `version`，可信入口创建来源，原执行 owner 先提交 `ReviewDecisionStore` 的原子决定，再回答 SDK。来源、决定和原请求快照同条保存，实际执行结果仍归 SDK；旧历史没有新记录就显示来源未记录。保存或读取未知时禁用决定，按原键重读；重启恢复只投影事实，不重新执行。Git 和 checkpoint 使用同一个存储入口。平台动作将原登记、整轮权限和所选 MCP 授权世代固定到 SDK 原调用，批准后也带到真实执行边界。见 [设计合同](../../specs/agent-approval/review-contract-design.md) 与 [安全不变量](../../docs/system/security-invariants/S-review-decision-provenance.md)。

## 从哪里读代码

有限委托由 `WorkDelegationStore` 独占当前工作及持续选择，Node adapter 的 `delegations` 使用 `molis-work-delegation-<app hash>` 加密记录。工作 epoch、存储 CAS 版本与单条授权 revision 分开；收窄/撤销在核过当前管理调用后同步失效原引用。`permission().assertCurrent` 同时固定原工作和持续权限（包括未选择），执行入口不自行拼授权限制。取消 listener 同步捕获原 Run，返回可重试的 settle 回执；等待在存储队列外，`cancellationPending/settle` 提供原回执的查询/重试，失败不假称撤销已收口。结束保存 ending，原工作 owner 确认收口后再 finishEnd；新一次明确授权只有 owner 核过可重开后才使用 reopen。当前选择撤销或到期保留确认模式，损坏记录拒绝，不恢复旧自动策略。暂时读回失败可在原键恢复，但旧执行闭包已经失效；列表逐键串行读，关闭等待已接受的列表和取消任务。

工作选择可以早于首个 Session（助理工作现行的 session_id 此时为空），所以持久主键固定可信工作 owner/id 与执行者安装世代；实际 Run 的原 Session 仍由原工作 owner 验证并绑定最终检查，不能把任意同名 Session 接过来。`actionDelegationMatches` 按整行目标交集匹配；`delegationScopesNarrow` 不拼接不同组合。新 Node 存储与这些基础行为的证据见 [S-work-delegations](../../docs/system/security-invariants/S-work-delegations.md)。这不表示工作入口和真实执行派发已接通。

- `src/index.ts`：`AgentHost` 的注册、能力矩阵与启动授权。
- `src/reviews.ts`：`AgentReviewQueue` 的请求、决定、一次性消费与回执。
- `src/capability-registration.ts`：对外暴露的动作与它们的授权边界。
- `src/session-actions.ts`：关于会话轮次的统一动作——等待与接续（`agent.collaboration.*`），以及插件向一轮补充要求（`agent.inputs.send`，回执说这一轮收下了还是留到下一轮；纠正用 `about` 指向原来那条）、撤回还没交给模型的补充（`agent.inputs.withdraw`）。
- `tests/agent-host.test.ts`：授权与批准各条边界的断言。

原轮次的命令派发控制沿 `DispatchGuards` 同时携带异步准备和同步检查。前台与后台命令在现行 Node Host 真正启动进程前核原 Run 的停止/取消及持续授权，不取 Session 当前轮次代替。网络继续以原 `beforeNetworkDispatch` 消费异步检查；模型专用同步检查走 `beforeModelDispatch`，保留 SDK 的授权拒绝、取消和 handle 结算语义。改这些边界跑 `tests/security-invariants-run-dispatch.test.ts` 与 `tests/security-invariants-run-mcp-cleanup.test.ts`；MCP 单条请求和 Surface 的最终边界仍须各自接线验证。

## 开发要求

持久 schedule 的 `enqueue` 第二参原样转交 SDK 的 `signal` / `beforeCommit`；Session index 的等待不消耗或丢弃该控制。异步检查返回的同步断言仍由 SDK 在实际首次 Storage 接纳前调用，不自行造队列事务。

生产Node Host与Memory/Session冷入口显式选择 `indexed-v1`，不通过省略配置回落文件布局。

独立遗忘决定同时固定正式与候选版本。两类 SDK 读取均会等待，所以 `PrologueEffects` 原实例在现 Host storage 写入口观察 `memories` / `memory-candidates` 的写入开始与结束；`observeWrites` 返回绑定该实例的同步断言。首次决定接受前，Memory 在最终版本读取前捕获观察，在同步 Storage accept 紧前确认期间无写入、且无在途写。所有 commit / batch / remove / purge / discard 的成功、失败及取消均由 finally 收尾，结果未知也令旧观察失效。非 Memory 写不计入。

这个观察只拒绝本 Runtime 中过期的读取，不是授权、锁、队列、持久事实或跨 Runtime 事务；SDK CAS、原 beforeEffect / 同步授权和 Storage owner 仍各自生效。同 Runtime 无关 Memory 写可能保守冲突；未接受时原 operation 仍带原固定选择重试，重新选版本须用新 operation。已接受决定只继续原清理，不能重选。定向回归：`tests/memory-forgetting-service.test.ts`。

- 负责：Agent Runtime 注册、能力矩阵、冻结的启动授权、宿主审查队列与 Prologue 推理接线。
- MCP 连接的 Host 解析结果可带同步 `assertCurrent`；这是本次原来源/世代的可信运行期闭包，不进入 SDK 配置。连接、刷新和工具调用在后续等待、实际网络派发及结果交付前复查同一闭包，不以新世代替换旧快照。回归：`tests/connector-mcp.test.ts` 的 RAC2885 Agent source withdrawal 两组真实交错。
- 不负责：编码业务含义、角色与提示词正文（任务板用法那一份除外，见下）、模型选择与凭据、批准决定本身。
- 生命周期与回执的集成测试通过 `@molis-ai/molis-work-service-agent-host/testing` 注入可控的 SDK 事件和资源，核对释放次数、等待和回放。
- 公开入口：`@molis-ai/molis-work-service-agent-host`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/agent-host`。
- 审查生命周期（BL-359）：等待用户处理期间没有倒计时，拒绝和取消会释放执行 handler 与原授权引用；批准保留一次消费和实际结算来源，结算通知后释放。未知结果不能重发，Host caller 只由原签发对象的弱引用核当前活性。`settleNotDispatched` 仅供执行 owner 已确认取消且未派发时静默结算；单凭送达错误不能调用它。Git 关闭等待已开始的决定、核对和刷新，共享 queue 只在最终 Host 关闭时关闭，初始化重试不关闭它。新增回归 `tests/agent-review-lifecycle.test.ts`、`tests/prologue-git.test.ts` 的 BL-359 用例；真实 Host 关闭接线随本批完成后一起验收。派发记录暂不可读时保持待核对。原 SDK 回执恢复可读后，同一 Host 刷新即可结算，已覆盖暂存区和工作树创建。原回执始终缺失时保留待核对。暂存区另有本人提交未发生依据的入口。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-plugin-sdk`（共用对象判断）；第三方依赖见 `package.json`。方向：依赖合同、底层共享包、同目录适配端口与 storage 的排他所有权技术端口；不决定业务状态（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 固定工具和网关都遵守实际调用的动作声明的 `execution.timeout_ms`。Work 默认不限时。成功返回时清除动作计时器，提供方的信号仍可接收停止通知。停止立即结束读取等待。委托、记忆、交付和建议卡等已经交给执行方的写入若结果未知，须核对原调用回执。
  - 仓库里唯一依赖 `@prologue/sdk` 的包。
  - 删项目时永久删对话（第 113 批 A 线）：`sessionLifecycle.remove`（`agent.conversation.remove@1`）只结束这段对话手上的事、删它的任务板和项目板上那一格，对话本身与它存下的内容都留着。永久删除只有删项目一条路：`removeProject(projectId)`（运行时适配器必须实现）按索引里的主人分页扫完全部记录找出项目的对话，先结束（父对话在前，`parentsFirst`），再经 `src/adapters/prologue-session-purge.ts` 的 `purgeConversations` 一批交给 SDK 清除：它们名下存盘的命令回执、卸到资源里的工具输出与改动审阅材料由 SDK 的清除一并撤掉，Work 不另撤。有自己索引的子任务按自己的索引清；没有自己索引的子任务（主工作区里只读、或没有可写目录的，`prologue-run.ts` 不为它建索引，只记在父索引的 `child_openings`）随开它的父对话一起清。还在的会话一次扫盘取清除决定（`sessions.previewPurgeMany`），每份先记进索引（自己的记在 `purge_preview`，无索引子任务的按会话编号记在父索引的 `purge_previews`），全部记好再一批交给 `sessions.purgeMany`；清到一半停下的（会话已 purged、仍在清理），下次删除交回同一批决定清完；交回存着的决定前核对它的 `sessionRef` 就是记在名下的那条会话，对不上报错、这一步留着、什么都不交；索引最后删。索引里读不出、又认不出属于别的项目的记录让这一步报错留着，不当已清。最后删项目板。Host 的项目删除步骤 `agent-sessions`（`apps/local-host/src/agent-sessions-project-deletion.ts`）调它，宿主执行却拿不到删除入口时这一步留着；重建演示项目时保留。删掉的对话再读报 `agent.session_unknown`，读记忆来源的当作没有来源，插件审阅回溯来源会话时报 `vcs.source_missing`。回归：`tests/prologue-conversation-removal.test.ts`、`tests/project-deletion-processes.test.ts`。
  - 子角色与 Character（第 113 批 A 线）：Character 只收窄一轮的工具。子角色在收窄后的工具里放不下、但角色声明本身放得下的，这一轮不交出去（不列子角色），一个都交不出时派发、等待与引导子任务的三件工具这一轮也不给（`frozenSubagents` 同一处判断后返回这一轮的工具，适配层只按它再核一次），这一轮照常跑；声明本身放不下的照旧以 `agent.role_execution_exceeded` 拒。判断只在 `src/child-role-tools.ts` 的 `childRoleToolsFit` 一处。回归：`tests/assistant-character.test.ts`、`tests/prologue-subagents.test.ts`。
  - 任务板用法（第 113 批任务板重构 PR-1）：怎样在任务板上干活（什么时候报告、什么算完成、什么时候分派、怎样等、子任务自述不算证据）只写在 `prompts/taskboard.md` 一处，英文单份，本包是主人（`src/taskboard-prompt.ts`）。已登记为 `system:agent-host/taskboard`、`protected`（不能在设置里改，规矩与板工具的语义一起在代码里改）；protected 提示词在设置里隐藏与否由 U 线统一做。凡绑了计划、能分派、或拿着工具目录里标了 `board` 的任一工具（`src/tool-catalog.ts`，含能力网关的四个委派工具）的一轮，以及每个子任务，都在固定指令里带上它；各角色提示词与宿主拼的计划说明不再重复这些规矩，只说各自特有的事实。板工具「做什么、参数、会被什么拒」归上游工具说明，不在这里写。
  - 证据核对（`agent.evidence.check@1`，`src/recovery-actions.ts`，安全不变量 S-agent-evidence-own-session）：给别的 owner（现在是 Goals 的逐项依据）问「某一轮跑过的几条命令」的唯一入口。只回答宿主给这次调用绑定的会话（`runtime_session_id`，不从输入读）里的轮次：宿主绑定的只有 Agent 轮次自己的会话（含插件替它转交的调用），外部客户端经 MCP 自报的会话号不算（插件 SDK `@molis-ai/molis-work-plugin-sdk` 的 `hostBoundSession`，宿主和 Goals 用同一份）；没有绑定会话的调用和插件一律拒绝，别的会话或项目的轮次按找不到拒绝且不读回执，会话读不到时按无法核对拒绝、不答成找不到；只给事实（有没有回执、退出码、超时、取消、之后这一轮有没有再写文件），不给命令文本和输出，不运行任何东西。读不到回执、没跑过、读不出先后位置的命令都不算「之后没改」；「之后写过文件」只有一处口径：`src/tool-catalog.ts` 的 `mayWriteFiles`（写、改、前台与后台命令、交给子任务），这一轮起过后台命令或子任务的（`mayKeepWriting`）不论先后都算；一并被引用的命令互不计入。改这里跑 `tests/security-invariants-agent-evidence.test.ts`。
  - 前台 SDK 写入保留原调用控制到实际 Node storage commit；最终 checker 必须同步。只有初始 Run 持久记录提交后，drive 才脱离前台信号，派出仍核独立安装授权。Session 以 SDK 记录和 owner 索引都已提交为接受点；索引前拒绝时由 SDK 清理本次未接受 Session，清理失败明确报出。尚未接受的排队效果不会因包装函数返回而丢失原 checker。
  - thinking 与显式输出预算合成同一个 params（`prologue-run-params.ts`）。thinking 是 `adaptive` 或思考预算 `{ type: "enabled", budget_tokens }`（BLIND-19），预算按 SDK 的 `{ type: "enabled", budgetTokens }` 发出。开着思考、这一轮又没给输出预算时，输出上限取 32,768；思考预算加 4,096 的回答余量更大时取后者，协议下限由 SDK 自己补齐。本包不解析文档：第 35 批（#2123）起附件文字由宿主的材料读取器读（`apps/local-host/src/material-attachments.ts`），不为文档创建 SDK 资源；图片只按附件引用每轮进 SDK、结束释放。
  - 受理的那一刻（第 113 批 LH4C）：`AgentStartAuthority.handing` 经 `AgentHost.start` 交给适配器（`AgentStartExecution.handing`），Prologue 适配器在交给运行时之前的检查（模型、看图、角色、会话、`beforeStart`／`assertBeforeStart`）全过、调 `runtime.startAgentRun` 的前一刻同步调用一次（`requireSynchronous`，回调抛错时释放已取的记忆绑定与图片）。没调到就是没受理，调用方可以放心让人重发；调到之后宿主（效果准入、派发护栏）或运行时的拒绝一律算结果未知，不重放（助理的发送请求即按此释放或留作待核对）。每个 `AgentRuntimeAdapter` 起轮前都必须调它：起了轮却不调，会被当成没受理而放开重发。
  - 每一轮的冻结记录带宿主给的调用编号（`frozen.call_id`）：来自启动权限 `AgentStartAuthority.call_id`，经 `AgentHost.start` 交给适配器；适配器不读请求体里的同名字段，所以插件塞的值不会成为一轮的编号。编号只写在这份冻结记录里，不交给 Prologue（用户 2026-10-10 决定）；它不是工具调用的 `call_id`。回归：`tests/agent-start-authority.test.ts`。
  - 回复语言（第 14 批 T10）：只来自启动权限 `AgentStartAuthority.reply_language`，宿主用固定文字写好，和 `call_id` 一样不读请求；`composeRolePrompts` 把它放在分层之后的最后一段（`role` 层），所以冻结记录里有它的 `prompt_id` 和版本。这里不懂语言，也不补默认：没给就没有这一段。回归：`tests/reply-language.test.ts`；插件写语言被 `agent.run.start` 的 schema 拒绝：`tests/security-invariants-agent-run-session.test.ts`。
  - 材料指令解析（`AgentTextMaterial.instruction_prompt_id`，决定 67 `#2301`）：`AgentHost.start()` 在解析 `request.text_materials` 时，若材料声明了 `instruction_prompt_id`，通过宿主注入的 `prompts.instruction` 解析器在调用插件自己的 `request.plugin_id` 命名空间内（按本轮 `reply_language.locale`）取有效指令正文（含「设置 › 提示词」用户覆盖），把首行作标题、其余作说明拼在材料正文之前，并在 Run 被接受后补记 `prompt_uses`；未提供解析器时剥离该字段按原正文透传，插件无法跨 owner 解析或绕过用户覆盖（Coding 自动技能目录 `coding.auto-skill-catalog` 即经此通用机制生效）。
  - 收尾核对缓存透传（`src/adapters/ending-review.ts`，决定 67 `#2301`）：`reviewEnding()` 将 `ReviewModel.promptCache`（`"best-effort" | "required"`）透传给临时收尾核对 Run 的 `session.startRun({ promptCache })`，让固定收尾核对指令复用模型侧提示词缓存，不改变核对出错一律放行的兜底语义。
  - 原图输入经可信 Host 选定路径、Node Host intake 与 Session attachments；只读根不交给模型工具。支持 PNG/JPEG/GIF/WebP。这一层不设张数与合计上限（D-30），只剩 Work 侧给运行时定的内存底线（`prologue-frozen.ts` 的 `RUN_MATERIAL_BYTES`：单图与单批的字节数，不限张数），由 Prologue 执行，超出时答 `RESOURCE_LIMIT_EXCEEDED`/`RESOURCE_CAPACITY_FULL`，转成 `agent.inference.image_limit`）。完成/失败/取消撤销资源，关闭时等待实际清理。回归：`tests/prologue-inference-images.test.ts`。
  - 一个 Home 一个执行 owner；另一个进程得到 `agent.inference.home_in_use` 或 `agent.storage_busy`，经 `inferenceServiceUnavailableReason` 转成给人看的原因。
  - 派出前复核（`beforeDispatch`、凭据核对）拒绝时，调用方拿到复核自己抛的错误（`isDispatchRefusal` 为真），不得改写成模型或网络失败；SDK 侧对应 `EFFECT_NOT_AUTHORIZED`。
  - Agent 工具全集只在 `src/tool-catalog.ts`（`AGENT_TOOLS`，第 09 批 9-9）：角色 `host_tools` 里每个名字都要在里面，不在就在可用性检查与开轮时以 `agent.role_tool_unknown` 拒绝、原因写出那个名字；宿主名到 SDK 名的映射（`prologueToolName`）和「免逐次询问」的运行时工具（条目的 `unasked`）都从条目读，SDK 不提供给角色的工具写在 `RUNTIME_TOOLS_NOT_OFFERED` 并说明原因。换 SDK 包时多了、少了、改名的工具由 `tests/agent-host-tool-catalog.test.ts`（CPK-07）拦下。
  - 角色必须是 Manifest 声明过的，能力必须 Runtime 真支持，目录必须宿主授权且 realpath 已核；`unsupported` 就是不能用，不降级不伪装。
  - 一轮的目录（第 113 批 D-10 目录两层模型）：宿主给的 `AgentStartAuthority.directories` 是 `{ revision, default: { workspace_id, canonical_path }, folders: [{ workspace_id, canonical_path, access }], instructions_trusted }`，`authorizedDirectories` 是其中全部核实过的可读写文件夹，只读文件夹只读不写、不在里面开进程（`projects.directory_read_only`）。开轮时冻结为 `RunDirectories`：`{ directories_revision, default, read_write[], read[], execution: { kind: "folder", workspace_id } | { kind: "worktree", worktree_id } }`，只说在哪里、不说能不能，每次读写和执行仍按当时的开关与授权核对。仓库说明文件（AGENTS.md 等）只在默认工作目录或它的宿主工作树里的一轮可信，其他可读写文件夹里的不读（S-project-instructions-trust）。
  - 项目 MCP 配置由 SDK 保管；来源插件是来历，Host 共同动作允许助理在自己的授权下复用。启用的断线连接只在获准调用时重连，目录查询不启动进程；准备和实际派出都复核原工作区授权、配置版本及工具形状。`catalog()` 仅供 Host 管理列出项目归属，不赋予调用权限。`call` 的 Host 观察回调区分业务派出和结果，连接准备不算业务调用；SDK 的明确工具失败与结果未确认分别通知，原错误合同保留。回归：`tests/external-mcp-actions.test.ts`、`tests/external-mcp-dispatch.test.ts`、`tests/coding-mcp.test.ts`。
  - 每次批准只消费一次。插件停用、卸载或激活结束时，宿主撤回该激活的全部待审卡。撤销某项审查授权时，只撤回对应分区和种类的卡片，释放其文件夹和执行回调。已经派出的操作按原回执核对。
  - 插件 caller 的项目身份只取 Host；`HostPluginCaller.project_id` 为 `null` 的 Home caller 在原归属检查处以 `agent.session_unknown` 拒绝，不补造项目。通过检查后才窄化成项目 caller；回归见 `tests/home-plugin-platform.test.ts` 的 Home 消费身份与 Agent 拒绝用例。
  - 逐项能力回合（冻结的 `action_tools`）的角色 `host_tools` 带 `suggest-action` 时，这一轮多一个建议工具（`molis-suggest-<范围>`，与动作工具同一个包）：只能点名这一轮的动作工具，按动作此刻的状态与它自己的输入检查核过才记下，什么都不执行、不排审查；记下的建议原样进运行视图的 `offers`（`AgentRunView.offers`，从保存的事件回放，不重新生成），落成什么由调用方决定（D25）。只读角色带 `suggest-action` 开跑前就拒（`agent.role_execution_exceeded`）。`suggest-action` 不是 Prologue 的系统工具，不经 `prologueToolName`。建议工具按名字前缀免审查放行，所以别的工具来源都不能产生这个前缀（MCP 是 `mcp:…`、动作是 `molis-action-…`、其余是固定名字或 SDK 系统工具）；新增工具来源时要守住这一点。安全不变量 S-28，回归：`tests/security-invariants-agent-suggestions.test.ts`、`tests/agent-host-offers.test.ts`。
  - 逐项能力回合的包 id（`molis-actions-<范围>`）算进包里声明的一切：时限、有没有建议工具、每个动作的引用、操作、声明与提供方的显示名。SDK 在一个进程里按 id 只认第一次登记的声明，漏掉一项，两轮动作相同、声明不同时第二轮就被拒（`SCENARIO_PACK_INVALID`）；Coding 同一个会话先「执行」（可以建议）再「修改」（不能）就是这样撞的。范围按每轮记在会话索引的 `action_tool_scope` 里，读回时用记下的、不重新算，所以改算法只影响新的轮。回归：`tests/agent-action-tools-prologue.test.ts`、`tests/coding-mode-switch-pack.test.ts`。
  - 插件执行一轮的建议只经 `agent.offers.run`（只给插件受众）：只执行这条建议记下的那个确切引用，且只在调用插件自己会话的这一轮里；用这一轮的授权此刻重新发现，合同与建议时的 `action_digest` 不同就拒；输入过动作自己的检查，`beforeEffect()` 之后才调。动作的上下文带点的那一轮所在、刚核过归属的会话（`runtime_session_id`、`audit_actor_id` 为 `agent:<runtime_id>:<会话>`，点击里自带的不算），与这一轮自己的工具调用一样。宿主不另记状态，重复执行由插件的卡自己认领挡住。安全不变量 S-29、S-17，回归：`tests/security-invariants-agent-offer-runs.test.ts`、`tests/security-invariants-agent-run-session.test.ts`。
  - 写后检查（`src/adapters/prologue-after-write.ts`，specs/prologue-adoption §6.0p，S-42）：Coding 一类有工作区的轮，包里带一样标了 `afterWriteCheck: true` 的 `safe-read` 工具（名字随包，不给模型）；工作区此刻已授权、存了检查器，这一轮才给它执行器，否则 SDK 零调用。执行器只照人存的配置答一条命令（第一个适用的、只查它 `cwd` 里的文件，`{file}` 是相对这个 `cwd` 的路径，以 `-` 开头的写成 `./…`），每次回答前再核这一轮的授权与工作区，一轮至多 10 次；自己不起进程，命令由 SDK 走同一道审查、Effect 和回执。答了哪个检查器、哪个版本，按 SDK 给的 `operationKey` 记在这一轮的索引里（`write_checks`），审查卡按同一个键读；读不到就不能批准。读这次检查的回执（`agent.command-output`，`<写入 call id>:diagnostics`）时也带上这条记录（`after_write_check`），Coding 时间线靠它在写入那一行写出检查器；别的命令的回执没有这一项。
- 改动后必跑：`node scripts/run-tests.mjs tests/agent-sdk-effects.test.ts tests/agent-budget-prologue.test.ts tests/prologue-images.test.ts tests/agent-host.test.ts tests/agent-host-composition.test.ts tests/agent-host-wiring.test.ts tests/agent-start-authority.test.ts tests/agent-action-tools-prologue.test.ts tests/coding-mode-switch-pack.test.ts tests/agent-host-offers.test.ts tests/security-invariants-agent-suggestions.test.ts tests/security-invariants-agent-offer-runs.test.ts tests/host-inference-completion.test.ts tests/prologue-inference-native.test.ts tests/prologue-external-checks.test.ts tests/security-invariants-external-checks.test.ts tests/coding-checkers-settings.test.ts tests/coding-diagnose-after-write.test.ts tests/security-invariants-checkers.test.ts tests/observation-agent-runs.test.ts tests/code-intelligence.test.ts tests/code-intelligence-download.test.ts tests/security-invariants-code-intelligence.test.ts`
- 动作网关的调用与建议均以当前 input schema 校验；参数错误使用 SDK `TOOL_ARGUMENTS_INVALID` 返回有界合同与嵌套要求，不带用户值或任意异常正文，避免未知 Host 异常被截成 240 字后模型重复同一错误。输入合同已通过、却被能力的主人（或它调用的主人）以 `actions.input_invalid` 拒绝的，回执改为主人自己的原因（截到 600 字），说明输入符合合同，不再给合同让模型改形状。能力找不到时：这一轮确实见过、现在没了的确切身份（能力、版本、提供方）才说已关闭或移除；从没见过的身份按写错处理，提供方写错时说出这个能力实际由哪个提供方提供，并指回 find-capabilities。直接执行的可撤销修改（`change-reversible`）在运行前被网关钩子拒绝，回执同样写出完整的 input 合同并说明没有执行；它不算交互工具，模型一直不改时由运行时的重复调用保护停下。通用 input 明确声明 JSON 类型，继续由当前能力 schema 校验具体字段，不从按钮文案猜输入。其他失败不转成参数重试，写入结果未知仍先核对。真实 SDK 回归见 `tests/issue-assistant.test.ts`（ISSUE-25）、`tests/assistant-business-gateway.test.ts`。
- 补充提问沿用 SDK `ask-user`：自由文本只传 `why`，问卷选项为字符串数组。同一 Run 内同一种交互工具（`ask-user` 或 `suggest-action`）最多容许两次参数失败（首次及一次纠正），第二次 `TOOL_ARGUMENTS_INVALID` 回执触发原控制面停止，避免模型继续重复无效调用；成功的结构化待补充不算失败，原始参数与回执仍由 SDK 记录。
- 相关手册：[docs/horizontal/agent-host.md](../../docs/horizontal/agent-host.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)、[skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [Plugin Platform v2 需求书](../../specs/plugin-platform-v2/spec.md) 的 D5（命令行适配器已删除，现只有 Prologue；D5 开头有 2026-10 的更新说明）
- [Coding 插件 UI 与交互设计](../../specs/coding-plugin/design.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)

上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。
只有一个 adapter：Prologue。曾经的 `claude` 命令行适配器默认注册却没有内置调用方，已删除（2026-10），公开入口不再导出它；外部 Agent 运行时按口径暂缓。

Prologue（`src/adapters/prologue.ts`）接通了会话、Run、事件流投影，并且**可以挂上审批桥**：
不挂时写入报 `unsupported`，挂上之后才申报支持，且 Run 停下等的每一笔副作用都先进宿主审查队列。
命令只有同时接通宿主审批桥和持久回执读取端口才申报支持。Node 装配读取 SDK 固定命令审查资源，
并按 Session、Run、call 精确读取 SDK 回执；非零退出、取消和超时不伪装成功。
正式 Coding 入口已用 MiniMax 跑过仓库测试，范围与剩余验证见 Coding spec。

Prologue places the selected Character after the base and role prompts. The Host marks project, task and reply-language prompts with `position: "after_character"` when freezing a round. Each group keeps its declared order.
组合正文上限为 64,000 字符（UTF-16 长度），SDK 使用相同上限；角色库合法的 20,000 字符正文不会因叠加基础指令而被默认上限截断。
超过组合上限时，在记录启动意图和请求模型之前明确拒绝，提示缩短指令或减少方法，不把部分指令冒充完整冻结输入。
该上限不改变工具权限、审查规则或模型窗口预算，不能证明模型必然遵循已送达的指令。

## 子任务观察与控制

Prologue Node 接上宿主审查队列时声明子任务能力 `partial`。同目录只读角色保留原路径；声明必须分配子目录的只读协调者可以冻结宿主已授权、互不包含的独立目录，以及各子角色的正文、版本和工具。未授权、重复、主目录或嵌套目录不能启动。SDK 在第一次子模型请求前再次核对本轮角色和目录归属。SDK 只把父任务自己持有的工具交给子任务（只收窄），所以父 Character 除读取/分派外还持有子角色写入用的 `write`、`edit-file`、`run-command`；只读轮次的主目录在运行时按只读授权（`prologue-run.ts`），父任务在主目录的写、改和命令（含重定向与 `git commit`）由目录层直接拒绝，不出审查、不落文件。子任务只能在自己的独立目录里写，主目录和其他子任务的目录都拒绝。

子任务沿用原 SDK Session、Run、Pending 和 Effect；Host 只在已有加密归属索引保存父子引用、固定角色和目录，将原待审操作送入同一个 Review 队列。文本与命令审查明确显示所属工作区；命令的相对 cwd 保持原值，命令输出按原子任务回执读取。审查桥失败停止子任务并保留宿主失败原因；重启只读取原记录，不能批准旧待审操作来重派执行。独立目录是工具根目录与命令 cwd 的边界，不代表获得操作系统级进程隔离；批准命令仍须审查其完整参数和执行范围。

工作树准备、选择、成果整合与 TaskBoard 叶子节点按故事点加权汇总（平台只认正数，斐波那契档位归 Coding）（`computeWeightedStepBoardProgress`，持久化 `skipped` 标记与跨轮次未结束/失败/待核对运行中未知命令步骤的 `unknown_outcome` 对账）已接入 Coding；现有正式角色仍需完成调用方的目录授权与用户保存分工后才开放并行写入。

`agent.subagents.list@1` 读取原执行，`agent.subagents.command@1` 供可信页面提交停止、重试或扩充额度；调用核对项目、安装、原 Session 与 Run。`retry`、`extend-budget` 沿原尝试与预算，原请求回执由 `agent.subagents.request@1` 查询。SDK 登记与原事件拥有状态、正文、活动和用量；Host 只额外保存角色来源、尝试预算与历次尝试记录，关闭重启不自动重派。成功结束与用户接受分别记录，后者由消费插件拥有。完整报告通过原 SDK `await-subagents` 的 `reportOffset` 分页读取最后一段结果，默认回传明确为摘要。本轮冻结材料的 `read_revision` 由 `prologueActionTools` 与 `prologueActionGateway` 在 `knowledge.read@1` 及 `materials.read@1` 统一强制校验（`S-41`），防止中途改版混读。

ReviewQueue.observeSettlement 是 Host 投影通知口：只通知执行 owner 新记录的成功、失败或未知回执，重复 settle 与 Prologue 恢复历史不重复通知。监听错误不改写已提交 Effect，也不触发执行重试；消费者必须按项目过滤并自行释放。插件发起的 Host 操作，监听者另收到发起时记下的 `ReviewAuthority`（只在本进程里，不写进审查记录）；它的 `holds()` 说那次激活是否还在。宿主据此把 `host.review.settled@1` 只发给发起的那个安装（X-6，S-54，`apps/local-host/src/review-settlement-events.ts`）；没有发起安装的（Agent 自己的改动、恢复出来的审查）不发。

目录状态读取在冷会话上使用原加密启动索引、SDK 运行/未结束工作与 checkpoint 恢复检查，只回放最后一轮的过程，并从索引定位最近计划轮的步骤。它不保留历史正文或创建历史控制句柄；打开详情和开始新轮仍走完整恢复路径。不支持内部轻量读取口的 Runtime 保留原恢复行为。回归见 `tests/prologue-status-projection.test.ts` 与 `tests/prologue-recovery.test.ts`。

中途换模型的原调用控制经现有 `withAgentEffect` 进入实际 Node Runtime；配置和凭据等待后复查异步授权，SDK 完成校验后的同步接受点再核原调用。待切换显示也在同一接受点更新，拒绝的候选不覆盖此前接受的目标。W2-18-MODEL-SWITCH-01/02 在 `tests/agent-sdk-effects.test.ts` 使用正式 typed Host、实际 SDK/Node Host、真实文件读取与受控供应商回复，核取消/撤权、B 后拒绝 C，以及后续模型请求确实仍为 B；真实供应商推理质量另列未验。

## 基础 SDK 采用

显式输出预算优先于思考默认值；只读工具必须同时声明 query 操作和 read 副作用。修改提议、委派、记忆的工具按写入处理，仍由原 Host 规则授权。SDK 状态投影保留 sleep 和每轮真实写入回执；sleep 不等于工作完成。命令额外路径/联网请求进入同一 Review，批准只适用于当前请求，不生成会话常驻规则。

输入回执 SDK 的 steer 返回值暂在装配边界等待后丢弃，Molis 输入产品合同与 UI 留给输入线。采用包的工程、安装与实操证据见 [采用 spec](../../specs/prologue-adoption/spec.md) §6，不能把基础采用当作 TaskBoard 统一协作已完成。

## 统一协作（P3a）

要协作的一轮（工具里有派子任务、发信、报告步骤、登记等待，或带确认计划）开跑前，宿主把它绑到这个会话在项目工作板上的那一块（`prologue-collaboration.ts` 的 `sessionBlock`）。项目根是 `project`，每个会话的块挂在它下面，所以同一项目的会话互为兄弟。这个会话有一条可以接着做的接续时，用接续的请求键开跑。确认计划的步骤挂在这一块下面，编号带前缀（`prologue-plan-steps.ts`），给 Coding 的视图仍是计划自己的编号。

没绑的跑拿不到这些工具。

每次派子任务之前，宿主协作口（`admitDispatch`）都会再跑一遍这一轮自己的派出前复核。让出（`yield`）、`board-wait`、带 `wait` / `park` 的简写，都只登记等待并结束这一轮，Runtime 不会自己起父跑。等待满足后，接续停在可以接着做；下一轮由宿主照常开跑时，才把接续接过去（`tests/prologue-adoption-guard.test.ts`）。

等待与接续的视图在 `services/agent-collaboration`，读与控制是两个动作。一条接续可以自己接着做时，运行时问组合根经 `collaboration.serveStarts` 给的起跑者（`adapters/prologue-collaboration.ts`）；宿主把插件的会话转成宿主事件 `host.agent.continuation.ready@1`，助理的会话由助理起（`apps/local-host/src/agent-continuation-starts.ts`）。

等外面的结果（P3c）：`board-wait` 的 `external` 条件由 `prologue-checkers.ts` 里的两个检查器去看，不经模型。`molis.action-query@1` 只查这一轮此刻能调用的只读查询（`operation` 与 `kind` 都是 `query`、effect 是 `read`）；模型给的是动作工具名，`remember()` 时用 `prologue-action-tools.ts` 的 `actionToolRefs` 按这一轮的冻结动作建好名字到引用的表，检查器不自己算名字；`molis.file-present@1` 只看这一轮授权目录里的相对路径。登记时一个 `tool-before` 钩子先拒掉写类、判断、声明了 `model:invoke` 的查询、导航和这一轮没给的动作；之后每次看都重新复核：轮次还被记得、这一轮自己的 `beforeDispatch` 通过、动作经统一动作服务用这一轮的授权重新发现，目录经宿主的 `checks.directoryAuthorized` 端口确认仍授权。不过就回 `refused`，等待停下（`docs/system/SECURITY-INVARIANTS.md` S-27，`tests/prologue-external-checks.test.ts`、`tests/security-invariants-external-checks.test.ts`）。

宿主还可通过 `checks.owned` 登记领域 owner 的只读检查；模型与插件没有登记入口。每次读取前后都用当前会话身份向 owner 重新证明权限，允许仅该窄读取在重启后恢复；通用动作和文件检查仍按 S-27 拒绝重启后的旧授权。读取暂时失败保留 unknown；撤权或归属不符是 refused，不展示原始错误正文。个人助理的 `molis.connector-setup@1` 只查看同一会话准备的接入请求，不能借它安装、调用业务工具或判断任务成功。回归见 `tests/security-invariants-owned-checks.test.ts`。

信的规则：agents 受众的信只在同一张板相邻的步骤之间走，宿主负责把信交给收件人正在跑的那一轮。同一项目的会话可以互相请求、答复、通知、交接计划步骤；跨项目的会话不在同一张板上，照旧拒绝。几个会话同写一张板靠 SDK 按节点判冲突（P2k）：只有要改的那一步在模型读过之后被人改过，才报冲突。

个人同步的 `savedHistory` 端口只读取当前 Home 唯一 Runtime 的原 Session。导出复核项目、插件、用户、未结算工作及原始轮次归属，使用 SDK 公开 replay/buildExport/readExport，保留错误正文后再按 SDK 规则脱敏和封装。`savedAgentHistoryView` 是无需 Runtime 的只读投影；没有导入、恢复执行或审批的方法。Coding 在自己的 SQL 中保存派生导出，历史不成为另一份可执行账本。
可信初始输入由受保护 Host 入口交给现 Session attempt 保存原件，后续同 Session 接续只带引用；业务 DTO 不能自证本人身份。`tests/coding-original-inputs.test.ts` 走真实 HTTP/Node 验证原文、首个时间、重启、失败重试同身份、并发拒绝及跨 Session/派生输入拒绝；这只证明原件桥，不代表学习形成已接通。

原件输入与输出对应的正式动作当前为 `agent.run.start@1`、`agent.session.read@1`、`agent.run.read@1`、`agent.run.wait@1`。读取三口包含原 Run 分类快照。固定了其他版本的引用被拒绝，不静默换版；消费者使用公开 definition 取得当前 version。`tests/agent-host-actions.test.ts` 经真实 PluginRuntime 验证拒旧，并走 Coding 生产 HTTP/Node SDK 验证原件、同 Session 接续及 session/run/wait 三读保留原件，原 owner/取消检查继续适用。

`readOriginalInput(ref)` 从该 Session attempt 读取首原件的精确正文、作者、身份和首次时间；`accepted_run` 则指向同原件最近一次已接受且未 refused 的直接尝试（排除 `frozen.continued_from`）。拒绝且未建立 Run 的尝试不阻挡后续真实重试，派生继续不能让失败原件取得学习资格。来源消费方仍检查定位 Run 的当前状态、Session owner、工作和权限；缺失或未接受不从拼接任务恢复。原时间和身份不因读取、继续或重试变化，不扫描 SDK 历史，不增加正文存储；Source Port 的 App 规则见记忆策略 §9.4。

`inputs.read(ref)` 先由 SDK 同 Session 的有界 InputBook 定位，再读该 Run 的原输入回执。当前 queued/withdrawn 优先于旧回执；未落定的直接补充仅可检查该 Session 唯一当前活跃 Run，记录缺失或已裁剪保持未知，不扫描历史。该定位不赋予读取或形成许可，产品 SourcePort 仍逐次核当前来源主人和用途。

分类形成查询沿现候选 `get` 窄口读取指定 scope/owner/id：确实不存在返回 undefined，当前权限拒绝、存储损坏和版本冲突保持原错误。列表未返回的候选只在精确 get 明确拒绝权限时从非本人形成视图排除；缺失或损坏仍阻断，不补写 ledger。本人管理沿原授权查看。

分类控制的原 Run 配方与当前设置取交集，读取和形成独立。本人管理不受分类禁读误挡；任务列表与候选计数/正文按读取限制，不能借来源用途标记换为形成权限。模型输入中的正式记忆按 task-read，待审候选按 read 与 form 共同检查，跨范围的最后一次等待之后再同步复核。新 Home 明确保存九字段，已有不完整 profile 拒绝，不转换旧配置。

SDK formation.items 明确确认 created/replayed 后，写主人只按原 slot 的 scope/owner、candidate_id/version 精确 get，完成同一次操作的登记；仍检查当前形成、来源、取消与版本。unknown 或没有候选引用不触发 get，外来 slot/后继版本拒绝。该 canonical 回执不加入新提炼上下文、不返回任务结果；read:off/form:on 仍能基于新授权原件形成，下一次提炼和任务不能读回旧候选。

`candidate_access` 只由 Host 写主人绑定：`formation-receipt` 固定已确认的 scope/owner/id/version；`proposal-check` 固定本次 operation_id 与 scope/owner，仅供提议的去重、来源合并和限额核查。普通列表、任务结果、提炼上下文和任意历史 get 不携带，不以 `source_use` 授予读取。桥只转交该受信字段，原 SDK 的逐条管理授权、来源与最终版本检查保留；Action、插件 callback 和模型均无赋值入口。

## C3 可信开场与同次派发

续聊的 `readOpening` 只认同 SessionIndex 中唯一未拒绝 Run 的 caller task；本人 raw 原件与 caller 开场分开。旧额外开场只从发送投影排除，raw 读取和导出不变；缺失或歧义明确拒绝，并提示查看原记录、显式新建会话后补充背景，不自动回落。`history-projected` 从同一事件投成可见 notice，重启不另建提示账。

新 child 的生成事实由 SDK493 本次新建 `onStarted` 固定到原父 attempt（准确父 Run、child Session/Run、caller-only 格式，无正文）；幂等已有项和恢复不补标。初始 caller 取唯一无补充标记的 prompt，peer/carried 不混入；子索引 task 只在原创建写入，不再从后续 user 回填。无子索引的只读 child 沿父事实和 SDK 原 replay 得精确 `continuation_task`，不新增公开 start 入口。raw `task` 仍可查看。列表仅以唯一且未 refused 的父 attempt 提供证明；旧无事实、重复父来源及缺字段或非数组的持久证明均为 unavailable，不封掉原始列表。

进程内 `beforeDispatch` 可返回同次同步收紧闭包；原 caller/Character、父 ALS 与 MCP 来源闭包求交后交给 SDK Node 最后 transport fence。启动 invocation 不延长到背景执行，线程闭包固定原 retained guard，Promise 型末次检查拒绝。独立有界推理/图片/TypeSafe 的 void guard 不据此宣称已有同步保证。定向回归为 `tests/prologue-session-opening.test.ts`、`tests/prologue-dispatch-fence.test.ts`、`tests/prologue-subagents.test.ts` 与 `tests/coding-continuation.test.ts`；真实模型、完整产品及用户验收另计。

B4 选中批量沿现 Memory capability 增加固定 `previewBatch` / `applyBatch` 窄口，只映射 SDK 原 `preview` / `mutateBatch` 的 disable/purge 与实际逐项回执。App 只收原身份、版本和回执；不新增 SDK、执行循环或恢复正文。固定选择、本人授权和遗忘接受由 Memory/Host 原主人负责。

会话归档与恢复复用同一 SDK Session/原 SessionIndex。`sessionLifecycle.read` 每次通过公开 open 读取当前持久状态，不加载执行恢复或 Run 正文；缺能力明确不可用。三个 plugin-only Action 核对原 caller 的 actor、项目、插件与安装，并保留原 withEffect 到实际 Host 提交。`unarchive` 委托原 SDK restore，和执行恢复不是同一动作，不新建 Session、不改记忆期限。

来源同步观察只覆盖本次 calls/Run 中实际来源 Session 的并集，在异步读取前捕获，任一匹配的原 Host Session 写开始即永久失效；恢复、后续检查和新调用不会刷新旧证明。仅保留活观察与在途写，原调用 finally/Runtime close 释放。最终同步检查组合现 Effects，覆盖 SDK canonical 文件写；不增加持久状态、授权缓存或新 Action。

Run 来源 frame 不以 start 返回 handle 作为结束：SDK 已发布 completed/failed/cancelled 终态的一次性订阅释放，兼容同步回放；启动拒绝和原 Runtime close 释放全部活闭包，close 后迟到的 caller 准备不能再登记或派发。calls 仍以原调用 finally 结束。

### 同 Run 的受控记忆展开

静态 Action 与 gateway 里的 Memory Action 只选择 canonical 身份，绑定到原 Run 的 SDK Memory control。助理的 `list-memories` 工具不经此路：它把本人当前生效记忆的 id、范围与正文作为工具输出交回，不选入 Run Context、不记为“用到”，免得一次列出把无关记忆带进本轮（2026-11-13 修正）；`remember` 的说明不再要求先列出，重复由写入门按同文判断。模型工具仅得到状态、预算和回执号；身份与正文由 SDK addressable Context 同源投影、统一计量和最终复核。只有能寻址记忆的一轮才开 addressable：带业务 gateway（遗忘、替换或目录里的 Memory Action），或冻结的 Action 里有 Memory 提供方的；其余各轮只收正文，不收用不上的身份（BL-1073）。可信 App receipt 的 queued/omitted 不下发给模型。取消、结束及关闭释放绑定；C3 的同步派发围栏继续执行。

助理明确按当前 Context 身份遗忘/替换时，目标定位同样使用 Host-only 显式读取资格；它不授予管理人身份，也不绕过冻结分类与当前分类、原工作、原操作和目标范围检查。未指向现有身份的新形成保持原路径。

## 选中资料的派发边界

Host-only disposeDispatch 与 L 的 SourceObservations 共用一份 activeRuns 释放集合：在 forAttempt 首 await 前登记，启动拒绝、SDK terminal、取消和 adapter.close 幂等释放；start 返回不是终态。派发 current fence 与既有授权 fence 同次求交，不新增网络执行核。

### Session 记忆管理薄桥

现 Memory capability 可选提供 `previewSessionPurge` 与 `purgeSessionTarget`：只映射公开 SDK Session selection、完整 scope/owner/kind/id/version 和原 operation tuple，沿同一受控调用，不靠普通管理读授予 purge-inspection。inspection 同时核当前绑定、原持久 Session owner 与 App 固定计划；未装配明确不可用。Session lifecycle 的可选 `readOwner` 只读原 App index，不 create/open/restore/Run；正常管理仍走 read，仅全部独立决定已接受的固定清理继续可用此 owner 投影与当前业务/安装/本人/项目复核求交。缺失或坏 owner 不猜，需对账；SDK purge 的 void 返回只在确认成功时报告 completed，不据缺失推断 already-absent。

Memory authority 桥对每个记忆操作只问 App 一次（`memory.authorize(caller, request, session?)`）：请求带操作、所触及的范围与所点名的条目，从不带条目的类别或正文。可信调用者从持久归属取，不从请求读。App 的答复可带只收窄的读取限制，由 SDK 逐条套用；答复的 `current()` 由桥包成 SDK 的 `revoked`，SDK 在该操作每次返回与提交前同步再问，复核时还核对调用者上下文未变。没有逐条答复、没有管理读与召回的另一条授权口。见 `tests/memory-authorize-per-operation.test.ts`（BL-1072、MEM-38）。

Capability discovery returns all matching providers with their full descriptions. The explicit `list-memories` tool returns complete entries in `items`. Use `next_cursor` and an optional `page_size` for further reads under the current caller.

Direct text inference collects the complete result within the JavaScript string representation. Image delivery honors explicit caller limits and the binary representation of each resource.

Native inference derives text and event budgets from the actual request’s max_output_tokens. Exceeding either envelope cancels the run and closes the session.
