# Runtime Host

**提供：** 本机终端（PTY）进程的启动、接入、写入、缩放、结束，有限回放与退出清理。

**技术状态：** 进程句柄、回放缓冲和 spawn 参数；不保存业务状态。

**不拥有：** Goal、Session、workspace、conversation lineage 或 Artifact。

**Adapter：** Terminal/PTY 实现放在 `horizontal/runtime-host/src/adapters/`，不建立顶层 adapters package。旧 Codex app-server 会话适配器与 `RuntimeHostRouter` 随旧 Sessions 插件下线删除；外部会话的发现与只读历史首期已在 [`horizontal/sessions`](sessions.md) 落地，后续会话控制与交接仍按 `specs/BACKLOG.md` 的 [BL-177](../../specs/backlog/BL-177.md) 跟进。

## 当前实现

- `adapters/terminal-pty.ts` 负责 spawn/attach/write/resize/kill、有限 replay 与退出清理；`adapters/terminal-pty-env.ts` 负责终端环境隔离与登录 shell 环境（宿主建好终端宿主时后台读一次，失败不缓存）。
- `local-executable.ts` 的 `resolveLocalExecutable(name, searchPath)` 是 Home 唯一的本机程序查找（C-06）：终端、插件终端配方、外部会话与官方 CLI 都经它，搜索路径由调用方给（终端用 `localSearchPath()`，CLI 用 Host 的 PATH）；`.`、空段与相对 PATH 段不搜，相对路径不认。
- 同一文件里是 C-06 的唯一环境变量名单 `isStartupCodeVariable()`（判据：不经程序自己要求、解释器或加载器一启动就会执行或加载指定代码的变量）与 `inheritableEnvironment()`：终端、本机与官方 stdio MCP、官方 CLI 都用它去掉继承来的名单变量、`*_SECRET` 与相对 `PATH` 段；声明的变量逐个过名单，被拒时说出变量名与原因。各处的基础环境不因共用名单而变。
- `apps/local-host/src/pty-socket.ts` 负责 WebSocket 鉴权和 UI 消息翻译，经公开入口调用 `MolisWorkPtyHost`。

## 公开调用规则

调用者只依赖 `@molis-ai/molis-work-service-runtime-host` 或 `@molis-ai/molis-work-contracts/services/runtime-host`（`PtySpawnRequest`、`PtySpawnResult`、`PtyHostHandlers`）。禁止导入 `horizontal/runtime-host/src/**`，也禁止 Runtime Host 导入 Web Server 或任何业务 Store。

当前自动化验证见 `tests/runtime-host.test.ts` 与 `tests/desktop-tui.test.ts`。
