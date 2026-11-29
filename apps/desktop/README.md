# 桌面应用装配

把本地 Web 产品接入桌面窗口与菜单栏图标，并提供 macOS 发布工具。

包名：`@molis-ai/molis-work-app-desktop`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

createDesktopWebHost 向 Local Host 注入桌面能力；项目目录装配由 openMolisWorkProjectCatalog 提供。页面通过 native bridge 与 Tauri 外壳交互，业务数据仍经各 Module 的公开接口访问；菜单栏的工作胶囊已在第 44 批删除。对象工作终端由平台对象工作终端服务按插件 `work_terminals` 声明统一管理并经平台启动终端服务打开（S-103，第 44 批 PEQ-17），本包不再有面板服务与启动配方（T-148）。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/web-host.ts](src/web-host.ts) | 桌面 Web Host 装配 |
| [src/project-catalog.ts](src/project-catalog.ts) | 项目目录装配 |

可对照现有调用方 [apps/desktop/launchers/web/server.ts](../../apps/desktop/launchers/web/server.ts) 阅读装配方式。

## 接入与边界

Tauri 工程、配置和资源已集中在本包的 `src-tauri/`，启动占位页在 `webview-placeholder/`（`tauri.conf.json` 设严格静态占位页 CSP：`default-src 'none'; style-src 'self'; script-src 'none'; ...`，配合 `webview-placeholder/placeholder.css`，动态页 `S-21` 仍由 `local-host` HTTP `PAGE_CSP` 守住）；本包不另建 Goal 状态机。App 构建、安装与 Developer ID 签名/公证是不同步骤，当前实现不能据此声称已公证或已公开发布。

本包的装配依赖见 [package.json](package.json)；包之间的允许方向由仓库边界检查约束。

桌面启动、原生命令分发及 Shelf 后台请求先用随机 challenge 和 Home 控制密钥验证本地服务的 HMAC 响应（端口与 LaunchAgent/CLI 统一优先 `4173`，被占回退 `4174–4199` + `run/endpoint.json`）。原生命令在 `main.rs` 实施分级 `S-14` IPC 校验：全部自定义命令强制核对 `main` 窗口与活跃端口精确来源，仅显式白名单的 5 个低危 UI 命令（`native_set_locale`、`shelf_surface_changed`、`shelf_setup_status`、`shelf_hotkey_status`、`runtime_settings_get`）可复用绑定活跃端口、令牌摘要与单调代次的 2.5 秒健康租约，其余所有写操作、敏感及未知命令一律失败关闭做实时 HMAC `/health?challenge=` 验权。健康巡检发现宿主短暂 4 秒抖动恢复且仍为同一 PID 时，经前端 `molis:host-reconnected` / `molisWorkHostReconnected` 平滑重连不刷新清空草稿（新 PID 重启仍整页重载以签发新 `WebSession`）。`RunEvent::ExitRequested` 拦截 `⌘Q` 与托盘退出，在后台 ≤400 ms 查询 `/health.active_work` 后弹 macOS 原生 `NSAlert` 确认。后台请求复用已验证的 TCP 连接再发送令牌和内容；端口上的任意 HTTP 服务不能冒充本 Home。原生 PTY 已移除，终端仍走工作台的 WebSocket PTY。对应 SYS-14 的 Rust/HTTP 负向用例证明协议拒绝，真实 macOS WKWebView `S5` 已按隔离 Home 实测并登记于 `SECURITY-INVARIANTS.md`。启动时宿主若在升级数据（`/health` 回 503、证明可验、`status` 为 `upgrading`），`web_service.rs` 就接着等：8 秒从最后一次这样的回答重新算，上限 30 分钟；已经在升级的宿主不再另起一个、也不替换它；后台请求仍只发给 `ok` 的服务。这段等待不在主线程上：`setup` 里的启动（`start_molis_work_web`）一见到这样的回答就交出来，剩下的由一个线程等（`wait_for_upgrading_web`），等完再回主线程导航，健康巡检也在等完之后才开始；这期间窗口照常响应，托盘的退出照常能用，窗口里是原来的占位页。没有这样的回答时，启动照旧在主线程上至多等 8 秒（U1-h，设计见 `specs/upgrade-continuity/upgrade-chain-design.md` §4.3）。

## 产品启动与打包

`launchers/` 保存 CLI、MCP、Web 的最终产品启动装配；它使用根产品 manifest 的依赖，由根 `tsconfig.json` 编译到原来的 `dist/cli`、`dist/mcp`、`dist/web`。协议实现仍在 CLI/MCP App，业务装配仍在 Local Host。

CLI 的正常回答与退出码由原命令分发器负责；入口之外的意外拒绝只写现有 Host 的安全日志并退出 1。Web 收到 SIGINT/SIGTERM 后只发起一次关闭，先停接纳与空闲连接，给现有 owner 一轮事件循环结束流，再终止剩余活动 HTTP 和本服务登记的 socket（含升级后的 WebSocket）；HTTP/Host 清理和这些 socket 的实际 close 回调完成后才退出 0。关闭拒绝或原 2 秒界限内仍未完成则写安全诊断并退出 1，不宣称剩余清理已经完成。相关真实构建入口回归见 [desktop-entry-failures.test.ts](../../tests/desktop-entry-failures.test.ts)，含实际 SSE、认证 PTY、未完成请求与真实卡死对照。

桌面 Rust 入口为 `adapters/tauri/src/main.rs`，`src-tauri/Cargo.toml` 指向它。仓库根运行 `pnpm desktop` 启动开发版，`pnpm desktop:build:macos` 构建 App/DMG；后者会准备本地 Runtime 资源，但不会自动安装应用。

主窗口将系统文件拖放交给 WebKit 的 HTML5 拖放处理（`dragDropEnabled: false`），由页面现有的 drop 入口接收图片与文件；不得让 Tauri 的原生拖放接管后丢弃事件。Shelf 的原生拖拽路径不变。macOS 截图浮动缩略图、Finder 图片以及保存后重开需要用实际 App 验证，浏览器用例不能替代。

## 壳的日常行为（第 113 批 `BLIND-01`～`07`）

- **本地服务日志（`BLIND-01`）**：桌面拉起的 `molis-work-web` 的 stdout/stderr 直接追加写入 `<Home>/logs/desktop-host.log`（目录 `0700`、文件 `0600`、`O_NOFOLLOW`），超过 5 MiB 时复制到 `desktop-host.log.1` 再清空当前文件（最多两份），服务管理命令（`service status`/`install`/`restart`）的输出也写进这里；壳自己只写固定短句、程序路径和退出状态，不写环境变量、控制令牌或任何密钥（`C-02`）。日志打不开时照常启动，不因日志拒绝启动。托盘菜单有「打开日志目录」（中/英/日）。代码见 `adapters/tauri/src/host_log.rs`。
- **代理、企业 CA 与本机模型地址（`BLIND-02`）**：从访达打开的 App 拿不到 shell 环境，起服务前用一次 login shell（固定脚本，只按固定顺序打印值）读 `PATH` 与白名单 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`（含小写）、`NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`（须为绝对路径）、`OLLAMA_HOST`，值含控制字符或过长不传；白名单外一律不读不传，`LD_*`/`DYLD_*`/`NODE_OPTIONS`/`*_SECRET`/`*_TOKEN` 即便误加进名单也拒（`C-06`）。桌面进程自己已有的同名变量优先；shell 里没有代理时读 macOS 系统代理（`/usr/sbin/scutil --proxy`，固定参数、不经 shell，只取已启用且主机/端口规整的 HTTP/HTTPS 代理与例外表）；传了代理就把 `localhost,127.0.0.1,::1` 补进 `NO_PROXY`，宿主访问自己不走代理。代码见 `adapters/tauri/src/runtime_env.rs`。
- **缩放与窗口记忆（`BLIND-03`）**：系统默认 App 菜单的「显示」（View）里加了「放大／缩小／实际大小」（`⌘=`/`⌘-`/`⌘0`，中/英/日随界面语言），由壳直接设 WebView 的页面缩放（50%～300% 分档）；没有用 `zoomHotkeysEnabled`，因为它要往每个页面注入脚本并把 `set-webview-zoom` 授给页面，这会扩大 `S-14` 的 IPC 面、也违背不向插件页面盲注脚本的约定。主窗口的位置、大小、最大化与缩放在关窗、退出与改缩放时写进 `config/desktop.json` 的 `window`（与「关掉窗口后继续运行」同一文件、互不覆盖，读不懂的 `window` 当作没有）；下次打开时若标题栏所在的一条已不在任何显示器上（外接屏拔掉等），回到默认大小与位置，缩放照旧。代码见 `adapters/tauri/src/window_state.rs`。
- **每个 Home 只开一个桌面（`BLIND-04`）**：启动先对 `MOLIS_WORK_HOME` 取一把 `flock` 锁；同一 Home 再次启动时，经私有 Unix socket 发固定一词 `show` 让已运行的那个把主窗口拿到前面（宿主已停就重新拉起），自己随即退出，不会出现第二个托盘、第二套热键或重复入架。锁与 socket 放在用户自己的临时目录、按 Home 路径的摘要命名（不进 Home，Home 的目录登记归宿主），socket 权限 `0600`、只认这一个词，别的内容读完即弃；不同的隔离 QA Home 各有各的锁，可以并行。锁建不出来时照常启动。代码见 `adapters/tauri/src/single_instance.rs`。
- **外链与邮件链接（`BLIND-05`）**：`open_external_url` 与主窗口的新窗口请求除不带账号密码的 HTTP/HTTPS 外，也放行经严格校验的 `mailto:`（地址逐个按 `本地部分@域名` 校验，只认 `subject`/`body`/`cc`/`bcc`/`to` 头，`attach`、`from`、片段、带主机或凭据的一律拒），`javascript:`/`file:`/`data:`/`about:` 与带凭据的链接照旧拒（`C-03`，`external_links.rs` 的拒绝用例）。打开改为 `.spawn()` 后立即返回、另起线程回收子进程，IPC 不再等系统打开完成；非 macOS 用 `xdg-open`。
- **Dock 重开与全屏关窗（`BLIND-06`）**：点 Dock 图标时，宿主已停就重新拉起再显示窗口；主窗口隐藏或最小化就取消最小化并拿到前面；已在眼前则不动。「关掉窗口后继续运行」开着时，在原生全屏里点关闭会先退出全屏、等过渡结束再隐藏，不再留下黑屏空 Space。
- **文件夹授权与文件搜索（`BLIND-07`）**：`context_directory_*` 不再只认 `/onboarding`，主窗口在核过身份的端口上的任何页面都可授权文件夹（能力文件 `context-directories.json` 同步放宽到该端口的 `/*`；别的窗口、主机、端口、协议和带凭据地址照旧拒，`localhost` 写法也按 `S-14` 一律拒）；除固定的下载/文稿/桌面/`custom` 外，可再连任意多个 `custom-<名字>`（名字只许小写字母、数字、连字符，最长 64，只当记录名、从不当路径）。Shelf 的 `shelf_find_files` 结果多带一个 `parent`（`~/…` 形式的所在文件夹），供页面区分同名文件。宿主侧原生「选文件」面板（`NSOpenPanel`，现有依赖已具备）需要工作台文件选择器同步改用并新增一条 IPC 授权，留待工作台侧一起做，本次未加，以免留下无人调用的命令。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-app-desktop typecheck
pnpm --filter @molis-ai/molis-work-app-desktop build
```

已有行为示例与回归：[desktop-tui.test.ts](../../tests/desktop-tui.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/desktop-tui.test.ts
```

这些测试使用隔离数据或注入端口；Provider/桌面相关测试的通过不等于真实账户连接、安装或发布验收。

## 开发要求

生产 MCP 在需要宿主时按需启动当前 Home 已安装的 `bin/molis-work-web`，只传固定 Home 与配置端口，不注册登录服务。Web 初次就绪有界，Home 健康认证通过才转发；MCP 退出后宿主继续常驻，App 按现有规则复用外部宿主，不接管其 Child 或 owner。MCP 取消/EOF 只结束该请求的等待与 HTTP，Web 启动失败经私有 fd 3 返回安全错误码。安全约束（只探测受信回环地址与固定端口、命令只取 Home 下已安装入口、环境白名单、fd 3 的收尾）是 S-78（[SECURITY-INVARIANTS](../../docs/system/SECURITY-INVARIANTS.md)）。

启动与等待（`apps/local-host/src/mcp-resident-start.ts`）：一次调用总预算 20 秒，单次探测不超过 1 秒，250 毫秒可中断退避；同一 MCP 进程内按 Home 与 origin 合并等待，各调用的取消互不影响，最后一个等待者离开才中止这次启动。地址上已有身份正确但仍在启动的宿主只等待；身份不符、属于别的 Home 或响应畸形时直接失败，不终止它、不换端口；静默监听者只在预算内重探测，不能据其超时启动候选。只有确认没有监听者、且地址是 `127.0.0.1` 时才启动，配置为未运行的 IPv6-only 地址时返回 `actions.service_unavailable`。两个 MCP 同时观察到无服务时可能各起一个候选，只有取得 Home 存储所有权的那个继续，其余退出（`storage.owner.busy` 保留为失败原因）；不保证只启动一次，也不新增锁、PID 表或租约。业务请求送出后断连或宿主更换不会再启动或重放（`actions.delivery_unknown`），下一次新请求才重新探测。

退出策略是常驻：MCP 退出、断线或单次调用结束都不停宿主，直接启动的进程不注册成登录服务、崩溃后不自动拉起。不做空闲退出，因为最后一个 MCP 断开不等于 Home 空闲（App、调度与后台 Agent 仍可能用它）；停宿主走显式服务管理，不按 health 返回的 PID 终止外部进程。

- 负责：macOS 产品外壳与原生桥的组合根，以及 CLI、MCP、Web 的启动器（`launchers/`）。
- 不负责：业务事实、Module 规则、Runtime 状态。
- 公开入口：`@molis-ai/molis-work-app-desktop`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/app-host`。
- 依赖：组合根：按 `package.json` 装配已登记的包，只做装配与 IO，不写业务规则。方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 启动器只准备环境并转发：MCP stdio 经动作网关转给常驻 Web 宿主，不另起执行器。
  - 不直接写业务数据库；面板、菜单栏、热键等原生适配不承载业务判断。
  - 构建、安装与签名/公证是不同步骤，构建通过不等于已公证或已发布。
- 改动后必跑：`node scripts/run-tests.mjs tests/desktop-shell-bootstrap.test.ts tests/desktop-tui.test.ts tests/action-mcp-stdio.test.ts`
- 相关手册：[docs/platform/DESKTOP.md](../../docs/platform/DESKTOP.md)、[docs/platform/LOCAL-HOST.md](../../docs/platform/LOCAL-HOST.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/platform/DESKTOP.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。
