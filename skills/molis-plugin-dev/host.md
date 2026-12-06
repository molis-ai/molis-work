# 接到本仓库产品

本章供仓库维护者接线随产品构建的插件。仓库外的作者可直接使用应用 CLI、插件包和公开 SDK（零运行期签名与信任分级）。[安装版开发入口](authoring.md#安装版开发入口)


Manifest 写完不等于底栏插件切换里有入口：内置插件还要在自己包里写 `registration`（目录条目）和 Plugin Runtime 监督器条目（见「内置插件：经 Plugin Runtime 装配」）；外部插件看 [authoring.md](authoring.md)。构建期例外第 44B 批起已没有，不要新写短名 HTTP。


自动记忆形成的来源主人协议是 `memory.learning.enqueue/run/form@1`（定义经 contracts 的 services/memory 导出）。它仅面向 plugin，JSON 只传引用，不开放模型工具或 MCP。当前 Host executor 通过真实 session.context.services.actions.invoke 重新进入当前安装；不直调 handler，不自动 enable。owner 在尚未返回的嵌套 form 内提供 `assert_memory_sources_current` 同步收紧检查，Memory 选定实际来源并集后绑定。旧、新检查求交，Promise/thenable 拒绝；不把它放入 payload、后台作业或插件 callback view。原 beforeEffect、grant、issued 身份和最终 Storage/ledger 围栏仍全部成立。queued 重启用当前正常装配，running 未知结果不自动重放。

A plugin's memory namespace uses its verified plugin UUID. Managing the person's existing memories uses the person's actions and a separate `asset:edit:memory:<id>` check for each target.

## Refresh delivery

The trusted shell shares one authenticated `/api/events` stream across tabs. Frames and shell-rendered pages register `host.onRefresh` on their page port. The host checks each reader’s partition access on live delivery and replay. The page grant binds an invalidation to the sending installation, partition and page. The sender reads its own change immediately. Other pages of that installation receive matching topics. A captured embedded installation can send object references (`kind` and `id`) to its containing page within the same partition. A large subject list becomes a whole-topic invalidation. Other plugins coordinate through their declared event subscriptions and refresh triggers.

A successful command defaults to `["self"]`. Declare the `search` topic on writes that change your indexed rows or their revisions. A command can identify the changed object with `result_subject`. The shell checks that object before publishing its identity. A page keeps its `onRefresh` subscription after a failed read so that the next matching notice can retry. An explicit empty list suppresses the notification. Only the command directly invoked by the page carries its echo identifier. A committed sync change invalidates the affected installation and partition. Scheduled commands wait for the accepted receipt. A running plugin without views can call `services.ui.invalidate()` silently. Stopping a plugin or revoking its authority aborts in-flight refreshes and discards pending output.

## 内置插件：经 Plugin Runtime 装配

**所有插件逻辑完全一致、不干涉原则与跨能力默认放行（决定 70）**：官方内置、创作台生成（特化 Coding Agent ＋ Advanced Settings ＋ Isolated Test Sandbox）与外部安装插件共用同一套独立分区库（`WAL + synchronous=NORMAL` + 懒打开）、运行于同一单扩展进程（ExtensionHost，密钥/DB/权限全留在 `local-host` 守住 `C-02`）、采用同一按需懒加载 `srcdoc` iframe 渲染（无限分屏仅挂载当前可见 N 格，无官方同源 vs 第三方双轨），运行期与安装期**零插件签名与发布者信任分级**（仅展示层可带可选官方标签）、唯一 UUID 身份且**无插件版本号**（升级视作安装新插件、新 UUID；让新插件接手旧 UUID 数据的办法以后再做）。**平台不干涉插件的使用过程、行为、决定与表现**（不盲注全局 DOM/滚动条劫持脚本、不以审美/格式/`query` 纯洁性/微限额拒载或弃果）；**插件不替用户做判断**。同分区已启用插件调用其他已启用插件、工具、平台服务、技能或已连 MCP **默认以插件权限为准放行（`scope_default`）**，仅守 `C-01..C-12` 硬安全底线（彻底取消 `capabilities.consumes` 二次白名单、目标权限重复申报与 25+ 微权限税）。持久对象确有复杂流转状态时，可按需自愿在 Manifest 申报 `state_machines`（简单数据模型可省略，见[状态与转换](state-machine.md)）。`memory_scene` 支持热注册生效、免重启软件；停用插件即时生效加撤销提示；权限与跨时间授权全部收口至平台统一轻量权限服务层（UnifiedPermissionService，默认长期有效、卸载重装不清理、自然行为即授权、手动撤权 `C-09` 即刻停写）。

**平台-插件彻底解耦与统一 Manifest 能力协议（`S01..S22` · 2026-11-29 硬性要求）**：在全部 22 类多插件聚合与协作场景中，宿主与工作台只提供统一协议与基础设施原语（统一 `refresh` 动作与事件、单条复用 SSE、精准作用域 `invalidate(target)`、前端 `onRefresh`、游标分页 `{ cursor, page_size }`、二进制流式与 `BlobHandle` 旁路、按 `(plugin_uuid, partition_id, revision)` 预计算切片缓存及 Bucket C 与真物理/DoS 安全底线），**严禁**新增任何仅服务少数内置插件的编译期私有注册钩子（如 `pageClient`、`clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`default_enabled`、`surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`clientAssetSpecifiers`、`settingsClient`、`PLUGIN_OFFERS`、`INTEGRATION_DRIVERS`）、SSR 静态插件白名单、固定壳层业务轮询周期、业务条数/大小/长度/速率硬顶或静默截断；所有插件一律通过可序列化 Manifest 按需（Opt-In）适配并自主掌控刷新策略与业务限额，详见 [elements.md · 22 场景按需适配](elements.md#manifest-scenarios)。

新的内置插件只走统一的 Plugin Runtime 与单一分区插件宿主：由监督器在单扩展进程中启动，得到统一生命周期、崩溃恢复与独立分区存储。不在宿主里为插件写 HTTP 文件，也不往构建期名单加条目；构建期名单第 44B 批起为空，见下面「构建期 Native」一节（门禁 `tests/builtin-plugin-assembly-gate.test.ts`）。

典型目录：`plugins/native/<id>/src/{manifest,ui,client,styles,routes,index}.ts` 与 `locales/{zh,en,ja}.json`（由 `ui.locales` 声明，不再使用已删除的 `src/en.ts`）。私人库对照 Pages / 灵光；不要新建第二张业务 Module 表。

包：`@molis-ai/molis-work-plugin-<id>`。`pnpm-workspace` 已含 `plugins/**`。还要登记依赖，否则 workbench / local-host 解析不到。

### 统一分区与 Home 范围插件

**所有有状态插件统一走独立分区库与单扩展进程（决定 70）**：第 109 批起构建内已无普通 Home 级插件与双实例插件，全部有状态插件（含最后 6 个原留主库的内置插件、创作台与外部插件）一律在 Manifest 声明 `databases.partition` (fields: `version`, `schema`, `read_permission`, `write_permission`; there is no library name to pick and no `databases.home`. The platform names the file for the plugin's UUID alone, `<partition root>/libraries/<plugin_uuid>.db`, and opens it in `WAL + synchronous=NORMAL`, lazily, on a long-lived connection)，彻底淘汰 `databases.project`、内置并回 `molis-work.db` 特例、发布者签名账本、`HOST_BUILD_TRUST` 信任档位与双宿主分裂。

个人数据（跨项目一致、没有项目也能用）放在个人空间这个分区（`personal`）里，和项目里的数据同一种写法：插件在每个启用它的分区各跑一个实例，实例只拿到自己分区的库与文件（[partitions.md](partitions.md)、S-partition-isolation）。插件不写 `runtime: { scope: "home" }`，也没有 Home 库、Home 实例或「双实例」：这些已随第 109-3 批删除；Home 范围只留给平台自己的用途（集成包的来源登记、本人的个人技能包）。随宿主发布的内置插件只写 `registration` 的 `project_runtime`，由每分区装配按登记启动。实际例子是 `plugins/native/issues`。删项目时平台删掉这个分区的整份库，插件不写清除代码，也没有 `project_rows`（确认框那一行写 `databases.partition.deletion.label`）。

若确有需要跨分区读取个人总览或随人设置，使用 `overview_projection` 与 `person_settings`（见 [partitions.md](partitions.md)）；Home 级服务能力（如平台自带入口 `modules/shelf`）与插件统一通过唯一 UUID 识别提供方，**零 `install_id` 签名哈希、零随机 `installation_generation`、零签名/信任分级拒装**。业务写入必须经 `transaction(caller.beforeEffect, tx => …)`，回调同步；平台运行期仅守住真正的表隔离安全底线（只许访问本插件声明的表，拒绝 `ATTACH`、`LOAD_EXTENSION`、跨库越界写），不再以 60 秒累计 CPU SIGKILL、3 秒 SQL 强杀、120 Opcode 硬顶或版本号/`upgrades` 升级链惩罚用户（决定 70）。取消、停用或用户手动撤权（`C-09`）后句柄立即拒写；卸载与重装同一插件 UUID 绝不清理 `UnifiedPermissionService` 中已授予的长期权限。

（`dual_instance` 双实例已随第 109-3 批删除；旧的 `databases.project`、`plugin_project_databases` 表与发布者信任检查在第 113 批统一收口退役，新插件禁止再按旧双轨或签名信任分级编写。）

原生插件自己的文件只有一套服务：`services.ownerFiles`，声明在 Manifest 的 `owner_files`（下面一节）。旧的启动条目 `files` / `services.files` 已删（PG-102/104）；单文件字节上限、文件名规则由插件自己守，Images 在它的 provider 里限 20MB。

宿主自己运行的插件要调模型：Manifest 声明 `model:invoke`，用 `context.services.model.complete(instructed(自己的指令, 数据))`，不再写宿主里的绑定文件。只要模型列表和能不能用、不发请求的（比如让人选模型），声明只读的 `model:read`：它只开 `choices()` 与 `availability()`，`complete()` 仍只认 `model:invoke`。只在自己的、声明了 `model:invoke` 且 `scheduling: "concurrent"` 的动作处理器里能调（其余位置 `plugin.model_*` 拒绝，动作返回之后是 `actions.expired`）；指令在 `PluginDefinition.instructions` 里声明（没有目录条目时），`owner_id` 是自己的插件 id；写入之前仍要自己 `await caller.beforeEffect()`。沙箱插件没有它。细则见 `docs/platform/PROLOGUE-AI.md` 第 4 节。

模型原图用 `images: [{ bytes, label? }]`，不传路径或 URL；可选模型从只读 `choices()` 获取。结果保留实际推理 `execution` 与同步 `validateResult()`：先等待本次 `beforeEffect()`，再调用结果自己的 `validateResult()`，紧接同步提交。平台也替你核同一项（PG-047）：拿到结果之后，这次调用每次经平台服务写入（库事务、私有存储、文件、成果、事件）、每次嵌套调用与每次 `beforeEffect()` 结束时都再核一次，结果失效（换了模型或连接、取消、撤权）就带原错误码拒绝，忘了调也提交不了。可记账失败同样检查，不补造未知用量或复用已结束动作的结果。原图限额、失败回执与完整写法见上述手册。

### 主人文件树

### 主人文件树

Declare `owner_files: { entries, read_permission, write_permission }` in the Manifest (never on a Host entry); `entries` fixes the top-level files or folders. Your folder is `<partition root>/plugin-files/<plugin_uuid>/` of the partition the instance runs in, with the entries directly inside: the platform alone works the path out from your UUID, makes the folder on your first write, deletes it with the partition, and never hands you another partition's (S-partition-isolation). There is no folder name to pick.`services.ownerFiles` 提供 `stat/read/list` 与 `await write(writer => …)`；写回调同步完成，动作之内每个原语重查原动作和原调用者的权限，不能保存 writer 或跨 await 使用；动作之外（`start`、`start` 里设的定时器、路由）凭当前授权决定，手动撤权、停用、卸载后拒绝，别的实例的动作里和场景里一律拒绝。Writer 支持 mkdir、独占 create/copy、存在文件 replace、原子替换、树删除与固定访问模式（只读 0o400/0o500、读写 0o600/0o700，不留组和其他人的位），接受 Unicode 相对路径但拒绝链接、硬链接和特殊节点。声明目录顶层不能删除。

没有启动钩子：初始文件由插件在自己的 `start` 里用 `await services.ownerFiles.write(…)` 写（写 grant 有效才写）。Writer 的每次调用各自是一笔写入，失败或在等待中被结束都不回滚之前已写的字节：异步回调可能在两步之间被取消、撤权或停用打断，要紧的写用 `replaceFileAtomic` 一步完成，或放在等待之前。原子替换在 rename 前失败保留原文件，树删除先预检；没有多文件事务或抵御同 OS 用户并发替换父目录的承诺。平台置物架也使用此服务，Home 实例在自己的 `start` 里放一次首次示例（见[置物架的 Home 实例](../../modules/shelf/src/surface/home-plugin.ts)）；Images 用它存生成的图片（`images:files:write`），在自己的 `start` 里回收没人引用的图片。详情见 [开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#home-主人的私有文件树)。

### 生图

真实生图统一通过 `services.imageGeneration` 获取（官方内置、创作台与外部插件一视同仁，无宿主白名单特权限制）：在 Manifest 里声明 `image_generation`，装在项目里的插件在那个项目里拿到，连接跟着本人，用本人在设置里配好的生图服务。任务调度和图片校验归插件自己拥有。发送时使用 `inspect` 的 `revision`，交付和落库时核对执行授权与原绑定的 `authorization_id`，这样改名后仍能保存已付费的图片。Manifest 不再能自报模型选择（`settings_entries.model_configuration` 已退役）。不要把 Home 路径或凭据解析器交给插件（守住 `C-02`）。删项目时平台停掉该分区内未完成的后台生图任务。调用范围、声明字段与路由字节响应见 [开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#生图与项目清理)。

### 本机命令行工具

插件要在这台电脑上找命令行工具（例如终端 Agent），在 Manifest 里声明 `local_tools`（PG-112）：`tools` 写工具 id 和文件名（裸名字，不含路径），`directories` 写 `PATH` 之外也找的目录（`~/…` 或绝对路径），人在设置里自己选的路径要问就加 `custom_executables: true`；再声明 `local-tools:read` 权限。得到 `services.localTools`：`find()` 回每个工具的可执行文件路径（找不到是 null），`isExecutable(path)` 只回是或否，`refresh()` 清缓存。宿主只做文件系统查询，**不起进程**；插件包里不读 `process.env`、不 import `child_process`。所有插件经统一的 `UnifiedPermissionService` 按声明与授权获取能力，无内置 vs 外部特权分叉。隔离试用与测试用 `MOLIS_WORK_LOCAL_TOOLS=off` 或 `MOLIS_WORK_LOCAL_TOOLS_PATH=<目录>` 钉死（后者是 Host 的搜索路径钉子，同时钉住官方 CLI 与外部会话的查找）。 自带插件与装进来的代码包同一条：安装确认单上 `local-tools:read` 一行写“查看你电脑上装了哪些工具”，本人同意即长期持有（S-79）。

插件不自己起进程（`C-06`）：要跑程序时交给宿主的服务——交互终端用下面的 `services.terminal`，版本管理命令用同时声明 `vcs:run` 与 `vcs: { programs }` 得到的版本管理服务（只写 `vcs:run`、不写 `vcs`，表示本人同意它驱动别的插件会跑 git / gh 的动作，例如 Git 读仓库，自己拿不到版本管理服务；写了 `vcs` 必须同时写 `vcs:run`），转调 Git 的动作（读仓库、独立工作树、整合）要在自己动作的 `permissions` 里写明 `vcs:run`，并在 Manifest 声明它，否则被拒；集成驱动读仓库用 `RepositoryDriver.read` 收到的 `git` 端口。宿主按「谁能决定命令与变量」给进程环境：命令与参数平台写死的去掉 Host 自己的 `MOLIS_WORK_*`、`*_SECRET` 与 Host 自己读的供应商密钥；受插件、助理或调用方影响的再去掉 C-06 名单的 `launch` 组与相对 `PATH` 段，本人自己的 `redirect` 组设置（Git 全局配置、npm/pnpm 配置、`HOME`/`XDG_CONFIG_HOME` 等主目录与配置目录）照传；插件给的变量两组都拒（所以插件不能给子进程换主目录或配置目录）。名单与分组见合同 `@molis-ai/molis-work-contracts/platform/local-process`，各启动处见 [本机运行宿主手册](../../docs/horizontal/runtime-host.md)。

### 启动终端

没有「对象工作终端」这一层（决定 77 已删）：Manifest 不写 `work_terminals`，平台不替插件按对象开终端或组装推进提示。现在没有给人用的终端入口（第 113 批已接受），个人助理的终端入口随 117-10 落地后才有；要让助理知道你某个对象的上下文，用 `ui.subject_context` 申报（`S06`）。

**启动终端服务（`services.terminal`）**：插件要在这台电脑上起一个交互终端（例如在工作目录里跑终端 Agent），在 Manifest 里声明 `terminal:run` 权限（S-103）。得到 `services.terminal`，由宿主经 `UnifiedPermissionService` 统一授控。`open({ key, title?, program, subject?, directory })`：`program` 是平台认识的编程 Agent `{ runtime: "codex" }`（还有 `claude-code`、`opencode`、`pi-agent`、`grok-build`，命令与续接参数由平台定），或 `{ command, args? }`：`command` 是绝对路径（常和 `services.localTools.find()` 一起用）或命令名（平台在自己的 PATH 上找，找不到答 `actions.unavailable`），不经 shell（`C-06`），`args` 至多 32 项；`subject` 是这个终端属于的对象标识，只用来归类、供 `list` 过滤，不传进终端；`directory` 是 `{ root: "workspace", workspace_id?, path? }`（本次调用所在项目已关联的工作目录，另要 `workspace:read`）或 `{ root: "owner_files", path? }`（本插件声明的主人文件目录），`path` 是根下用 `/` 分隔的相对路径；程序和解析后的目录首尾都不能有空白（终端宿主会 trim 它们）。只能在本插件自己的、受众为 `user`、声明了 `terminal:run` 的 command 里调；身份、项目与人都取自这次调用。回 `{ panelId, started }`：平台按插件 UUID、项目、人与 `key` 记下这个终端，同一 `key` 在跑就附着同一个进程（`started: false`），停了就按记下的程序重起，换了程序答 `actions.conflict`（先 `close`）。`list({ subject? })` 在查询里也能调，列出本人在这里的终端和是否在跑；`close({ key })` 结束并忘掉它，别人的 key 答 `actions.missing`。页面用页面终端（`molisPageTerminal`）附着、写入、改大小、结束。停用、手动撤权、卸载或分区实例停止时，这次激活起的进程全部结束。自带插件与装进来的代码包同一条：安装确认单单列一行“会在你电脑上运行程序”，本人同意即长期持有（总规范 §5.9 第 69 条，S-103）。个人助理和 AI 不直接接插件开的终端，要用就调这个插件自己的动作。

插件自己存了项目 id（例如副本的出处）、要知道那个项目还在不在，在 Manifest 里声明 `projects:exist` 权限（没问到就当「不知道」，不要当「已删除」），得到 `services.projects.exist(ids)`：只回你传进来的 id 的 `{id: boolean}`，不列项目、不返回名字（S-96，BL-680）；每个分区的实例都有。

### 问题卡、操作卡与下一步行

插件自己的页面要显示一轮 Agent 留下的问题、操作卡和下一步时，不自己画，也不等宿主替路由结果加料：用 `context.services.interaction` 的 `questionHtml`、`cardHtml`、`nextStepsHtml` 拿到与助理一样的 html，语言跟这次调用（页面的语言）走。卡先用 SDK 的 `actionCardView(card)` 变成人读的样子（`AssistantCard`）再交过去。它只画、不读不写任何记录，每个激活都有、不用声明权限。交来的字符串都按文字画，结果链接只画本 Home 的路径，形状不对的值整个拒绝（S-56）。

### 已受理的后台执行

需要返回任务编号后继续运行时，插件在活跃并发 command 中 `await context.services.background.start(async control => …, { signal? })`；动作须声明 `background_job`。句柄的 `result` 交付结果，`cancel()` 取消等待；任务记录、幂等与重启恢复由插件自己拥有，平台不自动重放。回调可用既有模型与数据服务，但写入必须用这个回调的新控制 `await control.beforeEffect()`（经 `UnifiedPermissionService` 校验并在手动撤权 `C-09` 时即时中止），不保留旧处理器的 caller。

正常 HTTP/MCP 断开不会取消已经受理的工作；**只有用户主动手动撤权（`C-09`）、插件停用、Host 关闭或显式取消才阻断成功和失败业务写入**（放宽权限或卸载重装不清理长期授权）。原身份、项目与注册一直保留，没有独立入口授权时仍沿用原 signal，因此不脱离 Agent 的取消。只受理一次有限执行，不在启动钩子、路由、过期计时器或后台回调里再开一轮。详见 `docs/platform/PLUGIN-DEVELOPMENT.md`「已受理的后台执行」。

### 随激活存活的后台作业

一件事要随插件这次激活一直跟着（等外部回信、跟一个会话到结束），先在 Manifest 写 `background: { jobs: [{ job_id, reason, permissions }] }`（`permissions` 只能是 Manifest 声明过的），再 `context.services.background.keep(job_id, async control => …)`。只在三处登记：本安装的命令通过了最后一次授权检查之后（自己的 `await caller.beforeEffect()` 返回过，或平台在它的一次写入前核过、它发的命令返回过），而且登记时这次调用还有效（提交后同步调 `keep()`，检查之后被取消或撤权就被拒）；激活的 `start()` 返回之前；同一激活的另一个还在跑的作业里（停了的作业登记被拒）。别处是 `plugin.background_job_origin`，命令还没通过检查是 `plugin.background_job_unchecked`。

作业只有安装自己的授权：control 里没有原调用者，发出的调用以安装身份、按 `plugin` 受众走。每次写之前 `await control.beforeEffect()`；平台在每次写和每 200 ms 重核激活、安装记录与权限，插件停止、项目关闭或删除、Home 关闭就停，之后经平台服务的写一律拒。单次调用取消、撤权不停它，这只为把已经受理的那件事跟到底、记下真实结果，不发起新的业务（`specs/archive/repository-anti-corruption/spec.md` §12.10）。平台不落盘、不重放：要在重启后接着跟，插件在 `start()` 里读自己的记录再登记。沙箱没有这项服务。详见 `docs/platform/PLUGIN-DEVELOPMENT.md`「随激活存活的后台作业」与 `docs/system/SECURITY-INVARIANTS.md` S-52。

要让首页跨项目列出这些还在跑的工作，在 Manifest 的 `overview_projection.kinds` 声明 `background_task`（定时的写 `scheduled_run`），并在写业务数据的同一事务里经 `services.overview.join(tx, rows => …)` 写摘要行（数据在分区独立库的写自己库里的 `molis_overview_rows`）；首页只读这些行、不唤醒项目（第 108 批 V17，S-49）。项目里的后台任务面板则在那个项目里调项目范围只读查询（`isProjectReadQuery`：只读、写 `output_type`、不调用模型、不计费）：用 SDK 的 `defineBackgroundTasksAction` 声明、回答 `{ source: { surface, title, icon }, tasks }`（每行带任务对象、状态环取值、谁在办、为哪些事件办、打开位置；停止这类命令写成自己的动作引用），宿主不认识具体插件（写法见 `docs/platform/PLUGIN-DEVELOPMENT.md`，例子是 `plugins/native/coding/src/home-background.ts`）。

Agent 会话等平台审批时，任务行用 `held_reviews: { session_id, ids }` 交出待审记录引用。先用 `agent.reviews.pending-ids@1` 批量取自己安装范围内的编号。卡片的提案和同意、拒绝来自平台的原审批，前提是项目、安装和 Agent 会话都匹配。

### 流式路由

等待模型或外部服务时，动作声明 `scheduling: "concurrent"`，路由声明 POST 与 `stream: "ndjson"`，仍用 `bindPluginActionRoute`。动作通过 `caller.on_progress?.({ stage, progress, text_delta? })` 发进度，Host 将它编码为 NDJSON 的 `progress` 行，最后写唯一 `result` 或 `error` 行。不要让插件写末行，也不要复制或展开 `request.execution` 来补进度；SDK 用动作客户端第四个传输参数传 `on_progress`，保留可信控制对象的身份。直接路由可用 `request.emit`，它只在声明 stream 时存在。

现役进度单行上限为 65,536 字节、10,000 行、总计 1,048,576 字节，超限取消；未声明 `max_body_bytes` 时插件路由一律 12 MiB（每个项目里的实例都一样），只给确需上传的路由声明更大的上限，最大 96 MiB（100,663,296 字节）；第 `113-4`/`113-5` 批起全面收口为无累计字节/行数强杀的背压 NDJSON/SSE、原生二进制流式上传与 `BlobHandle` 旁路，把业务载荷与速率限额归还插件自控（仅守 Bucket C 与物理底线）。断连、停用或撤权后结束等待；插件必须在外部等待后、写入前调用 `beforeEffect()`，并用原取消信号清理自己启动的外部工作。

### 必改（插件切换里能看见、点得动）

1. **合同类型**（有私人记录时）：`packages/contracts/src/modules/<id>.ts`，并在 `packages/contracts/package.json` 加 `./modules/<id>` export。
2. **插件包**：`package.json` 的 `molis-work` 块就是它在登记表里的那一条，只写 `maturity`（`production`、`experimental`、`slice` 之一，须与 `docs/SSOT-MATRIX.md` 里这个包那一行的「包成熟度」相同）、`capabilities`、`registration`，以及可选的 `extraWorkspaceDependencies`、`extraDependencies`；`path`、`name`、`kind`、`contract`、`ssot`、`owner` 由目录与规则得出（`plugins/native/*` 的 `kind` 恒为 `native-plugin`），写别的键或别的成熟度 `pnpm boundary:check` 报错，因为包边界的层规则和 CODEOWNERS 角色按 `kind` 判断。此外需要 `README.md`、`tsconfig.json`、`src/index.ts`（`workspace-packages.mjs` 缺一个就报错）。`index.ts` 必须再导出 Manifest、`createXPlugin`、contribution、stylesheet、client factory，Workbench / Host 从包根 import。
3. **登记表**：不用改。`scripts/workspace-packages.mjs` 读 `plugins/native/*/package.json` 的 `molis-work` 块，不点名插件包；两个应用与根 `package.json` 的插件依赖由第 4 步的生成器写（PG-069），写完跑 `pnpm install` 更新锁文件。在 `docs/SSOT-MATRIX.md` 对应的表里加这个包的一行，运行 `node scripts/package-owners.mjs --write` 生成「归属」列和 `.github/CODEOWNERS`。然后 `node scripts/workspace-packages.mjs` 核对（它也检查归属列与 CODEOWNERS）。
4. **包自己的 `registration`**：`plugins/native/<目录>/src/registration.ts` 导出 `registration: PluginRegistration`（类型来自 `@molis-ai/molis-work-contracts/platform/plugin-registration`），绑定 `project_plugin_id`、`catalog_order`、包导出的 `manifest`、可选 `personal`、`summary`（进内建市场还要有 `navigator` 或 `island` 视图）及 `agent` 正文；在包的 `package.json` 声明 `exports["./registration"]` 和 `"molis-work": { "registration": "./registration" }`。然后运行 `node scripts/generate-plugin-registry.mjs`，它写出 `apps/workbench/src/builtin-plugins.ts`，并把 `apps/workbench/package.json`、`apps/local-host/package.json` 与根 `package.json` 的插件依赖写成这两份生成文件 import 的包（根是两份的并集），这些都不手改；`pnpm health:check` 跑它的 `--check`。它同时写出宿主那份 `apps/local-host/src/plugin-registry.generated.ts`；宿主加载时 `catalogProblems`（`apps/local-host/src/plugin-registry.ts`）自检重复的 id 与位置、悬空的 `clientUses` 与 Manifest `dependencies` 里指向构建外插件的 `enable_with`。`personal`、`companions` 与启动名单只由宿主从这里读，再写到页面的目录上给外壳；`plugin-catalog.ts` 只派生外壳的导航与资源，不再维护第二份名单。 有客户端的插件，`workbench.stylesheet` 里名字空间（`.<id>`、`.<id>-…`、`[data-<id>…]`）下的规则由平台自动拆成 `/assets/molis-work-plugins/<id>.css`，只在它自己的框架里链接；所以插件自己的类名以插件 id 开头。类名早于 id 的插件（如 Feed 的 `source-`）在 `stylesheetPrefixes` 里声明额外前缀（以 `-` 结尾的小写前缀；宿主拒绝占用平台前缀 `mw-`/`pc-`、重复别的插件 id、同一条目录里重复或两个插件争用的）。有设置页的插件也会拆，外壳画的设置页由平台的 `pluginSettingsStyleLinks` 链接它。宿主或共用库在框架之外也画的类写进 `stylesheetShared`（这些规则留在共用样式表），画了别的插件的类就在 `stylesheetUses` 里写那个插件（`clientUses` 里的已经算）；`tests/plugin-styles.test.ts` 会指出该写哪些。
5. **同一份 `registration` 的 `workbench`**：声明 `order`（静态资源加载顺序）、`contributions`、`stylesheet`、`clientFactory`、可选 `settingsClient`、`searchRow`；已有 `stylesheetLayer`、`settingsStylesheet`、`pageClient` 由 `plugin-workbench.ts` 按登记派生，不另建名单。界面由 Manifest `views` 指向贡献，数据经 `stage_data` 声明的动作读取，内容与绘制归插件，外壳只提供通用挂载。需要按 surface 挂客户端时在登记上声明 `clientMounts: "surfaces"`，由同一生命周期挂载和卸载，不把客户端塞进工作台总脚本。
   - **`pageClient` 及编译期私有注册钩子（历史过渡，第 `113-5`/`113-8` 批收敛退役）**：第 113 批起将最后的 `goals` 迁入统一 `clientFactory` + 按需懒加载 `srcdoc` iframe，并连根清空 `clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`default_enabled`、`surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`clientAssetSpecifiers`、`settingsClient` 等 1-of-20 编译期私有钩子（彻底消除同源壳 DOM vs `srcdoc` iframe 与内置特权分裂；新插件严禁再新增任何编译期私有注册钩子，所有协作能力统一进可序列化 Opt-In Manifest，见 [elements.md](elements.md#manifest-scenarios)）。
   对照 Feed/Inbox 各自 `src/registration.ts` 的 `clientFactory` 与 `src/browser/factory.ts`，客户端已在插件包里；贡献经 Runtime 与通用声明挂载通道呈现，不新增 `ui-composition.ts` / `renderer.ts` 的插件专名分支。样式随登记按第 4 步装配。
6. **分区实例与统一扩展进程**：同一份 `registration` 写 `project_runtime: { create: createXPlugin, package_name: "@molis-ai/molis-work-plugin-x", factory_export: "createXPlugin" }`（包名与工厂名写字面量，门禁按语法读），重新生成。全部内置、创作台与外部插件在第 113 批合流为单一分区插件宿主与单一扩展进程（ExtensionHost），按唯一插件 UUID 装配，彻底删除 `trust: HOST_BUILD_TRUST`、发布者签名与插件版本号（插件按 UUID 加内容摘要认）；`apps/local-host/src/project-plugins.ts` 不为新插件改（PG-067）。工厂不收宿主端口：要宿主的东西走平台服务或 Manifest 声明的动作（平台资料服务读项目的目录用 `projects.directories.get`，BL-616）。`start()` 要兑现 Manifest 的每一条（见下面「app 一等」一节）。
7. **门禁名单**：不用改。`tests/builtin-plugin-assembly-gate.test.ts` 的 `RUNTIME_ASSEMBLED` 从生成的登记读 `project_runtime`，再核包真的导出那个工厂、工厂给出登记的 Manifest；`project-plugins.ts` 不手写启动任何插件，也不点名插件包（RAC-571）。
8. **HTTP**：写 Manifest `routes`，由 Plugin Runtime 挂在 `/api/plugins/<plugin_uuid>/`，处理器用 `bindPluginActionRoute` 转调动作；不写 Host 文件，也不要往 `web-request.ts` 的路由表加条目；构建期 HTTP 例外表 `NATIVE_PLUGIN_HTTP_FILES` 已清空。`project_id` 由 Host 从当前项目注入，不要从请求 body 或 MCP schema 收。舞台通过 Manifest `views`、`stage_data` 与 `registration.workbench.contributions` 声明，Runtime 从运行中的实例绘制，外壳按贡献描述通用挂载（同第 5 步），不再以手写 `render<X>Contribution` 作为新增插件步骤。要把内容放进别的插件的页面，就在它的描述符里声明 `slots`，被嵌入的插件在 Manifest `ui.embedded_plugins` 里列出，并用 `target_slot_id` 指向那个槽（Coding 的目录与阅读器里的 Git、Diff）。
9. **界面语言**：插件以 Manifest 的 `ui.locales` 声明 `locales/<语言>.json`。用 SDK 的 `t`、`say` 和 `format` 取字。页面与客户端从同一准确来源读取；插件不能借同名安装或接管平台词。
10. **构建**：`pnpm --filter @molis-ai/molis-work-plugin-<id> build`。根目录 `pnpm build` 含 workspace。
11. **会点名插件名单的测试**：`tests/plugin-declarative-mounting.test.ts`（插件切换/常驻/内置插件名单 `BUILTIN_PLUGIN_IDS`）、`tests/creative-tools-plugins.test.ts` 的市场分类、`tests/uninstall.test.ts` 的 `{home}` 库名、有列表时 `tests/list-silent-refresh.test.ts` 的 factory 表。按需改 `tests/plugin-catalog-companions.test.ts`。
12. **动作定义**：用 SDK 的 `defineAction` 写一份定义，同一份既进 Manifest 的 `actions`，也绑定运行实例的 `actions` 处理器（`packages/plugin-sdk/README.md`）；注册后自动进共同目录，UI、编排、Agent、MCP 共用它，没有另外的适配。
13. **快照与预算**：改了动作或场景，在 PR 里写明对固定引用的影响；改了 contracts 子路径或 SDK 的公开 API，在 PR 里写对调用方的影响（API 快照与 `pnpm api:update` 已随 `113-2` 退役）；页面静态资源与首屏字节是按需工具：想看时跑 `pnpm page-assets:check` 与 `node scripts/gates/first-screen.mjs --base origin/main`，对照 `tooling/gates/page-asset-budgets.json` 的参考值（`113-2` G2 起不卡 CI，调高上限或把资源移出路由在 PR 里写明原因、评审时看；原 `tooling/gates/page-asset-allowances/` 目录已于第 100 批退役）。

导航、设置位置、项目启用由 catalog 和 Manifest 推导；客户端与 i18n 仍需接线。公共动作注册后自动进入 MCP 目录，没有另外的 MCP 适配。

### 构建期 Native（已清零）

`APPROVED_BUILD_TIME_EXCEPTIONS` 第 44B 批起为空：插件创作台第 47 批起是平台能力，最后一个构建期例外（旧炼金术士，连同它的 `alchemist-native-plugin-http.ts`）在第 44B 批删除。新插件只走 Plugin Runtime。

- 置物架归 `modules/shelf`。它由[平台入口登记](../../apps/local-host/src/host-surface-list.ts)，在 Home 启动，使用 `/api/platform/shelf/…`。首次示例由实例初始化，演示数据可通过 `shelf.sample.seed` 放回。
- `project_id` 同样由 Host 从当前项目注入，不要从请求 body 或 MCP schema 收。

### 按需

| 有这个 | 再改 |
| --- | --- |
| 新的 MCP 能力 | 声明公共 `actions` 与处理器，`audiences` 含 `mcp`，经 Runtime 注册后由用户授权；不增加 Host 适配表 |
| `actions` / 判断消费场景 | 下面「接到统一判断场景」 |
| 插件事件总线 | 下面「接到插件事件总线」；构建期 Native 不要抄 |
| 新 Artifact 类型 | 合同 + Artifacts Module，不要只写在插件里 |
| 设置页 | contribution + `settings` 槽 + `settingsClient` |
| 图标名 | 优先使用 SDK `/ui` 的 `PluginIconName`（名单 `PLUGIN_ICON_NAMES` 在 `packages/plugin-sdk/src/ui/icon-names.ts`，类型由 `ui/icon.ts` 转出；design-system 的图标表 `icons.ts` 按它逐个画）（灵光用 `idea`）。名单之外的名字在 `molis-work plugin validate` 构建期给出告警，运行期优雅回退为默认 `package` 图标（不再因此拒装）。不要往壳层塞 SVG |
| `agent` | 正文放在插件定义（`PluginDefinition`）的 `agent_prompts` / `agent_skills`，模型指令放 `instructions`、方法正文放 `methods`，不放在 `registration` 上；插件运行时由 Host 登记（PG-051）。Manifest 声明不等于已经提供正文，缺失由 `tests/builtin-plugin-agent-texts.test.ts` 拒绝 |
| 重编辑器 IIFE | `apps/local-host/src/web-assets.ts` 挂 `/assets/…`，页面再引 script。只打 bundle、不挂路径，浏览器 404 |
| 项目启用连带 | Manifest `dependencies` 里写对方插件 id 并给 `enable_with: true`（今天有 Feed→Inbox）；必选输入口的同伴由端口自动推出，不用写；宿主把两者合成目录上的 `companions` |
| 全局搜索 | 内容一律经系统搜索：声明搜索来源（[search.md](search.md)），不改 `global-search.ts`。打开到具体对象：在视图上声明 `record_kinds` 并实现 `host.onOpenRecord`（`registration.workbench.searchRow` 是待删的旧登记）；按标签打开（`molis-work:select-item`）的插件在打开舞台的视图上声明 `accepts_objects: true`（[elements.md](elements.md#ui)），不改 `global-search.ts` |
| SSOT | `docs/SSOT-MATRIX.md` 加一行 owner |

## 接到统一判断场景

新能力声明 `actions` 并兑现处理器；判断消费者声明 `action_scenes` 并兑现真实绑定、触发和消费。不再为新场景增加 Host 白名单或 `functionAuthoringDestinations` 分支。合同与当前边界见 [开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#统一动作与消费场景)。

1. 先确定业务事件、对象上下文、接受的判断结果，以及结果对产品的实际影响。
2. 注册 `ActionSceneDefinition`，输入输出 schema 与语义类型要能核对；manifest 场景与运行实例 handler 一一对应。
3. `bindings` 读取插件的真实配置；`bind` 校验配置写权限并写回原 owner。关闭时保留引用和版本。
4. 触发方使用同作用域 `ActionSceneClient.runScene`。事件仅带业务参数，可信调用者与项目由组合根绑定。插件经 `services.scenes` 调用时平台自动点名本插件，只到自己的场景；别的插件可能登记了同号场景，所以平台代码直接调场景客户端时带上提供方（`runScene` 的 `provider_id`、绑定的 `scene_provider_id`），不点名而有多份时报 `actions.provider_ambiguous`。需要读取对象时用 `prepare` 生成函数输入与私有状态。
5. `consume` 验证业务对象仍有效后落地；`failed` 可明确记录需人工处理的失败。共同内核在两条路径上都检查绑定、生命周期及授权；建议不自动授予操作权限。
6. 如果某个入口依赖判断绑定，用 `required_scene` 声明，让 Host 根据真实使用位置计算可用性。其他插件的兼容判断无需增加 ID 分支。
7. 场景要带出厂的判断规则，写在 `ActionSceneDefinition.default_rule`（`function_key`、`name`、`instructions`、2 至 20 个 `options`、`subject_kinds`；SDK 的场景声明检查在解析 Manifest 时拒绝畸形声明）。场景登记时平台照声明种进判断库，所有插件同一条路，不再有写在 Functions 里的规则。规则键按插件 UUID 命名空间隔离（平台 `system.*` 前缀留给平台服务），消除无意义的命名抢占或信任分级拒绝。卸载（不留数据）时，平台只删本项目里指向该插件规则的场景绑定，用户自己建的规则和别人的规则不动（且不清理 `UnifiedPermissionService` 中该插件已授予的长期权限）。详见 [judgment-rules 手册](../../modules/judgment-rules/README.md)。

`bind`、`consume`、`failed` 接收真实 `ActionSceneExecutionContext`。异步等待后、写入前调用 `await caller.beforeEffect()`，再原子核对 owner 的对象版本；它重新检查原调用者、取消、场景与判断注册及权限，回调返回或抛错后不能继续写入。`bindings`、`targets`、`prepare`、`availability`、`configuration_availability` 是只读回调，允许普通查询及查看原授权目录里的判断/写动作元数据，拒绝直接写入、嵌套写动作和付费查询；宿主从已注册目标读取操作与费用，不接受插件自报的替代值。场景经 `services.actions` 发起嵌套调用时仍保留原场景控制。场景不是动作，不取得模型、后台执行或动作专属查询委托的资格。

Inbox 的显式判断与 Feed 入箱事件已这样接通，参考 `plugins/native/inbox/src/scenes.ts`、`plugins/native/inbox/src/scene-runtime.ts`（场景跑在插件里，经 `services.scenes` 与 `services.judgments`）、`plugins/native/inbox/src/judgment-trigger.ts` 及 `tests/inbox-automatic-scenes.test.ts`。Feed 各触发源通过组合根注入 `feedOptions.inboxJudgment`，它调 Inbox 自己的动作 `inbox.judgment.evaluate`，共享绑定但不共享待处理队列。

一次展示多个候选时，用 `services.scenes.discoverScenesFor` 传各自的动作 id、版本和提供方。每个输入位置得到一组自己的声明场景，保留输入顺序和重复项；读取前后都检查原调用者和安装权限。展示结果不授予绑定、预览或执行权限，后续操作仍走各自的实时检查。

要让用户在系统判断编辑器里直接启用，场景声明 `configuration_permissions` 并提供 `targets(caller)`，返回原配置位置、名称、链接和 revision。调用 `functions.authoring.configure` 或对应场景的启用、停用动作时，指定场景提供方。省略 `expected_revision` 会基于当前配置保存。传入 `targets` 给出的修订号会核对原配置，显式传 `null` 表示预期该位置尚未绑定。消费方按本次读取的修订号原子写入，以识别读取后发生的并发修改。发现过程不新建规则，停用保留原引用。仅启用所需的额外权限用 `activation_permissions` 声明，详见 SDK。

迁移边界：Home、Inbox、Feed、工作流、角色与内置 Agent 及系统规则编辑器都经同一目录和共同场景；Manifest 不再有 `behaviors`、`function_scenes`、`judgment_subjects`；不要用 `requires: functions.evaluate` 作为接入方法。各消费者的现状与证据见迁移清单。

## 接到插件事件总线

只给经 Plugin Runtime 启动的插件。总线在 `apps/local-host/src/plugin-platform.ts` 的 `createPluginPlatform`，每个实例一条，由 `project-plugins.ts` 按分区装配启动。同一分区的实例共用分区主库里的事件日志，一个实例接受的事件由分区插件宿主在起实例时注入的同分区 `PartitionPeers`（`partition-plugin-host.ts`）递给同分区的其他实例（`PluginEventBus.offer`）；不要为某个插件另开投递路。端口同理：同一份 `PartitionPeers` 让同分区另一个实例里插件的输出端口也是你输入端口的来源（含 Manifest 的 `default_source`），插件照常声明 `ports`，不用知道对方在哪个实例里跑。

发布者：

1. 事件 id + payload 形状写进合同（`workspace-artifacts` 一类），让订阅方不 import 你的插件包。
2. Manifest `events.publishes`。
3. `PluginDefinition.event_types`：每种一个 `validate`。
4. `start()` 里 `context.services.events.publish(...)`。

订阅者：

1. Manifest `events.subscribes`，`from_plugin_ids` 写死来源，不许通配。
2. `start()` 返回 `onEvent`。

宿主事件（X-6，S-54）：宿主自己发的事件，现在有两条（类型与载荷在合同 `platform/plugin`）：

- `host.review.settled@1`（`HOST_REVIEW_SETTLED_EVENT`、`HostReviewSettledPayload`）：只发给发起这个审查的那个安装。
- `host.assistant.work.changed@1`（`HOST_ASSISTANT_WORK_CHANGED_EVENT`、`HostAssistantWorkChangedPayload`）：与本插件某个对象相关的助理工作变了（新建、开始一轮、状态或关联变化），只发给在这个分区里拥有该对象种类的安装（主体读取动作声明了 `subject.kind` 的那个，与 `assistant.works.related` 同一规则）。载荷只有 `{ work_id, subject }`。列出相关工作的视图在 `refresh.triggers` 写上它，收到就整视图重读，由插件自己决定重读哪些；不按对象缩小范围（留到 X4）。
- `host.workspace.changed@1`（`HOST_WORKSPACE_CHANGED_EVENT`、`HostWorkspaceChangedPayload`）：插件发起、人批准的工作区操作执行完（成功、失败、不明）时，或 Agent 经人批准的写入在本项目的某个工作目录里执行完时，广播给本项目里订阅了它、持有 `workspace:read` 的每个安装。载荷只有 `{ workspace_id, cause }`；收到就重读那个工作区，不要按 `cause` 分支。

1. Manifest `events.subscribes` 写 `{ event_type_id: "host.review.settled", type_version: 1 }`（或 `host.workspace.changed`），不写 `from_plugin_ids`（写了读 Manifest 时就拒绝）。订阅 `host.workspace.changed` 还要在 `permissions` 里声明 `workspace:read`，没声明读 Manifest 时就拒绝；人关掉这项授权就收不到。
2. 同一个 `onEvent` 接收：`event.source_plugin_id` 是 `"host"`，`sequence` 是 0；`correlation_id` 在 `host.review.settled` 上是 `review_id`，在 `host.workspace.changed` 上是 null。
3. 只在插件运行时投、至多一次，不落库、不重投，停着就错过：拿 `operation_id` 读操作的现状，不要把这条事件当唯一的事实来源。

构建期 Native 已没有（第 44B 批）。不要为了「完整」给它们加 `events:`。Integration 的进来走 Signal，不是这条总线。Functions「事件去向」也不是。

Workbench 标签选中是另一种纯 UI 通知：Host 在当前插件根节点派发 `molis-work:select-item`，`detail.itemId` 为对象 ID，回到插件列表时为 `null`。Pages 等插件通过自己的公开 HTTP 读取对象并恢复编辑器；切换时要保存未落盘输入，忽略过期读取。要的对象读不到（已删除）时：在条目本来的位置用自己的话说明（`mw-alert`，留在页面上，不用会消失的轻提示），并在插件根上发 `molis-work:item-unreadable`（`{ itemId }`，冒泡），工作台就不会按标签名给这个面命名、助理也不会把它当「正在看」带上；`detail.quiet` 为真时是人没要的重开（重新载入、后退），只发事件、不出声。读被 Host 的路由拒绝（403、`actions.*` 码：没有授权，或项目停用了这个插件）不是「已删除」：对读取请求把 `host.readRefusal(status, code)` 的返回当作错误文字（空串表示不是这类拒绝），照样放在条目本来的位置、照样发 `molis-work:item-unreadable`，且重开时也要说（条目还在，人可以去授权）。这个 DOM 通知不承担跨插件业务写入，也不是 Plugin Runtime 事件合同。

## 信息整理的 Host 组合

Inbox 的 `GET/POST /api/plugins/<plugin_uuid>/pages` 由 Plugin Runtime 的路由层注入当前项目（路由写在 Inbox 的 Manifest `routes`，处理器只把 HTTP 转成插件自己的动作）。POST 接收 `request_id`、`entry_keys`（Inbox 对事项的键，由 contracts 的 `attentionEntryKey` 拼出：主人插件 UUID 加主人自己的 `entry_id`，只用 `attentionEntryOfKey` 拆）、`title`、`instructions`；Host 从 Attention 解析 Feed 正文，再调用 Pages 包的 `generatePagesFromMaterials`。Pages 自己保存输入快照、生成收据和文档，同一请求不能替换要求或覆盖后续编辑。失败可恢复，生成成功不自动完成 Inbox。

`POST /api/assistant/plan` 只产生规则或写作方案。Workbench 确认按钮调用既有判断规则 / Feed / Inbox 动作；不是外部 MCP，也没有第二份规则或文稿状态。真实写作模型由 `hostCompleteText` 提供；缺配置或网络失败明确报错，不能返回占位文稿。具体配置、实操与边界见 [闭环规格](../../specs/archive/feed-inbox-pages-loop/spec.md)。

## app 一等（Coding 族）

已注册到当前项目 Runtime 的路由按 Manifest 和实际 contribution 自动分发，Web 外层和内部适配器均不再维护插件 ID 白名单。业务 HTTP 使用 `bindPluginActionRoute` 转调统一动作；生命周期仍由 supervisor 管理。新实例追加注册不应覆盖已有路由；停用后的请求不得重新启用实例。内置项目启用检查、控制令牌、origin 与一次性请求键继续生效。`/restart`、`/release-quarantine`、`/upgrade` 保留给 Host 生命周期，业务路由避开这些路径；不要在 Host 为新插件增加同名字段的结果加工。

`kind: "app"` 必须真的经 Plugin Runtime `start()`。例如 Coding、Git、Diff。启动按各自登记的 `project_runtime`；Coding 族的工作面由 `project-plugin-stages.ts` 按声明画；`/api/plugins/<plugin_uuid>/` 由 `project-plugin-http.ts` 的 `handleProjectPluginHttp` 转给运行中的插件，它不认识任何插件，也不接受调用方塞进路由前后的步骤；工作区的变化（含项目设置里换目录）经 `host.workspace.changed@1` 广播给订阅的插件，Git 收到后重新确认要看的文件夹。插件跑没跑起来，按插件从监督器读（`projectPluginProblem`）。

`start(context)` 返回 `kind: "app"`，并且：

- Manifest 每条 `views` → `contribution.views`
- 每条 `routes` → `contribution.routes`
- 每条 `actions` → `contribution.actions`（缺处理器的声明会让启动失败）
- 有 `events.subscribes` → `onEvent`
- 有 `ports.inputs` → `onUpstreamReady` / `onUpstreamUnavailable`

缺一条或多一条都是启动失败，只影响自己。`stop` 不消耗崩溃恢复额度。

`stop` 的期限（BL-367）：进程内插件的异步 `stop` 钩子，宿主最多等 2 秒。按时返回或按时抛错照原路径；到时还没结束，宿主不再等它，照常停用（或保留启用的停止进 `installed`）、释放这次激活的服务，写一行本机日志 `plugin_stop_timeout`（只有插件、安装、世代、范围和期限），不算故障：不记 `last_error_code`，不占恢复额度。钩子之后才结束，结果哪里也不去。所以钩子里只做让出事件循环的短清理，长的收尾放在激活期间做；同步死循环不受这个期限保护。沙箱插件的停止由宿主自己做（停 runner、等进程退出），按真实结果等，不受这个期限。

停止以后（BL-411）：`stop` 一开始，这次激活就已撤下，钩子里调服务照常被拒、照常抛错，钩子可以据此知道哪些事已经做不了。钩子返回以后，插件留下的定时器、监听器再调 `services` 上的方法，服务照常拒绝，但不抛错：同步方法返回 `undefined`，异步方法返回一个永远不结束的 promise。宿主按安装与世代计数，每个方法第一次写一行 `stopped_service_call` 日志，只记插件、安装、服务和方法名。停止前发出、停止后才结束的调用照常给它自己的结果；在处理器还没返回的动作、消费场景、作业，或还没答复的路由里调（停止前就在跑的那次调用，或重启后的新激活拿着旧激活的句柄调），被拒也照常抛错，那次调用的发起方会收到。所以漏清的回调不会让宿主进程退出，但仍要在 `stop` 一开始清掉会调服务的定时器和监听器：它们停用后白跑；要用返回值的同步方法（如 `storage.get`）拿到 `undefined`，插件自己接着用会出错。

路由也是一次调用（BL-403）：Plugin Runtime 派发路由时给它记一个和动作同样的作用域，处理器答复以后这次调用结束。激活撤下时（停用、崩溃、重启），还在等的请求由 Runtime 当场答 403（`actions.forbidden`），这次调用随之结束，处理器之后再调服务照上一段什么也不做；谁留着旧激活的路由再调，也是 403，处理器不会跑。流式路由（`stream: "ndjson"`）不提前答，由路由器取消那次调用（`actions.cancelled`）。路由处理器抛出带我们的码的错误（`defineErrorCodes` 声明的、`ActionError`，别的包里同样形状的也算），Runtime 按它的 kind 答，响应体带码和 `details`（BL-404），手写路由不用自己写 catch；没有码的错误交给宿主，答通用的「请求未能完成」，不带原消息。

最小的端口消费者形状在测试夹具 `tests/fixtures/snapshot-reader-plugin.ts`：一个必选输入口、一个读取状态的动作，无界面、无存储、无事件（它只给测试用，不进内置目录）；完整的插件样板是 `examples/plugin-sample`。新端口消费者先抄夹具的声明形状，再抄 Diff 的 `input_groups`。输入口声明 `default_source` 时，默认连线把它接到那个来源（夹具与 Diff 都接 `system.materials` 的快照）；所有插件统一走 `UnifiedPermissionService`（点击安装/启用行为即授权或原地一次确认即长期有效，零发布者签名与信任分级双标，卸载重装不清理，本人可随时手动撤销并解绑默认连线）；无授权或不写 `default_source` 时不自动连线，由人在成果库详情把某一版接给插件输入。端口何时投递见 [elements.md](elements.md)。

宿主动作由 Module/Host 自己登记（Goals、Agent Host），不是插件包自己登记一份。同分区已启用插件经 `services.actions.invoke` 直接发现并调用宿主动作或兄弟插件动作（**默认以插件权限为准放行 `scope_default`**，无需 `capabilities.consumes` 二次白名单或为目标动作重复申报微权限，仅守 `C-01..C-12` 硬安全底线）；调用之前可用 `services.actions.availability` 只读查它在不在；宿主那边只有 `registerAction` 一个登记口（R8 删掉了 typed 的 `register` / `registerCapability` 与 `services.capabilities`）。

Agent 会话的一步在等（回信、后台命令、别的会话那一步）时，等待和接续归 Agent Host 的任务图，插件不存副本：读与控制调宿主登记的动作 `agent.collaboration.read`、`agent.collaboration.control`（合同 `packages/contracts/src/services/agent-collaboration.ts`），接续由插件起下一轮来接；开跑被拒时不留言、不动接续。Coding 的 `plugins/native/coding/src/wake-loop.ts` 是现行写法，细节见 [molis-prologue-ai](../molis-prologue-ai/SKILL.md) 第 7 步。

## integration

不要在 Native 插件里写 GitHub/Gmail 分支。清单：

1. 官方集成只有一个包 `plugins/official-integrations/catalog`（D5-07）：有自己 Manifest 的服务放 `src/services/<id>/`，词放 `providers/<id>/locales/`，`definePollingIntegrationPlugin`；它要宿主做的事并进包的 `src/drivers.ts`，按列出的顺序启动（合同没有 `order` 字段）。外部集成插件仍是各自一个包。
2. Manifest 只写在代码里（用户第 100 条，不另带 `manifest.json`），写 `connection_services`、`integrations`（登记与设置页的卡由它来）；Connector Host / Listener Host 登记 Driver 与 Signal Adapter。
3. 设置 UI contribution（账号、whoami）。
4. 权限：`network:…`、需要凭据时 `secret:…`。
5. Feed 只消费 Signal/Item；来源任务留在 Feed。

OAuth、目录连接器：[integrations.md](integrations.md)。

## 数据落哪

| 内容 | 放哪 |
| --- | --- |
| Goal、注意事项、Feed 消息 | 分别归 Goals 插件、Attention 服务和 Feed 插件。其他调用方走各自公开 API，见[事实归属表](../../docs/SSOT-MATRIX.md)。 |
| 供人留存或引用的固定版本、导入文件 | 成果库（Artifact）。交给其他插件继续处理的数据用 Manifest 的 `process_items.produces` 声明。 |
| 本机文档、问卷、数据表、灵光，以及 Todo、Jelly、Cognia、Images、Issues | 插件声明 `databases.partition`，宿主打开当前分区 `libraries/` 下的库。路径见[项目、会话与目录](../../docs/system/HOME-DATA.md#31-项目会话与目录)，示例见[分区存储](partitions.md)。 |
| 个人置物架的材料副本与任务 | 平台部件 `modules/shelf` 拥有 Home 下的 `shelf/catalog.json`、`files/` 和 `jobs/`，经[文件客户端](../../modules/shelf/src/surface/owner-files.ts)读写。 |
| 凭据 | secret 引用 |
| 给别的插件的瞬时协调 | 事件总线（仅经 Plugin Runtime 启动的插件） |

Uninstalling stops the code and its bindings; Goal, Artifact and Signal references already made still display. A plugin's private partition libraries are not removed on uninstall by default (`uninstall --purge-user-data` deletes them partition by partition). Kept data belongs to the plugin UUID: reinstalling the same UUID (with any content) takes it over; to start fresh, the person chooses not to keep the data when uninstalling, and the platform deletes `libraries/<plugin_uuid>.db` in every partition by plugin UUID, whether or not the Manifest at that time still declares `databases.partition`. **Whether or not the data is deleted, uninstalling and reinstalling the same plugin UUID never clears the long-lived grants in `UnifiedPermissionService`** (only the person revoking them does).

## 验证这一步

遵循决定 85 的物理隔离与 T0 / T1 分层验证（详见 [authoring.md · 测试](authoring.md#测试) 与 [并行开发指引](../../docs/system/PARALLEL-DEVELOPMENT.md)）：

- **T0 编码循环（2–10 s，免全局机器槽）**：单包构建与类型检查 `pnpm --filter @molis-ai/molis-work-plugin-<id> run build` + 单文件单测 `node --test <单测文件>`（或 `node scripts/run-tests.mjs` 跑 1–3 个显式非浏览器单测文件）。单插件单测默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（零无关内置插件，不写跨插件存在性、内置插件总数或硬编码文案/私有 DOM 断言）；改到旧插件时按童子军法则顺手把该插件的重型整机单测迁至 `createIsolatedPluginHarness` 并清重复，凡删改白盒脆性测试必须在 PR 说明列出清单与理由（严禁删改 `C-01..C-12` 拒绝或公开合同断言）。
- **T1 提 PR 定稿前（仅跑 1 次）**：`pnpm build`、`node scripts/affected-tests.mjs --run`、`pnpm health:check`（含 `generate-plugin-registry.mjs --check` 与包结构护栏）、`pnpm boundary:check`、`pnpm secrets:check`（日常插件 PR 不跑 `full-suite`）。
- 真开 Workbench（改了可见 UI 时）：插件切换或底栏常驻入口出现、点进主路径、刷新后状态还在、增删后列表自己更新且不整页闪白。

## 项目设置

跨插件读当前项目配置，先在 `packages/contracts/src/modules/projects.ts` 定义具名动作，同分区已启用插件直接经 `services.actions.invoke` 调用（默认放行，无需按项声明 `consumes`），Host 在 `project-capabilities.ts` 根据 runtime.project_id 装配。当前有项目关联的本机目录（`projects.directories.get`，两层轻模型：OS 授权默认可读 + 项目内每目录独立只读/可读写，见 [elements.md](elements.md)）和项目的 Agent 运行时。目录关联复用 catalog，项目不记浏览偏好（页面看哪个目录是页面自己的状态）；UI 在 `project-settings-pages.ts` 及对应客户端；不要建立第二份目录库。完整归属表见 `docs/platform/PROJECT-SETTINGS.md`。


### 工作流内容交接

Content stations implement the list role as `(PageRequest, caller) => Page<WorkflowStartItem>`. Choose the page size in the provider. The SDK offers `workflowStartPage` for in-memory rows. For database-backed lists, resume after a stable ordering key and read one extra row to determine the next cursor.

内容型插件通过 SDK `defineWorkflowContentActions` / `bindWorkflowContentHandlers` 注册内容列表、读取、接收及可选空白创建。角色、输入输出及语义版本来自规范合同；Host 不再维护工作流 SUPPORTED / BLANK_START 或按插件 ID 分发。存量 Feed、Inbox、Pages、灵光已经接入，插件实现位于各自 `content-actions.ts`。

平铺输入的命令（`audiences` 含 `workflow`）可直接作为流程的「动作步骤」，字段由用户映射，编辑器显示字段的 schema `title`，请写上用户看得懂的标题；保存了能力引用的插件用 SDK `defineActionUsagesAction` 上报使用位置，能力库「已用在哪」与 `actions.usages.read` 按合同类型发现，Host 不维护名单。

配置引用按稳定插件 UUID（`provider_id`）与能力 ID 绑定（取消无意义的动作版本锁与重装失效）；所有插件在统一单扩展进程里只需声明 Manifest actions 并返回 handlers，工作流目录即可发现。用户创建工作流本身属于行为即授权，跨步骤执行前经 `UnifiedPermissionService` 轻查权限并监听手动撤权（`C-09`）。通用 schema 步骤映射仍未完成，不把该内容协议解释为所有能力都已可连线。

## 异步提交

等待模型/网络的动作按 `scheduling: "concurrent"` 执行，读快照 → 等待 → `await caller.beforeEffect()` → 版本比较提交。嵌套调用使用 `retainActionAuthority(caller, ownDefinition, caller.beforeEffect)`，同时保留外层注册、权限和生命周期约束；自己的动作可省略 `provider_id`，平台使用本次分发解析出的提供方，其他动作必须明确提供方。来源拉取还需逐来源独占，不能只把串行标记改掉。被撤权或取消后，不写失败记账；此前已发出的外部操作保留未确认状态供恢复。

### 已授权材料的提取

插件需要文字/HTML/PDF/OCR 材料时（音视频不转写，第 112 批），Host 执行的 Runtime 插件声明 `materials:read`，用 `context.services.materials.extract({ file_name, bytes }, options)`（上传的文档文件一批读出用 `readDocuments`，同属 `materials:read`）；取公开链接另声明 `materials:fetch`，用 `readSource(url, options)`（`options.allowedDomains` 可以把整次读取限在最多 20 个精确的小写域名内：首个请求、每次重定向、来源的接口、字幕与图片请求都只许这些主机，别的主机在查找和连接之前就以 `material.source.domain_not_allowed` 拒绝，列表不合格以 `plugin.materials_domains_invalid` 拒绝；不给就是所有公网主机）；`imageTextAvailable()` 随 `materials:read`，只回答本机能不能识别图片文字。读本机页面声明 `materials:fetch_local`，用 `readLocalPage(url)`（只到 `127.0.0.1`、`[::1]`、`localhost` 的 HTTP，宿主自己的端口不行）；需要再读一次用户导入的原文件，声明 `materials:original`，导入的动作里 `claimOriginal(recordKey)`，之后 `readOriginal(recordKey, { maxBytes })`、`releaseOriginal(recordKey)`，路径只由宿主入口交来、插件给不出。各项方法对本空间已启用的插件一律发出（第 113 批 P3），每次调用按动作声明的那项许可与宿主权限服务把关（读与本机写按同空间默认，`materials:fetch` / `materials:fetch_local` 只认安装或启用时记下的长期允许）；升级预检没有材料服务。只能在自己安装的、声明对应权限且 `scheduling: "concurrent"` 的动作内使用；身份、signal 和 beforeEffect 由运行时取，不从业务参数提供。上传的 Base64 用 SDK `decodeMaterialUpload` 解成已授权字节，不在插件再写校验。合同为 `contracts/services/materials`。输入已授权字节，系统解析器/原生进程归 Host；原件、SHA 引用、业务转换和引用规则留给消费者。检查 coverage 和 truncated，不能把扫描空页或截断当作全文。传递取消，异步返回后与业务写入前复查 beforeEffect。灵光的 Host 适配与 onboarding 是当前接入示例，不在插件复制解析器或绕过 Prologue 生成摘要。

For intentional document imports, use `host.pickMaterialText()` in the view and post the returned value to the plugin’s route. Set `x-molis-work-pasted-field` to the body field containing the URL. The workbench bridge forwards this header only for the exact text submitted in its own picker. Inside the action, call `materials.readSource(url)`. It returns the upstream HTTP status on a successful read and includes the status in the error details on HTTP failure. Only a direct call for that paste may read a private destination. Loopback requires an explicit loopback host with exclusively loopback answers. AI and plugin self-calls use the public-address policy. Surface the Host’s proxy configuration error so the person can change their proxy and retry.

Shelf 的 PDF 预览和 OCR 同样复用公共提取口。语言放在 `ocrLanguages`，逐行置信度读取页面的 `lines`；不能拿页平均值冒充每行置信度。用户提示与结果命名留在消费者，多选材料逐项提取，不按第一项忽略其他内容。异步提取完成后先复查原执行与输入 hash，再写结果；取消/撤权也不能被 catch 成失败成果。已终止执行的历史 running 标签不代表进程仍在运行，不自动恢复外部工作。

文档/ZIP 导入使用同一契约的 MaterialDocumentReader：Host 产出原名、格式、内容与 coverage，插件再执行编辑器/领域转换；不把 PagesBody 或产品的图片支持写入解析器。预览与提交使用同一注入端口，解析异步等待可声明 concurrent，写入仍走领域事务、幂等键和 beforeEffect。ZIP/DOCX 依赖仅归 Host，禁止插件再解析一遍或自行启动 worker。

网页捕获使用 MaterialWebsiteReader，Host 负责受限网络与同一 HTML 提取，插件保留材料命名、链接和内容组织。传递 signal / beforeDispatch，每次跳转复核派出，返回后 beforeEffect，再同步校验原对象版本后写入；不要在更早的异步检查中校验完版本便视为永久有效。Shelf 与 Artifacts 是现有消费者。失败保留链接是业务选择，取消/撤权不能被 catch 后当普通失败保存。

HTML 解析也通过既有 Host worker 生命周期执行，不能让主线程同步解析绕过网络超时。网页复用 SDK 的执行生命周期（`createExecutionLifetime`），把异步派出检查、网络和解析包含在同一取消/时限内；Artifacts 的异步 HTML 导入保留原文和自身容量合同，提交前再检查取消和权限。

导入等待网络或 worker 的动作显式声明 concurrent。端口保留 ActionExecutionContext 的 beforeEffect，不能只把 actor / validate_authority 传下去再自己查启用状态；完整检查还包含注册世代、当前权限、宿主生命周期与取消。

账号文档读取复用 Host 的连接器请求生命周期，向 Integration 传递 signal 与每次请求前的 beforeDispatch。元信息返回后读取正文、获取令牌或 OAuth 重试前仍需复查原调用；取消不能被映射成网络故障后重试。最终账号 revision 检查放在异步授权检查之后，保留最初选择的连接，不能接受读取途中重新授权的新账号。

### 跨插件调用与动作目录委托（同域默认放行）

**同分区已启用插件互调与委托调用默认以插件权限为准放行（`scope_default`，决定 70）**：插件（含工作流、定时任务、子代理等）经 `context.services.actions.directory`（`discover` / `invoke` / `check`）或 `services.actions.invoke` 调用同分区内其他已启用插件、工具、平台服务、技能或已连 MCP 时，统一由 `UnifiedPermissionService.check()` 一次裁决：

- **默认放行同域常规读写与本地操作**：彻底取消 `actions:delegate` 微权限、`capabilities.consumes` 二次白名单、目标权限重复申报、`workflow` 受众降级、`allowed_actions` 逐跳窄化链与自闭墙（self-only walls）；子代理、工作流、定时与后台任务默认继承父级与当前分区已启用能力集（绝不静默清零）。
- **只守 Bucket C 硬安全底线**：密钥隔离（`C-02`）、敏感路径与目录穿越（`C-03`）、SSRF（`C-04`）、可信调用主体 `CallPrincipal`（`C-05`）、真正不可逆外部写 `external_send`/`destructive` 确认（`C-08`；在 `check()` 第 5 步接上工作流之前，所有 `workflow` 受众的调用——流程站点、`actions:delegate` 代调、平台通知投递与演示数据初始化——直接到不了这两类动作，可用性返回 `actions.unavailable` 与一句原因，流程编辑器也不列出它们，见 S-irreversible-callers）、用户手动撤权/停用/取消经 `onRevoked` 与 `beforeEffect()` 立即中止写入（`C-09`）、跨分区/跨账号物理隔离且子级绝不越权扩权（`C-11`）。嵌套调用沿用原调用号 `call_id` 便于审计追踪，详见 `docs/system/SECURITY-INVARIANTS.md` S-43。

### 跨分区读取与统一分区（`project_reach` 已退役）

本人要在自己的页面里看到各个分区的内容（Todo 的“所有项目”），插件不再读别的分区：第 109 批起内置插件统一按分区装配、不再区分 Home 跨项目特例，旧的 `project_reach`、`projects:reach` 与 `caller.readable_project_ids` 已随第 109-3 批删除。每个分区的实例把要汇总的行写进自己库里的总览表（`overview_projection`），本人和经本人授权的个人助理经平台的 `overview.read@1` 读汇总，不唤醒任何插件（[partitions.md](partitions.md)「总览表」，S-partition-isolation）；裁决统一走 `UnifiedPermissionService`（个人空间默认不跨空间；在个人空间「空间配置」勾选的空间长期双向可用、不再按次询问）。

插件调自己的动作（`services.actions.invoke`）沿用外层调用的受众（S-73）：Agent 的调用经过插件的代码不会变成本人的；`start` 和定时器里没有外层调用，自调用按 `plugin` 受众，目标动作的 `audiences` 不放行 `plugin` 的就被拒。

### 「挂到…」：`placement_relation`

插件要让别人的对象挂到它保存的目标上（Goals 的「挂到 Goal」：把一份文档挂成某个 Goal 的输入，不复制、不移动原对象），用 `definePlacementRelationAction(关联, 角色, 能力, 版本, { kinds, title, description, permissions, audiences?, target? })` 写五个动作，每个在动作上写 `placement_relation: { relation, role }`：`list`（这个对象此刻挂在哪些目标上，同时写 `target: { kind, noun, noun_text? }`：目标的对象种类、人读的名词和它的语言键）、`bind`（挂上）、`release`（取下）、`candidates`（这里能选的目标，已挂上的标 `current`、排在前）、`create`（新建一个目标并把对象挂上去）。两端都是 `ActionSubject`，每一步都回「调用之后这个对象挂在哪些目标上」，`create` 把新建的那个放在第一个；`bind` 与 `create` 可能带 `read: { title, revision?, excerpt? }`（放置服务以本人身份读到的标题、版本与开头一段），`create` 可能带 `request_id`（同一个请求建同一个目标）。`kinds` 是能挂的对象种类，空表示本人读得到的任何对象。

放置服务（`horizontal/placement`）只读这份声明，只认平台形状的部分（类型 `molis.placement.relation.v1.<角色>`）：可挂的种类是 `list` 的 `target.kind`，不按能力 id、不点插件名；没有可用的 `list` 就没有这个关联，缺别的角色（没写或不可用）那个操作就是 `placement.target_unavailable`。一个项目里一个关联只能有一个主人、一个目标种类只能属于一个关联：两个可用的插件声明同一个关联，或两个关联落在同一种类上，放置服务的每个操作都 `placement.relation_ambiguous`，不挑一个、也不混着取。SDK 的声明检查拦下：关联名不是小写词、角色不在五个里、同一角色两个动作、缺 `list` 或 `list` 没写 `target`、`target` 写在别的角色上、字段不认识、查询与命令和角色不符、不是项目范围或不对本人开放。例子：`plugins/native/goals/src/attach-actions.ts`、`examples/plugin-sample`。

后台任务「为哪个事件办」也是一种关联（`serves`），但形状不同（任务与事件），用 `defineTaskServesAction(角色, …)` 写，工作线（`mainline.place@1`）按声明找任务的主人；放置服务不碰它。

### UI 贡献里没有 `plugin_id`

`ui.register` 与启动返回的视图写的是 `UiContributionDeclaration`：没有 `plugin_id`。贡献属于哪个插件由平台按 Manifest 填（`ui:register` 用安装上下文的插件 id，内置的用登记项的 `manifest.plugin_id`），声明里自己写了 `plugin_id`（哪怕写对了）一律被拒（`ui_host.plugin_denied`；启动返回的视图是启动失败；内置的 `registration.workbench.contributions` 里写了，工作台装配直接抛错，信息里有插件和贡献 id）；贡献 id 不在 Manifest 的 `ui.contributions` 里同样被拒。

### 用本人的服务账号发请求

只声明 `connections:use`、不写 `connections.slots` 也能加载：表示本人同意你的插件引发的事可以用到本人连接的账号（例如你的页面经动作目录转交、被调动作写了 `connections:use`），但拿不到 `services.connections`。插件要以本人身份调某个服务（如读 GitHub 通知），不自己存令牌、不让人把令牌填进插件：Manifest 声明权限 `connections:use` 和 `connections.slots`（`{ slot_id, service_id, reason }`，`service_id` 只能是平台登记了的服务，名单是 `CONNECTOR_REQUEST_SERVICES`：GitHub、Gmail、目录里发到固定地址的服务，和按租户分地址的 Salesforce、Jira、Confluence——地址是所绑账号连接时的那个站点，用 `describe(slot_id)` 读 `origin`），在自己声明了 `connections:use` 的并发动作里调 `context.services.connections.request(slot_id, { url, method?, headers?, body? })`，返回 `{ status, headers, body, authenticated }`。槽绑哪个账号只由人选（`connectors.plugin_slot.bind@1`，只对 `user`）；绑了的由宿主加凭据、插件看不到，没绑就不带凭据。一条记录一个账号时槽写 `binding: "per_record"`：人按项目为一条记录选账号（`connectors.plugin_slot.record.bind@1`），插件请求时写 `record_key`，用 `describe(slot_id, record_key)` 读有没有绑、`release(slot_id, record_key)` 在删记录时解除，不能自己绑。地址只能是该服务登记的来源之一，不能自己写 `Authorization`、`Cookie`、`PRIVATE-TOKEN` 一类收凭据的头，跳转只在该服务的来源之内跟随（离开原来源不带凭据，去别处的跳转不跟、3xx 原样交回），只读动作只发 GET/HEAD；拿到结果后、写业务记录之前照样 `await caller.beforeEffect()`。写法见 [插件开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#用本人的服务账号发请求servicesconnections)，规则与测试见 `docs/system/SECURITY-INVARIANTS.md` S-57、S-69、S-71。

缺账号（或图像生成缺密钥）时，在页面里缺的那个位置留一个空元素，调 `host.connectionNeed(place, target, { signal })`：`target` 是 `{ kind: "slot", slot_id, record_key? }`（按记录的槽带记录键，按安装的不带）或 `{ kind: "image", slot_id, base_url }`。平台在插件框外贴着这个元素画连接卡（元素的高由平台给，两档按宽度，框或页面里放空元素的滚动区比这一档矮时不超过它们能整块露出的高度；这个高度由平台量，页面不能把卡撑高，压到正文露不出约 80 px 时卡停用、只说窗口太小，所以放卡的滚动区要给它留出空间），人在卡里连好、选好账号或填好密钥；插件只拿到 `{ status: "connected", account: { label } }` 或 `{ status: "cancelled" }`，页面关了、`signal` 中止时以 `AbortError` 结束。**拿到 `connected` 后，插件自动把人刚才按下的那一件做一次**（用户 11-06 定）：用原来那一步的幂等键（同一个 `request_id`、`idempotency_key`）保证只做一次；原本有确认的（花钱、不可撤回）照原有的确认再问，原本没有的不新加；写之前照旧 `beforeEffect()`。`cancelled` 时草稿与输入不动。已经接着可用账号的目标不出卡、直接答 `connected`。例子：Feed 新加的账号来源连好后拉第一次，Images 缺密钥时在生成区出卡、连好后照同一请求接着生成。规则与测试见 `docs/system/security-invariants/S-plugin-connection-card.md`。

### 缺模型去设置、配好再回来：`host.returns`

页面上被缺模型挡住时，不链到设置地址，调 `host.returns.go({ kind: "model" }, carry, { signal })`（合同 `UiPageReturns`，`@molis-ai/molis-work-contracts/platform/ui`）：外壳在原处打开模型设置，顶上出返回条；人配好（回程主人读回模型目录，`health` 里有 `ready`）就关掉设置回到这一页，Promise 答 `{ status: "ready", carry }`；人自己回去、没配好，答 `{ status: "not_ready", carry }`；页面关了或 `signal` 中止，以 `AbortError` 结束；`carry` 不合、页面看不见、或这个窗口开不了回程时立即拒绝，设置不开或不带返回条。

- `carry` 只放名字：`draft_key`（至多 256 字）、`step`（`[A-Za-z0-9._:-]`，至多 128 字）、`object: { kind, id }`（kind 至多 64 字，id 至多 256 字）；按码点计、不许为空，上限是合同的 `UI_RETURN_CARRY_LIMITS`。返回条只在带了 `draft_key` 时说「你写的都还在」。草稿正文先写进 `host.drafts`，回程里不放正文、密钥、地址。来处（安装、界面、所在的栏）由外壳写，页面给不了。
- 页面在设置里被刷新、重建过，回来后调一次 `host.returns.arrived()`：有这一页开的回程还开着就一直等，结算后答结果，没有就是 `null`，第二次也是 `null`。只在页面看得见时认领。
- 回来以后：入口是页面上一个普通的「模型设置」按钮（没说为了哪一步）的，配好也只问一句，用 SDK 的 `renderResumePrompt`（`@molis-ai/molis-work-plugin-sdk/ui`，平台的「接着做」共用件），人点了才做，从不自动做那一步（U1）。问话放在被挡住的那一步旁边、与它同宽（Coding 是输入表单的第一行）。要等页面自己再读到模型可用才出问话（Cognia 在列表读回 `ai_available` 之后），答 `not_ready` 时清掉为这次回程写进 `host.drafts` 的那份草稿。用的是原来那一步的幂等键，原有的确认照问。
- 例子：Coding 的模型设置入口（`plugins/native/coding/src/browser/main/returns.ts`）、Cognia（`plugins/native/cognia/src/browser/returns.ts`）、工作流程连接浮层（`plugins/native/workflows/src/browser/returns.ts`，带 `object` 回来重开那条流程与浮层）。规格 `specs/draft-and-return/spec.md`，安全规则 `docs/system/security-invariants/S-return-trip-source.md` 等三条。

### 项目插件的闹钟、后台 Agent 与通知

使用 [公共后台服务](../../docs/platform/PLUGIN-DEVELOPMENT.md#项目后台调度与投递)：自己的业务记录用独立分区库，闹钟通过 `services.scheduler.join(transaction, writer)` 同笔提交；在 `background.wakeups` 声明向 plugin 开放的唤醒动作和理由。当前安装元数据用 `services.installations`，等待一轮已声明角色的 Agent 用 `services.agents.run`，同笔投递用 `services.notifications.deliver(transaction, input)`（写进平台的通知队列，由项目里声明了 `notifications.receive` 的插件接收；没有时留在队列里），提交后等待回执的 `settle()`。各自声明对应权限，不从业务输入拿身份或路径，不使用已移除的 typed Schedule 入口。

后台动态调用用 `services.actions.dependencies`（`actions:invoke`）：权限统一经 `UnifiedPermissionService` 按稳定插件 UUID 裁决（创建定时/工作流即行为即授权、默认长期有效且卸载重装不清理，零私有权限表与 TTL 胶水）；派出和提交前仅复查当前权限与取消状态，手动撤权（`C-09`）、停用或取消后立即停止写入（不写失败账）。Schedule 的 `createSchedulePlugin` 是实际消费示例，不能在宿主另开一个以插件命名的后台入口。

Choose material budgets in the plugin. The shared text port forwards complete inputs. A `knowledge.locate` caller can set `max_data_chars` and inspect `omitted` to identify a partial selection.

Notification delivery preserves the producer’s full key, title, summary and body. Ordinary document uploads keep their full contents. ZIP and DOCX decoding still checks archive expansion before handing documents to the plugin.

Declare only the result fields a caller should see. The platform preserves their complete text and checks result links against the trusted local destination. Editable choice fields and their options belong to the provider.

The installed publisher chooses its event payload. The bus validates the declared event and isolates its serialized JSON for every subscriber. Delivery remains scoped to the authorized installation and its cursor.
