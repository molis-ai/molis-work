# 安全不变量：每一条的代码位置和拒绝它的测试

本机的安全边界写成一张表：每条不变量写清**被拒绝的是什么**、**守住它的代码在哪**、**断言拒绝本身的测试是哪几个**。设计来源：[specs/archive/repository-anti-corruption](../../specs/archive/repository-anti-corruption/spec.md) §6（初稿）与 §4.18（W2-19）。

- 一条不变量的测试必须断言**拒绝**（状态码、错误码、没有被写的记录），不能只证明正常路径能走通。
- 表由门禁看住：`pnpm health:check` 的 `security invariants` 规则（`scripts/gates/security-invariants.mjs`）检查每一行严格保持五列（防止未转义 `|` 静默错列）、点名的测试文件存在、每一个「标题片段」（一个文件后面可以连写几个，一个都不漏）确在文件里、「CI 里跑」一列的文件确实被 CI 跑到（`test:security`、`test:security:macos`、`test:contracts`、`ci.yml`，或 Verify 产品子集里列着、不在隔离表里的用例；子集清单本身有错时一条都不算），且标有 `@requires-platform darwin` 或带 darwin-only `skip` 的用例若列在「CI 里跑」一列，必须真正由 `.github/workflows/ci.yml` 中的 `macos-latest` 作业（`security-invariants-macos`）运行，不允许 Linux-only 作业下 0 执行报绿；桌面壳的 Rust 用例写成 `apps/desktop/…/文件.rs`「#[test] 函数名」，函数名必须是那个文件里一个 `#[test]` 函数的名字，列在「CI 里跑」一列时还要求 CI 有一个拦合并的作业跑 `node scripts/gates/native-checks.mjs rust`（它跑 `cargo test`；用户 2026-12-06 定，不再需要另挂一条查 Rust 源码的 TS 用例）；每个 `tests/security-invariants-*.test.ts` 与 `*.e2e.test.ts` 都被某一行点名；「代码位置」一列反引号里的每个 `.ts` 路径都是从仓库根写起的已跟踪文件（可带行号，行号不查），简称、越出根或别处同名文件都报记录与行。上游来源写成指向具体提交的 Markdown 链接，已删的文件用文字说明，不写成代码路径。改了测试名或搬了文件就改对应独立记录。
- CI 里跑的集合是四处：根 `package.json` 的 `test:security`（Linux `security-invariants` 作业）、`test:security:macos`（macOS `security-invariants-macos` 作业，覆盖 `@requires-platform darwin` 及含 darwin-only 用例的安全不变量文件）、`test:contracts` 里已有的几条（动作网关、`beforeEffect`、MCP 授权），以及 `ci.yml` 其它作业/步骤单独跑的几条（例如 `checks` 作业的「Build product contracts hold」步骤跑 `tests/secret-scan.test.ts`）；门禁按这四处核对「CI 里跑」一列。尚未纳入 CI 的整机或浏览器用例列在「只在本机跑」一列。
- **这一步挡合并**（决定 #14）。PR 与合并队列的 Linux 作业按 `security_mode` 执行：`some` 跑选中的文件，`none` 跳过，`whole` 或选择失败跑整套。按用户 2026-12-06 裁定，macOS 安全作业在 PR 和合并队列跳过。需要验证的 push、每晚及手动运行均跑完整的 Linux 和 macOS 清单。`Verify` 核对各作业的结果与允许跳过的条件，失败或取消均不放行。可信已验 push 复用队列结果。
- **决定 88 D15**：`S-*.md` 全文（含两个测试列与散文说明）点名的测试文件、`package.json` `test:security` 列出的文件，以及文件名匹配 `security-invariants-*` 或 `*-security.test.*` 的测试，只要 CI 排到就只跑一次，首次失败即计失败。此规则适用于安全作业、产品子集及全套测试。
- Computer Use 已在 main：助理电脑 socket 在 S-04，桌面动作的拒绝在 S-25。

### 个人助理运行与任务板

[工作流订阅](security-invariants/S-assistant-stream.md)仅对原账号的本人工作台开放。与[插件自己的运行流](security-invariants/S-plugin-run-stream.md)分别校验界面入口，复用同一份运行与任务事实。

### C-04　资料抓取的发起者

本人在可信工作台粘贴的确切网址，只授权本次请求中当前安装的直接本人动作。宿主在动作队列中保留此次登记，请求结束即清除。插件自调（含 `parent_action`）、AI 调用、伪造的正文或插件请求头都不能取得这项授权。每一跳检查全部解析结果并固定连接目标。内网域名可以解析到 RFC 1918 或普通 IPv6 ULA。要读取回环，网址主机必须是 `localhost`、`127.0.0.1` 或 `[::1]`，且全部结果均为回环。其他主机出现任一回环结果、公网网页跳往回环或内网、链路本地、已知云元数据地址（含 Google Cloud 的 `fd20:ce::254`）或工作负载凭据地址、宿主自身回环端口均拒绝。只有同一内网来源的跳转可以沿用本次授权。模型、MCP、OAuth 及 S-44 的单独本机页服务各守自己的边界。拒绝本身与上游状态见 `tests/security-invariants-plugin-local-page.test.ts`、`tests/jelly-source-providers.test.ts`。

### C-05　插件包内 SVG 图标与服务标识

所有插件共用 [SVG 清洗器](../../packages/plugin-sdk/src/ui/svg-sanitize.ts)，清洗结果仅作为独立的 `<img>` 展示。除几何图形外，允许 `defs`、`linearGradient`、`radialGradient` 和 `stop`。只有 `fill`、`stroke` 的 `url(#id)` 和渐变的 `href="#id"` 可以引用清洗后同一文件中唯一的渐变。缺失的目标、外部或 data 引用、脚本、事件、样式、嵌入文档与动画均不进入结果。拒绝重复渐变 ID 和没有可展示几何图形的图标。[回归测试](../../tests/manifest-extensions.test.ts)覆盖引用与二次清洗。跨插件 HTML 的 [S-content-html](security-invariants/S-content-html.md) 仍拒绝 SVG 资源引用。

### C-08　批准文件修改前可查阅完整改动

审批卡提供原提案的完整差异。较长的差异可在同一张卡片上逐页查看。无法生成完整改动时，卡片说明原因，宿主拒绝批准。[S-review-decision-provenance](security-invariants/S-review-decision-provenance.md)

## 1. 独立记录

[无需账号的来源](security-invariants/S-97.md) 与 [仓库快照](security-invariants/S-source-repository.md) 共用服务登记和调用授权。SDK 核对声明、字段与提供方实现（S-15、S-60、S-105），账号绑定、凭据与源站核对仍按 S-57、S-69、S-71、S-95、S-104 执行。HTTPS 读取遵守 C-04 与 S-10。仓库读取由 Host 固定程序和参数，凭据留在本机，插件无命令入口（C-03、C-06、S-11、S-53、S-git-plugin-command-scope）。两端都要在等待后复核（C-09、C-11）。配置、绑定、计划和游标留在本机，外部材料按不可信内容处理，证据正文在 Home 加密并按持有回收（S-12、S-13、S-98、S-131、S-133）。

子任务重启接续的授权边界见 [S-subtask-resume-original-directory](security-invariants/S-subtask-resume-original-directory.md)；受保护安全门控提示词防覆盖及未登记提示词拒绝边界见 [S-protected-prompt-override](security-invariants/S-protected-prompt-override.md)。统一工作分区的保留分区与分区隔离见 [S-personal-partition-reserved](security-invariants/S-personal-partition-reserved.md)、[S-partition-isolation](security-invariants/S-partition-isolation.md)（含同一分区各实例之间的事件与端口只在本分区内互通，`PluginEventBus.offer` 拒收别分区和不在本日志的记录），跨分区读与提醒不叫醒不相干的分区见 [S-partition-wake-scope](security-invariants/S-partition-wake-scope.md)，随本人设置不出本机见 [S-person-settings-private](security-invariants/S-person-settings-private.md)，分区的插件启用选择单独同步、只认本人的选择见 [S-sync-enablement-own-choice](security-invariants/S-sync-enablement-own-choice.md)，同步发往云端的内容里没有登录令牌与本机路径（门禁 G5）见 [S-sync-outbound-no-secrets](security-invariants/S-sync-outbound-no-secrets.md)。外部工具（MCP）碰个人空间要本人在自己页面上确认、且只按会话绑定，见 [S-mcp-personal-binding](security-invariants/S-mcp-personal-binding.md)。授了联网权限的插件只经宿主转发口联网，转发口拒掉云元数据、内网和回环（含解析结果与重绑定），见 [S-plugin-network-forwarder](security-invariants/S-plugin-network-forwarder.md)。非本人调用方（外部工具、内置 Agent、工作流）在「执行前先问」接上前到不了删除类与对外发送动作，见 [S-irreversible-callers](security-invariants/S-irreversible-callers.md)。平台身份（项目级平台动作的名称）从宿主启动起就是平台的，插件不能在平台懒登记前抢注，见 [S-platform-identities](security-invariants/S-platform-identities.md)。

Manifest 顶层及安全块（`databases`、`owner_files`、`permissions`、`local_access`）遇未知键 fail-closed 硬拒；演进块（`agent`、`sync`、`refresh`、动作输入）运行期忽略未知键并经 `manifestAdvisories` 在开发与打包期提示。[S-105](security-invariants/S-105.md)

服务登记在 Home，使用账号要有本人对该使用方的同意，凭据只发往本人确认的地址。卸载取消在途授权，已连接账号仍可用。[S-104](security-invariants/S-104.md)

外部 MCP 客户端的连接凭据是 Home 密钥库里的密封条目，Home 里没有凭据明文文件；安装失败回滚与 Home 快照恢复都让凭据与安装记录回到同一时刻（`C-02`，第 129 批 129-3）。[S-mcp-client-credentials](security-invariants/S-mcp-client-credentials.md)

桌面起本机服务时先清空环境，只放回 `runtime_env.rs` 里 `ALLOWED` 这一份白名单。App 启动时带着的密钥和加载代码的变量不会传给服务（C-06）。[S-desktop-host-environment](security-invariants/S-desktop-host-environment.md)

固定版本、正文与发布（第 111 批）：插件自存的固定版本只经平台写，插件自己的 SQL 碰不到 `molis_fixed_versions`，见 [S-fixed-versions](security-invariants/S-fixed-versions.md)；Home 存放处的正文按资产 UUID 只写一次，读取先经统一权限服务（C-11），见 [S-asset-bytes](security-invariants/S-asset-bytes.md)；项目能读个人空间的哪一版只以个人空间的去向记录为准，随项目同步来的引用不产生授权，见 [S-publishing](security-invariants/S-publishing.md)。

每条不变量独立放在 [security-invariants/](security-invariants/)。旧 ID 保留；新增使用 `S-<语义名称>.md`，例如 `S-plugin-route-origin.md`，不再争用连续编号。文件里保留一行五列记录；修改只触及该不变量的文件。跨边界同一事实仍须共同评审，不能通过拆文件放宽断言。

查阅完整表：运行 `node scripts/gates/security-invariants.mjs --report`（直接读这些记录，不提交第二份总表）。




### 刷新总线和插件页面

C-01 and C-10 require loopback, same-origin access and the Home credential for `/api/events`. Plugin pages receive 403. The Host checks bounded subject lists once at publication through the publishing installation’s own read action. Only verified IDs enter the stream and replay history. If any ID cannot be verified, the Host also signals the affected topics within that installation and partition, omitting `subjects`. This whole-topic hint is the sole notice when all reads fail, the reader is absent, the list is empty or the metadata exceeds its budget. Before every live or replay write, the Host synchronously checks the receiving session, account, source activation and partition access. A late aggregate result also requires its original session and requesting partition. These checks enforce C-09 and C-11 while independent frames continue during a slow read.

D-13 binds forwarded topics to the granted view, installation and partition. Embedded sources require the actual selected mount. The shell rechecks the page grant before and after reading its document. A restart UUID mismatch or an expired replay cursor returns a content-free reset. The owner tests are `tests/attention-route.test.ts`, `tests/security-invariants-plugin-pages.test.ts`, `tests/plugin-ui-invalidate.test.ts` and `tests/plugin-frame-browser-diagnostics.test.ts`.

### S-15 插件权限

详细规则、调用者、权限交集、内置信任与代码包说明随该边界的独立记录维护：[S-15](security-invariants/S-15.md)。

<a id="调用者"></a>
<a id="权限交集"></a>
<a id="内置与信任"></a>
<a id="代码包"></a>
<a id="s-15-代码位置"></a>

S-15 原章节入口：[调用者](security-invariants/S-15.md#调用者)、[权限交集](security-invariants/S-15.md#权限交集)、[随宿主发布的代码](security-invariants/S-15.md#随宿主发布的代码)、[代码包](security-invariants/S-15.md#代码包)、[代码位置](security-invariants/S-15.md#s-15-代码位置)。

### 内容包检查与安装

包结构、预览的有效期和本人确认安装见 [S-84](security-invariants/S-84.md)；声明 `supersedes` 的新 UUID 插件读取同分区前代只读数据与可选权限求交继承见 [S-predecessor-read](security-invariants/S-predecessor-read.md)。本机账号环境切换与测试打包隔离（ENV-12/13）见 [S-account-environment-isolation](security-invariants/S-account-environment-isolation.md)。

### 并发请求去重与引用计数取消（C-09 / C-11）

多调用方复用同一在途 Promise（in-flight dedupe / coalescing）前，必须先同步完成当前调用方的权限、范围、撤权与 `AbortSignal` 核验；采用引用计数控制共享取消（仅当所有等待者均取消时才中止底层操作），绝不让单方取消杀伤同伴或把有权限者的结果泄漏给无权或已取消的调用方，见 [S-inflight-dedupe](security-invariants/S-inflight-dedupe.md)。

Team project creation and renaming use the current Billing entitlement from the selected Team Home's authenticated status. Creation checks it before staging files, including when an external work context provisions a project. A read-only entitlement returns `TEAM_SYNC_READ_ONLY` without changing the catalog. The session and selected team still have to be current when the catalog commits. `tests/space-surface-account-race.test.ts` covers expiry and renewal while the surface still holds its earlier status.

### C-09 取消 / 撤权 / 停用零业务写入的精确四条封闭例外

取消、撤权或停用后零业务写入（`C-09`），全仓仅限以下四条用户裁定的封闭例外，严禁私增第五条：

1. [S-35](security-invariants/S-35.md)：跨分区移动被拒后，平台将对象移回原处（仅恢复调用前状态）。
2. [S-95](security-invariants/S-95.md)：OAuth 共用刷新的凭据写回。
3. [S-18](security-invariants/S-18.md)：一轮起步被拒后，任务板仅将该次起步自己开出的那一格尝试改回「未开始、被拒」状态与原因码（仅认当次尝试、每种变化只写一次、不含任何工作内容）。
4. [S-subtask-stop-record](security-invariants/S-subtask-stop-record.md)：本人点「停止」结束的一轮，仍在委派它的工作上记下这一步「被停止了」（只记状态，不含任何工作内容），委派方下一轮据此得知；撤权或插件停用仍一笔不写（用户 2026-12-09 裁定）。

### 模型端点修改、备选密钥同源复用与生图端点防扩权（C-02 / C-08）

- 仅当本人在设置页亲手修改某条独占模型配置的地址时，该配置原密钥随之改绑新地址；若密钥被多处共用则拒改，AI 与插件禁止改地址，换用他处旧连接视为换号拒用。
- 运行时切换备选模型且无自有密钥时，仅在与起跑端点严格同源（协议 + 主机 + 端口）的情况下才沿用起跑密钥，跨源绝不带（`C-02`）。
- 非本人调用方（外部/内置插件、Agent）严禁创建新的付费图像生成端点，只能绑定或使用本人已在可信设置/连接卡中配置好的端点。

### 进程环境净化分级与凭据文件边界（C-03 / C-06）

- `~/.ssh`、真私钥（非 `.pub`）、`id_ecdsa`/`id_dsa`、真实 `.env`（非 `.env.example`）、`.netrc`、`.git-credentials` 为 AI、插件与 MCP 的禁读地板（关联项目工作区读、窗口读、列目录、出处核验与项目内引用均以解析后的真实路径作为 `resourcePath` 经 UPS 核验，详见 [S-workspace-credential-read](security-invariants/S-workspace-credential-read.md)）；本人直接操作允许读取（仍严格守路径穿越与符号链接边界）。
- 用户交互终端原样继承本人登录环境（含 6 个 `NPM_CONFIG_*`/`PNPM_CONFIG_NPM_PATH` 与 `GIT_CONFIG_GLOBAL`/`SYSTEM` 的继承值），严禁 AI 或插件覆写这些变量。
- MCP 与插件子进程配置环境变量按族禁设动态加载、脚本注入与主目录/配置目录重定向类变量（`LD_*`/`DYLD_*`/`NODE_OPTIONS`/`RUBYOPT`/`PERL5OPT` 及 `HOME`/`XDG_*` 等，详见 [S-36](security-invariants/S-36.md) 与 [S-53](security-invariants/S-53.md)）。
- **沙箱命令读写范围与非 `PATH` 包缓存边界（C-06，[决定 99 ⑧](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-99)）**：受沙箱约束的命令全盘可读可执行（含主目录），但硬拦凭据禁区（含云 CLI `~/.aws`/gcloud/azure、GPG、Vault、Terraform 及 Git / Cargo 凭据；macOS 全盘按规则拒读，Linux 按路径遮蔽固定凭据位置并在工作区、临时目录与可写缓存内遮蔽按文件名识别的敏感文件）；写入严格限定于工作区、每条命令独立且用完即删的 `TMPDIR` 与已存在的声明包缓存（`horizontal/agent-host/src/adapters/command-caches.ts` 的 `commandCaches`），拒绝主目录及其上级、宿主 `storageRoot`、`hitsHardSensitive` 受保护路径、`.git` / `node_modules`，且**凡与 `PATH` 重叠、包含或位于其下的目录一律禁止可写**（防止沙箱命令植入本人在沙箱外执行的可执行文件；回归用例 `tests/sandbox-command-caches.test.ts`）。

## 2. 怎么跑

```bash
pnpm test:security   # CI 里的这一步：各记录“CI 里跑”一列的集合
node scripts/run-tests.mjs tests/security-invariants-local-entry.test.ts   # 单个文件
```

测试里的写法：

- 新测试只经包的公开入口和 `apps/desktop/launchers/web/server.ts` 起真实的 Web 宿主（新文件不引用包内部；评审时核对）；需要内部函数的断言，加进已经引用那个内部的旧测试里。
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
- 桌面壳在 Rust 中判断回环地址（`apps/desktop/adapters/tauri/src/main.rs`、`context_directories.rs`）。TypeScript 调用 `contracts/platform/loopback`；单独部署的 OAuth Worker 通过 `apps/local-host/cloudflare/wrangler.jsonc` 从同一份源码打包。`tests/connector-oauth-broker.test.ts` 验证回调接受与拒绝的主机地址。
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
