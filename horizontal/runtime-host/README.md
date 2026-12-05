# 终端进程适配

把本机终端（PTY）进程的启动、接入、写入、缩放、结束统一到公开端口，使产品用例不绑定某个进程实现；Home 找本机程序也只经这里的一个 `resolveLocalExecutable()`。Codex 会话适配器与路由已随 Sessions 下线删除。

包名：`@molis-ai/molis-work-service-runtime-host`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

宿主的终端 socket 调 `MolisWorkPtyHost` 管理终端进程；Goal 终端面板和工作区终端经它启动命令。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/adapters/terminal-pty.ts](src/adapters/terminal-pty.ts) | PTY 生命周期 |
| [src/adapters/terminal-pty-env.ts](src/adapters/terminal-pty-env.ts) | 终端环境与登录 shell 环境 |
| [src/local-executable.ts](src/local-executable.ts) | 本机程序查找 `resolveLocalExecutable()` 与本机的 PATH 分隔 `LOCAL_SEARCH_PATH_SYNTAX`；C-06 的环境变量名单与可继承环境在合同 `@molis-ai/molis-work-contracts/platform/local-process`（各启动处怎样用，见手册「基础环境」） |

可对照现有调用方 [apps/local-host/src/pty-socket.ts](../../apps/local-host/src/pty-socket.ts) 阅读装配方式。

## 接入与边界

Runtime 进程与 Molis Work Session 是不同身份。本包不创建 Goal，也不负责会话关联；原生终端依赖 node-pty 和可用的本机命令。

工作区依赖：`@molis-ai/molis-work-contracts`。其他运行依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-service-runtime-host typecheck
pnpm --filter @molis-ai/molis-work-service-runtime-host build
```

已有行为示例与回归：[runtime-host.test.ts](../../tests/runtime-host.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/runtime-host.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

- 负责：本机终端（PTY）进程的启动、接入、写入、缩放、结束与有限回放；把程序名解析成要运行的本机文件（终端、插件终端配方、外部会话、官方 CLI 共用这一处）。
- 不负责：Goal、Session、工作目录、对话谱系、Artifact。
- 公开入口：`@molis-ai/molis-work-service-runtime-host`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/runtime-host`。
- 依赖：`@molis-ai/molis-work-contracts`；第三方依赖见 `package.json`。方向：只依赖合同与同目录适配端口；不决定业务状态（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 终端进程退出后必须清理句柄；`killAll` 结束全部进程；重放缓冲有上限。
  - 一个面板只认它当前的进程：被 `kill` 停掉或重启时换下的旧进程，之后的输出不进重放、不转给面板，退出也不报告。
  - 终端环境里的 `MOLIS_WORK_*` 只来自调用方在 `env` 里给的那几个；用户登录 shell 配置里导出的（密钥、存储后端、测试开关等）一律不带进去，每一个终端都是（S-103，`tests/security-invariants-plugin-terminal-launch.test.ts` 的 RAC-2564，登录环境由用例给定，CI 上照样跑）。
  - 本包与接入它的启动处用 `resolveLocalExecutable(name, searchPath)` 找平台代为启动的本机程序（C-06；本人在终端里自己敲的命令不经它）：绝对路径只认普通可执行文件；裸名只在调用方给的搜索路径的绝对目录里找，`.`、空段与相对段一律跳过；相对路径、带 `/`、`\` 或 NUL 的名字什么也找不到。终端配方与角色本机执行用 `localSearchPath()`（用户工具链、登录 shell 的 PATH、系统路径里的绝对段；它等登录环境读完再算，冷启动后只装在登录 PATH 里的程序也找得到）；外部会话与官方 CLI 用 `hostSearchPath()`（Host 自己的 PATH 在前、`localSearchPath()` 的目录在后；状态读取用不等待的 `hostSearchPathNow()`），`MOLIS_WORK_LOCAL_TOOLS_PATH`（`HOST_SEARCH_PATH_ENV`）钉死它，给隔离试用与测试用。
  - 启动处共用合同 `platform/local-process` 的一份环境变量名单（C-06），分两组：`launch`（解释器或加载器一启动就执行或加载指定代码：`LD_*`、`DYLD_*`、`NODE_OPTIONS`、`BASH_ENV`、`JAVA_TOOL_OPTIONS`、`PYTHONPATH` 等）调用方不能给、继承来的也去掉；`redirect`（把工具链指到别处的配置、主目录或包装程序：`GIT_CONFIG_*`、`CARGO_HOME`、`RUSTC_WRAPPER`、npm/pnpm 的六个设置、`HOME`/`USERPROFILE`/`APPDATA`/`XDG_*` 主目录与配置目录等）调用方不能给、继承来的是本人设置照传（用户 2026-12-03 定，决定 95、96）。程序要用时才读的搜索路径与设置（`NODE_PATH`、`CLASSPATH`、`JAVA_HOME`、`NODE_EXTRA_CA_CERTS`）两组都不在。终端的登录环境原样带上（用户 2026-12-03 定），只去掉终端的清洁表（宿主应用自己的环境、JavaScript 运行时整族与 C-06 规格第 51 行点名的 `CLAUDE*`、`CODEX_*`、`PNPM_*`、`NODE_EXTRA_CA_CERTS`；后四类只在登录环境一路照传，调用方给的照清洁表去掉）；调用方给的变量两组都拒，调用方给的 `PATH` 只留绝对段。本机 MCP 的声明另按运行时前缀成族拒绝（用户同日定保持整类不让设）。命令与参数平台写死的程序用 `hostChildEnvironment()`（只去掉 `MOLIS_WORK_*`、`*_SECRET` 与 Host 自己读的供应商密钥），命令或变量受调用方影响的用 `inheritableEnvironment()`（再去掉 `launch` 组与相对 `PATH` 段）；各处基础环境见手册「基础环境」表。
  - 登录 shell 环境在终端宿主建好时于后台读一次，不阻塞 Host；读成功的留到进程结束，读失败（没有 shell、配置太慢、非零退出）不留，下一个终端再读。还没读到时开的终端用最小环境与默认 PATH；`localSearchPath()` 会先等这次读完。
  - 外部不导入本包 `src/**`；本包也不导入 Web Server 或任何业务 Store。
- 改动后必跑：`node scripts/run-tests.mjs tests/runtime-host.test.ts tests/desktop-tui.test.ts`
- 相关手册：[docs/horizontal/runtime-host.md](../../docs/horizontal/runtime-host.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/horizontal/runtime-host.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。
