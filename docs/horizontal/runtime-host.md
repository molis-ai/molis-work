# Runtime Host

**提供：** 本机终端（PTY）进程的启动、接入、写入、缩放、结束，有限回放与退出清理。

**技术状态：** 进程句柄、回放缓冲和 spawn 参数；不保存业务状态。

**不拥有：** Goal、Session、workspace、conversation lineage 或 Artifact。

**Adapter：** Terminal/PTY 实现放在 `horizontal/runtime-host/src/adapters/`，不建立顶层 adapters package。旧 Codex app-server 会话适配器与 `RuntimeHostRouter` 随旧 Sessions 插件下线删除；外部会话的发现与只读历史首期已在 [`horizontal/sessions`](sessions.md) 落地，后续会话控制与交接仍按 `specs/BACKLOG.md` 的 [BL-177](../../specs/backlog/BL-177.md) 跟进。

## 当前实现

- `adapters/terminal-pty.ts` 负责 spawn/attach/write/resize/kill、有限 replay 与退出清理；`adapters/terminal-pty-env.ts` 负责终端环境隔离与登录 shell 环境（宿主建好终端宿主时后台读一次，失败不缓存）。
- `local-executable.ts` 的 `resolveLocalExecutable(name, searchPath)` 是本包的本机程序查找（C-06），只管平台代为启动的程序，本人在终端里自己敲的命令不经它：终端、插件终端配方、外部会话与服务的 CLI 经它，搜索路径由调用方给（终端配方与角色本机执行用 `localSearchPath()`，外部会话与服务的 CLI 用 `hostSearchPath()`：Host 自己的 PATH 在前、`localSearchPath()` 的目录在后，所以从访达打开的桌面应用也找得到 Homebrew 或只在登录 PATH 里的客户端；CLI 状态读取不能等，用同步的 `hostSearchPathNow()`；`MOLIS_WORK_LOCAL_TOOLS_PATH`（`HOST_SEARCH_PATH_ENV`）给隔离试用与测试钉死这条路径，本机工具服务也认它）；`.`、空段与相对 PATH 段不搜，相对路径不认。`localSearchPath()` 先等登录 shell 环境读完再算，所以冷启动后只装在登录 PATH 里的程序（如 `~/.bun/bin/claude`）也找得到；读失败时用工具链与系统目录，下一次再读。
- C-06 的环境变量名单与可继承环境写在合同 `@molis-ai/molis-work-contracts/platform/local-process`（无依赖、无副作用，Host 与 Agent 宿主共用一份；本包导出 `LOCAL_SEARCH_PATH_SYNTAX` 给它按本机分隔符切 PATH）。名单分两组（`startupCodeGroup()`）：**启动即执行组 `launch`**——解释器或加载器一启动就执行或加载它指定的代码（`LD_*`、`DYLD_*`、`NODE_OPTIONS`、`BASH_ENV`、`JAVA_TOOL_OPTIONS`、`PYTHONPATH`、`YARN_PLUGINS`、`BUN_OPTIONS` 等）：调用方不能给，继承来的也去掉；**改向组 `redirect`**——把工具链指到别处的配置、主目录或包装程序（`GIT_CONFIG_*`、`GIT_EXEC_PATH`、`CARGO_HOME`、`RUSTC_WRAPPER`、`COREPACK_*`、Yarn Berry 的 `YARN_YARN_PATH`、`YARN_RC_FILENAME`、`YARN_GLOBAL_FOLDER`、`YARN_CACHE_FOLDER`、`YARN_PNP_UNPLUGGED_FOLDER`、Bun 的 `BUN_INSTALL*`、`GOFLAGS`、`GRADLE_USER_HOME`、`PROMPT_COMMAND`、npm/pnpm 的六个设置 `NPM_CONFIG_USERCONFIG` 等，以及各工具链读设置的主目录与配置目录 `HOME`、`USERPROFILE`、`APPDATA`、`XDG_CONFIG_HOME` 等）：调用方不能给，继承来的是本人自己的设置、照传（用户 2026-12-03 定，决定 95、96；主目录与配置目录 2026-12-04 加入）。名字一律按大写比对。判据新认定的变量同批加进名单和两张逐名拒绝表（`tests/security-invariants-local-mcp.test.ts`、`tests/security-invariants-plugin-terminal-launch.test.ts`），被拒时说出变量名与原因。
- 启动处按「谁能决定命令与变量」分三类，各用一个函数：**只找程序**（代码智能的服务器与 npm、浏览器、运行时安装、本机工具、角色导入的程序发现）用 `resolveLocalExecutable` 或同样只搜绝对段的查找；**命令与参数由平台写死**（语言服务器、安装它的 npm、Host 的浏览器、桌面操控助手的 `open`）用 `hostChildEnvironment()`：继承的环境只去掉 Host 自己的 `MOLIS_WORK_*`、`*_SECRET` 与 Host 自己读的模型供应商密钥（`MINIMAX_API_KEY`、`TYPESAFE_API_KEY`），`NODE_OPTIONS` 等照传；**命令或变量受插件、助理或调用方影响**（本机与服务声明的 stdio MCP、服务的 CLI、外部会话、版本管理、终端的调用方变量）用 `inheritableEnvironment()`：再去掉 `launch` 组与相对 `PATH` 段、留下 `redirect` 组，调用方给的变量逐个过 `isStartupCodeVariable()`（两组都拒）。插件不自己起进程：仓库来源通过 `control.snapshot()` 读文件，Host 在 `source-git-snapshot.ts` 运行本机 `git`（与版本管理同一套环境与进程派生），插件沙箱禁止导入 `child_process`。

### 基础环境

各启动处只共用名单、可继承环境与查找，基础环境各自不变：

| 启动处 | 基础环境 | 名单怎么用 | 程序查找 |
| --- | --- | --- | --- |
| 终端：插件终端、角色本机执行（`buildPtyEnvironment`） | 登录 shell 环境原样带上（后台读一次；读到前是最小环境；包含 6 个 `NPM_CONFIG_*`/`PNPM_CONFIG_NPM_PATH` 以及 `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM` 继承值），加调用方给的变量；`MOLIS_WORK_*` 只来自调用方；`PATH` 是登录与调用方的合并，相对段留着（本人终端里自己敲的命令照本人的 PATH 找） | 登录环境不过名单；调用方（AI/插件）给的变量逐个过名单（`launch` 与 `redirect` 两组都去掉，严禁 AI/插件覆写），调用方给的 `PATH` 只留绝对段；两处另去掉终端的清洁表：宿主应用自己的环境（`CI`、`CONTINUOUS_INTEGRATION`、`XPC_SERVICE_NAME`、`__CFBundleIdentifier`，前缀 `VSCODE_`、`CURSOR_`、`__CURSOR`、`__NEXT`、`ELECTRON_`）与 JavaScript 运行时和包管理器整族（`NODE_`、`NPM_`、`BUN_`、`DENO_`、`VITE_`、`COMPOSER_`），而 `CLAUDE*`、`CODEX_*`、`PNPM_*`、`NODE_EXTRA_CA_CERTS` 在登录环境一路照传（含 `CLAUDECODE`），调用方给的照清洁表去掉；清洁表在 `terminal-pty-env.ts`、不是 C-06 名单 | 平台代起的程序用 `resolveLocalExecutable(name, localSearchPath())`，`localSearchPath()` 是终端 PATH 的绝对段 |
| 本机 stdio MCP（`connectLocalMcp`） | MCP SDK 的最小白名单（`getDefaultEnvironment()`）经 `inheritableEnvironment()`，加本人声明的变量；不继承登录环境，所以继承里没有 `redirect` 组的变量 | 声明的名字在准备与启动时逐个过名单（两组都拒），名单上的按名拒绝、子进程不起；传输层 `McpProcessGroupTransport.start()` 再拒一次；声明另按前缀成族拒绝（`CLASSPATH`、`JAVA_*`、`JDK_*`、`PYTHON*`、`PERL*`、`RUBY*`、`NODE_*`、`DOTNET_*`、`PHP*`、`LUA_*`、`NPM_CONFIG_*`，运行时以后新增的同族变量也在内；`connector-local-mcp.ts`，用户 2026-12-03 定保持整类不让设，不是 C-06 名单） | 程序必须是绝对路径 |
| 服务声明的 stdio MCP（飞书/Lark，`stdioMcpLaunch`） | 同上的最小白名单，加 Host 的代理变量与按服务声明填入的变量 | `McpProcessGroupTransport.start()` 按名拒绝，子进程不起 | 用 Host 自己的 Node 跑固定包 |
| 外部会话（`sessions-ports.ts`） | 自己的白名单：`PATH`、`HOME`（Home 根）、`NO_COLOR`、`USER`、`LOGNAME`、`LANG`、`LC_ALL`、`TMPDIR`、`XDG_CONFIG_HOME`、Windows 三项，加登记表声明的工具目录变量；默认 `PATH` 是 `hostSearchPath()`：Host 自己的 PATH 在前、`localSearchPath()` 在后，只留绝对段 | 白名单里没有名单上的名字 | `resolveLocalExecutable`，用同一份 `PATH` |
| 服务的 CLI（`connectors/cli.ts`） | Host 环境经 `inheritableEnvironment()`（去掉 `MOLIS_WORK_*`、`*_SECRET`、`launch` 组与相对 `PATH` 段，`redirect` 组照传），加 `NO_COLOR` 与服务定义的变量 | 命令和环境须匹配随应用提供的声明，登录时只接收声明的字段 | `resolveLocalExecutable(binary, hostSearchPath())`，与外部会话同一条搜索路径；本人点「检查这台电脑」同一 Home 同一客户端同时只跑一次 |
| 版本管理与仓库来源（`plugin-vcs-service.ts`、`source-git-snapshot.ts`） | `inheritableEnvironment()` 后再去掉 `GIT_*`、`GH_*`，只留 `GIT_SSH_COMMAND`、`GIT_ASKPASS` 与本人的 `GIT_CONFIG_GLOBAL`、`GIT_CONFIG_SYSTEM`（身份、凭据助手与 `safe.directory` 在里面；决定 96），加平台固定的变量与 `-c` | 插件给不了变量；配置文件位置照同一份环境问 Git（S-53 的监视跟着本人的文件走） | `git` |
| 代码智能（`lsp-client.ts`、`tool-fetcher.ts`）、Host 的浏览器（`browser-host.ts`）、桌面操控助手（`helper-connection.ts`） | `hostChildEnvironment()`：Host 环境去掉 `MOLIS_WORK_*`、`*_SECRET` 与 Host 的供应商密钥，其余照传 | 命令与参数平台写死，没有调用方给的变量 | 代码智能用 Host 给的 `findProgram`（`resolveLocalExecutable`）；浏览器 `locateBrowser`（Linux 一支同查找）；助手 `/usr/bin/open` |

Windows 不在支持范围：查找不看 `PATHEXT`；名单与 `PATH` 一律按大写比对。

### C-06 环境变量分级与 C-03 凭据文件底线总结

- **用户终端继承 vs AI/插件禁覆写**：用户交互终端完整继承本人登录 shell 环境（包括 6 个 `NPM_CONFIG_*` / `PNPM_CONFIG_NPM_PATH` 以及 `GIT_CONFIG_GLOBAL` / `GIT_CONFIG_SYSTEM`），同时硬拦 AI 或插件通过调用参数覆写任何启动加载（`launch`）或工具链改向（`redirect`）变量。
- **MCP 环境变量整族硬拦**：本机与服务声明的 stdio MCP 不继承登录环境，且按族拦截启动加载与覆写类变量（`CLASSPATH`、`JAVA_*`、`JDK_*`、`PYTHON*`、`PERL*`、`RUBY*`、`NODE_*`、`DOTNET_*`、`PHP*`、`LUA_*`、`NPM_CONFIG_*` 等，守 `C-06`）。
- **本机凭据文件仅拦 AI / 插件 / MCP（本人手选允许）**：`~/.ssh`、真私钥（非 `.pub`，含 `id_ecdsa`、`id_dsa`）、真实 `.env`（非 `.env.example`）、`.netrc` 与 `.git-credentials` 为 AI、插件与 MCP 的禁读地板；本人在界面手动选取资料时允许读取，但始终执行路径穿越与符号链接检查（`C-03`）。

- `apps/local-host/src/pty-socket.ts` 负责 WebSocket 鉴权和 UI 消息翻译，经公开入口调用 `MolisWorkPtyHost`。

## 公开调用规则

调用者只依赖 `@molis-ai/molis-work-service-runtime-host` 或 `@molis-ai/molis-work-contracts/services/runtime-host`（`PtySpawnRequest`、`PtySpawnResult`、`PtyHostHandlers`）。禁止导入 `horizontal/runtime-host/src/**`，也禁止 Runtime Host 导入 Web Server 或任何业务 Store。

当前自动化验证见 `tests/runtime-host.test.ts` 与 `tests/desktop-tui.test.ts`。
