# Runtime Host

**提供：** 本机终端（PTY）进程的启动、接入、写入、缩放、结束，有限回放与退出清理。

**技术状态：** 进程句柄、回放缓冲和 spawn 参数；不保存业务状态。

**不拥有：** Goal、Session、workspace、conversation lineage 或 Artifact。

**Adapter：** Terminal/PTY 实现放在 `horizontal/runtime-host/src/adapters/`，不建立顶层 adapters package。旧 Codex app-server 会话适配器与 `RuntimeHostRouter` 随旧 Sessions 插件下线删除；外部会话的发现与只读历史首期已在 [`horizontal/sessions`](sessions.md) 落地，后续会话控制与交接仍按 `specs/BACKLOG.md` 的 [BL-177](../../specs/backlog/BL-177.md) 跟进。

## 当前实现

- `adapters/terminal-pty.ts` 负责 spawn/attach/write/resize/kill、有限 replay 与退出清理；`adapters/terminal-pty-env.ts` 负责终端环境隔离与登录 shell 环境（宿主建好终端宿主时后台读一次，失败不缓存）。
- `local-executable.ts` 的 `resolveLocalExecutable(name, searchPath)` 是本包的本机程序查找（C-06）：终端、插件终端配方、外部会话与官方 CLI 经它，搜索路径由调用方给（终端与外部会话用 `localSearchPath()`，CLI 用 Host 的 PATH）；`.`、空段与相对 PATH 段不搜，相对路径不认。`localSearchPath()` 先等登录 shell 环境读完再算，所以冷启动后只装在登录 PATH 里的程序（如 `~/.bun/bin/claude`）也找得到；读失败时用工具链与系统目录，下一次再读。
- 同一文件里是 C-06 的环境变量名单 `isStartupCodeVariable()`（判据：不经程序自己要求、解释器或加载器一启动就会执行或加载指定代码的变量）与 `inheritableEnvironment()`：下表的启动处用它去掉继承来的名单变量、`*_SECRET` 与相对 `PATH` 段；声明的变量逐个过名单，被拒时说出变量名与原因。名单逐名按判据列，判据新认定的变量同批加进名单和两张逐名拒绝表（`tests/security-invariants-local-mcp.test.ts`、`tests/security-invariants-plugin-terminal-launch.test.ts`）。
- **还没接入的启动处**（第 3 刀，清单与做法在[第 113 批](../../specs/post-anticorruption-roadmap/reference/batches/113.md)「D5-01 第 3 刀」；C-06 到第 3 刀合入才算收口）：Agent 宿主的代码智能（`code-intelligence/readiness.ts` 的查找、`lsp-client.ts` 与 `tool-fetcher.ts` 的派生）、宿主的浏览器（`browser/locate.ts`、`browser/browser-host.ts`）、桌面操控助手（`computer/helper-connection.ts`）、插件本机工具（`plugin-local-tools-service.ts`）、角色导入的程序发现（`character-import-discovery.ts`）、运行时安装（`installer/runtime-integration.ts`）与官方 GitHub 集成的 `git`（`repository-read.ts`）。

### 基础环境

各启动处只共用名单与查找，基础环境各自不变：

| 启动处 | 基础环境 | 名单怎么用 | 程序查找 |
| --- | --- | --- | --- |
| 终端：插件终端、对象工作终端、角色本机执行（`buildPtyEnvironment`） | 登录 shell 环境（后台读一次；读到前是最小环境）加调用方给的变量；`MOLIS_WORK_*` 只来自调用方 | 登录环境经 `inheritableEnvironment()`；调用方给的名单变量去掉 | `resolveLocalExecutable(name, PATH)`，`PATH` 由 `localSearchPath()` 定 |
| 本机 stdio MCP（`connectLocalMcp`） | MCP SDK 的最小白名单（`getDefaultEnvironment()`）经 `inheritableEnvironment()`，加本人声明的变量；不继承登录环境 | 声明的名字在准备与启动时逐个过名单，名单上的按名拒绝、子进程不起；传输层 `McpProcessGroupTransport.start()` 再拒一次 | 程序必须是绝对路径 |
| 官方 stdio MCP（飞书/Lark，`stdioMcpLaunch`） | 同上的最小白名单，加 Host 的代理变量与驱动给的变量 | `McpProcessGroupTransport.start()` 按名拒绝，子进程不起 | 用 Host 自己的 Node 跑固定包 |
| 外部会话（`sessions-ports.ts`） | 自己的白名单：`PATH`、`HOME`（Home 根）、`NO_COLOR`、`USER`、`LOGNAME`、`LANG`、`LC_ALL`、`TMPDIR`、`XDG_CONFIG_HOME`、Windows 三项，加登记表声明的工具目录变量 | 白名单里没有名单上的名字 | `resolveLocalExecutable`，用到时按 `localSearchPath()` 现算 |
| 官方 CLI（`connector-cli.ts`） | Host 环境经 `inheritableEnvironment()`，去掉 `MOLIS_WORK_*`，加 `NO_COLOR` 与服务定义的变量 | 继承的去掉名单 | `resolveLocalExecutable(binary, Host 的 PATH)` |

Windows 不在支持范围：名单按大小写比对（npm 设置除外），不认 `Path` 键，也不看 `PATHEXT`。
- `apps/local-host/src/pty-socket.ts` 负责 WebSocket 鉴权和 UI 消息翻译，经公开入口调用 `MolisWorkPtyHost`。

## 公开调用规则

调用者只依赖 `@molis-ai/molis-work-service-runtime-host` 或 `@molis-ai/molis-work-contracts/services/runtime-host`（`PtySpawnRequest`、`PtySpawnResult`、`PtyHostHandlers`）。禁止导入 `horizontal/runtime-host/src/**`，也禁止 Runtime Host 导入 Web Server 或任何业务 Store。

当前自动化验证见 `tests/runtime-host.test.ts` 与 `tests/desktop-tui.test.ts`。
