# 调用链

状态：现行。对照 main（4d59cd4d）逐环节读码写成（2026-10-08）；链 4、5、8 此前没有逐环节记录，这次首次读码核对。凡写「已定」的，出处是 [防腐整理 spec](../../specs/archive/repository-anti-corruption/spec.md#10-42419-普查与路线2026-10-07) 里用户的决定（§1 的 10-07、10-08 各行与 §10 的 27 项决定表，下称「决定 n」）；已定而代码里还没做的，都标「目标」，并写明今天是什么样。本机的正式入口——桌面壳、浏览器页面、CLI、MCP 与助理——都直接落在常驻 Local Host，不经 `apps/server`（实验性服务端启动器，不属于 Desktop/npm 的正式产品入口）。

这份文档回答一个问题：一件事从入口走到落库，中间经过谁、带着什么身份、怎样被拒绝、留下什么痕迹。八条链路来自 `docs/prompts/repository-anti-corruption.md` §4.2，每条链一张环节表：

- **环节**：这一步做什么；**归谁**：代码在哪里，也就是出了问题找谁；
- **输入 → 输出**；**身份与权限**；**失败时**：真实的错误码或状态；**事件与记录**：这一步留下的东西。

文中引用的路径、能力 id、错误码都在代码里存在；行号不写，用符号名定位。

2026-11-11 补：§11 记四条横切链（统一输入、能力包、账号身份、证据合同）；§2–§9 的八条主链路与 §10 的例外登记不变。2026-11-14 补：§12 记工作记录的三条写入路（第 28 批）。
「现状与缺口」里的编号 `#n` 指 [平台逻辑复查](../../specs/archive/repository-anti-corruption/spec.md#11-平台逻辑复查2026-10-07补第一步按-goal-收窄的范围)，`W3-01` 这类编号指 [路线](../../specs/archive/repository-anti-corruption/roadmap-2026-10-07.md) 里的切片。

## 1. 先记住的五件事

1. **身份只来自调用上下文。** 每个入口先造一个 `ActionCallContext`（`packages/contracts/src/platform/actions.ts`）：`actor_id`、`project_id`、`audience`、`permissions`、可选的 `locale`、可选的 `allowed_actions`、`validate_authority`、`signal`。页面参数、MCP 参数、模型输出都不能填这些字段。`_meta` 里的 Runtime 会话 id 只用来做审计作者（`audit_actor_id`），不是权限。
2. **能力只有一条执行路径。** 页面、MCP、助理、Agent、工作流、插件 SDK 都经 `ActionClient.invoke`，到 `ActionService`（`packages/kernel/src/action-service.ts`）→ `CapabilityRegistry` → 处理器。入口只在「谁在调、看得到哪些、怎样呈现结果」上不同。例外集中登记在 §10。
3. **等待模型或外部服务的动作声明 `scheduling: "concurrent"`，写入前调 `beforeEffect()`。** 它复查注册实例、可用性、授权、权限和取消；调用结束后再调就抛 `actions.expired`。
4. **每次调用恰好结算一次；调用记录只写「谁调了什么、怎样结束」和错误码，不写内容。** 结算在 `ActionService.invoke` 与 `invokeSync`（`packages/kernel/src/action-settlement.ts`）：处理器的结果或失败，以及处理器之前的每一种拒绝（缺失、提供方变化、无权、输入不合、限流、宿主策略、同步入口自己的检查），都交给宿主的 `actionSettled` 钩子，拒绝带「处理器没跑」的标记。宿主自己的项目客户端（`LocalHost.invoke`）也走同一处；R8 删掉了不带 `action` 的 typed 宿主能力，没有第二条结算路。调用记录（`apps/local-host/src/action-call-log.ts`）每个命令记一行（含宿主自己调的命令），读取只在失败时记，`wait` 不记；被拒的调用（含处理器之前就被取消、撤权、停用的）也记一行，界面写「未执行」。硬规则「被取消、撤权、停用的调用不再写任何业务记录」只管业务数据；这一行是诊断行，只记谁、什么动作、结果与错误码，不记内容（输入、返回、动作给的错误信息都不记；用户 2026-10-10 决定，W3-01 B）；失败的读取同。只有处理器跑过又失败的命令照旧另存一句错误信息（至多 200 字，带合同校验错误码的只存到第一个「：」为止）。页面自己找项目可能没有的插件的区域（Feed、Inbox、Schedule、Artifacts）时，「未启用」是它要的答案，这样的拒绝不留行（内核的 `expectingRefusal`，页面侧是 `lookingForArea`；`tests/optional-areas-call-log.test.ts`），所以开页面不会在这里添一屏没人要求的行。这只管页面自己那一次调用在处理器之前的拒绝，而且只在它还没结束时：进入处理器时 `startHandler` 清空这个声明，调用结束时 `expectingRefusal` 把它关掉，处理器再调的、调用结束后才触发的计时器、流、子进程里的，被拒了照常记（`tests/action-call-log.test.ts`）。
5. **每次操作有一个调用编号（`call_id`）：调用记录的行带它；网页服务给每个请求、每次后台拉取和每个定时器各一个，答复在这次操作留了行时带它；助理和 Agent 的每一轮、定时任务到点跑的每一轮、命令行的每条命令、创作台生成的插件的每次调用，也各按操作给号，一轮的冻结记录带它。MCP 进程给收到的每条消息一个编号；界面上，调用记录和「设置 › 诊断」的每一行显示诊断编号，经共用请求助手显示的错误详情里也有（内联页面，和工作台主程序里已迁到助手的部分）；工作台里还没迁的部分（导航、Feed、插件挂载、助理底栏、放置、搜索）和插件客户端的错误详情还没有。** 内核给没带编号的调用补上：沿用此刻打开的作用域里的编号，没有就新生成（`packages/kernel/src/call-scope.ts`）；动作处理器和宿主能力处理器拿到的上下文里一定有，嵌套调用共用。网页服务（`apps/local-host/src/web-server.ts`）给每个请求打开一个作用域，请求里的所有调用共用这个编号；页面顺手启动的 Feed 拉取、30 秒定时器里的 Feed 拉取与 Schedule 的 tick、助理的两个定时器，每次各用自己的新编号，不借页面请求的编号（它们比请求活得久，也不是这次请求的内容）。一轮助理或 Agent 的编号在这一轮开始时定下：助理在 `assistantRoundActions` 开头取，Agent 在 `startAuthority` 里取，两处都是「此刻打开的作用域里的编号，没有就新生成」，所以人在页面发消息开的一轮、点「开始」开的 Coding 一轮与那次请求同号，助理的定时器和 Prologue 定时队列开的一轮是新号；定时任务到点跑的那一轮沿用 Schedule 那次 tick 的编号（`apps/local-host/src/plugin-agent-service.ts`）。工具调用在 Prologue 的运行循环里执行，不在开始这一轮的作用域里，所以这个编号显式放进每次工具调用的上下文，一轮的所有工具调用同号。这一轮的编号也写进它的冻结记录（`AgentRunView.frozen.call_id`，由 `AgentHost.start` 从启动权限交给适配器，适配器只读这里、不读 `agent.run.start` 的请求体，所以插件塞什么都不会成为一轮的编号）；决定（2026-10-10）是记在 Molis Work 自己的冻结记录里，不交给 Prologue，所以 Prologue 的运行元数据没有它；它与 `AgentToolActivity.call_id`（Prologue 给一次工具调用的 id）无关。命令行每条命令一个（`runV1CliScoped`），命令行进程没有调用记录，也不打印编号。ExtensionHost 里的插件调回宿主的服务时，宿主在这次调用当时的异步上下文里执行它（`apps/local-host/src/extension-host/extension-host.ts` 的 `HostCall.run`，用 `AsyncLocalStorage.snapshot()`），与调起这次操作的那个请求或调用同号。有界推理（`hostCompleteText`、`inference.completeTextResult`）没有运行记录可挂，不带编号：它总是某个动作处理器里的一步，那个动作的行带着编号。MCP 进程（`apps/local-host/src/mcp-server.ts` 的 `LocalMcpServer.handleMessage`）给收到的每条消息打开一个作用域，这条消息引起的所有调用共用它；经网关转发时，`invoke` 把它写进请求体的 `call_id`，常驻宿主就在这个编号下运行（不是网关那次 HTTP 请求自己的编号），写了行就在答复体里带回 `call_id`（成功与失败都带；转发进程不读响应头，`postToResidentHost` 只回状态与体），MCP 进程只在读到自己发出的那个编号时才把它给人看：失败时错误文本末尾的 JSON 里有 `call_id`，留了行的命令的结果在 `_meta["molis-work/callId"]` 里带它，读成功不留行，什么都不带（`apps/local-host/src/mcp-call-id.ts`）。网关只收这一种形状的编号：`invoke` 上一个小写 UUID，`discover` 上不许有，别的写法是 `actions.input_invalid`，什么都不做；客户端在 `_meta`、工具参数或请求头里自带的编号不读。没有打开作用域的调用，每个顶层调用各有一个新编号；一次性键 `x-molis-work-idempotency-key` 只在 HTTP 入口防重放、不往下传，它不是调用编号。调用记录里的每一行带编号（合并的行另存最近 20 个，按六个字符起的前缀找得到）；写下一行后内核的作用域记下「这个编号留了行」（`markCallRecorded`，`recordedCallId`），入口只给查得到的编号：JSON 答复在 `recordedCallId()` 有值时带响应头 `x-molis-work-call-id`，状态码 400 以上且体是带 `error` 或 `code` 的对象时，体里再加 `call_id`（`apps/local-host/src/call-id-response.ts`，经 `sendLocalWebJson` 与 `writeNativePluginJsonResponse` 两个出口；其余自己 `writeHead` 的答复不带，统一归 W3-02）。没留行的请求什么都不带：鉴权与一次性键的拒绝，读成功之后由路由自己判的 404。请求头里的 `x-molis-work-call-id` 不读，编号只由宿主给。界面显示编号：调用记录和「设置 › 诊断」的每一行（W3-01 F，见下面的「今天」），以及经共用请求助手显示的错误详情（错误里的「诊断编号」按钮，答复带编号时才有）：装了助手的内联页面（W3-10-1a：设置、项目设置、引导、选择页、侧栏独立页和创作台页），和工作台主程序里已迁到助手的部分（W3-10-1b：设置里的提示词、助理、记忆、诊断、常驻服务、项目与项目说明、Runtime 接入预览，设置目录；记忆页的错误吐司同）。工作台里这几处只显示文字、没有按钮：模型页的状态行、助理能力开关的弹窗、右栏的浏览器与文件、项目连接（助手的 `text`）。导航、Feed、插件挂载、助理底栏、放置、搜索（W3-10-2～4）和插件客户端（W5-04）的错误详情还不显示，那里的报错暂时仍要靠手抄答复头去追。
   - **目标（决定 5）**：Host 给每次调用一个编号，贯穿各入口与调用记录（W3-01）；界面报错的详情里显示它的短形式，叫「诊断编号」，可以一键复制；「设置 › 诊断」按诊断编号列出最近的调用。
   - **今天**：「设置 › 诊断」（`apps/workbench/src/settings-call-diagnostics.ts`）在本体安装状态、提示词与角色登记、助理与执行服务的账目、启动入口和常驻服务之上有一块「按诊断编号查找」：`?call=` 给诊断编号（六个字符起的前缀，不分大小写，截到 64 个字符），列出这次操作的每一行（`apps/local-host/src/web-call-diagnostics.ts` 读 `ActionCallLog.find`；合并的行显示被问到的那个编号，每行带所在项目和到该项目调用记录的链接）；没有给编号时列出各项目最近 20 条失败或未执行的调用；编号太短、查不到各有说明。「能力」页的「调用记录」每行显示诊断编号和复制按钮（`data-molis-call-id`，两处共用 `apps/workbench/src/call-row.ts`），宿主自己发的调用写「Molis Work」，不再标成「你」。复制：编号按钮只有一个复制入口，`data-molis-call-id`，由共用请求助手（`packages/ui-host/src/request-client.ts`）的点击处理对每个这样的按钮复制完整编号，复制后按钮文字变成「已复制」，不另弹提示，按钮上不再挂 `data-copy-value`（W3-10-1b）。页面挂在工作台的设置里时（平常的路径，页面自带的脚本不会执行）由工作台主程序开头的那份助手处理；设置页自己打开时（还没有项目）页上装着同一份助手；页上没有第二份复制脚本。页面答复在这次操作留了行时带编号（W3-01 C），经助手显示的报错详情里有「诊断编号」按钮（范围见 §1 第 5 条；手机与粗指针下是 44px 的目标，吐司里放不下时按钮排到消息下面，`DESIGN.md`「Focus and accessibility」与「Toasts, alerts and empty states」）；导航、Feed、插件挂载、助理底栏、放置、搜索和插件客户端的报错详情里还没有（W3-10-2～4、W5-04），在那之前要从响应头 `x-molis-work-call-id`、日志或调用记录里复制编号再来这里查。

### 入口对照

| 入口 | actor 与受众 | 权限从哪来 | 排队 | 错误怎样呈现 | 调用编号从哪来 |
| --- | --- | --- | --- | --- | --- |
| 页面（本机 HTTP） | `web-user`（`LOCAL_PERSON_ACTOR_ID`），`user` | 该页面的内置权限集，加上本项目运行中 Runtime 插件的已授 grant（`localWebActionContext`） | 项目串行队列 | JSON。Host 的分发器（`apps/local-host/src/native-plugin-http.ts`）按错误的 kind 给 HTTP 状态，响应体是 `{ error, code, details? }`（Todo、Pages、PPT、Dataset、Form、Lingguang、Workflows、Shelf、Jelly、Cognia、Functions、Assistant、Memory、AgentDefinitions 已是这样）；Runtime 插件的路由经 SDK 的 `bindPluginActionRoute`（`packages/plugin-sdk/src/routes.ts`）、Runtime 路由器自己的拒绝也是这样答；Feed、Inbox 和 Schedule 返回动作数据，Images 另有图片字节响应，出错同样由 SDK 的 `actionErrorResponse` 按 kind 答，请求体也在 `try` 里读（`readNativePluginJsonBody`）；读不出请求体的失败带码（`actions.input_invalid`、`actions.input_too_large`），由 SDK 回答 | 每个请求一个（`web-server.ts` 打开作用域）；答复只在留了行时带；分发器写出的每一份 JSON 答复（含按错误的 kind 推出的错误体）都经 `writeNativePluginJsonResponse`，带号规则一样 |
| 外部 Runtime（MCP） | `runtime:<runtime_id>`（无 Runtime 标识时 `local-mcp`），`mcp`；会话作审计作者 | 统一权限服务：本人在这个空间为客户端打开的开关（`client:use`），开着时读与普通写按空间默认放行，对外发送与删除要本人对这一个动作的允许 | 同上，经常驻 Host | 文本是一个 JSON，`isError: true`：带词条编号的失败，`error` 是词典里的话（宿主上次用的界面语言，决定 97）；另有 `code`、`text_key`；这次操作留了行时还有 `call_id` | 每条 MCP 消息一个（`handleMessage` 打开作用域）；经网关的由 MCP 进程在 `invoke` 的 `call_id` 里给，常驻宿主在同一个编号下运行；错误文本和留了行的命令的结果（`_meta`）带它，别的什么都不带 |
| 助理 | `web-user`，`agent`；`audit_actor_id` 为 `assistant:<work_id>` | 本工作范围内对 `agent` 开放、且人没关掉的动作 | 同上 | 工具结果里的文字；对界面是共同 `ActionError`，保留实际 owner 的 code/kind/details，失败 Send 的工作与修复入口放在 details | 一轮一个：`assistantRoundActions` 开头取，页面发消息开的一轮与那次请求同号，定时器和定时队列开的一轮是新号；工具调用显式带它 |
| Agent（Coding、定时任务、Character） | `agent:<runtime_id>`，`agent`；`runtime_session_id` 为宿主核过的这一轮会话，`audit_actor_id` 为 `agent:<runtime_id>:<会话>`；人点这一轮的建议执行的动作同样带 | Manifest 角色的精确 `action_tools` 或能力网关 | 同上 | 工具结果 | 一轮一个：`startAuthority` 在 `agent.run.start` 那次调用的作用域里取，Coding 的一轮与点「开始」的那次请求同号；定时任务的一轮沿用那次 tick 的编号；工具调用显式带它，冻结记录也带 |
| Runtime 内置插件（Coding、Git 等） | `web-user`（`LOCAL_PERSON_ACTOR_ID`），`user`（`apps/local-host/src/plugin-executor.ts` 的 `actionCaller`） | 安装时用户确认的 grant；`allowed_actions` 只含本插件 Manifest 声明的动作 | 同上 | 抛给插件代码 | 沿用调用它的那次操作的编号（嵌套调用共用） |
| 装好的代码包（创作台生成与外装，ExtensionHost） | 与 Runtime 内置插件同一个调用者（`apps/local-host/src/plugin-host-services.ts` 的 `hostPluginCaller`，第 113 批 X-2a） | 同上：安装时用户确认的 grant，宿主的服务与网关逐次检查 | 同上 | 宿主的 `ActionError` 保留码与种类跨进程交给 worker 里的插件代码（`apps/local-host/src/extension-host/marshal.ts`） | 同上：宿主交出的函数在调用它的那次操作的作用域里跑 |
| 工作流 | 沿用触发运行的调用者，Workflows 插件把受众改成 `workflow` | 调用者原有的权限 | 同上 | 步骤状态 | 内核补：沿用此刻打开的作用域里的编号，没有就新生成；比触发它的请求活得久的步骤拿到新编号 |
| 后台定时器 | 到期拉取（连同它触发的判断）：`web-user`，`user`，权限为本机用户的权限集（`LOCAL_OWNER_PERMISSIONS`）；Schedule 唤醒投递提醒或定时操作结果后的判断（项目运行环境打开时装配的触发器）：`workflow-events`，`workflow` | 前者是权限集，后者是触发器写死的权限串 | 到期拉取是 concurrent | 只记在来源状态与事件里 | 每次一个新编号：Feed 的每次拉取、Schedule 的每次 tick、助理的两个定时器各开自己的作用域；Schedule 到点跑的 Agent 一轮沿用那次 tick 的编号 |
| CLI（`molis-work v1`） | `web-user`（`LOCAL_PERSON_ACTOR_ID`），`user`，出处 `management`：Host 造的受保护审阅管理端口（`apps/local-host/src/management-action-client.ts` 的 `bindStandaloneReviewActions`／`residentManagementActions`），只开放 `project.approvals.request.read` 与 `project.approvals.request.decide` | 该审阅动作自己的权限，`allowed_actions` 钉在这两个平台审批动作上（旧 Goals 专用 CLI 命令与 `goal-callers.ts` 已随第 44 批删除） | 进程内的 `LocalHost` 队列（已连常驻宿主时转发） | 命令行 `错误: …` | 一条命令一个（`runV1CliScoped` 打开作用域），命令里的调用同号；命令行进程没有调用记录，不打印 |

## 2. 链 1：界面操作 → 事件 → 界面刷新

以 Todo「改状态」为例；其他内置插件结构相同，只是路由表和处理器不同。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面发请求 | 工作台使用[同源请求助手](../../packages/ui-host/src/request-client.ts)。隔离页经端口调用 `host.request`，父页按当前页面授权转交 | 请求只发往本页同源，使用 `no-store`。写操作带幂等键，助手只发一次 | 工作台使用与会话 cookie 绑定的 `x-molis-work-page-session`，不持有控制令牌。插件拿不到页面会话证明 | 失败的错误包含 `code`、`status`、`callId`、`body`。无响应的读取报 `ui_host.unreachable`，写入报 `ui_host.outcome_unknown` | 无 |
| 2 | 本机入口与防重放 | `apps/local-host/src/web-server.ts` → `authorizeLocalWebRequest`（`apps/local-host/src/web-http.ts`） | 请求 → 放行或拒绝 | Host 必须是回环地址；浏览器写 API 要求 Origin 与 Host 一致、与会话 cookie 配对的页面会话证明（`x-molis-work-page-session`，由 `apps/local-host/src/web-sessions.ts` 校验）常量时间比对相等、一次性键 8 到 200 位；本机非浏览器内部控制通道（CLI、MCP、桌面壳）则使用独立文件凭据 `x-molis-work-control-token`（`{home}/config/web-control-token`），两者按通道隔离、绝不下发给浏览器；账号读取另要同源 Fetch Metadata 与 Origin／Referer（`apps/local-host/src/web-http.ts` 的 `authorizeAccountRead`） | 403「本地控制请求校验失败」（`host.request_refused`：Host、Origin、令牌哪一项没过都是这一个答复，不说是哪一项）；400 缺键；409 `request.in_flight`；409「这次操作已经提交」 | 进程内键表（上限 4096 条），成功后记 complete；同一处为这个请求打开调用编号的作用域（`web-server.ts`），请求里的所有调用共用这个编号 |
| 3 | 项目解析 | `apps/local-host/src/web-routing.ts`（`resolveWebRequest`）、`apps/local-host/src/web-request.ts` | 路径 → 项目引用（`project_id` 加库路径） | 项目目录库（catalog） | 404「找不到这个 Molis Work 项目」；库文件不存在 404 | 无 |
| 4 | 路由分发 | `apps/local-host/src/web-request.ts` 的路由表（`apps/local-host/src/web-route-table.ts` 逐条尝试）依次调各个 handle…Http 处理函数；插件走 `apps/local-host/src/project-plugin-http.ts` 的 `handleProjectPluginHttp` 和 `PluginRouteRouter` | URL → 命中的路由表 | 项目由 Host 按路径绑定，query 和 body 不能覆盖 | 没命中就落到下一个处理器；Runtime 插件在本项目未启用时 403 `actions.plugin_disabled`（与动作层、Runtime 路由器是同一个码和同一句话） | 无 |
| 5 | 插件路由表 | 插件包，例如 `plugins/native/inbox/src/routes.ts`、`plugins/native/inbox/src/route-handlers.ts` | HTTP 参数 → 动作输入；动作结果 → HTTP 响应 | 无新增身份，只持有 `BoundActionClient`；请求断开时 `AbortController` 取消 | 路由表不映射状态：Host 的入口（`apps/local-host/src/native-plugin-http.ts` 的 `dispatchNativePluginJsonHttp`，Runtime 插件的路由是 SDK 的 `bindPluginActionRoute`）按错误的 kind 给状态，响应体统一是 `{ error, code, details? }`（`packages/plugin-sdk/src/errors.ts` 的 `actionErrorResponse`）；读不出请求体也走这里（`actions.input_invalid`、`actions.input_too_large`） | 无 |
| 6 | 绑定调用者 | `apps/local-host/src/local-web-actions.ts`（`bindLocalWebActions`、`localWebActionContext`） | → `ActionCallContext` | 权限 = 页面内置权限集 + 本项目运行中且 grant 覆盖的 Runtime 插件权限；带 `allowed_actions`。页面内置权限集只放行宿主自己登记、背后没有安装的提供方；Runtime 登记的提供方（内置的也一样）只按安装的 grant 进 `allowed_actions`，派发时用 `validate_authority` 重读 | `actions.forbidden`（授权已失效） | 无 |
| 7 | 项目运行环境与排队 | `apps/local-host/src/project-host.ts`（`MolisWorkLocalHost.actionClient`：默认每次发现或调用先 `prepareProjectPlugins`，保证本项目的 Runtime 插件和已安装的生成插件已启动、外部 MCP 已恢复；Host 自己调纯平台系统动作如项目指导读取时可传 `preparePlugins: false`（`actionClient(reference, false)`），无需先拉起插件；调用者的项目一致性检查和下一环的可用性策略照常）→ `apps/local-host/src/local-host.ts`（`LocalHost.actionClient`，内部 `enqueue`） | → 打开项目运行环境，排进队列执行 | 调用者的 `project_id` 必须等于所选项目；进入动作服务时先做宿主层可用性检查（`admit`，仍在队列与项目运行环境里）：项目是否启用该插件（`apps/local-host/src/project-action-availability.ts`）、`required_actions` 依赖、`required_scene` 的绑定 | `actions.scope_mismatch`；`actions.host_closed`；`actions.plugin_disabled` | 同一项目的命令串行排队；声明 `concurrent` 的动作和 `wait` 在队列旁执行；占住队列超过 20 秒，日志点名该能力（不含输入） |
| 8 | 动作服务 | `packages/kernel/src/action-service.ts`（`ActionService.invoke`）→ `packages/kernel/src/capability-registry.ts`（`CapabilityRegistry.invoke`） | 能力引用加输入 → 校验后的结果 | 可见性检查：受众、权限、`allowed_actions`、项目一致；`required_actions` 依赖也要可用；输入按 JSON Schema 校验 | `actions.missing`；`actions.provider_changed`；`actions.forbidden`；`actions.project_required`；`actions.input_invalid`；`actions.rate_limited`；`actions.timeout` | 无 |
| 9 | 处理器、领域、存储 | 插件或模块，例如 `plugins/native/todo/src/actions.ts` 的 `createTodoActionHandlers` | 输入 → 领域结果；写入在 owner 自己的库里 | 处理器自己再判断范围，例如 Todo 只让人自己的页面跨项目读（`todoAccess`）；异步等待后、写入前 `await beforeEffect()` | owner 自己的错误码，主人名开头、带 kind，用 `defineErrorCodes` 声明（例如 Todo 的 `plugins/native/todo/src/error.ts`：not_found、conflict、forbidden、invalid 几种）；已写入后输出不合合同仍照原样交给调用方，诊断调用记录里记下不合的位置（`output_mismatch`，决定 70） | 由 owner 决定：多数把领域事件写进库里的事件日志（例如成果库经 `LocalProjectDatabase.appendEvent`）；Todo 在输出里给 `change_id`，供撤销 |
| 10 | 结算 | `apps/local-host/src/project-host.ts`（`actionSettled`）→ `ActionCallLog` | 一次调用的结局 → 一行记录 | 无 | 记录失败不改变调用结果 | `{home}/logs/action-calls.jsonl`：谁、哪个能力、成功与否、错误码、这次操作的编号（执行过又失败的命令另存前 200 字；「未执行」的行与失败的读取只记错误码，不记内容）；每个命令一行，读取只在失败时一行，处理器之前就被拒的调用一行（标 `refused`，界面写「未执行」）；连续相同结局（10 分钟内）合并，只和最后一行合并；文件超过 2000 行时按类整理（执行过的命令最近 1000 行，其余最近 200 行），没有编号的旧行不读、整理时去掉；成功的命令还会通知搜索「这个提供方的内容变了」 |
| 11 | 响应与刷新 | 插件客户端脚本；`apps/local-host/src/plugin-refresh.ts` 与外壳 SSE 总线；`webViewCache`（`apps/local-host/src/web-view.ts`） | JSON → 页面更新；精准作用域失效 `invalidate(target)` → 单复用 SSE → 客户端 `host.onRefresh` | — | 页面显示 `error`；这次请求在调用记录里留了行时，答复带 `x-molis-work-call-id` 头，错误体（400 以上、带 `error` 或 `code`）里还有 `call_id`（`apps/local-host/src/call-id-response.ts`）；改用助手的页面用它的 `show`、`toast` 显示，错误体有 `call_id` 就多一个「诊断编号」按钮，点一下复制完整编号 | 成功命令触发已声明主题（默认 `self`）的精准 `invalidate(target)`，经单条复用 SSE 推送给订阅页面由 `host.onRefresh` 按插件自身刷新策略重读；不再依赖全局轮询或整页刷新；服务端渲染视图在相关写入后清缓存 |

**守住它的用例**：`tests/local-web-actions.test.ts`、`tests/local-host-actions.test.ts`、`tests/web-home-isolation.test.ts`。

**现状与缺口**

- 调用编号在内核和调用记录的行里有；页面请求与后台定时器按操作给号，答复在留了行时带号（W3-01 C）；助理和 Agent 的每一轮、命令行的每条命令、创作台生成的插件的每次调用也按操作给号（W3-01 E）；MCP 按消息给号（W3-01 D）；界面显示：调用记录里的编号和诊断页按编号查找已有（W3-01 F），经共用请求助手显示的错误详情里也有（装了助手的内联页面，W3-10-1a；工作台主程序里已迁的部分，W3-10-1b），导航、Feed、插件挂载、助理底栏、放置、搜索和插件客户端还没做（W3-10-2～4、W5-04）；错误只有一个模型：码是 `<主人>.<原因>`，状态由错误的 kind 推出，平台自己的码在 `packages/contracts/src/platform/action-errors.ts` 的 `ACTION_ERROR_KINDS` 里（W3-02）。Todo、文档类插件（Pages、PPT、Dataset、Form、Lingguang、Workflows）以及 Feed、Inbox、Schedule、Shelf、Jelly、Cognia、Images 已经走这个模型，不带映射函数，它们的错误类也没有了（码由各自的 `defineErrorCodes` 声明；宿主里 Jelly 读来源与上传文件、文字提取器的三个类也是，`status` 字段换成 kind）；Functions 以及 Host 的成果入口、项目引用和项目插件开关也已按 kind 答，Host 的几个错误类归到同一个 `ActionError`（W3-02 G2）；浏览器端的共用请求助手已经在 ui-host（W3-10-1a），装在不进 `/assets/` 的内联页面上，也是工作台主程序 `/assets/molis-work-workbench.js` 的第一段（W3-10-1b），设置一组、右栏、设置目录、后台任务和插件通知的请求已经经它发；工作台主程序其余的请求（导航、Feed、插件挂载、助理底栏、放置、搜索）和插件客户端的请求还没迁到它（W3-10-2～4、W5-04）。
- 步骤 4 是按顺序尝试的路由表（W5-07）：`web-request.ts` 写出目录外、项目里、项目运行时里三张表的顺序，条目分在它和 `web-catalog-index-routes.ts`、`web-project-platform-routes.ts` 里，`web-route-table.ts` 逐条尝试，每张表最后一条接住剩下的地址；哪个地址落到哪个处理器由 `tests/web-route-table.test.ts` 经公开入口钉住。新的内置插件只走 Plugin Runtime，不再往表里加条目。
- 不经 `ActionService` 的调用口已经没有了：R8 删掉了 typed 能力（`LocalHost.register` 的非动作分支），宿主项目客户端也走 `ActionService.invoke`，同样校验 schema、结算一次。
- [系统架构 §4](ARCHITECTURE.md) 写的「owner 提交后经 Durable Outbox 发布事件」是目标，不是现状（[BL-070](../../specs/BACKLOG.md)）：现在各 owner 在自己的事务里写自己的事件日志，没有统一的发布通道，消费方靠读 owner 的动作或轮询。

### 插件页面

1. [项目运行时](../../apps/local-host/src/project-plugin-stages.ts)按 Manifest 选取当前安装的贡献、视图和表面。预装与手动安装的主区走同一条路（129-6 ④a）：`readRuntimeStageData` 捕获每个显示插件正在运行的主人，`renderPartitionPluginStages` 放置；有包的安装（每个插件都是）的挂载点记它的页面地址 `/plugins/<UUID>?frame=workbench&installation=…`。本项目运行的成员没有提供声明的主区时，工作台在它的位置显示页面不可用的原因，不启动页面客户端；包读不出、撤下或库表待升级时，由[包宿主的卡片](../../apps/local-host/src/project-plugin-http.ts)（`installedPluginEntries`）代替这张。工作台调用 [`renderPluginFrameSurface`](../../apps/workbench/src/plugin-frame.ts)按声明放置挂载点，记录页面数据来源。只提供动作的插件没有页面挂载点。Local Host 不导入页面模块，也不生成插件正文。
2. 框可见时，[父页](../../apps/workbench/src/browser/plugin-frame/parent.ts)取页面投影（`/plugins/<UUID>` 的 JSON，同时发放页面授权），建立隔离的 `srcdoc` 和专属端口。投影给出包里的 `client.mjs` 与 `client.css` 的地址：都带文件摘要和本机 Host 的钥匙，由 [`handleInstalledPluginHttp`](../../apps/local-host/src/project-plugin-http.ts) 从安装记录运行的包读出、按摘要核对后只答框自己的加载（`Origin: null`；脚本是 script，样式以 `crossorigin` 链入是 style），`nosniff`。框的策略只按确切路径放行这两样；样式取的图片只来自 `data:`、`blob:` 与 Host 的 `/assets/`，字体只来自 `/assets/`，`@import` 只来自 `/assets/` 与这份样式自己的确切路径（C-04）。[子页](../../apps/workbench/src/browser/plugin-frame/child.ts)加载平台样式、包的样式及浏览器客户端。客户端读取 `host.view.initial`，只在自己的根内绘制。布局和加载提示由外壳管理。
3. 声明查询的舞台首屏和 `host.view.readData` 共用[舞台数据读取](../../apps/local-host/src/plugin-stage-data-http.ts)。查询按声明接收输入，读取前后核验当前安装和权限。结果只回到发起的挂载。隐藏暂停可见期间的工作，销毁时关闭端口、释放授权和监听。停用或撤权后，在途结果也不能交回页面。
4. [设置目录](../../apps/local-host/src/web-catalog-settings.ts)按声明列出独立设置页。选择有效项目并启用后按设置声明提供初始数据。静态概览及[通用表单](../../apps/workbench/src/settings-editor.ts)使用平台内置的框内程序。

### 右栏视图

1. 插件用 [`ui.views`](../../skills/molis-plugin-dev/elements.md#side-views) 声明 `slot: "side"`，在 `start` 返回对应贡献。[`UiViewRegistry`](../../packages/ui-host/src/view-registry.ts) 按可用插件解析视图。工作台的 [`sideEntries`](../../apps/workbench/src/plugin-catalog.ts) 取出右栏项，[页面渲染器](../../apps/workbench/src/shell-page-renderer.ts) 经 [`pluginSideTab`](../../apps/workbench/src/side-panel.ts) 转成与平台视图共用的 `SideTab`：底栏的一个工具和右边一列里的一块。
2. 主区发 `molis:side-open`。[`createSidePane`](../../apps/workbench/src/browser/shell/side-panel.ts) 解析目标，调用 [`withSidePane`](../../apps/workbench/src/tab-workspace-ops.ts) 的操作更新 `state.side`（开着哪几块、顺序、折叠、最近用过的、宽度），再按可用高度决定哪几块先收成标题（[`foldForRoom`](../../apps/workbench/src/browser/shell/side-fit.ts)）。移动已有标签走下方的[对象挂载](#对象移位与嵌入)。
3. 项目请求进入 [`sideViewRoute`](../../apps/local-host/src/web-project-platform-routes.ts)。[`renderSideViewDocument`](../../apps/workbench/src/side-view-document.ts) 查找有效视图，通过 [`runtimePanelView`](../../apps/local-host/src/project-plugin-stages.ts) 绑定当前安装的贡献和表面。[工具页](../../apps/workbench/src/browser/shell/side-view.ts) 每次挂载时向所在右栏问一次当前位置，随即挂插件隔离框。显示与隐藏见[视图生命周期](../platform/UI-PLATFORM.md#原生客户端生命周期)。
4. 同源工具页的[转发桥](../../apps/workbench/src/browser/shell/side-bridge.ts)只接收直接父页的指令。工作台用 [`sideFrameFrom`](../../apps/workbench/src/browser/shell/pane-messages.ts) 核对源与实际工具窗口，`sideForward` 只转发登记的事件。跟随对象时，[`bindSideContext`](../../apps/workbench/src/browser/shell/side-panel-context.ts) 按工具窗口和 `context_epoch` 把命令交给当前聚焦的根；人在这个工具里按下的命令带 `focus: true`，键盘焦点随它交给页面。[插件桥](../../apps/workbench/src/browser/plugin-frame/messages.ts) 经端口投递。回执须匹配请求、对象及仍在原窗格和标签的根，且只回到原工具一次。拒绝用例见 [S-30](security-invariants/S-30.md)。
5. 写动作声明的 `invalidates` 或 `services.ui.invalidate` 经[宿主刷新服务](../../apps/local-host/src/plugin-refresh.ts)进入 `/api/events`。工作台 [`pageRefreshTransport`](../../apps/workbench/src/browser/plugin-frame/view.ts) 核对页面授权并转发匹配通知，插件通过 `host.onRefresh` 重读受影响的内容。

### 工作台目录

1. 插件在 Manifest 的 `actions` 声明 [`defineDirectoryListAction`](../../packages/contracts/src/platform/workbench-directory.ts)，用 [`bindDirectoryListHandler`](../../packages/plugin-sdk/src/directory-list.ts) 绑定。平台按输入输出类型认这个动作，不认插件名。
2. 目录打开时，[`mountDirectoryList`](../../apps/workbench/src/browser/shell/directory.ts) 把每个窗格眼前页面的插件发给 `POST /api/directory/list`。Host 以本人身份逐个调用，词条换成当前语言后返回；一个读不出来只影响它自己那一组。
3. 行由 [`renderTextDirectory`](../../packages/design-system/src/primitives/workspace-frame.ts) 统一画。点行走 `openItem` / `openBehind` / `openBeside`，点组名打开插件主页面。
4. 写动作的 `invalidates` 或 `services.ui.invalidate` 经 `/api/events` 到达后，开着的目录重读；目录关着时不读。

### 对象移位与嵌入

同一工作台文档内，[`createClones` 的 `mountObject`](../../apps/workbench/src/browser/shell/pane-clones.ts) 接收宿主选定的容器、目标、位置键和打开原因。宿主核对目标所属插件和表面，返回 `root`、`ready`、`setVisible` 与 `dispose`。以下是三个入口。

| 用户操作 | 工作台怎样选定对象 |
| --- | --- |
| 在主区打开或分屏 | [窗格布局](../../apps/workbench/src/browser/shell/tab-workspace-panes.ts)在 CSS Grid 中为标签选根。双开可从模板创建独立副本，各有自己的位置、页面授权与端口。分屏或合并时，同一窗格重画的[撤销按钮](../../apps/workbench/src/browser/shell/plugin-tab-groups.ts)沿用原到期时间。[标签栏](../../apps/workbench/src/browser/shell/tab-workspace-strip.ts)到期只移除按钮、重算宽度。原焦点所在的控件消失时，焦点回到当前可见的覆盖页、标签或组头。 |
| 移到右栏，再移回 | [`moveToSide`、`showSideObject` 和 `moveToMain`](../../apps/workbench/src/browser/shell/tab-workspace-plugins.ts)沿用原标签 ID。已挂载的同一标签用 `moveBefore` 移动活节点，保留编辑与端口。刷新后按声明和保存的目标重新挂载。对象已删除或插件已移除时显示相应占位。 |
| 在页内查看另一个对象 | `host.view.embed` → [`childEmbeds` 经调用页端口发给 `pageEmbeds`](../../apps/workbench/src/browser/plugin-frame/embed.ts) → 校验同项目目标和调用页授权 → 为该占位分配独立位置并直接 `mountObject`。目标插件用自己的授权，成果固定版本走自己的片段请求。就绪后复核页面授权、槽位与挂载仍有效再开放交互。失败、关闭或撤权释放对应挂载，旧结果不能关掉新目标。 |

[`prepareSurface`](../../apps/workbench/src/browser/shell/editing-graph.ts) 把选定的根交给 [`createDeferredClients`](../../apps/workbench/src/browser/shell/deferred-plugin-client.ts)。加载器按根暂存选择与记录请求，就绪后核对位置再交付。[父端](../../apps/workbench/src/browser/plugin-frame/parent.ts)在握手时核对实际框窗口、不透明源、本次挂载的随机值和端口。[子端](../../apps/workbench/src/browser/plugin-frame/child.ts)通过本次端口接收选择，先更新 `host.placeKey` 再向根投递 `molis-work:select-item`。启动恢复的空选择不能抹掉已有目标。[`open-record`](../../apps/workbench/src/browser/plugin-frame/open-record.ts) 用请求编号关联回答，取消或释放后旧回执无效。窗口消息不能代替对象端口。

恢复已打开的主标签时，[外壳](../../apps/workbench/src/browser/shell/slow-surface.ts)在框后保留静止的加载环。[框文档](../../apps/workbench/src/browser/plugin-frame/document.ts)在正文隐藏时保持透明，收到可见状态后随正文一起绘制底色。收起[侧栏](../../apps/workbench/src/browser/shell/side-panel.ts)后，如果浏览器又把焦点交给已收起的框，外壳把焦点送回侧栏开关。

工作台不再通过查询串向插件传递位置和选择。嵌入页的 `host.search` 为空。[Feed](../../plugins/native/feed/src/browser/stage.ts) 按位置保存筛选，[Goals](../../plugins/native/goals/src/browser/factory.ts) 接收对象与视图，[灵光](../../plugins/native/lingguang/src/browser/commands.ts) 接收记录与选择并在[读取完成时](../../plugins/native/lingguang/src/browser/load.ts)核对目标和位置。

两份副本、移动与迟到恢复、嵌入中途关闭或撤权见[位置与嵌入用例](../../tests/plugin-place-key.e2e.test.ts)。[原处卡片与定位](../platform/UI-PLATFORM.md#原处卡片与定位)说明占位如何跟随页面。[工作台构建与调试](../../apps/workbench/README.md#浏览器模块与调试)列出实际交付的入口。

### 项目的第一页与当前事项（第 37 批）

- **项目首页。** 单一声明式块排法首页由 `horizontal/surfaces` 驱动（`surfaces.home-layout.*`），项目库按人一行保存 `home_layouts`，每个已启用插件自动按 Opt-In `overview` 呈现一块（新装插件默认排到末尾并显示），支持在「调整」中改序、隐藏/显示、切换行/卡与即时撤销；数据刷新走 `invalidate(target)` → 单复用 SSE → `host.onRefresh`。 · [呈现组合](../../horizontal/surfaces/src/home.ts)
- **事项。** 左下「项目」面板把选择送到项目受保护入口。服务按调用者权限执行主线动作，`horizontal/mainline` 保存事项容器、引用与排列；来源的名称、完成态和呈现由声明该来源的插件读取。工作台按项目与事项保存页签、草稿、焦点和右栏。助理把在这件事项下开的对话记上 `work_item_id`，输入栏清除范围只改变本条发送。已开始的工作沿原会话或任务引用读回。[主线合同](../../specs/work-mainline/spec.md) · [切换器](../../apps/workbench/src/browser/mainline-switcher.ts) · [项目读取入口](../../apps/local-host/src/mainline-view-http.ts) · [助理输入](../../apps/workbench/src/browser/assistant/composer.ts)

## 3. 链 2：外部 Runtime 经 MCP → 逐客户端授权 → 同一条业务路径

唯一的对外 MCP 进程是 `molis-work-mcp`（`apps/desktop/launchers/mcp/server.ts`）。正式的 stdio 进程里，动作经本机网关（`/api/internal/action-service`）转给同一个 Home 的常驻 Web 宿主执行；连接工具（`context.*`）、管理工具（`management.invoke`）、命令行装插件（`plugin.install`）与在线快照（`home.snapshot`）也经这同一个地址、以请求体 `operation` 区分，转给常驻宿主执行（见步骤 7、8）；本机只有这一个内部地址，不在 stdio 进程内直接打开可写目录库或项目库。仅测试、嵌入或显式指向未登记的独立数据库时才在进程内用 `LocalHost` 执行。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 协议 | `apps/mcp/src/protocol.ts`（`handleMcpMessage`）、`apps/mcp/src/stdio.ts` | JSON-RPC → tools/list、tools/call | 取 `_meta` 里的会话 id（键名 molis-work/sessionId、`threadId`、`sessionId`），作为审计作者；个人空间另按这个客户端自报的会话号匹配本人给的“仅这次对话”授权（步骤 3）；`_meta` 里自带的调用编号不读，编号由宿主给（`LocalMcpServer.handleMessage` 给每条消息一个） | 未知方法 -32601；工具失败 `isError: true`，文本里的 JSON 在这次操作留了行时带 `call_id`；发现抛错、第 2 步没有降级成只剩连接工具时（如常驻服务拒绝控制令牌、监听方证明不了是这个 Home）：tools/list 回一条 JSON-RPC 错误 -32603，文本与工具失败同一种写法，进程继续答后面的请求，这次请求被取消时不回（`apps/local-host/src/mcp-request-lifetime.ts` 的 `handleLocalMcpRequest`） | 不主动发 tools/list_changed；结果的 `_meta["molis-work/callId"]` 由宿主给，只在留了行时有 |
| 2 | 装配与实时发现 | `apps/local-host/src/mcp-server.ts`（`LocalMcpServer.ensureCatalog`）、`apps/local-host/src/mcp-catalog.ts` | 每次 tools/list 重新发现 → 平台工具加已授权且可用的动作 | 两层目录的调用条目保留精确授权但暂不可用的动作，tools/list隐藏；两家提供方的同名动作（或占了平台工具名的动作）只给撞名的那几个改名为带提供方的 `<provider_id>.<动作>`（经同一套清洗与哈希，`actionMcpToolNames`），描述写明提供方，tools/list 不因撞名失败（第 113 批 W1-f） | 常驻服务离线时只剩连接工具；等待本人确认个人空间时仅列连接工具，并在结果的 `_meta["molis-work/personal-access"]` 返回 `mcp.personal_confirmation_pending` 和等待提示 | 无 |
| 3 | 客户端授权 | `apps/local-host/src/mcp-action-client.ts`（`authorizeMcpActions`）、`apps/local-host/src/mcp-client-calls.ts` | 目录 + 统一权限服务此刻的回答 → 带 `allowed_actions` 的上下文 | 外部客户端由本人打开空间开关（`client:use`，主体 `mcp_client:<id>`）；个人空间也接受本人原地确认卡上的“仅这次对话”，只在该客户端自报的同一会话号下生效；开着时读与普通写按空间默认放行，对外发送与删除要本人对这一个动作的长期允许（C-08），本人关掉的动作是明确拒绝；不钉版本、提供方或权限集；不需权限、又不是删除或对外发送的系统动作无需授权记录；内置 Agent（`agent:*`）没有开关；每次发现与调用都重新问 | `mcp.action_revoked`；`mcp.permission_revoked` | 设置页改动写进统一权限服务的 `permission_grants`，并记 `grants.mcp` 工作记录 |
| 4 | 跨进程转发 | `apps/local-host/src/action-gateway.ts`（`LocalActionGatewayClient`，请求经 `apps/local-host/src/resident-host-request.ts` 的 `postToResidentHost`）→ `apps/local-host/src/action-gateway-http.ts`（`/api/internal/action-service`，按请求头 `x-molis-work-operation` 分派：先认出操作，再按该操作原来的上限读请求体，请求体的 `operation` 须一致） | `discover`、`discoverOne`、`invoke` → 常驻 Host 的同一 `ActionClient`；`invoke` 带这条 MCP 消息的编号 `call_id`，`discover` 与 `discoverOne` 不带 | 网关挂在链 1 的步骤 2 之后：回环、令牌（读自 Home 的令牌文件）、一次性键；Home 标识和 Host 实例标识必须一致；拒绝项登记在 `docs/system/SECURITY-INVARIANTS.md` 的 S-07 | `actions.service_unavailable`（Home 里没有令牌、没有进程在听；`discover` / `discoverOne` 时连接中断或回复不完整也是）；`actions.delivery_unknown`（`invoke` 的连接在请求发出之后中断，不自动重发）；`actions.host_replaced`；`actions.home_mismatch`；`actions.input_invalid`（分区号两端有空白、`invoke` 的编号缺失或不是 UUID，或 `discover` / `discoverOne` 带了编号） | 常驻 Host 在这个编号下写调用记录；答复体在写了行时带 `call_id`（失败的体里也有），响应头 `x-molis-work-call-id` 同号 |
| 5 | 分发 | `LocalMcpServer.callToolResult` 按目录条目的 `source` 分三路 | 工具名 → 动作 / 连接工具 / 管理工具 | `assertMcpToolAllowed`（`apps/local-host/src/mcp-authority.ts`）：工具必须在当前调用条目里；已授权但暂不可用的动作仍交给Host判并留诊断行，Runtime受众只用连接工具和已授权动作 | `mcp.tool_unknown`；`mcp.tool_disabled`；`mcp.authority_denied`；`mcp.connection_incomplete` | 无 |
| 6 | 动作路径 | `apps/mcp/src/action-tools.ts`（`createActionMcpPorts`）→ 链 1 的步骤 7 到 10 | 工具参数 → `ActionClient.invoke`；非对象输入用 `input` 包一层，输出用 `result` | 上下文由传输层绑定，受众强制为 `mcp`，参数和 `_meta` 不能改身份、项目、权限；`authorship: "session"` 的动作必须有稳定会话，否则 `kernel.runtime_identity_missing`（动作服务在派发处检查，经包装动作发起的嵌套调用同样） | 与链 1 相同的 `actions.*`；`actions.mcp_unavailable` | 同链 1 |
| 7 | 连接工具 | `apps/mcp/src/runtime-context-tools.ts` | 7 个连接工具（解析、绑定、解绑、拒绝建议、新建并绑定、列项目、删项目）→ 生产 stdio 经 `apps/local-host/src/mcp-context-client.ts` / `mcp-context-gateway.ts`（网关的 `context.*` 操作）调常驻 Host 的原 handlers 与 Catalog，删除交唯一 `ProjectDeletionService` | 身份来自 MCP 宿主与会话：5 个写入工具的操作者是宿主记下的 MCP 客户端与 Runtime 会话（`runtime:<runtime_id>:<会话>`，宿主没有声明稳定会话时只有 `runtime:<runtime_id>`，`apps/local-host/src/mcp-event-identity.ts` 的 `runtimeConnectionIdentity`），Home 令牌信任持令牌进程提供的 Runtime/Session/panel 元数据，Host 由原 identity 工厂构造 actor；工具参数带身份字段被 `mcp.unexpected_field` 拒绝；另核 Home、实例、生命周期和取消 | `actions.service_unavailable`（常驻 Host 缺失，不回落本地）；`mcp.context_host_missing`、`mcp.unexpected_field`、`catalog.project_terminal_live` 等 | 目录库自己的记录 |
| 8 | 管理工具 | `apps/mcp/src/tool-dispatch.ts`（`dispatchMcpProjectTool`） | 只有 `review_request`／`review_decide`（第 44B 批删掉插件声明的管理工具，含 Goals 的 `initialize`），经网关的 `management.invoke`（`apps/local-host/src/management-action-gateway.ts`）转给受保护决定服务，再调原插件的查询或写动作 | 仅 `management` 受众可用；Host 从当前入口固定本人、项目、安装和出处，审批只接受原请求版本、选项与操作键 | `mcp.authority_denied`、`actions.conflict`、`actions.expired` | 平台决定与原 owner 业务效果同事务 |

个人空间的确认卡接在步骤 3、4 和 7。动作网关按目录返回的分区号构造调用方。常驻和嵌入 Host 绑定时先认分区、检查稳定会话；目录默认或缺会话号返回 `work.context.personal_session_only`。有效绑定或动作发现遇到未答复的客户端，Host 排一张卡并返回 `mcp.personal_confirmation_pending`；缺权限服务返回 `actions.service_unavailable`。本人页面（含设置）收到 attention 变更，读取 `GET /api/attention` 的 `personal_access`，通过 `POST /api/settings/mcp/personal-access` 回答。长期允许或拒绝写入权限库，拒绝后再次访问返回 `mcp.action_revoked`。会话允许只进 Host 内存，重启失效，在权限页按授权编号撤回。过期、重放或会话不符的答复返回 `mcp.grant_invalid`。

**守住它的用例**：`tests/security-invariants-mcp-personal-binding.test.ts`、`tests/action-mcp.test.ts`、`tests/action-mcp-stdio.test.ts`、`tests/action-gateway.test.ts`、`tests/mcp-action-grants.test.ts`、`tests/security-invariants-mcp-client-switch.test.ts`、`tests/mcp-action-catalog.test.ts`、`tests/production-action-mcp.test.ts`。

**现状与缺口**

- 步骤 7 的删项目与网页的删项目走同一份 Host 删除服务（`apps/local-host/src/project-deletion-service.ts` 的 `ProjectDeletionService`，W2-07 已做）：项目有终端还活着就拒绝（`catalog.project_terminal_live`，网页是 409），然后释放项目的运行环境，再由目录删除；设置页（`apps/local-host/src/web-project-deletion.ts`）与 MCP 都只是它的入口，操作者由入口给（设置页是本机这个人，MCP 是宿主记下的 MCP 客户端与 Runtime 会话；原命令行 `demo` 子命令已退役）。终端和运行环境属于常驻 Host，生产 stdio MCP 的删除经 `apps/local-host/src/mcp-context-client.ts` / `mcp-context-gateway.ts`（网关的 `context.*` 操作）调这里的同一服务；没有常驻 Host 或没有控制令牌时是 `actions.service_unavailable`，stdio 不开本地可写 Catalog、不在自身进程执行删除。传输由 `apps/local-host/src/resident-host-request.ts` 统一完成：数字回环、控制令牌、Origin、一次性键、不跟随重定向；输入 closed shape、Home、实例与生命周期均核对。持 Home 令牌的本机转发进程提供独立 metadata/protocol 里的 Runtime、Session、panel，Host 由原 identity 工厂构造 actor，工具参数不能声明身份。拒绝、断连或结果未知不回落，也不自动重发。context 通道以 SDK 的 `actionErrorResponse` 按 kind 答状态，保留主人 code/message/details；终端仍活着为 409 `catalog.project_terminal_live`，跨 Home 为 403 `actions.home_mismatch`，过期实例为 409 `actions.host_replaced`。设置页的路由由 `sendDeletionFailure`（`apps/local-host/src/web-project-deletion.ts`）答：状态与正文由失败的种类决定（SDK 的 `actionErrorResponse`，与别的出口共用 `respondLocalWebRefusal`）——终端还活着是 409 带 `catalog.project_terminal_live`，项目不存在是 404 带 `catalog.project_not_found`，删除键冲突是 400 带 `catalog.deletion_idempotency_conflict`；不是 ActionError 的失败重新抛出，由宿主的未处理答复记日志并答 500 带诊断号、不写原文。另一个 Home 的 Host 仍先被共同控制令牌门拒绝：403 `host.request_refused`；MCP 在原受保护传输遇到它就原样报错。已定（决定 7）：宿主设置里的写入仍只走本机管理 HTTP，其中只有删除项目与 MCP 的删除统一。删除时别的主人存在 Home 里的该项目数据，已定由各主人一起清、可重试：`ManagedProjectDeletion`（`apps/local-host/src/managed-project-deletion.ts`）的清理端口 `ProjectDeletionCleanupPorts` 仍只有会话绑定和面板两项，那是目录自己的事实；别的主人经 `ProjectDeletedHooks`（`apps/local-host/src/project-deleted-hooks.ts`）登记自己要清什么，目录提交后逐个运行，每个主人在删除收据里一步（目录库表 `project_deletion_steps`）；各主人的声明方式有三种：插件的分区独立库（`databases.partition`）由平台在项目的插件实例停掉之后整个删掉，确认框文字写在它的 `deletion`，插件不跑自己的代码，目录条目上不再有 `project_data`，宿主自己的模块导出 `ProjectDataDeclaration`（Characters、Functions、成果库的大文件原件，宿主逐个列出，不点名表），运行服务里登记的主人（插件创作台、助理、记忆、搜索）；某一步失败，或这个进程没有那项服务，回执保持 pending，用同一个删除请求重试，运行中的 Web 服务也会接着做完。项目默认位置（`outputs/<项目>`）里的文件不归哪个主人：只有设置页的路由从请求里读 `output_files`（`keep` 或 `delete`，缺省 `keep`），MCP 与卸载程序在展开请求之后写死 `keep`；人选了删时，`ManagedProjectDeletion` 在收据里自己加一步 `project-output`，不登记成主人；选了删时 `ProjectDeletionService` 在释放运行环境之前先查项目没有运行或排队的任务（`catalog.project_task_live`），路径只由可信 Home 推导（S-102）。
- 步骤 7 的 5 个写入工具已不读 `actor_id` 参数（决定 6，W2-07）：schema 里没有它，带了会被 `mcp.unexpected_field` 拒绝，什么也不写；操作者是宿主记下的 MCP 客户端与 Runtime 会话。
- 步骤 8 的管理工具已收敛为平台通用的审阅决定入口（`review_request`／`review_decide`，调用平台审批动作 `project.approvals.request.read` 与 `project.approvals.request.decide`，第 44B 批删除原 Goals 专用管理工具）。当前 Home 已登记的数据库经网关的 `management.invoke`（`apps/local-host/src/management-action-gateway.ts`）转发给常驻 Host，别名归到目录登记路径，不在转发进程打开项目。非目录数据库保留原 `client(reference).withScope(() => undefined)` 的库/项目绑定 IO；未连接的目录项目保留进程内执行，明确拒绝、取消或已送出而结果未知不回退。真正进入动作的命令与拒绝各一条动作结算，无 typed 行；传输未知字段、工厂身份/authority 拒绝在 invoke 前结束，可无动作行、无编号，不制造记录标记。每条消息的编号由 Host 给，结果 `_meta` 或错误里的编号只在真实行保存后出现。
- `authorship: "session"` 只管外部 Runtime 客户端：MCP 入口（步骤 6）发现客户端没有稳定会话，就在它的调用上下文里标出 `runtime_session_missing`，动作服务在派发处拒绝这样的调用去调声明了该字段的动作，所以 `home.actions.execute`、工作流步骤这类包装动作发起的嵌套调用也一样被拒；助理和 Agent 不经这条检查，作者由宿主给（见 [action-architecture §3 复核](../../specs/action-architecture/spec.md)）；接续服务器的跨设备成员（`runtime:cross-device:<成员>`）也不在此列：它不是 Runtime 会话，成员 id 本身就是稳定的作者（`isExternalRuntimeClient`）。

## 4. 链 3：助理与 Agent

对话 → Agent Host → Prologue → 工具调用 → 动作服务 → 副作用前复查 → 结果与运行记录。模型调用的一般规则和有界推理的链见 [Prologue AI 手册](../platform/PROLOGUE-AI.md#3-call-chains)，这里写助理这一条。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面发送 | `apps/workbench/src/browser/assistant/send.ts` → `apps/local-host/src/assistant/assistant-http.ts`（`/api/assistant/send`） | 文字、材料、`request_id`（页面自己写的话另带 `written_by: "page"`，路由只认这个值）→ 一次 Send | 链 1 的步骤 2 到 4；项目只决定新工作的范围 | 共同 `ActionError` 按 owner kind 给状态；`assistant.not_found` / `assistant.expired` 404、scope 403、冲突类 409，其余助理业务拒绝 400；Memory 拒绝保留 `memory.*` 及其 kind；未知内部异常 500 / `actions.execution_failed`。失败的工作与修复入口在 `details.work` / `details.action` | 无 |
| 2 | 去重与建工作 | `AssistantService.send`（`apps/local-host/src/assistant/assistant-service.ts`） | `request_id` 先认领 → 新建或取回工作 | 同一 `request_id` 只执行一次，重复请求返回第一次的结果。新工作记录交办材料指明的对象（`origin_material_id`）或已加入的页面对象为来源；运行时受理后才记录本次材料关系 | 失败时释放认领，未发出的话留作草稿 | 助理在 [Home 块](HOME-DATA.md) `home/home.db` 中写入工作、材料、关系 |
| 3 | 派出一轮 | `AssistantDispatch.dispatch`（`apps/local-host/src/assistant/assistant-dispatch.ts`）→ `horizontal/agent-host/src/index.ts`（`AgentHost.start`） | 任务、材料、`action_gateway: true`、预算 → 一个运行句柄 | Host 从插件声明冻结角色；核对工作区方式、会话归属（项目、插件、安装、actor 必须一致）与本轮 SDK 执行预算 | `assistant.needs_check`；`agent.role_not_declared`、`agent.capability_unavailable`、`agent.session_unknown` 等 | 助理记下这一轮（`addRound`）；Prologue 持久保存运行；这一轮的冻结记录带它的调用编号（`frozen.call_id`） |
| 4 | 授权来源 | `apps/local-host/src/assistant/assistant-round-actions.ts`（经 `UnifiedPermissionService` 收口） | → 每次调用重新计算的上下文 | 本工作范围内对 `agent` 开放的动作，减去人关掉的；`validate_authority` 在每次派发时重读目录 | `assistant.action_revoked` | 无；每次调用的上下文都带这一轮的调用编号 |
| 5 | 模型与工具循环 | `horizontal/agent-host/src/adapters/prologue-run.ts`（由 `prologue-node.ts` 组合）、`horizontal/agent-host/src/adapters/prologue-action-tools.ts` 和 `horizontal/agent-host/src/adapters/prologue-action-gateway.ts` | 模型提出工具调用 → 角色冻结动作工具，或网关工具 `find-capabilities`、`read-capability`、`change-capability`、`change-reversible`、`suggest-action`；本轮已冻结材料的 `knowledge.read` 与 `materials.read` 续读经 `withPinnedKnowledgeRevision` / `assertPinnedMaterialResult` 强制钉在开始时的 `read_revision`（S-41）；引用片段、快照和固定版本的选择读的是它自己那一版，不钉原文件，助理的选择也不钉（`pins_round: false`） | 每次调用都重新读目录；写入工具与读取工具分开；只读角色不能用写入工具 | `actions.missing`（不再提供就明说，不换别的能力）；`actions.gateway_mismatch`；`agent.pinned_revision_mismatch`（续读试图覆写或中途资料已改版）；写入已发出未结束报 `actions.outcome_unknown` | 无 |
| 6 | 人的确认 | `horizontal/agent-host/src/reviews.ts`（`AgentReviewQueue`）、`horizontal/agent-host/src/adapters/prologue-approvals.ts`；`AssistantOutcomes.decide`（`apps/local-host/src/assistant/assistant-outcomes.ts`） | 一条待审写入 → 允许或拒绝 | 批准是一次性的；拒绝、撤回或执行方已关闭的待审不能换个入口变成许可；声明了撤销、人没设成每次确认的写入可免确认（`directEligible`） | `assistant.scope`（确认不属于这项工作） | 回执记录是否真的发生；拒绝会转告模型「没有执行」 |
| 7 | 进动作服务 | `assistantRoundActions` 的 `invoke` → `LocalHost.actionClient` → 链 1 的步骤 7 到 10 | 工具调用 → 动作结果 | 受众 `agent`；`beforeEffect` 在写入前复查注册实例、授权、取消 | 同链 1；`actions.cancelled`（停止时还没发出） | 调用记录里这行的受众是 `agent`；成功的命令在助理库登记撤销和结果对象的关系（`recordResult`、`recordUndo`） |
| 8 | 结果与跟进 | `AssistantService.read` / `list`、`AssistantNotices.notice`；后台任务 `AssistantJobs`（`apps/local-host/src/assistant/assistant-jobs.ts`）→ 工作图的 `follow`（`horizontal/agent-host/src/adapters/prologue-work-jobs.ts`） | 运行视图 → 工作面板；后台任务按 `background_job` 声明，在工作图的根下记一步，由宿主的等待结束（spec prologue-adoption §6.0o） | 读取走人的上下文（`scopeActions`）；看后台任务用这项工作此刻的授权（受众 `agent`），每次都重新核对（S-27） | 仅到达插件声明的 `background_job.deadline_ms` 时，仍未结束的后台任务步骤 `failed`（视图 `unknown`）；连续读不到或被拒，步骤 `needs-reconciliation`、不再跟进 | 状态变化才产生通知（失败、等待确认、完成），同一轮同一状态只一次；一项后台任务结束只通知一次，下一轮材料里只出现一次 |

**命令与待批操作从原提案到回执（105-1a）**：Prologue 准备 Effect 并发出 `awaiting-approval` → `prologue-run-store` 把待批引用交给审批桥 `mirrorPending`（`prologue-approvals.ts`）→ 待批端口（`prologue-review-documents.ts`）从原 Effect 读出命令计划或界面操作对象，同一份事实分别生成审批卡和权限目标（`review-permissions.ts`）→ 对权限目标做一次 UPS 求值：本人记住过这条精确命令（`agent.command-rule`），或项目是高效工作区且宿主报告系统沙箱可用、命令不出沙箱也不点名额外访问（`agent.workspace-tier`），或本轮往开始时可读写、至今没改成只读的本项目文件夹里写文件（`agent.folder-write`，§5.9 第 38 条；项目说明文件除外），就由同一决定路径自动答复；否则进审批列表等本人在受保护入口 `agent.reviews.decide` 决定 → `AgentReviewQueue` 把决定与来源原子存进决定库 → 送达原等待 → 原执行方在实际派发前再核对（`prologue-run.ts` 的 `assertDispatchCurrent` 含沿用规则的撤权检查）→ 执行 → 原执行记录与回执；页面读取时队列按原记录结算。重启后只读决定库与原执行记录：没有保存过决定的显示为未批准，已批未派出的记为未执行，结果不明的待核对，都不重发。一轮多项待批时（105-1b），页面一次一张卡收集本人的选择，汇总后用同一入口 `agent.reviews.decide` 一次交 `items`：队列让各项照单项流程走到保存处会合，用 SDK `commitGuarded` 把有效选择在一个事务里写进决定库，再逐项送达、各自结算；版本变了或执行方已不在的项单独退回。项目的命令执行档位只在「空间配置 › 权限与放行」（`settings.command_tier.*`）切换，审批记录上的「改回谨慎」走同一入口。用例：`tests/agent-review-standing.test.ts`、`tests/agent-review-provenance-node.test.ts`、`tests/prologue-approval-bridge.test.ts`、`tests/agent-review-provenance.test.ts`、`tests/security-invariants-authorization-settings.test.ts`。

**守住它的用例**：`tests/assistant-business-gateway.test.ts`、`tests/assistant-undo.test.ts`、`tests/assistant-memory.test.ts`、`tests/assistant-work-continuity.test.ts`；一轮的调用编号：`tests/agent-host-composition.test.ts`、`tests/agent-start-authority.test.ts`、`tests/schedule-task-runner.test.ts`。

**现状与缺口**

- Coding 的 Agent 轮次、`agent.run.start` 等能力和 Character 冻结在 [Prologue AI 手册](../platform/PROLOGUE-AI.md#agent-rounds-coding-as-the-example) 里有逐步说明，结构与上表第 3 到 7 步相同，只是动作工具来自角色的精确 `action_tools`。
- 助理的 `remember`（#28）把本人在这项工作里自己打的消息（宿主保存的轮次；定时安排拼出的轮次、助理写给子任务的话、页面自己写的话——浏览器交还的那一句、卡片失效后请助理重新准备的那一句、插件页替本人发出的交办——在写入时标了 `written_by`，不算；之前的构建存下的轮次没有标记，要等维护补）交给写入门。调 `remember` 本身就是模型判断本人要求记住（任何说法、任何语言，决定 90，不再用「记住：」开头词表）；写入门只在要记的内容一字不差地出现在其中恰好一条消息里时记作「你说过」，记下来的是那整条消息本身，不是模型交来的版本或其中一段（`apps/local-host/src/assistant/assistant-memory-tools.ts`、`horizontal/memory/src/spoken.ts` 的 `theirMessage`；只容许 `horizontal/memory/src/text.ts` 的 `fold` 列出的大小写、全角半角、空白、引号样式和最后一个句号的差别，不做 Unicode 归一化），所以截掉否定、例外或数字也改不了记下的意思；那条消息里说了「不要记」（`DO_NOT_REMEMBER`，单向否决）则拒绝、不留建议；改写、拼接、找不到或出现在两条意思不同的消息里，一律作为建议等本人认可，不再读意思。提炼建议与自动晋升保留的是模型的措辞，那里用严格的 `theirWords`（内容须是某整条消息的全文）。已有的自动记忆只在它自己的正文与本人的某条消息是同样的话时才变成「你说过」；判断“已经记着”也按同样的话，逗号、符号、问号不同的是另一条。「忘掉」是停用，记成助理做的、本人可撤销，彻底删除留给本人；子任务没有记住和忘掉。经 `memory.write` 动作调用的其他 Agent（Coding 会话、插件里的 Agent）宿主没有它和本人的对话，没有可核对的原话，它交来的 `said` 不算消息，所以它写的一律作为建议等本人认可。
- 助理和 Agent 每一轮的冻结记录带调用编号（`frozen.call_id`），这一轮的所有工具调用和调用记录里的行同号，所以按编号能把一轮和它走过的每一步对上（W3-01 E）。编号只记在 Molis Work 自己的冻结记录里，Prologue 的运行元数据没有它（决定 2026-10-10）；设置页的诊断还不显示每一轮的编号（W3-01 F）。
- 助理的实现 `AssistantService`（`apps/local-host/src/assistant/assistant-service.ts`）已就地按包形边界拆开（决定 3：提醒与跟进 W4-05，其余七个协作者 W5-10 批 B），剩搬成独立包。

## 5. 链 4：插件生命周期

安装或启用 → 校验 → 注册 → 加载 → 目录与发现 → 停用、卸载、升级时能力与界面同步撤下。代码里有两类经 Plugin Runtime 管理的插件（原构建期内置插件已于第 44B 批全部迁入 Plugin Runtime）：

| 种类 | 谁装配 | 项目里「添加或移除」怎样生效 |
| --- | --- | --- |
| 构建随附的插件 | `scripts/build-builtin-plugins.mjs` 把每个插件打成标准包，写入 `dist/preinstalled-plugins/` 和预装清单 `preinstalled.json`。Host 从清单读取声明，从包里读代码、词条和正文，`PartitionPluginHost` 按分区启动实例。打开分区时，启动不需要执行代码的实例在首次使用时才加载入口 | `partitionReachesPlugin` 读取成员关系和本分区停用记录。声明个人范围的插件在各分区独立运行。装好以后与下一行同一个宿主：`installed-plugin-host.ts` 管每条跑着包的安装记录，设置里的停用、启用、卸载与装的包一样（129-6 ⑤a） |
| 创作台生成与从包安装的插件 | `apps/local-host/src/installed-plugin-host.ts`（`lifecycle`）管安装记录与批准，插件跑在项目监督器（`project-plugins.ts`）那同一套平台上，代码在 ExtensionHost 里运行（第 113 批 X-2a）；已安装的在同一时机恢复 | Molis Work 安装单或设置调用安装动作。设置负责启停、卸载与替换已安装内容（无版本升级/回滚引擎） |

下表是 Plugin Runtime 管理这两类插件的链路：

平台另有两个固定入口。

| 入口 | 归属与加载 | 打开或使用时 |
| --- | --- | --- |
| 平台置物架 | `modules/shelf` 提供 `system.shelf` 接收动作；工作台及桌面从平台登记打开 | 放置目标是 `system.shelf`，桌面与呈现键是 `shelf` |
| 外部会话 | `horizontal/sessions` 拥有会话入口，`PLATFORM_SURFACES` 为工作台登记按需加载的页面程序 | 打开侧栏时按本人及项目许可读取 |

下表是 Runtime 管理的插件（后两种）的链路；第一种只有第 1、7 行里「成员关系」的那一半。

第 4 步默认调用 `extensionCodeDefinition`（`apps/local-host/src/installed-code-definition.ts`）的 `start(context)`，安装、升级、启用、重启和创作台试运行都立即执行代码。打开或后台唤醒分区时，`openingPartition` 随启动控制经过 Supervisor、Runtime 到达执行器，只有未声明视图、事件订阅、后台任务、输入端口、动作场景、分区数据库、同步和总览投影的定义提供 `startOnFirstUse`，可先按 Manifest 登记。首次调用和空闲卸载后的调用共用 `restarted`，按需登记的实例在加载时用 `assertContributionMatchesManifest` 核对实现，再按 ID 找到处理器，执行动作前复核权限、账号、插件可用性和本人限制。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 声明与校验 | `packages/plugin-sdk/src/manifest.ts`（`parsePluginManifest`，调用同目录 `action-declarations.ts` 的 `inspectActionDeclarations`（四种来源协议的细则在 `source-declarations.ts`）和 `action-cross-references.ts` 的 `inspectActionCrossReferences`（同一次注册里被引用的动作与位置；查 schema 里的路径用 `schema-paths.ts`）、`agent-declarations.ts` 的 `inspectAgentDeclaration` 与 `inspectSkillDeclarations`；端口与事件检查在 `wiring-declarations.ts`；成果类型声明（显示名、预览动作、固定与继续动作的指向）的检查在 `artifact-declarations.ts`，只由 `parsePluginManifest` 调用；内核注册动作时调用的也是这两个检查）；`PluginRuntime`（`packages/plugin-runtime/src/index.ts`）调用的 `validateManifest`（`packages/plugin-runtime/src/runtime-rules.ts`，里面用 SDK 的 `parsePluginManifest`） | Manifest → 通过或拒绝 | 实际 grant 不能超过 Manifest 声明上限，缺必需 grant 拒绝 | `plugin.manifest_invalid`；`plugin.grant_denied`；`plugin.entrypoint_missing` | 无 |
| 2 | 依赖解析 | `packages/plugin-runtime/src/resolution.ts`（`resolvePluginActivation`）、`PluginSupervisor.start`（`packages/plugin-runtime/src/supervisor.ts`） | 一批 Manifest → 激活顺序与每个插件等的提供方（`dependencies`）：互不依赖的插件同时启动，依赖方只等它自己的提供方启动完（B-10）；依赖不满足的标 blocked | 依赖只表达契约：能力、端口输入、点名来源的事件订阅 | 状态 `blocked`（带具名诊断）；事件契约与校验器不一致的插件不启动，不影响其他插件 | 内存里的监督状态 |
| 3 | 安装记录 | `PluginRuntime.install`，记录存 Home 块 `<Home>/home/home.db` 唯一的 `plugin_runtime_installs` 表（`SqlitePluginRuntimeRepository`；各分区读写这一张，运行状态留在各分区实例的内存里，`apps/local-host/src/plugin-install-records.ts`）。每次读取都用 SQLite 的 `data_version` 和 `total_changes()` 核对冻结的安装记录，事务内现读，回滚后不沿用事务里的结果。 | 定义 + 部署环境 + grant → 安装记录（`installed`） | 插件按唯一 `plugin_uuid` + 包摘要认（无运行期签名与版本号）；已有安装不能被重复 install 悄悄改部署环境或 grant；内置随 Host 的插件跟当前构建走 | `plugin.definition_conflict`；`plugin.upgrade_required`；`plugin.state_invalid` | 安装记录与 `manifest_json` 存在 `home/home.db`；已装代码包发行物存在 `plugin-packages/` |
| 4 | 启动与兑现 | `PluginRuntime.start` → 统一 `PluginHostExecutor.start`（`apps/local-host/src/plugin-executor.ts`，经 `ExtensionHost`）→ `assertContributionMatchesManifest`（`packages/plugin-runtime/src/contribution.ts`） | Manifest 或插件 `start(context)` → contribution（视图、路由、动作处理器） | 上下文里的服务按 Manifest 声明才出现；动作客户端经 `UnifiedPermissionService`（域内 `scope_default` + `C-01..C-12`）裁决 | 声明了没兑现，或兑现了没声明：`plugin.contribution_unredeemed`，启动时失败并撤权，按需加载时卸载 worker 并让本次调用失败；启动时入口抛错：`plugin.executor_failed`，记为 `crashed` | 分区一轮启停结束时统一发一次 `plugin.changed`，轮内读取仍能看到最新声明。状态 `running`；连续失败达上限（默认 3 次）进入 `quarantined`，需人显式解除 |
| 4a | 登记服务 | `createPluginPlatform` 观察监督器的激活和撤销，向 `IntegrationRegistry` 登记和撤下当前分区的实例 | 服务、来源、搜索、展示声明 → 当前分区的实现。全局设置使用个人空间 | 每次请求检查实例和实时授权，绑定只传是否有账号 | 原实例失效时拒绝调用和迟到的结果 | 最后一个实例停止后移除声明 |
| 5 | 注册动作 | `PluginRuntime.redeem` → `pluginActionProvider`（`packages/plugin-runtime/src/action-provider.ts`）→ `LocalHost.actionRegistry` | Manifest 的动作和场景 → 动作提供方 | 每个动作的可用性随安装记录实时读：未运行 `actions.plugin_unavailable`，缺授权 `actions.plugin_permission`；注册表再检查一次声明形状。登记的提供方经 `resolveActionProviderId`：不分在沙箱还是宿主进程里运行，都是裸 `plugin_id`（第 113 批 W1-f），都带 `plugin_install_id`（用户 2026-10-10，W3-06 C） | `actions.definition_invalid`；`actions.unredeemed`；`kernel.capability_duplicate` | 提供方变化通知搜索（`SearchHost.providerChanged`），下次查询重新核对该来源 |
| 6 | 目录与发现 | `LocalHost.inspectActions`；页面 `localWebActionContext`；MCP `ensureCatalog` | 调用者上下文 → 看得到的动作及可用性 | 目录条目包含「暂不可用」及原因，执行时重新校验 | — | 无；MCP 每次 tools/list 重新读 |
| 7 | 路由与界面 | `PluginRouteRouter`（`packages/plugin-runtime/src/routes.ts`）；统一分区入口 `handleProjectPluginHttp`（`apps/local-host/src/project-plugin-http.ts`，个人空间与项目共用），共用的操作与分发在 `dispatchRuntimePluginRoute`（`apps/local-host/src/plugin-route-operations.ts`） | `/api/plugins/<插件 UUID>/…` → 已声明的路由 | 路径统一在这个前缀下，未声明的到不了插件；路由器自己的拒绝答平台的码和动作层已有的句子：没有路由要的权限 `actions.forbidden`（403；对照路由背后那份安装的授权，`dispatchRuntimePluginRoute` 派发时现读，不看调用者自己带着什么权限），本分区未启用 `actions.plugin_disabled`（403），未运行 `actions.plugin_unavailable`（503） | 声明了路由却没有处理器：`actions.execution_failed`（500，插件自身的错） | 页面变更经 `services.ui.invalidate(target)` 进入 Home 事件流，由外壳按页面授权投递给 `host.onRefresh` |
| 8 | 停用 | 本人在设置里停用：每条跑着包的安装（预装的与装的，129-6 ⑤a）都经 `controlPackageInProject`（`apps/local-host/src/project-plugin-ports.ts`）进 `lifecycle` 的 `disable` 分支（`PluginSupervisor.revoke` + `PluginRuntime.stop`），本分区的「停用」记进 `partition_plugins`；从项目移除则由分区按成员关系停下 | → 状态 `disabled` | 先撤销调用授权，再等插件自己的清理 | 清理失败：`plugin.executor_failed`，记为 `crashed`；已崩掉或还没启动的安装没有可停的，直接记 `disabled`；隔离中的以 `plugin.state_invalid` 拒绝，生成插件的停用入口（`apps/local-host/src/installed-plugin-lifecycle.ts` 的 `disable` 分支）把这个拒绝吞掉：记录保持 `quarantined`，对人是停用成功 | `revoke` 取消启用世代，排队的事件按世代丢弃，`PluginHostExecutor.stop` 撤销事件客户端；动作提供方注销，通知搜索重新核对；生成插件另把对外暴露的动作撤下、提示词登记标为停用 |
| 9 | 卸载 | 本人在设置入口卸载（S-94）：每条跑着包的安装都经 `uninstallInstalledRecord`（`apps/local-host/src/installed-plugin-lifecycle.ts`）按设置行给的 `uninstall_target` 卸下（129-6 ⑤a），再由 `PluginRuntime.uninstall` 写墓碑；没装完的清理按原来的数据选择重试 | → 状态 `uninstalled` | 停止、撤权，定义从内存移除；生成插件另取消该安装的定时提醒与定时操作、删密钥引用 | 停止失败：撤权后记为 `crashed`，可重试卸载 | 私有数据是否保留由调用方决定（生成插件的 `keepData`），Runtime 只记 `retain_private_data` |
| 10 | 替换内容（无回滚引擎） | `PluginSupervisor.upgrade` → `PluginRuntime.upgrade` | 同一插件 UUID 的目标定义 → 新内容运行（`SLIM-14` 无自动回滚引擎） | 本人确认的替换；插件没有版本号，不分升级、降级，没有升级兼容声明或升级预检钩子（决定 70）；不得丢失已有 grant；不能改变执行信任边界；同 UUID 换包平台不校验 `databases.partition` 表结构（决定 88 D11），插件在打开时自己补字段 | `plugin.upgrade_required` | 启动失败进入 `crashed`，不暴露未成功的新动作/方法/角色 |
| 11 | 模型服务 `services.model` | `packages/plugin-runtime/src/model-service.ts`（`createPluginModelClient`）；`pluginActionProvider` 给每个动作处理器包一层 `packages/plugin-runtime/src/action-scope.ts`，记下正在执行的动作和这次调用 → 宿主端口 `apps/local-host/src/plugin-model-service.ts` → `hostTextGeneration`（`apps/local-host/src/host-complete-text.ts`）→ agent-host 的 Prologue 推理 | 动作处理器 `services.model.complete({ prompt_id, data }, { output?: "text" | { schema, name? } })` → `{ text, value?, json_invalid?, usage? }` | 平台可访问 Home 时，Manifest 声明 `model:read` 或 `model:invoke` 的插件可用，包括通过 ExtensionHost 代理访问的代码包；列模型（`choices()`）、问能不能用（`availability()`）要二者之一既声明又由安装持有，只读的 `model:read` 发不出请求；发请求只在本插件声明了 `model:invoke` 且 `scheduling: "concurrent"` 的动作里放行；实例在运行且安装持有 `model:invoke`；只用宿主绑定给本次调用的插件声明，优先使用本人对同一提示词的改写；发出前和返回后各问一次这次调用的 `beforeEffect()`；不向 Prologue 传 `call_id`（2026-10-10） | 发出之前：`plugin.model_action_required`、`plugin.model_permission_undeclared`、`plugin.model_action_not_concurrent`、`plugin.model_instruction_refused`、`plugin.model_request_invalid`（请求格式不对，不设上限）；动作已返回：`actions.expired`；没有模型：`actions.connection_required`；给了 `output: { schema }` 而回答不合 schema（宿主按协议能力要、按 schema 检查，决定 Q7）：照样交给插件，`text` 是原文、带 `json_invalid`（决定 70）；取消、撤权、停用：结果不交给插件 | 发出前最后一次授权通过时记一次使用，重试不重复记，团队调用等回答返回且成员仍有权接收才记；这次调用归在它所在动作的调用记录里，不另记一行 |
| 12 | 统一分区插件存储与私有 KV | `PartitionPluginHost`（`apps/local-host/src/project-plugins.ts`、`apps/local-host/src/plugin-executor.ts`）；安装表位于 `home/home.db`（`apps/local-host/src/home-plugin-store.ts`）；分区私有 KV 落在各插件独立 WAL 分区库 `<partition>/libraries/<plugin_uuid>.db`（`apps/local-host/src/partition-private-storage.ts`） | 实际分区条目 → 统一分区的安装、数据库/模型/动作/指令与隔离 KV | 所有插件（官方内置、创作台与外部安装包）走同一套规则；当前 grants/世代与实例存活约束每次访问，停止钩子无写权；无运行期版本拒开或回滚引擎 | 损坏或越权库拒绝；单插件故障不影响其余插件或分区运行 | 安装表存 `home/home.db`；业务库与私有 KV 存 `<partition>/libraries/<plugin_uuid>.db`；普通关闭保留启用意图，停用跨重启保持 |

插件后台作业可经 `services.actions.invoke` 调 `agent.draft-text`。动作在 `agent-host-composition.ts` 登记，`model-draft.ts` 按宿主绑定的 `invocation.plugin.declaration` 读取已登记的指令，经 `hostTextGeneration` 交给 Prologue。同一插件的各个安装和仍在运行的不同内容共用本人改写，默认正文各取自己的。通过最后一次授权并派发时记一次使用，模型失败也计入，重试不重复记。默认返回 `{ text, truncated, usage }`。回复被截断时 `truncated` 为真，已生成的正文仍会交回。传 `output: { schema, name? }` 时，Prologue 按 `local` 模式校验整份回答。符合 schema 时另给 `value`。夹杂说明或结构不符时保留正文和用量，另给 `json_invalid: true`。派发和交回结果均受原调用的 `beforeEffect` 约束。

**守住它的用例**：`tests/agent-draft-text.test.ts`、`tests/plugin-platform-composition.test.ts`、`tests/plugin-events.test.ts`、`tests/installed-plugin-host.test.ts`、`tests/system-search-lifecycle.test.ts`、`tests/side-panel-platform.test.ts`、`tests/plugin-model-service.test.ts`、`tests/home-plugin-platform.test.ts`、`tests/home-plugin-private-store.test.ts`、`tests/home-plugin-model-lifecycle.test.ts`。

本人从项目发起 `skills.import.confirm` 后，`apps/local-host/src/plugin-install-composition.ts` 使用当前项目、操作人和授权构造普通内容包并申请安装预览。返回的预览由 `apps/local-host/src/plugin-install-service.ts` 按原项目和操作者回取，再消费一次完成确认。安装到 Home 的包也保留发起项目。详见 [场景与页面合同 §6.6](../../specs/scene-and-page-contract/spec.md#66-内容包的安装预览)。

**现状与缺口**

- 停用的插件经 `PluginSupervisor.upgrade` 执行同 UUID 用户确认换包时，只替换包内容、保持停用状态（无插件版本号与旧回滚引擎）。
- 卸载时保留私有数据；同 UUID 重装时可复用既有私有数据或显式清库，无版本号升级门槛（且按 D11 同 UUID 换包平台不校验 `databases.partition` 表结构差异）。
- 原构建期内置插件已于第 44B 批全部迁入 Plugin Runtime（`tests/builtin-plugin-assembly-gate.test.ts` 的 `APPROVED_BUILD_TIME_EXCEPTIONS` 为空）；停用统一经 Runtime 注销提供方（按长期授权口径不撤销长期权），成员关系仍由项目目录库记录（`project.plugin_added`、`project.plugin_removed` 事件）。
- 所有内置插件（含 undo、到期提醒、`background_job`、情境片段、`methods`、放置协议生产方）均已运行在 Plugin Runtime 之上；完整合同台账见 [PLUGIN-PLATFORM §9](../platform/PLUGIN-PLATFORM.md)。
- Manifest 的 `methods` 由插件运行时的定义登记（`apps/local-host/src/plugin-instructions.ts` 的 `registerPluginAgentDefinitions`，内置、Runtime 与已安装插件同一条路，PG-051）：启动时登记，停下后不再给别的 Agent，卸载时删，同 UUID 换包后重新登记最新 Manifest 声明（决定 18、W4-02）。现有的声明方是 Pages、Todo 与 Issues。
- 已定（决定 9 / 决定 70）并已全部落地：构建随附的插件均按分区接入 Plugin Runtime（含个人空间 `projects/personal/`），其中 Pages、PPT、Form、Dataset、灵光、Workflows 已于第 107 批改用分区独立库（`databases.partition`）；Shelf 已收归平台模块 `modules/shelf`、插件创作台已收归 `horizontal/plugin-studio`（两者经 `HostSurfaceRegistration` 托管于 Home，并非 Home 级插件），成果库归平台模块 `modules/artifacts`，旧 Sessions 已下线（新外部会话只读服务为 `horizontal/sessions`，控制与交接重做见 BL-177）。业务库不搬入 Runtime。
- 已做（决定 26，CHR-1，2026-10-22）：Characters 不再是插件，没有 Manifest、`registration` 和监督器条目。动作声明、处理器与归属绑定在 `modules/characters`，宿主为每个项目注册它的动作提供方（`apps/local-host/src/characters-host.ts`），页面的地址由宿主的 `apps/local-host/src/characters-http.ts` 接，界面是「设置 › 角色」这一节（`apps/workbench/src/settings-sections.ts` 的 `HOST_SECTIONS`），不再是上表的任何一种。项目库里可能还留着旧的安装记录 `system.characters`：监督器只启动自己的条目，不会碰它；清掉它是维护项，见 `docs/releases/CHECKLIST.md`。

### 在动作中使用服务账号

1. 目录直接读 Manifest 的 `action.owner_only` 和 `action.account`。`connectors.accounts.list` 与 `resolveActionAccount` 共用账号筛选规则。查询和读取沿用 `connectors.records.read` 的受众与 `connectionAccess`。插件可用本安装绑定的账号（记录槽限本项目），也可按个人空间的授权读取。助理遵循本工作的选择。本人、项目 Agent 和外部 MCP 没有额外的账号筛选。多个账号须本人选择，缺权项标出 `missing_scopes`。
2. Agent 发送先经 `prepareActionReview`，把原动作、账号、参数和当前权限检查一起保留。审查单显示账号、目标和正文。每次都要确认。缺少权限只引导本人在原连接授权，OAuth 交换确认授权范围和账号身份后才提交，不连带执行动作。
3. `registerActionExecution` 校验输入后调用 `project-host.ts` 的 `inputAuthority`。`pluginActionProvider` 去掉用户传入的账号引用。worker 的 `serviceAction` 用相对路径调用 `actionAccountRequest` → `withConnectorRequest` → `withAccount` → `sendOnce`。发送只能使用声明的地址、方法和确认的原文，一次调用只发一次。
4. 每次请求和交付结果前重新检查原插件、调用权限、槽和连接。撤回后拒绝后续请求和结果。发出后只有 `send.definite_failures` 声明的错误码能确认未送达。其他失败包括撤权、取消和交付失败，返回 `actions.outcome_unknown`，由本人核对目标。
5. `HomeServices` 随服务保存 Manifest 声明的发送路径。连接已取得额外权限时，`sendThrough` 和 `withAccount` 只准未获发送确认的请求使用 GET 或 HEAD，并拒绝发送路径及指向它的跳转。

### 服务连接的账号检查、预览和命令行登录

1. 保存或替换密钥时，`web-connector-connections.ts` 先调用 `checkCandidateKey`。已存账号的设置检查和 `connectors.account.read` 使用指定连接。OAuth 身份按声明读取，插件身份由 `IntegrationRegistry.accountProvider` 找到个人空间中提供该服务的实例，调用 `accounts[id].identity`。
2. `connectors/access.ts` 的 `withAccount` 只把本次 `control.account` 交给扩展进程。宿主按 `service-records.ts` 的 `facts` 核对确认内容，按字段角色拆密钥，核对源站、租户和权限，经 `sendPublicHttps` 发送。调用结束即关闭句柄。换密钥、停用插件或取消后，过期结果不能写入检查记录。
3. 设置预览与 `connectors.records.read` 经 `inspectApiConnection` → `previewRead` → 同一插件的 `source` → `poll({ cursor: null })`，返回首批事件内容。CLI 登录方式和 stdio MCP 启动声明由 `installedAuthPins` 与随版声明逐项比对，不一致就拒绝安装。`connectors/cli.ts` 的 `readCliIdentity` 在宿主按 `account` 中的 JSON 指针或带标签的行取显示名和稳定字段，按需执行声明的补查，只返回显示名和指纹。登录和身份输出不交给插件。只读 API 和预览命令 `read` 的数据经凭据回显检查后返回，读取前后核对同一账号。

## 6. 链 5：后台——调度与监听 → Feed → Inbox → 提醒与通知

注册来源时，Feed 按 `sourcePull.connector.catalog` 展示输入框和目录项，经 `configure` 校验，把本人原文与规范值分开保存。拉取时 `connector.pull` 固定本分区的提供方、服务记录和本次权限。账号来源走本人绑定的槽。无需账号的来源由提供方调用 `request` 或 `snapshot`，Host 核对地址、执行传输，worker 解析并返回条目和游标。网页查询仍用 `sourcePull.plan/pull`，与其他无需账号的来源共用 Feed 入库事务。

Host 落正文前等 Feed 把引用写进运行记录并登记持有。提交时再核调用、提供方和来源版本。同一操作已有终态就返回该结果。中断后保留运行记录，下次拉取在来源租约内回收没有保留引用的正文并重新取数。删除历史只释放本来源持有的正文。

后台没有一个统一的调度器。触发者有三处：Web 服务的 30 秒定时器（Feed 的到期拉取和 Schedule 的唤醒）、助理自己的定时器（到期提醒每分钟、新资料每 5 分钟；定时跟进由 Prologue 的持久队列保存）、人手动点「立即拉取」。下表按一次「到点拉取新消息」走一遍，再列另外两条入箱路径和通知。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 谁来叫醒 | `apps/local-host/src/web-server.ts` 的 30 秒定时器，对 `feedSchedulers` 里每个项目各调一次拉取和一次 Schedule 的 `tick` | 定时 → 触发 | 无调用者；触发里自己装配上下文 | 单个项目抛错被吞掉，下一次再来 | 有变化时清该项目的页面视图缓存；每次拉取、每次 Schedule 的 tick 各开自己的调用编号，调用记录里的行带它 |
| 2 | 项目登记 | `apps/local-host/src/web-request.ts`：某个项目第一次被网页请求打开时，才创建它的拉取器并登记 | 项目打开 → 登记 | — | — | 见缺口；第一次打开时顺手启动的拉取用自己的调用编号，不借页面请求的（它比请求活得久） |
| 3 | 到期拉取 | 动作 `feed.sources.tick`（`plugins/native/feed/src/source-actions.ts`）→ `FeedSourceScheduler.tick`（`plugins/native/feed/src/source-scheduler.ts`） | 空输入 → 已到期来源数、完成、失败、跳过 | 受众只有 `user`，权限 `feed:read`、`feed:write`；`scheduling: "concurrent"`，等网络时不占项目队列 | 单个来源失败只记该来源，不影响其他，失败的拉取也花掉当次计划（`advanceSchedule`），不会每 30 秒重拉；失去授权，或拉取期间人改了来源的名称、说明、启停、计划或配置，整个调用终止，不再推进计划 | 同一来源同一计划时间幂等键相同；进程内 `inFlight` 防重叠 |
| 4 | 同步一个来源 | 动作 `feed.sources.sync`；公开来源 `FeedSourceService.sync`，账号来源 `FeedConnectorSync.sync`（`plugins/native/feed/src/connector-sync.ts`） | 来源 id → 新增与去重条数 | 每次异步等待后用 `beforeEffect` 核对来源仍启用、未删除、配置和账号引用没变 | `feedErrors` 声明的 `source_paused`、`connector_needs_auth`、`source_sync_interrupted`、`source_connection_changed`（码是 `feed.<原因>`）；提供方报告的失败是 `connector_failed`，提供方自己的码（`connector.rate_limited` 等，运行与来源故障里存的就是它）在 `details.error_code` | 来源状态加事件 `feed_connector.sync_completed`、`feed_connector.sync_failed`、`feed_connector.sync_interrupted`；进程内的同步租约（`feedSourceSyncLease`）让同一个来源不会被两个连接实例同时拉取，再入报 `source_sync_interrupted`（与上一列声明的同一条） |
| 5 | 监听与信号 | `plugins/native/feed/src/runtime-connector.ts`：平台的连接器服务（`services.sourcePull.connector.open`，背后是 Home 的集成登记）给出人绑定的账号槽的适配器，Feed 存储层的 `ListenerHost.run`（`plugins/native/feed/src/store/listener.ts`）保存 cursor 和 lease、去重，`SignalsModule`（`plugins/native/feed/src/store/signals.ts`）保存信号 | 一次运行 → 信号草稿被接受 | 凭据只给引用 | 运行没取得终态：来源标 `error`，报 `feedErrors.source_sync_interrupted`，可安全重试 | 每个被接受的信号回调给 Feed |
| 6 | 收进 Feed | `FeedApplication.ingestItem`（`plugins/native/feed/src/application.ts`）→ Feed 存储层（`plugins/native/feed/src/store/items/`）的 `commands.ingest` | 信号 → Feed 条目（按外部 id 去重） | Feed 是条目的 owner | Feed 的领域错误（`feedErrors` 声明的 `feed.*`，含 `feed.entry_not_found`；模块自己的 `FeedError`、`AttentionError` 在 `callFeed`、`callAttention` 处换成它们） | 新增或更新的条目进入待判断队列（`JudgmentQueue`，只在进程内存里） |
| 7 | 规则与判断 | `FeedApplication.flushPendingJudgments` → `JudgmentQueue.flush`（`plugins/native/feed/src/judgment-queue.ts`）→ `captureJudgment`、`homeJudgment`、`inboxJudgment` 三个触发器（`createFeedCaptureTrigger` 在 `plugins/native/feed/src/scenes.ts`，`feedHomeJudgmentTrigger` 在 `plugins/native/feed/src/home-judgment.ts`，调首页自己的公开动作 `home.judgment.evaluate`）；等模型的动作（`scheduling: "concurrent"`）不冲整条队列，用 `FeedApplication.ingestItemJudged`，或用 `flushPendingInboxJudgments` 点名条目，只判断自己这一步排进去的；Feed 与 Inbox 都是 Plugin Runtime 插件（Feed 的项目一半与 Home 引用账一半是双实例），Feed 的场景在 `plugins/native/feed/src/runtime-judgments.ts` 里经 `services.scenes` 与 `services.judgments` 运行，判断在启动它的那个动作里、提交结束之后开始；`inboxJudgment` 触发器（`plugins/native/inbox/src/judgment-trigger.ts`）调它自己的动作 `inbox.judgment.evaluate`，场景在 `plugins/native/inbox/src/scene-runtime.ts` 里经 `services.scenes` 与 `services.judgments` 运行 | 条目 → 场景判断（经 Functions，模型走 Prologue） | 三个触发器都取「传进来的调用者，没有就用装配时给的上下文」（`explicitCaller ?? context()`），所以要看是谁把条目带进来的。来源同步（到期拉取、立即拉取、账号来源的同步，动作 `feed.sources.tick`、`feed.sources.sync`）的判断以这次调用的调用者运行，并保留对这个 Feed 动作的授权复查；定时器触发的到期拉取是平台的定时钟以 Feed 安装的身份调 `feed.sources.wake`。工作流交进内容（`feed.content.receive`、`inbox.content.receive`）和把条目加入 Inbox（`feed.items.inbox`）都把自己的调用者传进去，只判断自己排进队列的条目，不借自己的身份去判断别人排的。Feed 收下的内容放在哪个来源，由调用者的受众决定（`plugins/native/feed/src/hand-in-sources.ts`）：`workflow` 放在 `workflow-handoffs`「工作流程」，其他调用方（人经放置或浮条、助理、MCP）放在 `hand-ins`「放进来的内容」，两个来源都不进系统搜索；Inbox 的 `added_by` 同样按受众记（`workflow` 记 `workflow`，`user` 记 `web_user`，其余照受众名）；Inbox 经动作目录替调用者调 Feed 时，平台把调用改成工作流受众，原受众留在 `ActionCallContext.delegated_audience`，Feed 的归属按它记，授权仍按 `audience`。只有 Schedule 的唤醒（`judgeDelivered`，经 `bindScheduleDeliveryFeed` 装配）是 Host 自己叫起来的，没有调用者，用项目运行环境装配的 `workflow-events`、受众 `workflow`（Feed 的收件与判断已不走这一条） | 判断失败不阻止收件 | 判断结果记在 Functions 模块的判断记录里 |
| 8 | 入 Inbox | `modules/attention-resumption`（`attention.commands.ensureFeedItem` / `create`），经 Feed 应用调用 | 条目 + 原因 → Inbox 条目 | Inbox 条目属于关注模块 | — | 来源的不可重试故障（授权、配置、游标失效）会建一条 `source_fault` 条目，之后同步成功自动关闭，来源退役时也关闭（连同本地历史删除时一并删掉） |

另外两条入箱路径：

- **插件提醒**：项目时钟（`horizontal/scheduler`）经公共动作网关唤醒 Schedule 的 Runtime 动作（`plugins/native/schedule/src/runtime-wakeups.ts`），后者通过公共 `services.notifications` 在本插件事务中把通知写进平台的队列（`plugin_notifications`）；事务提交后 `settle()` 让平台把队列里的通知交给项目里声明了 `notifications.receive` 的插件（现在是 Feed 的 `feed.notifications.receive`，调用者是平台的通知身份，`apps/local-host/src/plugin-notification-delivery.ts`），接收后来源为 `plugin-notifications:<plugin_id>`，并运行捕捉与 Inbox 判断；项目里没有接收方时通知留在队列里，项目打开和下一次交付时再交。安装已卸载或世代不符的提醒不投递，取消或撤权后不再处理，判断失败不会撤销已经提交的投递。定时操作的结果经同一公共通知服务投递。
- **到期提醒**：插件把提醒时间写进自己分区的总览表（`remind_at`，如 Todo），平台把它交给到期登记表（`horizontal/scheduler/src/due-registry.ts`）；到点只唤醒那个分区里的插件实例（`PartitionPluginHost`，`apps/local-host/src/partition-plugin-host.ts`），插件的 `onDue` 说这条提醒是否仍然有效，有效就经 `apps/local-host/src/partition-reminders.ts` 交给助理按本人的通知规则告诉一次；晚到十分钟以上的标明「错过的提醒」（第 108 批）。

**通知有三处，没有系统级通知**（`docs/platform/DESKTOP.md` 说明系统通知尚未实现）：

1. Inbox 条目，在 Inbox 插件和项目首页看；
2. 助理通知（`AssistantNotices.notices`，`apps/local-host/src/assistant/assistant-notices.ts`）：工作状态变化、后台任务结束、到期提醒、与工作相关的新资料（每 5 分钟扫一次）；页面每 20 秒读 `/api/assistant/notices`，同一事件一次；人设的规则可以压住；
3. 插件事件里「结果未知」的投递，页面铃铛每 30 秒读 `/api/plugins/runtime/events`，由人在插件市场核对后重试或跳过。

**守住它的用例**：`tests/feed-source-actions.test.ts`、`tests/feed-sources.test.ts`、`tests/feed-inbox-pages-loop.test.ts`、`tests/inbox-action-scenes.test.ts`、`tests/scheduler.test.ts`、`tests/schedule-reminder-recovery.test.ts`、`tests/assistant-reminders.test.ts`、`tests/plugin-notification-bell.test.ts`。

**现状与缺口**

- **定时拉取只对本进程里被打开过的项目生效**（步骤 2）：服务重启后，没人打开的项目不会自己开始拉取。同一个 30 秒定时器里的 `schedule.tick()` 驱动 Schedule 的提醒唤醒和 Agent 定时任务，它们的运行器（`bindScheduledTaskRunner`）也只在项目被网页请求打开时绑定（`apps/local-host/src/web-request.ts`），所以同样受这个限制。统一的周期任务登记是 W4-09。
- Feed 的 `FeedSourceScheduler` 和 Schedule 的 `horizontal/scheduler` 是两套并行的定时机制（`docs/SSOT-MATRIX.md` §6 已写明）。
- 待判断队列（`JudgmentQueue`，`plugins/native/feed/src/judgment-queue.ts`：待判断的 Feed 条目一个数组，待判断的 Inbox 条目一个映射）只在进程内存里。往里放的只有两处，`FeedApplication.ingestItem`（`queueItem`）和 Inbox 条目创建的订阅（`queueEntry`），按这两处的全部引用核对，代码里没有从库重建它的路径；进程在拉取和判断之间退出，条目已落库，判断不会补做。
- Feed/Inbox 一组逻辑问题（#50、#51、#53、#54、#57、#58）已由 PR #302 合入 main，表中按合入后的代码写：失败的定时拉取也花掉当次计划；对一条 Item 的归档、保存、开始处理、升格和恢复，对它所有未关闭的 Inbox 条目一并生效；已忽略的 Item 不能被加入或重开 Inbox 条目，来源再次看到它也不会把它带回 Inbox；来源退役时关闭它的故障条目，连同本地历史删除时还删没有任何项目引用的加密正文和搜索记录。

## 7. 链 6：搜索、@ 引用与放置

来源声明 → 索引 → 对象读取器 → 权限 → 打开位置。三个服务（搜索、放置，以及下一链的记忆）按 [系统架构 §3](ARCHITECTURE.md) 属于「平台产品服务」：可以持有跨插件策略和自己的机制记录，不拥有业务事实，对象事实总向所有者读。第四项「情境排序」（`packages/kernel/src/contextual.ts`）不在这条链上：它只给工作台的选区条用，只有工作台的 HTTP 传输（`/api/contextual/*`），准备输入与上报信号经调用者自己的动作，判断只排序、不执行，不登记成系统动作（2026-10-10 的日常取舍；删除条件：助理、工作流、MCP 或插件要用情境推荐时，把它做成只读的系统动作）。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 来源声明 | 插件用 `defineSearchEntriesAction` 声明可搜的对象种类（输入输出类型 `SEARCH_ENTRIES_INPUT_TYPE`、`SEARCH_ENTRIES_OUTPUT_TYPE`），用 `defineSubjectContextAction` 声明对象读取器 | Manifest → 动作目录里的两类动作 | 注册时校验输入输出合同（`packages/plugin-sdk/src/source-declarations.ts` 的 `searchSourceDeclarationProblems`） | `actions.definition_invalid` | 无 |
| 2 | 建索引 | `horizontal/search/src/index.ts`（`SearchService.catchUp`、`runSync`）；Host 装配 `apps/local-host/src/search-actions.ts` | 来源的集合版本、条目版本 → 增量读取变化的正文 → `{home}/search/search.db` | 用 Host 给的本机用户上下文建索引，结果不随提问者变化 | 一次同步失败不删已有条目；删除只在完整列出之后；项目没打开则稍后再更新 | 触发：成功的命令（`SearchHost.changed`）、提供方注册或撤下（`providerChanged`）、超过新鲜期、`search.rebuild` |
| 3 | 查询 | 系统动作 `search.query`（提供方 `system.search`）← `apps/local-host/src/search-http.ts` | 查询词、范围 → 命中（对象引用、摘要、高亮、状态） | 用调用者自己的权限发现来源，只返回调用者当前可用的来源；有读取器的种类还要求调用者能用该读取器 | `actions.input_invalid`；`empty_scope`；索引未好返回 `indexing` 或 `partial` | 无 |
| 4 | 打开 | 系统动作 `search.open`（`SearchService.open`） | `hit_id` → `ok`、`missing` 或 `unavailable` | 按调用者重新发现来源，用保留的调用授权调原插件的对象读取器；读取器报任何错，都只记作「现在读不到」，不看错误码和措辞，随后用调用者的权限再向来源自己的完整列出（`findEntry`）核对，和建索引判断「已删除」是同一条规则 | `unavailable`：来源已停用、升级或无权限，读取器返回的对象与命中不一致，或读取器报错而来源的列出里仍有这个对象（索引条目保留）；`missing`：来源的完整列出里没有它，同时把它移出索引；读取器没有、且列出本身读不了时，错误原样抛出 | 无 |
| 5 | @ 引用 | 输入框 `@` → `search.query` → 命中带 `reference` 随 Send 发出；`AssistantRoundMaterials.readReferences`（`apps/local-host/src/assistant/assistant-round-materials.ts`） | 命中 → 重新核对并读正文，作为材料 | 以人的上下文调 `search.open` 和读取器 | 引用对象已不存在或读不到：Send 被拒绝并说明原因；若已被移走，说明移到了哪里 | 材料里写明版本；没有读取器就只给搜索摘要并说明不是全文 |
| 6 | 放置 | 系统动作 `placement.link`、`placement.move`、`placement.copy` 等（`apps/local-host/src/placement-actions.ts`）← `apps/local-host/src/placement-http.ts`；服务 `horizontal/placement/src/index.ts` | 对象 + 目的地 → 位置描述、关联、移动、复制、转成 | 改变位置与访问范围的动作只对本机用户（`user`）开放；读取描述的动作（`placement.describe`、`placement.spaces`、`placement.related`、`placement.locate`、`placement.attach.targets`）对 `user` 和 `agent` 开放，创作台生成的插件也看得到（受众规则 `actionReachesAudience`：声明了 `plugin` 受众，或对 `agent` 开放且没有 `plugin: false`，撤不回的除外），工作流不在其内；对象存在性向所有者读 | `placement.project_missing`；所有者报 `not_found` 才是「原对象已删除」，其余是「暂时读不到」 | 放置服务在 [Home 块](HOME-DATA.md) `home/home.db` 写入关系（Context Ledger）与标题缓存；用于项目、来自、复制自 |
| 7 | 跨插件移动与复制 | 服务调插件声明的放置协议动作（`PLACEMENT_MOVE_INPUT_TYPE` 等） | 对象 → 新分区里的同一对象 | 受调用者权限约束；移入某项目时指向它的「用于项目」关系自动去掉 | 对象所在的插件没有声明移动或复制协议时，该操作不可用 | 位置索引更新，旧引用经它找到新位置 |
| 8 | 发布给项目 | 系统动作 `placement.publish`、`placement.references.*`（`PublishingService`，`horizontal/placement/src/publishing.ts`；Host 装配 `apps/local-host/src/publishing-host.ts`）← `/api/publishing/*` | 个人空间的对象 + 项目 → 固定的一版、读取授权、项目里的引用 | 只有本人直接操作，或本人按项目打开开关的助理；项目能读哪一版只看个人空间的发布记录（[S-publishing](security-invariants/S-publishing.md)） | 逐件、逐项目报结果；中途退出照记录续做 | `push_targets`（个人空间）、`push_references`（项目） |

**守住它的用例**：`tests/system-search.test.ts`、`tests/system-search-host.test.ts`、`tests/system-search-lifecycle.test.ts`、`tests/system-search-assistant.test.ts`、`tests/system-search-artifact-open.test.ts`、`tests/work-placement.test.ts`、`tests/work-placement-restart.test.ts`、`tests/publishing-host.test.ts`、`tests/security-invariants-publishing.test.ts`。

**现状与缺口**

- 搜索来源 21 个插件在用，对象读取器 21 个插件加宿主自己在用。按需查询的来源（`defineSearchQueryAction`）在产品里没有生产方，已按决定 19 删除（W2-03）：合同定义、插件 SDK 的出口、搜索服务里为它留的分支、夹具用例和三处说明都已去掉；Manifest 里按旧协议声明的来源现在被 `searchSourceDeclarationProblems` 拒绝，用例是 `tests/system-search.test.ts` 的「a declaration of the retired on-demand source protocol is refused…」（夹具是旧辅助函数原样的输出，旧代码接受、现在拒绝），另一条用例证明形状像旧来源的普通动作不会被搜索调用。
- 逻辑复查 #22（读取器报「读不到」被当作已删除、条目被移出索引）已由 PR #305 合入 main，表中第 4 步按合入后的代码写；打开时按读取器的错误码和措辞猜「已删除」的旧判断已不在代码里。
- 放置协议的生产方（Dataset、Form、灵光、Pages、PPT、Todo 等）均已迁入 Plugin Runtime（前六者已于第 107 批改用分区独立库），不再是构建期插件。

## 8. 链 7：记忆

写入门 → 存储 → 召回 → 使用回执 → 在设置里查看与撤销。记忆正文、版本、删除和作用域隔离在 Prologue Memory（经 Agent Host）；开关、写入门、召回编排、候选、最近变动和撤销在 `horizontal/memory`；Host 装配与 HTTP 在 `apps/local-host/src/memory/memory-host.ts`。详见 [Memory](../horizontal/memory.md)。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 入口 | 系统动作 `memory.write`、`memory.recall`、`memory.change` 等（提供方 `system.memory`）；设置页走 `/api/memory/*`（`handleMemoryHttp`） | 请求 → `MemoryService` | 使用方（助理、Agent、界面、插件、MCP）从可信上下文的受众得出，不从输入读；`memory.recall` 声明了 `user`、`agent`、`workflow`、`mcp`；`memory.list` 与 `memory.write` 声明了 `user`、`agent`，MCP 不能列、不能写；这三个都带 `plugin: false`，插件今天不是记忆的使用方（见缺口）；其余动作只对 `user`。外部 MCP 客户端只有在本人为它打开调用所在空间的对外接入开关之后才看得到、调得了它 | `memoryErrors.forbidden(...)`；`memoryErrors.invalid(...)`；`memory.not_found`；`memoryErrors.off(...)`（运行时没有记忆能力） | 无 |
| 2 | 写入门 | `MemoryService.write` / `offer`（`horizontal/memory/src/service.ts`） | 文字 + 范围 + 种类 → 写入、替换、重复、候选或拒绝 | 开关、真实厂商密钥硬格式（`HARD_SECRET_PATTERNS`，守 `C-02`；不按宽泛正则误杀正常记忆）、像指令的文字、范围、重复与冲突；Agent 必须带 `said`；插件只能写进自己的命名空间且要有人允许；另提供 `memory.erase` 抹除工具（仅本人对话轮次中的助理可用，另存脱敏副本并物理清除旧条历史与索引） | 结果是 `outcome`，不是异常：`refused`、`candidate` 带原因 | 每次写入记一条「最近变动」，规则版本写进来源 |
| 3 | 存储 | `prologueMemoryBackend`（memory-host.ts）→ Agent Host 的 Prologue 适配器 | → 记忆条目 | 运行时没起来则先启动 | `memoryErrors.off(...)` | 旁表（开关、候选、变动、使用记录、配对）收口于 `<Home>/home/home.db`（`MEMORY_LEDGER_HOME_TABLES`） |
| 4 | 召回 | `MemoryService.recall`；助理轮次用 `memoryForRound`，其他 Agent 轮次用 `memoryForAgentRun`，情境判断用 `memory.recall` | 查询 + 情境 → 带出处和类别的条目 | 按使用方的开关取范围与类别；停用、暂停、过期、不适用的不返回；外部 AI 客户端默认读不到个人记忆 | 全部范围被关掉时返回 `state: "off"` 和原因 | 每次召回生成回执，用上的和因预算或上限没带上的都记使用记录 |
| 5 | 使用回执 | `MemoryService.uses` / `settleUses` | 回执 → 设置里「最近用于」 | 本人 | — | 删除一条记忆后，旁表和最近变动里的正文也一并清除 |
| 6 | 查看与撤销 | 设置页 `apps/workbench/src/settings-memory.ts` → `/api/memory/overview`、`/api/memory/changes/<id>/undo` | 变动 → 撤销（写入的删除、替换的还原、停用的恢复） | 只有本人能撤销 | `memoryErrors.invalid(...)`（这次变动不能撤销） | 变动标为 `undone` |

**守住它的用例**：`tests/memory-service.test.ts`、`tests/memory-actions.test.ts`、`tests/memory-scopes.test.ts`、`tests/memory-mcp.test.ts`、`tests/memory-agent-runs.test.ts`、`tests/memory-learning.test.ts`、`tests/memory-upkeep.test.ts`、`tests/assistant-memory.test.ts`。

**现状与缺口**

- 记忆服务里的写入门和候选规则是跨插件的产品策略，不是业务事实；按 N-03 的决定归「平台产品服务」，代码位置不动。
- **记忆的 `plugin` 受众与 MCP 受众（决定 19，2026-10-08，W2-03 已落地）。**
  - **MCP 受众保留。** 外部 AI 客户端只能召回：目录对 MCP 只提供 `memory.recall`，读列表、写入和管理都不对它开放。本人要先在对外接入里为这个客户端打开调用所在空间的开关（`memory.recall` 是 Home 范围，按调用来自的空间看开关），它才看得到、调得了这个工具；关掉后工具立即消失。它读什么由本人的开关决定：项目记忆默认可读，个人记忆默认不可读，要本人对「外部 AI 客户端」单独打开。用例 `tests/memory-mcp.test.ts` 用真实 Host 与 MCP 服务器走完这条路（授权前不可见也调不了、授权后只召回、开关、伪造的 `consumer`/`actor_id`/`project_id` 参数被拒、撤销）。
  - **`plugin` 受众未启用，目录里关上了。** 没有内置插件调用 `memory.*`，创作台生成插件的调用上下文（`catalogCapabilities`）不带宿主确认的插件身份（`host_plugin`；产品代码里只有 `LocalHost.invoke` 在带 `plugin_caller` 的类型化调用上设置它），所以 `apps/local-host/src/memory/memory-host.ts` 的 `caller()` 取到 `plugin_id: null`：`memory.write` 会被 `MemoryService.write` 拒绝，`memory.recall`、`memory.list` 套不上用户对单个插件的设置（`prefs.plugins[<插件 id>]`）。因此 `memory.recall`、`memory.list`、`memory.write` 都加了 `plugin: false`（三个都对 `agent` 开放，只去掉 `plugin` 声明还会被 `actionReachesAudience` 带进来），`memory.recall`、`memory.write` 另从 `audiences` 去掉 `plugin`。后果：目录和元数据检查对插件都看不到它们，调用得 `actions.forbidden`；创作台的「能力板」不再把它们提供给生成插件，而是和别的「Agent 能用、插件不能用」的动作一样列在「不开放给插件」里，写明「提供方没有开放给插件」（实现取舍：保持能力板对这类动作的统一规则，不为这三项另写名单；要在板上整个隐藏它们是产品取舍，待用户定，见 roadmap W2-03）。用例 `tests/memory-scopes.test.ts`（真实 Host 的目录与调用）；旧创作台的能力板及其用例已随 113-5 波 2 删除，新创作台经同一动作目录取数。
  - **重新打开的条件：** 有插件要用记忆，并且调用上下文带宿主确认的插件身份。到那时 `plugin` 回到 `memory.recall`、`memory.write` 的 `audiences`，三个动作去掉 `plugin: false`，同时给用例补上经目录的插件路径。`MemoryService` 里按插件命名空间和类别的规则（`tests/memory-scopes.test.ts` 的服务层用例）一直保留着。
  - 插件开发 Skill 不写插件怎么用记忆：插件今天用不了，重新打开时再写。
- 已定未做：自动写入的建议不再由模型的 `same_as` 决定保留别人的建议、撤销自动记忆不删本人明说的内容、`memory.recall` 补写入前复查（#24、#27、#32）。

## 9. 链 8：CLI、安装与升级

`molis-work` 的子命令由 `apps/cli`（命令分发）和 `apps/local-host/src/cli-host.ts`（装配）组成，启动器是 `apps/desktop/launchers/cli/main.ts`。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 分发 | `apps/cli/src/dispatch.ts`（`dispatchCli`） | 命令行 → `plugin`、`home`、`install`、`service`、`uninstall`、`v1` 之一（旧 `demo` 子命令已移除） | 本机进程，没有网络身份 | 未知命令打印并返回 1 | 无 |
| 2 | 安装本体 | `apps/local-host/src/installer/home.ts`（`installMolisWorkHome`），入口 `apps/local-host/src/cli-install-service.ts` | 源目录 + 版本 → `{home}/releases/<版本>` 与三个启动器 | 只写 App 自有文件，不创建项目、不改 Runtime 配置 | 失败回滚文本改动和已提升的发行目录 | `{home}/config/installation.json`；结果状态 `installed`、`upgraded`、`refreshed`、`repaired`、`unchanged` |
| 3 | 升级本体 | 同上：同一命令换新源；`inspectRelease` 判断已有发行是 valid、refreshable 还是 missing | 版本不同 → 新的 `{home}/releases/<版本>`；同版本内容变了或损坏 → 暂存后替换，旧目录先改名留作备份（`promoteRelease`），成功后删备份 | 同上 | 暂存或提升失败时还原（`rollbackPromotedRelease`），旧发行保持可用 | 重写三个启动器和 `installation.json`；状态 `upgraded`、`refreshed` 或 `repaired` |
| 4 | 常驻服务 | `apps/local-host/src/installer/web-service.ts`（`MolisWorkWebServiceManager`），命令 `molis-work service` | `start`、`stop`、`restart` 直接执行（本人在命令行敲命令即意图，BLIND-15）；`install`、`remove` 先预览，`--confirm` 才修改 macOS 用户级 LaunchAgent | 本机进程；`install`、`remove` 计划与确认配对 | `conflict`、`unsupported` 状态；没有计划编号不执行 | 计划与结果回执 |
| 5 | Runtime 接入 | `apps/local-host/src/installer/runtime-integration.ts`（`RuntimeIntegrationService`）；网页 `apps/local-host/src/web-runtime-settings.ts` | 客户端、动作 → 预览，确认后写 MCP 配置（第 44 批已删除 `goal-advance` Skill 分发，不再写 Skill 链接） | 显式确认；只改带 Molis 所有权收据的条目 | 配置与收据不符报冲突，不执行 | 所有权收据；改动前备份 |
| 6 | 启动 Web 宿主 | `apps/desktop/launchers/web/server.ts`，`molis-work-web`（`apps/local-host/src/web-server.ts`） | Home → 常驻服务；本机内部控制令牌写进 Home（供 CLI、MCP、桌面壳等非浏览器通道使用；浏览器页面使用独立页面会话 cookie + `x-molis-work-page-session`） | 控制令牌（内部通道）／页面会话（浏览器）；回环地址 | 不再支持 `--db`、`--project-id`、`--demo`，直接报错 | 令牌文件 `{home}/config/web-control-token` |
| 7 | 数据库初始化与隔离 | `packages/storage/src/sqlite-baseline.ts`、`packages/storage/src/home-database.ts`（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`） | 4 个统一 Home 块、目录库、分区主库与分区插件独立库（`<partition>/libraries/<plugin_uuid>.db`，含个人空间 `projects/personal/`）均以 WAL + `synchronous=NORMAL` + 幂等 `CREATE TABLE IF NOT EXISTS` 打开；不再设运行期 `user_version` 拒开或原地升级引擎 | `C-11` 空间归属、`C-03` 路径防链接、`C-12` Home 独占写锁 | 空间归属不符、路径含符号链接或写锁被占时硬拒 | 无 |
| 8 | 项目命令 | `apps/local-host/src/cli-host.ts` → `cli-project.ts`（`runV1CliScoped`）→ `apps/cli/src/command-dispatch.ts` | 仅保留平台通用审阅命令 `v1 review-request`、`v1 review-decide` → 平台审批动作（`project.approvals.request.read`、`project.approvals.request.decide`）；原写死的 7 个 Goals 命令（`init`、`snapshot`、`active-goal`、`goal-tree-*`）已随第 44 批删除（PEQ-15，D6b），不留旧名 | 进程内的 `LocalHost`（已登记且常驻宿主在线时转发），直接打开 `--db` 指的项目库，以受保护审阅管理调用者（本机这个人，出处 `management`）调用；命令的 JSON 必须带这条命令绑定的 `project_id`；`--project <项目 ID 或名称>` 经目录库找到项目库（先按 ID，同名多个即拒绝并列出各自 ID，BLIND-15），或 `--db` 直接给库路径，二者必有其一、都给时须指同一个库；没有默认路径（W2-04，不再按当前目录猜）；一条命令是一次操作，`runV1CliScoped` 给它一个调用编号，命令里的调用同号 | `--project` 与 `--db` 都没给（缺值、空白，或后面紧跟另一个以 `--` 开头的旗标，都算没给）：`需要 --project …或 --db PATH …`；目录库里没有这个项目：`actions.missing`；同名多个：`actions.subject_ambiguous`（列出各自 ID）；两个都给却不是同一个库：`actions.scope_mismatch`；路径下没有库：`Molis Work 数据库不存在` | 平台项目审批与对应动作主人的事件 |
| 9 | 插件开发 | `tooling/plugin-cli/src/main.ts` → `apps/local-host/src/local-plugin-development.ts` 的 `developInPrivateHost` | 插件目录 → 在隔离的开发库里安装、启动，检查语言并列出声明的页面，最后卸载 | 只在为开发门造的宿主里跑；状态目录必须是带标记的空目录 | 非空普通目录拒绝 | 开发库不进用户项目 |
| 10 | 卸载 | `apps/local-host/src/installer/uninstall.ts`（`MolisWorkUninstallService`），命令 `molis-work uninstall` | 预览 → 确认 | 普通卸载保留用户项目、目录库、备份与日志；清除用户数据是另一次确认，要求完全相同的目录和项目数 | `installer.uninstall.conflict`、`installer.uninstall.plan_missing` | `{home}/config/uninstall.json` 回执 |

**守住它的用例**：`tests/install.test.ts`、`tests/uninstall.test.ts`、`tests/uninstall-catalog.test.ts`、`tests/runtime-integration.test.ts`、`tests/plugin-runtime-integration.test.ts`、`tests/release-assets.test.ts`、`tests/installer-symlink-dependencies.test.ts`、`tests/cli-protocol.test.ts`（一条命令一个调用编号）。

**现状与缺口**

- 升级只覆盖程序本体；开发前阶段零迁移、零兼容：4 个统一 Home SQLite 块与分区库统一采用幂等 `CREATE TABLE IF NOT EXISTS` 建表，不再保留运行期版本拒开或升级引擎；不兼容的旧开发 Home 直接删除并干净重建（见 [CONTRACT-CHANGES.md](CONTRACT-CHANGES.md) 与 [CHECKLIST.md 第 4 节](../releases/CHECKLIST.md#4-真实-home搬开后干净重建)）。
- 步骤 8 的 CLI 在无常驻宿主时作为受限进程内执行例外，登记在 §10（旧 `demo create` / `demo remove` CLI 命令已删除）。
- 插件本身的替换是链 4 的第 10 行（插件没有版本号；升级插件就是装一个新插件、新 UUID）。随应用预装的插件在 Host 打开 Home 时按发行版的预装清单对账（装上、换包或保持卸载），授权与其他插件同一规则：安装即授权、长期有效，卸载与重装绝不清理统一权限服务里的授权（[POLICY.md](../releases/POLICY.md) 第 7.8 节）；其余的内容替换经本人确认预览后执行。
- `installMolisWorkHome` 不清理旧版本的发行目录；新版本只是另起 `{home}/releases/<版本>` 并改写启动器。
- 整个 Home 的备份与恢复已实现：`molis-work home snapshot`（Host 运行时经 Host 在线、否则在 Home 写锁下离线）、`molis-work home restore`（只离线、要求 Home 独占写锁，换下来的原内容放 `<Home>/restore-originals-<op>`，不再有旧 `--recover` / `recovery_required` 锁引擎）与 `molis-work home originals` 在 `apps/local-host/src/home-backup.ts`，按目录整体复制；步骤 10 的 `uninstall --purge-user-data` 亦按 `homeStores()` 登记覆盖所有库与目录，并按目录与项目数确认。
- 本地插件包安装已实现：`molis-work plugin` 提供四条命令 `create`、`dev`、`pack`、`install`（`tooling/plugin-cli/src/cli.ts`，无独立 `validate` / `pack-content` / `pack-bundled` / `sign`），设置页亦经 `plugins.install.preview` 与 `plugins.install.confirm` 按插件 UUID 和整包摘要识别内容（外部代码包同样支持装入个人空间 `projects/personal/`，带全项目运行提示）。有变化时由本人确认替换，代码全部运行在统一的 `ExtensionHost` 扩展进程（`execution: "sandbox"`）中。

## 10. 例外登记

下列路径不符合「能力只有一条路径」或「每项事实一个主人」，分两张表：10.1 是长期登记的例外，各自写明理由和删除条件；10.2 是已定要修的偏离，不是例外，写明修在哪一片。新增例外要先改这张表并经评审。

### 10.1 长期登记的例外

项目插件成员写入已通过 `projects.plugins.set`：`web-project-settings.ts` 的 POST／DELETE 固定 URL 项目、原会话与观察 revision，经 `web-catalog-routes.ts` 的窄动作绑定进入 Projects owner。全项目 GET 保持被动目录读取，不为列出成员启动项目。成员已提交而运行切换失败时，503 保留成员回执；重读列表不重写成员，重开项目沿原运行恢复路径接续。这组路由不再列为只走 HTTP 的写入例外。

决定 7 的范围是宿主设置里的写入：它们保持为只在本机用的管理 HTTP（都在 `authorizeLocalWebRequest` 之后：浏览器通道校验回环、Origin、会话 cookie + `x-molis-work-page-session` 与一次性键；本机非浏览器内部通道校验回环与 `x-molis-work-control-token`），不进动作目录，助理、Agent 和 MCP 的工具调不到它们；只有删除项目要与 MCP 的删除统一，连接器的 OAuth 与设备授权由平台通用流程解释集成包声明；飞书 CLI/本机 MCP 保留下表的明确例外。盘点的方法：设置页的各栏是 `apps/workbench/src/settings-sections.ts` 的 `HOST_SECTIONS`，逐栏找它写的路由。界面与语言栏的页面没有调用写入路由（`apps/workbench/src/settings-appearance.ts` 里没有 `fetch`）；记忆栏走 `/api/memory/*`，每条写路由调的都是 `memory.*` 动作（`apps/local-host/src/memory/memory-host.ts` 的 `handleMemoryHttp`）；能力库的「判断规则」走 Functions 的 `/api/functions` 与 `/api/functions/<id>/…`，经动作客户端以 `user` 受众调用（`apps/local-host/src/judgment-rules-http/route-handlers.ts`），只有 `/api/functions/settings` 不是，下表有一行；调用记录只读（`apps/workbench/src/settings-capability-library.ts` 的 `history` 只渲染列表，页面没有写入调用）。这些不是例外。诊断栏不是只读：它的「Web 常驻服务」区有安装、启动、重启、停止、移除五个按钮（`apps/workbench/src/settings-renderer.ts` 的 `renderDiagnosticsSettings` 里的 `data-web-service-action`），`apps/workbench/src/scripts/settings-web-service.ts` 把它们 POST 到 `/api/settings/web-service/plan` 与 `/confirm`，这两条路由在下表「Runtime 接入与常驻服务」一行里。其余各栏（模型设置、助理、提示词、AI 与执行工具、外部连接、对外接入、诊断里的常驻服务），再加项目目录、首次引导、侧栏浏览器的站点授权和 Runtime 插件的运维，它们的写入路由在下表逐条列出，各有删除条件；这张表之外还没有逐条盘点的只走 HTTP 的写入列在本节末尾。

<!-- T067-PARENT-ADOPTION：本段 OAuth 通用路径与例外收口待 T395 实际采用后启用；当前不是采用证明。采用提交由统筹在原 W5-11 slice §7.1 回填。 -->

| 例外 | 在哪里 | 为什么存在 | 删除条件 |
| --- | --- | --- | --- |
| 项目目录：创建 `POST /api/settings/projects`、改名 `POST /api/settings/projects/<id>/rename` | `apps/local-host/src/web-project-settings.ts` | 写的是 Home 级项目目录（owner 是 `modules/projects`），不是插件内容；入口是本机设置页。MCP 的「新建并绑定」是另一条实现（`apps/mcp/src/runtime-context-tools.ts`）；旧 `demo create` / `demo remove` CLI 命令已删除 | 助理、MCP 或 CLI 需要同一项操作时，把它做成动作，HTTP 改为调用该动作；在此之前保持 |
| 项目目录：删除项目 `POST /api/settings/projects/<id>/delete` | `apps/local-host/src/web-project-deletion.ts`（由 `apps/local-host/src/web-project-settings.ts` 挂上），MCP 的删项目工具在 `apps/mcp/src/runtime-context-tools.ts` | 这些入口共用一份 Host 删除服务（`apps/local-host/src/project-deletion-service.ts`：终端还活着就拒绝，释放运行环境，再由目录删除）；生产 stdio MCP 经 `apps/local-host/src/mcp-context-gateway.ts` 的现行 Runtime context 通道转给常驻 Host，无常驻 Host 则拒绝。删除时别的主人存在 Home 里的数据由各主人一起清（`ProjectDeletedHooks`，每个主人在删除收据里一步），各入口共用这一份 | 删除服务成为动作（助理要代用户删除项目，或管理入口统一改走动作）时，管理路由与内部转发通道一起改为调用该动作 |
| 卸载程序清理遗留示例项目 | `apps/local-host/src/local-uninstall.ts`（`removeDemos`，由 `MolisWorkUninstallService` 调） | 卸载先停掉并移除受管的常驻服务（`web_service` 步骤），在离线状态下清理可能遗留的示例目录，不通过常驻 Host | 卸载计划需要识别非受管 Host 或清理常驻进程独占服务数据时，改为先退出对应进程或转给常驻 Host 处理 |
| 首次引导与个人空间：`POST /api/onboarding/personal`、`/dismiss` | `apps/local-host/src/web-onboarding.ts` | 写的是 Home 的引导状态，并在完成个人引导时确保个人空间（`personal` 分区）就绪；原 `/initialize` 及绑定 Goals 创建动作的旧路径已移除 | 与项目目录一行相同 |
| 模型供应商：保存与删除 `POST`、`DELETE /api/settings/models/<provider>`，连通性试验 `POST /api/settings/models/<provider>/test` | `apps/local-host/src/web-model-settings.ts`，保存时的连通性检查在 `apps/local-host/src/model-provider-setup.ts` | 供应商配置属于宿主（`apps/local-host/src/model-provider-store.ts` 的 `ModelProviderStore`，在项目目录库里），密钥存成连接库里的 `model-api` 连接；会到达模型的有两条：`POST …/test`，以及 `POST …/<provider>` 带 `check_connection: true` 且改变了到达供应商的方式时，在写任何东西之前经 `testConfiguredModel` 做一次检查（用输入框里的密钥或已保存连接的密钥，只发往连接绑定的地址）；两条都经 `horizontal/agent-host` 的 Prologue 适配器，检查没通过就什么都不写 | 模型设置成为插件的设置面，或助理需要代用户改模型时；密钥只给引用的规则不变 |
| 对外接入授权：`POST /api/settings/mcp/actions` | `apps/local-host/src/web-mcp-action-settings.ts`（`changeMcpClientSwitch`、`changeMcpActionAccess`），写统一权限服务 | 这是 MCP 客户端授权的来源，必须是本人在本机页面上的决定；客户端不能给自己授权 | 不能成为 MCP、Agent 可调用的动作；只有授权改成「只对 `user` 受众开放、目录里对其他受众不可见」的系统动作时才改 |
| Runtime 接入与常驻服务：`POST /api/settings/runtimes/<id>/plan`、`/confirm`（页面在设置 › AI 与执行工具），`POST /api/settings/web-service/plan`、`/confirm`（页面在设置 › 诊断的「Web 常驻服务」，`apps/workbench/src/scripts/settings-web-service.ts`） | `apps/local-host/src/web-runtime-settings.ts`，服务在 `apps/local-host/src/installer/runtime-integration.ts`、`apps/local-host/src/installer/web-service.ts` | 改的是应用之外的文件（MCP 配置、Skill 链接、LaunchAgent），按「先预览、再确认」配对；网页和 CLI 是同一服务的两个入口 | 预览与确认配对成为动作合同，并且这些改动允许助理发起时 |
| 连接器：飞书 CLI、飞书/Lark stdio MCP 与 Figma 本机 MCP（R2） | `apps/local-host/src/web-connectors-settings.ts`、`apps/local-host/src/connectors/mcp-transport.ts` 的对应本机分支 | CLI 受管状态、本机进程与回环地址不属于公网 OAuth 声明，仍受原入口授权、S-12、S-37 和本机地址检查约束。Figma 远程 HTTPS 分支不属于本机例外，归 BL-790 | BL-791 接管本地进程连接及对应生命周期后才删除；不因远程 OAuth 完成而删除 |
| 连接器：按认证方式的通用路由和连接库管理（`/api/settings/connectors/connections`、`.../authorizations/<id>`、`.../methods/…`） | `apps/local-host/src/web-connector-connections.ts`、`apps/local-host/src/web-connector-methods.ts`、`apps/local-host/src/web-connector-api-methods.ts` | 连接库是宿主的（`apps/local-host/src/connectors/store.ts`），不属于某个 provider | 连接库管理成为动作或设置面时再议；此前保持 |
| 判断服务的账号连接：`POST /api/functions/settings`（选择或清除 Functions 绑定的 TypeSafe 连接，另有 `GET` 读状态） | `apps/local-host/src/judgment-rules-http.ts` 调 `bindTypeSafeConnection`、`unbindTypeSafeConnection`（`apps/local-host/src/typesafe-connection.ts`），绑定写在 Home 的连接库里（范围 `home`，插件位 `functions`，槽 `typesafe`）；页面是 `apps/workbench/src/judgment-rules/settings-client.ts`（设置 › 外部连接） | 选哪个账号给判断服务用是本人的决定；连接库是宿主的，与上一行的通用连接路由同源 | 与上一行相同：连接库管理成为动作或设置面时再议；此前保持 |
| 提示词：`POST /api/agent-definitions/prompt`（保存）、`POST /api/agent-definitions/prompt/reset`（恢复默认）；设置 › 能力包 › 提示词 | `apps/local-host/src/agent-definitions/agent-definitions-http.ts` 直接调 `PromptRegister.save`、`reset`（`horizontal/prompts/src/register.ts`），改之前按 `asset:edit:prompt:<key>` 问统一权限服务（`promptEditor`），页面是 `apps/workbench/src/settings-prompts.ts`；表在 `home/home.db`（`PROMPT_HOME_TABLES`） | 改的是模型指令的登记册，一个 Home 一份，不属于任何插件；一人一机，后存的为准（不比对版本），并记历史；页面写明改文字不改变角色能做什么，权限由 Host 在代码里执行。让助理、Agent、MCP 能调它，等于让它们改自己的指令 | 需要代用户改提示词的入口出现，或提示词成为各插件设置面的一部分时；在此之前不进动作目录 |
| 设置 › 助理：`POST /api/assistant/capabilities`（能用哪些动作、哪些每次确认）、`assistant.preferences.write`（设置页保存回看范围与报告安排，原值和所见版本从 `assistant.preferences.read` 取得）。另有 `POST /api/assistant/memory-prefs` 与 `/memories`，现行设置 › 记忆走 `/api/memory/*` | `apps/local-host/src/assistant/assistant-http.ts` 由本人上下文调用助理的设置与统计。旧memories写入经登记的memory.change，保留所见版本、当前项目和本次HTTP取消；memory-prefs仍归Memory owner的个人/项目默认原子设置。页面在 `apps/workbench/src/settings-assistant.ts` | 能力授权由本人决定，累计用量只供查看。旧记忆路径的去留由原规格管理 | 回看范围与报告安排已接本人设置动作。旧记忆路径按 `specs/archive/memory-system/spec.md` 保留，确认无其它调用方后再删 |
| 设置 › 助理：`POST /api/assistant/rules`、`/rules/remove` | 同一 HTTP 入口直接调 `AssistantFollowUps`，另有 `apps/local-host/src/assistant/assistant-rule-actions.ts` 的 `assistant.rules.add`／`assistant.rules.remove` 走现有写入动作和确认 | 规则由助理的 Home 存储持有。页面可按原 ID 修改，现有 `add` 动作只添加 | 接入时核对编辑与添加的区别，保持各入口的本人决策和现有确认边界 |
| 侧栏浏览器的站点授权：`POST /api/browser/sites`（允许、拦截或忘记某个网站）、`POST /api/browser/assistant`（助理能否使用侧栏浏览器） | `apps/local-host/src/browser/browser-http.ts`，授权统一存于 `home/home.db` 的 `permission_grants`（`BrowserSiteDecisions`，`apps/local-host/src/browser/browser-surfaces.ts`；盘上残留旧文件忽略，守 `C-09`） | 这是助理在侧栏浏览器里用哪些网站的授权，与对外接入授权同类：必须是本人的决定，助理不能给自己授权 | 与对外接入授权一行相同 |
| Runtime 插件的运维：`POST /api/plugins/<插件 id>/restart`、`/release-quarantine`、`/upgrade`，`POST /api/plugins/runtime/events/recover` | `apps/local-host/src/project-plugin-http.ts`（`handleProjectPluginHttp`，不认识任何插件）把请求交给 `apps/local-host/src/plugin-route-operations.ts` 的 `dispatchRuntimePluginRoute`（不认识任何插件：重启、解除隔离、内容替换、未运行的 503、已声明路由的分发；属于某个插件或项目输入图的部分经钩子由调用方给），它调 `PluginSupervisor.restart` 与 `PluginSupervisor.upgrade`（`packages/plugin-runtime/src/supervisor.ts`，经 `apps/local-host/src/plugin-platform.ts` 的平台对象）；`apps/local-host/src/plugin-event-http.ts`（`handlePluginEventHttp`）调 `PluginEventBus.recover`（`packages/plugin-runtime/src/events.ts`） | 重启、解除隔离和同一 UUID 内容替换（无版本号）是人对已装插件的运维决定；`recover` 是人对「结果未知」的事件投递选择重试或跳过。都要求 POST 确认，处理器在 Host 的监督器与事件总线里，不属于某个插件 | 插件运维成为只对 `user` 受众开放的系统动作（带预览、确认配对），或助理需要代用户运维插件时；在此之前保持 |
| typed 能力注册表 | 已删除：`packages/kernel/src/capability-registry.ts`（`CapabilityRegistry`）只收带 `action` 的定义，`apps/local-host/src/local-host.ts` 只有 `registerAction` 一个登记口 | 已定（N-12，决定 1）对外只走动作；`agent.*`（`packages/contracts/src/services/agent-host.ts`）、调度与工作区的宿主能力先后转成动作，R8「删 typed 通道」删掉了 `HostCapabilityDefinition`、`register` / `registerCapability` 与插件的 `services.capabilities`，门禁（`typedCapabilities`）数字为 0 且不许再加；`services.model`（W3-06 E）是插件服务（`PluginHostServices.model`），不经注册表 | Goals 的十四个 typed 桥已删除（PR-5/8）；注册表里没有 typed 条目由 `tests/typed-registry-inventory.test.ts` 核对（PR-9）。工作区读只剩动作 id（W2-09），Git、Coding 经 `services.actions` 与 `workspace:read` 调它（见 [PLUGIN-PLATFORM §3](../platform/PLUGIN-PLATFORM.md)「插件调用宿主动作」） |
| CLI 进程内宿主 | `apps/local-host/src/cli-project.ts` | 命令行在没有常驻服务的机器上也要能处理本地项目数据库 | 命令行已改走平台通用审批动作（`project.approvals.request.read`／`project.approvals.request.decide`）；Home 已登记且连接的项目经受保护常驻管理网关执行；未连接或未登记时才保留进程内执行，明确拒绝、取消和结果未知不回退（W3-07 PR-7） |


通用 OAuth 回调仍由平台按 state 处理声明，不把授权执行代码搬进插件；Gmail 既有回调与 Notion 的 localhost 别名按原声明保留。通用连接管理 HTTP 与 R2/R3 分别登记，不因本片删除其它管理入口。

#### 10.1.1 B9 接入记录

按 2026-11-01 的决定逐组接入。首次引导整理旅程、Agent 审批与助理面板三组的写入已在第 27 批改成动作（设计稿 `specs/visual-ui-experience/work-items/batch27-http-write-actions/spec.md`）：每个 POST 是动作目录里的一个 `system` 动作，受众只有 `user`，处理器第一步是页面的入口门（`apps/local-host/src/web-entry-actions.ts` 的 `webEntryDoor`，S-page-entry-actions）：路由每次请求签发一个凭据，只有本人经这扇门、在这次请求里的调用才服务，Agent、MCP、工作流和插件够不到。HTTP 只剩传输：读请求、把路径里的标识和请求体交给动作、把结果写回（含助理的「画好再给页面」）。这些路径仍由 `apps/local-host/src/web-server.ts` 的本机请求检查保护。动作调用的就是原来 HTTP 调用的主人方法，参数相同，主人的行为与「接入时保留」的各项不变。

| 组 | 动作 | 主人 |
| --- | --- | --- |
| 首次引导整理旅程（`apps/local-host/src/web-context-onboarding.ts`，`/api/onboarding/context` 与 `/<id>/files`、`selection`、`start`、`secret`、`reopen`、`draft`、`adopt`） | `onboarding.context.create`、`stage_file`、`select`、`start`、`secret`、`reopen`、`draft`、`adopt`（`apps/local-host/src/context-onboarding-actions.ts`）。原文件仍从请求流式写入暂存，请求流跟着入口凭据走，不进动作输入；疑似密钥材料在模型推理前扣留进 `held_secrets`，经 `secret` 动作在 `beforeEffect()` 复核后按 `strip`／`raw`／`exclude` 落库（`S-onboarding-secret-hold`） | 旅程状态 `apps/local-host/src/context-onboarding-store.ts`，读写流程 `apps/local-host/src/context-onboarding-service.ts` |
| Agent 审批（`apps/local-host/src/agent-review-http.ts`，`POST /api/agent/reviews/decide`、`/recovery`） | `agent.reviews.decide`、`agent.reviews.recover`。项目归属、插件页的页面授权核对、桌面持有轮次的自批等待期都在处理器里，HTTP 的状态码与错误体不变 | `horizontal/agent-host/src/reviews.ts`，执行与恢复归原操作的主人 |
| 助理面板（`apps/local-host/src/assistant/assistant-http.ts`，相对 `/api/assistant`：`send`、`cards`、`attachments`、`notices`、`followups/remove`，`works/<id>/` 下的 `control`、`draft`、`rename`、`mode`、`take-back`、`undo/<undo>`、`budget`、`results`、`handover`、`recovery`、`archive`、`reviews/<review>`、`answer`、`question-draft`、`cards/<card>/run`、`dismiss`、`redo`） | `assistant.panel.*`，每个路径一个（`assistantPanelActions`）。两条记忆建议 `memory-candidates/<candidate>/accept`、`discard` 不另起动作，走 Memory 现有的 `memory.candidates.accept`、`discard`，面板带上它看到的版本（`expected_version`） | 助理服务 `apps/local-host/src/assistant/assistant-service.ts`；实际运行归 Agent Host 或执行方插件，记忆归 Memory |

已经走动作的不变：原评论 `POST /threads/start`、`/retry`、`/stop` 和 `GET`／`POST /threads/status` 走 `assistant.threads.*`，从工作面板停止一项原评论回复也沿原项目调用 `assistant.threads.stop`；`GET`／`POST /works/<id>/cards/<card>/connection` 走 `connectors.authorization.read`／`connectors.authorization.cancel`。助理的设置写入（`capabilities`、`memories`、`memory-prefs`、`rules`、`budget`）仍走 HTTP，见 §10.1 的「设置 › 助理」两行；B9 只把面板写入（send、cards、attachments、notices、followups/remove、works/…）改成动作。

读取仍是 HTTP。读的时候会做的恢复与结算登记如下，归各自主人，不是本人的新决定：

| 路径 | 主人和实际效果 | 保留 |
| --- | --- | --- |
| 引导 `GET /api/onboarding/context/<id>`、`GET /<id>/text/<sha256>` | 两个读取路径都经 `readContextJourney`。Gmail 授权过期，或重启后原读取、采用作业已失去持有者时，整理旅程会保存恢复状态 | 按写入盘点恢复步骤；材料正文只由本轮已登记的引用读取 |
| `GET /api/agent/reviews`、`GET /api/agent/reviews/recovery` | 读取前的 `reviews.refresh` 由各执行方恢复原回执。Git 执行方首次恢复时可取消重启前已证实未派发的操作 | 区分历史回执恢复与本人新决定。查询、恢复和主动核对均沿原执行权，已有动作不会因查看再次派发 |
| 助理 `GET /works`、`GET /notices` | 助理根据已有轮次和主人状态生成或结算通知。通知读取还处理已被原插件处置的事项 | 查询前的回执归并分列，保留用户的已看、略过和未决状态 |
| 助理 `GET /usage` | 助理从已完成轮次的回执统计本人当地今天的输入、输出和缓存读取 | 每轮只记一次。部分或缺失的用量计入 `unreported_rounds`，合计只含已上报的数字 |
| 助理 `GET /memories`、`GET /memory-candidates` | Memory 读正式记录与候选时可结算过期候选 | 沿原作用域和已到期条件结算 |
| 助理 `GET /works/<id>`、`GET /works/<id>/stream` | 助理读工作时会核对并收起已过期或改版的卡、补记该工作用量。Memory 可结算这个工作的过期建议 | 回执与收尾效果分列。SSE 流式连接只是这份工作视图的传输，断开停止推送 |
| 助理 `GET /related` | 材料栏和成果详情只读当前分区的关联标题、关系与状态。插件动作 `assistant.works.related` 仍按原合同提供结果链接 | 与对话共用本人和分区的读取权限，撤权中止在途读取。展示关联建议不读取整份对话或触发收尾 |

##### 插件创作台（`horizontal/plugin-studio`）

插件创作台是平台能力：外壳按宿主界面名单（`apps/workbench/src/host-surfaces.ts`）呈现入口与舞台，宿主按 `apps/local-host/src/host-surfaces.ts` 接页面请求与草稿同步（路径标识保留 `plugin-builder`）。旧封闭 JSON-DSL 创作台及旧 `/builds` 路由与独立 `/secrets` 路由已彻底删除；现行插件创作台为 Coding Agent + 软性 Advanced Settings + 物理隔离的 Isolated Test Sandbox（临时独立库 + 统一 `ExtensionHost` + `srcdoc` 预览），所有创作、构建与沙箱验证写入均已直接走统一动作目录（`plugin_builder.*`），外部密钥通过安装确认单交宿主封存：

| 路径 / 动作 | 主人和实际效果 | 接入时保留 |
| --- | --- | --- |
| `plugin_builder.session.send` / `session.control` / `settings.*`（`horizontal/plugin-studio/src/actions.ts`） | 创作助理复用同一 Prologue Agent Loop 在个人草稿目录（`projects/personal/plugin-files/plugin-studio/drafts/<build_uuid>/`）编写标准插件代码；Advanced Settings 作为软指引注入 System Prompt | 保持当前草稿 UUID 归属与 `beforeEffect()` 撤权止写 |
| `plugin_builder.build` / `sandbox.{test,invoke,preview,reset}`（`horizontal/plugin-studio/src/build.ts`、`sandbox.ts`） | 打包标准代码包并在独立临时分区库 + `ExtensionHost` + `srcdoc` iframe 沙箱中实时试跑与预览，输出非阻断建议 | 沙箱与正式数据物理隔离，不触碰正式项目库 |
| `POST /api/host/plugin-page-install` | 外壳安装单以本人身份调用 `plugins.install.preview` 与 `plugins.install.confirm`。安装提供方核对包内容、UUID 和分区（含个人空间 `projects/personal/`），监督器按所选权限启动并由统一权限服务长期记账 | 外壳收密钥，宿主封存；关页或换版检查原授权 |
| `POST …/installed/repair` | 损坏卡经分区的受保护入口调用 `plugins.installed.repair`。宿主核对原安装、UUID 和包摘要，重读插件包并按原批准恢复 | 目标固定到安装 UUID、摘要与分区范围；卸载与重装绝不清除统一权限授权 |
| `POST /api/plugins/<id>/call` | 统一分区插件入口 `apps/local-host/src/project-plugin-http.ts` 转给对应 Runtime，在 `ExtensionHost` 中执行插件已声明的操作 | 页面授权绑定确切安装 UUID 与分区范围；同一插件在不同分区各自读写独立分区库 |

### 10.2 已定要修的偏离

这些不是长期例外，是已经决定要改、还没改完的偏离；改完就从这张表里删掉。

| 偏离 | 在哪里 | 现状 | 怎么修 |
| --- | --- | --- | --- |

**登记之外**：页面渲染、静态资产、终端和浏览器 WebSocket、面板会话等传输层路由（`apps/local-host/src/web-server.ts`）不是「能力」，不进这两张表，但它们也不能绕开链 1 的步骤 2。IM 服务的路由（`/im`、`/projects/<id>/api/im/connect`）同样是「讨论」页签自己的传输层（宿主不再直接读它的表，见 W2-06）。

**首页事项与动作**。`apps/local-host/src/web-request.ts` 从已认证的项目上下文绑定调用者。`apps/local-host/src/home-dock-http.ts` 的四个 POST 路径都经现行 `system.home` 动作。动作选项与准备分别调用 `home.actions.choices`、`home.actions.prepare` 查询。公开的 `home.events.read/open` 继续供 MCP 等动作调用者使用，旧 Events HTTP 转发已移除。`POST /api/home/actions/execute` 调 `home.actions.execute`，最终写入由所选动作的主人执行。`POST /api/home/dock-judgment` 调 `home.judgment.write`，由场景绑定服务保存选择，然后经 `home.judgment.read` 读回。HTTP 负责收发和刷新工作台视图。

B9 其余三组的写入已接入动作，见 §10.1.1；插件创作台一组的旧页面路由已随 113-5 波 2 删除，新创作台的写入直接走动作。

## 11. 横切链（2026-11-11 补）

§2–§9 的八条主链路与 §10 的例外登记不变；这里补四条后来长成、跨多条主链的链路：统一输入、能力包、账号身份、证据合同。格式同上：每个环节一行，写清归谁、输入输出、身份与权限、失败时、事件与记录。

### 11.1 链 A：统一输入（composer）的 `+` 来源

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面发请求 | `apps/workbench/src/browser/assistant/composer.ts`，经 `packages/ui-host/src/request-client.ts` | 输入框的 `+` 菜单打开、按 `query` 变化 → `POST` `/api/composer/sources`、`/api/composer/pick` | 页面会话凭据加一次性键；页面只带自己的请求，不带身份 | 助手把失败变成带 `code` 的 `Error`；页面忽略已过期的选取 | 无 |
| 2 | 路由与绑定 | `apps/local-host/src/web-catalog-routes.ts`（没有项目时只列 Home 来源）、`apps/local-host/src/web-project-platform-routes.ts`（项目里列本项目来源）→ `apps/local-host/src/composer-sources-http.ts` | 路径加项目 → 绑定的动作客户端 | 项目由 Host 按路径给；`bindLocalWebActions` 按页面内置权限集与 Runtime grant 造调用者；插件页面没有进这个入口的路（页面授权只到它自己的路由） | 405 只收 `POST`；请求关闭时 `actions.cancelled`（`AbortController` 转成 `caller.signal`） | 无 |
| 3 | 列来源 | `apps/local-host/src/composer-sources-http.ts` 的 `isSource`，按 `view.action.composer_source` 从动作目录挑；声明形状在 `packages/contracts/src/platform/composer.ts`；来源名按声明的 `title_text`、插件名按 Manifest 的 `name_text`，由同文件 `sourceWords` 从此刻运行的发行物取当前语言的词（`apps/local-host/src/running-plugin-text.ts` 的 `runningPluginText`：安装记录正在运行这份 Manifest，读这个运行实例的语言文件，与插件目录同源；内置、装上的和 `molis-work plugin dev` 跑的插件一样；运行的 Manifest 没有声明这个来源、或缺词时用原文 `title` 与插件名） | 目录 → 每个可用来源的 `capability_id`、`provider_id`、标题（按页面语言取插件语言文件里的词） | 只列此刻发现得到、对这个层（`plain`／`ai`）开放且被授权的来源；只按登记与声明取词，不按插件名开分支 | 来源停用、卸载或不再授权就不列，不报错 | 无 |
| 4 | 选一项 | 同一文件：只调第 3 步列出的那一个精确能力 | 查询词、`limit`、当前对象（只在来源自己的 `subject_kinds` 内）→ 资料引用 | 调用者仍是页面这个人；来源不能借这次调用拿到别的东西 | 来源不在了 → `composer.source_unavailable`；来源返回不属于自己的资料 → 同一个码 | 无（只读；不写业务数据） |
| 5 | 收下与显示 | 页面把 `MaterialRef` 放进这次输入，不落业务数据 | 资料引用 → 输入里的 `@` 项 | — | 页面重画时丢弃过期结果 | 无 |

**守住它的用例**：`tests/composer.e2e.test.ts`、`tests/composer-board.test.ts`、`tests/todo-composer-pick.test.ts`、`tests/web-route-table.test.ts`。

### 11.2 链 B：能力包（kit）

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面 | `apps/workbench/src/settings-kit.ts` 与 `apps/workbench/src/browser/kit/`；宿主在 `apps/local-host/src/kit-settings-http.ts` | 打开能力包页 → `POST` `/api/kit/*`（个人空间）或 `POST` `/projects/<项目>/api/kit/*`（项目里），每条地址一个动作：`list`、`package-export`、`prompt-overrides/export`、`prompt-overrides/preview`、`prompt-overrides/confirm` | 页面会话凭据；页面不带身份 | JSON 错误按 kind 给状态 | 无 |
| 2 | 动作 | `kit.catalog.list`，合同在 `packages/contracts/src/services/kit.ts`，提供方 `system.kit`，由 `apps/local-host/src/kit-actions.ts` 登记 | 空输入 → 包与条目 | 只给本人；服务按调用者自己的目录与权限收集 | 报告者不可用或超时变成一条 issue，不挡整页 | 成功的读取不留行；失败的读取按调用记录规则留一行 |
| 3 | 收集 | `horizontal/kit/src/index.ts` 的 `gatherKit` | 一次发现 → 并行调用各上报者一次，等待各自返回或失败。调用者取消时停止等待 | 用调用者自己的客户端；`KIT_SYSTEM_REPORTERS` 是信任边界：宿主登记的系统提供方才能替别人说来源和包 | 取消向上传递。单个上报失败或条目重复（`kit.report_invalid`）记为该来源的问题 | 无（每次都重收，不存） |
| 4 | 上报者 | `apps/local-host/src/kit-mcp-reports.ts` 与各主人：Skills、Agent 定义、Agent 工具、Characters、MCP、连接器、插件安装服务（报包头） | 主人的声明与账目 → `KitReport` | 由各自动作的受众决定能报到哪一层 | 单个主人失败只影响它的条目 | 无 |
| 5 | 页面回执 | 页面画「包 → 条目」，包的开关状态从它自己的插件与条目读出；导出与导入在 `apps/workbench/src/browser/kit/files.ts` | 目录 → 界面；导出一个文件：内容包走 `/api/kit/package-export`（`plugins.package.export`，提供方 `plugin-install`），提示词改写走 `/api/kit/prompt-overrides/export`，含空白正文的文件在预览时整份拒绝，有效正文保留首尾空白。导回时 `/api/kit/prompt-overrides/preview` 与 `/api/kit/prompt-overrides/confirm` 逐条确认；内容包经 `sessionStorage` 的 `molis-work:kit-package` 交给插件设置页的安装评审（`apps/workbench/src/settings-plugins.ts` 读一次） | 导出的是标准内容包（无运行期签名）与本人自己的数据文件；装不装仍由插件设置页的安装评审决定，能力包页不另调 `/api/plugin-trust/` | — | 无 |

**守住它的用例**：`tests/kit-catalog.test.ts`、`tests/kit-export.test.ts`、`tests/security-invariants-kit-catalog.test.ts`。

### 11.3 链 C：账号身份与页面会话（`/api/personal`、`/api/account`、native attach）

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 桌面／浏览器进入 | `apps/workbench/src/arrival/shell.ts`、`apps/workbench/src/browser/personal-account.ts` | 先读原生会话与浏览器会话（`/api/personal/status`、`/api/personal/status?browser=1`；后者走浏览器 cookie、不经桌面原生桥），两者身份不同才用一次性票据 `POST` `/api/personal/native-attach?ticket=…` | 原生票据由 Host 发出、一次一用；`browser=1` 只回答浏览器已有哪个页面会话，页面还没有身份 | 401「客户端登录凭据已失效」 | 无 |
| 2 | 换页面会话 | `apps/local-host/src/personal-http.ts`（`createPersonalAccountHttp`、`createNativeWebAttachment`、`consumeNativeTicket`）、`apps/local-host/src/personal-web-sessions.ts`、`apps/local-host/src/personal-native-session.ts` | 票据 → `Set-Cookie` 页面会话 | 票据核过才给会话；会话决定后续请求的页面身份 | 403／401 按原答复 | 进程内的页面会话表 |
| 3 | 登录、切换、登出 | `apps/local-host/src/personal-http.ts`、`apps/local-host/src/personal-auth.ts`、`apps/local-host/src/account-host.ts` | `/api/personal/login`、`switch`、`logout`、`space`、`status` → 状态或跳转 | 身份隔离由 `account-host.ts` 守：借用会话只许 BIND／REPLACE，借用的会话不能登出 | 已有账号操作在途 409；身份不一致 403 | 账号账本与会话表；不含业务数据 |
| 4 | 页面过渡 | `apps/workbench/src/browser/account-transition.ts` | 当前页面会话与 meta → 能否切换／刷新 | 以页面会话为准；meta 或页面会话缺失时失败关闭，不静默 no-op | 不能确认就停在原页并提示 | 浏览器内状态 |
| 5 | 缓存与刷新页 | `apps/local-host/src/account-refresh-pages.ts`、`apps/local-host/src/account-session-storage.ts` | 在途页面集合 → 切换前等它们离开（30 秒上限） | 只有本人能触发切换 | 超时只清准备状态，不丢会话 | 进程内记录 |

**守住它的用例**：`tests/personal-http.test.ts`、`tests/security-invariants-account-host.test.ts`、`tests/desktop-account-entry.test.ts`、`tests/account-cache-isolation.e2e.test.ts`。

### 11.4 链 D：证据合同（`agent.evidence.check`）

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 引用证据 | 平台认可的核对报告（`acceptance.reports.submit`：`apps/local-host/src/acceptance-actions.ts` 委托核对，`modules/acceptance/src/service.ts` 如实记录报告；验收证据不分档，无三档 `weigh()` 门槛，如实展示谁报的、跑了什么、结果如何） | `run_id` 加本会话一轮里被引用的命令 `call_id` → 平台查核客观回执并如实记录报告方、命令与结果，由人结合上下文认可 | 调用者是 Agent 或 workflow；会话由 Host 绑定，不从输入读 | 认可自己的错误码 | 认可库里的核对记录 |
| 2 | 动作入口 | `agent.evidence.check`，合同在 `packages/contracts/src/services/agent-host.ts` | 上面两项 → 事实 | 受众是 `agent`／`workflow`，插件按 Agent 动作的受众规则看得到它，由处理器拒绝（插件和没有绑定会话的调用一律拒绝）；项目 scope，`scheduling: "concurrent"` | 未绑定会话、插件或本人调用 → 拒绝 | 读取；成功不留行 |
| 3 | 核对范围 | `horizontal/agent-host/src/recovery-actions.ts` 的 `checkEvidence`：只认可信上下文里的 `runtime_session_id`，逐 Runtime 读这一轮 | 会话加 `run_id` → 这一轮的会话与 owner | 会话不属于调用者项目或这一轮不在这会话里就继续找；读失败单独保留，不当成「不是这轮」 | 找不到这一轮 `agent.run_unknown`；读不到会话 `agent.capability_unavailable` | 无 |
| 4 | 给事实 | 同一处理器：读这一轮的命令回执与执行记录，给「有没有回执、退出码、超时／取消、之后有没有再改文件」 | 回执 → 事实，不返回输出、不再跑命令 | 返回前再 `beforeEffect()` 与权限尾检 | 没有回执的引用答 `recorded: false`，不写成成功 | 无 |

**守住它的用例**：`tests/security-invariants-agent-evidence.test.ts`、`tests/security-invariants-acceptance.test.ts`。

### 11.5 链 E：项目资料（`system.materials`）

第 06 批 Files 退役后，项目文件夹的浏览、阅读、固定快照和选区只有这一条路；工作台侧栏、主区「资料」、选择器、Coding 文件面、Diff 都从这里取。

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面请求 | 工作台 `src/browser/` 下的 `side-tools/files/entry.ts`、`materials/reader.ts`、`knowledge/picker.ts`、Coding 的 `browser/main/files-face.ts` | 打开来源／条目／正文、按引用读、固定全文或选区、把前后两版交给 Diff → `GET /api/side/files/sources?first_pages=1`、`/api/side/files/entries|content|raw`、`POST /api/materials/open|read|capture|pinned`、`GET /api/materials/content|position` | 页面会话凭据；项目由宿主按路径给，页面不带身份；本人调用的写动作仍走页面自己的权限 | 404 来源不在、400 预览参数缺失、`actions.subject_unavailable|subject_changed|forbidden|input_too_large` 按操作给；一个来源失败不遮住其余来源 | 无（读取）；调用记录按动作规则留行 |
| 2 | Host 资料服务 | `apps/local-host/src/materials-http.ts`、`system-materials-actions.ts`、`materials.files.entries/content` | 上面的请求 → 调 `projects.directories.get`、`projects.workspace.files.read`；打开/固定走同一项目连接的事务 | 调用者由 `localWebActionContext` 造，资料服务只拿 `workspace:read` 加 open/capture 的 `artifact:read|write`、`storage:private`；文件读取按调用者当前可读的文件夹解析，个人固定版本还比 `owner_actor_id` | 文件夹不在、路径越界、指纹不符、选区失效、内容超过内联上限都拒绝；拒绝不写过程项/端口/事件 | 打开写阅读位置和 `files` 输出；固定写过程项、端口和两库复制日志，同事务提交 |
| 3 | 知识来源 | `horizontal/knowledge` 的 `workspace_file` 来源与 `workspace.ts`；选择器用 `knowledge.glob` 列目录、`materials.read` 读 revision | 项目文件夹的相对路径 → `workspace_file` 引用；只存引用，不存正文 | 由调用者的目录权限决定可见条目；来源不借调用拿到别的目录 | 目录不在、引用脱钩、越权读取按 knowledge 与资料服务的拒绝 | 无第二份正文；`materials.recent`／`origins` 只记引用与现读出处处 |
| 4 | 消费方 | Diff 的默认来源、Coding 的「打开资料」、Goal 的固定版本 | `{ plugin_id: "system.materials", port }` → 当前输出；或 `MaterialRef` → 固定快照/选区 | 默认绑定按当前完整 subject 的同意；旧 Files 同意撤销后不生效；`resolvePortInput` 核来源、类型/schema、输出引用、producer UUID 与个人 owner | 来源不在、同意撤回、类型不符、版本不可读都拒绝，不交旧内容 | 端口投递与消费沿 Runtime；固定成果版本仍归成果库 |

**守住它的用例**：`tests/system-materials-actions.test.ts`、`tests/side-panel-platform.test.ts`、`tests/coding-workbench.e2e.test.ts`。

### 11.6 文档、最近邮件和网站读取

- `artifact-document-import.ts` 按来源和连接方式选账号，`IntegrationRegistry.accountRead` 固定分区、插件实例和授权。`connectors/access.ts` 的 `withAccount` 只交出本次读取的账号句柄。worker 的 `documents[id].read` 报告凭据被拒后，宿主至多刷新一次 OAuth 并重读，保存前再次核对实例、授权和连接版本。
- `web-context-onboarding.ts` 按登记顺序列出邮箱，`context-onboarding-sources.ts` 交给 `recent_mail[id].read` 读取选定账号。账号请求由宿主对已确认的地址签名。`context-onboarding-read.ts` 在接收文件和保存引用前核对授权。
- `plugin-materials-service.ts` 和 `web-query-pull.ts` 进入 `material-source-providers.ts`。宿主先抓公开页，按域名找 `IntegrationRegistry.siteReader`。worker 的 `site_readers[id].read` 只能经 `fetchMaterialPublicBytes` 跟读，重定向与后续请求沿用原域名限制。未启用、未匹配或插件故障时用原页读普通文章。取消、撤权和地址拒绝终止读取。

## 12. 工作记录写入、查询与管理链（2026-11-14 补，第 28、29 批）

采集层（`horizontal/observation`，用户看到的名字是「工作记录」）只拥有观察记录、证据快照、覆盖登记与缺口、用途开关及保留清理设置；业务事实、对象身份和正式状态仍归原主人，记录里只放（主人、类型、id、版本）的引用。三条写入路最后都进同一个内存队列（`ObservationWriter.enqueue`，每 250 毫秒或满 200 条一个事务）和同一个 Home 库 `<Home>/observation/observation.db`，不各写一份；读取与记录管理经同一套 `system.observation` 动作对外服务。合同见 [observation-collection/contract-design.md](../../specs/observation-collection/contract-design.md)。

### 12.1 链 A：动作调用 → 结算出口 → 采集层

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 结算 | `packages/kernel/src/action-settlement.ts` 的 `settleCall`／`settleCallSync`、`refuseCall`：处理器结果或失败、处理器之前的每一种拒绝都只报一次 | 调用上下文 → `CallReports.settled`（诊断，不含内容）和 `CallReports.observed`（采集出口，含输入、结果、起止、处理器是否已开始、`invocation_id` 与父调用） | `call_id` 来自入口打开的作用域；`invocation_id` 由 `withInvocation` 每次调用新给，父调用是进入这次调用前正在跑的那一个 | 出口抛错不改调用结果（`report` 的 catch）；被拒与处理器开始后的失败仍各有一条最小记录 | `observed` 钩子 |
| 2 | 装配 | `apps/local-host/src/local-host.ts` 的 `reports`、`apps/local-host/src/project-host.ts` 的 `hostCallReports`、`apps/local-host/src/observation-host.ts` 的 `observed` | 钩子 → `ObservationLayer.observed` | 调用上下文；`refusalExpected` 判定的预期拒绝不记（标记由 `expectingRefusal` 给；页面找可选区域） | 记录失败只记缺口 | 无额外业务记录 |
| 3 | 一行记录 | `horizontal/observation/src/exit.ts` 的 `exitRecord`、`horizontal/observation/src/records.ts` 的 `pendingRecord` | 调用事实 → `action.call`：处理器前拒绝只留动作、结果与错误码；处理器开始后的失败不留输入结果；成功留输入与结果快照，本人页面读取的结果只留摘要与长度；成功读取一分钟内按 `call_id`、运行会话、actor、动作和摘要合并，AI 的工具尝试只在自己这次内合并；失败另记由错误码推出的 `failure_class` | 主人是 `service:gateway`；`actor`、`project_id`、`install_id`、入口来自调用上下文；来源类别按 §5 | `observation.*` 自己的调用不进出口（按提供方 `system.observation` 认，不按名字前缀） | `action.call` 进队列 |

**工具尝试怎样连到动作（63-1）。** 一轮的工具都在 `horizontal/agent-host/src/adapters/prologue-action-tools.ts` 的 `bindRoundTools` 绑上执行器，子代理的也在这里。执行时经端口 `toolAttempt`（`prologue-ports.ts`，`apps/local-host/src/system-agent-service.ts` 接上 `withToolAttempt`）打开 `horizontal/observation/src/attempt-scope.ts` 的范围，编号取自运行时盖在调用上的 `origin.run` 与 `callId`，不读参数。范围内的动作出口、平台服务和插件上报都经 `pendingRecord` 带上 `run_id` 与 `detail.tool_call_id`。装进来的插件在工作进程里回调宿主时沿用发起那次的上下文，不断链。工具结束范围即关。结束前已发出的动作按开始时刻仍归这次尝试，取消和超时也找得回来；之后才开始的后台工作不带编号。不改 `packages/kernel`，也不往 `ActionCallContext` 加字段。

### 12.2 链 B：平台服务 → `ObservationSink` → 采集层

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 绑定 | `horizontal/observation/src/service.ts` 的 `sink(service)`：一件事开始时（一轮运行、一次唤醒、一次连接器拉取）`bind(origin)` | 调用上下文或 `ObservationBackgroundOrigin` → 记录器 | 主人是 `service:<name>`，事实必须以该服务的前缀开头，否则按行记 `fact_not_owned`；服务没装配就什么也不记 | 绑定与记录不抛、不等、不读库 | 队列 |
| 2 | 接入点 | `horizontal/agent-host` 的运行投影（`prologue-run-store`／`prologue-run-observation`）、`apps/local-host/src/partition-observation.ts` 的 `dueWakeupRecord`、`apps/local-host/src/connectors/access.ts` 的 `recordPull`（断线也记失败）、`apps/local-host/src/assistant/assistant-work-records.ts`、`apps/local-host/src/agent-definitions/skill-round-records.ts`（一轮的 Skill 走到哪一步，由目录判定后上报）、`apps/local-host/src/observation-grants.ts` 的 `recordGrantChanges`（无运行层时直接开 Home 库） | 运行事件、到期唤醒、拉取、面板写入、授权变化 → `agent.*`、`scheduler.due_wakeup`、`connections.pull`、`assistant.work`、`grants.*` | 身份在绑定时固定；Prologue 的事件晚于发起动作回来也不丢；每种事件记不记在 `prologue-event-recording.ts` 的 `RUN_EVENT_RECORDING` 列全，用量归到回执写明的模型；中断后由本人关闭的一轮从账本补记恢复与结束；来源范围只由宿主入口用 `withObservationSource` 给 | 记录器故障不回传业务；插件上报失败由插件吞掉，业务照常 | 见 `horizontal/observation/src/coverage-plan.ts` |

### 12.3 链 C：外壳与插件 → `observation.report` → 采集层

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面发送 | `apps/workbench/src/browser/shell/work-records.ts`（唯一发送处；全局搜索、情境条、开场建议、首页建议调它） | 界面阶段 → 队列；每 2 秒至多一次，页面隐藏／离开时循环分批 `keepalive` 立即排空；一批至多 100 条 | 页面不带身份；项目页经 `host.route` 加项目前缀 | 失败不改页面 | `ui.open`、`ui.dwell`、`ui.candidates`、`ui.locate`（含 `loading` 与外壳历史后退的 `returned`） |
| 2 | 路由与门 | `apps/local-host/src/observation-shell-entry.ts`、`apps/local-host/src/web-entry-actions.ts` 的 `webEntryDoor.entryOf` | `POST /api/observation/ui` 或 `/projects/<id>/api/observation/ui` → 这次请求的入口凭据 → `observation.report` | 只服务本人、没有 `host_plugin` 与 `delegated_by`、项目与签发时一致；别的路由、插件页面、手写的 `user` 调用一律 `actions.forbidden`；`owner = shell`，只收 `ui.*` | 拒绝，不写记录；`S-observation-records` 有拒绝用例 | `ui.*` |
| 3 | 插件上报 | `plugins/native/workflows/src/observation.ts`、`plugins/native/workflows/src/plugin.ts`；能不能调问统一权限服务 | 工作流每次交接 → `observation.report`，以自己的安装身份、业务写完之后 await | 插件主人取宿主签发的 `host_plugin.plugin_id`，只收自己前缀；受众只有 `user` 与 `plugin` | 上报被拒或失败不改业务；动作被取消或撤权后不再报失败步骤（S-35） | `io.molis.work.native.workflows.step` |
| 4 | 上报处理器 | `horizontal/observation/src/report.ts` 的 `handleReport` | 一次上报 → 逐条前缀校验、入队；不限每日累计字节或条数，保留 `L5-15` 64 MiB 磁盘上限与 90 天滚动清理护栏 | 上报方从调用上下文取（插件安装或外壳），不从输入读 | 上报超限、上报方未知、事实不属于自己前缀各自的 `observation.*` 错误码；超限按上报方记一段 `lost` | 合格事实进队列 |

### 12.4 落盘、证据与清理

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 写批 | `horizontal/observation/src/writer.ts` 的 `flush`、`horizontal/observation/src/evidence.ts` 的 `resolveEvidence` | 队列 → 一个事务：脱敏、带密钥的 HMAC 摘要、gzip、本机正文保护加密、按摘要只存一份；同时更新覆盖登记 | 密钥只在 Home 的密钥库（`system:observation:evidence:v1`、`system:observation:digest:v1`） | 写失败按覆盖行记一段 `lost`；密钥取不到记 `missing: not_obtained` 与一段 `unavailable`；上次进程没写完就退出的，下次启动记 `unknown_exit` | `records`、`evidence_blobs`、`record_evidence`、`coverage`、`coverage_gaps`、`report_quota`、`writer_state` |
| 2 | 删项目 | `horizontal/observation/src/lifecycle.ts` 的 `OBSERVATION_HOME_TABLES.forgetProject`（`clearProjectRows` 加 `collectUnreferenced`，经 `forgetHomeProject` 在 `observation.db` 的一个事务里跑；`apps/local-host/src/project-deleted-owners.ts` 从宿主名单推出这一步，运行中的 Host 由 `observation-host.ts` 按 id 接管） | 目录提交后的删除回执 → 丢掉这个项目还在队列里的记录，删库里的行与覆盖，回收无人引用的证据，并拒绝之后对这个 id 的写入直到目录里再有同 id 的项目 | 删除身份只来自目录提交的回执 | 库写不了就抛，删除步骤待重试；Idempotent | 项目的数据一并清掉 |
| 3 | 清插件数据 | `apps/local-host/src/plugin-executor.ts` 的 `observationPluginDataCleared`、`horizontal/observation/src/lifecycle.ts` 的 `purgePluginRows` | 卸载时选了清除（或之后丢弃保留的数据）→ 删插件自己的记录；它答过或发出的调用记录保留「谁调了什么、结果」，证据改成 `missing: purged`，覆盖登记记一段 `purged` | 安装记录给出的 `plugin_id`、`install_id` 与提供方 id | 失败留给下次清理；不因清理失败改变卸载结果 | 行保留，正文去掉 |
| 4 | 历史查询与证据读取 | `horizontal/observation/src/read-actions.ts`、`access.ts`（`observation.records.query`、`evidence.get`、`evidence.list`、`coverage.get`） | 按 `work_ref`、`call_id`、`run_id`、`subject`、时间、平台版本或 `after_seq` 增量游标查询记录，解封证据快照或经主人当前读取动作核对引用可解析性，合并覆盖计划与缺口 | 受众含 `user`、`agent`、`workflow`、`plugin`、`mcp`；非本人受众只能读当前 `context.project_id`、不得跨项目或用 `lookback`；本人跨项目由宿主现算当前可读且未关闭项目集合（S-observation-records）；用途开关（`assistant`、`evaluation`、`export`）关闭时查询与凭已缓存 `record_id` 读证据立即拒 `use_disabled` | 主动助理、效果评测与导出默认不混入模拟来源（本人回看保留并标注 `source_class`；显式请求可覆盖）；已删或不可读对象如实标 `missing`／`unverified`（仍存在标 `resolved`），不猜、不补写 | 读取不产生自身 `action.call` 记录（`system.observation` 出口豁免） |
| 4a | 统一汇总 | `horizontal/observation/src/summary.ts` 的 `handleRecordsSummarize`（`observation.records.summarize`），筛选与 `records.query` 共用 `read-actions.ts` 的 `recordFilters`；评测经 `horizontal/evaluation/src/observation-bridge.ts` 调它 | 同一批记录 → 工具尝试、动作、模型请求、Skill 阶段与业务成果的合计和分组。谁能证明哪类成果、按什么计，只看合同 `observation-summary.ts` | 同上一行；别的项目的记录既数不到，也不说有 | 对不上的单列为缺证，不按时间或名称配对；未知用量不补零 | 不写记录 |
| 5 | 记录管理、占用与清理 | `apps/local-host/src/observation-http.ts`（`/api/observation/*`，经 `bindLocalWebActions` 调动作目录）、`horizontal/observation/src/management-actions.ts`、`cleanup.ts`、`space.ts`；前端按需脚本 `apps/workbench/src/browser/work-records/` | 暂停／恢复记录、切换用途开关、改自动保留期、统计五类记录与快照及项目占用、预览与执行手动范围清理、宿主启动执行到期清理 | 管理动作仅对本人非委托会话开放，插件页面请求拒 `actions.forbidden`（`S-observation-records` 8～10） | 容量提醒线到达后只提醒不自动删记录、不阻断写入；`observation` 块与登记结构不一致时只拒采集层与评测打开该块（记录按丢失段计、业务照常），不阻塞整个 Home | 暂停刷完队列后恢复记 `by_rule: recording_paused`；自动到期与手动清理单事务删记录、回收无引用快照并记 `expired` 缺口，绝不删业务内容 |

**守住它的用例**：`tests/observation-layer.test.ts`、`tests/observation-management.test.ts`、`tests/work-records-board.test.ts`、`tests/observation-agent-runs.test.ts`、`tests/observation-agent-events.test.ts`、`tests/observation-assistant-work.test.ts`、`tests/observation-coverage-plan.test.ts`、`tests/observation-grant-changes.test.ts`、`tests/observation-manual-work.test.ts`、`tests/observation-shell-stages.test.ts`、`tests/observation-source-classes.test.ts`、`tests/observation-workflow-steps.test.ts`、`tests/observation-attribution.test.ts`、`tests/observation-summary.test.ts`、`tests/model-attempt-receipt-sample.test.ts`、`tests/security-invariants-observation-records.test.ts`、`tests/schedule-task-runner.test.ts`（唤醒记录 `call_id`）。

## 13. 技能编辑、试用与保存链（2026-11-17 补，第 42 批；2026-12-05 第 113 批波 4 改为保存即生效，决定 70）

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 打开表单 | 设置 › 能力包页（`apps/workbench/src/browser/kit/`）读 `skills.authored.read`、`skills.sources.read`、`skills.cases.list` | 自己的技能 / 别的技能的一份 / 来源的新版 → 表单字段；什么都不写 | 本人 | 读不到如实提示 | 无 |
| 2 | 改与预览 | 页面本地改字段。本人已保存且未改的正文按 `skill_id` 和 `sha256` 在原范围回读。`skills.authored.revise`、`skills.trials.run` → `HostCompleteText`（`apps/local-host/src/agent-definitions/skill-workshop.ts`） | 一句话改 → 改后的字段交回表单；一个已知答案 × 入口（助理/插件场景）× 两边（现在生效的或原来的/正在改的）→ 结果与判定；都不保存 | 本人；只调模型、无工具；试用的动作记录来源 `trial` | 无模型 `actions.connection_required`；回答整份交回不截短（不是表单字段的标 `json_invalid`、表单不动）；试用的裁判失败时结果照样交回、判定为 `unknown`，某一格失败或超时只标那一格 `failed`（带错误码）、其他格照常交回；只有取消或撤权不交回（C-09） | 该动作的 `action.call` 标 `trial` |
| 3 | 已知答案 | `skills.cases.{put,remove}`（`skill-cases.ts`） | 已保存技能的已知答案；新技能的先留在页面，保存后一起记下 | 本人；技能要是这个范围里自己的 | 写入事务核验技能归属与字段有效（无条数上限，决定 87 `A5-1`） | `skill_cases` |
| 4 | 保存 | `/api/plugin-trust/skills/authored/save` → 安装提供方（`skill-authoring.ts` 的 `saveOwnSkill`） | 字段 → 安装「我的技能」包（只留这一版），立即生效；新技能保存后就在用（本人随时可以关掉）；`lineage` 在安装的同一次提交里记下 | 只给本人；助理/MCP/工作流/插件页面都拒绝 | 字段/重名/场景不可用拒绝；来源记不下整次保存不生效 | 已生成分发包；来源 `skill_lineage` |
| 5 | 收尾 | 页面调 `skills.settings.set`（`turnOffSource`） | 保存改的一份后关掉原来的（按使用的地方） | 本人；关不掉如实提示 | 关不上不影响保存，页面说清 | `skill_settings` |

**守住它的用例**：`tests/skill-workshop.test.ts`、`tests/skill-save-lifecycle.test.ts`、`tests/security-invariants-skill-authoring.test.ts`、`tests/security-invariants-skill-authoring-ownership.test.ts`、`tests/security-invariants-plugin-pages.test.ts`、`tests/skill-authoring.e2e.test.ts`、`tests/capability-pack-board.test.ts`；观测来源见 `tests/skill-workshop.test.ts` 的「the try's own action call is recorded as a trial」。

### 13.1 角色装配的技能与单次调用照技能做（第 127 批 127-3）

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 |
| --- | --- | --- | --- | --- | --- |
| 1 | 声明 | 角色（`AgentRoleDeclaration.skills`）、Character（`CharacterRoleContent.skills`）、指令（`PromptDeclaration.skills`） | `SkillRef` 列表：平台模块自己登记的方法（`host-methods.ts`，个人助理与 Shelf）、插件自家 `methods` 或别的包 | 装配技能的插件要声明 `skills:read`（SDK 检查） | 写法不对时声明被拒 |
| 2 | 开轮列出 | `horizontal/agent-host` `AgentHost.start()`（`role-skills.ts`） | 角色与 Character 的技能 → `skill_round.assembled`；经 `AgentRoundSkillCatalog.assembled` 读目录，列成「Role skills」材料，附内部指令 `system:agent-host/role-skills`，并给本轮加上 `skills.body.read` | 以发起插件或助理的身份读目录；本人关掉的、本轮不用自动技能时不列 | 目录读不了时本轮不开始 |
| 3 | 按需读取 | 本轮模型调 `skills.body.read` → `apps/local-host/src/agent-definitions/skill-catalog.ts` | 装配的技能不看 `applies_to` 和默认开关，计入 `auto_chars` | `skill_round` 只由宿主写入 | 关掉的返回 `off`，超额返回 `over_limit` |
| 4 | 单次调用 | `apps/local-host/src/agent-definitions/instructions.ts` `preparePrompt` → `horizontal/prompts` `PromptRegister.prepare({ methods })` | 指令正文 → 技能正文（平台模块的方法、系统包或插件登记的方法）→ 回复语言行 | 不看本人的技能开关：调用点名了要照哪份做 | 技能不在时拒绝调用 |

**守住它的用例**：`tests/role-skills.test.ts`。

## 14. 界面文字取词与报错链（2026-12-12 补，决定 97）

界面上给人看的每句话都从它主人的词典取；写法规则见[代码质量规范第 9 节](CODE-QUALITY-AND-ANTICORRUPTION.md#9-界面文字归属决定-97)。

### 14.1 链 A：取词与格式化

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 写词 | 平台词典 `apps/workbench/resources/locales`、插件的 `locales/<语言>.json`、语言登记 `languages.json` | 编号 → 各语言的整句，参数用 `{名字}` 空位 | 只认自己前缀；跨主人只开放 `common.*` | 缺译、参数不一致由翻译检查拦 | — |
| 2 | 取词 | 开发包 `@molis-ai/molis-work-plugin-sdk/ui` 的 `t` / `say`，参数 `listArg` / `dateArg` / `numberArg` | 完整编号 + 参数 → 当前语言的句子；列表、日期、数字按显示时的语言排版 | 语言由平台给，代码不判断语言 | 找不到键显示规定的后备，记一条问题 | `ui.text_*` 问题码 |
| 3 | 插件的词从哪来 | 宿主 `apps/local-host/src/ui-text-provider.ts`：此刻运行的发行物优先（`runningPluginText`）；不运行时按安装记录读它运行的包（`installationText`，按 Manifest 找是 `pluginPackageText`，按 UUID 是 `pluginIdText`、`installedPluginWords`，按声明是 `declarationText`）；平台部件（Shelf、创作台）读自己包里的文件（`platformSurfaceText`） | 安装记录（还没有记录时，按它将成为的那一行：`preinstalledRow`）→ 包里的语言文件：预装的读应用目录里的包，人装的读 Home 存的包；动作名与提供者名、成果类型名、目录与市场、授权与设置标题、库打不开时的名字都走这一条 | 预装与人装同一条路（129-6 ③）；安装记录须是这个 UUID 自己的、没卸载、不是人装在清单 UUID 上的包，包须仍声明这条记录的 Manifest（摘要一致），只声称同一 UUID 的 Manifest 读不到（`S-running-plugin-text`、S-75）；停用的插件包读得到就照常有词（用户 2026-12-18 定） | 包读不到：用 Manifest 原文；Home 插件运行库读不了时，库打不开的卡片与已保存的插件一律叫「插件」，不显示 UUID | — |
| 4 | 插件名 | 宿主 `pluginNameWords`（`packages/ui-host`）；跨进程用 `plugin_text` | 插件清单的 `name_text` → 当前语言的名字，填进平台句子的 `{plugin}` | 名字只用来显示，选目标与权限只看 `plugin_uuid` | 没给译名用原名；插件没装或停用时说没有可接手的插件 | — |

**守住它的用例**：`tests/ui-text-tools.test.ts`、`tests/plugin-sample.e2e.test.ts`、`tests/plugin-english-name-declaration.test.ts`、`tests/host-ui-text.test.ts`、`tests/plugin-directory.test.ts`、`tests/action-catalog-wording.test.ts`、`tests/probe-plugin.test.ts`（`display_off`）、`tests/security-invariants-ui-text-page.test.ts`。

### 14.2 链 B：报错给人看的话

| # | 环节 | 归谁 | 输入 → 输出 | 身份与权限 | 失败时 | 事件与记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 抛错 | 插件或宿主用 `defineErrorCodes` | `ActionError(code, 英文说明, { kind, details, text_key, text_args })` | `text_key` 只能是自己前缀或共用拒绝句（`pluginMayNameTextKey`） | — | — |
| 2 | 转响应 | 开发包 `actionErrorResponse` | → `{ error, code, text_key?, text_args?, details }` | — | 没有自己话的失败写 `actions.execution_failed` + `common.error.internal` | — |
| 3 | 出口 | `apps/local-host/src/ui-error-words.ts`（`localizeActionErrorResponse`、`localizeWebErrorBody`） | 词条编号 → 按错误码找 `common.error.*` → 通用句 | 插件词条只认宿主实际调用的那个插件，错误体自称的归属不算 | — | 响应带诊断编号 `diagnostic_id` |
| 4 | 排错 | 宿主日志 `host-log.ts`、「设置 › 诊断」 | 错误码 + 诊断编号 → 对应日志行 | 日志只记键，不记原文 | — | `call_id` |

**守住它的用例**：`tests/action-error-model.test.ts`、`tests/host-pages-error-model.test.ts`、`tests/security-invariants-plugin-install.test.ts`。
