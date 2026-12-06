# 包的开发要求

每个工作区包的 README 都有一节 `## 开发要求`。它回答改这个包之前必须知道的事：管什么、不管什么、从哪里进、能依赖谁、哪些规矩不能破、改完跑什么、还要读什么。仓库级约束见 [`AGENTS.md`](../../AGENTS.md)，分层规则见 [包边界规则](PACKAGE-BOUNDARIES.md)，包清单与成熟度见 [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)。

## 一节里有什么

| 行 | 写什么 | 门禁怎么查 |
| --- | --- | --- |
| 负责 | 这个包唯一拥有的事实或职责，一句话 | 必须有 |
| 不负责 | 最容易被误放进来的东西 | 必须有 |
| 公开入口 | 包名、`src/index.ts` 经 `dist` 导出、对应合同 | 必须写出包名 |
| 依赖 | 工作区依赖逐个列出；组合根写“组合根” | 与 `package.json` 一致：不能多列，也不能漏列（组合根除外） |
| 不变量 | 改动必须保持的规矩，每条是可以被测试或复查推翻的句子 | 至少一条 |
| 改动后必跑 | 一条能直接执行的 `node scripts/run-tests.mjs …` 命令 | 列出的测试文件都存在 |
| 界面改动加跑 | 可选，浏览器用例 | 列出的文件都存在 |
| 相关手册 | 该读的手册、Skill、spec | 链接都存在 |

测试通过包名或 `dist` 读取构建产物；运行「改动后必跑」前先在仓库根目录运行 `pnpm build`。单包源码未变时可用 `pnpm --filter <包> run build`，也可用 `node scripts/affected-tests.mjs --run`，它会拒绝比源码更旧的构建。

门禁在 `scripts/package-dev-requirements.mjs`，由 `pnpm boundary:check`（`pnpm workspace:verify` 与 CI 都会跑）调用。

挑相关用例的脚本 `scripts/affected-tests.mjs`（[并行开发](PARALLEL-DEVELOPMENT.md)第 6.1 节）读这一节：「改动后必跑」一行里的测试路径总是选；「界面改动加跑」一行里 `再加跑` 之前的测试只在改动是界面时选；其余带测试路径的行（比如“助理逻辑验证”）和 `再加跑` 之后的条件部分只被列出，不被选。所以只想在某个区域改动时才跑的测试，写成单独一行或放在 `再加跑` 之后，不要塞进「改动后必跑」。

## 什么时候改这一节

- 新建包：先写这一节，再写代码。负责与不负责写不出来，说明边界还没想清楚。
- 加或删工作区依赖：同时改「依赖」，门禁会报出差异。
- 修一个缺陷、发现一条之前没写下的规矩：把它加进「不变量」，并把守住它的测试加进「改动后必跑」。
- 职责迁到别的包：两个包的「负责」「不负责」一起改，不能让同一事实在两处都写“负责”。
- 测试改名或删除：同步这里，门禁会报出不存在的文件。

## 按层的通用要求

平台包从 contracts 取公开状态词汇，SDK 提供定义与声明核对的基础函数。插件按需自愿在 Manifest 声明自己的状态，内部转换留在事实主人包。

- **平台核心铁律：不干涉原则、跨能力同域默认放行、统一插件与零死代码（决定 70）：**
  - **不干涉原则（不越俎代庖）**：① **平台不干涉插件的使用过程、行为、决定与表现**——平台只守 `C-01..C-12` 硬安全底线与 `UnifiedPermissionService`（含同域跨能力默认放行），严禁在运行期或加载期对插件实施“自以为是”的审查、改写、截断、强杀或拒载（禁盲注全局 DOM/事件/滚动条劫持脚本；禁以审美/颜色/圆角/WCAG/布局/文案/标点/多语全等拒装拒渲；禁以 `query` 纯洁性封杀 HTTP `POST`/GraphQL/调模型/私有缓存；禁封标准 SQLite 特性；禁微限额强杀健康插件；禁以 `output_schema`/`additionalProperties: false` 丢弃已提交写结果或付费 AI 产物）。② **插件与平台模块不替用户做判断**——忠实执行用户明确意图，不拒存未完成或含占位符草稿、不阻断归档/删除/编辑/恢复/重开、不强迫填原因说明或叠冗余确认弹窗、不以单人 CAS 阻断单机保存或丢弃付费 AI 成果、不用脆正则猜意图或隐藏本该开放的功能入口。③ **开发质量标准“软指引 ＋ 用户可配 ＋ 沙箱自测”**——SQL 索引与分页、协作 `AbortSignal`、自愿状态机、外观令牌与多语等规则全部前移为开发手册、Skill 与 **Plugin Studio（特化 Coding Agent）Advanced Settings**（用户可自由开关、调整与追加规则，直接注入 Builder System Prompt，配合临时独立分库 + `ExtensionHost` + 实时 `srcdoc` 预览的 **Isolated Test Sandbox** 自主验证，告警永不阻断用户试装与安装）。
  - **防线前移与三问准入**：各包 README 的「不变量」须明确区分 **Bucket C 硬安全底线（`C-01..C-12`）** 与 **防线前移开发指引**——任何新增运行期硬拦截、强杀、拒存或前置弹窗必须书面证明直接守卫 `C-01..C-12` 或真实不可逆外部损毁，并过 `AGENTS.md` 三问准入门槛及评审双问（是否越俎代庖干涉插件或替用户做主？是否给跨插件/工具调用加了非底线二次授权？）。
  - **插件完全一致、零签名/版本/分类分裂**：所有插件逻辑完全一致（仅展示层可带可选官方标签），统一走独立分区库（`WAL + synchronous=NORMAL` + 懒打开）、单扩展进程、按需懒加载 `srcdoc` iframe（无限分屏仅挂可见 N 格）与唯一 UUID 身份（允许同名，助理同名全返交 AI 判断）；彻底去除运行期/安装期签名与信任分级、插件版本号与原地升级引擎（升级视作新插件，确有迁移需求时由新插件声明前代 UUID 并调用平台轻量可选迁移工具）。
  - **默认长期授权 ＋ 行为即授权 ＋ 同域跨能力默认放行 ＋ 跨时间全收口**：全仓权限、授权与信任策略一律收口至平台统一轻量权限服务层（UnifiedPermissionService）——授权默认长期有效（跨重启、升级、切分支与插件卸载重装不清理，仅用户显式选「仅允许本次」或主动撤销 `C-09` 失效，零人工 TTL 与环境哈希作废），OS 选目录、安装插件、本人 UI 点击、加 MCP/开开关、设目录可读写等自然行为即授权（零二次弹窗）；**同一分区/作用域内已启用插件引用其他已启用插件、工具、平台服务、技能或已连 MCP 能力默认以插件权限为准放行（`scope_default`）**，除 `C-01..C-12` 安全底线外不做额外授权（取消 `capabilities.consumes` 二次白名单、目标权限重复申报与自闭墙），子代理/工作流/定时/后台/技能同理默认继承父级与当前分区已启用能力集（只防越权扩权，绝不静默清零）；定时/后台/工作流/Coding/同步等跨时间权限全收口至统一权限服务（极薄校验、落账与撤销订阅，对业务逻辑最小干扰），**禁止**在任何包内私建平行审批、权限或委托层（如碎片 `*-authority.ts`、`*-policy.ts`、`*-grants.ts`）。
  - **禁止多余分类/包装层/过度 Schema 校验与 Zero Dead Code**：不人为新增无意义分类双轨、空壳包装层、休眠升级链、运行期输出 Schema 硬校验或 `additionalProperties: false` 锁；拆除或放宽限制时遵循 **Zero Dead Code**，同 PR 清空业务死代码、冗余胶水、废配置开关、废错误码、三语死词条与锁死旧限制的脆弱测试（同时在「改动后必跑」中移除已删测试）。
  - **平台-插件彻底解耦与统一 Manifest 能力协议（2026-11-29 硬性要求）**：
    - **平台侧（`apps/*`、`packages/*`、`horizontal/*`、`modules/*`、`server`）**：在全部 **22 类**多插件聚合与协作场景（`S01..S22`：首页聚合与刷新、全局搜索、跨项目总览、主线与后台任务、快捷新建/拖放/指令面板、资料引用/`@`提及、成果与文件导入导出、定时到期提醒、通知与徽标、设置面板、分屏/标签/深链/自定义图标/顶栏动作、助理发现与同名消歧、跨分区推送与云同步、可选 `supersedes` 自迁移、事件与精准失效总线、端口连线、对象放置搬运、终端的对象上下文、引导与蓝图采纳、判断场景与验收、外部连接/集成驱动/本机工具、按需帮助/自愿状态机/观测）中，**只定义统一协议与基础设施原语（统一 `refresh` 动作/事件、游标分页、二进制流式与 `BlobHandle` 旁路、单条复用 SSE、精准作用域 `invalidate(target)`、Bucket C 与真物理/DoS 安全底线）**，保证官方、自造、创作台与第三方插件 100% 按需（Opt-In）平权接入；**严禁**硬编码具体插件名/动作名/语言包插件名、新增仅服务少数内置插件的编译期私有注册钩子或 SSR 静态白名单、硬编码业务刷新周期/陈旧 TTL/无差别全局广播，或强加业务大小/条数/长度/速率硬顶与静默截断。
    - **插件侧（`plugins/*` 及外部/创作台插件）**：所有需被平台聚合或联动的能力，一律通过可序列化 Manifest 按需（Opt-In）声明并兑现对应标准接口（声明插件自控的 `refresh` 策略 `manual`/`event`/`interval`/`push`、实现统一 `refresh` 动作与前端 `onRefresh`、数据变动通过精准作用域 `invalidate(target)` 推送、列表与大对象走游标分页/流式/`BlobHandle`、业务限额与分页粒度自主声明与控制，未参与的场景直接省略、零唤醒零副作用）；**严禁**手写固定 `setInterval` 盲轮询平台接口、依赖平台特权钩子或调用 `location.reload()`。
    - **PR 评审必查**：每个触及平台聚合/协作面或插件接口的 PR 必须额外过审一问——**“是否硬编码了业务刷新周期、业务大小/条数上限或具体插件名？是否改为平台统一协议＋插件 Manifest 按需适配？”**

- **App 与组合根**（`apps/*`）：只装配与做 IO，不写业务规则；不直接写业务数据库。一个 Home 只有一个执行进程，其他入口转发给它。App 之间只有登记的启动器边（`APP_IMPORT_ALLOWLIST`，见 [包边界规则](PACKAGE-BOUNDARIES.md)第 2 节）。
- **平台包**（`packages/*`）：只依赖合同与更低层平台包；不拥有 Goal、Artifact、Feed、Session 等业务事实。
- **Module**（`modules/*`，加上 `server`：它有群聊领域，按业务包检查）：自己的事实只由自己写；跨 Module 只走公开合同，不导入另一个 Module 的实现或 Store，也不导入 Horizontal Service、App 或 Plugin；入口不再新增 Repository/Store 导出；合同与持久化结构原地演进并同步全部消费者，零迁移、零读时兼容、不预留休眠升级链。
- **横向运行服务**（`horizontal/` 下的 `connector-host`、`scheduler`、`runtime-host`、`agent-host`、`account`）：提供机制（运行时、连接、叫醒、中央账号会话适配），不决定业务状态。模型调用只经 `horizontal/agent-host`。
- **平台产品服务与跨分区设施**（记忆、放置、搜索、项目资料、呈现组合、能力包、主线、外观、工作记录、端到端评测、外部会话、自动化建议、场景包、项目首页、项目审批、证据持有账本、随本人设置，以及 `packages/kernel` 的情境排序 `contextual.ts`；完整清单见 [系统架构 §3](ARCHITECTURE.md) 与 [SSOT §6](../SSOT-MATRIX.md#6-horizontal-services-与平台产品服务)）：可以持有跨插件的策略和本服务自己的机制记录，不拥有业务事实——对象事实总向所有者读取，不改写插件或 Module 的事实。
- **工作记录**（`horizontal/observation`）：新增或修改入口、动作、后台任务、触发条件、Skill 生效方式或模型上下文时，同时判断要记的事实、入口与覆盖状态，在 `OBSERVATION_COVERAGE_PLAN` 登记；只经三条写入路（动作出口、服务 `ObservationSink`、`observation.report@1`）记，不复制业务事实；记录失败只记缺口，不改变业务结果，也不拖慢它。见 [`docs/horizontal/observation.md`](../horizontal/observation.md) 与该包 README。
- **界面、多语言与设计系统**（所有含 UI 的 App、包与插件）：新建或改动任何界面表面、样式、设计令牌、动效、弹窗、反馈、设置页、插件界面或组件板标本，先读 [UI 与视觉设计 Skill](../../skills/molis-design-ui/SKILL.md)、[`DESIGN.md`](../../DESIGN.md) 与 [文字与外观](../../skills/molis-plugin-dev/text-and-appearance.md)，优先复用 `/__ui/catalog` 中的 `mw-*` 原语与共享交互机制（`molisBusy`、`molisToast`、`molisAutosave`、`molisEnhanceDateInputs`、`molisFollow`、`molisStreamText`、`molisCopy`、`molisReflow`），插件内布局一律按 `@container plugin-stage` 响应；界面语言经 `languages.json`（`zh`/`en`/`ja` 及 N 语种）与词包驱动，禁写二元 `zh`/`en` 分支、硬编码默认中文/区域格式、闭包缓存译文或按译文做判断，切语言整页重新加载（正文输入接 `host.drafts` 才能恢复），业务失败统一抛结构化 `ActionError` 由 Host 出口转译。
- **插件**（`plugins/*`）：按 [插件开发 Skill](../../skills/molis-plugin-dev/SKILL.md) 写；逻辑与外部/创作台插件完全一致（独立分区库、单扩展进程、按需懒加载 `srcdoc` iframe、唯一 UUID 身份、允许同名、零运行期签名与版本号）；在全部 `S01..S22` 平台聚合与协作场景中一律通过可序列化 Manifest 按需（Opt-In）适配并自主掌控 `refresh` 策略与业务限额（使用平台统一 `refresh` 动作、前端 `onRefresh`、精准作用域 `invalidate(target)`、游标分页与流式/`BlobHandle` 原语，禁手写 `setInterval` 盲轮询与 `location.reload()`）；不导入 App、Horizontal Service 或 Module 的实现包；能力注册一次进共同动作目录（`ActionDefinition`，R8 删掉了 typed 通道）；等模型或外部服务的动作声明 `scheduling: "concurrent"`；权限统一走 `UnifiedPermissionService`（默认长期有效且卸载重装不清理），被取消或手动撤权的调用不写任何业务记录（处理器开始之前就被拒的，调用记录里的「未执行」诊断行除外，它只记谁、什么动作、结果与错误码，不记内容）。调模型或跑 Agent 时按 [Prologue AI Skill](../../skills/molis-prologue-ai/SKILL.md)。
- **工具**（`tooling/*`）：只依赖合同与 plugin-runtime；不启动插件、不自动发布。

## 写法

- 写事实和规矩，不写愿望；还没做到的写在「不变量」之外，或写成“还没有……，不要假设……”。
- 不重抄手册：详细机制链接到 `docs/modules/*.md`、`docs/horizontal/*.md`、`docs/platform/*.md` 或 spec。
- 测试选能在几分钟内跑完、直接守住上面不变量的那几份；全量回归另跑。
- 长度是评审建议，不设门禁：文件过 800 行、类过 300 行或 25 个方法、函数过 150 行时，先看能不能按职责拆开；确实内聚的大单元可以留，在 PR 里写一句理由。拆分不为凑数字，职责混杂的才拆。

## 不再机器核对、评审时看的规矩（`113-2`，决定 70）

CI 里能挡合并的只剩守 `C-01..C-12` 或防真实损毁的六道护栏（[tooling/gates/README.md](../../tooling/gates/README.md)）。下面这些原先由数字门禁守，门禁已退役，规矩照旧，作者自查、评审时看：

- 页面里跨模块的 DOM `CustomEvent` 在 `packages/contracts/src/platform/dom-events.ts` 登记，与发它的代码同一个改动（[UI Platform](../platform/UI-PLATFORM.md#页面里的事件与状态归属)）。
- 平台代码（`apps`、`packages`、`horizontal`、`modules`、`server`）不点名插件、不按插件开分支（`AGENTS.md`）。
- 不加兼容标记与历史格式读取（`legacy`、`compat`、`backfill`），开发前阶段零迁移（[合同变更流程](CONTRACT-CHANGES.md)第 3 节）。
- 改公开 API（contracts 子路径、插件 SDK、包的 `./contract`）在 PR 里写对调用方的影响；不再有 API 快照要刷新。
- 内核核心不导入情境排序，情境排序保持纯函数（[`packages/kernel/README.md`](../../packages/kernel/README.md)）。
- 动作输入用 `InferActionInput<typeof schema>` 推导，不新增处理器输入 `as` 强转。
- 评审截图写进被忽略的 `.impeccable/qa/review/`，`docs/` 不放原始采集与开发机路径，根目录新条目在 `tooling/gates/root-allowlist.json` 写理由（[仓库卫生](REPOSITORY-HYGIENE.md)）。
- Biome（`pnpm lint`）的空 `catch`、`as unknown as`、浮动 promise、显式 `any`、`console`、`debugger` 是编辑器与本机提醒，不进 CI。
