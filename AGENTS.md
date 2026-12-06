# 在这个仓库里工作

Molis Work：本地优先的 **Agent OS**、**人机与团队协作工作台**及**多插件能力基座**。

- **Agent OS**：一个 Home 的常驻宿主、统一动作服务与授权护栏、Plugin Runtime、同一个 Prologue AI 运行时（个人助理、子代理、后台任务、记忆、工作记录与评测、技能与能力包），以及外部 AI 开发工具会话（`horizontal/sessions`）的接入与治理。
- **协作工作台**：工作台外壳围绕项目、主线与事项线（`horizontal/mainline`）组织人机持续协作（明确交办、结果回流、项目指导 `modules/projects`、可信用户决定 `horizontal/permissions`、要求/证据/逐项认可 `modules/acceptance`、插件终端服务 `services.terminal` 与底层 PTY 宿主 `horizontal/runtime-host`、项目讨论 IM），并向个人同步与多人实时团队协作演进（当前以单 Home 本机协作为主，团队共享项目与团队记忆仍在演进中）。
- **多插件基座**：业务内容与事实归插件或 Module，每项事实只有一个主人（`docs/SSOT-MATRIX.md`）。Goals 与其他项目插件同等地位（新项目不默认安装，可按需添加与移除，移除后数据保留），拥有 Goal 的事实；新平台能力不得绑定任何特定插件（见 `specs/plugin-equal-standing/spec.md`）。

## 先读哪里

| 要做的 | 读 |
| --- | --- |
| 找文档入口、区分现行与历史 | `docs/README.md`；权威来源分工见 `docs/SSOT-MATRIX.md` |
| 产品对用户的承诺 | `PRODUCT.md` |
| 包清单、事实 owner、成熟度、分层与依赖 | `docs/system/PACKAGE-BOUNDARIES.md`、`docs/system/ARCHITECTURE.md`、`docs/SSOT-MATRIX.md` |
| 一个词该叫什么 | `docs/system/GLOSSARY.md` |
| 改某个包 | 该包 README 的「开发要求」（写法见 `docs/system/DEVELOPMENT-REQUIREMENTS.md`） |
| 能力怎样注册、发现、调用、授权 | `specs/action-architecture/spec.md` §3 |
| 添加公开状态、定义插件对象的状态机 | [平台词表](docs/platform/STATE-VOCABULARY.md)、[插件状态机 Skill](skills/molis-plugin-dev/state-machine.md) |
| 写或改插件 | `skills/molis-plugin-dev/SKILL.md` |
| 调模型、跑 Agent、提示词、模型设置 | `skills/molis-prologue-ai/SKILL.md`（手册 `docs/platform/PROLOGUE-AI.md`） |
| 接入工作记录与观测覆盖 | `docs/horizontal/observation.md` |
| 界面、设计、动效、字体、设置页与外观 | `skills/molis-design-ui/SKILL.md`（必读执行手册）、`DESIGN.md`（总规范）、组件板 `/__ui/catalog`、`skills/molis-plugin-dev/text-and-appearance.md`（文案） |
| 本机登录看真实界面（dev 模式起 Auth 与 Molis Work、测试账号） | `docs/cli-and-development.md`「本机登录测试」 |
| 仓库里放什么 | `docs/system/REPOSITORY-HYGIENE.md` |
| 开一项需求、什么要用户拍板、该不该落成平台能力（第 4.1 节） | `specs/post-anticorruption-roadmap/reference/development-workflow.md` |
| 推进路线书泳道/批次：Wave 0 合同冻结、目录隔离并行、栈式分支、单轮聚焦评审与合入（决定 85） | `specs/post-anticorruption-roadmap/reference/batch-runbook.md` |
| 某项任务 | `specs/<task>/spec.md`（开头写状态句，完成后按 `specs/README.md` 归档） |
| 多会话、工作树、并行写手子代理与 T0/T1/T2 三档测试（决定 85） | `docs/system/PARALLEL-DEVELOPMENT.md` |
| 改合同、库结构、版本、发版 | `docs/system/CONTRACT-CHANGES.md`、`docs/releases/POLICY.md` |
| 包归谁、请谁评审 | `docs/SSOT-MATRIX.md`「归属」列、`.github/CODEOWNERS` |
| 门禁怎么量、红了怎么办 | `tooling/gates/README.md`、`scripts/gates/README.md` |

## 硬约束

- **只守 `C-01..C-12` 12 条硬安全底线，质量限制全面前移（2026-11-28 决定 70）：**
  - 运行期硬拦截、强杀、前置弹窗与只读锁**只能服务于 `C-01..C-12` 12 条硬安全底线**（回环/Origin/CSRF、密钥隔离、路径穿越与 `~/.ssh`/真 `.env`、AI/插件 SSRF、指令数据分层与 XSS、命令 `shell: false` 与防注入环境净化、桌面操控密码框/钥匙串/鉴权窗/真实 PID 自身窗隔离、不可逆外发/真实删除单链、取消/撤权/停用后零业务写入、统一单扩展进程与 `srcdoc` 隔离及独立分区库边界与禁 npm lifecycle scripts、权限求交只收窄不扩权与跨账号隔离、单 Home 写锁与真并发防损坏）；非安全的质量、性能、SQL 索引与分页、外观语义令牌、状态机整洁性、跨动作引用完整等规则**全面前移**至开发规范、`skills/molis-plugin-dev/SKILL.md`、`skills/molis-design-ui/SKILL.md`、插件创作台 Advanced Settings 与构建期软指引，绝不在运行期靠机械强杀、冗余确认、人工冷却或审美/格式拒存惩罚用户。
  - **运行期限制三问准入门槛**：任何 PR 新增运行期拦截、超时强杀、确认弹窗、只读锁定或前置条件，必须同时答过三问，任一不成立即驳回：① 是否直接对应 `C-01..C-12` 硬安全底线或防不可逆外部损毁？② 是否无法前移至开发规范、Skill 或创作台 Advanced Settings 软指引？③ 是否无法用「默认宽松放行 + 即时生效 + 一键撤销/温和提醒」替代？
- **【不干涉原则 / 不越俎代庖】（决定 70 平台核心铁律）：**
  - **平台不干涉插件的使用过程、行为、决定与表现**：除 `C-01..C-12` 硬安全底线与 `UnifiedPermissionService`（含同域跨能力默认放行）外，平台**严禁**在运行期或加载期对插件实施“自以为是”的审查、改写、截断、强杀或拒载（禁向插件盲注全局 DOM/事件/滚动条劫持脚本；禁运行期以审美/颜色/圆角/WCAG/布局/文案/标点/多语全等规则拒装或拒渲；禁以 `query` 纯洁性封杀 HTTP `POST`/GraphQL/调模型/私有缓存；禁以微限额强杀健康插件；禁以 `output_schema`/`additionalProperties: false` 丢弃已提交写结果或付费 AI 产物）。
  - **插件与平台模块不替用户做判断**：忠实执行用户明确意图，严禁越俎代庖替用户把关——不拒存未完成或含占位符草稿、不阻断用户主动归档/删除/编辑/恢复/重开、不强迫填原因说明或叠冗余确认弹窗、不以单人 CAS 阻断单机保存或丢弃付费 AI 成果、不用脆正则猜意图或隐藏本该开放的功能入口。
  - **插件创作台（Plugin Studio）= 特殊形态的 Coding Agent ＋ Advanced Settings ＋ Isolated Test Sandbox**：复用同一 Prologue Agent Loop 与工作区工具，直接编写与官方插件完全同构的标准插件代码（废除封闭 JSON 组件树 DSL、3N+2 Seatbelt、双遍无头 Chrome 审丑与锁死回放棘轮）；面向开发者的质量/体验/测试标准全部透明收口为 **Advanced Settings**（允许用户自由开关、调整与追加自定义规则，序列化注入 Builder System Prompt，纯软指引、零宿主硬拒），配套与生产同合同但物理隔离的 **Isolated Test Sandbox**（临时独立分库 + `ExtensionHost` 测试进程 + 实时交互 `srcdoc` iframe 预览），提醒与告警永不阻断用户试装与安装。
- **【平台-插件彻底解耦与统一 Manifest 能力协议】（决定 70 硬约束 · 2026-11-29 硬性要求）：**
  - **平台只定义统一协议与基础设施原语，绝不硬编码具体插件或私有钩子**：在全部 **22 类**多插件聚合与协作场景（`S01..S22`：首页聚合与刷新、全局搜索、跨项目总览、主线与后台任务、快捷新建/拖放/指令面板、资料引用/`@`提及、成果与文件导入导出、定时到期提醒、通知与徽标、设置面板、分屏/标签/深链/自定义图标/顶栏动作、助理发现与同名消歧、跨分区推送与云同步、可选 `supersedes` 自迁移、事件与精准失效总线、端口连线、对象放置搬运、终端的对象上下文、引导与蓝图采纳、判断场景与验收、外部连接/集成驱动/本机工具、按需帮助/自愿状态机/观测）中，平台只提供统一交互协议与原语（统一 `refresh` 动作与事件、游标分页、二进制流式与 `BlobHandle` 旁路、单条复用 SSE 推送总线、精准作用域 `invalidate(target)`、Bucket C `C-01..C-12` 硬安全底线）；**严禁**在平台代码（`apps/`、`packages/`、`horizontal/`、`modules/`、`server/`）中硬编码具体插件名/动作名/语言包插件名、新增仅服务少数内置插件的编译期私有注册钩子（如 `pageClient`、`clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`default_enabled`、`surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`clientAssetSpecifiers`、`settingsClient`、`PLUGIN_OFFERS`、`INTEGRATION_DRIVERS`），或以 SSR 静态白名单排除外部与创作台插件。
  - **业务能力与刷新主权归插件（严格 Opt-In）**：所有业务能力与自动刷新策略一律由插件通过可序列化 Manifest 按需声明并自主控制——未声明即零参与、零唤醒、零副作用；平台严禁对插件或聚合页（首页、总览、搜索、主线、标签页）硬编码固定轮询周期、核爆式 `location.reload()`、无差别全局失效广播或猜测陈旧 TTL；是否自动刷新、采用 `manual` / `event` / `interval` / `push` 何种策略、响应统一 `refresh` 动作时重读本地还是拉取远端，完全由插件在 Manifest 声明与运行期控制，数据变更通过精准作用域 `invalidate(target)` 经单条复用 SSE 推送，前端通过统一 `onRefresh` 响应。
  - **业务限额主权归插件（严禁平台静默截断）**：除真实物理/DoS/Bucket C 硬安全底线（压缩炸弹比、ReDoS 步限、JSON/令牌嵌套栈深、LCS 步数预算、POSIX 路径与文件名上限、Node 单块缓冲与 JS 32 位定时器夹紧、SQLite 锁等待与 `C-01..C-12`）外，平台**严禁**向插件强加任意业务大小、条数、展示行数、文案字数、载荷字节、速率桶或墙钟强杀上限，严禁静默截断插件数据（视觉溢出仅归 CSS，模型与同步配额动态派生）；业务限额与分页粒度一律由插件依托平台分页、流式与 `BlobHandle` 原语自主声明与控制。
  - **双向适配**：凡平台新增多插件聚合或协作场景，必须先定义对官方、自造、创作台与第三方 100% 平权的 Opt-In Manifest 块与标准接口（同步更新 `skills/molis-plugin-dev/` 与 Plugin Studio `Advanced Settings` 软指引）；凡开发或改造插件，按需在 Manifest 声明并兑现对应标准接口。
- **插件完全一致、零特殊逻辑（决定 70）：** 官方内置、本机自造、创作台生成与外部安装插件在逻辑上完全一致，**仅允许展示层带可选官方标签**，运行期零基于来源或官方标识的分支。所有有状态插件统一使用独立分区库（`WAL + synchronous=NORMAL` + 懒打开长连接）、运行于同一单扩展进程（与持有密钥、数据库和权限的宿主进程物理隔离，守住 `C-02`）、采用同一按需懒加载 `srcdoc` iframe 渲染（无限分屏仅挂载当前屏幕可见 N 格）；**彻底去除运行期与安装期插件签名、发布者公钥固定/吊销与信任分级**（签名留待未来插件市场独立服务）。每个插件以**唯一 UUID** 识别身份、**不设插件版本号**（升级视作安装新插件，确有数据迁移需求时由新插件声明前代插件 UUID 并调用平台轻量可选迁移工具）；允许插件同名，助理/AI 发现或调用遇到同名插件或同名能力时一并返回全部候选（含唯一 ID、显示名、官方标签、摘要与能力）交由 AI 结合上下文判断。
- **默认长期授权 ＋ 行为即授权 ＋ 同域跨能力默认放行 ＋ 跨空间极简（个人空间特例）＋ 跨时间全收口权限服务（决定 70）：** 全仓项目、个人、插件、MCP、外部会话、工作终端、定时任务、后台任务、工作流、侧栏浏览、桌面操控、Coding 与同步的权限/授权/信任档位判断，一律收口至平台统一轻量权限服务层（UnifiedPermissionService，底层锁死 `C-01..C-12` 硬底线）；本机目录采用两层轻模型——操作系统已授权目录默认可读，项目内仅按目录独立配置「只读 / 可读写」开关。**一切授权默认长期有效**（跨会话、跨重启、跨升级、跨分支、跨非 Git 目录与 inode 变化持续生效，**插件卸载与重装绝不清理已授予的权限记录**），仅用户显式选「仅允许本次」或主动手动撤销（`C-09`，即时生效并零后续写入）才失效，彻底取消人工倒计时 TTL（如 10 分钟/24 小时/30 分钟空闲过期）与环境哈希作废。用户经 OS 选择器或可信本机 UI 做出的自然意图操作（OS 授目录、安装/启用插件、本人 UI 点击本地可逆 Git/文件/终端、加 MCP/完成 OAuth/开开关、设项目目录可读写、创建定时任务/工作流、保存规则/技能/提示词/角色等）**行为即授权**，直接落账为长期授权，零二次弹窗。**跨插件与跨能力同域默认放行（`scope_default`）**：同一分区/作用域内，已启用插件引用其他已启用插件、工具、平台服务、技能或已连 MCP 能力，**默认以插件权限为准放行**，除 `C-01..C-12` 硬安全底线外不做额外授权（彻底取消 `capabilities.consumes` 二次白名单、目标权限重复申报、自闭墙与 25+ 微权限税）；子代理、后台任务、工作流、定时任务与技能同理默认继承父级/当前分区已启用能力集（只禁止越权扩权或跨分区/跨账号，绝不静默清零）。**跨空间使用场景极简化**：普通项目空间默认互相隔离、不跨空间使用（不建复杂多对多项目间细粒度授权矩阵，用户亲手发起的跨项目推送/搬运与 `⌘K` 本人跳转除外）；**个人空间是唯一特殊空间**，默认仍不自动跨进其他项目空间，只需在**个人空间的「空间配置」**下打开跨空间开关并勾选允许使用的空间（统一落入 UnifiedPermissionService 持久生效，关闭/取消勾选即时撤权守 `C-09`，取代原助理设置页逐项目 × 逐字段 `overview_grants` 矩阵，已勾选空间的摘要与正文长期可读、不再按次询问）。定时/后台/工作流/Coding/同步等跨时间权限全收口到统一权限服务（极薄校验、落账与撤销订阅，对业务逻辑最小干扰），**严禁**在统一权限服务之外私建平行的审批、权限或委托表（如碎片 `*-authority.ts`、`*-policy.ts`、`*-grants.ts`、私有 TTL 或委托账本）。
- **文档、开发手册、评审提示词与三套 Skill 随代码同步重写（决定 70／决定 74）：** 凡改动平台架构、权限模型、插件协议、界面规范、门禁或 SDK 合同的 PR，必须同批同步更新受影响的平台/系统/横向/模块手册、包 `README.md`、AI 评审提示词（`docs/prompts/`）以及三套开发 Skill（`skills/molis-plugin-dev/`、`skills/molis-design-ui/`、`skills/molis-prologue-ai/`），绝不留存已被推翻的旧规范指引；凡终态重写的 Skill 与开发手册按决定 74（G-11）直接写英文单份。
- **包、调用链、代码边界与调用关系绝对清晰、尽量零特例（决定 70）：** 禁止为非安全、非真实隔离目的拆分平行插件/存储/宿主/渲染/网关双轨或堆砌空壳包装层；每个包职责唯一、事实主人唯一、依赖方向严格单向无环、跨模块只走公开合同与窄口 Port（严禁 deep import 内部实现或硬编码插件特例）；五大核心主链（唯一 `UnifiedPermissionService` 权限链、唯一 `PartitionPluginHost`/`ExtensionHost`/`srcdoc` 插件链、唯一 `horizontal/agent-host` 模型链、唯一 `ActionService`+`/api/internal/action-service` 动作链、唯一 leader-elected SSE+`refresh` 刷新链）严禁存在第二套绕路实现，边界守卫尽量不留历史豁免白名单。同时彻底去除无意义的插件、Skill 与 Character（角色）版本号（Skill 与 Character 永远只留用最新版、保存即生效，防乱改统一交由 UnifiedPermissionService 设置「谁能修改」而非多版本发布/历史版/回退锁；判断规则同样去掉草稿/发布双轨，保存即生效）、休眠期全量升级连续性/回滚引擎、运行期输出 Schema 校验、`additionalProperties: false` 严格锁、`sameJson` 逐字比对与强制格式版本拒收，只保留最小 `C-12` 安全底线（单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 幂等建表与多端真并发冲突出口）及云同步协议兼容。
- **裁撤限制即零死代码（Zero Dead Code）：** 凡拆除或放宽的运行期限制、检查、强杀、签名分级、版本/Schema 锁与确认仪式，必须在同一批次/PR 内连根清空对应业务死代码、受迫适配胶水、废弃配置开关（禁止留 `if (false)` 或默认关闭的旧分支）、废弃错误码、三语死词条、伪安全不变量文档与锁死旧限制的无意义测试。
- **跨模块只走公开合同。** 插件不 import 另一个插件的实现。能力注册一次，由动作目录供页面、工作流、Agent、MCP 使用，不另写名单或宿主分支；新动作输入优先用 `InferActionInput<typeof schema>` 推导（`packages/contracts` 公开合同接口除外），不再新增处理器输入 `as` 强转，错误码前缀用所在包的主人名。
- **平台产品服务不拥有业务事实。** 记忆、放置、搜索、资料、呈现组合、能力包、主线、外观、观测、评测、外部会话、自动化建议、项目审批等平台产品服务（`docs/system/ARCHITECTURE.md` §3）只持有策略与机制记录，对象事实一律向主人读取。
- **平台协作与治理能力不各自重造：**
  - 可信用户决定与项目审批归 `horizontal/permissions`，要求/证据/逐项认可归 `modules/acceptance`；本人决定只经受保护入口并核对精确版本；验收证据不分档，如实显示谁报的、跑了什么、结果如何（2026-11-29 用户裁决）。
  - 主线/事项线与后台任务总表（`horizontal/mainline`）按调用方权限现读提供方声明，不另存业务状态；执行命令前向提供方复核。
  - 外部 AI 会话（`horizontal/sessions`）通过统一轻量权限服务层的单开关授权读取，在 `@session` 引用时支持按需带入脱敏后的实时正文，检索支持按需扫描源文件或本机脱敏临时索引；仍严格受范围、项目 AI 许可与脱敏边界约束。
  - 工作记录/观测层（`horizontal/observation`）：新增或修改入口、动作、后台任务、触发条件、Skill 生效方式或模型上下文时，同步在 `OBSERVATION_COVERAGE_PLAN` 登记覆盖；只经三条写入路（动作出口、`ObservationSink`、`observation.report@1`）记录，不复制业务事实、不改变或拖慢业务结果（`docs/horizontal/observation.md`）。
  - 中央账号（`horizontal/account`）合同以 Auth 仓库为准，不得在 Work 侧独立修改（更新经 Auth 仓库同步脚本生成）。
- **状态与状态机：** 平台能力的公开状态从 contracts 的[公开词表](docs/platform/STATE-VOCABULARY.md)派生，转换归原来的包；插件自己的 `state_machines` 为**按需自愿申报**（仅对真正存在多方协作或防越权流转的业务对象按需在 Manifest 声明，简单数据模型可直接省略，开发/构建期校验一致性）。运行期仅硬拦越权或非法状态转移，清单次要展示微差降级告警、绝不阻塞插件启动；已申报的状态机经 `system.state-machines` 只读查询（`state_machines.list@1`、`state_machines.get@1`），登记是投影、不建表（`packages/plugin-runtime/README.md`）。
- **模型调用只经 `horizontal/agent-host`**（唯一依赖 `@prologue/sdk` 的包）。一个 Home 只有一个执行进程，其他入口转发给常驻宿主。
- **外部插件作者只装 `packages/contracts` 与 `packages/plugin-sdk`。** SDK 只依赖 contracts，不转出私有包；作者和平台共用的运行时工具放在 SDK 里，平台各层取同一份。SDK 算共享核心，改它按共享核心规则验证（决定 85：日常 PR 走 T1 精准受影响测试与护栏，全量仅夜间 `main`、阶段关口与核心引擎换包；见 `docs/system/PARALLEL-DEVELOPMENT.md` 第 3、6–7 节）。
- **取消、撤权、停用的调用不再写业务记录。** 等模型或外部服务的动作声明 `scheduling: "concurrent"`，返回后 `beforeEffect()` 再按读取时的版本提交。处理器开始前就被拒的只留一行不含内容的诊断。三个由用户定的例外：跨分区移动被拒后平台把对象移回原处（S-35），OAuth 共用刷新的凭据写回（S-95），一轮的开始被拒后任务板上刚被拒的那一步改回「没开始、被拒」（S-18：只认这次起步自己开出的尝试、每种变化只写一次，只写状态与被拒的原因代码、不含工作内容；总规范 §5.9 第 84 条），条件见 `docs/system/SECURITY-INVARIANTS.md`。
- **开发前阶段：零存量、零迁移、零兼容（2026-11-26 定，2026-11-28 决定 70 扩充）。** 产品尚未对外发布、没有存量用户数据，不保留旧开发 Home、不写任何数据迁移步骤、不保留历史格式读时兼容、不维护开发金样，也不保留休眠期全量升级连续性/回滚引擎（旧本机开发 Home 直接删除并干净重建；仅守单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 与多端云同步冲突出口等最小 `C-12` 底线）。改合同或存储结构直接原地修改现行基线与全部仓内消费者，禁止新增历史兼容读取、一次性旧 Home 补丁、插件版本号或库升版方案，也不得就此询问是否保留旧 Home 或写迁移。
- **可信身份从调用上下文来**，不从输入读；密钥只给引用。
- **新的内置插件只有一条路：** 在自己包的 `src/registration.ts` 写 `registration`，项目级给 `project_runtime`，由每个项目的监督器（`apps/local-host/src/project-plugins.ts`）按登记装配，那个文件不为新插件改；Home 级在 Manifest 写 `runtime: { scope: "home" }` 并在登记上给 `runtime`，由 `apps/local-host/src/home-plugins.ts` 装配（写法见 `skills/molis-plugin-dev/host.md`；第 113 批起全部内置与安装插件进一步合流为统一独立分区库、单扩展进程与唯一 UUID 身份）。`apps/workbench/src/builtin-plugins.ts`、`apps/local-host/src/plugin-registry.generated.ts` 及三处 `package.json` 的内置插件依赖均由 `node scripts/generate-plugin-registry.mjs` 生成，不手改。构建期手写接线已清零（第 44B 批，`tests/builtin-plugin-assembly-gate.test.ts` 的名单为空），不得新增。插件创作台（用户 2026-11-22 定）和置物架（第 44B 批）是平台自带入口，见[宿主登记](apps/local-host/src/host-surface-list.ts)与[工作台登记](apps/workbench/src/host-surfaces.ts)。插件目录仅列可作为插件启用的包。
- **插件同等待遇与零特殊逻辑。** 官方、个人、创作台生成或第三方插件用同一套 SDK、合同、独立分区库（`WAL + synchronous=NORMAL` + 懒打开）、单扩展进程、按需懒加载 `srcdoc` iframe、平台服务与统一权限服务，逻辑完全一致，仅展示层可带可选官方标签；**运行期与安装期零插件签名、零发布者信任分级、零插件版本号与原地升级引擎**（签名留待未来插件市场独立服务）。插件统一通过唯一 UUID 识别身份并允许同名（助理调用遇到同名一并返回全部候选由 AI 判断），升级视作安装新插件（确有迁移需求时由新插件声明前代插件 UUID 并调用平台轻量可选迁移工具）；卸载与重装同一插件不清理已授予的长期权限。插件要直接使用本机文件或网络，须在 Manifest 声明并在安装时征得用户一次同意（长期有效、可撤销），差异只来自授权记录、不来自来源；官方徽章与官方 UUID 只认随应用自带的清单，外来包撞上已装插件身份且内容不同时问一次是否替换（重装同一份包不问）。插件缺什么就补进平台，不给任何插件开私路。
- **插件只提供内容，挂在工作台的位置**，不得擅自弹整页或劫持窗口（例外见 `specs/shell-page-exceptions/spec.md`）；用户通过 `⌘+点击`、中键或快捷键主动开启多标签、分屏与多窗口不受限制。
- **成果库只收人要留存、引用的固定版本与导入文件**，类型在 manifest `artifacts.produces` 声明；交给别的插件的数据是过程项（`process_items.produces`）。
- **删除项目只有一份 Host 服务**（`apps/local-host/src/project-deletion-service.ts`），操作者由入口给。
- **项目的文件夹只在目录库里记：** 采用两层轻模型——操作系统已授权本机目录默认可读，项目内每个关联目录各自独立设为「只读」或「可读写」（取消唯一输出目录与 4 槽硬限；同一个目录可被多个项目同时关联，含共用输出目录）；插件经 `projects.directories.get@1` 读。
- **页面里跨模块说话用登记过的 DOM `CustomEvent`**（`packages/contracts/src/platform/dom-events.ts`），新增事件与发它的代码在同一改动里登记（`113-2` 起不再机器核对，评审时看）。
- **界面文字与外观：** 全系统经 `apps/workbench/resources/languages.json` 并行支持中 / 英 / 日三语（`zh`/`en`/`ja`）并面向 N 语种扩展，**严禁新增二元 `zh`/`en` 语言分支**（如 `=== "en"`、`startsWith("zh")`、`ENGLISH: AtomicBool`）及写死区域格式（`Intl.DateTimeFormat("zh-CN")`、`.toLocaleString("en-US")`、`<html lang="zh-CN">`、`.join("、")`）。界面短句写 `t("<主人>.<位置>.<元素>", 参数)`，日期数字写 SDK `format` / `dateArg` / `numberArg` / `dateTimeLocale()`，HTML 壳走 `htmlLang()`；存下来以后才显示的用 `OwnedTextRef` / `TextRef` 存键和参数，不存译文、不缓存译文、不裸拼接半句，也不拿译文做逻辑判断；切语言整页重新加载（先存草稿、地址不变），正文输入接 `host.drafts` 才能在重新加载后恢复。业务与插件抛结构化 `ActionError(code, kind, details)`，由 Host HTTP/SSE/WS 与 Prologue 出口按当前语言统一转译为 `common.error.*`，不向界面裸露原始码、路径或异语言报错。颜色、字体等值只在 `packages/design-system/resources/` 的基线里（含 `:lang(ja)` 系统日文字体栈，零新增字体字节），样式只写语义变量；给模型的回复语言由平台经 `reply-language/<lang>.md` 一处注入。插件每种语言一个 `locales/<语言>.json`，在 Manifest 的 `ui.locales` 声明。面向用户的文案遵循五条标尺（温和友好、克制不聒噪、用词精准、立场中性、克制信息暴露），去公文冷词与架构/AI 工程黑话，术语对齐 `docs/system/GLOSSARY.md`；写作准则与 SDK 写法见 `skills/molis-plugin-dev/text-and-appearance.md`，界面翻译门禁见 `apps/workbench/README.md`「界面文字」，文案巡检跑 `node scripts/audit-ui-copy.mjs`。
- **受控 vendor 包：** `vendor/` 下每个 `.tgz` 均须带 `.sha256` 与 `.provenance.json`；`vendor/prologue-sdk/` 只放当前使用的 Prologue 包（见 `vendor/prologue-sdk/README.md`），换包须经用户确认且只取上游 `main` 具名提交。
- **存储边界：** 每个资产（对象、固定版本、文件）一个唯一 UUID，事实只写在主人的那一个库里；别处只存「主人 `plugin_uuid` ＋ 资产 UUID ＋ 当时的信息」，不回写主人的行、不做跨库同提交；项目库只存引用、不存产物，多人共享时发布的人按 UUID 上传真实产物到服务端、其他人按 UUID 下载（2026-11-29 用户裁决）。一张表只由建它的包读写，有意共写的表登记在 `tooling/gates/table-owners.json`；所有库统一经 `packages/storage` 走 `node:sqlite`，禁止引入 `better-sqlite3`（`scripts/gates/project-sqlite-driver.mjs`，没有例外）。
- **本机安全边界逐条登记在 `docs/system/SECURITY-INVARIANTS.md`**，每条有断言拒绝本身的测试。改边界同步改表和测试；找不到拒绝就是安全缺陷。「是不是本机地址」在 TypeScript 里只有 `@molis-ai/molis-work-contracts/platform/loopback` 一份。

## 构建与测试

- **环境与安装：** 锁定 `Node 24.15.x` 与 `pnpm@11.9.0`（见 `package.json` 的 `engines` 与 `packageManager`）；安装用 `pnpm install --frozen-lockfile --offline`。单包构建：`pnpm --filter <包> run build`（`--filter` 在 `run` 前）。
- **三档分层测试与构建隔离（决定 85）：** 编码循环走 **T0**（单包构建 `pnpm --filter <包> run build` 或 `tsc --noEmit` + 单文件 `node --test`，2–10s，免全局槽）；PR 定稿前执行 1 次 **T1**（`pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check`）；**T2 全量 `full-suite` 彻底从日常 PR 摘除**，仅夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包（`packages/storage`/`packages/kernel`/`@prologue/sdk`）在 CI 运行，**本机不跑全量**。回归期间不在该检出改源码、脚本、`package.json` 和 `skills/`，也不并发构建。
- **机器槽、物理隔离与进程边界：** 重任务（全仓构建、多文件套件、浏览器用例、健康检查）经 `scripts/machine-slot.mjs` 共享并发槽（决定 85 默认按核数扩至 2–3 槽，`MOLIS_WORK_SLOTS` 或 `capacity <n>` 可覆盖；同一检出同时只占一个），1–3 个显式非浏览器单测文件走 T0 免槽快路径；新插件/模块单测默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（零内置插件物理隔离，禁跨插件/脆性文案或总数断言）；停进程只按 `pid`，不用 `pkill`。详见 `docs/system/PARALLEL-DEVELOPMENT.md` 第 5–8 节。
- **Token 与耗时效率定期自检（`pnpm dev:efficiency`，决定 85）：** 执行三节点自检——① **会话中段脉检**（约每 30 分钟 / 25 次工具调用，或连续 2 次测试/CI 失败后）跑 `pnpm dev:efficiency --hours 4`，命中任一红灯（`TEST_SPAM`、`BUILD_SPAM`、`CI_POLL_LOOP`、`GIT_CHURN`、`COORD_SPAM`、`NON_DEV_RATIO_HIGH > 40%`）立即停下纠偏（切回 T0 单文件 `node --test`、改用 `createIsolatedPluginHarness`、切栈式分支或当场删改脆性测试）；② **PR 定稿 T1 交接**跑 1 次 `pnpm dev:efficiency --hours 24`，有红灯即在 PR 说明中记录纠偏措施；③ **每周 / 阶段关口（`57`/`76`/`90`）**跑 `pnpm dev:efficiency --hours 168`，持续将非开发空转控制在 `< 30%`（详见 `docs/system/PARALLEL-DEVELOPMENT.md` §5.2）。
- **门禁只守护栏（`113-2`，决定 70）。** CI 里能挡合并的检查只剩守 `C-01..C-12` 或防真实损毁的七道护栏，每道只看当前工作树、要么通过要么失败，不再有对照 merge-base「只许变小」的数字、基线或 `--update`：① 密钥扫描（`pnpm secrets:check`）；② 安全不变量记录点名的测试存在且 CI 在跑；③ 包边界（`pnpm boundary:check`：依赖方向与环、deep import、只用 `node:sqlite`、插件代码不碰 Node 内置、平台不 import 插件包、安装包自检）；④ 表的主人；⑤ 测试证据有效：测试双加载绝对零（同一测试进程不能既读 `src` 又读包名/`dist`，可用 `node scripts/test-imports.mjs --write` 修复），拒绝用例不用只带字符串的 `assert.throws`/`assert.rejects`（它接受任何错误）；⑥ 生成与 vendored 文件、界面词一致（插件登记表、vendor 来源记录、界面翻译）；⑦ 平台代码不点名插件：必须为零，主线上还剩的每一处逐文件登记在 `tooling/gates/platform-plugin-names.json`（写明由哪一项或哪条线删），名单外新写一处即失败，只许删行、不许加行（用户 2026-12-05）。②④⑤⑥⑦ 由 `pnpm health:check` 一次跑完。Biome 留作 `pnpm lint` 与编辑器提醒，不进 CI；`pnpm test:security`、`pnpm test:contracts` 照常在 CI 里跑。口径见 `tooling/gates/README.md`。
- **公开 API 与合并：** 中央版本表、版本声明与开发前 v1 锁定检查、动作合同快照、公开 API 快照（原 `tooling/gates/api/` 与 `pnpm api:update`）和合并驱动（原 `pnpm merge:regenerate`）都已在 `113-2` 退役（版本号直接写在用它的地方；同步 `main` 后照常解冲突）。有意改公开 API（contracts 子路径、插件 SDK、包的 `./contract`）时在 PR 里写对调用方的影响（不新增插件版本号、库升级段或历史格式兼容），不再机器核对，评审时看。
- **页面资源与首屏字节是按需工具（`113-2` G2 起不卡 CI）：** 想看体积时跑静态资源（`pnpm page-assets:check`）与首屏字节（`node scripts/gates/first-screen.mjs --base origin/main`），对照 `tooling/gates/page-asset-budgets.json` 的路由、总载荷与首屏冷热参考值；调高预算表上限或把资源移出路由在 PR 里写明原因、评审时看（量法见 `docs/cli-and-development.md`「页面资源体积」「首屏字节」）；函数与文件长度、调用次数、插件样式条数、错误码前缀登记等只许变小的数字锁已在同批退役，建议写在开发规范与 Skill 里、评审时看。改共用样式或外壳另跑 `pnpm visual:compare`。
- **原生与脚本检查：** 改 Rust（`apps/desktop`、`server/src/sync`、`apps/sync-worker`）、Swift 或 `.sh`/`.py` 时，跑 `node scripts/gates/native-checks.mjs <rust|swift|shell|python>`（对应 CI 的 `native-checks` 作业与 `checks` 作业里的 shell/Python 一步）。
- spec 的验收标准逐条带编号，证明它的测试在名字或注释里写出编号（`specs/README.md`「验收编号」）。
- 不为变绿而跳过、放宽或删除有效断言；先分清产品回归、预期变化、测试缺陷、环境与时序。若合理改动触发无关的白盒脆性测试（锁文案/精确总数/私有 DOM 或无故拉起全量无关插件），当场改写或删除该脆性测试，绝不迁就脆测试改业务代码（见 `docs/system/PARALLEL-DEVELOPMENT.md` 第 6 节）。偶发失败写进 `tests/quarantine.json`（带 owner 与到期日），不随意从 `tests/ci-product-subset.txt` 删行（规则见 `docs/system/PACKAGE-BOUNDARIES.md`「产品子集作业」）。
- 插件创作台的旧 380 条回放门禁（`studio:replay`）已随 `113-5` 波 2 删除旧 DSL 退役，改由 Isolated Test Sandbox 冒烟测试接替；提示词默认正文改动不再要求手工升 `version` 或维护 `content-versions`（`113-2` 退役版本脚本、`127-1` 改由正文哈希自动检测，见决定 74）。
- 测试截图默认写进已忽略的 `.impeccable/qa/review/`；常规评审截图使用 `shouldSaveReviewScreenshots()`（`MOLIS_WORK_SAVE_SCREENSHOTS=1` 按需开启），仅失败诊断和像素断言测试无条件截屏；入库的评审图只许刷新已有的（`docs/system/REPOSITORY-HYGIENE.md`）。
- **测试卫生防膨胀与「三不写」铁律：** 修 bug 或加断言优先并入对应功能/owner 测试文件，不按单次修复或单次收口新开一次性小文件；浏览器测试同夹具场景复用单个 Chrome 实例，不用超过 500ms 的硬编码 `sleep` 替代真实 DOM/事件就绪条件；不把抓图脚本写进 `*.test.ts`。坚持测试**「三不写」**：① 不写锁死任意数值、字面风格/文案细节或内部私有实现的脆弱测试；② 不写服务于非安全机械限流、人工冷却或伪严谨拦截的测试；③ 不写用源码字符串正则或机械计数充数的测试（如收口清单 / spec 文案正则检查）。真安全测试聚焦断言 `C-01..C-12` 的真实拒绝语义本身。
- 推送前先 `git fetch origin main`，再 `pnpm secrets:check`。

## 协作

- **工作树与真实 Home 隔离：** 同一台机器上常有多个会话与工作树，开工前看 `git worktree list`；从最新 `origin/main` 开独立工作树，不在主检出里改、不重置或覆盖别人的未提交改动，只提交自己的。测试与预览一律用隔离 Home（`MOLIS_WORK_HOME` 或 `pnpm dev`），不直接动真实 Home（`~/.molis-work`，常驻服务占 `4173` / `4207` / `4208` 与唯一存储锁）。
- **以下红线必须先问用户：** 触碰正在运行的本机真实 Home（按指示重建时可直接清空重建，无需保留旧数据）、换 `vendor/prologue-sdk/` 或改上游、推送 / 开 PR / 发版 / 改版本号、改门禁或 CI、改变产品语义或推翻已定决定。**开发前阶段一律禁止新增历史兼容读取、数据迁移步骤或旧 Home 一次性补丁，也不得就此向用户提出迁移方案。**
- **并行规则与包登记（决定 85）：** 执行 Wave 0 合同冻结、目录隔离并行泳道（允许泳道内对互不重叠子目录派并行写手子代理）、栈式分支、枢纽文件写锁、单轮聚焦评审与去仪式自治（废除手工双刷 `#1743` 认领板与 `sleep` 轮询 CI），详见 `docs/system/PARALLEL-DEVELOPMENT.md` 与 `specs/post-anticorruption-roadmap/reference/batch-runbook.md`；包归属与 CODEOWNERS 规则维护在 `scripts/package-owners.mjs`（改了跑 `node scripts/package-owners.mjs --write`），包成熟度维护在 `scripts/workspace-packages.mjs`（内置插件写在各自 `package.json` 的 `"molis-work"` 块，变更同步 `docs/SSOT-MATRIX.md` 并由 `pnpm boundary:check` 核对）。
