# Local Host 与 Host Client

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：双宿主收敛为唯一 `PartitionPluginHost` + 单扩展进程 `ExtensionHost`（全员插件独立分区库，消除内置 vs 生成插件双标），6 条 `/api/internal/*` 网关已合并为唯一内部动作网关 `/api/internal/action-service`（按请求头 `x-molis-work-operation` 先认出操作、再按该操作原来的上限读请求体，各操作的检查原样保留），登录仍为必需、已登录后断网或登录过期只暂停同步不锁本机数据（`BLIND-10`），`horizontal/evaluation` 默认不随常驻宿主冷启动加载（`BLIND-26`）。
> 本文中涉及 `@1` 版本后缀、内置 vs 生成插件双标与旧多宿主装配的条款仅为过渡期现役记录，将于 `113-3`～`113-8` 随代码同步更新。

## 白话说明

DV1 的项目命令不再从 `withProject` 拿 Coordinator 或 availability：管理 MCP 与命令行（`molis-work v1`）通过宿主构造的受保护审阅管理动作端口（`apps/local-host/src/management-action-client.ts` 的 `bindStandaloneReviewActions` 与 `residentManagementActions`，本机这个人、出处 management，仅放行平台审批动作 `project.approvals.request.read@1` 与 `project.approvals.request.decide@1`；原 `goal-callers.ts` 与 CLI 写死的 7 个 Goals 命令已于第 44 批删除，插件声明的管理动作 `management_actions` 已于第 44B 批删除，链路见 `docs/system/CALL-CHAINS.md` 链 8），所以一条命令在调用记录里只留一行动作记录，不再另有 typed 能力的一行。`withScope` 只保持打开 Runtime 到响应完成的资源周期，不暴露 Store，也不把整个 callback 放进串行队列；内部具名 invoke 仍按原队列执行。Host 注册动作提供方，不再登记已退役的 Goals typed 桥。DV1 已通过复核；逐项证据见 `specs/molis-work-architecture-reorganization/dv1-validation.md`。

Goals 的项目初始化、Goal 创建、说明、结构提案与事件决定统一消费 Goals owner 的动作；Coding 的目录、约定、状态、进展与回执按动作 id 和版本调用 Goals 的五个插件动作（Goals 的合同在 `plugins/native/goals/src/contract/`，Coding 就地声明用到的字段，PG-111），原四个 typed 依赖已删除；四项受限读写要求宿主当前运行的内置实例，生成插件仍被拒绝。网页与管理 CLI/MCP 从真实调用上下文取得各自权限，不另留管理 typed 桥。管理决定的操作者固定为本机这个人，输入里的身份与出处不授予权力；出处由受保护 Host 调用者构造。插件开发改走隔离 Host 的 `developInPrivateHost`，不登记 typed 开发能力。typed 通道已删（R8）；现存宿主内服务全部以动作登记，消费者与退场按防腐线 W3-07-PR-9 核对。

Local Host 是本地产品的“总装配间”。以前 Web、CLI、MCP 各自打开数据库、创建 Store 和 Coordinator；同一个 Project 可能同时出现多份业务运行对象。AP2 把这件事收回到一个地方：入口只描述要连接哪个 Project，再通过 Host Client 调用能力。

这不是新增一个总管所有业务的 Coordinator。Goal、Project、Feed 等规则仍归各自 Module；Host 只负责把实现装起来、复用同一份 Runtime，并在关闭或重启时统一释放资源。

## 当前真实实现

- `@molis-ai/molis-work-contracts/platform/app-host`（源码 `packages/contracts/src/platform/app-host.ts`）定义 versioned Capability、Project reference、Host Client 和状态类型。
- `packages/kernel` 提供 Provider-neutral `CapabilityRegistry`；它只做注册、查找和调用，不保存业务事实。
- `apps/local-host` 按 `storage_key` 发现 Project Runtime。并发连接同一 Project 只调用一次 factory，Capability 调用按 Project 串行，关闭会等待正在使用的 Runtime。
- 装配点：`apps/local-host/src/local-host.ts`（Runtime 发现、串行队列、动作注册与调用）、`project-host.ts`（`MolisWorkLocalHost`：项目 Runtime、系统动作、插件准备、Agent 服务）、`web-composition.ts`（Web 入口的组合）。Store 与 Coordinator 只在这里创建；Web、CLI、MCP 不各自构造。
- Web 的 Feed scheduler 复用 Host 已打开的同一 Store，不再为一个 Project 额外创建第二个 writer。
- Desktop 当前通过它启动的 Web/Workbench 进程使用同一 Host，没有另建业务 Store。

## 动作客户端与宿主内服务

对外业务入口使用 `ActionClient` 调用 owner 的动作。CLI 与管理 MCP 经受保护的平台审批管理端口获取一次调用的可信管理身份（`project.approvals.request.read@1` 与 `project.approvals.request.decide@1`）；当前 Home 已登记且连接的项目交给常驻宿主，明确拒绝、取消或结果未知时不回退。未连接或未登记项目保留进程内执行。网页从其受保护入口构造本机用户身份。

`MolisWorkLocalHost.withProject` 是宿主装配的私有资源端口，复用同一 Runtime；它不授予业务调用权。`LocalHostProjectClient.invoke` 保留给 Agent、调度与工作区等宿主内服务，不能恢复已退役的 Goals 协议。`tests/typed-registry-inventory.test.ts` 对照完整装配和无工作区装配，断言装配的 Host 不登记 typed 条目；健康门禁继续禁止新增 typed 定义与注册。

项目说明（项目指导）已归平台项目服务（`modules/projects`，`projects.guidance.*@1`），不依赖 Goals；任何插件声明需要可信决定的动作（含 Goals 事件决定、目标树批准与第三方插件动作）统一先经 `POST /api/project-approvals/request` 读取原对象版本，再经 `POST /api/project-approvals/decide` 交给原动作。管理 CLI `review-request`／`review-decide` 和管理 MCP `molis_work_v1_review_request`／`molis_work_v1_review_decide` 使用同一个决定服务。入口固定本人、项目和操作出处，事务核对原审批规则和业务版本。平台保存决定，对应动作主人写入同一事务的原业务结果。

`POST /api/runtime/overview/read` accepts `kinds`, `cursor` and `page_size`. A null `next_cursor` ends the listing. Scheduled runs and background work follow the cursor through the whole authorized index. The personal task panel offers the next page on demand.

### 现存宿主内服务与生产消费者

| 家族 | 现行生产调用或声明 | 边界 |
| --- | --- | --- |
| Agent `agent.*` | Coding 的 `routes.ts`、`delegation-dispatch.ts`、`background-state.ts`；Coding、创作台、Schedule 的 Manifest 声明；Characters 的宿主提供方 `characters-host.ts`（Characters 不是插件，运行时列表与动作经组合根给的 `charactersCatalog` 端口读，不经动作） | 注册集中在 `horizontal/agent-host/src/capability-registration.ts` 与 Host 的 `agent-host-composition.ts`。全部是只给插件、不要权限的动作（PG-035、R8 第 1～4 批），身份只从调用上下文来，Coding 经 `services.actions` 调；没有 typed 条目了。助理直接消费其 Agent 服务端口，不因此算 typed 客户端。 |
| 项目工作区与设置读取 | Coding、Git 的 Manifest 与路由/动作；创作台 Manifest；`web-project-platform-routes.ts` 的设置消费（项目工作区） | 只有配置工作区端口才登记。这组五项（两项工作区、三项设置）全部有动作元数据，读取和写入都不属于 typed 通道；经旧客户端调用时也是 typed 入口转动作。 |
| Git 审阅准备与结果 | Git Manifest 与 `actions.ts` | 四项现存读/准备服务由 Host 装配，实际 Git 写入仍经审阅。 |
| Writer 目录与集成 | Coding Manifest 与 `routes.ts` | 目录、准备与集成由 Host 给当前项目的原工作区，不接受另选项目的身份。 |

这张表来自当前生产引用与调用点核查；`tests/typed-registry-inventory.test.ts` 再以完整 Host 和无工作区 Host 对照实际登记结果。表中的 Manifest 声明不单独证明运行成功。

## Single writer 的范围

DV1 的 Runtime 项目入口额外通过 `RuntimeProjectCatalogProvider.withCatalog` 消费有界公开 catalog application。该 scope 覆盖异步结果组合，成功和失败都关闭原 catalog；它不是任意名称的执行总线，也没有创建第二个 Project Store。`RuntimeProjectConnection` 只维护当前进程的连接缓存，Session 身份变化后旧连接失效，继续采用只读 resolve、同幂等 key 重试的恢复规则，不自行写绑定。Panel alias 与原生 Session 关联由 Local Host 单独组合原 Desktop/Registry API，缺 Panel 的原错误由宿主识别，其他错误不隐藏。

AP2 保证一个 Local Host 实例内，每个 Project storage key 只有一份 Store/Coordinator Runtime；多个本地入口可以显式注入并共享这个 Host。Host 关闭后重新创建，事实从 SQLite 恢复。

执行只在常驻 Web 宿主里：一个 Home 只有一个进程持有 Agent 运行锁，stdio MCP 等其他进程经本机动作网关转发（见下文「串行队列与并发声明」）。typed Host Client 本身是进程内实现；没有独立 daemon 或 Unix socket 的自动发现。CLI 与管理 MCP 对当前 Home 已登记且连接的项目走受保护常驻管理网关；未连接或未登记时才经同一 composition 在进程内打开 Host。

## 生命周期、多语言作用域与错误出口

- 同一 storage key 如果被错误映射为另一个 `project_id`，Host 拒绝连接。
- Capability ID + version 重复注册或未注册调用会给出明确错误。
- 关闭 Project Runtime 会等待当前使用者退出，再关闭 Store。
- **多语言作用域与出口统一错误转译**：请求作用域语言由 `web-locale.ts` 按 `languages.json`（`zh` / `en` / `ja` 及后续 N 语种）提供，禁止在后端服务中新增二元 `zh`/`en` 分支、固定 `Intl.DateTimeFormat("zh-CN")` / `.toLocaleString("en-US")`、硬编码中文顿号 `.join("、")` 或固定 `accept-language: zh-CN`。HTTP / SSE / WS 出口（`web-http.ts` 及各直出路由）与助理/Prologue 边界统一将结构化 `ActionError(code, kind, details)` 及账号/上游失败按请求语言转译为 `common.error.*` 温和文案，保留 `details` 与可复制的诊断编号（`call_id`），绝不向前端透传异语言报错、原始 `PrologueErrorCode`、AJV 路径或本机路径（动作输入不合合同时，内核在失败上带共用句 `common.input-mismatch.<rule>` 与字段名、上下限，出口按当前语言说清是哪一项、为什么）（同时严守不改动 `horizontal/account/src/upstream/` 上游快照）。

## 串行队列与并发声明

同一项目（以及 Home 级）的非并发调用按顺序执行，保证事务与处置的先后。代价是：处理器里等待模型或外部服务时，这个项目的其他所有操作都在排队；超过 20 秒会在 Host 日志里记一条「已占用项目的操作队列」（带动作、项目和秒数，见 `apps/local-host/src/host-log.ts`）。

- 等模型或外部服务、且只按读取时的版本提交（或本地不写状态）的动作，声明 `scheduling: "concurrent"`，在队列旁运行；门禁 `tests/action-model-scheduling.test.ts` 要求声明了 `model:invoke` 的动作都这样做，例外逐条写理由。
- 会挂起等待的能力（跟随一轮 Agent）声明 `operation: "wait"`。
- 并发动作不占队列，它调用的串行动作像别的调用一样排队等轮到自己，不能趁队列被占时插到前面；只有嵌套在已占着队列的调用里的调用，直接在这条队列上运行（排在自己的父调用后面会死锁）。Home 级队列同理。场景运行（判断场景的 `runScene`）是触发它的那次调用的一步，取那次调用的位置：并发动作里等模型的判断不占队列。
- 并发动作等完模型后，先 `beforeEffect()` 再写入，并只按读取时的版本提交；被取消、撤权、停用的调用不再写记录（Coding 开始一轮时等模型写历史摘要，模型写成或失败都先 `beforeEffect()` 再开始这一轮：`writeHistoryDigest`）。
- 并发动作替调用者等判断时，只判断这次调用自己产生的东西，不替别的生产方排空共享的待判断队列，否则会拿这次调用者的身份判断别人的事项（Feed 收取工作流内容用 `FeedApplication.ingestItemJudged`，试跑规则用 `evaluateItems`，入箱用限定条目的 `flushPendingInboxJudgments`）。
- 调用方不能自称并发：并发与否读的是注册时的描述符。
- 一个 Home 只有一个执行进程持有 Agent 运行锁；其他进程（stdio MCP 等）经动作网关转发给常驻 Web 宿主。

## 源码分区与放置规则

`apps/local-host/src` 按文件名前缀分区，不另建子目录（整体搬迁只改路径不改职责，还会打断大量测试引用）：

| 前缀 / 目录 | 放什么 |
| --- | --- |
| `local-host.ts`、`project-host.ts`、`project-*`、`managed-project-*`、`catalog-*` | Runtime、项目生命周期、项目库与目录 |
| `action-*`、`mcp-*`、`scene-configuration-actions.ts`、`local-owner-permissions.ts` | 统一动作服务的宿主侧：系统动作、授权、调用记录、MCP 网关与目录 |
| `<插件>-actions.ts`、`<插件>-native-plugin-http.ts` | 构建期组合的旧装配，第 44B 批起已没有（`tests/builtin-plugin-assembly-gate.test.ts` 的 `APPROVED_BUILD_TIME_EXCEPTIONS` 为空，最后一个 `alchemist-native-plugin-http.ts` 随旧炼金术士删除）。**不再新增**：新的内置插件经 Plugin Runtime 装配（`project-plugins.ts` 的监督器条目），HTTP 由 Manifest 声明、挂在 `/api/plugins/<plugin_id>/`，宿主里不再为它写 `<插件>-native-plugin-http.ts` 和 `<插件>-actions.ts`（下一行的舞台渲染和端口文件今天仍要写）。业务规则留在插件包里。`artifact-actions.ts`、`artifact-library-http.ts` 是平台成果库的文件（PG-077），不是插件的，HTTP 文件已按平台职责命名（T-382）。迁移计划见 [RUNTIME-MIGRATION.md](../system/RUNTIME-MIGRATION.md) |
| `project-plugin-stages.ts` | 项目页上运行中的插件的舞台：按 Manifest 声明从运行中的实例画（W5-06），Manifest 的 `ui.embedded_plugins` 里的插件按槽（`descriptor.slots`）填进父页（PG-036 C9：Coding 的目录与阅读器里的 Git、Diff）；不认识任何插件。`coding-surface.ts` 已删 |
| `characters-host.ts`、`characters-http.ts` | Characters 不是插件（CHR-1，2026-10-22，[RUNTIME-MIGRATION.md](../system/RUNTIME-MIGRATION.md) 5.4），宿主自己提供它：`characters-host.ts` 为每个项目注册 Characters 的动作提供方（`charactersActionProvider`），开一轮时由 Agent 宿主调用的 `resolveRoleCharacter`（本轮取当前内容）与 `readCurrentRole`（派发前按主人、项目、成员及原件复核，移出或删除后拒绝）也在这里；`characters-http.ts` 的 `handleCharactersHttp` 是两个角色页（设置 › 角色、项目设置 › 角色）的地址（`/api/platform/characters/…`）的门，由 `web-request.ts` 转来，每个地址按本人身份调用一个 Characters 动作；助理的角色选择器（`GET /api/assistant/characters`）同样不读成果库记录，`assistant/assistant-characters.ts` 的 `assistantRoleCatalog` 以本人的动作客户端调 `characters.roles.list@1`（原件、本项目的角色、两层默认与当前生效的角色，一次读齐），新工作没有自己的选择时调 `characters.roles.resolve@1`；助理与 Coding 只交稳定引用，起跑时由 Agent 宿主经上面两个宿主函数读取本轮内容并复核角色归属（`assistant-http.ts` 的 `roleResolvers`），宿主不为助理反向 import 任何插件的类型 |
| `connector-*`、`<服务>-oauth.ts`、`<服务>-connector.ts` | 服务连接、凭据、OAuth 与连接器驱动 |
| `agent-*`、`system-agent-service.ts`、`prologue-inference-host.ts`、`host-complete-text.ts`、`configured-models.ts` | Agent Host 装配、Home 推理绑定、模型选择 |
| `web-*` | Web 入口：请求路由、页面视图投影、设置页 |
| `installer/`、`plugin-builder/`、`judgment-rules-http/` | 自成体系的子系统 |

新文件按上表归入前缀。新插件的业务逻辑和路由在它自己的包里（HTTP 由 Manifest 声明），宿主里不新建 `<插件>-actions.ts`、`<插件>-native-plugin-http.ts`；今天仍要写在宿主和工作台里的接线（监督器条目、舞台渲染、名单）逐项列在 [扩展点清单](../system/EXTENSION-POINTS.md)，目标是由声明产生。

## 验证

```bash
node scripts/run-tests.mjs tests/local-host.test.ts
pnpm workspace:check
pnpm boundary:check
pnpm typecheck
pnpm test
```

`tests/local-host.test.ts` 固定并发 discovery、串行 Capability、身份冲突、CLI/MCP/Workbench 多入口、幂等结果、单次打开、重启恢复和旧入口禁止直接构造 Store/Coordinator。
