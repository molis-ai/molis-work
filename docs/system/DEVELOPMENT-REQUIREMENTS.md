# 包的开发要求

每个工作区包的 README 都有一节 `## 开发要求`。它回答改这个包之前必须知道的事：管什么、不管什么、从哪里进、能依赖谁、哪些规矩不能破、改完跑什么、还要读什么。仓库级约束见 [`AGENTS.md`](../../AGENTS.md)，代码质量与防腐红线见 [代码质量与防腐规范](CODE-QUALITY-AND-ANTICORRUPTION.md)，分层规则见 [包边界规则](PACKAGE-BOUNDARIES.md)，包清单与成熟度见 [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)。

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
- 修一个缺陷、发现一条新的架构或安全约束：**只将跨改动必须守住的长期架构/安全不变量**写入「不变量」；单次 bugfix 的行为断言直接并入对应功能测试文件即可，**严禁把子 PR 流水账、单次修复日记或工单碎片粘贴进包 README**（各包 README 应保持精炼，一般控制在 `<= 20 KB`）。
- 职责迁到别的包：两个包的「负责」「不负责」一起改，不能让同一事实在两处都写“负责”。
- 测试改名或删除：同步这里，门禁会报出不存在的文件。

## 按层的通用要求

平台包从 contracts 取公开状态词汇，SDK 提供定义与声明核对的基础函数。插件按需自愿在 Manifest 声明自己的状态，内部转换留在事实主人包。

- **全仓共享底线与防线前移（决定 70；完整口径见 [`AGENTS.md`](../../AGENTS.md#二硬安全底线三问准入与平台核心铁律) 与 [代码质量与防腐规范](CODE-QUALITY-AND-ANTICORRUPTION.md)）：**
  - **区分硬安全底线与防线前移指引**：各包 README 的「不变量」须分清 **Bucket C 硬安全底线（`C-01..C-12`）** 与 **前移质量指引**（开发规范、三套 Skill、Plugin Studio Advanced Settings 软指引与隔离沙箱自测）。新增任何运行期硬拦截、强杀、拒存或前置弹窗，必须书面证明直接守卫 `C-01..C-12` 或真实不可逆外部损毁，并通过 `AGENTS.md` 三问准入门槛及评审复核（是否越俎代庖干涉插件或替用户做主？是否给同域跨能力调用加了非底线二次授权？）。
  - **统一权限、统一插件与 Zero Dead Code**：所有权限与跨时间授权收口至 `UnifiedPermissionService`（默认长期有效、卸载重装不清理、自然行为即授权、同域跨能力默认放行 `scope_default`，严禁在任何包内私建平行 `*-authority.ts`、`*-policy.ts`、`*-grants.ts`）；全员插件逻辑完全一致（唯一 UUID、独立分区库、单扩展进程、懒加载 `srcdoc` iframe、零运行期签名与插件版本号）；不叠设空壳包装层、休眠升级链或运行期输出 Schema 硬锁；拆除或放宽限制时同 PR 清空死代码、废开关、废错误码、死词条与锁死旧限制的脆测，并同步从本包「改动后必跑」中移除已删测试。
  - **平台–插件彻底解耦与按需（Opt-In）协议（`S01..S22`）**：
    - **平台包（`apps/*`、`packages/*`、`horizontal/*`、`modules/*`、`server`）**：在全部 22 类聚合与协作场景中只定义统一协议与基础设施原语（`refresh`、游标分页、二进制流式与 `BlobHandle`、单条复用 SSE、精准作用域 `invalidate(target)`、Bucket C 与真实物理/DoS 底线），严禁硬编码具体插件名、私有编译期注册钩子、固定业务轮询周期或业务大小/条数/速率硬顶与静默截断。
    - **插件包（`plugins/*` 及外部/创作台插件）**：按需通过可序列化 Manifest 声明并兑现对应标准接口，自主掌控刷新策略（`manual`/`event`/`interval`/`push`）与业务限额，严禁手写固定 `setInterval` 盲轮询或 `location.reload()`。
    - **PR 评审必查**：触及平台聚合/协作面或插件接口的 PR 须自查——是否硬编码了业务刷新周期、业务大小/条数上限或具体插件名？是否已改为平台统一协议＋插件 Manifest 按需适配？

- **App 与组合根**（`apps/*`）：只装配与做 IO，不写业务规则；不直接写业务数据库。一个 Home 只有一个执行进程，其他入口转发给它。App 之间只有登记的启动器边（`APP_IMPORT_ALLOWLIST`，见 [包边界规则](PACKAGE-BOUNDARIES.md)第 2 节）。
- **平台包**（`packages/*`）：只依赖合同与更低层平台包；不拥有 Goal、Artifact、Feed、Session 等业务事实。
- **Module**（`modules/*`，加上 `server`：它有群聊领域，按业务包检查）：自己的事实只由自己写；跨 Module 只走公开合同，不导入另一个 Module 的实现或 Store，也不导入 Horizontal Service、App 或 Plugin；入口不再新增 Repository/Store 导出；合同与持久化结构原地演进并同步全部消费者，零迁移、零读时兼容、不预留休眠升级链。
- **横向运行服务**（`horizontal/` 下的 `scheduler`、`runtime-host`、`agent-host`、`account`）：提供机制（运行时、连接调度、叫醒、中央账号会话适配），不决定业务状态。模型调用只经 `horizontal/agent-host`。
- **平台产品服务与跨分区设施**（项目审批与统一权限 `permissions`、记忆、放置、搜索、项目资料、呈现组合、能力包、主线、外观、工作记录、端到端评测、外部会话、插件创作台、风险与提示词设施，以及 `packages/kernel` 的情境排序 `contextual.ts`；完整清单见 [系统架构 §3](ARCHITECTURE.md) 与 [SSOT §6](../SSOT-MATRIX.md#6-horizontal-services-与平台产品服务)）：可以持有跨插件的策略和本服务自己的机制记录，不拥有业务事实——对象事实总向所有者读取，不改写插件或 Module 的事实。
- **工作记录**（`horizontal/observation`）：新增或修改入口、动作、后台任务、触发条件、Skill 生效方式或模型上下文时，同时判断要记的事实、入口与覆盖状态，在 `OBSERVATION_COVERAGE_PLAN` 登记；只经三条写入路（动作出口、服务 `ObservationSink`、`observation.report`）记，不复制业务事实；记录失败只记缺口，不改变业务结果，也不拖慢它。见 [`docs/horizontal/observation.md`](../horizontal/observation.md) 与该包 README。
- **界面、多语言与设计系统**（所有含 UI 的 App、包与插件）：新建或改动任何界面表面、样式、设计令牌、动效、弹窗、反馈、设置页、插件界面或组件板标本，先读 [UI 与视觉设计 Skill](../../skills/molis-design-ui/SKILL.md)、[`DESIGN.md`](../../DESIGN.md) 与 [文字与外观](../../skills/molis-plugin-dev/text-and-appearance.md)，优先复用 `/__ui/catalog` 中的 `mw-*` 原语与共享交互机制（`molisBusy`、`molisToast`、`molisAutosave`、`molisEnhanceDateInputs`、`molisFollow`、`molisStreamText`、`molisCopy`、`molisReflow`），插件内布局一律按 `@container plugin-stage` 响应；界面语言经 `languages.json`（`zh`/`en`/`ja` 及 N 语种）与词包驱动，禁写二元 `zh`/`en` 分支、硬编码默认中文/区域格式、闭包缓存译文或按译文做判断，切语言整页重新加载（正文输入接 `host.drafts` 才能恢复），业务失败统一抛结构化 `ActionError` 由 Host 出口转译。
- **插件**（`plugins/*`）：按 [插件开发 Skill](../../skills/molis-plugin-dev/SKILL.md) 写；逻辑与外部/创作台插件完全一致（独立分区库、单扩展进程、按需懒加载 `srcdoc` iframe、唯一 UUID 身份、允许同名、零运行期签名与版本号）；在全部 `S01..S22` 平台聚合与协作场景中一律通过可序列化 Manifest 按需（Opt-In）适配并自主掌控 `refresh` 策略与业务限额（使用平台统一 `refresh` 动作、前端 `onRefresh`、精准作用域 `invalidate(target)`、游标分页与流式/`BlobHandle` 原语，禁手写 `setInterval` 盲轮询与 `location.reload()`）；不导入 App、Horizontal Service 或 Module 的实现包；能力注册一次进共同动作目录（`ActionDefinition`，R8 删掉了 typed 通道）；等模型或外部服务的动作声明 `scheduling: "concurrent"`；权限统一走 `UnifiedPermissionService`（默认长期有效且卸载重装不清理），被取消或手动撤权的调用不写任何业务记录（处理器开始之前就被拒的，调用记录里的「未执行」诊断行除外，它只记谁、什么动作、结果与错误码，不记内容）。调模型或跑 Agent 时按 [Prologue AI Skill](../../skills/molis-prologue-ai/SKILL.md)。
- **工具**（`tooling/*`）：不进生产载荷，不启动插件、不自动发布；`tooling/plugin-cli` 等 CLI/检查工具只依赖公开合同与 SDK/runtime，`tooling/design-board` 仅作开发期 `devDependency`。

## 写法

- 写事实和规矩，不写愿望；还没做到的写在「不变量」之外，或写成“还没有……，不要假设……”。
- 不重抄手册：详细机制链接到 `docs/modules/*.md`、`docs/horizontal/*.md`、`docs/platform/*.md` 或 spec。
- 测试选能在几分钟内跑完、直接守住上面不变量的那几份；全量回归另跑。
- 长度是评审建议，不设门禁：文件过 800 行、类过 300 行或 25 个方法、函数过 150 行时，先看能不能按职责拆开；确实内聚的大单元可以留，在 PR 里写一句理由。拆分不为凑数字，职责混杂的才拆（拆解与防腐原则见 [代码质量与防腐规范](CODE-QUALITY-AND-ANTICORRUPTION.md)）。

## 不再机器核对、评审时看的规矩（`113-2`，决定 70）

CI 里能挡合并的检查只剩守 `C-01..C-12` 或防真实损毁的护栏（`pnpm secrets:check`、`pnpm boundary:check` 与 `pnpm health:check` 8 项护栏，见 [tooling/gates/README.md](../../tooling/gates/README.md)）。下面这些原先由数字门禁守，门禁已退役，规矩照旧，作者自查、评审时看：

- 页面里跨模块的 DOM `CustomEvent` 在 `packages/contracts/src/platform/dom-events.ts` 登记，与发它的代码同一个改动（[UI Platform](../platform/UI-PLATFORM.md#页面里的事件与状态归属)）。
- 不加兼容标记与历史格式读取（`legacy`、`compat`、`backfill`），开发前阶段零迁移（[合同变更流程](CONTRACT-CHANGES.md)第 3 节）。
- 改公开 API（contracts 子路径、插件 SDK、包的 `./contract`）在 PR 里写对调用方的影响；不再有 API 快照要刷新。
- 内核核心不导入情境排序，情境排序保持纯函数（[`packages/kernel/README.md`](../../packages/kernel/README.md)）。
- 动作输入用 `InferActionInput<typeof schema>` 推导，不新增处理器输入 `as` 强转。
- 关键词表、自然语言正则与「按开头/包含某句话」的分支只守 `C-01..C-12`、必要兜底与单向否决，逐处注释写明用途并在 PR 里列出；业务与使用流程交给模型或结构化字段，自家写出的文字不读回当状态（[防腐规范 §4.6](CODE-QUALITY-AND-ANTICORRUPTION.md#46-词表类逻辑只守安全底线与必要兜底决定-90)，决定 90）。
- 用户输入存的、发的、当原话显示的都原样：不截、不改写，太长交给模型按需读，标题由 AI 另起（[防腐规范 §4.7](CODE-QUALITY-AND-ANTICORRUPTION.md#47-不改不截用户输入决定-91)，决定 91）。
- 评审截图写进被忽略的 `.impeccable/qa/review/`，`docs/` 不放原始采集与开发机路径，根目录新条目在 PR 里写明为什么不能放在别处（[仓库卫生](REPOSITORY-HYGIENE.md)）。
- Biome（`pnpm lint`）的空 `catch`、`as unknown as`、浮动 promise、显式 `any`、`console`、`debugger` 是编辑器与本机提醒，不进 CI；`pnpm lint:ci` 的绝对语法树规则（不用 `window.confirm/alert/prompt`、交付代码不声明 `legacy*`/`compat*`/`backfill*` 名字）挡 CI（决定 89，`tooling/gates/README.md`「Static checks」）。
