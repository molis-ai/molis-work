# 安全不变量：每一条的代码位置和拒绝它的测试

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 Ed25519 发布者签名与 `plugin_publishers`、Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

本机的安全边界写成一张表：每条不变量写清**被拒绝的是什么**、**守住它的代码在哪**、**断言拒绝本身的测试是哪几个**。设计来源：[specs/archive/repository-anti-corruption](../../specs/archive/repository-anti-corruption/spec.md) §6（初稿）与 §4.18（W2-19）。

- 一条不变量的测试必须断言**拒绝**（状态码、错误码、没有被写的记录），不能只证明正常路径能走通。
- 表由门禁看住：`pnpm health:check` 的 `security invariants` 规则（`scripts/gates/security-invariants.mjs`）检查每一行严格保持五列（防止未转义 `|` 静默错列）、点名的测试文件存在、每一个「标题片段」（一个文件后面可以连写几个，一个都不漏）确在文件里、「CI 里跑」一列的文件确实被 CI 跑到（`test:security`、`test:security:macos`、`test:contracts`、`ci.yml`，或 Verify 产品子集里列着、不在隔离表里的用例；子集清单本身有错时一条都不算），且标有 `@requires-platform darwin` 或带 darwin-only `skip` 的用例若列在「CI 里跑」一列，必须真正由 `.github/workflows/ci.yml` 中的 `macos-latest` 作业（`security-invariants-macos`）运行，不允许 Linux-only 作业下 0 执行报绿；桌面壳的 Rust 用例写成 `apps/desktop/…/文件.rs`「#[test] 函数名」，函数名必须是那个文件里一个 `#[test]` 函数的名字，列在「CI 里跑」一列时还要求 CI 有一个拦合并的作业跑 `node scripts/gates/native-checks.mjs rust`（它跑 `cargo test`；用户 2026-12-06 定，不再需要另挂一条查 Rust 源码的 TS 用例）；每个 `tests/security-invariants-*.test.ts` 与 `*.e2e.test.ts` 都被某一行点名；「代码位置」一列反引号里的每个 `.ts` 路径都是从仓库根写起的已跟踪文件（可带行号，行号不查），简称、越出根或别处同名文件都报记录与行。上游来源写成指向具体提交的 Markdown 链接，已删的文件用文字说明，不写成代码路径。改了测试名或搬了文件就改对应独立记录。
- CI 里跑的集合是四处：根 `package.json` 的 `test:security`（Linux `security-invariants` 作业）、`test:security:macos`（macOS `security-invariants-macos` 作业，覆盖 `@requires-platform darwin` 及含 darwin-only 用例的安全不变量文件）、`test:contracts` 里已有的几条（动作网关、`beforeEffect`、MCP 授权），以及 `ci.yml` 其它作业/步骤单独跑的几条（例如 `checks` 作业的「Build product contracts hold」步骤跑 `tests/secret-scan.test.ts`）；门禁按这四处核对「CI 里跑」一列。尚未纳入 CI 的整机或浏览器用例列在「只在本机跑」一列。
- **这一步挡合并**（决定 #14，本次按只许变严合同落实）：`ci.yml` 的 `security-invariants` 与 `security-invariants-macos` 作业均在 `Verify` 的必过结果里。含代码的合并组跑完整安全不变量清单。PR 上 Linux 读 `security_mode`，macOS 读 `macos_mode`。各自选择成功时，`some` 运行选中文件，`none` 跳过。安全不变量改动、`whole` 或选择失败均跑整套。Verify 直接读取选择器结果和对应 mode，逐项核合法 skipped；失败或取消的作业不放行。选择器本身是辅助依赖，不替代实际测试结果。直推、每晚、手动整套跑，可信已验 push 按原队列证明复用。
- Computer Use 已在 main：助理电脑 socket 在 S-04，桌面动作的拒绝在 S-25。

### C-04　资料抓取的发起者

本人在可信工作台粘贴的确切网址，只授权本次请求中当前安装的直接本人动作。宿主在动作队列中保留此次登记，请求结束即清除。插件自调（含 `parent_action`）、AI 调用、伪造的正文或插件请求头都不能取得这项授权。每一跳检查全部解析结果并固定连接目标。内网域名可以解析到 RFC 1918 或普通 IPv6 ULA。要读取回环，网址主机必须是 `localhost`、`127.0.0.1` 或 `[::1]`，且全部结果均为回环。其他主机出现任一回环结果、公网网页跳往回环或内网、链路本地、已知云元数据地址（含 Google Cloud 的 `fd20:ce::254`）或工作负载凭据地址、宿主自身回环端口均拒绝。只有同一内网来源的跳转可以沿用本次授权。模型、MCP、OAuth 及 S-44 的单独本机页服务各守自己的边界。拒绝本身与上游状态见 `tests/security-invariants-plugin-local-page.test.ts`、`tests/jelly-source-providers.test.ts`。

## 1. 独立记录

子任务重启接续的授权边界见 [S-subtask-resume-original-directory](security-invariants/S-subtask-resume-original-directory.md)；受保护安全门控提示词防覆盖及未登记提示词拒绝边界见 [S-protected-prompt-override](security-invariants/S-protected-prompt-override.md)。统一工作分区的保留分区与分区隔离见 [S-personal-partition-reserved](security-invariants/S-personal-partition-reserved.md)、[S-partition-isolation](security-invariants/S-partition-isolation.md)（含同一分区各实例之间的事件与端口只在本分区内互通，`PluginEventBus.offer` 拒收别分区和不在本日志的记录），跨分区读与提醒不叫醒不相干的分区见 [S-partition-wake-scope](security-invariants/S-partition-wake-scope.md)，随本人设置不出本机见 [S-person-settings-private](security-invariants/S-person-settings-private.md)。非本人调用方（外部工具、内置 Agent、工作流）在「执行前先问」接上前到不了删除类与对外发送动作，见 [S-irreversible-callers](security-invariants/S-irreversible-callers.md)。平台身份（项目级平台动作的名称与版本）从宿主启动起就是平台的，插件不能在平台懒登记前抢注，见 [S-platform-identities](security-invariants/S-platform-identities.md)。

Manifest 的 Agent 声明忽略未知字段并在开发期提醒，`databases`、`owner_files` 等安全块继续拒绝未知字段。依据为用户 12-05：忽略，开发时提醒（总规范 §5.9 第 126 条）。[S-105](security-invariants/S-105.md)

桌面起本机服务时先清空环境，只放回 `runtime_env.rs` 里 `ALLOWED` 这一份白名单。App 启动时带着的密钥和加载代码的变量不会传给服务（C-06）。[S-desktop-host-environment](security-invariants/S-desktop-host-environment.md)

每条不变量独立放在 [security-invariants/](security-invariants/)。旧 ID 保留；新增使用 `S-<语义名称>.md`，例如 `S-plugin-route-origin.md`，不再争用连续编号。文件里保留一行五列记录；修改只触及该不变量的文件。跨边界同一事实仍须共同评审，不能通过拆文件放宽断言。

查阅完整表：运行 `node scripts/gates/security-invariants.mjs --report`（直接读这些记录，不提交第二份总表）。




### 刷新总线和插件页面

Personal sync uses the account, device, selection and participating partition owner to cancel in-flight transport. The owner rechecks authority before applying business data or settling a receipt. `apps/sync-worker/authority-races.test.mjs` holds valid Worker responses across logout, account switch, device stop, collection deselection and project plugin disablement. It checks the request cancellation and verifies that the old business rows, attachment bytes and replica cursor survive.

C-01 and C-10 require loopback, same-origin access and the Home credential for `/api/events`. Plugin pages and generated home pages receive 403. The Host checks bounded subject lists once at publication through the publishing installation’s own read action. Only verified IDs enter the stream and replay history. If any ID cannot be verified, the Host also signals the affected topics within that installation and partition, omitting `subjects`. This whole-topic hint is the sole notice when all reads fail, the reader is absent, the list is empty or the metadata exceeds its budget. Before every live or replay write, the Host synchronously checks the receiving session, account, source activation and partition access. A late aggregate result also requires its original session and requesting partition. These checks enforce C-09 and C-11 while independent frames continue during a slow read.

D-13 binds forwarded topics to the granted view, installation and partition. Embedded sources require the actual selected mount. The shell rechecks the page grant before and after reading its document. A restart UUID mismatch or an expired replay cursor returns a content-free reset. The owner tests are `tests/attention-route.test.ts`, `tests/security-invariants-plugin-pages.test.ts`, `tests/plugin-ui-invalidate.test.ts` and `tests/plugin-frame-browser-diagnostics.test.ts`.

Team editing rooms seal the connection bearer in the hibernation attachment with per-connection authenticated encryption. A current tenant identity, membership, seat and policy check is required before operation append and before private payload delivery. A cold replay batch has the same checks. An undecryptable attachment fails closed. Refusal coverage is in `server/tests/realtime.test.mjs` and `apps/sync-worker/realtime.test.mjs`.

### S-15 插件权限

详细规则、调用者、权限交集、内置信任与代码包说明随该边界的独立记录维护：[S-15](security-invariants/S-15.md)。

<a id="调用者"></a>
<a id="权限交集"></a>
<a id="内置与信任"></a>
<a id="代码包"></a>
<a id="s-15-代码位置"></a>

S-15 原章节入口：[调用者](security-invariants/S-15.md#调用者)、[权限交集](security-invariants/S-15.md#权限交集)、[随宿主发布的代码](security-invariants/S-15.md#随宿主发布的代码)、[代码包](security-invariants/S-15.md#代码包)、[代码位置](security-invariants/S-15.md#s-15-代码位置)。

### 内容包签名与安装

本人签名、预览的有效期和确认安装见 [S-84](security-invariants/S-84.md)。 PERM-T07 requires a verified predecessor installation in the same space and an explicit choice in a protected browser install review.本机账号环境切换与测试打包隔离（ENV-12/13）见 [S-account-environment-isolation](security-invariants/S-account-environment-isolation.md)。

## 2. 怎么跑

```bash
pnpm test:security   # CI 里的这一步：各记录“CI 里跑”一列的集合
node scripts/run-tests.mjs tests/security-invariants-local-entry.test.ts   # 单个文件
```

测试里的写法：

- 新测试只经包的公开入口和 `launchers/web/server.ts` 起真实的 Web 宿主（新文件不引用包内部；`113-2` 起不再机器计数，评审时看）；需要内部函数的断言，加进已经引用那个内部的旧测试里。
- 起宿主用 `createMolisWorkWebServer({ homeDirectory, controlToken })`，每个测试一个临时 Home。需要换 `Host` 头、不带 `Origin` 的请求，用 `http.request` 直接发（`fetch` 不让改 `Host`）；每个请求新开连接（宿主拒绝时不读请求体，复用连接会被挂断）。
- 升级后的 WebSocket 不是 HTTP 连接，`server.close()` 不会等它也不会关它：测试结束先 `terminate()` 再关服务。
- 这台开发机的代理会把 `198.18.0.0/15` 的地址转给本机监听的端口，所以“别的地址连不上启动器”按启动器自己的 `process_id` 判断，并跳过这个网段（原因见 `S-01` 的测试）。

## 3. 加一条不变量

1. 写清它拒绝什么，写一个**会失败的**测试（先在没有这条保护的代码上看它红）。
2. 找不到拒绝的代码，就是安全缺陷：补最小的拒绝，在提交说明和 PR 里写明这是补洞。
3. 在 `docs/system/security-invariants/` 新建 `S-<语义名称>.md`（不复用已有 ID），写一行代码位置和测试（路径加「标题片段」；桌面 Rust 用例写 `.rs` 路径加「#[test] 函数名」）。测试能在 Linux 上稳定跑过，就放进 `test:security`，并写进“CI 里跑”一列；否则放“只在本机跑”并说明原因。
4. 门禁红了就按它说的改对应记录。

## 4. 开放项（没有守住，或守住的范围有限）

- **桌面 IPC 的可达范围（F15 的另一半，第 102 批 `S5` 真实 macOS WKWebView 实测已补）**：S-14 钉住了能力文件；`apps/desktop/src-tauri/runtime-capabilities/default.json` 现在只把 `native_set_locale` 与 `shelf_*`（胶囊的 `capsule_*` 已随第 44 批删除；含 `platform_read_selected_file`、`shelf_admit_paths` 等）开放给核过身份的那个端口（默认 4173，被占时自动回退 4174–4199；LaunchAgent、CLI 与 Tauri 桌面均已统一按 `run/endpoint.json` + HMAC `/health?challenge=` 协商）上 `127.0.0.1`/`localhost` 的页面，授权在启动时按端口加上（RES-08），原生 PTY 命令已无消费方并移除（S-14）。第 102 批已把 `apps/desktop/src-tauri/tauri.conf.json` 的占位页 CSP 从 `null` 改为严格静态策略（`default-src 'none'; style-src 'self'; script-src 'none'; ...`，无 `'unsafe-inline'`，动态页 `S-21` 仍由 `local-host` HTTP `PAGE_CSP` 守住），并在 `main.rs` 实施分级 `S-14` IPC 校验（全部自定义命令均强制检查 `main` 窗口与活跃端口精确来源，仅显式列举的 5 个只读/布局低危 UI 命令可复用绑定端口、令牌摘要与单调代次的 2.5s 活跃端口健康租约，其余所有写操作、敏感与未知命令一律失败关闭做实时 HMAC 验权）。2026-11-21 在真实 macOS WKWebView 构建（`molis-work-desktop`，隔离临时 `MOLIS_WORK_HOME` + 备选端口）实测 `S5`：① 顶层 `main` 窗口持有 `__TAURI__`，低危 UI 命令复用健康租约放行，越范围的 `runtime_settings_set`（非 `/settings/update`）与非法协议 `open_external_url` 均被拒绝；② 生产同款 `sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"` 插件 `srcdoc` 框在真实 WKWebView 中 `origin === "null"`、无 `__TAURI__` / `__TAURI_INTERNALS__`、无法读取 `parent.document` 或 `parent.__TAURI__`；③ 真实同源 `iframe` 自身不注入 `__TAURI__`（且第 102-1 批已移除工作台 Layer 1 嵌套分屏框）；④ 真实工作台经严格 CSP 占位页无报错跳转至 `/onboarding` 与插件框并加载完整资产。剩余敞口：壳向 Host 换到路径、核对之后到 `open` 之间仍有毫秒级的窗口（文件可能在这一刻被换成链接），没有消除（PG-113）；`S5` 实测依赖真实 macOS 图形会话，尚未纳入 Linux CI。
- **“是不是本机”在两处不是共用那一份**：桌面壳的 Rust（`apps/desktop/adapters/tauri/src/main.rs`、`context_directories.rs`）是另一种语言；OAuth 代理 Worker（`apps/local-host/cloudflare/worker.ts`）单独用 `wrangler` 打包部署，今天不引用工作区里的任何包，部署步骤（`apps/local-host/cloudflare/README.md`）也不先构建，而 `contracts` 的子路径只导出构建产物。Worker 的那份与共用的那份等价，由 `tests/connector-oauth-broker.test.ts` 逐个写法比对钉住；要合成一份，先要让 Worker 的部署带上构建步骤（它是线上服务，由用户决定）。
- **`/health` 等 GET 路由没有“只读”断言**：S-03 保证的是变更不绕过令牌，GET 路由是否真的只读靠评审；D0038 经用户选择 D 方案，HTML 只含 cookie 配对的随机 CSRF 证明，宿主控制令牌不进入页面；会话不赋予额外账号、空间、插件或 MCP 身份。同源脚本仍可能借会话请求允许的操作；未实现 E 方案的敏感操作独立确认。没有跨域读的头（宿主不发 `Access-Control-Allow-*`，见 S-03 的测试）。`/locale` 不是只读的：同源页面切语言时写 Home 记录 `config/ui-locale.json`，只认 `Sec-Fetch-Site: same-origin`（S-ui-locale-memory）。这个头挡的是别的网页直接改记录；看不到的部分是本机非浏览器进程能自带这个头，以及别的网页让浏览器顶层跳到 `/locale` 仍能改 Cookie（页面语言变了用户看得见，用户接着发送时回复语言和记录跟着页面走）。
- **控制令牌文件已存在但权限过宽时不会收紧**：新文件是 0600（S-06），旧文件（别的版本或手工放的）原样沿用。处理需要用户定：沿用并收紧权限、或换新令牌（换新令牌会让常驻服务与 MCP 进程重连）。
- **固定记忆与系统指令隔离（C-05、S-13）**。当前 SDK 保留记忆原文，把含伪造系统标记的文字作为带有不可信数据说明的 JSON 放进用户消息。系统提示词不含这段文字。换包时用同一条模型请求与存储断言复核。[回归测试](../../tests/prologue-memory-boundary.test.ts) · [当前包来源](../../vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz.provenance.json)
- **公网地址判断还剩两份**：2026-11-21 复核后，宿主公网 HTTPS（插件创作台）、资料来源读取（Jelly）与 RSS 都用 `@molis-ai/molis-work-contracts/platform/public-address` 那一份（纯函数，不引 `node:net`；`198.18.0.0/15` 按用户 2026-09-27 的决定由调用方以 `fakeIpProxy` 声明）。AnySearch 仍用 `node:net` 的 `BlockList`，由 S-10 的同一张表钉住行为。
- **Computer Use 的拒绝没有真机记录**：S-25 的用例都用假驱动、不要 macOS，都在 CI 一列：`pnpm test:security` 跑 `tests/security-invariants-computer-*.test.ts`（选择器不编译正则、菜单路径指向 Molis 窗口）和 `tests/computer-use-gaps.test.ts`（四种拒绝、确认入口跟持有轮次；main 的夜间 Full suite 在 Linux 上跑过它并通过，`739e6cb29`，CI run 39157724720）。真机上终端打字、系统设置、被挡住的落点和自批四种拒绝还没有记录（`specs/computer-use/spec.md` 状态句与 CU-G04）。
- **等外面的结果只证明「在」**：S-27 的 `molis.file-present@1` 看的是文件在、比登记它的那一轮新、带完成标记，不看内容；这一轮自己（或同一目录里别的进程）写下的文件也算。它放行的只是这一步接着做，接着做的那一轮照常过派出前复核与逐笔审查，所以不是越权，但「文件在」不等于「生成成功」，备注里也这样写给人看。
- **本机页面只挡本进程知道的监听口**：S-44 拒的是本进程的 Web 入口和它起的浏览器的调试口；另一个 Home 的宿主、桌面壳自己的监听口、本机上不相干的程序开的端口，进程无从得知，不在内。这些端口上的页面能不能被读，由人授予 `materials:fetch_local` 时一并承担，申请理由要写给人看（平台权限的人话说明见 BL-353）。
- **早先卸载留下的连接绑定**：BL-596 之前卸载的插件，按安装的槽和 Home 安装分在各项目名下的按记录绑定没有删；现在它们在下一次删项目时被一并清掉（见 S-71）。装在没有登记进 Home 目录的项目里的安装（独立库）`heldInstalls` 看不到，不算别处装着。账号本身不动。
- **原始文件头没有网页之外的证明**：S-45 靠的是网页脚本设不了 `Sec-` 头、且网页发的请求一定带 `Sec-Fetch-*`。握着控制令牌、不是浏览器的本机客户端可以自己带这个头，信任级别和它今天凭令牌就能做的事相同，没有变宽。「没有 `Sec-Fetch-*`」不当作肯定的证据（旧的 WKWebView 可能不发），只当作必要条件；桌面壳（Rust，`apps/desktop/adapters/tauri/src/shelf_http.rs`）现已实际发送 `Sec-Molis-Work-Original-Path` 头向宿主传递原始路径，导入请求不再把路径放进请求体。
- **Goals 私有表直接读取已于第 44 批清零（原 S-46 开放项已关闭）**：第 44 批已删除宿主 `web-goals-read.ts`、`goal-callers.ts` 及全部宿主直读 Goals 表的私路；Goals 现为普通项目插件，成果链接标题、页面、项目简介与收件箱均改走公开动作目录与插件自身声明，Goals 停用或被拒时其动作不进入目录，不再存在绕过拒绝的直读路径。
- **插件的单句语句不设时长与内存上限（S-59）**：插件自己的库的语句在宿主进程里同步执行，第 113 批 X-2a 起不再有专属子进程按时限、内存整个杀掉。两步之间的沉默由 `EXTENSION_HOST_SILENCE_MS` 截止，但宿主正在执行的一句语句本身不会被打断：一句跑不完的语句会卡住应用，强制退出重开、不再打开那个插件（用户 2026-12-03 定）。Node 自带的 SQLite 编译时关了内存统计（`DEFAULT_MEMSTATUS=0`），`hard_heap_limit` 不生效，单句的内存同样不设上限。
- **审查页没写会跑仓库配置的程序（S-53）**：提交和推送的「执行范围」写明会运行仓库的 hooks；合并、拉取、切分支、建分支并切换会跑 `post-checkout`、`post-merge` 一类 hooks 和检出时的过滤器，放弃合并检出时跑 smudge 过滤器，解决冲突跑这个文件的 clean 过滤器和 `post-index-change`，暂存写暂存区时也跑 `post-index-change`，这些审查页都没写。批准本身守住了（不批准什么也不跑），缺的是批准时看到的说明。补审查文案（连同英文）放在 Git 的审查改成插件动作的那一片做。
- **列出过滤器和真正执行之间的窗口（S-53）**：读状态及准备、刷新冲突的临时索引前，先列出仓库已配置的过滤器再逐个关掉。后两个步骤即使检查了其他索引条目，也不需要执行这些文件的内容过滤器。`tests/git-operations.test.ts` 的 QEA-162 用实际索引和无关条目验证。建写入者工作树和整合前先查文件用没用过滤器、内容转换，再去执行，这两步是两个 Git 进程：中间有进程改了 `.git/config`（或整合时改了目标工作区的 `.gitattributes`），新加的过滤器仍可能执行。执行服务 `services.vcs` 自己的两项检查（真实顶层、列出并关掉过滤器）在同一次动作里同一位置只做一次，每条运行起进程前现核本动作有没有写入、配置文件指纹（Git 读过的每个文件和会读的仓库、工作树、全局、系统配置位置，加上会挪走共用配置的 `<gitdir>/commondir`，链接与目标都核）有没有变，变了就重做，配置里有 include 的每条都重做；Git 读过、但列配置之前不知道位置的文件（include 的目标）出现在列表里，或本机 Git 答不出系统与全局配置的位置（早于 2.42，`git var` 失败），就不复用、每条都重做。剩下的窗口：现核与起进程之间（一次 `lstat`/`stat` 到起进程）；现核发现变了而重做的那一次，与原来一样是从检查到起进程（中间等 `beforeEffect`）。以上前提都是有进程能在同一时刻写本机的 Git 配置、仓库的 `.git/` 或工作区。
- **GitHub 的 secret scanning 与 push protection 在这个公开仓库上是关的**：要在仓库设置里开，属于用户的操作（`spec.md` §7）。

C-09 and C-11. Verify execution revocation and project isolation in `tests/task-execution-permissions.test.ts`, `tests/authorization-settings.e2e.test.ts`, `tests/plugin-supersedes.e2e.test.ts` (real macOS package installation and retained grants), `apps/sync-worker/authority-races.test.mjs` and `apps/sync-worker/space-boundary.test.mjs`. Personal project selections are Home-local. The authenticated account and current Home determine the scope, including when a client supplies only a query or body space identifier.

The resident Team Home checks effective tenant policy before user-initiated project lifecycle and plugin membership writes. Status is bound to the current Home lease. Missing grants, unavailable policy, and a retired lease refuse the write. See `tests/team-catalog-access.test.ts` and `apps/sync-worker/team-sync-contract.mjs` for fail-closed and effective-grant checks.

Team project Home assistant drafts belong to the current team's device-local draft store. The protected route resolves the project from the request's trusted project context and checks the Workbench session and account immediately before storage access. Only the same member's personal Shelf receives drafts during team eviction. `tests/team-composer-revocation.e2e.test.ts` checks that another project cannot read the draft and a late write is refused.

A protected settings start binds its human intent to the one-use authorization state in this Home. Successful MCP and OAuth activation records only the exact Home connection, never any tool or directory. A callback alone confers no access. Check explicit connection denial before use and at dispatch, invalidate in-flight requests on revoke, and require an explicit settings action to re-enable. Shared refresh credential write-back remains independent of business access.
