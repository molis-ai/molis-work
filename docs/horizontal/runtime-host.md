# Runtime Host

**提供：** 本机终端（PTY）进程的启动、接入、写入、缩放、结束，有限回放与退出清理。

**技术状态：** 进程句柄、回放缓冲和 spawn 参数；不保存业务状态。

**不拥有：** Goal、Session、workspace、conversation lineage 或 Artifact。

**Adapter：** Terminal/PTY 实现放在 `horizontal/runtime-host/src/adapters/`，不建立顶层 adapters package。旧 Codex app-server 会话适配器与 `RuntimeHostRouter` 随旧 Sessions 插件下线删除；外部会话的发现与只读历史首期已在 [`horizontal/sessions`](sessions.md) 落地，后续会话控制与交接仍按 `specs/BACKLOG.md` 的 [BL-177](../../specs/backlog/BL-177.md) 跟进。

## 当前实现

- `adapters/terminal-pty.ts` 负责 spawn/attach/write/resize/kill、有限 replay 与退出清理；`adapters/terminal-pty-env.ts` 负责终端环境隔离与登录 shell 环境（宿主建好终端宿主时后台读一次，失败不缓存）。
- `local-executable.ts` 的 `resolveLocalExecutable(name, searchPath)` 是本包的本机程序查找（C-06），只管平台代为启动的程序，本人在终端里自己敲的命令不经它：终端、插件终端配方、外部会话与官方 CLI 经它，搜索路径由调用方给（终端配方与角色本机执行用 `localSearchPath()`，外部会话用 Host 的 PATH 加 `localSearchPath()`，CLI 用 Host 的 PATH）；`.`、空段与相对 PATH 段不搜，相对路径不认。`localSearchPath()` 先等登录 shell 环境读完再算，所以冷启动后只装在登录 PATH 里的程序（如 `~/.bun/bin/claude`）也找得到；读失败时用工具链与系统目录，下一次再读。
- 同一文件里是 C-06 的环境变量名单 `isStartupCodeVariable()`（判据：不经程序自己要求、解释器或加载器一启动就会执行或加载指定代码的变量）与 `inheritableEnvironment()`：官方 stdio MCP 用它去掉继承来的名单变量、`*_SECRET` 与相对 `PATH` 段；终端的登录环境不过名单；声明的变量逐个过名单，被拒时说出变量名与原因。名单逐名按判据列，判据新认定的变量同批加进名单和两张逐名拒绝表（`tests/security-invariants-local-mcp.test.ts`、`tests/security-invariants-plugin-terminal-launch.test.ts`）。
- **还没接入的启动处**（第 3 刀，清单与做法在[第 113 批](../../specs/post-anticorruption-roadmap/reference/batches/113.md)「D5-01 第 3 刀」；C-06 到第 3 刀合入才算收口）：Agent 宿主的代码智能（`code-intelligence/readiness.ts` 的查找、`lsp-client.ts` 与 `tool-fetcher.ts` 的派生）、宿主的浏览器（`browser/locate.ts`、`browser/browser-host.ts`）、桌面操控助手（`computer/helper-connection.ts`）、插件本机工具（`plugin-local-tools-service.ts`）、角色导入的程序发现（`character-import-discovery.ts`）、运行时安装（`installer/runtime-integration.ts`）与官方 GitHub 集成的 `git`（`repository-read.ts`）。

### 基础环境

各启动处只共用名单与查找，基础环境各自不变：

| 启动处 | 基础环境 | 名单怎么用 | 程序查找 |
| --- | --- | --- | --- |
| 终端：插件终端、对象工作终端、角色本机执行（`buildPtyEnvironment`） | 登录 shell 环境原样带上（后台读一次；读到前是最小环境；用户 2026-12-03 定），加调用方给的变量；`MOLIS_WORK_*` 只来自调用方；`PATH` 是登录与调用方的合并，相对段留着（本人终端里自己敲的命令照本人的 PATH 找） | 登录环境不过名单；调用方给的变量逐个过名单，名单上的去掉；两处另去掉终端的清洁表：宿主应用自己的环境（`CI`、`CONTINUOUS_INTEGRATION`、`XPC_SERVICE_NAME`、`__CFBundleIdentifier`，前缀 `VSCODE_`、`CURSOR_`、`__CURSOR`、`__NEXT`、`ELECTRON_`）与 JavaScript 运行时和包管理器整族（`NODE_`、`NPM_`、`BUN_`、`DENO_`、`VITE_`、`COMPOSER_`），以及 C-06 规格（`specs/slimming-and-unified-permissions/spec.md` 第 51 行）点名要停止误杀的 `CLAUDE*`、`CODEX_*`、`PNPM_*`、`NODE_EXTRA_CA_CERTS`——这四类只在登录环境一路照传（`CLAUDECODE` 在内），调用方给的照清洁表去掉；清洁表在 `terminal-pty-env.ts`、不是 C-06 名单 | 平台代起的程序用 `resolveLocalExecutable(name, localSearchPath())`，`localSearchPath()` 是终端 PATH 的绝对段 |
| 本机 stdio MCP（`connectLocalMcp`） | MCP SDK 的最小白名单（`getDefaultEnvironment()`）经 `inheritableEnvironment()`，加本人声明的变量；不继承登录环境 | 声明的名字在准备与启动时逐个过名单，名单上的按名拒绝、子进程不起；传输层 `McpProcessGroupTransport.start()` 再拒一次；声明另按前缀成族拒绝（`CLASSPATH`、`JAVA_*`、`JDK_*`、`PYTHON*`、`PERL*`、`RUBY*`、`NODE_*`、`DOTNET_*`、`PHP*`、`LUA_*`、`NPM_CONFIG_*`，运行时以后新增的同族变量也在内；`connector-local-mcp.ts`，用户 2026-12-03 定保持整类不让设，不是 C-06 名单） | 程序必须是绝对路径 |
| 官方 stdio MCP（飞书/Lark，`stdioMcpLaunch`） | 同上的最小白名单，加 Host 的代理变量与驱动给的变量 | `McpProcessGroupTransport.start()` 按名拒绝，子进程不起 | 用 Host 自己的 Node 跑固定包 |
| 外部会话（`sessions-ports.ts`） | 自己的白名单：`PATH`、`HOME`（Home 根）、`NO_COLOR`、`USER`、`LOGNAME`、`LANG`、`LC_ALL`、`TMPDIR`、`XDG_CONFIG_HOME`、Windows 三项，加登记表声明的工具目录变量；默认 `PATH` 是 Host 自己的 PATH 在前、`localSearchPath()` 在后，只留绝对段 | 白名单里没有名单上的名字 | `resolveLocalExecutable`，用同一份 `PATH` |
| 官方 CLI（`connector-cli.ts`） | Host 环境经 `inheritableEnvironment()`（去掉名单上的、`*_SECRET` 与相对 `PATH` 段），再去掉 `MOLIS_WORK_*`，加 `NO_COLOR` 与服务定义的变量 | 继承的过名单；服务定义的变量是平台写死的 | `resolveLocalExecutable(binary, Host 的 PATH)` |

Windows 不在支持范围：名单按大小写比对（npm 与 pnpm 设置除外），不认 `Path` 键，也不看 `PATHEXT`。
- `apps/local-host/src/pty-socket.ts` 负责 WebSocket 鉴权和 UI 消息翻译，经公开入口调用 `MolisWorkPtyHost`。

## 公开调用规则

调用者只依赖 `@molis-ai/molis-work-service-runtime-host` 或 `@molis-ai/molis-work-contracts/services/runtime-host`（`PtySpawnRequest`、`PtySpawnResult`、`PtyHostHandlers`）。禁止导入 `horizontal/runtime-host/src/**`，也禁止 Runtime Host 导入 Web Server 或任何业务 Store。

当前自动化验证见 `tests/runtime-host.test.ts` 与 `tests/desktop-tui.test.ts`。
