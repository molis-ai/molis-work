# Molis Work 系统架构

状态：已确认（F1）  
详细 Contract：[`specs/molis-work-architecture-reorganization/spec.md`](../../specs/molis-work-architecture-reorganization/spec.md)

## 1. 一句话结构

用户在本地产品里工作；Module 与插件各自保存自己拥有的事实（每项事实一个主人），Horizontal Service 执行可复用的技术工作，平台产品服务承载记忆、放置、搜索等跨插件的产品策略，统一动作服务让页面、助理、工作流和 MCP 从同一目录调用能力，App 负责把它们装起来。Server 保持轻量，主要做 Team 身份、交换、同步和少量 Team Plugin 执行，不复制本地产品。

```text
Desktop / Workbench / CLI / MCP（stdio MCP 经动作网关转发）
              ↓
   Local Host（一个 Home 一个常驻宿主）
   统一动作服务 · Plugin Runtime · Agent Host/Prologue
      ┌───────┼────────┐
   Modules  Horizontal  Plugins（含各自私有库）
      ↓         ↓            ↓
   Storage   Adapters     Storage
（Exchange 尚未实现；Lightweight Server 只有实验实现，没有产品入口）
```

## 2. 产品概念

- `User` 是个人身份和 Personal 数据 owner。
- `Team` 是成员、权限和 Team Plugin 决策的边界。
- `Project` 是工作边界。Home 级持久化 SQLite 统一收敛为 **4 个块**（`home/home.db`、`observation/observation.db`、`search/search.db`、`sync/sync.db`）加 `projects/catalog.db`、`server/server.sqlite`、每分区主库 `<partition>/molis-work.db` 与每分区插件独立库 `<partition>/libraries/<plugin_uuid>.db`（全线 WAL + `synchronous=NORMAL`，幂等 `CREATE TABLE IF NOT EXISTS`）；固定资产的正文是 `blobs/` 下按编号只写一次的文件，登记在 `home/home.db` 的 `asset_blobs`（`packages/storage`）。全部有状态插件通过 Manifest `databases.partition` 声明存储，按 `(plugin, partition)` 独立实例化（`databases.project`、`PARTITION_MAIN_GROUP` 与 `ProjectPluginPlatform` 已删除）；[事实总账](../SSOT-MATRIX.md)列出各插件的主人。
- `Space` 是账号级本地/个人资产隔离边界；Home 内「个人空间」是与普通项目完全同构的保留分区，落盘目录统一为 `projects/personal/`（`projects/personal/molis-work.db`、`projects/personal/libraries/<plugin_uuid>.db`），不列为普通项目、不能改名或删除。带代码的外部包同样支持装入个人空间（首次安装确认单明确提示「会在你所有项目里运行」）。
- `project_id` 是唯一的 Project identity：目录条目用它标识项目，宿主据此选择分区主库。Goals 在该库内用单行记录保存当前目标。不创造平行的 Board 产品概念。

本地 Plugin 默认个人安装、个人数据且不同步。只有用户在 Plugin 内选择“共享到某个 Team Project”后，Plugin 才把固定成果发布为可交换内容（Team 交换尚未实现）。Server 上运行的 Team Plugin 由 Team 决定安装和授权。

个人 Home 未配置同步端点时停用同步。宿主可显式启用本机联调（`http://127.0.0.1:8788`），或从可信配置选择非回环 HTTPS 来源。配置入口见 [personal-sync.ts](../../apps/local-host/src/personal-sync.ts)，地址判定见 [endpoint.ts](../../modules/sync-replication/src/endpoint.ts)。生产部署与真实双设备验收仍待完成，见[个人同步需求书](../../specs/personal-cloud-sync/spec.md)。团队同步仍在规划中。

## 3. 五类代码边界

### Module

回答“这条正式事实归谁管”。每个 Module 拥有自己的状态、规则、Repository、Query、Command 和 Event。它可以通过公开 Contract 调用另一个 Module，但不能导入对方实现或查询对方 Store。

### Horizontal Service

回答“这类技术工作怎样可靠执行”。包括定时调度与到期登记（`horizontal/scheduler`）、本机终端宿主（`horizontal/runtime-host`）、Agent 与模型运行时（`horizontal/agent-host`）以及中央账号协议与宿主会话适配（`horizontal/account`）；原连接器宿主存储（`horizontal/connector-host`）已于 `SLIM-09` 并入宿主 `apps/local-host/src/connectors/`。它可以保存 cursor、lease、retry 等技术状态，但不拥有、也不决定插件或 Module 的业务结果；跨插件的产品策略归下一类。

### 平台产品服务

回答“跨插件的产品行为由谁统一管”。目录与归属见[事实总账 §6](../SSOT-MATRIX.md#6-horizontal-services-与平台产品服务)，包括记忆（`horizontal/memory`）、放置（`horizontal/placement`，含个人空间发布给项目的发布与引用 `PublishingService`，第 111 批，决定 72）、系统搜索（`horizontal/search`）、项目资料（`horizontal/knowledge`）、呈现组合（`horizontal/surfaces`）、能力包目录（`horizontal/kit`）、主线服务（`horizontal/mainline`，事项线的读取、后台任务总表的读取与命令，第 32 批起）、Home 外观（`horizontal/appearance`）、观测采集（`horizontal/observation`）、端到端评测（`horizontal/evaluation`）、外部会话（`horizontal/sessions`）、场景包（`horizontal/blueprints`）以及项目审批与可信决定（`horizontal/permissions`）；原独立包 `horizontal/home` 已退场、证据持有账本（`horizontal/evidence`）已于 `SLIM-05` 并入 `packages/storage`（`home/home.db` `evidence_holds`）、随本人设置（`horizontal/person-settings`）与项目自动化建议（`horizontal/automation-recommender`）已于 `BLIND-28` 并入宿主 `apps/local-host/src/{person-settings,automation-recommender}/`；情境排序在 `packages/kernel` 的 `contextual.ts`，是内核里的例外。它们可以持有跨插件的策略——哪些内容可以记住、对象放在哪里、搜索结果怎样按调用者权限聚合、呈现怎样按位置和对象组合、能力包怎样现算、外观怎样选择与恢复默认、情境里先给用户看什么——也可以保存本服务自己的机制记录，例如记忆的开关与候选、放置的关联与来源、可删除重建的搜索索引、外部会话的读取范围与归属决定、项目自动化建议偏好、平台可信决定与项目审批规则；但不拥有任何业务事实：对象事实总向所有者读取，策略不改写插件或 Module 的事实，也不替它们决定业务结果。它们的能力以系统动作登记在同一个动作目录里，情境排序是目前唯一的例外：它只给工作台自己的选区条用，只有工作台的 HTTP 传输（`/api/contextual/*`），准备输入与上报信号都经调用者自己的动作，判断只排序、不执行（2026-10-10 的日常取舍；删除条件：助理、工作流、MCP 或插件要用情境推荐时，把它做成只读的系统动作，HTTP 改为调这个动作）。代码位置暂不变动：上述服务在 `horizontal/` 下，情境排序在 `packages/kernel` 里与内核核心分开（边界规则见 [包边界](PACKAGE-BOUNDARIES.md) §6，`113-2` 起由评审把关）。

工作台另有两个[平台自带入口](../../apps/local-host/src/host-surface-list.ts)。插件创作台（`horizontal/plugin-studio`）为特化 Coding Agent + 软性 Advanced Settings + 物理隔离的 Isolated Test Sandbox，拥有个人草稿与构建产物（`projects/personal/plugin-files/plugin-studio/`），产出的标准插件包走统一插件 UUID 安装、长期权限与 `ExtensionHost` 运行机制（零运行期签名与插件版本号）。置物架（`modules/shelf`）在 Home 启动，持有个人材料与副本，始终可以从工作台打开。两者均由平台登记，无需在项目中安装。

### Plugin

回答“用户安装或打开的完整能力是什么”。官方内置插件、本机自造插件、创作台生成包与外部第三方包共享同一套 SDK、独立 WAL 分区库、唯一插件 UUID 身份、按 `local_access` 权限档位隔离的 `ExtensionHost` 扩展进程（至多 4 进程，`execution: "sandbox"`，A9 追认）与 `srcdoc` iframe（零运行期签名与版本号，仅展示层可带官方标签）。同一插件可在 Manifest 里声明服务、来源、动作、设置和页面。宿主根据声明开放入口，按 `integration_id` 找到对应的来源或搜索实现。Plugin 只消费公开 Contract，不依赖另一个 Plugin 的实现。

### App

回答“这些能力在哪个进程和界面里装起来”。App 是 composition root，不拥有 Module 业务规则。

## 4. 关键调用规则

- Query：调用目标 Module 的公开 Query API，返回强类型 read model。
- Command：调用目标 Module 的公开 Command API；只有 owner 能改变自己的正式事实。
- Event：owner 在成功提交事务后通过 Durable Outbox 发布；消费方必须幂等。
- 跨模块关系：由 Context Ledger 保存 ObjectRef 和 ContextEdge，不做跨 Store Join。
- 插件之间的交换：人要留存的固定版本由产出它的插件自己保存（`services.fixedVersions`，类型在 `artifacts.produces` 声明），成果库只列出引用；交给别的插件的数据是过程项（`process_items.produces`），即时查询与操作走统一动作目录。
- 技术执行：Module 或 Plugin 调用 Horizontal Capability，收到 Receipt 后再决定业务状态。
- UI：Workbench 通过 Host Client 和 UI Host 调用 Capability，不直接访问 SQLite、Node-only 实现或 Tauri command。

正常调用不需要绕统一消息总线。同步事件、重试、离线恢复和跨进程通信才使用 Durable Outbox / transport；进程内 Query/Command 走类型化 API。

八条主链路（界面、MCP、助理与 Agent、插件生命周期、后台、搜索与放置、记忆、CLI 与安装升级）逐环节的 owner、输入输出、权限、错误与事件见[调用链](CALL-CHAINS.md)；登记在案的例外在其 §10。

## 5. Goal 与成果

Goals 是内置插件，拥有 Goal 的事实；成果库（`modules/artifacts`）拥有成果的索引行与引用，正文归产出它的插件或成果库自己，Host 装配平台动作提供方，工作台成果界面经动作消费。两者不是其他插件内容的主干。

- Goal 表达要持续推进和验收的结果。
- Artifact 表达人要留存、引用的固定版本，可保存、版本化、共享和重放；类型在插件 manifest 的 `artifacts.produces` 里声明。固定版本由产出它的插件自己保存，成果库只列出引用；本人导入的文件和从工作资产包还原的版本由成果库自己保存。
- 引用只使用 `version_uuid`；第几版由平台编，只用于分组和显示，插件不自己递增版号。
- Artifact 类型由 `artifact_type_id + schema_version` 判断能否消费，生产者身份只做来源审计。
- 接收端没有对应 Plugin 时，Server 仍可保存和转发 opaque payload；安装兼容 consumer 后再解释（Team 交换尚未实现）。

当前本地 Goal 工作使用一套事件协议。Goals 保存意图、笔记、类型版本、报告、当前约定、关系与有限树提案，并决定显式收尾的完成效果；平台级可信用户决定与项目审批规则归 `horizontal/permissions`，项目指导归 `modules/projects`，要求/证据/逐项认可归 `modules/acceptance`（**验收证据不分档**，如实显示谁报的、跑了什么、结果如何，无三档层级门槛），Goals 仅作消费方且不再使用终端（决定 77）。Native Goals 组合用例和界面，Host 提供已绑定项目、Session 身份与同库事务，MCP/Web 不另算工作状态。普通记录不要求先建立规划。

旧 Claim/Run/Evidence/Review 连同历史表、迁移与展示已删除；Goal 历史就是事件记录加 Goals 日志。Runtime 进程和终端由 `horizontal/runtime-host` 与插件 `services.terminal` 负责。旧 Sessions 插件已下线；[外部会话服务](../../horizontal/sessions/README.md)已提供获准来源的发现与读取（单开关授权、支持 `@session` 按需带入脱敏正文），各来源支持程度及后续控制能力见 [BL-177](../../specs/backlog/BL-177.md)。当前调用合同见 [Goals](../modules/goals.md) 和 [Runtime](../runtime.md)。原 `modules/governance-collaboration` 中属于 Goal 树提案的部分已并入 `plugins/native/goals`（平台审批与可信决定已独立归 `horizontal/permissions`），说明见 [Governance & Collaboration](../modules/governance-collaboration.md)。

## 6. Local 与 Server

### Local

桌面、浏览器工作台、CLI 与 MCP 的正式本地入口都落到同一个常驻 Local Host，不经 `apps/server`；它是独立的实验性服务端启动器。Runtime Host 是执行服务职责，不是 `apps/server` 的别名。

Local Host 是用户真正工作的地方，组合完整 Module、Horizontal Service、平台产品服务、Plugin Runtime、Storage 和 Adapter。Desktop、Workbench、CLI、MCP 共享同一个 Host 能力，不各自维护一套业务状态。

AP2 已落地 embedded Local Host：typed Capability/Client Contract、Kernel registry、按 Project 复用的单 Runtime，以及 Web/CLI/MCP 的统一兼容装配。其中 typed 通道与 Kernel 的 typed 注册是 AP2 当时的形态，R8 已删：现在能力只经 `registerAction` 注册成动作，进同一个动作目录。一个 Home 只有一个常驻宿主（Web 服务）持有执行；stdio MCP、命令行等其他进程经本机动作网关（`/api/internal/action-service`，常驻 Host 唯一的内部地址；管理操作、连接工具、命令行装插件、在线快照与账号连接都经它按请求体 `operation` 分派）转发给它。详细边界见 [`LOCAL-HOST.md`](../platform/LOCAL-HOST.md)。

AP4 已把 Desktop 的启动配方、Panel lifecycle、Capsule presentation 和 Tauri native adapter 迁入 `apps/desktop`（胶囊在第 44 批删除）。Desktop 通过 port 使用 Project/context 能力，不直接拥有 Projects Store；`apps/desktop/src-tauri/` 只保留发布配置。当前能力和未来系统通知、Keychain、App updater 的边界见 [`DESKTOP.md`](../platform/DESKTOP.md)。

### Server

本机身份、项目接续和讨论由 `modules/local-collab` 持有，桌面 Host 与 `apps/server` 通过公开入口装配。云端 Rust 库在 `server`，D1 基线在 `server/migrations`。Cloudflare 事件入口、构建和部署配置归 `apps/sync-worker`。

Server 负责认证授权、Team/Project 路由、Envelope 顺序、CAS、ACK、Cursor、Replay、Blob、Quota、Retention 和审计。它只理解 Goal/Artifact 的官方 Envelope 与平台控制字段，不解释 Plugin 自定义 payload，也不判断 Goal 是否完成。

Server Plugin 是 Team 决定安装的能力，可以有自己的私有 Store 和 Server entrypoint；它产生的可交换结果仍通过 Goal/Artifact Contract 发送给本地用户。

## 7. UI 嵌入

插件把视图声明到工作台的固定位置（slot：`navigator`、`stage`、`settings`、`island`、`side`，即导航、主区、设置、个人区入口、侧栏）。Local Host 只为页面提供可序列化数据。浏览器在每个位置独立的 `srcdoc` 隔离框内按需加载该插件的客户端和样式，弹层由所属页面在框内打开。Plugin 可以向 UI Host 声明视图、命令、Inspector、Slot 和 Embed；被嵌入的 Plugin 必须显式开放 Slot 和接受的 Contribution Contract。宿主控制位置、生命周期、权限和错误隔离，被嵌入内容不能直接读宿主 Store 或内部组件。

AP3 已把稳定文档 Shell、命名 Slot、mount 校验、浏览器资产和视觉基础迁入 Workbench / UI Host / Design System。Cutover 已将各产品页面迁入对应插件，并将跨产品 UI 组合归 Workbench；当前实现与边界见 [`UI-PLATFORM.md`](../platform/UI-PLATFORM.md)。

## 8. 可靠性原则

- 每个业务事实只有一个 owner 和一个写入路径。
- 跨边界写入使用本地事务、Durable Outbox、幂等 Event、ACK/Replay 和明确补偿，不设计跨设备全局事务。
- Secret 只保存安全引用，不进入 Module Store、Artifact 或日志。
- 开发前阶段（1.0.0 前）零兼容、零迁移：不设兼容 Facade，改合同或退场直接原地更新并清零 caller。
- 每次改动保持可构建、可测试（单步可回退，不靠长期双轨维持兼容）。

### 状态与状态机

平台能力的公开取值与家族由 contracts 的[词表](../../packages/contracts/src/platform/state-vocabulary.ts)提供。转换表和写入由事实主人维护。插件在 Manifest 申报状态，SDK 检查声明并提供转换和带授权检查的 CAS 接口。内部状态、流水账和中断恢复记录归原包或插件库。Runtime 的兑现核对和安装登记投影由[第 47 批](../../specs/post-anticorruption-roadmap/reference/batches/47.md)实现。

## 9. 端到端例子

构建把每个随附插件打成标准插件包，用宿主自己的包检查核过后，按包摘要展开在 `dist/preinstalled-plugins/<plugin_uuid>/<包摘要>/`；预装清单 `preinstalled.json` 列出每个包的 UUID、摘要和 Manifest。运行时只读用到的那个文件。项目和个人空间都按这份清单与已确认的安装记录判断成员关系。声明个人范围的插件可以在单个分区关闭。每个分区中，服务和动作都由同一个运行实例提供。

以 Gmail 新邮件进入 Feed 为例：

```text
Gmail 插件在 Feed 所在分区的实例（`plugins/official-integrations/catalog`）
→ Local Host 连接服务（`apps/local-host/src/connectors/`，原 `horizontal/connector-host` 已并入宿主）建立授权连接
→ Feed 插件独立分区库（`databases.partition`）里的监听记录（`ListenerHost.run`）保存 cursor/lease
→ Gmail Adapter 生成 Signal Draft
→ Feed 插件里的信号存储（`SignalsModule`）去重并保存 Signal
→ `FeedApplication.ingestItem` 写入 Feed 存储层、生成 Feed Item
→ Feed 插件 在 Workbench 显示
→ 用户选择后，Feed 自己记下保存或忽略；加入 Inbox、升格为 Goal 等由 Inbox、Goals 等对应 owner 经动作接收 Command
```

每一步只改变自己拥有的事实：上面三步现在都在 Feed 插件里，各写自己存储层里的表（监听记录、信号、条目），没有谁替谁写。未来用户把某个 Plugin 结果共享给 Team 时，Artifacts/Goals 生成 Envelope，Exchange 负责可靠传输，接收方本地 Plugin 再消费内容。
