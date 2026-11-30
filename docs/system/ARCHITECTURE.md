# Molis Work 系统架构

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线、`L5-01..L5-14` 物理底线与【不干涉原则 / 平台-插件彻底解耦（`S01..S22` Opt-In Manifest）】，全员插件统一为唯一 `plugin_uuid`、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），登录仍为必需（已登录后断网或登录过期只暂停同步、不锁本机数据），权限与跨能力同域默认放行收口至 `UnifiedPermissionService`（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及双轨插件宿主、`databases.project` / Home 级插件库、签名集成包、分表 `process_items` 与 `artifact_type_id + schema_version`、双套首页引擎、`horizontal/connector-host`、`horizontal/evidence`、`packages/im-ui` 与 `apps/server` 的条款仅为过渡期现役记录，将于 `113-3`～`113-8` 随代码同步收敛。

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
   Modules  Horizontal  Native / Integration Plugins（含各自私有库）
      ↓         ↓            ↓
   Storage   Adapters     Storage
（Exchange 尚未实现；Lightweight Server 只有实验实现，没有产品入口）
```

## 2. 产品概念

- `User` 是个人身份和 Personal 数据 owner。
- `Team` 是成员、权限和 Team Plugin 决策的边界。
- `Project` 是工作边界。插件通过 Manifest 声明存储。使用 `databases.project` 的插件在所属分区主库中提交事务，使用 `databases.partition` 的插件在每个启用它的分区持有独立库（`<分区根>/libraries/<库名>.db`）。待办、Pages 和 Work Brief 均采用独立库；[事实总账](../SSOT-MATRIX.md)列出各插件的主人。
- `Space` 是账号级本地/个人资产隔离边界；Home 内「个人空间」仍是保留身份的项目分区，不列为项目、不能改名或删除。
- `project_id` 是唯一的 Project identity：目录条目用它标识项目，宿主据此选择分区主库。Goals 在该库内用单行记录保存当前目标。不创造平行的 Board 产品概念。

本地 Plugin 默认个人安装、个人数据且不同步。只有用户在 Plugin 内选择“共享到某个 Team Project”后，Plugin 才把固定成果发布为可交换内容（Team 交换尚未实现）。Server 上运行的 Team Plugin 由 Team 决定安装和授权。

个人 Home 未配置同步端点时停用同步。宿主可显式启用本机联调（`http://127.0.0.1:8788`），或从可信配置选择非回环 HTTPS 来源。配置入口见 [personal-sync.ts](../../apps/local-host/src/personal-sync.ts)，地址判定见 [endpoint.ts](../../modules/sync-replication/src/endpoint.ts)。生产部署与真实双设备验收仍待完成，见[个人同步需求书](../../specs/personal-cloud-sync/spec.md)。团队同步仍在规划中。

## 3. 五类代码边界

### Module

回答“这条正式事实归谁管”。每个 Module 拥有自己的状态、规则、Repository、Query、Command 和 Event。它可以通过公开 Contract 调用另一个 Module，但不能导入对方实现或查询对方 Store。

### Horizontal Service

回答“这类技术工作怎样可靠执行”。包括连接器宿主（`horizontal/connector-host`）、定时调度与到期登记（`horizontal/scheduler`）、本机终端宿主（`horizontal/runtime-host`）、Agent 与模型运行时（`horizontal/agent-host`）以及中央账号协议与宿主会话适配（`horizontal/account`）。它可以保存 cursor、lease、retry 等技术状态，但不拥有、也不决定插件或 Module 的业务结果；跨插件的产品策略归下一类。

### 平台产品服务

回答“跨插件的产品行为由谁统一管”。目录与归属见[事实总账 §6](../SSOT-MATRIX.md#6-horizontal-services-与平台产品服务)，包括记忆（`horizontal/memory`）、放置（`horizontal/placement`）、系统搜索（`horizontal/search`）、项目资料（`horizontal/knowledge`）、呈现组合（`horizontal/surfaces`）、能力包目录（`horizontal/kit`）、主线服务（`horizontal/mainline`，事项线的读取、后台任务总表的读取与命令，第 32 批起）、Home 外观（`horizontal/appearance`）、观测采集（`horizontal/observation`）、端到端评测（`horizontal/evaluation`）、外部会话（`horizontal/sessions`）、项目自动化建议（`horizontal/automation-recommender`）、场景包（`horizontal/blueprints`）、项目首页（`horizontal/home`）、项目审批与可信决定（`horizontal/project-approvals`），以及统一工作分区基础设施证据持有账本（`horizontal/evidence`）与随本人设置（`horizontal/person-settings`）；情境排序在 `packages/kernel` 的 `contextual.ts`，是内核里的例外。它们可以持有跨插件的策略——哪些内容可以记住、对象放在哪里、搜索结果怎样按调用者权限聚合、呈现怎样按位置和对象组合、能力包怎样现算、外观怎样选择和撤销、情境里先给用户看什么——也可以保存本服务自己的机制记录，例如记忆的开关与候选、放置的关联与来源、可删除重建的搜索索引、外部会话的读取范围与归属决定、项目自动化建议偏好、平台可信决定与项目审批规则；但不拥有任何业务事实：对象事实总向所有者读取，策略不改写插件或 Module 的事实，也不替它们决定业务结果。它们的能力以系统动作登记在同一个动作目录里，情境排序是目前唯一的例外：它只给工作台自己的选区条用，只有工作台的 HTTP 传输（`/api/contextual/*`），准备输入与上报信号都经调用者自己的动作，判断只排序、不执行（2026-10-10 的日常取舍；删除条件：助理、工作流、MCP 或插件要用情境推荐时，把它做成只读的系统动作，HTTP 改为调这个动作）。代码位置暂不变动：上述服务在 `horizontal/` 下，情境排序在 `packages/kernel` 里与内核核心分开（边界由 `pnpm health:check` 守着，见 [包边界](PACKAGE-BOUNDARIES.md) §6）。

工作台另有两个[平台自带入口](../../apps/local-host/src/host-surface-list.ts)。插件创作台（`horizontal/plugin-studio`，47-1 C）拥有草稿、构建与发布记录，产出的插件走统一签名、安装和运行机制。置物架（`modules/shelf`，44B）在 Home 启动，持有个人材料与副本，始终可以从工作台打开。两者均由平台登记，无需在项目中安装。

### Plugin

回答“用户安装或打开的完整能力是什么”。Native Plugin 是随产品内置的插件，提供产品能力；Integration Plugin 把一个 Provider 的授权、Adapter、设置和 UI 绑成一个签名身份。Plugin 只消费公开 Contract，不依赖另一个 Plugin 的实现。

### App

回答“这些能力在哪个进程和界面里装起来”。App 是 composition root，不拥有 Module 业务规则。

## 4. 关键调用规则

- Query：调用目标 Module 的公开 Query API，返回强类型 read model。
- Command：调用目标 Module 的公开 Command API；只有 owner 能改变自己的正式事实。
- Event：owner 在成功提交事务后通过 Durable Outbox 发布；消费方必须幂等。
- 跨模块关系：由 Context Ledger 保存 ObjectRef 和 ContextEdge，不做跨 Store Join。
- 插件之间的交换：人要留存的固定版本进成果库（`artifacts.produces`），交给别的插件的数据是过程项（`process_items.produces`），即时查询与操作走统一动作目录。
- 技术执行：Module 或 Plugin 调用 Horizontal Capability，收到 Receipt 后再决定业务状态。
- UI：Workbench 通过 Host Client 和 UI Host 调用 Capability，不直接访问 SQLite、Node-only 实现或 Tauri command。

正常调用不需要绕统一消息总线。同步事件、重试、离线恢复和跨进程通信才使用 Durable Outbox / transport；进程内 Query/Command 走类型化 API。

八条主链路（界面、MCP、助理与 Agent、插件生命周期、后台、搜索与放置、记忆、CLI 与安装升级）逐环节的 owner、输入输出、权限、错误与事件见[调用链](CALL-CHAINS.md)；登记在案的例外在其 §10。

## 5. Goal 与成果

Goals 是内置插件，拥有 Goal 的事实；成果（Artifacts）的正式事实由 `modules/artifacts` 拥有，Host 装配平台动作提供方，工作台成果界面经动作消费。两者不是其他插件内容的主干。

- Goal 表达要持续推进和验收的结果。
- Artifact 表达人要留存、引用的固定版本，可保存、版本化、共享和重放；类型在插件 manifest 的 `artifacts.produces` 里声明。
- 引用只使用 `id + version`；版本由 owner/Plugin 递增维护。
- Artifact 类型由 `artifact_type_id + schema_version` 判断能否消费，生产者身份只做来源审计。
- 接收端没有对应 Plugin 时，Server 仍可保存和转发 opaque payload；安装兼容 consumer 后再解释（Team 交换尚未实现）。

当前本地 Goal 工作使用一套事件协议。Goals 保存意图、笔记、类型版本、报告、当前约定与要求，并决定显式收尾的完成效果；其中 Governance 职责在 Goals 插件内部保存可信用户决定与有限树提案。Native Goals 组合用例和界面，Host 提供已绑定项目、Session 身份与同库事务，MCP/Web 不另算工作状态。普通记录不要求先建立规划。

旧 Claim/Run/Evidence/Review 连同历史表、迁移与展示已于 2026-10-05 删除；Goal 历史就是事件记录加 Goals 日志。Runtime 进程和终端由 Runtime Host 与终端工作区负责。旧 Sessions 插件已下线；[外部会话服务](../../horizontal/sessions/README.md)已提供获准来源的发现与读取，各来源支持程度及后续控制能力见 [BL-177](../../specs/backlog/BL-177.md)。当前调用合同见 [Goals](../modules/goals.md) 和 [Runtime](../runtime.md)。Governance（可信用户决定与有限树提案）现在是 Goals 插件内部的职责，不是独立的模块或事实 owner：原 `modules/governance-collaboration` 的代码已并入 `plugins/native/goals`（S9-3），其职责说明见 [Governance & Collaboration](../modules/governance-collaboration.md)。

## 6. Local 与 Server

### Local

桌面、浏览器工作台、CLI 与 MCP 的正式本地入口都落到同一个常驻 Local Host，不经 `apps/server`；它是独立的实验性服务端启动器。Runtime Host 是执行服务职责，不是 `apps/server` 的别名。

Local Host 是用户真正工作的地方，组合完整 Module、Horizontal Service、平台产品服务、Plugin Runtime、Storage 和 Adapter。Desktop、Workbench、CLI、MCP 共享同一个 Host 能力，不各自维护一套业务状态。

AP2 已落地 embedded Local Host：typed Capability/Client Contract、Kernel registry、按 Project 复用的单 Runtime，以及 Web/CLI/MCP 的统一兼容装配。其中 typed 通道与 Kernel 的 typed 注册是 AP2 当时的形态，R8 已删：现在能力只经 `registerAction` 注册成动作，进同一个动作目录。一个 Home 只有一个常驻宿主（Web 服务）持有执行；stdio MCP 等其他进程经本机动作网关（`/api/internal/action-service`）转发给它。详细边界见 [`LOCAL-HOST.md`](../platform/LOCAL-HOST.md)。

AP4 已把 Desktop 的启动配方、Panel lifecycle、Capsule presentation 和 Tauri native adapter 迁入 `apps/desktop`（胶囊在第 44 批删除）。Desktop 通过 port 使用 Project/context 能力，不直接拥有 Projects Store；`apps/desktop/src-tauri/` 只保留发布配置。当前能力和未来系统通知、Keychain、App updater 的边界见 [`DESKTOP.md`](../platform/DESKTOP.md)。

### Server

当前物理结构：服务端业务源码统一在 `server/src`，包括 TypeScript 身份、接续、IM（`src/im`）和 Rust 个人同步（`src/sync`）。`server` 根目录分别用 `package.json`/`tsconfig.json` 和 `Cargo.toml`/`Cargo.lock` 管理两种语言；同步 D1 基线在 `server/migrations/sync`。启动装配分别在 `apps/server` 和 `apps/sync-worker`，并非同一个已部署的云端进程。Cloudflare 事件宏、构建和部署配置归 App；目前同步模块仍依赖 Cloudflare API，尚未抽象成跨云实现。

Server 负责认证授权、Team/Project 路由、Envelope 顺序、CAS、ACK、Cursor、Replay、Blob、Quota、Retention 和审计。它只理解 Goal/Artifact 的官方 Envelope 与平台控制字段，不解释 Plugin 自定义 payload，也不判断 Goal 是否完成。

Server Plugin 是 Team 决定安装的能力，可以有自己的私有 Store 和 Server entrypoint；它产生的可交换结果仍通过 Goal/Artifact Contract 发送给本地用户。

## 7. UI 嵌入

插件把视图声明到工作台的固定位置（slot：`navigator`、`stage`、`settings`、`island`、`side`，即目录、主区、设置、浮层、侧栏），不出自己的整页。Plugin 可以向 UI Host 声明视图、命令、Inspector、Slot 和 Embed；被嵌入的 Plugin 必须显式开放 Slot 和接受的 Contribution Contract。宿主控制位置、生命周期、权限和错误隔离，被嵌入内容不能直接读宿主 Store 或内部组件。

AP3 已把稳定文档 Shell、命名 Slot、mount 校验、浏览器资产和视觉基础迁入 Workbench / UI Host / Design System。Cutover 已将各产品页面迁入对应 Native Plugin，并将跨产品 UI 组合归 Workbench；当前实现与边界见 [`UI-PLATFORM.md`](../platform/UI-PLATFORM.md)。

## 8. 可靠性原则

- 每个业务事实只有一个 owner 和一个写入路径。
- 跨边界写入使用本地事务、Durable Outbox、幂等 Event、ACK/Replay 和明确补偿，不设计跨设备全局事务。
- Secret 只保存安全引用，不进入 Module Store、Artifact 或日志。
- 兼容 Facade 只能转发，必须记录 caller 和删除条件。
- 任一迁移阶段都保持可构建、可测试、可回滚。

### 状态与状态机

平台能力的公开取值与家族由 contracts 的[词表](../platform/STATE-VOCABULARY.md)提供。转换表和写入由事实主人维护。插件在 Manifest 申报状态，SDK 检查声明并提供转换和带授权检查的 CAS 接口。内部状态、流水账和中断恢复记录归原包或插件库。Runtime 的兑现核对和安装登记投影由[第 47 批](../../specs/post-anticorruption-roadmap/reference/batches/47.md)实现。

## 9. 端到端例子

以 Gmail 新邮件进入 Feed 为例：

```text
Gmail Integration Plugin
→ Connector Host 建立授权连接
→ Feed 插件存储层的监听记录（`ListenerHost.run`）保存 cursor/lease
→ Gmail Adapter 生成 Signal Draft
→ Feed 插件里的信号存储（`SignalsModule`）去重并保存 Signal
→ `FeedApplication.ingestItem` 写入 Feed 存储层、生成 Feed Item
→ Feed Native Plugin 在 Workbench 显示
→ 用户选择后，Feed 自己记下保存或忽略；加入 Inbox、升格为 Goal 等由 Inbox、Goals 等对应 owner 经动作接收 Command
```

每一步只改变自己拥有的事实：上面三步现在都在 Feed 插件里，各写自己存储层里的表（监听记录、信号、条目），没有谁替谁写。未来用户把某个 Plugin 结果共享给 Team 时，Artifacts/Goals 生成 Envelope，Exchange 负责可靠传输，接收方本地 Plugin 再消费内容。
