# Molis Work 架构 SSOT 索引

仓库红线与验证档位见 [`AGENTS.md`](../AGENTS.md)。架构只守 `C-01..C-12` 硬安全底线（[安全不变量](system/SECURITY-INVARIANTS.md)）、`L5-01..L5-16`（16 项）物理/DoS 防护（[平台常量登记表](system/CODE-QUALITY-AND-ANTICORRUPTION.md#4-registry-of-platform-constants--cl5-grounds-a7)）与不干涉/平台-插件解耦原则（[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)）；全部插件统一以唯一 `plugin_uuid`、独立 WAL 分区库（`<partition>/libraries/<plugin_uuid>.db`，个人空间位于 `projects/personal/`）、按 `local_access` 分档的 `ExtensionHost` 扩展进程（至多 4 进程，`execution: "sandbox"`，A9 追认）与按需 `srcdoc` iframe 运行（零运行期签名与插件版本号）；权限与跨能力同域默认放行收口至 `UnifiedPermissionService`（默认长期有效、卸载重装不清理，外部私人账号 Feed 条目须显式声明 Feed 读取权限）；Plugin Studio 为特化 Coding Agent + 软性 Advanced Settings + Isolated Test Sandbox。下方包表按现役 `scripts/workspace-packages.mjs`（以 `pnpm boundary:check` 实测为准，不手写静态包数）维护。

2026-09-08 Cutover 后，现有产品实现已退出旧混合目录；正式调用链位于实际 workspace 包，当前清单以 [`scripts/workspace-packages.mjs`](../scripts/workspace-packages.mjs) 为准，数量由 `pnpm boundary:check` 的 `packageCount` 输出。产品启动器已归 apps/desktop/launchers；0.1.x 的根 SDK 已于 2026-10-04 删除（用户决定），根包不导出代码。历史验收证据见 [Cutover 验证](../specs/archive/molis-work-architecture-reorganization/cutover-validation.md)，不能替代后续变更的验收。本文描述当前 owner；各阶段历史数字保留在对应验证报告，不再作为当前实现位置。

空间归属由 `packages/storage` 维护不可变元数据与 Store 绑定，`apps/local-host` 按验证后的账号选择独立 Home/Host；项目模块接收 `spaceId`，项目与插件内容继承所在 Store/Home。2026-09-30 的[空间归属切片](../specs/archive/personal-space-ownership/spec.md)验证了本地与个人空间，当时团队仅预留、尚未实现云同步。此后的个人同步已有本机联调和可配置 HTTPS 端点，生产部署与真实双设备的证据在[个人同步总纲](../specs/personal-cloud-sync/spec.md)更新；团队项目交换的边界见[架构说明](system/ARCHITECTURE.md)与[存储和交换](platform/STORAGE-AND-EXCHANGE.md)。

权威需求书：[架构需求书](../specs/archive/molis-work-architecture-reorganization/spec.md)。每项事实只有一个 owner，详细规则在下列链接维护。

Molis Work 是本地优先的 Agent OS、人机与团队协作工作台及多插件能力基座。平台是一个 Home 的常驻宿主、统一动作目录与授权、Plugin Runtime、工作台外壳、同一个 Prologue AI 运行时及跨插件协作与治理服务（主线、项目指导、可信决定、逐项认可、记忆、工作记录、外部会话等）；业务内容与事实归 Module 或插件，每项事实只有一个 owner，下列各表逐包写明。Goals 与其他项目插件同等地位（新项目不默认安装、可移除，移除后数据保留），拥有 Goal 的事实。

Goal 是 Goals 插件拥有的一项事实（§7 `plugins/native/goals`；原 `modules/goals`、`modules/governance-collaboration` 的代码已并入该包，S9-3），按[事件工作流需求书](../specs/archive/goal-event-workflow-cleanup/spec.md)收敛：事件是唯一工作协议；事件之前的 Claim/Run/Evidence/Review 历史连同表与展示已于 2026-10-05 删除（#268）。本机终端（PTY）归 `horizontal/runtime-host`，外部会话的发现、历史、控制、交接与跟进归 `horizontal/sessions`（原 Work／旧 Sessions 插件已下线，尚缺的逐工具适配见 [BL-177](../specs/backlog/BL-177.md)）。本索引的相关 owner 行已同步；早期迁移报告保留当时的实现和验收记录。

## 1. 文档各管什么

按使用、开发、发布或接续任务选阅读路径，先看[文档入口](README.md)；具体问题的权威来源按下表查。**本节是全仓「文档各管什么」的唯一权威分工表**（其他总览只作链接引用；CI 作业与阻断护栏表唯一归 [`tooling/gates/README.md`](../tooling/gates/README.md)）。本索引维护分工与事实归属，不代替各份文档的规则或验收记录。

| 问题 | 唯一权威来源 |
| --- | --- |
| 产品是什么（Agent OS、协作工作台与多插件基座）、对用户承诺什么 | [`PRODUCT.md`](../PRODUCT.md) |
| 安装、启动、维护与卸载 | [`docs/installation.md`](installation.md)（[English](installation.en.md)） |
| CLI 命令、源码构建与日常开发 | [`docs/cli-and-development.md`](cli-and-development.md)；仓库执行约束见 [`AGENTS.md`](../AGENTS.md) |
| UI、交互与组件设计 | [统一设计指南](design/DESIGN.md)统一维护设计判断、共同行为和验证方法。[设计 Skill](../skills/molis-design-ui/SKILL.md)按任务导航，[插件界面指南](../skills/molis-plugin-dev/ui.md)说明 SDK 接法。[组件板](../tooling/design-board/README.md)和[原型](design/README.md)供体验与对比，具体产品行为查对应规格和实现 |
| 模型调用、Agent、提示词与上下文 | [`docs/platform/PROLOGUE-AI.md`](platform/PROLOGUE-AI.md)；执行步骤见 [`skills/molis-prologue-ai/SKILL.md`](../skills/molis-prologue-ai/SKILL.md) |
| 发布规则、操作步骤与某次发布的范围 | [`docs/releases/POLICY.md`](releases/POLICY.md)管规则，[`CHECKLIST.md`](releases/CHECKLIST.md)管步骤；[`CHANGELOG.md`](releases/CHANGELOG.md)及各版本发布记录管变化、验证与缺口 |
| Home 里的库、文件归谁，如何备份与卸载 | [`docs/system/HOME-DATA.md`](system/HOME-DATA.md) |
| 本次重组的完整决策、范围和逐包 Contract | [`specs/archive/molis-work-architecture-reorganization/spec.md`](../specs/archive/molis-work-architecture-reorganization/spec.md) |
| 分层、部署与端到端调用 | [`docs/system/ARCHITECTURE.md`](system/ARCHITECTURE.md) |
| 允许和禁止的代码依赖 | [`docs/system/PACKAGE-BOUNDARIES.md`](system/PACKAGE-BOUNDARIES.md) |
| 概念与命名：一个概念一个名字、一个定义，旧称、界面用词与代码改名清单 | [`docs/system/GLOSSARY.md`](system/GLOSSARY.md) |
| 兼容与迁移规则（开发前阶段零迁移、零兼容、全量 v1） | [`docs/system/CONTRACT-CHANGES.md`](system/CONTRACT-CHANGES.md) 的「3. Phase one: now, no compatibility window」「4. Phase two: after the start point, read compatibility」（1.0 启用）与「6. Register」；迁移期历史见 [`docs/archive/system-migration-2026-09.md`](archive/system-migration-2026-09.md) |
| 每个包的规模、运行状态（在用 / Runtime / 构建期 / 非产品，不是下面第 2 节的状态词）和计划审查深度 | [`docs/system/PACKAGE-BOUNDARIES.md`](system/PACKAGE-BOUNDARIES.md#7-current-package-inventory) §7 的「Current package inventory」；登记唯一来源是 `scripts/workspace-packages.mjs`，`scripts/gates/package-inventory.mjs --check` 按登记表和代码按需核对（`113-2` 起不在 `pnpm health:check` 里）。每个包的成熟度（第 2 节四词）唯一写在 `scripts/workspace-packages.mjs`，各表的「包成熟度」列由 `scripts/package-owners.mjs` 逐行校验，随 `pnpm boundary:check` 跑 |
| 文件、类与函数的长度建议（不设门禁） | [`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`](system/CODE-QUALITY-AND-ANTICORRUPTION.md#1-single-responsibility-and-no-over-abstraction) §1「Single responsibility and no over-abstraction」（Size reference lines）；巨大单元门禁已在 113-2 退役，原[巨大类迁移清单](https://github.com/molis-ai/molis-work/blob/1cf64635711a88d3fd9bae99067f395e2556a688/docs/system/HUGE-CLASS-MIGRATION.md)和[门禁限值](https://github.com/molis-ai/molis-work/blob/5db2c85743262e13422f1831789bf0e4bbc52cc1/tooling/gates/limits.json)仅供回查。2026-09 的迁移历史在 [`docs/archive/huge-class-migration-2026-09.md`](archive/huge-class-migration-2026-09.md) |
| 评审截图、根目录杂项、vendored 补丁的去留 | [`docs/system/REPOSITORY-HYGIENE.md`](system/REPOSITORY-HYGIENE.md)；`.impeccable/` 不新增入库文件（`113-2` 起不再机器计数，评审时看） |
| 业务事实 Module（当前包与尚未建包的未来 owner 见 §5；插件自有的库见 §7） | [`docs/modules/`](modules/README.md) |
| `horizontal/` 下的横向运行服务与平台产品服务，当前包见 §6 | [`docs/horizontal/`](horizontal/README.md)（未单列文档的 `appearance`、`blueprints`、`code-intelligence`、`mainline`、`permissions`、`plugin-studio`、`prompts`、`surfaces` 见各自 README） |
| Plugin、存储、交换、UI 等平台机制 | [`docs/platform/`](platform/README.md) |
| Molis Work 自己联网去哪里（出站网络逐类登记：主机、触发、发出去什么、限制） | [`docs/platform/NETWORK.md`](platform/NETWORK.md)；设置页「外部连接」链到它；到 AnySearch 的出站只有 `apps/local-host/src/anysearch-transport.ts` 一条 |
| 新插件先写什么、怎么接到产品 | [`skills/molis-plugin-dev/SKILL.md`](../skills/molis-plugin-dev/SKILL.md)（Host/CLI/接入分文件）；命令与录取四问仍是 [`docs/platform/PLUGIN-DEVELOPMENT.md`](platform/PLUGIN-DEVELOPMENT.md) |
| 平台公开状态与家族 | [contracts 的公开词表](../packages/contracts/src/platform/state-vocabulary.ts)；状态环家族来自 contracts 的 UI 合同（[`ui-core-types.ts`](../packages/contracts/src/platform/ui-core-types.ts)） |
| 插件状态机声明、转换及流水账 | 声明归插件 Manifest，转换和数据归对象主人，SDK 提供共用检查；安装登记投影与只读查询（`system.state-machines`）的主人是 Plugin Runtime，从内置定义和已存发行物现读、不建表；插件生命周期这台平台状态机也归它 |
| 新增内置插件的装配路；第三方插件的本地侧载方案与现状 | [`skills/molis-plugin-dev/host.md`](../skills/molis-plugin-dev/host.md)、[`docs/system/THIRD-PARTY-PLUGINS.md`](system/THIRD-PARTY-PLUGINS.md) |
| 某次实现具体改什么、如何验收 | 对应 `specs/<task>/spec.md` 或已接受 Goal Contract |
| 查找执行中需求、现行规范与归档；接续剩余工作 | [`specs/README.md`](../specs/README.md)管分类与索引，[`specs/BACKLOG.md`](../specs/BACKLOG.md)管统一待办；排期见[路线书](../specs/post-anticorruption-roadmap/spec.md)，步骤见[需求开发流程](../specs/post-anticorruption-roadmap/reference/development-workflow.md) |
| 可执行类型、Schema 和兼容测试 | `packages/contracts` 的 public subpath；F3 自动门禁与 `packages/test-kit` 边界测试 |
| 多会话并行开发的规矩 | [`docs/system/PARALLEL-DEVELOPMENT.md`](system/PARALLEL-DEVELOPMENT.md) |
| 合同与库结构怎样变更（开发前阶段原地改 v1、零迁移零兼容；1.0 起启用阶段二） | [`docs/system/CONTRACT-CHANGES.md`](system/CONTRACT-CHANGES.md) |
| 每个包归谁、请谁评审 | 第 3 至 7 节各表的「归属」列与 `.github/CODEOWNERS`；两处都由 [`scripts/package-owners.mjs`](../scripts/package-owners.mjs) 的规则生成 |

文档冲突时，先以 `PRODUCT.md` 判断产品承诺，再以本索引找到该问题的 owner 文档；实现任务不得在自己的 Spec 中重定义模块所有权。

## 2. 状态词

| 状态 | 含义 |
| --- | --- |
| `production` | 已交付并在产品里正式使用：主路径、错误、持久化、恢复、测试和文档都已通过；本行不写未来能力。 |
| `experimental` | 功能存在但未承诺：怎么用、去留另定；行内必须写出移除或默认关闭的条件。 |
| `slice` | 目标 package 已建、已有真实实现，但只覆盖目标职责的一片；行内必须写出缺的那一片和后续 Goal/BL。 |
| `absent` | 目标物理 package 尚未创建，不参与构建或发布。 |

四个词只用于第 3 至 7 节各表的「包成熟度」格（含未来目标路径行），与「运行状态」（在用 / Runtime / 构建期 / 非产品）不是一件事。判定由人依据该行行文与迁移切片验收作出；`scripts/workspace-packages.mjs` 是判定结果的唯一写入处，`scripts/package-owners.mjs` 在 `pnpm boundary:check` 里逐行校验：真实包的成熟度格必须等于登记表的值，没有对应 workspace 包的目标路径行必须是 `absent`。

迁移期的 `legacy-mixed`、`contract-only`、`partial`、`implemented`、`retired`、`workspace-root + legacy-release` 已退役；历史见 [`docs/archive/system-migration-2026-09.md`](archive/system-migration-2026-09.md) 与 [`specs/archive/repository-anti-corruption/roadmap-2026-10-07.md`](../specs/archive/repository-anti-corruption/roadmap-2026-10-07.md)。

当前 workspace 包清单、分层与成熟度以 `scripts/workspace-packages.mjs` 为准，`pnpm workspace:check` 输出当前 `packageCount`；下表逐包列出职责、成熟度与归属，不另维护汇总数量。`modules/local-collab` 按 Module 计，`modules/`、`horizontal/` 的概念文档不等于现存包清单。仅含描述符的占位包已删除；下表的未来目标路径标为 `absent`，不参与构建或发布；`apps/workbench/src/judgment-rules` 是包内目标路径行，跟随 `apps/workbench` 的成熟度。

## 3. Apps

独立 Rust 服务端代码不计入下表的 pnpm 包数：`server/src/sync` 拥有个人同步远端事件、回执、容量、附件与保留记录，`apps/sync-worker` 只负责 Cloudflare 入口装配和部署。两者由 Cargo 与 native-checks 检查；详见 [同步模块](../server/src/sync/README.md)。本机身份与 IM 事实由 `modules/local-collab` 持有。显式共享项目的团队讨论由 `server/src/im` 在同一 Worker 的 D1 中持有，团队成员资格归 Auth。`server/src/team_access.rs` 管理跨入口撤权版本，`server/src/realtime` 的房间操作及回放正文在 D1 与授权断言原子提交，Durable Object 管理连接、调度与通知。`server/src/team-ai` 复用同一 D1 提交边界保存托管结果，调用对象按原单号对账，账务归 Billing；`server/src/ai-gateway` 在同一 Worker 上拥有 `/v1/ai/*` 平台积分托管模型网关、计量台账（`server/migrations/0005_ai_gateway.sql`）与 `AIBillingGuard` Durable Object（在途预扣续期与断流恢复，不含业务正文）。桌面宿主在账号空间缓存历史与待发消息。

| 目标 package | 负责什么 | 当前来源 | 包成熟度 | 迁移 / 实现 Goal | 归属 |
| --- | --- | --- | --- | --- | --- |
| `apps/desktop` | macOS 外壳、生命周期、Native Bridge 与无桌面窗口接续服务命令（`runServer`） | Native Bridge、Panel、菜单栏与发布工具；Tauri 配置在 `apps/desktop/src-tauri`；原 `apps/server` 已并入 `src/server.ts`，由产品 CLI 的 `molis-work server …` 组合公开 `runServer(args, ports)`（接续能力仍属实验范围） | `production` | AP4/DV4/Cutover；实际平台安装证据见验证报告 | 应用：@yijunw0212 |
| `apps/workbench` | 本地产品 UI 与页面组合 | Shell、导航、页面组合与注册 UI contribution、[右栏工具与焦点](system/CALL-CHAINS.md#side-views)、[对象移位与嵌入](system/CALL-CHAINS.md#moving-and-embedding-objects)、[原处卡片与定位](platform/UI-PLATFORM.md#in-place-cards-and-positioning)和系统工作标签。[浏览器模块与调试](../apps/workbench/README.md#where-to-read-the-code)。平台文字主人 `workbench` 的语言目录（`resources/locales/`）与各主人的词表（`src/plugin-text.ts`）。Goals 的页面由 Goals 包绘制，这里只交它外壳端口（T-116）。通用呈现边界，不拥有 Goal 完成算法，无数据库实现 | `production` | AP3/FD4/GW5/EX4/AR3/WK3/Cutover | 共享核心：@yijunw0212 |
| `apps/local-host` | 本地唯一业务 composition root、single writer、CLI 协议与能力包聚合 | 唯一项目数据库和业务装配；统一动作服务的宿主侧（能力目录合成、系统动作、逐客户端 MCP 授权、调用记录、跨进程动作网关）；可信身份与 Web/CLI/MCP 装配（原 `apps/cli` 参数与协议适配已并入 `src/cli-protocol.ts`）；AI 能力包现算聚合（原 `horizontal/kit` 已并入 `src/kit-catalog.ts`）；各插件的组合适配（注入存储位置、模型、固定版本 `services.fixedVersions` 等端口）；凭据与本机 IO | `production` | AP2/Cutover；动作服务见 `specs/action-architecture/` | 共享核心：@yijunw0212 |
| `apps/mcp` | MCP schema、audience 和 Capability 适配 | 平台工具包含项目连接与受保护的平台审阅管理入口（只读的 `review_request`）；业务能力由 Host 按动作目录合成、逐客户端授权；本人决定只在工作台页面作出，沿平台受保护入口固定原提供方与目标版本 | `production` | DV1/DV2/Cutover；#269；第 44B 批删除插件 `management_actions` 与管理 `initialize` | 应用：@yijunw0212 |

## 4. Foundation 与 Tooling packages

| 目标 package | 唯一职责 | 当前来源 | 包成熟度 | 迁移 / 实现 Goal | 归属 |
| --- | --- | --- | --- | --- | --- |
| `packages/contracts` | Module、Service、Platform 的可发布类型与 Schema | Module/Service/Platform 公开类型和 Schema；无业务或 IO 实现 | `production` | F2/F3；根入口与公开子路径（按 `packages/contracts/package.json` `exports` 核对，含页面事件登记 `platform/dom-events`、本机地址判断 `platform/loopback`、外部工具登记 `platform/external-tools`、端到端评测 `services/evaluation`、通用接收/挂接 `platform/item-intake` 以及 `services/person-settings`）与兼容门禁 | 共享核心：@yijunw0212 |
| `packages/kernel` | Capability 注册、选择、权限与生命周期骨架 | 统一动作服务核心 `ActionService`（`action-service.ts` 及同级模块 `action-service-{access,registry,execution}.ts`：定义/兑现校验、输入输出 schema、可用性、`beforeEffect` 副作用前复查与判断消费）；授权事实由 `UnifiedPermissionService` 持久保存。平台产品服务「情境排序」已随 119-2 迁到 `apps/local-host/src/contextual/ranking.ts`，边界规则见 `docs/system/PACKAGE-BOUNDARIES.md` §6 | `production` | F2、F3、AP2；`specs/action-architecture/spec.md` | 共享核心：@yijunw0212 |
| `packages/plugin-runtime` | Plugin 身份（`manifest.plugin_uuid`，目录、页面、深链与资源共用）、安装（按 UUID 加内容摘要认；同一 UUID 内容不同由本人确认替换）、grant、隔离和生命周期 | 本地 Runtime、按 Manifest 核对 `PluginContribution` 中的来源、搜索、动作和视图、持久开发状态、可撤销授权；Home 安装表与 `manifest_json` 位于 `<Home>/home/home.db`（`plugin_runtime_installs`），由 Local Host 组合当前 schema；项目库不再有安装表，分区里的启用与移除记在目录库的 `partition_plugins`；本人在分区里的「停用」记在该分区那一行（`disabled_at`/`disabled_by`），重启后仍停用、不影响别的分区；卸载与重装绝不清理统一权限服务里的长期授权；插件业务库与私有 KV（`plugin_private_values`）均落在各插件独立 WAL 分区库 `<partition>/libraries/<plugin_uuid>.db`（个人空间位于 `projects/personal/`）；不是 OS sandbox | `production` | F2、FD3、DV3；分发收口见 DV4 | 平台包：@yijunw0212 |
| `packages/plugin-sdk` | 外部 Plugin 作者使用的稳定 API 与测试入口，也是平台共用的公共运行时底座 | 统一的 Manifest、`definePlugin` 与 `pollingSource`、公开 Artifact/UI/private client 类型与动作合同再导出；执行生命周期 `createExecutionLifetime`（自有实现，内核、宿主、调度、Shelf、沙箱都从这里取）；Manifest 解析、端口与事件检查（`parsePluginManifest`，Plugin Runtime 与命令行共用这一份；插件没有版本号，没有版本比较；动作声明检查 `inspectActionDeclarations` 与同一次注册里的交叉引用检查 `inspectActionCrossReferences` 内核注册时也用，Agent 与方法、四种来源协议的检查只供这两处调用，不对外导出）；有界逐行文本比较（`compareTexts`、`splitLines`、`textDiffRow`、`alignSplitRows` 等，工作台审查界面、Coding 与 Diff 从这里取；结果与行的类型留在合同包）；动作的两个绑定函数（`bindPluginActionRoute`：HTTP 路由兑现动作，失败按错误的 kind 答；`bindOwnerPluginAction`：动作只对本机所有者开放；Plugin Runtime 路由器的拒绝同样用 SDK 的 `actionErrorResponse`）；只依赖 contracts（`public-sdk-private-dependency`）；fixture 由 Local Host 实现；界面部件三个子路径：`/ui`（字符串部件与图标名 `PluginIconName`；界面文字 `t`、`say`、`format`，语言文件与外观文件的解析，宿主的文字上下文、Plugin Runtime、CLI 的 `pack` 和 design-system 的基线用同一份）、`/browser`（DOM 工具）、`/page-globals`（页面全局与端口的类型），插件和宿主都从这里取，design-system 不转出 | `production` | F2、FD3、DV3 | 共享核心：@yijunw0212 |
| `packages/storage` | SQLite、Filesystem、Blob、事务和 migration 技术能力 | 提供 SQLite 连接、事务、原子文件写入、密文和 FTS 工具。跨分区证据持有账本与记录类型由本包维护，固定资产的正文存放处（`blobs/` 与 `asset_blobs`）和插件分区库里平台自有的固定版本表 `molis_fixed_versions`（`src/partition-library.ts`）也由本包维护，谁能读由统一权限服务决定，记忆旁表由 `horizontal/memory` 维护 | `production` | 各事实迁移/Cutover；Web Home 作用域隔离 | 平台包：@yijunw0212 |
| `packages/exchange` | Envelope、ACK、Cursor、Replay、CAS 与 Blob 交换 | 当前不存在正式 Server/Exchange | `absent` | F2；未来独立功能 Spec | — |
| `packages/sync-journal` | 同步改动日志与本人配置副本 | 要同步的 SQLite 库的改动日志、确认前缀、冲突页与正文序列化；外观、蓝图、判断规则等本人配置的同步副本；传输与同步引擎归 `modules/sync-replication` | `production` | 110-2 从 `packages/storage` 迁出 | 平台包：@yijunw0212 |
| `packages/host-base` | 本机宿主各部分共用的底层 | 宿主日志、宿主错误码、宿主进程占用的端口登记（S-44）、通往公网的两扇门（`sendPublicHttps`、`readSource`）、套接字授权与页面会话、宿主控制令牌的比对、请求所用语言的范围、报错文字、固定地址连接与系统代理的选择、读文件状态的小函数、按 Home 存的内存表的容器、外部工具的路径、宿主进程的三条事实（应用标识、所服务的 Home、原生辅助程序的位置）；工作台的词条与语言目录由宿主在文字工具加载时传入（`providePlatformText`），进程事实由宿主在 Home 解析加载时传入（`provideHostProcess`），本包不引工作台 | `production` | 62-4B-2e 从 `apps/local-host` 迁出 | 平台包：@yijunw0212 |
| `packages/ui-host` | UI Contribution、Slot、平台页面描述与生命周期 | FD4 registry/render 与 AP3 surface/Slot 挂载校验、[视图注册表](../packages/ui-host/src/view-registry.ts)、[客户端生命周期与同源可见性通知](platform/UI-PLATFORM.md#native-client-lifecycle)。[`PLATFORM_SURFACES`](../packages/ui-host/src/platform-surfaces.ts) 统一描述 Artifacts、Characters、Sessions 和 Shelf 的挂载方式与访问范围，装配分工见[包边界](system/PACKAGE-BOUNDARIES.md#workbench-and-plugin-views) | `slice` | F2、FD4、AP3 | 平台包：@yijunw0212 |
| `packages/design-system` | Token、基础组件、图标和可访问性基线 | [设计资源](../packages/design-system/resources/)（`ui-spec.json`、`skins/` 含默认 `garden-pottery@1` 与 `fonts/`，基线由 `src/baseline.ts` 与 SDK 解析器读取，`palette.ts` 输出 CSS）、主题、密度、字体、icon、`mw-*` 的样式、图标表（按 SDK 的 `PluginIconName` 逐个画）、AI 交互部件与表面终层（`craft-finish.ts`）；规范见[设计指南](design/DESIGN.md)。旧 visual-foundation 已删除；组件板 `/__ui/catalog` 已按 `BLIND-27` 迁至开发专用包 `tooling/design-board`；字符串部件的实现在 Plugin SDK 的 `/ui`（PG-055），本包依赖 SDK | `production` | AP3/Cutover；默认皮肤 `garden-pottery@1`（早期 Soft Workbench 迁移历史见 `specs/archive/soft-workbench-rollout`）；Native 包布局待验 | 平台包：@yijunw0212 |
| `packages/observability` | 结构化日志、trace、diagnostic 与安全脱敏 | 各入口零散日志 | `absent` | F2、F3、保证 Goal | — |
| `packages/test-kit` | 无业务判断的公共测试工具：包边界规则、无头 Chrome 启动与 DevTools 驱动（`/browser`）、访问本机 Host HTTP 管理接口的客户端（`/local-host-http`） | F3 boundary policy；`/browser`、`/local-host-http`（W2-11）；时钟、fake capability 与其余重复 harness 待迁移；缺片：时钟、fake capability 与其余重复 harness；后续：随 test-kit 收口迁移 | `slice` | F2、F3；后续测试基础设施 Goal | 平台包：@yijunw0212 |
| `tooling/plugin-cli` | Plugin 作者的四条命令 `create`、`dev`、`pack`、`install`（无独立 `validate`/`sign`/`pack-content`/`pack-bundled`），以及经 Host 的本地开发与安装 | `create` 生成唯一 UUID 骨架；`pack` 边检查边生成显式文件列表的 JSON bundle（安装时按 UUID 加整包摘要认）；`dev` 与 `install` 经注入的 `PluginCliHost` 使用真实 Local Host；由 `apps/desktop/launchers/cli/main.ts` 装配 | `production` | DV3；入口表见 §8 | 工具：@yijunw0212 |
| `tooling/translation-check` | 根据源码与词包快照检查界面文字 | 仓库门禁与插件 CLI 共用语法树扫描和词典检查 | `production` | 127-4c | 工具：@yijunw0212 |
| `tooling/design-board` | 开发期设计系统组件板 `/__ui/catalog` 的服务端标本与浏览器示范脚本（dev-only，不进生产/桌面打包） | 按 `BLIND-27` 自 `packages/design-system/src/board` 拆出；仅挂 `devDependencies`，由宿主在 `MOLIS_WORK_DEVELOPER_MODE=1` 下按需加载，不进 Home 安装、桌面载荷与 npm 包 | `production` | BLIND-27；组件板规范见 `docs/design/DESIGN.md` | 工具：@yijunw0212 |

`packages/contracts/modules`、`services`、`platform` 是同一个发布包的 subpath 分区，不是三个独立 npm package。

随系统发行的内容与系统技能包统一放在 [plugins/content](../plugins/content/README.md)，由宿主构建打包（声明 `system.default_state` 的包输出到 `apps/local-host/dist/system-skills/`，其余内容包输出到 `apps/local-host/dist/bundled-plugins/`）。这个目录没有独立的 workspace 包。

## 5. Modules

| 目标 package | 事实 owner | 当前来源 | 包成熟度 | 迁移 / 实现 Goal | 归属 |
| --- | --- | --- | --- | --- | --- |
| `modules/identity-team-access` | User、Team、membership、Access Decision | 占位包已删除；未来功能 | `absent` | F2；未来独立功能 Spec | — |
| `modules/projects` | Project 身份、Catalog、workspace membership（每个文件夹只读或可读写，开关存在统一权限服务；恰好一个默认工作目录）、默认位置、「最近用过」、说明文件读取开关（`project_instruction_settings`）、项目指导（`guidance_entries`、`guidance_revisions`，第 44 批自 Goals 迁入平台）、项目运行时设置（`project_runtime_settings`）与 Runtime context binding（Runtime 工作入口与 Project 的绑定、事件、目录默认绑定、setup 幂等与拒绝建议，原 `modules/private-work-context` 已并入 `src/runtime-bindings/`） | 正式 Project/Catalog、项目指导与 Runtime 上下文绑定事实（当前关联经 Ledger API 保存；旧 Session 随 SC-4 下线，现行外部会话归 `horizontal/sessions`）；Host 编排文件生命周期，Desktop 提供平台 | `production` | AP1/AP2/Cutover；旧 Catalog 已删除；第 44 批 44-2；WK1–WK3；B-4 并入 Runtime 绑定 | Module：@yijunw0212 |
| `modules/context-ledger` | ObjectRef、跨模块关系、publication、materialization | Feed / Runtime 关联、输入来源、临时重建与 Coordinator 归属审计已通过；未来 publication / 异步 materialization 未实现；缺片：未来 publication / 异步 materialization；后续：补未来能力时另立 Goal（AR2 已验收主路径） | `slice` | AR2 已验收；[验收记录](../specs/archive/molis-work-architecture-reorganization/ar2-validation.md) | Module：@yijunw0212 |
| `modules/sync-replication` | 空间同步策略、增量协调、冲突与同步状态 | 个人空间本机联调；复用 owner 适配器与持久队列，各项平台个人配置（见 `apps/local-host/src/platform-sync-catalog.ts`：外观、呈现组合、首页布局、首页自放项、提示词改写、个人蓝图、判断规则、可迁移插件偏好，以及注意事项）独立同意，默认关闭 | `slice` | F2；`specs/personal-cloud-sync/plugin-replication.md` | Module：@yijunw0212 |
| `modules/actions` | 个人/外部 Action 请求、状态和结果引用 | 占位包已删除；未来功能 | `absent` | F2；未来独立功能 Spec | — |
| `modules/acceptance` | 挂在任何插件对象上的要求、交付版本、如实记录的核对报告（验收证据不分档，无三档层级，如实展示谁报的、跑了什么、结果如何）、用户本人的认可与退回、本人附在要求下的依据（只供对照，不算核对或认可）、各轮记录（平台能力，不经 Goals） | `openAcceptance` 给出的服务（`set`、`deliver`、`report`、`attach`、`withdraw`、`read`、`decide`）、`acceptanceView`；系统动作 `acceptance.requirements.set`、`acceptance.deliveries.record`、`acceptance.reports.submit`、`acceptance.evidence.attach`、`acceptance.evidence.withdraw`、`acceptance.read`、`acceptance.decide` 由 Host 装配为 `system.acceptance`；六张表存在项目库中，与可信决定同库同事务，Goals 与助理后台任务均为消费方。缺片：个人范围 | `slice` | `specs/proactive-assistant/spec.md` §7.3.1、`specs/archive/agent-approval/spec.md` §3.5；验收证据不分档 | Module：@yijunw0212 |
| `modules/artifacts` | Artifact、版本、类型、内容引用、原件与 provenance | 成果库只存索引行和引用（过程项照旧在行里存内容）：主人自存的版本只有索引，从主人重建、不随成果库同步；本人导入的文件和从工作资产包还原的版本，正文和超过 6 MB 的原件是 `system.artifacts` 名下的资产，放在 `blobs/`；本模块不声明 Home 存储。平台提供方和生产者声明由 Host 装配，工作台成果界面走动作消费 | `production` | AR1 已迁 Core；AR3 切换现有结果入口 | Module：@yijunw0212 |
| `modules/shelf` | 平台部件 Shelf（`system.shelf`）：个人置物架材料、副本任务、Hash、本机抽字结果与右栏 Shelf 界面 | Home 下 `shelf/` 副本；由运行时作为平台部件托管（`HostSurfaceRegistration`，无安装记录、不进插件目录），路由 `/api/platform/shelf/…`；项目结果只经 `services.artifacts` 读；不写项目 Goal / Artifact；[macOS 桌面壳](../apps/desktop/adapters/tauri/src/main.rs)已接入轮盘和热键 | `slice` | Shelf 工作台切片；真人划选、Finder 拖放与系统文件选择器见 [BL-014](../specs/backlog/BL-014.md) | Module：@yijunw0212、@jingxusandra-gif |
| `modules/characters` | 个人角色原件（去版本号、保存即生效，谁能改由统一权限服务 `asset:edit:character:<id>` 决定），项目成员、节覆盖、默认、项目里关掉了哪些插件角色（角色本身归插件声明）与模板采用回执；角色动作处理器与本人绑定、本机导入逻辑（角色不再是插件，Host 用它登记动作提供方，「设置 › 角色」是 Host 的设置节，界面在 `apps/workbench/src/characters/`） | 按本人及项目分区，表位于 `<Home>/home/home.db`（`charactersOwner.tables` / `CHARACTERS_STORE_BASELINE`）；角色指令的正文由 `horizontal/prompts` 保存，与角色记录同一事务。Artifact 持有另行发布的成果；Agent Host 启动一轮时读取当前内容并核对执行权限。任务与设置使用同一个角色抽屉 | `slice` | `modules/characters/README.md` | Module：@yijunw0212 |
| `modules/judgment-rules` | 判断规则（保存即生效）与一次判断记录 | 函数库、来源/去向/映射、判断落库；个人规则定义可选同步 | `production` | `specs/archive/functions-system-capability/spec.md`；`specs/archive/functions-product-authoring/spec.md`；`specs/archive/functions-independent-authoring/spec.md`；事件去向动作范围 `specs/archive/function-scene-action-scope/spec.md` | Module：@yijunw0212 |
| `modules/local-collab` | 共享身份、设备、项目访问、HTTP、SSE 与接续回执；聊天领域在 `src/im` | 右栏「讨论」页签的后端：本地宿主在 `/im` 挂载它的群聊（`apps/local-host/src/im-server.ts`），库是 Home 里的 `server/server.sqlite`；这是在用、还会迭代的功能（spec §1，2026-10-08「右栏『讨论』页签与 IM 代码」）。`apps/desktop/src/server.ts`（原 `apps/server`）是同一份实现的本地可部署启动器；所有业务读写调用现有 Action Host，不启动模型运行时。该决定要修的三处账目均已落地：库 `server/server.sqlite` 已登记进 Home 数据表（`docs/system/HOME-DATA.md` 3.4：必备份，`uninstall --purge-user-data` 清除 `server/`，普通卸载保留）；包的归类已改成业务包（`scripts/workspace-packages.mjs` 里记作 `module`，按 Module 规则检查，包括 `moduleRepositoryExports` 不许它的入口导出 Repository 或 Store）；宿主不再直接读它的表（`im-server.ts` 已于 W2-06 改走 `ContinuityService.projectOwner`） | `production` | [IM 项目讨论](../specs/archive/project-discussion/spec.md) · [历史说明](../specs/archive/molis-work-im/spec.md) | Module：@yijunw0212 |
| `modules/automation` | Trigger、Rule、Automation Run 与产生的 Action Request | 占位包已删除；未来功能 | `absent` | F2；未来独立功能 Spec | — |

每个 Module 的 API、事件和非职责见 [`docs/modules/`](modules/README.md)。Module 之间只通过公开 Capability Contract 调用，不导入彼此 implementation 或 Store。`modules/execution`（历史 Claim、Run）与 `modules/evidence-verification`（历史 Evidence）已于 2026-10-05 连同表、合同与展示删除（#268），事件工作流是唯一的工作协议；项目文件引用由 `apps/local-host/src/artifact-document-import.ts` 读取当前工作区。

## 6. Horizontal services 与平台产品服务

| 目标 package | 提供的技术能力 | 当前来源 | 包成熟度 | 迁移 / 实现 Goal | 归属 |
| --- | --- | --- | --- | --- | --- |
| `horizontal/scheduler` | 分区到期登记与精准冷唤醒（`DueRegistry` / `DueTimer`） | Home 块 `home`（`due-registry` 表）与单一 `DueTimer`（第 106 / 113-4 批；已删旧 `services.scheduler` / `background.wakeups`），按 `(plugin_uuid, partition)` 冷唤醒对应插件并回调 `onDue`；重复规则与固定间隔也由它保存并自动排到下一次（第 125 批，日期运算在 `packages/plugin-sdk/src/recurrence.ts`）；超过 `RUN_MISSED_GRACE_MS`（10 分钟）记过期、不补跑（决定 88 D14） | `production` | `specs/archive/schedule-plugin/spec.md`、`specs/unified-partition-plugins/spec.md` §6.1 | 横向服务：@yijunw0212 |
| `horizontal/attention` | 等本人处理的事：把各主人的条目读成一份，本人怎么处理的（`attention_dispositions`），以及两者在设备之间的同步 | 2026-12-26 从 `apps/local-host` 迁出（用户 2026-12-24 定）；条目本身归主人插件分区库 `molis_attention_entries`。装了哪些插件、有没有权限、哪个文件是它的由宿主查好交进来（`apps/local-host/src/attention-owners.ts`）；`services.attention`、页面路由留在宿主 | `production` | [Attention](horizontal/attention.md) · [关注条目规则](modules/attention-resumption.md) | 横向服务：@yijunw0212 |
| `horizontal/assistant` | 本人的助理：对话与每一轮、给这一轮什么、能用哪些动作，转交出去的活和回来以后接着做，以及能撤销的改动记录 | 117-2 从 `apps/local-host/src/assistant` 迁出；表在 Home 块 `home`（[`ASSISTANT_HOME_TABLES`](../horizontal/assistant/src/assistant-tables.ts)）。宿主在 `apps/local-host/src/assistant/` 把账本、权限、终端、账号和安装记录交给它；页面路由与绘制、只有宿主能盖的印记、连接卡留在宿主 | `production` | [117-2](../specs/post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-2) | 横向服务：@yijunw0212 |
| `horizontal/notifications` | 告诉本人的每一条：一次只记一条、按档位显示、了结就撤、旧内容到期清掉；本人为每种选的档位、安静的时候、以后再说、横幅只给一个窗口 | 125-3a 新建；表在 Home 块 `home`（`NOTIFICATION_HOME_TABLES`）。平台自己有哪几种、谁在什么时候说、页面列表留在宿主（`apps/local-host/src/notifications/`）与工作台 | `slice` | [125-3](../specs/post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-3) | 横向服务：@yijunw0212 |
| `horizontal/runtime-host` | 本机终端（PTY）进程的启动、接入、写入、缩放、结束与有限回放（插件经 `services.terminal`（`terminal:run`）起终端，底层 PTY 由本包宿主；对象工作终端层已按决定 77 删除） | PTY server host；旧 Codex 会话适配器与路由随 Sessions 插件下线删除。现行来源适配器与外部会话控制归 `horizontal/sessions` | `slice` | WK2 已迁 Host/Adapter；WK3 已迁产品编排；第 44 批 44-4 | 横向服务：@yijunw0212 |
| `horizontal/agent-host` | Agent Runtime 注册、能力矩阵、启动授权与副作用 Review 队列 | Prologue 为主执行引擎（文字/结构化/图片/判断推理、Agent 轮次、外部 MCP、任务板、子代理、检查点、后台命令与等待），没有第二个执行引擎（`claude` 命令行适配器已于 2026-10 删除，外部 Agent 运行时按口径暂缓）；同一 Home 只有一个执行归属（`.molis-runtime-owner.db` 锁）；审查队列；唯一直接依赖 `@prologue/sdk` 的包 | `production` | Plugin Platform v2；`docs/platform/PROLOGUE-AI.md` | 共享核心：@yijunw0212、@jingxusandra-gif |
| `horizontal/code-intelligence` | 一个文件夹的代码智能：按文件类型按需起语言服务器，查定义与引用，写入审阅前格式化并检查，报告已装的语言，按本人允许隔离下载缺的服务器 | `createCodeIntelligence`；给模型的话由调用方传入（Agent Host 的登记提示词），本包不依赖 `@prologue/sdk`；使用方是 Agent Host 的轮次扩展和 `apps/local-host` 的 `@` 选择；原在 `horizontal/agent-host/src/code-intelligence/`（第 62 批 62-4B-2a 搬出） | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2) | 横向服务：@yijunw0212、@jingxusandra-gif |
| `horizontal/browser` | 宿主驱动的浏览器：每个 Home 一个 Chrome（DevTools 协议），页面、搜索引擎，以及读与操作页面显示的内容（侧栏浏览器与各 AI 的界面读取） | 62-4B-2e 从 `apps/local-host/src/browser` 迁出；HTTP 路由、WebSocket 与本人对站点的决定留在宿主（`apps/local-host/src/browser/`） | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2)（62-4B-2e 第三步） | 横向服务：@yijunw0212 |
| `horizontal/computer` | 宿主提供的电脑操作：把本人或 AI 的桌面动作交给原生辅助程序的桌面与驱动、回合与记录、哪些应用碰不得、动作越出目标时的拒绝 | 62-4B-2e 从 `apps/local-host/src/computer` 迁出；HTTP 路由、WebSocket、装配、记录的文件来源、设置（权限服务里的授权）和调模型的风险判断留在宿主（`apps/local-host/src/computer/`），原生辅助程序留在 `apps/local-host/native/computer` | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2)（62-4B-2e 第四步） | 横向服务：@yijunw0212 |
| `horizontal/voice` | 语音输入：一次听写从开始到出文字，录音只在内存里，用本机识别还是本人选的转写服务 | 120-2 新建；页面连接、设置路由、本人的选择（权限服务里的一条授权）、经 Agent Host 发送与目录条目 `voice.status.read` 留在宿主（`apps/local-host/src/voice/`），录音与离线识别的原生程序在 `apps/local-host/native/voice`，界面在 `packages/design-system`（`voice-parts.ts`） | `production` | [120-2](../specs/post-anticorruption-roadmap/reference/batches/120.md#batch-120-item-2) | 横向服务：@yijunw0212 |
| `horizontal/materials` | 读本人带来的材料：文件、网页与粘贴的链接读成文字，对话附件，插件可再次读取的原件，最近用过与每份材料的来处 | 62-4B-2e 从 `apps/local-host` 迁出；材料面板的动作、宿主入口作证的部分（`material-entry.ts`）与已装的站点读取器（`material-site-readers.ts`）留在宿主，原生 PDF／文字识别程序留在 `apps/local-host/native/materials` | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2)（62-4B-2e 第五步） | 横向服务：@yijunw0212 |
| `horizontal/installer` | 把产品装到这台电脑、接上本机的编程工具、让网页入口常驻、再干净地卸下来，以及发行用的程序包 | 62-4B-2e 从 `apps/local-host/src/installer` 迁出；宿主在 `apps/local-host/src/host-installer.ts` 一处造出安装器并交齐它要的东西，网页入口的健康检查与端口占用检查、Home 数据清单和连接凭据留在宿主 | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2)（62-4B-2e 第六步） | 横向服务：@yijunw0212 |
| `horizontal/connectors` | 本人与外部服务的连接：账号与它在插件、项目里的用处，登录、等待与续期，带账号发出的请求，MCP 服务和它带来的工具，以及插件 Manifest 对服务的声明 | 62-4B-2f 从 `apps/local-host/src/connectors` 迁出；宿主在 `apps/local-host/src/connector-host.ts` 一处把自己交给它，正在运行的插件的登记（`integration-registry.ts`）、HTTP 路由与设置页、可随请求发出的已存文件、首次使用时等待登录的流程留在宿主 | `production` | [62-4B-2 范围校准](../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4b-2)（62-4B-2f） | 横向服务：@yijunw0212 |
| `horizontal/models` | 本人设好的模型：供应商与钥匙、这次用哪一个、备用与判断用的模型、等待时长、价格、连接检查，以及单次文字调用和发送前后的核对 | 从 `apps/local-host` 迁出；宿主在 `apps/local-host/src/model-host.ts` 一处把自己交给它，设置页路由、给插件的模型服务（`plugin-model-service.ts`）、团队 AI（`team-ai.ts`）、生图、判断问题的提问与解析（`judgment-model.ts`）留在宿主；运行时与重试在 `horizontal/agent-host` | `production` | [分包规则](system/PACKAGE-BOUNDARIES.md) | 横向服务：@yijunw0212 |
| `horizontal/appearance` | 一个 Home 的外观选择与最近使用语言 | `home.db` 的 `appearance_selection`（精确选择与个人同步日志，最后写入为准）；正式外观可选同步；`config/ui-locale.json` 给没有页面的工作。定义由 Design System 发布，动作合同在 `platform/ui` | `slice` | [第 16 批 B1](../specs/font-and-skin-system/bc-runtime-contract.md) | 横向服务：@yijunw0212 |
| `horizontal/account` | 中央账号协议与 Host 会话适配；身份和商业事实由 Auth 持有，本地身份与 Home 不变 | 固定中央客户端、可信环境、持久会话、邮箱/手机认证及 Google/GitHub 回跳；资料与商业管理页面待后续任务 | `slice` | `specs/unified-account/spec.md` | 横向服务：@yijunw0212 |
| `horizontal/knowledge` | 项目资料：项目里所有 Agent 共用的资料查找与读取（卡片、分节、按节读原文、逐行查找），经系统搜索找、向对象主人读，用调用者的授权 | `KnowledgeService`；系统动作 `knowledge.list/search/outline/read/grep/glob` 由 Host 与系统搜索同处装配；不保存正文；内置 Agent 在项目里默认持有（可在对外接入撤销） | `production` | `specs/archive/project-knowledge/spec.md` | 横向服务：@yijunw0212 |
| `horizontal/mainline` | 主线服务：拥有本人在每个项目里的事项、排列与装进关系；按各来源的声明现读事项线、后台任务与会自己跑的任务 | `readWorkLine`、`gatherWorkEvents`、`readWaiting`、`placeTask`、`readBackgroundTasks`、`runBackgroundTaskCommand`；系统动作 `mainline.line.read`、`mainline.read`、`mainline.items.*`、`mainline.groups.edit`、`mainline.switch`、`attention.waiting.read`、`mainline.place`、`background.tasks.read`、`background.tasks.command`、`automatic.read/stop/hold`、`objects.open` 由 Host 装配为 `system.mainline`；事件、任务与对象的内容仍由各主人读取；Home 块 `<Home>/home/home.db`（`MAINLINE_HOME_TABLES`）只存轻量事项的名称、引用、分组与排列（含装进关系） | `slice` | `specs/work-mainline/contract-design.md`、`specs/work-line/contract-design.md` | 横向服务：@yijunw0212 |
| `horizontal/prompts` | 提示词：平台、插件和本人写给模型的每一段文字的登记、本人改写与历史、取有效正文（指令与数据分开）、回复语言、用量 | `PromptRegister`、`openOwnPromptTexts`；Host 在 Agent 定义旁装配；Home 块 `<Home>/home/home.db`（`PROMPT_HOME_TABLES`）只存本人的改写、历史、用量与自写正文，随包的正文不入库；本人的改写可选同步 | `production` | [决定 74](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)；`docs/platform/PROLOGUE-AI.md` | 横向服务：@yijunw0212 |
| `horizontal/search` | 系统搜索：经动作目录发现插件的搜索来源、维护可重建索引、按调用者权限聚合结果 | `SearchService`；系统动作 `search.query/open/status/rebuild` 由 Host 装配；索引持久化在 storage 适配；不读插件私有库，唯一例外是总览索引（第 106 批）以只读连接读分区库里插件申报的总览表 `molis_overview_rows`，不起插件、按读者裁决、平台盖分区与安装章 | `production` | `specs/archive/system-search/spec.md`、`specs/unified-partition-plugins/spec.md` §6.1 | 横向服务：@yijunw0212 |
| `horizontal/memory` | 平台记忆：个人与项目记忆的开关与策略、确定性写入门、召回编排、候选、最近变动与撤销、界面信号计数 | `MemoryService`；系统动作 `memory.*` 由 Host 装配；正文、版本、删除与隔离在 Prologue Memory（经 Agent Host）；旁表（记事、待办与遗忘决定、开关、归属）归本包的 `src/storage/`；不调用模型 | `production` | `specs/archive/memory-system/spec.md` | 横向服务：@yijunw0212 |
| `horizontal/observation` | 采集层：把手动操作、动作调用、AI、工作流、定时与后台执行逐条记成工作记录，带证据快照、覆盖登记、历史查询、统一汇总、用途开关（含 `statistics`）、保留／清理与评测样本留存；分清真实、模拟、历史导入与新变化 | 三条写入路（kernel 结算出口、服务 `ObservationSink`、系统动作 `observation.report`）与读取／汇总／管理／留存公开动作（`records.query`、`records.summarize`、`evidence.get`、`evidence.list`、`coverage.get`、`settings.get/set`、`preferences.read/write`、`space.get`、`cleanup.preview/apply`、`holds.put/release/list`）；表在 Home 块 `<Home>/observation/observation.db`（`OBSERVATION_HOME_TABLES`，无版本，每批借用一次），证据加密存放；全局设置「工作记录」与「设置 › 用量」（统计受 `statistics` 用途开关约束，模型价格与本机免费口径由宿主经 `ObservationEnvironment.modelBilling` 注入「设置 › 模型」`ModelPrice`，本包不存价）按需消费公开动作 | `slice` | `specs/observation-collection/contract-design.md`；`specs/observation-collection/evaluation-path-design.md` | 横向服务：@yijunw0212 |
| `horizontal/blueprints` | 场景草稿、采用预览、逐项记录与撤销 | `system.blueprints`；Home 块 `<Home>/home/home.db`（`BLUEPRINTS_HOME_TABLES`）保存原请求和主人回执，个人草稿可选同步；打开的插件、Skill 状态、角色、设置值和内容都归各自的主人 | `slice` | `specs/scene-and-page-contract/spec.md` §7 | 横向服务：@yijunw0212 |
| `horizontal/evaluation` | 端到端工作评测：消费采集层公开动作读取真实工作记录、证据快照、覆盖与样本留存，运行冻结样本判定、六阶段对比、隔离回放、临时空白 Home 测试台批量评测轮次、内置题库与自建题目草稿、人工复查追加及按调优／独立验证分桶的指标汇总 | `EvaluationService`；系统动作 `evaluation.samples.put/list/remove/draft`、`evaluation.runs.execute/get/list/compare`、`evaluation.rounds.start/stop/resume/get/list`、`evaluation.reviews.record`、`evaluation.metrics.summarize`、`evaluation.experiments.record/decide/list` 由 Host 在打开「设置 › 评测」或显式启用时按需装配，内置题库（[题组清单](horizontal/evaluation.md)）与临时空白 Home 测试台（`apps/local-host/src/evaluation/host.ts`）；表在 Home 块 `<Home>/observation/observation.db`（`EVALUATION_HOME_TABLES`，按调用借用、不常驻），只经公开 `observation.*`（`use: "evaluation"`）读取采集层、不回写历史记录与业务表 | `slice` | `specs/observation-collection/evaluation-path-design.md` | 横向服务：@yijunw0212 |
| `horizontal/permissions` | 平台可信决定、项目审批规则与统一长期权限服务（`UnifiedPermissionService`） | `home/home.db` 的 `permission_grants` 表及项目库内的原决定与规则历史；由 Host 在受保护入口提供权限和同库事务；原动作 owner 负责实际提交及结果 | `slice` | [授权需求 §3.6](../specs/archive/agent-approval/spec.md#36-可信决定) | 横向服务：@yijunw0212 |
| `horizontal/placement` | 放在哪里：对象的位置、访问范围、按插件 `placement_relation` 声明的通用挂接关联与移动后的位置索引 | `PlacementService`；系统动作 `placement.describe/spaces/related/locate/link/unlink/move/copy/convert/attach.*` 由 Host 装配；`PublishingService` 与 `placement.publish.*`、`placement.references.*`：个人空间的一版发布给了哪些项目、项目里的引用指向哪一版，写在各分区主库的 `push_*` 表；关系写 Home 块 `<Home>/home/home.db`（`PLACEMENT_HOME_TABLES` / `CONTEXT_LEDGER_HOME_TABLES`）；对象事实总向所有者读；移动/复制经插件放置协议 | `production` | `specs/archive/work-placement/spec.md`；第 44 批 44-1 | 横向服务：@yijunw0212 |
| `horizontal/surfaces` | 确定呈现组合与本人的位置纠正 | 第 15 批已交：组合只引用主人字段和动作，纠正表在项目库，本人持久纠正可选同步，Host 装配与拒绝路径，项目首页、插件挂载位、讨论与「等你」接入；第 62-3 批已交操作面候选（动作、MCP 工具与技能，现读主人目录，不存）；还缺「接着做」（第 21／28 批）、助理组合（第 64 批）与 `task` 规则，见对应批次与 [BL-surface-composition-review-followups](../specs/backlog/BL-surface-composition-review-followups.md)；本人验收见 [BL-surface-home-acceptance](../specs/backlog/BL-surface-home-acceptance.md)，IUI-20 复测见 [BL-surface-home-performance](../specs/backlog/BL-surface-home-performance.md) | `slice` | `specs/surface-composition/spec.md` §2、§3、§14 | 横向服务：@yijunw0212 |
| `horizontal/sessions` | 外部会话：在用户打开的读取范围内发现本机与已连接远端 AI 开发工具的会话，只读历史正文、归属到项目、供个人搜索与个人助理单轮受控读取，不导入正文；本人可以给会话发消息、停止、交接，并放到任务板上跟进 | `SessionsService`；系统动作 `sessions.*`（`system.sessions`）由 Host 装配；各工具的历史适配在 `src/adapters/`，运行 Claude Code、Codex 的协议驱动、Codex 读取协议和会话文件读取在 `src/tools/`；可执行文件核对、只读命令、环境、连接器、权限与模型由 Host（`apps/local-host/src/sessions-ports.ts`）接入；表在 Home 块 `<Home>/home/home.db`（`EXTERNAL_SESSIONS_HOME_TABLES`），只存索引、目录缓存、读取范围、项目 AI 读取开关、归属决定与归属建议；不存对话全文，标题/建议短引文除外；十个来源适配器（Codex、Claude Code、Gemini CLI、Pi、GitHub Copilot Coding Agent、Droid、Qwen Code、Qoder、Kimi Code、MiniMax Code），其余登记表条目如实报未实现或工具未提供；本人验收见 [BL-b34-sessions-acceptance](../specs/backlog/BL-b34-sessions-acceptance.md) | `slice` | `specs/sessions-rebuild/spec.md`；`specs/sessions-rebuild/contract-design.md` | 横向服务：@yijunw0212 |
| `horizontal/plugin-studio` | 插件创作台：从一句需求生成插件；平台能力，不是插件（第 47 批 47-1 C，用户 2026-11-22），助理拼一套时缺的插件在这里补（2027-01-02，决定 166，原 2026-10-27 定为场景组装的创作入口） | 见下文「插件创作工作台」；不进插件目录与项目插件成员，外壳按平台宿主界面名单画它；按决定 70/71（`113-5`／`114`）重塑为特化 Coding Agent，草稿归个人层、插件无发布版本；缺片：整体体验与端到端交付（用户 2026-10-27 反馈至今未完整跑通），包含新能力创作与助理拼一套时来补插件，Alchemist 为落地场景；后续：BL-377 | `slice` | `specs/plugin-builder-upgrade/spec.md`（旧实现证据：`specs/archive/plugin-builder/work-items/studio-v3/spec.md`） | 横向服务：@yijunw0212 |

本节 29 个包包括横向运行服务、平台产品服务与跨分区设施，以及插件创作台（见[系统架构 §3](system/ARCHITECTURE.md)；原 `connector-host`、`automation-recommender`、`person-settings`、`kit` 已并入 `apps/local-host`，`evidence` 已并入 `packages/storage`，`home` 已删除）：`scheduler`、`runtime-host`、`agent-host`、`code-intelligence`、`browser`、`computer`、`materials`、`installer`、`connectors`、`voice`、`models`、`account` 是 12 个横向运行服务，保存 cursor、lease、retry 等可恢复的技术状态；`agent-host` 另外保存下面列出的 Agent 配置、工作授权和审查决定。`prompts`、`memory`、`placement`、`search`、`knowledge`、`surfaces`、`mainline`、`appearance`、`observation`、`blueprints`、`evaluation`、`sessions`、`permissions`、`notifications`、`attention`、`assistant` 按职责属于 16 个「平台产品服务与跨分区设施」（目录暂留在 `horizontal/` 下），可以持有跨插件的策略和本服务自己的机制记录（提示词的登记、本人改写与用量、放置的关联与来源、记忆的开关、候选与撤销、可重建的搜索索引、采集层的记录与覆盖登记、场景包草稿与采用回执、端到端评测的冻结样本与判定记录、外部会话的读取范围与归属决定、统一长期权限表与项目审批规则、通知与待处理处置、助理对话与交办记录）。另加 `plugin-studio`（第 29 个包），拥有创作台自己的草稿与构建产物。情境排序（`apps/local-host/src/contextual/ranking.ts`，已于 119-2 迁出 kernel）同属平台产品服务。两类都不拥有 Goal、Signal、Action 等插件或 Module 的业务事实；外部会话的正文与运行状态始终归原外部工具。

**观测采集层与评测服务已登记在上表**（`horizontal/observation` 与 `horizontal/evaluation`，成熟度均为 `slice`）：`observation` 只拥有观察记录本身、证据快照、覆盖登记与缺口、用途与保留设置及样本留存，原始业务内容、正式状态及对象身份仍归对应插件或服务；历史证据不产生第二份可编辑事实，清理只删记录与无引用快照、不连带删业务内容。第 28 批已随 #2059 合入写入面，第 29 批接入历史查询与证据读取、用途与跨项目边界（S-observation-records）、暂停／恢复、自动与手动清理、空间占用与容量提醒以及全局设置「个人 → 工作记录」界面；第 30 批接入评测样本留存（`observation.holds.*`）与独立评测服务（`horizontal/evaluation`）。评测与主动助理经公开能力消费同一事实，分别负责效果判断和工作建议，不各建采集链；实施沿后续演进计划 C 轨。

成果库的浏览、嵌入与文档导入界面属于 `apps/workbench/src/artifacts/`，不登记 Plugin；动作提供方仍为 `system.artifacts`。PG-077 已随 #1633 合入 main：提供方为平台的 `kind: "system"`，`plugins/native/artifacts` 旧包已删；本人验收仍待完成（见 `specs/archive/repository-anti-corruption/privileges.md` PG-077）。

## 7. Plugins

| 目标 package | 产品能力 | 当前来源 | 包成熟度 | 迁移 / 实现 Goal | 归属 |
| --- | --- | --- | --- | --- | --- |
| `plugins/native/goals` | Goals 内置插件（普通项目插件，新项目不默认安装、可按需添加与移除，移除后数据保留）：拥有 Goal、关系与工作事件历史；原 Goals 与 Governance 模块并入本包的 `src/module/` 与 `src/governance/`（S9-3） | 当前事件意图、约定、报告及事件与 Journal 组成的历史；项目指导、可信决定与审批规则、要求与认可均已归平台能力，Goals 仅作消费方；Goals 不再用终端（决定 77）；目录直接读当前状态；页面与按需样式（`goals.css`）由包内绘制，Workbench 只交通用外壳端口，不按插件名开私路 | `production` | GW/DD/EX/Cutover；事件工作流收敛；第 44 批收口插件同等地位 | 插件：@yijunw0212 |
| `plugins/native/inbox` | Inbox 一级入口与 Attention 处置 UI | 目录/详情只读 Attention；完成/忽略走 setStatus；`inbox.next` 沿用 Functions 绑定与显式重判，建议成稿/核查不自动执行；Host 将选中 Feed 材料交给 Pages，收据归 Pages，文稿可返回材料；Inbox 独立登记舞台入口，Feed 单独提供材料投影 | `slice` | `specs/archive/inbox-feed-plugin-split/spec.md`、`specs/archive/functions-system-capability/spec.md`；`specs/archive/feed-inbox-pages-loop/validation.md` | 插件：@yijunw0212 |
| `plugins/native/risk` | 项目风险：记录、关联、进展与总览 | 风险记录、关联对象、进展时间线，列表、读取器、搜索、呈现与首页概况；复查由 Schedule 的一次性对象任务承载，到点开一段普通对话，风险不调 AI；Goal 的顾虑可引用风险。缺片：RISK-06 的历次结果与采纳（[BL-risk-review-history-adopt](../specs/backlog/BL-risk-review-history-adopt.md)）；RISK-05/06/09 的本人验收 | `experimental` | `specs/archive/risk-plugin/spec.md` | 插件：@yijunw0212 |
| `plugins/native/work-brief` | 项目简报与个人简报：现在怎么样、要你处理什么、下一步 | 简报及其版本、每句的依据、人工修改、待处理的提案、下一步的处置、固定版本（发成成果）、个人事项汇总；定时简报的节奏、写好的每一期、正在写和没写成的，以及读不读五样私人内容（时钟归 `services.due`，写的那一轮归助理）；别的插件的内容只经它们公开的概况、读取器和动作读，不存副本；首页上的开头几句话经概况的 `lede` 交给平台首页；缺片：决定卡（39-2 的受保护入口已就位，卡本身待做）、living page／使用回顾／交互式报告页等后续片 | `experimental` | `specs/work-brief/spec.md` | 插件：@yijunw0212 |
| `plugins/native/schedule` | 定时：到点在后台做一件事 | 本人写给助理的定时（到点开一段普通对话，无人看着的那一轮只读），每次运行一行，并在「自动」页经 `automatic.*` 统一查看和启停各插件会自己跑的任务；其他插件的定时各自用 `services.due` 与 `onDue`（原 `schedule_operations` 已按决定 126 ⑩ 删除）；时间与重复规则归 `horizontal/scheduler`，对话归助理，人用的日程与提醒归 Jelly 与 Todo（第 125 批） | `slice` | [`batches/125.md`](../specs/post-anticorruption-roadmap/reference/batches/125.md) | 插件：@yijunw0212 |
| `apps/workbench/src/judgment-rules` | 系统能力服务的判断编辑器：创建、保存生效、可选试跑 | 通过 Host 系统动作调用 modules/judgment-rules；判断模型沿用本人模型设置；用途按 `judgment_uses` 声明派生，Feed 捕捉与首页判断已真实消费；入口在「设置 › 判断规则」，也可从「全部能力」进入 | `production` | `specs/action-architecture/spec.md`；`specs/archive/functions-independent-authoring/spec.md` | 共享核心：@yijunw0212 |
| `plugins/native/pages` | Pages 一级入口：本机文档 | 库、ProseMirror 内核、块备注、正文批注与持久评论线程（含助理回复与引用锚点）、卡、通用放置挂接与平台转换（决定 123）；外部文件预览/批量导入与幂等收据；由宿主的按分区装配在每个启用它的分区（个人空间与项目）各起一个实例，库在分区根的 `libraries/<plugin_uuid>.db`，写作模型（经 Prologue）、成果与上传文件读取来自 Runtime 服务，材料快照与幂等生成收据归 Pages；对外只经动作目录与逐客户端授权 | `production` | `specs/archive/pages-plugin/spec.md`；`specs/archive/plugin-outbound-mcp/spec.md` | 插件：@yijunw0212 |
| `plugins/native/form` | Forms 一级入口：本机问卷 | 建题、预览填写、提交与结果；另有显式「AI 拟题」（经 Prologue 文字模型）；对外只经动作目录与逐客户端授权 | `production` | `specs/archive/creative-tools-plugins/spec.md`；`specs/archive/plugin-outbound-mcp/spec.md` | 插件：@yijunw0212 |
| `plugins/native/dataset` | Dataset 一级入口：本机数据表 | 行列编辑、CSV 导入导出、版本回滚；另有显式「AI 拟列」（经 Prologue 文字模型）；对外只经动作目录与逐客户端授权 | `production` | `specs/archive/creative-tools-plugins/spec.md`；`specs/archive/plugin-outbound-mcp/spec.md` | 插件：@yijunw0212 |
| `plugins/native/ppt` | PPT 一级入口：本机演示稿 | 多页大纲（可按文字、AI 整理或 Pages 文档生成）、主题色、图片与数据图表（图表只在本人刷新时更新）、预览、JSON 与 .pptx 导出；对外只经动作目录与逐客户端授权 | `production` | `specs/archive/creative-tools-plugins/spec.md`；`specs/archive/plugin-outbound-mcp/spec.md` | 插件：@yijunw0212 |
| `plugins/native/lingguang` | 灵光一级入口：收想法与随手记的唯一处（[决定 146](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-146) ⑧） | 快记、导入文件与读取链接成灵感、接收别处转来的内容、流式列表、丢掉确认、「复制内容」；头脑风暴对话经 Prologue 文字模型，未配置模型时如实显示不可用；不写 Goal/Artifact；动作经逐客户端授权对外 | `production` | `specs/archive/lingguang-plugin/spec.md` | 插件：@yijunw0212 |
| `plugins/native/todo` | 待办一级入口：用户需要推进的事项的正式管理位置 | 个人与项目待办（先记录后归属）、五种状态与归档、截止/计划/提醒三种日期、来源与形成原因、关联、修改记录与撤销、视图/搜索/批量；各分区独立库 `<分区>/libraries/<plugin_uuid>.db`；动作只处理所在分区的待办，“所有项目”只给本人界面；Todo 负责整理提示、提取校验、候选批次及采用写入，宿主提供模型调用，Assistant 可发起整理并跟进 | `production` | `specs/archive/todo-plugin/spec.md` | 插件：@yijunw0212 |
| `plugins/native/feed` | Feed 一级入口和处置 UI | Sources/Feed 流水、同步与 promotion；支持研究库发布包接收；用户显式配置规则可自动加入 Inbox，需复核保留原因；Feed 管理 Source、Signal 与 Feed，命中出站规则时由 Feed 在自己的事务里创建注意事项，平台汇总读取并记录处置，捕捉的消息经 `services.fixedVersions.fix` 存成 Feed 自己的固定版本，成果库列出引用；Feed 材料与注意事项各有独立投影 | `slice` | FD/Cutover、`specs/archive/inbox-feed-plugin-split/spec.md`、`specs/archive/function-scene-action-scope/spec.md` | 插件：@yijunw0212 |
| `plugins/native/coding` | Coding 插件：会话、轮次、计划、报告、变更集、独立工作树与助理执行方接入 | Plugin Runtime 托管；执行经 Agent Host/Prologue；执行报告存成会话（`coding_session`）的固定版本（`coding.report.v1`），成果库列出引用，计划、变更集、图与目标上下文是 Coding 自己的过程项；通过 `coding.*`（会话、轮次、计划、变更集、工作树、执行方协议、对象读取、搜索与成果预览等，原跨会话手动委派与并行写入已按决定 126 ② 删除）对外 | `production` | `specs/coding-plugin/spec.md` 第 0 节；后续 `next-requirements.md` | 插件：@yijunw0212、@jingxusandra-gif |
| `plugins/native/git` | Git 工作区变更与提交草稿（Coding 家族） | Runtime 托管；`git` 经平台给的受限版本控制执行器运行（`services.vcs`，宿主 `plugin-vcs-*.ts`，子命令白名单，S-git-plugin-command-scope），仓库读取、暂存、提交、独立工作树与成果整合是 Git 自己的 `git.*` 动作（109-2 起，原宿主的 `projects.workspace.git.*`、`projects.workspace.writers.*` 已删）；要人审查的四种操作由 Git 声明 `review:git-index`、`review:git-operation`、`review:git-worktree`、`review:git-integration` 并经 `services.reviews` 发起，审查卡片的文字是 Git 自己的语言文件，来源会话与轮次由平台核对（`vcs.source_*`，Git 答 `git.writer.*`）。插件经 SDK 解析 porcelain v1、把每处改动发布为可对比的变更集。不指定文件夹时 Git 看默认工作目录，写只在可读写的文件夹里，只读文件夹写不进（`projects.directory_read_only`，拒绝旁「改成可读写」）；默认位置还没建时目录库答 `not_created`，Git 答「不是仓库」且不建它（SSC-24）。接受一次 Coding Run 的改动不经 Git：主工作区里的每次写入先由人审查，独立工作树里做的改动经 Git 的整合审查回到主工作区 | `production` | `specs/archive/coding-workbench-repair/spec.md` | 插件：@yijunw0212 |
| `plugins/native/diff` | 对比界面：同一处理三种输入（Coding 家族） | Runtime 托管；输入是平台资料服务（`system.materials`，宿主 `system-materials-actions.ts`）固定的两个快照、Coding Run 准备的变更集、Git 工作区里的改动；变更集过程项类型 `workspace.changeset.v1`（按决定 107 `#50` 采用中性名） | `production` | `specs/archive/coding-workbench-repair/spec.md` | 插件：@yijunw0212、@jingxusandra-gif |
| `plugins/native/issues` | 个人问题的原始描述、类型、上下文与版本 | 分区实例拥有 `<分区>/libraries/<plugin_uuid>.db`；页面、助理与 MCP 经同一组分区动作 `issues.*`；连接和授权由 Host 提供 | `production` | `specs/archive/issue-home-v0/spec.md` | 插件：@yijunw0212 |
| `plugins/native/images` | 个人生图与项目生成记录 | 分区实例独占图片任务库与图片文件；生图经宿主授权的连接 | `production` | `specs/archive/images-plugin/spec.md` | 插件：@yijunw0212 |
| `plugins/native/jelly` | 日历（随手记在灵光） | 各分区独立持有 `libraries/<plugin_uuid>.db`，包含日程、循环与分类 | `production` | `specs/archive/jelly-plugin/` | 插件：@yijunw0212、@jingxusandra-gif |
| `plugins/native/cognia` | 个人知识库（现行 native 版） | 见下文「Cognia 个人知识库」；Cognia 2（生成插件方向）需求书未实施 | `production` | `specs/archive/cognia-plugin/spec.md`；`specs/archive/cognia-plugin/v2/spec.md` | 插件：@yijunw0212 |
| `plugins/native/workflows` | 工作流：把任何插件的能力、交给 AI、判断和等人看串成一条，记录每次运行 | 能用的能力从动作目录发现，不登记名单；步骤幂等、中断复用原结果；由宿主的按分区装配在每个启用它的分区各起一份，经 `actions:delegate` 以调用者本人的身份调各步的动作，不放宽调用者的授权；自己开始的那次用 `workflow:<插件 UUID>:<id>` 的身份，只能用本人在平台卡上点过头的动作；对外发送只在平台的发送卡上由本人点头 | `production` | `plugins/native/workflows/README.md`；`specs/action-architecture/spec.md` 工作流程节；`specs/archive/repository-anti-corruption/spec.md` W5-01-WORKFLOWS | 插件：@yijunw0212 |
| `plugins/official-integrations/catalog` | 官方集成（唯一的包）：连接器目录、文档导入，以及 GitHub、Gmail、RSS 三个服务（D5-07 并入） | 目录条目、Notion 等 OAuth 与文档导入；GitHub Device OAuth、研究库与账号呈现；Gmail OAuth、scope、历史游标；RSS 目录、自定义 RSS 与 YouTube 频道；账号检查经 `connectors.account.read`；各服务的插件 UUID 不变，Manifest 只在代码里（用户第 100 条） | `production` | `specs/archive/connector-method-directory/spec.md` | 插件：@yijunw0212 |
| `plugins/native/actions` | Actions 一级入口 | 占位包已删除；未来功能 | `absent` | F2；未来独立功能 Spec | — |
| `plugins/native/automation` | Automation 一级入口 | 占位包已删除；未来功能 | `absent` | F2；未来独立功能 Spec | — |

所有内置插件都随应用自带，官方身份只认应用自带的清单（UUID 加内容摘要），没有签名；没有常开插件（Shelf 是平台部件），Goals 与其余项目插件同等地位（新项目不默认安装，可按需添加或移除，移除后数据保留）。Plugin 之间不依赖 implementation：能力经共同动作目录调用；人要留存、引用的固定版本由产出它的插件自己保存（类型在 `artifacts.produces` 声明），成果库只列出引用，本人导入的文件和从工作资产包还原的版本由成果库自己保存；交给别的插件的数据是生产方自己的过程项（`process_items.produces`），经端口与动作交换；其余事实留在各自插件的库里。

### 已删除的接入

- Casebook 已于 2026-10-10 按用户决定删除（宿主里的子系统、`/casebook/v1/` 通道、5 个 typed 能力、项目库的 5 张表），以后重做；当时的说明在 [`specs/archive/casebook-plugin/spec.md`](../specs/archive/casebook-plugin/spec.md)。

## 8. Tooling、入口和发布面

| 入口 | 当前 owner / 状态 | 交付边界 |
| --- | --- | --- |
| plugin CLI 与示例 | tooling/plugin-cli；examples/plugin-sample | 公开 SDK `create` / `dev` / `pack` / `install` 四命令（无独立 `validate` 或 `sign`）→ 本地安装 → Artifact/UI；样例不进生产 workspace |
| workspace / npm | 根 scripts 调用 App-owned 构建与打包工具 | `pnpm workspace:build` 按依赖顺序构建输入或产物已变化的包，跳过构建记录仍有效的包；`pnpm build:clean` 强制整体重建。发布包包含必要内部 JS 和资产，消费者安装原生依赖；不独立发布私有包 |
| CLI / MCP / Web bins | apps/desktop/launchers/cli/main.ts、apps/desktop/launchers/mcp/server.ts、apps/desktop/launchers/web/server.ts | 只保留启动环境/stdio/资源路径与公开 App 入口；无业务 SQL 或状态机 |
| Desktop / Tauri | apps/desktop + apps/desktop/src-tauri | App/DMG/zip、bundle、ad-hoc codesign、本地安装/恢复；Developer ID、公证和公开发布不在本期验收承诺内 |
| 界面设计 Skill | [skills/molis-design-ui](../skills/molis-design-ui/SKILL.md) | 为界面任务选择阅读和验证路径。与插件开发 Skill 同目录，设计正文只在 `docs/design/DESIGN.md` 维护 |
| Plugin 开发 Skill | skills/molis-plugin-dev | 随 npm / Home 发布；不自动挂 Runtime 接入；本仓库 `.cursor/skills` 与 `.agents/skills` 链接同一份正文 |
| CI / vendor | .github/workflows、vendor；App-owned 发布工具 | `ci.yml` 的 `Verify` 汇总包边界与 workspace 校验、健康门禁、原生与 shell 检查、动作与插件合同、安全不变量、产品子集和密钥扫描；PR 选择、合并队列与 main 复用规则见 [并行开发 §3](system/PARALLEL-DEVELOPMENT.md#3-merging)。产品全量（含浏览器用例）由 `full-suite.yml` 分片运行，macOS 专有用例在本机补，触发与本机执行约束见 [§5.1](system/PARALLEL-DEVELOPMENT.md#51-subagents-and-concurrent-agents)和 [§7](system/PARALLEL-DEVELOPMENT.md#7-the-full-suite-in-ci)。vendor 的来源、版本、许可证、SBOM 保留；发布包排除 `vendor/prologue-sdk/*.tgz` |
| 文档 | 本索引与对应 owner 文档 | 当前位置以此表为准；迁移期记录见 [`docs/archive/system-migration-2026-09.md`](archive/system-migration-2026-09.md)，阶段性验收保留历史，不代表未来能力落地 |

## 9. 变更规则

1. 新增、删除或改名 package，必须先更新本矩阵与架构 Spec。
2. Module owner、公开 Contract 或依赖方向变化，必须有明确决策，不能在代码搬迁中顺手改变。
3. 每个包的成熟度或目标能力变化，同时更新对应 Module/Service 文档与本矩阵的状态；成熟度只写第 2 节四个词之一。
4. 标为 `slice` 或 `experimental` 的包不得被 UI、CLI、MCP 或 Plugin Runtime 宣称为已交付的正式功能。
5. 旧 owner 从登记表与本矩阵退场（删行或并入别的包）前，先确认 caller 清零且每次改动可构建、可测试（`1.0.0` 前零兼容、零数据迁移，不设兼容 Facade；`1.0.0` 后演进归 `REL-4`）；本矩阵不保留过渡词。
6. 第 3 至 7 节各表的「归属」列（角色与评审账号）和 `.github/CODEOWNERS` 由 `scripts/package-owners.mjs` 的规则生成，不手改。新增、删除、改名 package 或换负责人后，改规则并运行 `node scripts/package-owners.mjs --write`；`pnpm boundary:check` 检查每个工作区包恰有一行、「归属」列与规则一致、CODEOWNERS 与规则一致。未建包的行（`absent`）归属写 `—`。「包成熟度」列由 `scripts/workspace-packages.mjs` 写、同一个检查逐行核对：真实包必须等于登记表的值，没有 workspace 包的目标路径行必须是 `absent`（`absent` 行不参与构建）。CODEOWNERS 只请求评审，不改分支保护（`specs/archive/repository-anti-corruption/spec.md` §1，2026-10-02、10-07；成熟度词表 2026-10-25，W5-15）。

## Skill 包、目录和范围设置

| 责任 | Owner | 唯一事实源 |
| --- | --- | --- |
| 技能包身份与安装状态 | Plugin Runtime / Host 包存储 | 当前安装记录（UUID 加整包摘要）与留存的包；同一 UUID 内容不同由本人确认替换；没有第二份 Skill 注册表 |
| 技能声明和正文 | 提供技能的插件 | Manifest 的 `methods` 和已校验正文/资源（无运行期签名、无技能版本号、无 `SKILL_LIMITS` 业务条数上限，仅守 `[L5]` 物理护栏）；内置声明由原注册提供 |
| 平台模块的场景方法 | 各平台模块（个人助理、Shelf） | 主人在 `apps/local-host/src/agent-definitions/host-methods.ts` 自己登记，正文在 `apps/local-host/methods/`、`modules/shelf/methods/`；技能目录列为宿主自带内容（`host:<owner>`，默认仅手动）；角色、场景装配与单次指令按 `SkillRef` 引用 |
| 当前范围的目录与读取 | apps/local-host 的 Agent definitions | `system.skills` 的目录、导入、已知答案、试用与来源动作，每次投影安装、声明与授权；仅手动允许本轮点名及宿主冻结的角色、场景引用。停用和本轮禁用优先于装配 |
| 场景选用的技能 | apps/local-host 的 Agent definitions | `home/home.db` 的 `skill_scene_bindings` 保存场景、范围、技能引用与版本。`skills.scenes.set` 校验后写入。分区可继承全局、清空或独立设置，只有当前可用的场景参与装配 |
| 技能自动/仅手动状态、接受后的使用记录 | apps/local-host 的 Agent definitions | `<Home>/home/home.db`（`AGENT_DEFINITIONS_HOME_TABLES`，幂等建表无版本升级段）的 `skill_settings`、`skill_uses`、`skill_cases`、`skill_lineage`；用户 2026-12-11 裁定，推翻 R22；设置按分区（含个人空间）优先、本人 `home` 次之、包默认值最后，使用记录按调用分区记；卸载删除状态、保留历史 |
| 随系统自带的技能包 | 宿主构建产物 | `plugins/content/<包>/pack-content.json` 写 `system.default_state`（第 113 批 SLIM-09 统一归入 `plugins/content/`）；构建产物 `apps/local-host/dist/system-skills/`；不安装，和安装包共用同一目录。`plugin-development` 包的正文由 `skills/` 经 `skill-sources.json` 在构建时生成，正文只在 `skills/` 改 |
| 自己写的技能 | 每范围一个内容包 | 两个固定 UUID（`SKILL_AUTHORED_PLUGIN_UUIDS.project`／`.home`，`packages/contracts/src/services/skills.ts`）；正文与声明在内容包，`skill_settings` 只存状态；认主只看 UUID，谁能修改由统一权限服务的 `asset:edit:skill:<id>` 决定（本人可以，Agent 与插件不能） |

助理和 Coding 都只读这一份目录（第 09 批）：Coding 旧的方法发现、安装和 Prologue 存储里的 `molis-coding-method` 已删，不迁移。

技能目录是 Agent 定义登记的扩展，不是新建的 `horizontal/` 服务包：技能和角色装配同属插件声明给 Agent 的东西，开关与用量也落在它的库里；另起一个服务包就要再读一遍安装状态、再存一份状态，成了第二份事实。提示词与角色指令正文归独立横向包 `horizontal/prompts`（[决定 74](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)），系统自带技能包在 `plugins/content`；技能目录不在那里。

## AI 能力目录

| 责任 | Owner | 唯一事实源 |
| --- | --- | --- |
| 本人在项目里的事项、分组、顺序、先做哪件、当前事项、装进的引用，以及本人定下的两件事项谁先做 | `horizontal/mainline` | `home/home.db` 的 `mainline_*` 表（`MAINLINE_HOME_TABLES`）；引用对象仍由其主人读取 |
| 事项线怎样读：按类型发现项目里的事件登记方、逐个现问，事件在哪一翼、排第几、线上显示什么状态 | `horizontal/mainline` | `mainline.line.read` 现读事件和状态；事项本身的容器与排列存在主线库 |
| 一件工作的各项要求、每次交付的版本、逐项如实记录的核对结果（验收证据不分档，如实展示谁报的、跑了什么、结果如何）、用户本人的认可与退回（平台能力，Goals 与助理后台任务均消费） | `modules/acceptance` | 项目库内的五张认可表，与可信决定同库同事务，除对象表外只追加；每项此刻的状态由 `acceptance.read` 从记录现算，不另存；对象归它的插件，证据正文归成果库与 Agent Host，这里只存引用 |
| 事项和事项的关联：哪两件、哪一种、依据什么 | `horizontal/mainline`（`relationsAmong`） | 平台找到的不存，`relations.find` 每次从工作记录、任务板和装进关系现算；助理提的存在主线库的 `mainline_suggestions`，只有它写的原因和两处原文的位置与校验值，原文每次从对象现读；本人的答复存在 `mainline_links`，停下来等本人定先后的改动存在 `mainline_intents` |
| 事项页那条线的先后：现在先做哪件、哪些到时会来找人 | `workPathOf`（`packages/contracts/src/services/work-line.ts`） | 不存任何东西；页面和主线服务用同一个函数，从读到的事件、任务、排列、本人排的先后（`mainline.read` 的 `orders`，存在 `mainline_links`）和放一放的记录算出来 |
| 个人空间里看到的各项目的事项 | 各项目自己的事项线；给外面看的那一份由 `apps/local-host/src/project-lines.ts` 读 | 与项目列表同一份（`project-arrival` 里的 `ProjectLine`），`mainline.elsewhere.read` 只读；哪些项目只看「跨空间使用」的设置。不同项目之间的关联由本人按下检查才找，只存在个人空间（`mainline_suggestions`），显示前现读原文 |
| 本人在助理对话里定过的事、助理补的一句 | `horizontal/assistant`（`StoredRound.path`） | 随那一轮对话存；作为 `along_the_way` 事件报给事项线，只有本人读得到 |
| 打开的页面上「什么在等你」 | `apps/workbench/src/browser/attention-store.ts` | 每次 `/api/attention` 的回答留一份，底栏、事项页、通知清单和右侧的批准卡都从这里读 |
| 任务为哪个事件办 | 任务的主人（用 `defineTaskServesAction` 写的部分，`placement_relation` 关联 `serves`） | 主人自己的记录。带 `to` 时 `mainline.place` 只按声明找到主人并让它记下，自己不记；带 `item` 时主线库写自己的装进关系 |
| 后台任务总表怎样读：按类型发现项目里的任务提供方、逐个现问、核对每一行；命令执行前重读提供方、只认它仍给出的那一条 | `horizontal/mainline` | 不存任何东西，每次由 `background.tasks.read` 现读；任务的事实在各提供方 |
| 按安装来源、内置项和自建角色归集，计算条目归属与导出范围 | `apps/local-host`（`src/kit-catalog.ts`） | 不存任何东西，每次由 `kit.catalog.list` 现算；不建注册表 |
| 技能、插件角色条目，提示词条目 | apps/local-host 的 Agent definitions；提示词在 `horizontal/prompts` | 上报动作读同一份登记 |
| Character 条目 | `modules/characters` | 它自己的上报动作 |
| 工具条目（全部 Agent 工具） | `horizontal/agent-host` | Agent Host 的工具全集，多个来源共用一个工具时，工具目录只列一次；谁真能用由角色的工具名单决定 |
| MCP 条目 | 项目 MCP：`horizontal/agent-host` 的 MCP 库；连接带的：连接器；对外的：对外接入 | 各自的上报动作 |
| 包头（已安装、停用、已卸载、上次升级） | Plugin Runtime / Host 包存储 | 当前安装记录 |
| 提示词改写的导出与导回 | `horizontal/prompts`（文件与逐条确认由 apps/local-host 装配） | 本人的改写；导出成 `molis.prompt-overrides` 文件，只给本人，逐条确认后写回同一份改写；本人可选同步该格式的改写 |

用户自己组的包、已卸载包的历史条目还没有做（[BL-kit-user-packs](../specs/backlog/BL-kit-user-packs.md)、[BL-kit-uninstalled-history](../specs/backlog/BL-kit-uninstalled-history.md)）。

## Agent Host 保存的人的配置

| 责任 | Owner | 唯一事实源 |
| --- | --- | --- |
| 外部 MCP 服务器的配置（地址或命令、超时、启用；凭据只给引用） | `horizontal/agent-host` | Prologue Runtime 的存储，kind `molis-mcp`；宿主能力 `agent.mcp.*` |
| 检查与 Hooks：每个项目、每个已授权文件夹一份（115-3，决定 135） | `horizontal/agent-host`（`src/checks/`） | 本人自己的存在 Prologue Runtime 的存储，kind `molis-folder-checks`；仓库带来的只在它自己的 `.molis/hooks.json`；**开没开**只看统一权限服务里主体 `folder_checks:<workspace_id>` 的长期许可（`exec:cmd:check:<check_id>`），别处不另存；上次结果 kind `molis-folder-check-runs`，一轮里的结果随那一轮的会话索引（`AgentRunView.checks`）。动作 `agent_checks.*`，只有本人能调（`S-42`） |
| 一项 Agent 工作的开始、停止与重新继续（工作期） | `horizontal/agent-host`（`work-lifetimes.ts`） | Agent 自己的存储；不含权限，权限只在统一权限服务的 `permission_grants` |
| 长期命令规则与项目信任档位 | `horizontal/permissions` | `permission_grants`（`exec:cmd:<摘要>`、同类命令 `exec:cmd:files:<摘要>`、`trust:workspace-auto`；没选过即高效，谨慎存成拒绝）；权限目标由执行方从原命令计划和文件的真实位置得出（`command-rules.ts`），审批卡不参与（105-1a、115-2）；档位只由本人在「空间配置 › 权限与授权」经 `settings.command_tier.set` 改 |
| AI 工作能否联网 | 空间：`horizontal/permissions`；对话：会话记录 | 空间存成 `trust:agent-network` 的拒绝，对话存 `network_off`；`RoundNetwork`（`prologue-network.ts`）是唯一回答处，只由本人经 `/api/agent/network` 改（115-2）。能连哪些网站不在这里，归 SRV-9 |
| 插件让 AI 办的一件活（`services.agents`）：谁要的、第几号、在哪段对话里办、办完没有 | `apps/local-host`（`src/agent-works.ts`） | `<Home>/home/home.db` 的 `agent_works` 表（`AGENT_WORKS_HOME_TABLES`）；活怎么样了不存，每次从那段对话现读；对话本身归会话的主人（[S-agent-works](system/security-invariants/S-agent-works.md)） |
| 原审查决定及来源 | `horizontal/agent-host` | 决定库（Prologue 加密记录，`ReviewDecisionStore`），唯一来源；重启只读它和原执行记录，不读其他副本 |
| 一次操作实际执行没有、结果如何 | 原执行方（Prologue Effect 与业务方回执） | 原执行记录与派发回执；审批决定不能证明已执行 |

Agent Host 经 Prologue 的存储读写。工作区授权由 Home 的项目目录提供（`projects.directories.get`）。外部 MCP 客户端每个空间的开关与单个动作的允许存在统一权限服务（`horizontal/permissions`）；任务授权已在第 113 批 P3a 删去。

## 单次 AI 调用

插件的 `services.model`、平台模块与宿主自己的单次文字调用都汇入 `hostTextGeneration`，经 `horizontal/agent-host` 交给 Prologue（[104-1](../specs/post-anticorruption-roadmap/reference/batches/104.md#details-104-1)）。

| 责任 | Owner | 唯一事实源 |
| --- | --- | --- |
| 这次用哪个模型、能否改用备用模型、材料可以发到哪里 | `horizontal/models`（`host-complete-text.ts`、`configured-models.ts`） | 模型设置里的供应商与模型；本人的备用模型偏好 `model.fallback_selection`（带确认时的接收地址），和判断用的模型、模型没动静时等多久一起存在 `home.db` 的 `model_settings`（`src/model-settings.ts`，动作 `models.preferences.read/write`，只有本人能改）；Agent 开轮与单次调用按同一个顺序选（`textModelCandidates`）；调用点名的 `selection` 固定不换；团队请求只用成员自己获准的模型 |
| 发送、等待、重试与切换 | Prologue（只经 `horizontal/agent-host` 使用） | SDK 唯一的一段尝试逻辑（`model/core/attempts.ts`），普通调用与带读取工具的调用共用；只在请求没发出或服务方说可以重发时重试或换目标；每次派发的授权仍由宿主原有的派发检查核对，宿主不另包重试循环 |
| 每次实际请求的事实：第几次、首次／重试／切换、发给谁、实际回答的模型、结果与原因、用量 | `horizontal/agent-host` → `apps/local-host` 的执行回执 | Prologue 逐次回报；没回报的用量留未知 |
| 业务结果写入 | 调用方插件或平台模块 | 异步平台服务写入自动复核 `beforeEffect()`，同步写入、跨插件写动作与内存草稿改动前自行 `await beforeEffect()` 与 `validateResult()`，只重试保存用 `retain_for_retry` |
| 用量汇总与业务归属 | `horizontal/observation`（[63-1](../specs/post-anticorruption-roadmap/reference/batches/63.md#observation-attribution)） | 工作记录；同一回执只计一次 |

## 图片生成插件

| 责任 | Owner | 唯一事实源 |
| --- | --- | --- |
| 本机生图连接、项目任务、生成图片 | `plugins/native/images` | `<分区>/libraries/<plugin_uuid>.db` 与 `<分区>/plugin-files/<plugin_uuid>/assets/`，服务偏好归本人设置；合同 `plugins/native/images/src/contract.ts` |
| 连接凭据、授权与实际模型请求 | Connector owner / Home Host / agent-host | Connector 连接与绑定；生图服务只在模型设置里登记，imageGeneration 服务只交回模型名单、可用状态与图片字节，不交地址和密钥 |

协议、范围与验证边界：`specs/archive/images-plugin/spec.md`；不改变文字模型设置，不自动重试或声明 Artifact 发布。

## Jelly 私人工作区

`plugins/native/jelly` 拥有每个分区的日历（单次与重复的日程、分类；重复规则用平台的 `RecurrenceRule`）；在个人空间或项目里启用就在那里一份库 `<分区>/libraries/<plugin_uuid>.db`（第 108 批），三张业务表 `jelly_categories`、`jelly_items`、`jelly_series`，每行带自己的 `revision`（第 112 批瘦身）。收想法、随手记、读文件与网页在灵光（[决定 146](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-146) ⑧、[合入后审查 PMR-22](../specs/archive/post-merge-review/spec.md)）。每个启用它的分区一个实例，注册 26 项分区动作（含日历、重复系列、分类、搜索、呈现与发布引用），只提供 database；还没完成的单次日程在同一事务里写进分区的总览表（`event`，没有提醒时间）；Jelly 不调用模型，也没有模型设置，AI 排期由个人助理调用公开日历动作完成。Workbench 只装配插件界面。原 Jelly App 的数据文件不参与写入。合同：`plugins/native/jelly/src/contract.ts`；完整复刻范围与未验收项：`specs/archive/jelly-plugin/`。

### 插件创作工作台

`horizontal/plugin-studio` 拥有 `home.db` 中的 `plugin_studio_*` 表（`plugin_studio_drafts`、`plugin_studio_settings`、`plugin_studio_sessions`、`plugin_studio_requirements`、`plugin_studio_qa_records`、`plugin_studio_person_records`、`plugin_studio_plans`、`plugin_studio_looks`、`plugin_studio_imports`、`plugin_studio_builds`、`plugin_studio_asked_elsewhere`、`plugin_studio_installs`（装过的包各是哪次构建做的，草稿删了也留着，连数据一起卸载才删）、`plugin_studio_removals`（新版要去掉什么，本人点没点头），草稿属于本人、不属于项目）与草稿的构建；现有实现拥有设计草稿与构建记录（按[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)／[决定 71](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-71)，`113-5`／`114` 重塑为特化 Coding Agent，草稿归个人层、去掉插件发布版本概念，只留创作草稿与构建产物）。它是平台能力而非插件（第 47 批 47-1 C，用户 2026-11-22）：宿主与外壳各从自己的「宿主界面」名单（`apps/local-host/src/host-surfaces.ts`、`apps/workbench/src/host-surfaces.ts`）读它的申报，页面请求、界面文字与同步集合照旧；已装代码包的页面、调用与样式归平台统一插件路由与前端桥（`apps/local-host/src/project-plugin-http.ts`、`apps/workbench/src/browser/plugin-frame/parent.ts`、`child.ts`），不再借创作台。用户 2026-10-27 反馈至今未完整跑通；后续首先整体升级创作体验和端到端交付能力，同时由平台提供通用场景组装能力，工作台保有创作体验和草稿，个人助理使用同一公开动作；Alchemist 是落地场景，现行升级需求与验收见 `specs/plugin-builder-upgrade/spec.md`（114-1 底座已落地，后续界面与体验迭代见 BL-377）。生成插件是标准代码包（`manifest.json` + `index.mjs` + 可选 `client.mjs`），与任何安装插件一样按 `local_access` 分档运行在 `ExtensionHost` 扩展进程里（至多 4 进程，A9，`apps/local-host/src/extension-host/`），只经宿主 RPC 使用平台能力；页面由 `client.mjs` 在 `srcdoc` 框里画。本人在自己某个空间的数据副本上试草稿时（2027-01-01），副本归 `apps/local-host/src/plugin-studio/space-copy.ts`，只在 Home 的 `cache/plugin-studio-sandbox/` 里，不是任何数据的第二个主人，改了什么都不写回。AgentHost 拥有 Prologue 执行，Host 拥有模型凭据与联网代理，PluginRuntime 拥有安装与私有存储权限。旧实现的范围与证据见 `specs/archive/plugin-builder/work-items/studio-v3/spec.md`（旧解释器路线已被整体替换），不作为本次升级已实现的证据。

## Cognia 个人知识库

`plugins/native/cognia` 拥有领域、来源、资料、不可变版本、导入预览/回执及待审阅知识草稿，唯一事实源是每个启用它的分区自己的 `<分区>/libraries/<plugin_uuid>.db`（第 108 批）。Local Host 只接安全目录读取、HTTP、默认关闭的只读 MCP 与 Prologue 模型端口；模型配置和凭据归现有 catalog/SecretStore，运行记录位于 `{home}/cognia/runtime/`。Workbench 沿既有 stage shell 装配界面，保留原 vault，只使用现有运行时。分区启用同步后，由 `src/manifest.ts` 声明的 `cogniaSync` 和 `src/plugin.ts` 的 `syncProjection` 提供知识库同步内容，双机效果需另验。范围与证据见 `specs/archive/cognia-plugin/spec.md`，格式边界见 `specs/archive/cognia-plugin/compatibility.md`。
