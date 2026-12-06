# 第 113 批 P1「页面授权与本机路径」第三轮

写手任务 `p1pa3`。分支 `p1/113-p1-page-auth-1205`，三轮比较基线 `a06098e73f`，本轮起点 `6fc5d7c5e7`。前两轮已在 HEAD，本轮改动在工作树，未提交。以下行号指当前工作树，删除项标旧位置。

**第三轮已接通三种页面归属。** 浏览器页面在签发时就跟随原 WebSession，受信进程页面跟随签发它的 socket，进程内本人预览跟随调用者的取消信号。同时具备传输和调用者信号时，任一方结束都回收页面。15 个无宿主定向用例通过。真实 HTTP、浏览器、终端和两条首页审批用例留给统筹在构建产物上复跑。

## 三轮合并改动

| 位置 | 行为及对应底线 |
| --- | --- |
| `apps/local-host/src/permission-host.ts:57`、`:75`、`:84`、`:112`，`tests/project-approvals.test.ts:962`、`:975` | **C-03**。读、写、删除共用真实路径检查。逐级寻找最近存在的祖先时先查符号链接自身，拒绝悬空链接和经过链接的根，允许真实父目录下待创建的目标。撤回首轮在路径层引入的项目目录查库及其依赖。基线用例原文恢复，新增三个 effect 的实际文件系统断言。 |
| `apps/local-host/src/web-sessions.ts:74`、`:95`、`:175`、`:190`、`:274`、`:305`、`:317` | **C-01、C-09、C-11 / S-web-sessions**。通用 HTTP 鉴权后，页面从签发请求取得实际的 WebSession、撤销信号和读者校验。首个 HTML 导航只有 cookie、尚未发出带页面证明的请求，也立即订阅撤销。后续 HTTP 调用和关闭都核对签发会话。仅带 cookie 的同会话 GET 可在渲染失败时清理自己的记录。真实 HTML 签发点在 `apps/local-host/src/installed-plugin-http.ts:198`、`apps/local-host/src/installed-plugin-page.ts:37`。 |
| `apps/local-host/src/web-sessions.ts:33`、`:295`、`:328`；`apps/local-host/src/home-page-authority.ts:54` | **C-09、C-11**。经私有控制头认证的请求以原 socket 为归属。同一 socket 上开的页共用一个关闭监听。同一宿主和控制凭据的后续请求可从另一条连接读取；签发连接销毁当即失去权限，关闭事件回收页面并取消在途请求。 |
| `apps/local-host/src/plugin-page-authority.ts:174`、`:180`、`:207`、`:235`、`:239`、`:262`、`:272`、`:299`、`:318`、`:340`、`:383` | **C-09、C-11 / S-47**。去掉插件页空闲时钟、页面文案固定截止时间和旧过期标记。插件页、文案读取及释放、在途动作与离页收尾保留原会话、来源安装和项目检查。回收时取消已绑定请求、释放文案并解除监听。原授权失效后，终端存活检查和带写入的离页收尾也会拒绝。 |
| `apps/local-host/src/home-page-authority.ts:54`、`:112`、`:117`、`:135`、`:144`、`:158`、`:175`、`:203`、`:241`、`:328`，`apps/local-host/src/home-pages-actions.ts:56` | **C-09、C-11 / S-home-page-authority、SPC-11**。生成首页与只读预览去掉独立页面截止时间。生产端口将 `caller.signal` 交给预览。归属结束即删记录、收回主体并中止在途调用，后续查询及副作用前校验均会拒绝。按项目撤下或清理的原入口继续有效。 |
| `tests/security-invariants-plugin-pages.test.ts:509`、`:538`、`:559`、`:575`、`:594` | **B12 / S-47、S-web-sessions / C-09、C-11**。覆盖仅有 cookie 的签发、另一有效会话关闭未使用页面被拒、签发者能关闭、登出时未使用的页已被移除、篡换在途请求凭据被拒、原 socket 关闭中止另一条连接上的在途调用。保留原有空闲、终端授权和收尾写入断言。 |
| `tests/home-pages-service.test.ts:96`、`:130`、`:135`、`:156`、`:169`；`tests/security-invariants-surface-home-text.test.ts:87` | **C-09、C-11 / S-home-page-authority、S-web-sessions、SCS-12**。覆盖线上页和预览拒绝另一会话、45 分钟空闲可用、登出或原会话到期失效，以及单独取消一个预览不影响同会话其他页面。本人直调用例通过已注册动作、真实生产端口、临时 Home 和草稿签发，查询处理器已进入后取消，实际缓存文件保留取消前的内容。首页文案用例保留换源、跨项目、伪造与释放断言。 |
| `apps/local-host/README.md:153`、`docs/system/security-invariants/S-47.md:7` | **C-09、C-11 / S-47**。宿主手册写明三类归属、回收时机及读者核验。S-47 更新为现行规则并引用 B12，同一行的目录选择器规则保留。 |
| `tests/language-switch-reload.e2e.test.ts:106`、`:140`，旧 `tests/security-invariants-language-switch-lock.e2e.test.ts:14`、`docs/system/security-invariants/S-language-switch-lock.md:5`，索引 `docs/system/SECURITY-INVARIANTS.md:19` | **FSS-35，产品交互**。切语言时的输入锁回归移入原产品测试，删除专设的安全文件和记录。恢复原测试读取 `inert` 前已有的一个事件循环轮次。第三轮没有改动这条用例。 |
| `docs/system/SECURITY-INVARIANTS.md:69`，`tests/prologue-memory-boundary.test.ts:81`、`:84`、`:87`、`:97`，`vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz.provenance.json:12` | **C-05 / S-13**。安全索引与受控 SDK 提交 `16d157178c31` 对齐。用例分别核对系统消息、用户消息中的不可信 JSON、存储保留的原文。本轮核对来源与断言，真实模型请求需统筹复跑。 |

## 预览动作的生产调用方与归属

全仓按 `home.pages.preview`、`homePageActions.preview`、`/api/home-pages/preview`、`previewHomePage`、`openPreviewSession` 和 `openPreview` 查找固定调用点，再沿通用动作分发查到真实身份。固定产品按钮在工作台的版本对比视图，当前版和草稿都调用同一个 `mountVersion`。生产动作只登记一次，由 `horizontal/home/src/service.ts:405` 经 `apps/local-host/src/home-actions.ts:243` 装配，宿主端口在 `apps/local-host/src/project-host.ts:293`。合同指定项目内本人及 `home:write`，处理器还排除委托、插件页和生成首页，签发前再次核对授权及取消状态。见 `packages/contracts/src/services/home.ts:208`、`:223`、`:233` 和 `horizontal/home/src/service.ts:60`、`:253`、`:263`。

| 生产入口 | 实际信号、生命周期与裁定 |
| --- | --- |
| 工作台 HTTP，本人预览当前版或草稿 | `apps/workbench/src/browser/project-home-pages.ts:41`、`:50`、`:337`、`:355`。前端首次 POST 没传视图的 `signal`，取得页面号后检查视图是否仍在，放弃挂载则发 DELETE。服务端有独立请求信号，客户端中断请求或提前断响应即取消，正常响应完成移除监听，返回的页面仍可用。`apps/local-host/src/home-pages-http.ts:25`、`:57`、`:175`、`:181`、`:189`。调用以本人身份传入信号，同时捕获原 WebSession，登出或会话到期会回收。`apps/local-host/src/local-web-actions.ts:34`、`:57`，`apps/local-host/src/web-sessions.ts:305`。 |
| 受信本机进程，经同一个 HTTP 接口 | 服务端同样传请求信号。私有控制头经 `apps/local-host/src/web-server.ts:185`、`:208`、`:213` 与 `apps/local-host/src/web-sessions.ts:115`、`:175` 认证。原 socket 也是可结束的归属，故即使调用上下文没有显式 `signal` 仍可签发；原 socket 关闭就回收。真实生产端口的正反例在 `tests/home-pages-service.test.ts:199`，在途请求的断开用例在 `tests/security-invariants-plugin-pages.test.ts:545`。 |
| 宿主进程内，本人项目动作客户端 | `apps/local-host/src/project-host.ts:460`、`:479` 的本人上下文允许传 `signal`。经 `apps/local-host/src/plugin-actions-client.ts:328`、`apps/local-host/src/local-host.ts:310` 到生产端口 `apps/local-host/src/home-pages-actions.ts:56`。有信号就用，取消后撤销预览。传输和信号都缺失的裸调用见下一节。`apps/local-host/src/local-host-caller.ts:24` 只给并发动作附加运行时关闭信号，本动作没有该声明；`packages/kernel/src/action-registered-execution.ts:54` 也不会给它创建执行计时器。 |
| 助理、Agent 工具、子代理 | 助理构造 `agent` 身份并传工具调用信号，通用代理同样带本轮信号。`apps/local-host/src/assistant/assistant-authority.ts:41`、`:51`，`apps/local-host/src/agent-host-composition.ts:371`、`:398`。工具绑定 `actionController.signal`，运行结束或停止时中止。`horizontal/agent-host/src/adapters/prologue-round-gateway.ts:53`、`:57`，`horizontal/agent-host/src/adapters/prologue-run.ts:546`。原合同已排除 `agent`，不会创建该预览。 |
| 人在助理卡片、通用工作台操作中点确认 | 普通页面卡片只从助理可见目录取动作；内置按本人执行的卡片生产者是自动化建议。`apps/local-host/src/assistant/assistant-offers.ts:150`、`:247`，`apps/local-host/src/web-project-platform-routes.ts:334`。本人确认上下文转交 `decision.signal`，来自当前交互；工作台的通用上下文操作也把当前请求的信号交给执行。`apps/local-host/src/assistant/assistant-http.ts:159`、`:336`，`apps/local-host/src/assistant/assistant-person-actions.ts:27`，`apps/local-host/src/contextual/contextual-http.ts:257`。仓内未找到指向该预览的卡片或通用操作声明。工作台能力目录读取的是动作使用记录，见 `apps/local-host/src/web-capabilities.ts:126`。 |
| Runtime MCP，经网关或同进程 | 工具构造 `audience: "mcp"`，不具本人预览权限。`apps/mcp/src/action-tools.ts:126`、`:156`，`apps/local-host/src/mcp-server.ts:162`。stdio 每条请求有控制器，取消消息或 EOF 中止；MCP 连接与服务端传输也有自己的信号。`apps/mcp/src/stdio.ts:28`、`:63`、`:85`，`apps/local-host/src/mcp-server.ts:188`、`:383`。跨进程分支直接传 `signal`，网关另一端重建 MCP 请求信号；同进程分支把合并信号交给授权复核闭包，未填入 `caller.signal`。两条分支在本人合同处均已排除。`apps/local-host/src/mcp-server.ts:201`、`:208`，`apps/local-host/src/mcp-action-client.ts:43`、`:58`，`apps/local-host/src/action-gateway-http.ts:22`、`:62`。 |
| 管理 MCP、CLI | 管理 MCP 的本人项目动作仅有受保护的评审读写，常驻调用传输信号在 `apps/local-host/src/mcp-server.ts:352`、`:358`；操作约束在 `apps/local-host/src/management-action-client.ts:78`、`:86`、`:93`。CLI 的对应命令为 `review-request`、`review-decide`，可选命令信号向下传，独立启动的宿主在命令结束时关闭。`apps/cli/src/command-dispatch.ts:26`、`:30`，`apps/local-host/src/cli-project.ts:23`、`:65`、`:79`、`:83`。两个入口都没有预览命令。 |
| 工作流 | 步骤只选择声明 `workflow` 的操作；步骤调用点没有另传单次 `signal`，宿主委托层继承当前调用或安装作用域的信号，并与显式控制信号合并。`plugins/native/workflows/src/step-runner.ts:49`、`:86`、`:145`，`apps/local-host/src/plugin-action-delegation.ts:44`、`:48`、`:58`。委托身份受原合同约束，不能签发本人预览。 |
| 定时任务、后台运行 | 调度唤醒归所属安装，激活结束时中止执行，调度动作传控制信号。执行依赖动作时组合唤醒和执行器的信号，传给插件委托。`horizontal/scheduler/src/action-wakeups.ts:38`、`:77`，`plugins/native/schedule/src/runtime-wakeups.ts:55`、`:62`、`:104`，`plugins/native/schedule/src/operations.ts:213`。插件后台任务归安装及任务自身，见 `apps/local-host/src/plugin-background-service.ts:32`、`:39`。后台 Agent 用上列运行信号。这些入口分别以插件或 Agent 身份执行，不能签发本人预览。 |
| 插件页面、生成首页及蓝图 | 首页动作网关传页面请求控制器的信号，调用主体为 `plugin`，预览自身只可查询；插件页请求也有随页面或请求结束的信号。本人 HTTP 路由会排除两类嵌入页。`apps/local-host/src/home-page-authority.ts:315`、`:326`，`apps/local-host/src/plugin-page-authority.ts:383`，`apps/local-host/src/home-pages-http.ts:33`、`:68`、`:178`。蓝图接的是保存草稿与读取，见 `apps/local-host/src/home-actions.ts:24`。均未新增拒绝。 |

本人直调若只提供 `project_id` 和 `actor_id`，只能确定页面归哪个项目、由谁请求。动作调用本身在返回页面号时就结束了，见 `packages/kernel/src/invocation-scope.ts:17`；项目关闭信号及按项目清页在 `apps/local-host/src/local-host.ts:153`、`apps/local-host/src/plugin-page-authority.ts:139`、`apps/local-host/src/home-page-authority.ts:175`。同一项目的调用可以先后独立结束，用项目关闭替代这次交互的结束会把预览留给下一次调用。查到的生产入口中，有实际归属而缺少显式调用者信号的本机连接已绑定到 socket。未找到能以本人身份签发该预览、另有运行或 MCP 会话生命周期却丢失该归属的入口。

## 由拒变放

| 场景 | 原行为 | 当前行为及依据 |
| --- | --- | --- |
| 插件页 HTTP 请求与随页文案 | 闲置 30 分钟即拒 | 原 WebSession、安装和来源都有效即可继续。B12 / S-47。 |
| 插件页终端授权 | 闲置 30 分钟后拒绝 | 原授权有效仍可使用，终端所有者检查原会话。S-47。 |
| 插件页声明的离页收尾 | 闲置超时后收尾写入被拒 | 原授权仍有效、本人关闭时可执行一次。B12。 |
| 首页已显示的独立文案引用 | 签发满 30 分钟后拒读 | 原会话和来源有效、引用尚未释放即可读。SCS-12。 |
| 已采用的生成首页 | 闲置 30 分钟后拒绝绑定和调用 | 原会话有效时可继续执行该版本已批准的动作。S-home-page-authority。 |
| 只读预览 | 闲置 30 分钟后拒绝查询 | 签发归属有效时可继续查询。S-home-page-authority。 |
| 首次 HTML 导航后立即关页 | 相对第二轮，只有 cookie 的首次导航签发后，签发者可能因尚未绑定页面请求而被拒 | 签发者可立即用本会话证明关闭，HTML 渲染失败也能在原 GET 清理自己的记录。`apps/local-host/src/web-sessions.ts:317`，`tests/security-invariants-plugin-pages.test.ts:559`。 |
| 项目登记目录以外的普通真实路径 | 首轮 `88e71ee7d0` 会因未登记、目录 ID 不匹配或已解除关联，一律拒本人读取；影响邻接项目、Home、个人空间、系统选择器授予目录和对话附件 | 删除这项路径层否决。后续结果由当前授权、凭据名单和跨空间规则决定。这里是权限入口语义，现有生产调用尚未传 `resourcePath`。C-03、C-11。 |

## 由放变拒

| 场景 | 旧行为、当前行为与底线 |
| --- | --- |
| 本机路径读取 | 相对 `a06098e73f`，悬空链接自身及其下目标原可被当作尚未创建的普通文件；现在拒绝。C-03。 |
| 本机路径写入 | 相对 `88e71ee7d0`，`local_write` 到悬空链接或其下目标被拒。C-03。 |
| 删除或破坏性写入 | 相对 `88e71ee7d0`，`destructive` 遇到上述路径被拒。三个 effect 都覆盖真实根被换成链接。C-03。 |
| 插件页 HTTP、离页收尾、文案释放 | 另一有效 WebSession 不能借用签发者的页面、发起收尾、释放其文案，或在已通过的请求上换用自己的证明提交副作用。第三轮把隔离提前到首次仅带 cookie 的签发时，另一会话也不能关闭从未使用的页面。C-11 / S-47。 |
| 生成首页及预览的 HTTP 请求和关闭 | 即使两个 WebSession 都有效，另一会话尝试绑定或按项目关闭已签发的页面也会被拒。C-11 / S-home-page-authority。 |
| 已登出、到期或被撤销的签发会话 | 已经进入处理的请求中止。登出后从未读取的页也立即回收；带收尾写入的请求会被拒，普通重复关闭仍可幂等返回。C-09。 |
| 受信进程页面的读者及断连 | 带控制头的受信请求不能接管浏览器签发的页面，浏览器会话也不能取代本机签发凭据。原 socket 关闭后，复用页面号的新请求及此前已绑定的在途调用都失效。C-09、C-11。 |
| 本人取消的预览 | 生产端口曾丢弃 `caller.signal`。现在取消后不能再次查询；已经进入查询处理器的操作也不能提交副作用。同一 WebSession 的其他页面仍可继续使用。C-09。 |
| **进程内本人直调，既无传输、又无调用者信号** | 唯一因缺少归属而新增拒绝的入口形态。`MolisWorkLocalHost.actionClient(ref)` 的本人上下文若没有 `signal`，也没有正在签发它的 WebSession、受信 socket 或调用者运行可绑定，会在创建预览记录前返回 `actions.forbidden`。原先可留下长期存活的预览。仓内没有产品按钮或命令落入此分支。带信号的本人直调和没有显式信号的受信连接都保留。生产端口的三个对照在 `tests/home-pages-service.test.ts:199`、`:212`、`:213`。C-09。 |

## 交 P 线

> 根包含的长期做法（请求带 `resourceRoot` 或根 ID、由 projects 主人注入窄口 port、pathFloor 只核「在给定根内、全程无链接」、跨项目可见性交 `crossFloor`）**不在本轮做**：生产代码现在没有任何调用方传 `resourcePath`，第一个真实接线在 P 线后续。

现有凭据名单与跨空间检查在 `horizontal/permissions/src/permission-evaluate.ts:87`、`:108`、`:110`。本轮交付到真实路径与链接检查，未实现给定根包含。

## 验证与存疑

- Node `24.15.0`、离线依赖、独立临时源码副本。按工作树同步 TypeScript，通过仓库重任务槽在 `home-pages-service`、`security-invariants-plugin-pages`、`project-approvals`、`security-invariants-web-sessions` 四个 owner 文件运行 15 个定向用例。15 通过，0 失败、0 取消、0 跳过。使用真实临时 SQLite、文件、符号链接、WebSessions、未监听端口的 Node socket 和生产预览端口。没有运行 HTTP 服务器或浏览器。
- `git diff --check a06098e73f` 通过。本轮五份 TypeScript 源码与测试通过 Node 语法检查，安全表 `securityInvariantProblems` 返回空列表。源码入口 `tsc --noEmit` 仍在 `modules/sync-replication/src/transport.ts:69` 报既有 TS2769（`Buffer` 与 `fetch` 请求体类型）；局部类型检查整体未通过。
- **两条原审批用例待构建产物复跑。** `tests/home-pages-service.test.ts:850` 的 `S-home-page-approval SPC-11 ONB-27` 和 `:1076` 的 `SPC-11 113-4②` 上轮合跑时，Node 24.15.0 在 Async ID 原生断言处以 SIGABRT 退出；在 `88e71ee7d0` 原源码、原用例和同一隔离环境也复现。第三轮未重跑两例，已逐字核对其正文与 `88e71ee7d0`、当前 HEAD 一致。
- **终端读者身份仍需单独核对。** B12 已验证原签发会话结束后，已取得的终端授权失效。真实 PTY 握手在 `apps/local-host/src/pty-socket.ts:179` 用页面号调用 `ownership.connect`，`apps/local-host/src/pty-page-access.ts:37`、`apps/local-host/src/plugin-page-authority.ts:318` 核签发页存活与终端范围。该调用没有把当前 socket 的读者交给页面所有者。真实握手的跨 WebSession 判定未在本沙箱验证，留统筹核对。上述 HTTP 验证的结论只覆盖其对应入口。

## 需统筹在构建产物复跑的文件

按仓库要求构建后使用 `node scripts/run-tests.mjs <文件>`；浏览器用仓库独立测试浏览器。

| 文件 | 验收重点 |
| --- | --- |
| `tests/project-approvals.test.ts` | C-03 原地板、读写删遇到悬空链接及根替换。 |
| `tests/security-invariants-plugin-pages.test.ts` | B12 首次 HTML 签发、两会话的读取及关闭、原连接断开、收尾写入。 |
| `tests/home-pages-service.test.ts` | 本人直调、无主预览、取消后的副作用和真实 HTTP 首页生命周期；同时复跑上面两条审批用例。 |
| `tests/security-invariants-web-sessions.test.ts` | 真实 HTTP、事件流、WebSocket 的登出、断开和到期。 |
| `tests/security-invariants-plugin-terminals.test.ts` | 真实终端传输、关页及撤权后的读写。 |
| `tests/security-invariants-surface-home-text.test.ts`、`tests/security-invariants-ui-text-page.test.ts` | 文案长时间可用、来源切换、释放与读者归属。 |
| `tests/home-pages-security.e2e.test.ts` | 实际生成首页、预览及嵌入隔离。 |
| `tests/mainline-workbench.test.ts` | S-work-line-person-doors / MLN-22 经 HTTP 签发预览并验证本人入口，预览调用在 `:451`。 |
| `tests/language-switch-reload.e2e.test.ts` | FSS-35 切语言保存期间的输入锁和恢复。 |
| `tests/prologue-memory-boundary.test.ts` | C-05 / S-13 实际发送的模型消息及记忆存储原文。 |
