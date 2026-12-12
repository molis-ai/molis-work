# 本地应用装配中心

`@molis-ai/molis-work-app-local-host` 是 Molis Work 本机唯一的组合根（Composition Root），负责将数据库、业务 Modules、横向服务、插件、动作目录、安装器以及 Web / MCP 网关装配成同一个本地优先产品（当前装配 60 个内部工作区依赖，详见 [package.json](package.json)）。CLI、MCP、Workbench 与桌面壳执行真实业务操作时，均经这里取得已装配的能力。

## 核心职责与架构边界

### 1. 单一 Home 执行进程与存储基线（`C-11` / `C-12`）

- **唯一执行进程**：一个 Home 同一时间只有一个常驻执行进程，在打开业务库、插件与后台服务前经 [src/home-storage-lifetime.ts](src/home-storage-lifetime.ts)（`acquireHomeOwner`）获取 `agent-runtime/.molis-runtime-owner.db` 排他写锁。其他入口（CLI、stdio MCP）经 `LocalActionGatewayClient` 转发到常驻宿主；连接丢失、离线或结果未知时绝不回退本地直开库，也不自动重发。
- **Clean v1 幂等基线**：业务库全部采用 `WAL + synchronous=NORMAL` 与幂等 `CREATE TABLE IF NOT EXISTS` 开库，开发前阶段零迁移、零读时兼容、不设运行时 `user_version` 错版拒开或休眠升级链。
- **统一存储布局**：
  - Home 级数据统一落在 `home/home.db`（登记于 [src/home-stores.ts](src/home-stores.ts) 的 `HOME_BLOCKS`：`home`、`observation`、`search`、`sync`；含统一权限表 `permission_grants` 与插件安装表 `HOME_PLUGIN_RUNTIME_HOME_TABLES`），不再拆分为多份零散 Home 独立库。
  - 有状态插件统一声明 `databases.partition`，按 `(plugin_uuid, partition)` 惰性打开独立 WAL 分区库 `<partition>/libraries/<plugin_uuid>.db`（插件私有 KV `plugin_private_values` 与首页总览投影 `molis_overview_rows` 同库落盘，不再有 `databases.home` 或 `databases.project`）。
  - 个人空间分区目录统一为 `projects/personal/`；外部代码包支持装入个人空间（安装确认单显式提示「会在你所有项目里运行」）。
  - 插件私有文件目录严格隔离在 `<root>/plugin-files/<plugin_uuid>/`（`owner_files`），与 `libraries/<plugin_uuid>.db` 互不相交；`0600/0700` 权限，读写均以 `O_NOFOLLOW` / `fstat` 防链接逃逸（`C-03`）。
  - 每个 Home 数据路径只由其主人通过 `homeStores()` 登记一次；项目删除经 `ProjectDeletionService` 与 `ProjectDeletedHooks` 按回执逐主人清理。

### 2. 统一插件宿主与安全隔离（`C-02` / `C-09` / `C-10`）

- **按 `local_access` 分档的 `ExtensionHost`（macOS + Linux，A9 追认）**：内置插件、创作台插件与外装代码包共用同一 `PartitionPluginHost`（[src/partition-plugin-host.ts](src/partition-plugin-host.ts)）与按 `local_access` 权限档位隔离的 `ExtensionHost` 扩展进程（至多 4 进程，[src/extension-host/launch.ts](src/extension-host/launch.ts)），全员统一 `execution: "sandbox"` 与按需懒加载 `srcdoc` iframe（仅测试夹具进程内运行）。
- **唯一 UUID 身份与零运行期签名**：插件以唯一 `plugin_uuid` 与包摘要识别，无插件版本号、无运行期/安装期签名校验、无原地升级/回滚引擎；升级视作安装新 UUID 插件（可选 `supersedes` 只读前代数据迁移）。
- **动作提供方与零插件私路**：所有插件的动作提供方编号均为裸 `plugin_id`（`resolveActionProviderId`）；宿主与平台代码禁止硬编码具体插件名、私有注册钩子或绕路执行。

### 3. 统一权限服务与跨空间规则（`C-01`–`C-12`）

- **唯一权限主人**：[src/permission-host.ts](src/permission-host.ts) 挂在 `MolisWorkLocalHost.permissions`，底层持久化于 `home/home.db` 的 `permission_grants`，为全仓唯一的 `UnifiedPermissionService` 实例（绝不暴露给插件，严禁私建平行 `*-authority.ts` 持久化表）。
- **默认长期有效与行为即授权**：除用户显式选「仅本次」或主动撤销（即时触发 `onRevoked` 并零后续业务写入，`C-09`）外，授权默认长期有效；**停用与卸载仅撤下运行期注册，绝不清理 `UnifiedPermissionService` 的长期授权**，同 UUID 重装平滑续用。
- **同域跨能力默认放行与 A2 例外**：同一已启用分区内，插件/工具/技能/MCP 之间的常规读与普通写默认放行（`scope_default`）；**例外（A2 `U-01`）**：同分区其他插件读取外部私密账号的 Feed 条目时，必须显式声明 Feed 读取权限，不走 `scope_default`。
- **目录两层轻模型**：[src/directory-access.ts](src/directory-access.ts) 将项目目录「只读 / 可读写」开关存于项目分区的 `dir:write:<workspace_id>`；操作系统已授权目录默认可读，只读目录拒写且不启进程（`C-03`）。
- **个人空间跨空间特例**：普通项目空间默认互相隔离；仅个人空间可在空间配置中显式勾选允许访问的项目空间，落入统一权限服务并支持即时撤销。

### 4. Web 会话、内部网关与 MCP（`C-01` / `C-02` / `C-11`）

- **8 小时滑动页面会话**：[src/web-sessions.ts](src/web-sessions.ts) 签发绑定精确 Origin 与空间修订的 HttpOnly 传输会话；合法请求放行后到期顺延至 `now + 8h`（拒绝请求不顺延），无硬总时长上限，活跃 SSE / 终端 / AI 任务均算在用；退出、切号或撤权立即失效并中止在途调用。每个会话及本机控制凭据作用域至多持有 256 项插件页面与文案授权。账号令牌自然过期时保留本机空间可用（仅暂停云同步/团队在线/账号管理），主动收回才退出空间并完整保留本机数据。
- **单一内部网关**：[src/action-gateway.ts](src/action-gateway.ts)、[src/action-gateway-http.ts](src/action-gateway-http.ts) 与 [src/resident-host-request.ts](src/resident-host-request.ts) 承载 `/api/internal/action-service`，仅接受数字回环 HTTP（`127.0.0.1`），拒绝重定向，强制控制令牌、Origin/CSRF 与 `x-molis-work-operation` 一致性校验，并按 `selectAvailableHostPort` 绑定 `4173`（冲突顺延 `4174–4199` 并写 `run/endpoint.json`）。
- **对外 MCP 与 `workspace_default`**：[src/mcp-server.ts](src/mcp-server.ts) 合成平台连接/管理入口与已授权动作目录，支持 `binding_scope: "workspace_default"`（目录默认绑定与自动解析）。生产 stdio MCP 经内部网关转发到常驻宿主，工具参数不得覆盖可信身份。
- **MCP 出站连接池与进程组收尾**：`src/connectors/mcp-transport.ts` 按 `(Home, 连接, 项目, 主体, 转办插件, 指纹)` 隔离连接池（`C-02`/`C-11`），POSIX 上以独立进程组启动 stdio 子进程并在关闭或撤权时整组结束（`C-09`），单条 HTTP MCP 消息硬限 16 MiB（`L5` 防 OOM）。

### 5. 模型设置、刷新总线与 Home 备份

- **模型设置与密钥边界（`C-02` / A2 `U-03`）**：[src/model-provider-setup.ts](src/model-provider-setup.ts) 管理模型供应商配置与连通探测（`probeModel`）。仅当本人在设置页亲手改某条独占模型配置的地址时，原密钥随地址迁移（共享密钥拒绝迁移）；运行时切换备选模型仅严格同源才沿用起跑密钥；**AI 与非人类插件严禁修改模型地址或新建付费生图端点（A2 `U-03`）**。本机模型（Ollama / LM Studio）支持无密钥模式（`auth_mode: "none"`）。
- **单一复用 SSE 刷新总线**：`GET /api/events` 推送 `platform`（`appearance`、`sync`、`connections`）与分区精准作用域 `invalidate(target)` 帧；每次直播与回放均复核会话、账号、分区与激活状态；`search` 主题在变更提交时同步通知搜索索引刷新。首页「后台任务」「定时运行」只读各分区 `molis_overview_rows`，不唤醒休眠分区。
- **协作项目活性**：通过页面授权的实时房间在握手和连接期间保持项目运行。页面或项目关闭时立即取消房间。连接结束后从当时开始计算既有空闲期限，留出自动重连时间。
- 实时房间收到明确的成员或席位撤销后停止收发，并立即请当前账号的团队作用域复查权限。复查确认撤权才启动已有的团队副本退役和草稿恢复。
- **Home 热备份与离线恢复**：[src/home-backup.ts](src/home-backup.ts) 提供在线快照（`home.snapshot`）与离线恢复（`molis-work home restore`，要求单 Home 写锁并校验 `home_directory`、`space_id`、无链接路径与哈希，仅支持 `home {snapshot,restore,originals}`）；恢复即换回快照，被换下文件保留在 `<Home>/restore-originals-<op>/` 由 `home originals --remove` 清理。
- **中央账号装配**：`src/account-host.ts`、`src/account-auth-http.ts`、`src/account-callback-http.ts` 装配 `horizontal/account`（契约以 Auth 上游为准），详见 [中央账号服务](../../docs/horizontal/account.md)。
- The installation opens a team Home only after Work confirms the signed-in member's seat. The Home path includes both the member's personal-space ID and the tenant space ID. Leaving the Home retires its page proofs, network sessions, and storage connections. A confirmed membership or seat revocation fences the replica before retirement and recovers saved drafts to the same member's personal Shelf before removal.

### 公共材料提取

[src/material-extraction.ts](src/material-extraction.ts) 实现 `contracts/services/materials`，在有界 worker 中执行 UTF-8 / HTML / PDF / DOCX / ZIP 文本提取，原生 PDF/OCR 归 `native/materials`；取消或超时立即终止 worker 并清理临时文件。[src/material-web.ts](src/material-web.ts) 负责显式网页抓取与公网材料读取，逐跳钉住 IP、严格拦截内网与云元数据（`C-04`），遵守系统 HTTP(S) 代理与 `NO_PROXY`（详见 [Network access](../../docs/platform/NETWORK.en.md)）。公共网页搜索统一经平台默认 `WebSearchDriver` 与 `anysearch-transport.ts` 唯一出站通道。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/project-host.ts](src/project-host.ts) | 项目运行实例装配 |
| [src/shelf-part.ts](src/shelf-part.ts) | 平台部件置物架（`ShelfPart`）的固定身份挂载与关闭 |
| [src/host-surfaces.ts](src/host-surfaces.ts) | 平台框架界面装配（插件创作台） |
| [src/system-agent-service.ts](src/system-agent-service.ts) | Host 拥有的 Agent/Git 装配 |
| [src/local-host.ts](src/local-host.ts) | Host Client 与调用生命周期 |
| [src/project-capabilities.ts](src/project-capabilities.ts) | 项目能力绑定与队列接入 |
| [src/web-server.ts](src/web-server.ts) | Web 请求与 Home 装配 |
| [src/space-sync-http.ts](src/space-sync-http.ts) | 账号空间同步与本机/云端历史 HTTP 入口 |
| [src/mcp-server.ts](src/mcp-server.ts) | 对外 MCP 装配与动作/上下文转发 |
| [src/home-side.ts](src/home-side.ts) | 宿主与 Home 登记及运行期绑定 |
| [src/permission-host.ts](src/permission-host.ts) | 唯一 `UnifiedPermissionService` 实例（`home/home.db`） |
| [src/directory-access.ts](src/directory-access.ts) | 项目目录「只读 / 可读写」开关读写 |
| [src/partition-plugin-host.ts](src/partition-plugin-host.ts) | 按分区运行的插件宿主与独立 WAL 分区库打开 |
| [src/extension-host/launch.ts](src/extension-host/launch.ts) | 单扩展进程启动与隔离（macOS + Linux） |
| [src/action-gateway.ts](src/action-gateway.ts)、[src/action-gateway-http.ts](src/action-gateway-http.ts) | 唯一内部网关 `/api/internal/action-service` |
| [src/web-sessions.ts](src/web-sessions.ts) | 8 小时滑动页面会话与 CSRF / 页面配额守卫 |
| [src/home-backup.ts](src/home-backup.ts) | Home 在线快照与离线恢复 |
| [src/project-deletion-service.ts](src/project-deletion-service.ts) | 项目删除回执与各数据主人清理协调 |
| [src/model-provider-setup.ts](src/model-provider-setup.ts) | 模型供应商保存、连通探测与独占密钥同源规则 |

可对照现有调用方 [apps/desktop/src/web-host.ts](../desktop/src/web-host.ts) 阅读装配方式。

## 本地开发

在仓库根目录执行（Node.js 24+ 与 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-app-local-host typecheck
pnpm --filter @molis-ai/molis-work-app-local-host build
```

A fresh desktop Home may contain a single regular empty `run/desktop.lock` and an optional Unix activation socket before installation. The installer, preflight and locked initializer use the same narrow check. Existing business data without its ledger still fails the preflight. The local workbench uses its own page session until the person signs in. Returning to the device retires the account session and its cached data first.

## 开发要求

- 负责：本机唯一的组合根：数据库、Module、横向服务、插件、动作目录、安装器，以及 Web 与 MCP 网关。
- 不负责：第二个业务协调者，或面向用户的外壳。
- 公开入口：`@molis-ai/molis-work-app-local-host`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/app-host`。
- 依赖：组合根：按 `package.json` 装配已登记的包，只做装配与 IO，不写业务规则。方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 单一执行进程与单 Home 写锁（`C-12`）：初始化业务库、插件与后台前必须先经 `acquireHomeOwner` 取得 `agent-runtime/.molis-runtime-owner.db` 排他锁；其他进程转发至常驻宿主，失败或结果未知不回退直开库、不自动重放。
  - Clean v1 存储与分区隔离（`C-11`）：Home 级表统一落 `home/home.db`（`HOME_BLOCKS`），有状态插件统一按 `(plugin_uuid, partition)` 落 `<partition>/libraries/<plugin_uuid>.db`（个人空间位于 `projects/personal/`），幂等建表、无版本拒开；插件私有文件严格隔离在 `plugin-files/<plugin_uuid>/` 且拒绝链接逃逸（`C-03`）。
  - 唯一权限服务与 `C-09` 零后续写入：`MolisWorkLocalHost.permissions` 是唯一 `UnifiedPermissionService`；授权默认长期有效，停用/卸载仅撤运行时注册并触发 `onRevoked`、绝不清除长期授权；取消/撤权/停用后零业务写入（仅限 `SECURITY-INVARIANTS.md` 登记的三条封闭例外 `S-35`/`S-95`/`S-18`）；同分区跨能力默认放行，但外部私密账号 Feed 条目须显式声明 Feed 读取权限（A2 `U-01`）。
  - 统一插件与零特例：内置、创作台与外装代码包走同一 `ExtensionHost` 分档隔离体系（macOS + Linux，至多 4 进程，A9）、同一 `srcdoc` 框与同一裸 `plugin_id` 动作目录，无运行期签名与插件版本号；平台代码禁硬编码插件名或私有注册钩子；开发者模式仅由 `MOLIS_WORK_DEVELOPER_MODE=1` 启开组件板。
  - 密钥与模型边界（`C-02` / A2 `U-03`）：密钥留在 `SecretStore` 与原生钥匙串，不进页面、模型或日志；模型 URL 改绑密钥仅限本人在设置页修改独占配置，备选模型仅严格同源复用密钥，非人类插件严禁改地址或新建付费生图端点。
  - 网关与会话安全（`C-01` / `C-04`）：内部网关 `/api/internal/action-service` 仅接受数字回环 HTTP 且禁重定向；Web 会话 8 小时滑动续期并绑定 Origin、空间修订与 256 页面配额；公网抓取逐跳钉 IP 拦截内网与云元数据；对外 MCP 支持 `workspace_default`，且工具输入不得伪造可信身份。
  - 动作与错误出口统一：平台 HTTP 出口经 SDK `actionErrorResponse` 按 `ActionError.kind` 映射状态码并附可查 `call_id`；插件调用经 `beforeEffect()` 复查实时授权与取消；回复语言取自受保护 `AgentStartAuthority.reply_language`，不读请求输入。
  - 单一刷新总线与无业务限额：状态变更通过 `GET /api/events` 精准作用域 `invalidate(target)` 推送，不硬编码轮询或全局重载；Home 备份恢复以快照为准（`home-backup.ts`，仅保留 `home {snapshot,restore,originals}`）；所有 `L5` 技术护栏仅守 16 项物理/DoS 底线（观察层仅留 64 MiB / 90 天滚动清理，无每日 20,000 条硬顶）。
- 改动后必跑：`node scripts/run-tests.mjs tests/local-host.test.ts tests/local-host-actions.test.ts tests/local-host-queue-scope.test.ts tests/action-before-effect.test.ts tests/action-gateway.test.ts tests/action-error-model.test.ts tests/security-invariants-home-storage-host.test.ts tests/security-invariants-home-backup.test.ts tests/security-invariants-partition-isolation.test.ts tests/security-invariants-web-sessions.test.ts tests/security-invariants-plugin-pages.test.ts tests/security-invariants-gateway.test.ts tests/security-invariants-plugin-project-database.test.ts tests/security-invariants-plugin-owner-files.test.ts tests/security-invariants-home-overview.test.ts tests/project-deletion-service.test.ts tests/project-deletion-owners.test.ts tests/model-first-setup-http.test.ts tests/connector-mcp.test.ts tests/anysearch-single-owner.test.ts tests/runtime-plugin-http-discovery.test.ts tests/verify-release-versions.test.ts`
- 账号与空间装配改动另跑：`node scripts/run-tests.mjs tests/account-client.test.ts tests/account-session.test.ts tests/security-invariants-account-host.test.ts tests/space-ownership.test.ts tests/personal-auth.test.ts`
- 相关手册：[docs/platform/LOCAL-HOST.md](../../docs/platform/LOCAL-HOST.md)、[docs/system/HOME-DATA.md](../../docs/system/HOME-DATA.md)、[docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)、[specs/action-architecture/spec.md](../../specs/action-architecture/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
