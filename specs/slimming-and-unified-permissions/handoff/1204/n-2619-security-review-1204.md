改完再入队

# PR #2619（N 线波 3）安全档评审 · 12-04

对象：refs/tmp/pr2619-a（62f41b6604），范围 `git diff origin/main...refs/tmp/pr2619-a`（44 个文件 +662/−138）。只读：没改文件、没构建、没跑测试、没发评论。
标记：「已核实」= 读过 head 上的代码或文档；「推断」= 按代码推出来、没跑过；「未证实」= 没查完，不下结论。

---

## 必须改

### M1. 清理上次留下的 MCP 进程组，在拿到 Home 锁之前就动手（推断：会误杀正在运行的那个 Host 的子进程）
- 已核实：`apps/local-host/src/connector-mcp-actions.ts:60` 在 `createConnectorMcpDirectory` 里直接 `void endLeftoverMcpProcessGroups(options.homeDirectory)`；它由 `apps/local-host/src/project-host.ts:359` 在 `MolisWorkLocalHost` 构造函数里调用，而 Home 存储锁 `ensureHomeStorageOwner` 要到之后才拿（`project-host.ts:442` 的 `ensureAgentService`，`cli-project.ts:63/71` 也是先 `createMolisWorkLocalHost({ homeDirectory })` 再拿锁）。
- 已核实：`apps/local-host/src/connector-mcp-process-groups.ts` 的判断只看「组长 pid == pgid，且命令行和账本里那行对得上」，没有「写这行的 Host 已经不在了」这一条；读完先同步清空账本（forgetAll），再对每行发 SIGTERM、2 秒后 SIGKILL。
- 推断的后果：同一个 Home 上已有常驻 Host 在跑时，只要再构造一个 `MolisWorkLocalHost`（第二次启动桌面端在单实例判断前、CLI 走本地兜底或升级目录、独立 MCP 服务入口 `mcp-server.ts:102`、测试），新实例会把常驻 Host 正在用的本机 MCP 程序整组杀掉、账本清空；之后锁拿不到才报错，但杀已经发生。账本又是读-改-写，两个实例并发写会互相覆盖。
- 改法建议：把清理挪到拿到 Home 存储锁之后（锁的持有者才有资格认领账本）；或账本每行带写入 Host 的 pid + 启动时间，只清「写它的 Host 已不在」的行。补一条测试：常驻 Host 在跑、另起一个同 Home 的实例，常驻 Host 的子进程不被结束。

---

## 建议同批带上

### S1. 两个「写前检查」包装没看合并后的信号（已核实，后果推断为小）
- `packages/plugin-runtime/src/action-scope.ts:216-218`（`pluginSceneBeforeEffect`）和 `:431-437`（`pluginActionBeforeEffect`）只 `await before()` 并核对已持有的结果，不检查「调用方 + 这次激活」合并后的 signal；`kernel/src/action-settlement.ts:63-79` 的 `effectGuard.beforeEffect` 也只核原来的 `assertCurrent`/授权。
- 推断：停用/撤权后，`concurrent` 动作在 `beforeEffect()` 这一刻多半仍会因为激活已结束或授权已撤而被别的检查拒住（`assertCapturedPluginActionCurrent` `:339-346` 查合并 signal；插件库写入经 `plugin-database-client.ts:109 permitWrite → assertPluginActionCurrent`），但「撤权只撤这个插件的一项、实例照常运行」这条路上，若撤的授权不是本次写入所依赖的那项，`beforeEffect` 会放行。建议两个包装里先 `signal.throwIfAborted()`，一行的事。

### S2. 新测试只断言「中止了」，没断言「中止后零写入」（已核实）
- `tests/security-invariants-plugin-callback-context.test.ts` 新增两条「113 N C-09 S-18 …switching a plugin off…」「…revoking a plugin's grant…」断言 signal 已中止、错误码、旁观插件不受影响、实例仍在、下一次调用正常；没有「处理器在中止后尝试写库/写业务记录 → 被拒且记录数为 0」的断言。AGENTS.md 硬约束「取消、撤权、停用的调用不再写业务记录」需要这条直接证明，建议补一个处理器在 abort 后调用写入的用例。轮询用 setImmediate，没有 >500ms 的 sleep。

### S3. 撤一项授权会中止该插件在所有项目里的在途调用（已核实，属语义说明）
- `apps/local-host/src/permission-host.ts:98-100`：`onRevoked` 只看 `subjectKey.startsWith("plugin:")`，按插件 id 调 `abortPluginActivationCalls`，不看撤的是哪个项目、哪一项。偏严不偏松，安全上没问题；建议在 S-18 段落或 PR 正文写明，别让人以为只中止相关项目。
- 已核实：权限服务各撤权路径都 `requirePerson`、提交后才发事件（`horizontal/permissions/src/permission-service.ts`），身份来自调用上下文，插件自己触发不了别人的中止（没看到借错主体触发的 DoS 口子）。

### S4. 装进来的插件（ExtensionHost 工作线程）收不到这次的中止信号（已核实：作者已自述）
- S-18 新段落写明「这个信号还没桥到工作线程（交 X），那边由宿主侧写前核对兜住」。本 PR 不扩大风险，但 PR 正文应把它列为已知未覆盖项，并给 X 的跟进单号。

### S5. 和 #2613（权限接线）合并时必冲突（已核实）
- `apps/local-host/src/permission-host.ts` 的 `close()` 两边都改，文本冲突。
- #2613 删 Manifest 的 `consumes`；本 PR 测试里新写的 `waitingPlugin` Manifest 带 `capabilities: { provides: [], consumes: [] }`，哪个后合哪个要改测试。建议入队顺序里写明由后合的一方处理。

### S6. 进程组账本不防 pid 复用到「同名同参数」的程序（已核实，后果推断为小）
- 只比命令名和参数尾部，不比进程启动时间。同一 pid 被复用给同一命令行（如又起了一个同样参数的 `npx … mcp-server`，且自成进程组）时会被误杀。概率低；建议账本记启动时间（`ps -o lstart=`）一并核对。M1 修好后影响面更小。

### S7. 由拒变放、PR 正文没列的（已核实）
- `apps/local-host/src/connector-cli.ts`：找 CLI 程序从只查 Host 的 `PATH` 扩成 `hostSearchPath()`（Host PATH + 本人登录 shell 的 PATH，只要绝对目录）。之前找不到的程序现在会被认成「已安装」并运行。只限本人点「检查」或启动、只取绝对目录（`terminal-pty-env.ts` 的 `hostSearchPath`），风险可接受，但属于由拒变放，应在 PR 正文「由拒变放」里补一行。
- `sessions-ports.ts` 改用同一个 `hostSearchPath`：范围不变，但现在也受钉子变量 `MOLIS_WORK_LOCAL_TOOLS_PATH`（`HOST_SEARCH_PATH_ENV`）控制，钉子的作用面从「插件本机工具」扩到 CLI 和外部会话。变量属 `MOLIS_WORK_*`，子进程拿不到，无安全问题；建议文档写一句。
- 本机回环 MCP 的请求超时从「整次请求 REQUEST_TIMEOUT」改成「只限服务端开始应答前」（`connector-mcp.ts` permittedLocal 分支）；之后流多久由调用方 signal 或连接关闭决定。事件流（GET text/event-stream）不再挂在某次操作的 signal 上，只在连接仍有效、未退役时放行；退役由 `closedControl` 的 `retired` 拒，关闭由 MCP SDK 传输自己的 abortController 收（推断，SDK 行为未在本仓库核实）。回环流没有字节上限。属于由拒变放，PR 正文已提事件流，建议把「回环请求的整体超时取消」也写明。

### S8. 由放变拒、PR 正文需写清（已核实）
- 本机 MCP 声明变量现在拒 `XDG_*`、`USERPROFILE`、`APPDATA` 等 12 个主目录/配置目录名（`connector-local-mcp.ts:35` 的 `platformEnvironment` 去掉 HOME，HOME 改由 C-06 名单拒）；已存的配置若声明过这些名字，准备和启动都会按名拒绝。按「旧数据直接删」口径不用迁移，但应在 PR 正文由放变拒里列出。

### S9. 观测覆盖（推断需要登记，未证实）
- 新增了 Host 启动时的后台清理（结束上次遗留的进程组）和 CLI 检查的单飞合并（观测记在第一个调用方名下）。`OBSERVATION_COVERAGE_PLAN` 本 PR 没动；按 AGENTS.md「新增后台任务、触发条件时同步登记」，建议核对是否要补一行。未证实是否已有覆盖条目。

---

## 已核实通过

- A 中止在途调用：每次激活一个 AbortController（`action-scope.ts:113-158`），停用走 `endPluginActivation` 以 `actions.plugin_unavailable` 中止，撤权走 `abortPluginActivationCalls` 以 `plugin.grant_denied` 中止并换新 controller，实例照常；`action-provider.ts:45/61` 处理器拿的是合并 signal；可写场景合并、只读场景只跟调用方（`scene-provider.ts`）。卸载/移出分区经 supervisor 的 `revoke()` → `endPluginActivation`（`activation-context.ts:35`、`index.ts:722`），推断同样中止。
- B 进程组：子进程 detached 自成一组，结束按 `kill(-pid)`；账本在 `<home>/connectors/mcp-process-groups.json`，文件 0600、目录 0700；启动时记、`close` 的 finally 里删；pgid 来自 `ps`、要求 pgid==pid。没有新增「本地输入决定杀谁」的口子：账本只在 Home 里、权限 0600。问题见 M1、S6。
- C 环境变量：C-06 redirect 组加 12 个主目录/配置目录名，固定程序和调用方左右的子进程都去掉 `MINIMAX_API_KEY`、`TYPESAFE_API_KEY`（大小写不敏感，测试含 `typesafe_api_key`）；继承来的 HOME 仍是本人的，照传，调用方不能给。是收紧。
- D 事件流：只有 GET + Accept text/event-stream 算连接自己的流；不带 body、不登记 dispatch、不触发 beforeDispatch；公网路径仍走 `sendPublicHttpsResponse`（同样的私网拦截、跳转只去同规则允许的地址、凭据不跟到别的源）；服务端推来的只处理工具/资源列表变化通知（`connector-mcp-pool.ts:181-182` 只清缓存），客户端能力为空、不接 sampling 之类请求；缓存最多信 5 分钟（`MCP_LISTING_MAX_AGE_MS`）。公网路径上事件流是否会被 `timeoutMs` 截断：未证实。
- F 测试：没有删断言、没有 >500ms 的 sleep、没有改 quarantine、门禁、CI、预算；没看到处理器输入 `as` 强转。graph-cli 与 setup e2e 从改 `PATH` 换成钉子变量，等价；终端用例 HOME 现在断言为本人的家目录而非调用方给的，更严；local-mcp 的 C-06 用例改名并加了供应商密钥，更严。S-36/S-79/S-18 改动行里「」中的测试名逐条在 tests/ 里都找得到（旧名「…settings and secrets」已无引用）。
- G 合同：`docs/system/CONTRACT-CHANGES.md` 已登记 C-06 名单与两把密钥；本 PR 没改库结构与版本文件，不需要升版本。
- 身份：`web-connector-api-methods.ts` 的 CLI 检查给的是本人身份（该路由在本人设置页下，推断仅本人可达），call_id 取自上下文，不从输入读。

## 未证实（没查完）

- 公网 MCP 事件流在 `sendPublicHttpsResponse` 下的时长与字节上限。
- 卸载、移出分区两条路是否都经 `revoke()`（只读了 supervisor/wiring 的调用点，没逐条追）。
- `OBSERVATION_COVERAGE_PLAN` 是否已有覆盖这两项后台行为的条目。

## 复看（a85380f406）

改完再入队（只差一处小改：嵌套/委托调用要继承合并后的停止信号；其余都过了）

### 1. M1 收尾清理（通过）
- 已核实：清理只在拿到 Home 存储锁之后跑。`apps/local-host/src/home-storage-lifetime.ts:76-93` 的 acquireUpgradedHomeOwner 在 ensureHomeUpgraded 之后才调 `endLeftoverMcpProcessGroups(home)`，失败时 catch 里放锁。所有入口都经它：:110 ensureHomeStorageOwner、`installer/uninstall-owner.ts:13`、`project-catalog.ts:286`、`space-web-server.ts:101`。
- 已核实：账本按宿主分文件。`connector-mcp-process-groups.ts` 写 `<home>/connectors/mcp-process-groups/<pid>-<启动时间>.json`，文件 0600、目录 0700，先写临时文件再改名，空了就删。清理时先看宿主是否还活着（`startedAt(host.pid) === host.started` 就跳过），再用 rmSync 认领这个文件（删失败说明别人已认领，就放手），然后逐组 endIfOurs。endIfOurs 要求启动时间相同、pgid==pid、命令也对得上，三样都满足才动。
- 已核实：读不到启动时间就不杀。remember 时任一启动时间未知就不记账；清理时读不到就判为不一致，所以不杀。win32 整体跳过。
- 已核实：新测试 `tests/security-invariants-local-mcp.test.ts` 约 L318-410 断言了以下几点：本进程留着的组不动；宿主被 SIGKILL 后，组长和帮手要等 acquireUpgradedHomeOwner 之后才结束；没拿锁的 `new MolisWorkLocalHost(...).close()` 什么都不杀；死账本里的别人进程、组员、后来复用同一 pid 的进程（启动时间不同）都不动，文件被删；关闭后不留文件。
- 推断，小毛病，不挡合并：
  - 一个还活着的宿主，如果因为时区或语言不同、或者 ps 一时失败读不出启动时间，它的账本文件可能被别的宿主删掉。即便如此，启动时间对不上也杀不了它的进程，它下次写账本时文件会重建。
  - `.tmp` 残留永远不清。
  - lstart 只精确到秒。

### 2. S2 零写入（通过，有保留）
- 已核实：`tests/security-invariants-plugin-callback-context.test.ts` 让插件在放行或停止时经 `view.beforeEffect` 写入。stop 或 revoke 之后断言 writes()==0，下一次调用写 1 条，别的安装照常写 1 条。
- 保留：计数在测试进程里，不是数库里的行。它证明的是「beforeEffect 拒了」，没有证明库里确实零行（推断够用）。

### 3. S1 停止信号搬到作用域（大体通过，一处要改）
- 已核实（c）：`packages/plugin-runtime/src/action-scope.ts` 两处 beforeEffect 包装（:233 场景、:449 动作）的顺序是：先 `signal?.throwIfAborted()`，再 `await before()`，再 `signal?.throwIfAborted()`，然后 assertHeldPluginResults。assertCapturedPluginActionCurrent 与 assertPluginReadCurrent 改读 scope.signal。在 src 里 grep `caller.signal` 已无结果；各平台服务都改成 scope.signal，plugin-actions-client 的 :176/:199 用 outer?.signal。
- 已核实（b）：处理器拿到的是副本，冒充不了可信身份。action-provider 和 scene-provider 把 `caller: called`（原对象）与 `signal: context.signal` 分开放；entrySource 按字段取。
- 已核实（e）：预留匹配的语义与 main 相同。`apps/local-host/src/project-review-effect.ts:20/39` 用 WeakMap 以 scope.caller（原执行对象）为键，main 上 action-provider 的 `caller: context` 也是同一个原对象。
- **要改（d）：** 下面三处把 scope.caller 展开后往下传，带下去的是原调用方的 signal，没有合并本次激活的停止信号：
  - `apps/local-host/src/plugin-action-delegation.ts:36-49`：委托时 `inherited = stripPluginDelegatedFields(rawInherited)`，signal 取 `control?.signal` 与 `inherited.signal`。
  - `plugin-action-query.ts:87`：`{ ...original }`。
  - `plugin-scene-service.ts:59`：`{ ...original, delegated_by }`。
  - 后果（推断）：写入仍然会被拒，因为 source() 里的 assertCapturedPluginActionCurrent 核的是 scope.signal；但停用或撤权时，正在等的嵌套调用不会马上中止，要等到它自己写入时才被拒。这与 PR 里「嵌套调用一并中止」的说法不符，也比上一个头退了一步。
  - 改法：这三处的 inherited.signal 改用 scope.signal，有 control.signal 就 AbortSignal.any 合并。补一条断言：停用后，正在等的委托调用拿到的 signal 已经 aborted。

### 4. PR 正文（通过，两处引用要修）
- 已核实：由拒变放共四条，各有依据：
  - 事件流；
  - 本机回环没有总时长上限，但加了每条 16 MiB；
  - 公网路径由 `public-https.ts:428` 管 30 秒到最后一跳，正文原本无界，现在加了每条 16 MiB；
  - CLI hostSearchPath（#2535）与 pin env 范围（`terminal-pty-env.ts:274,283`、`plugin-local-tools-service.ts:32`）。
- 已核实：16 MiB 线的位置。`apps/local-host/src/connector-mcp.ts` 定义了 MCP_MESSAGE_MAX_BYTES。limitMcpMessages 对事件流逐个事件计数，遇空行（LF/CRLF/CR 都算）归零；其他回答整体计数。超了就报 connector.mcp.provider「MCP 服务返回的单条消息太大（超过 16MB）」。回环和公网两条返回路径都套上了。`tests/connector-mcp.test.ts` 新增用例覆盖了分块、三种换行、整体与逐条，并在真实本机服务上验证：超限的这一次失败，下一次照常。
- 已核实：由放变拒的报错是白话。`apps/workbench/resources/locales/zh.json:5596`「环境变量 {name} 会让程序启动时执行别处的代码或读取别处的设置，所以不能带着它启动。去掉它再试一次。」，键在 `connector-mcp-stdio.ts:14-17`。
- 已核实：`specs/backlog/BL-extension-host-abort-signal.md` 已登记（X 线，优先级中），引的 worker-adapters.ts:31 对得上。**但**它和 `docs/system/security-invariants/S-18.md:9` 都引 `action-scope.ts:433`，实际函数在 :449，要改。
- 已核实：S-18 那段写的撤权路径对得上：permission-host.ts:98-100 覆盖全部项目，stop 在 index.ts:398，uninstall 在 :634/:643。
- 推断：分区路径那条链（partition-plugin-assembly.ts:242 → project-plugins.ts:360 → plugin-platform-close.ts:59）各行都存在，但 stopPlugin 怎么接到 stopProjectPlugins 这一步，我没逐跳核到。
- 已核实：`horizontal/observation/src/coverage-plan.ts` 写了注释说明为什么不加条目：CLI 检查是单飞，记在第一个调用方名下；收尾清理属于内务。说得通。

### 5. 其他（通过）
- 已核实：这次提交没有新的由拒变放，没有 sleep 或长 setTimeout，没有新增 `as` 强转，也没动门禁、预算或隔离名单（看了 --stat 与 diff 的 grep）。docs 里没有新增「」测试名，所以不会碰 S-20 文档门禁。
- 推断（说得通）：connector-setup 里 gmail 和 notion 的解释成立。`tests/connector-setup.test.ts:20-46` 取消后立刻读密钥文件并期待 3 个观测键，而 `horizontal/observation/src/writer.ts:96` 要等 250ms 才刷盘，所以在干净的 main 上也会红，与本 PR 无关。
