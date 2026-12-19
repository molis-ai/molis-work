# Package 边界规则

状态：已确认（F1）；现行共 **67 个工作区包**（66 个运行/插件/核心包 + 开发专用 `tooling/design-board`）。
包的事实 owner 与成熟度：[`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)；层、状态和人工审查记录：[现行包清单](#7-现行包清单)；先问用户的红线见 [`AGENTS.md`](../../AGENTS.md)，安全底线见 [安全不变量](SECURITY-INVARIANTS.md)，五大高频架构抉择与代码治理见 [代码质量与防腐规范](CODE-QUALITY-AND-ANTICORRUPTION.md)。

## 1. 依赖方向

```text
apps
  → composition roots
  → public Module / Service / Platform contracts
  → another App only along the listed launcher edges (§2)

modules
  → contracts/modules/*
  → contracts/services/*
  → kernel capability
  → never a Horizontal Service, App or Plugin

horizontal
  → contracts/modules/*
  → contracts/services/*
  → colocated adapter ports

plugins
  → plugin SDK
  → declared Module / Service / UI contracts and the action directory
  → never an App, Horizontal Service or Module implementation package (no listed exceptions, §2)

platform packages
  → contracts/platform/*
  → lower-level platform packages only

the published surface (contracts, plugin-sdk) is the lowest layer
  → contracts depends on no workspace package
  → plugin-sdk depends on contracts only (`public-sdk-private-dependency`); every other layer may use its runtime tools
```

内核（`packages/kernel`）有两半：核心（目录、分发、可用性、授权、场景兼容）只读 `contracts/platform/*`；放在内核里的平台产品服务「情境排序」（`contextual.ts`，纯函数，N-03：位置不变）另可读 `contracts/services/contextual`，也只许这一份（原 `pnpm health:check` 的 K2 已随 `113-2` 退役，评审时看，§6）。记忆账本、清理与遗忘文件归 `horizontal/memory/src/storage/`，经 `packages/storage` 根入口使用通用存储工具。跨分区证据账本及持有记录类型归 `packages/storage`，回收权限来自 `contracts/platform/plugin-source-pull`。第 110 批将全文与总览索引及 SEL 适配放在 `horizontal/search`，知识卡片表与卡片索引放在 `horizontal/knowledge/src/cards-store.ts`。两者共用 storage 的 `search-store.ts`（开库、重建与分词）及 `fts-statement.ts`（FTS 语句），因此这两份有意留在 storage。

`modules/local-collab/`（身份、设备、接续回执与群聊领域）按 Module 规则检查，不算平台包：它有自己的业务事实（2026-10-08 决定第 4 项）。分类以 `scripts/workspace-packages.mjs` 的 `kind` 为准。`plugins/native/` 和 `plugins/official-integrations/` 都归入 `plugin`，使用同一组导入限制。这个分类只用于仓库检查。

这里的工作区登记指 `modules/local-collab/package.json` 的 Node 包，TypeScript 只编译 `modules/local-collab/src/**/*.ts`。Rust 同步业务也在统一源码目录下的 `server/src/sync`，由根部 `server/Cargo.toml` 指定库入口并由 native-checks 检查，不新增 pnpm 包；`apps/sync-worker` 通过该库的公开入口装配，不持有同步 SQL 或业务实现。

### 工作台与插件视图

- 插件经 `packages/plugin-sdk` 与公开合同接入。[`UiPluginClientHost`](../../packages/contracts/src/platform/ui.ts) 提供位置、选择和嵌入接口。容器、挂载实例、页面授权和宿主控件留在宿主。
- `packages/ui-host` 提供贡献校验、生命周期与 [`PLATFORM_SURFACES`](../../packages/ui-host/src/platform-surfaces.ts)。工作台和 Local Host 分别消费同一份描述，UI Host 不反向导入应用实现。
- `apps/workbench` 选择根节点，管理[对象移位与嵌入](CALL-CHAINS.md#对象移位与嵌入)、端口及[原处定位](../platform/UI-PLATFORM.md#in-place-cards-and-positioning)。[`mountObject` 与浏览器模块](../../apps/workbench/README.md#浏览器模块与调试)属于工作台内部实现。`apps/local-host` 绑定[平台路由](../../apps/local-host/src/platform-surface-routes.ts)，按当前调用方、项目与安装核权。位置和目标标识都不授予访问权。

## 2. 强制禁止

- Module implementation 或 Store 导入另一个 Module implementation 或 Store。
- Module 导入 Horizontal Service、App 或 Plugin（代码 import 与 `package.json` 依赖都查，`module-upward-dependency`）。
- Plugin 导入另一个 Plugin implementation、Store 或未公开 UI 组件。
- 项目库的同步连接只由 `packages/storage` 打开（底下是 `node:sqlite`）；测试使用 test-kit 的 `/sqlite` 子路径。没有例外：最后一个 `better-sqlite3` 用户（旧 Alchemist）随第 44B 批删除，例外名单 `sqlite-driver-owners.json` 一起删了。`project-sqlite-driver` 检查所有放代码的目录（不按工作区包名单，所以没有 `package.json` 的 `apps/sync-worker` 也在内）里的字面量 import、require、`createRequire(...)(...)`，以及交给别的东西运行的程序文本（`node -e` 及同类参数、shell 命令、`eval`、`new Function`、`vm`、`new Worker(x,{eval:true})`）；动态拼出的模块名不在此检查内。
- Git、Coding、Diff 引入 `node:child_process`，或 Git 引入 `node:fs`、`node:fs/promises`、`node:module`（`plugin-builtin-import`，第 109-2 批，用户 2026-11-28 定，无例外）：起进程只经平台的受限执行服务，Git 写用户仓库只经审查写入，随包的页面脚本在构建时打成模块再 import。口径见 [`scripts/gates/README.md`](../../scripts/gates/README.md)。
- Plugin 导入 App、Horizontal Service 或 Module implementation（`plugin-upward-dependency`）。没有在册例外（第 44B 批 Shelf 成为平台部件，原 `plugins/native/shelf → modules/shelf` 一条随包删除）。Goals 插件曾声明却从未导入 `modules/goals`，该依赖已删。
- 生产源码导入任何插件的 `./testing` 出口，或插件自己的其他模块导入它的 `testing` 模块（`plugin-testing-entry-import`）。`./testing` 是测试在运行时之外开插件数据的入口（现在没有插件带这个出口：Pages 的 `openPagesStore` 已搬进测试夹具 `tests/fixtures/plugin-home-stores.ts`，PG-023；规则留着，不让它再长出来）；生产代码经 Plugin Runtime 取数据，不经它。同一条线上：插件包（Todo、Form、灵光、Dataset、PPT、Workflows、Jelly、Cognia、Pages、Images）的 `package.json` 不依赖私有的 `@molis-ai/molis-work-storage`，不导出 `openXStore` 一类按路径开 Home 库文件的函数；运行中的插件用 Runtime 给的 `services.database`，测试要开库就用夹具 `tests/fixtures/plugin-home-stores.ts`（`tests/plugin-storage-dependency.test.ts` 钉住）。目前已无内置插件依赖 storage。
- Plugin SDK 导入或依赖 contracts 以外的任何工作区包（`public-sdk-private-dependency`，源码 import 与 `package.json` 依赖都查）。外部作者只装 contracts 与 SDK 两个包；SDK 依赖了私有包，打包后的示例就装不上（2026-09-30 出过一次）。所以作者和平台共用、会运行的工具放在 SDK 里，而不是私有的 kernel 或 plugin-runtime，平台各层从 SDK 取同一份。现在在 SDK 里的是执行生命周期（kernel、宿主、调度服务与 Shelf 模块从 SDK 取）、Manifest 解析与校验（`parsePluginManifest` 等，Plugin Runtime 与命令行从 SDK 取）动作、Agent、方法的声明检查（`inspectActionDeclarations` 等，kernel 注册时用）和逐行文本比较（`compareTexts` 等，工作台审查界面、Coding 与 Diff 从 SDK 取；结果与行的类型留在合同包）以及动作的两个绑定函数（`bindPluginActionRoute`、`bindOwnerPluginAction`，失败按错误的 kind 答，合同包里的那张状态表随之删除）；W3-03 要从合同包搬出的三样会运行的东西都已在 SDK 里；W3-02-C 又把这两个绑定函数从合同包搬了进来。
- Plugin 导入私有的界面包 `design-system`、`ui-host`（`plugin-private-ui-dependency`，源码 import 与 `package.json` 依赖都查；`packages/im-ui` 已随 BLIND-25 删除）。插件画界面用 SDK 公开的部件（`/ui` 的字符串部件、`/browser` 的 DOM 工具、`/page-globals` 的页面全局类型），外部作者装的也是这一套，内置插件不另走私有的路（2026-10-18「插件同等待遇」）。创作台是[由宿主装配的平台表面](../../apps/workbench/src/host-surfaces.ts)（第 47 批 #2239）。测试工具仍导出 `PRIVATE_UI_EXEMPT_PLUGINS`，其中的创作台路径属于平台包，当前规则只检查插件包。伙伴页面的舞台（Git、Diff）不是公开部件，两个插件各自用公开部件写。
- App 导入另一个 App，列出的启动器边之外都拒绝（`app-dependency-not-allowed`）：产品根的启动器 → desktop / local-host / mcp / server，desktop → local-host，local-host → cli / mcp / workbench。2026-11-09 用户批准 server 组合入口迁至产品 CLI：移除 server 的两个反向边，只在组合根引入 server 公共端口；具体 App import 点逐文件计数，见 `docs/reviews/daily-quality/2026-11-08-medium-supplement.md`。
- App Shell、CLI、MCP、Workbench 或 Desktop 直接写业务数据库。
- Horizontal Service 或平台产品服务（记忆、放置、搜索、情境排序）拥有或决定 Goal、Signal、Action、Session 等插件或 Module 的业务事实。
- 内核核心调用情境排序（核心文件导入它，或经入口转手导入它的名字）；情境排序做 I/O、持有模块级可变状态，或在代码里点名插件或能力 id（原 K1–K5 检查已随 `113-2` 退役，规矩照旧、评审时看，§6）。
- Server Core 导入 Plugin payload schema 或完整 Local Module 状态机。
- `packages/contracts` 依赖 App、Module implementation、Plugin implementation、数据库或网络客户端。
- 通过 deep import 绕过 package public entrypoint。
- 用新的全局 `Manager`、`Service`、`Coordinator` 或共享 Store 代替旧 Huge Class。

## 3. 公开 Contract 形状

每个 Module 至少分开定义：

- Query：只读输入、结果、分页和权限 scope。
- Command：意图、版本/幂等键、成功结果和稳定错误码。
- Event：事务后事实、事件版本、幂等 identity 和最小 payload。
- Repository：仅实现内部可见，除测试端口外不从 public entrypoint 导出。
- Recovery：冲突、重试、恢复和 Compatibility 行为。

`packages/contracts` 是一个分发包，通过显式 subpath 暴露边界；禁止用根 barrel 再聚合所有类型。

## 4. package 建立标准

F2 创建目标地图里的全部 package。每个 package 必须有：

1. manifest 与 workspace 接线；
2. 单一 public entrypoint；
3. 允许/禁止依赖说明；
4. 就近 README；
5. 独立 build/typecheck；
6. import boundary 或 Contract conformance test；
7. `production`、`experimental`、`slice` 或 `absent` 成熟度（见 [`SSOT-MATRIX`](../SSOT-MATRIX.md) §2）；
8. 旧来源、剩余 caller 和移除条件。

已建的 package 要有真实实现：不注册假 Provider、假 Store、UI 入口或伪成功 API；还没建的目标只留在 SSOT 的 `absent` 行。独立 package 默认是 Monorepo 私有包；只有 Contracts、Plugin SDK 和必要 UI Extension 类型进入潜在公共发布面。

### 新增一个横向服务或平台服务

照这个顺序做；`horizontal/knowledge` 是最近的完整样例。

1. 目录 `horizontal/<名>/`，包名 `@molis-ai/molis-work-service-<名>`；合同放 `packages/contracts/src/services/<名>.ts`（公开 subpath）。
2. 在 `scripts/workspace-packages.mjs` 中登记 `entry(路径, 合同子路径, 状态对象)`，以 `entry("horizontal/knowledge", "@molis-ai/molis-work-contracts/services/knowledge", { maturity: "production", capabilities: ["knowledge.recall.v1"], extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage"] })` 为例。按本包实际情况填写成熟度、能力和额外工作区依赖。包名取自 `package.json`，类别与归属按目录规则计算。用 `node scripts/package-owners.mjs --write` 刷新 SSOT 归属列与 `.github/CODEOWNERS`。
3. 包 README 写「开发要求」（写法见 `docs/system/DEVELOPMENT-REQUIREMENTS.md`），并在 `docs/horizontal/` 加手册。
4. 要给页面、工作流、Agent、MCP、插件用的，都写成动作：动作定义写 `audiences`；Host 的装配点是 `apps/local-host/src/<名>-actions.ts`，返回 `registration: { provider, definitions, handlers }`（样例 `knowledge-actions.ts`）。插件直接经 `services.actions.invoke` 调它，按决定 70 同域跨能力默认放行（`scope_default`），能不能调只问统一权限服务与 `C-01..C-12` 安全底线，Manifest 不列二次白名单（见 [安全不变量](SECURITY-INVARIANTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与第 8 节）。
5. 改了公开合同就在 PR 里写对调用方的影响（公开 API 快照与 `pnpm api:update` 已随 `113-2` 退役）。
6. 用 `node scripts/gates/package-inventory.mjs --table` 核对本文「现行包清单」的机器列，补入新增包；保留原包的「计划深度」「审查」及证据，不用生成器默认的「待审」覆盖人工结论。
7. `pnpm boundary:check` 与 `pnpm health:check` 都要过。

### 不另建包的横向能力：技能目录

> **2026-11-30 [决定 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)（第 127 批）衔接**：提示词与角色指令正文将在第 127 批升格为独立横向包 `horizontal/prompts`（[提示词与文案资产治理](../../specs/prompt-governance/spec.md)）；**技能目录（`system.skills`）仍留在 Agent 定义登记，不另建包**。随系统自带技能已按 SLIM-09 统一归入 `plugins/content` 内容技能包体系（均不是 workspace 包）。

技能目录（`system.skills`：`skills.catalog.list`、`skills.body.read`、`skills.resource.read`、`skills.settings.set`、`skills.import.preview`、`skills.import.confirm`、`skills.kit.report`，以及 `skills.cases.*`、`skills.trials.run`、`skills.authored.revise`、`skills.sources.read`、`skills.lineage.dismiss`；保存在 `plugin-install`）没有自己的 `horizontal/` 包，是宿主 Agent 定义登记的扩展。这是有意的，不是漏建：

- `horizontal/prompts` 不依赖技能目录：指令要照的技能正文由 `apps/local-host` 装配层读好，经 `PromptRequest.methods` 交给 `prepare()`（第 127 批 127-3）。角色装配的技能由 `horizontal/agent-host` 经 `AgentRoundSkillCatalog.assembled` 列出，读取规则仍归技能目录。
- 技能和提示词、角色一样是插件声明给 Agent 的东西。Agent 定义登记已经按插件 UUID 安装状态与范围算出谁在用、谁停用（决定 70 已取消运行期发布者签名与信任分级）；另起一个服务包，就要再读一遍安装记录、再存一份状态，成了第二份事实（[SSOT](../SSOT-MATRIX.md)「Skill 包、目录和范围设置」）。
- 归属：技能的声明和正文归提供它的插件（Manifest 的 `methods`，内容包里的正文与资源，运行期无发布者验签，SDK 的 `skill-declarations.ts`、`skill-files.ts` 读写）；目录、开关、用量、已知答案与来源归 `apps/local-host/src/agent-definitions/`（`skill-catalog*.ts`、`skill-settings*.ts`、`skill-cases.ts`，Agent 定义库里的 `skill_settings`、`skill_uses`、`skill_cases`、`skill_lineage` 四张表）；合同在 `packages/contracts/src/services/skills.ts` 与 `services/agent-definitions.ts`（`SkillRef`）；一轮冻结与读正文在 `horizontal/agent-host`。
- 消费者：助理、Coding、委派（都只认目录给的 `SkillRef`，在一轮开始时由宿主核对）和能力包（`horizontal/kit` 读 `skills.kit.report`）。
- 能力包（`horizontal/kit`）是包，因为它汇总好几个主人的上报（八个 `*.kit.report` 动作）、自己不存东西，只做汇总；技能目录只有一个主人，所以不是包。
- 随系统自带的技能包已按 SLIM-09 统一归入 `plugins/content/` 内容包体系（声明 `system.default_state`），不是 workspace 包、也不进安装记录：`pnpm build` 将其构建输出到 `apps/local-host/dist/system-skills/`（非源码跟踪目录），技能目录直接读取构建产物并与安装包共用同一目录；自己写的技能按范围归属固定内容包 UUID（`SKILL_AUTHORED_PLUGIN_UUIDS`，无运行期签名与版本号、保存即生效），走同一条内容包路径，同样不新增包。

## 5. Adapter 放置

不设顶层 `adapters/`：

- SQLite、Filesystem、Blob：`packages/storage/src/adapters/`
- PTY：`horizontal/runtime-host/src/adapters/`
- Tauri、Keychain、Updater：`apps/desktop/adapters/`
- GitHub、Gmail、RSS 等插件的服务声明和实现位于 `plugins/official-integrations/catalog/`。来源拉取、账号检查和预览、网页搜索、文档导入、最近邮件与网站解析由 `ExtensionHost` 运行。宿主只向确认的地址附加凭据，负责公开抓取与本机命令执行。该包也提供品牌图标、OAuth 回调别名、本机 MCP 声明。

Adapter 只翻译 Port 与具体技术调用，不拥有业务事实。只有形成独立发布物或多个真实消费者的版本压力时，才升格为 package。

## 6. 自动门禁

F3 已建立自动门禁，覆盖：public entrypoint、禁止 deep import、Module/Plugin/App 依赖禁区、Contract 清单一致性、package 独立 typecheck/build、循环依赖、README/状态矩阵存在。门禁通过不等于功能实现完成；行为还需由对应垂直 Goal 的兼容与端到端测试证明。

本地使用：

```bash
pnpm boundary:test   # 用失败样例证明规则真的会拦截
pnpm boundary:check  # 扫描当前实际 workspace package
pnpm workspace:verify # 门禁 + 所有目标 package 的 build（每个包的 tsc 同时做类型检查，类型错误在这里就失败）
```

> CI 作业表与阻断护栏的唯一权威定义见 [`tooling/gates/README.md`](../../tooling/gates/README.md)（本节仅说明与包边界和 `test-selection` 选片相关的机制，不再维护第二份 CI 作业总表）。

2026-11-06 CI P0/P1：`scripts/ci-test-selection.mjs` 统一选择检查，普通 Markdown 文档（明确的根文档或 docs/specs 路径，排除 AGENTS、Skill、包 README、机器读取规范与发布资料）在 PR 和整个纯文档合并组上只保留护栏与密钥扫描，省去构建及运行测试。混入代码、未知路径或选择失败保留正常检查。代码构建固定验证 S-19 的密钥扫描与 8 道仓库护栏（`scripts/check-health-gates.mjs`），Linux 安全分片强制执行 Chrome 硬预检与 `--fail-on-all-skipped`。PR 和合并组按改动选择其余护栏与 CI 脚本自测；公共执行框架或未映射的输入运行整组，缺失或无效的文件选择也回到整组。夜间、手动和未复用的 main push 完整运行。`Verify` 只接受选择成功且明确允许的 skipped，失败和取消不能冒充跳过；名字及必需检查身份不变。

完整 Linux 安全测试 5 片、macOS 测试 2 片、产品子集 3 片（`113-2` 前是 8 片、2 片、6 片）。局部 PR 与 `merge_group` 按决定 85 均尊重 `test-selection` 精准选片与跳过（`some` 跑命中片，`whole` 或选择器故障/取消仍 fail-closed 回落完整分片，仅选择器成功且明确 `none` 时跳过），目标每片测试不超过 6 分钟（长单文件不可拆）。macOS 安全测试两片在 PR（`#2702`）和合并队列里均跳过，夜间运行与手动运行照跑；`Verify` 在 PR 与合并组里只把它们的「跳过」当作通过，失败或取消仍拦（用户 2026-12-06）。合并组比较 `merge_group.base_sha`，不只看最后一个父提交。shell/Python 按自身输入触发，不因普通 shell/Python 文件变动占用 macOS；`native-checks` 在仅改 `.github/workflows/ci.yml` 的非原生 Linux 作业时也返回 `none` 避免饿死 `macos-latest`，凡触及顶层配置、`native-checks:` 作业块、Rust/Swift/原生辅助程序或基线不可读仍 fail-closed 触发 `whole`。同一作业的各片使用相同的平台耗时表，按总 worker 与浏览器容量分配。Full 配置和刷新命令见 [并行开发](PARALLEL-DEVELOPMENT.md) 第 7 节。下列作业细节在对应检查被选择时适用。

Linux 先构建一次，各作业共用同一次构建的产物。`113-2`（决定 70）把原来的 `gates`、`gates-built`、两片 `gate-rules`、`secret-scan` 与 `shell-checks` 合成一个 `checks` 作业：密钥扫描、shell/Python 检查、护栏（`node scripts/check-health-gates.mjs`）、包边界、产品启动器类型检查、产品合同用例、`pnpm test:contracts`，以及改动碰到时的护栏与 CI 脚本自测（在临时仓库构造违规，验证工具会拒绝）。能挡合并的护栏只守 `C-01..C-12` 或防真实损毁，每道只看当前工作树，口径见 [tooling/gates/README.md](../../tooling/gates/README.md)。安全不变量（`pnpm test:security`）是单独的 `security-invariants` 作业，和下面的 `product-subset` 一样在 `Verify` 的 `needs` 里（决定 #14）：PR 与 `merge_group` 均按 `test-selection` 执行——`some` 跑命中项，`whole` 或选择故障/取消仍 fail-closed 跑整套，仅选择成功且明确 `none` 时跳过（见下方「产品子集作业」选择规则）。全量产品测试仅在 CI 夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包时跑（见并行开发第 7 节）；用户动线上的高信号产品用例由下面的 `product-subset` 作业在 Linux 上跑。

静态检查（Biome：空 `catch`、`as unknown as`、没处理的 promise、显式 `any`、`console`、`debugger`）留作 `pnpm lint` 与编辑器提醒，`113-2` 起不进 CI、没有按文件计数（规则表见 `tooling/gates/README.md`「Static checks」）。非 TypeScript 的代码不看数字、有告警就失败：`native-checks` 作业（macOS：`apps/desktop`、`apps/sync-worker` 与 `server/src` 的 `rustfmt --check`、`cargo clippy -D warnings` 与 `cargo test`，Rust 版本固定，同步 Worker 用 `wasm32-unknown-unknown` 目标；Swift 的 `swiftc -typecheck`）和 `checks` 作业里的 shell/Python 一步（被跟踪的 `.sh` 的 `shellcheck`，被跟踪的 `.py` 能解析），都经 `Verify` 挡合并。脚本是 `scripts/gates/native-checks.mjs`，规则的测试是 `tests/native-checks.test.mjs`。

`ci.yml` 原先另有不挡合并的 `linux-probe` 定时作业，已由每晚的 `.github/workflows/full-suite.yml` 全量替代并从 `ci.yml` 移除；本地仍保留 `scripts/ci-linux-probe.mjs` 及共享分类/执行模块（`scripts/ci-linux-probe/{select,run}.mjs`），按需执行 `--list`、`--only` 或 `--shard`：

- 每个文件经 `scripts/run-tests.mjs` 单独跑（环境和本地一样，每个文件一份新的 `MOLIS_WORK_HOME`），CI 里同时跑两个（`--jobs 2`）；失败的文件重跑一次（`--retries 1`），重跑通过的记为 `flaky`；每次尝试最多 10 分钟（`--timeout-seconds 600`），超时记 `timeout` 且不重跑；整体开始新文件的时间上限 85 分钟（`--budget-minutes 85`，每片各自），剩下的记 `not-run`，作业本身硬上限 120 分钟（每片各自，到点按取消处理，见下）。
- 每个文件按自己的源码（连同它引用的 `tests/` 下的辅助文件：沿着相对路径的 import 一路跟下去，测试里写的 `./fixtures/x.js` 指的是 `x.ts`，也跟）打标记。这是读文本的静态规则，看不到 `tests/` 以外的文件、拼出来的路径、测试起的子进程里发生的事，所以标记是线索不是证明。规则在 `scripts/ci-linux-probe/select.mjs`：`browser` 是文件名带 `.e2e.test.`，或出现 Chrome 的路径、调试端口，或引用 test-kit 的浏览器子路径 `@molis-ai/molis-work-test-kit/browser`（不跑，记 `excluded`）；`darwin` 是平台判断、Seatbelt、Keychain、launchctl、Swift 助手、`/Applications/` 这类 macOS 专有的路径与工具（照跑并标出，失败时先当作平台差异读）；`live` 是文件名带 `live`，或用 `MOLIS_WORK_LIVE_*` 这类真实模型、真实网络的开关（探针不把这些开关传给测试，所以文件里的 live 测试会跳过）。整个文件只有 live 测试的（如 `tests/prologue-node-live.test.ts`）记 `skipped`，不算通过；文件里还有别的测试在跑的，没失败就是 `pass`，跳过的个数记在 `report.json` 的 `skipped`，摘要里列在「Passed with some tests skipped」下，仍进 `pass.txt`（通过的只是在 Linux 上真正跑到的那一部分）。
- 结果：`pass`（至少一个测试体跑过且没有失败，文件里跳过的测试只计数）、`flaky`、`skipped`（整个文件没有测试体运行）、`fail`、`timeout`、`not-run`（没有结果：时间上限用完、或这次运行被取消时还没出结果，包括当时正在跑的那个）、`excluded`。测试文件失败是数据，探针照常以 0 退出；退出 2 只表示探针自己跑不了（参数错、没选中文件、平台不是 `--expect-platform`）；被信号取消时退出 128 加信号号，部分报告已经写好。
- 旧 `linux-probe` 按六片产出报告。读历史运行 `37895261962` 时，`report.json` 记录逐文件标记、计数、耗时、尝试次数、失败节选和结束原因，`pass.txt` 是当时筛选产品子集的依据，`summary.md` 汇总异常。
- 探针逐文件保存进度。取消或超时留下的部分报告只覆盖已跑到的文件。检查 `endedBy`、`Incomplete` 和 `not-run`，不能把未执行项算作通过。当前 `ci.yml` 没有 `linux_probe` 触发参数。`full-suite.yml` 手动选文件的输入为 `only_files`。

本机 `node scripts/ci-linux-probe.mjs --list` 只列出选择和标记。`--only <正则>` 限定文件，`--shard <k>/<n>` 选择其中一片。结果只代表实际运行平台。规则测试见 `tests/ci-linux-probe.test.ts`。


### 产品子集作业（W2-16，决定 #14）

`ci.yml` 的 `product-subset` 作业把用户动线上的产品用例放进 CI。依据同一个决定：先单独作为一个作业跑了约两周，不挡合并；本次落实决定 #14 后，它在 `Verify` 的 `needs` 里，红了 `Verify` 就红。必需检查仍只有 `Verify`，分支保护不动。它在三个独立 ubuntu runner 上（`113-2` 前是六个）解开共用的构建，再用 `scripts/ci-product-subset.mjs` 把 `tests/ci-product-subset.txt` 里的文件逐个跑一遍。`--shard k/3` 按耗时权重分配，互斥且合起来覆盖完整清单；完整清单与隔离规则在分片之前校验，不要求单片再次包含全部冒烟。各分片都必须通过才算完整子集通过，`fail-fast: false` 保留另一片的结果。逐个跑的做法和探针共用一份（`scripts/ci-linux-probe/run.mjs`：每个文件经 `scripts/run-tests.mjs` 单独跑，各有一份 `MOLIS_WORK_HOME`，非浏览器文件 4 个同时跑（`--jobs 4`，2026-10-14 从 2 提上来，趁作业还不挡合并看负载会不会让文件变得不稳定），失败的文件重跑一次，重跑通过的记 `flaky`，超时的杀掉整个进程组）；和探针不同，它有结论，会让作业变红。

- **清单** `tests/ci-product-subset.txt`：一行一个文件，`#` 开头是注释，开头那段注释写着取舍的规矩。按决定 85（2026-12-06）精简为 **≤80 个高信号核心文件**（由历史 408/442 个瘦身而来，原有纯安全用例全部收口进 `package.json` 的 `test:security`）：保留 `tests/i18n.test.ts`、3 到 5 个黄金浏览器冒烟以及覆盖各垂直核心主流程的快速稳定契约测试，在 3 个独立 ubuntu runner 上分片执行。清单代表「快而稳、高信号」的核心阻断集，不是全量；全量产品回归仅由 CI `.github/workflows/full-suite.yml`（夜间 `main`、阶段关口 `57`/`76`/`90` 与核心引擎换包）执行，**本机不跑全量**（macOS 专有用例按需定向补验）。
- **浏览器冒烟**：3 到 5 个（清单里被探针规则认作浏览器文件的就是冒烟），分别从新建项目、直接地址进工作台、Goal 页跟随外部改动、离开 Coding 会话回项目选择器、助理底栏收消息进去。先于其他文件跑，一次一个，不与别的测试争 CPU；每个有自己的时限（`--browser-timeout-seconds 240`）和一份整体预算（`--browser-budget-minutes 8`）。作业用 runner 镜像里的 Chrome，经 `MOLIS_WORK_TEST_CHROME` 指向一个加了 `--no-sandbox` 的包装脚本（内核限制非特权用户命名空间的 runner 上需要）。没有 Chrome 时冒烟全部跳过，而整个文件都跳过的算失败：什么也没验证过。
- **时间预算**：每片其余文件 15 分钟（`--budget-minutes 15`），每个文件 180 秒；到点不再开始新文件，也不再重试失败的文件（重试是新的一次开始），没轮到的记 `not-run`，算失败（清单比预算长了：缩短清单，或在评审里调预算）；作业总上限 35 分钟，装得下最坏的情形：安装与构建约 2 分钟，冒烟预算 8 分钟加最后一个冒烟的一次尝试 4 分钟，其余文件预算 15 分钟加最长的一次尝试（隔离的冒烟排在最后，也是 4 分钟），共 33 分钟（`tests/ci-product-subset.test.ts` 里有一条断言按参数算这个数）。PR 与 `merge_group` 均按 `test-selection` 执行：仅选择器成功且 mode 为 `some` 时定向运行选中分片、明确 `none` 时跳过，`whole` 或选择器故障/取消时一律 fail-closed 跑完整 3 片。摘要里列出各阶段用了多少、最慢的文件。
- **结论**：被计入的文件里有失败、超时、整个文件都跳过、或没轮到的，退出 1；`flaky`（重跑通过）不算失败，在摘要里单列并附一条可贴的隔离条目，重跑时整个文件都跳过的不算重跑通过，文件仍记为失败；退出 2 是起不来（参数、平台不是 `--expect-platform`、清单或隔离文件违反规则、隔离项的 `since` 比当天晚一天以上）；被信号取消时退出 128 加信号号，先停掉正在跑的测试、写一份部分报告并附到作业摘要（和探针一样；`report.json`、`summary.md` 分别作为名为 `product-subset-1`、`product-subset-2` 的产物保留 30 天）。
- **隔离名单** `tests/quarantine.json`（`{ "entries": [...] }`）：不稳定的文件记一条，写 `file`、`owner`（`.github/CODEOWNERS` 里的账号）、`since`、`expires`、`reason`。被隔离的文件仍在清单里，仍然会被跑（排在计入的文件之后，用剩下的预算，不重试），结果显示在摘要里，但不计入结论；不跳过、不放宽任何断言，CI Full 和探针也照跑，本机按文件定向复验。`expires` 当天仍有效，过了那天文件自动重新计入，摘要里单列「Quarantine ended」；到期日不能超过 `since` 之后 30 天，而 `since` 不能比运行当天晚（晚一天以内按时区放过，更晚的运行器退出 2、什么也不跑），所以不能靠把日期写到将来来拉长。续期只有一种办法：把 `since` 改成较新的日期，那是对一个看得见的文件的改动，要过评审；规则分不出它和新开一条隔离的区别。要么修好，要么在评审里把它从清单拿掉。最多 10 条，且仍计入的冒烟不少于 3 个。
- **独占一台机器的文件**：自己会起子进程、和别的文件同时跑会抢 CPU 的测试，在文件头写一行 `// @runs-alone: <原因>`（`scripts/ci-product-subset/plan.mjs` 的 `RUNS_ALONE`）。分片规划把它的时长整段算进所在片，运行器在冒烟之后、其余文件之前一次只跑一个这样的文件；不按文件名开名单（`113-2`，一个耗时的测试文件两次在 4 个文件同跑时超时后加）。
- **规则的检查**：清单和隔离文件的规则（行格式、文件存在、不重复、不含 live 与 macOS 专有的文件、冒烟 3 到 5 个、i18n 测试在内、隔离项的字段、账号、日期、30 天、条数）在 `scripts/ci-product-subset/plan.mjs`，由运行器自己检查：清单或隔离文件有错，运行器退出 2、作业失败（`113-2` 起不再另在 `pnpm health:check` 里查）。产品子集作业在 `Verify` 里，所以：清单里的用例重命名、删除，或被加上 macOS 专有、live 的用法，要在同一个 PR 里改清单（W2-16 实现时加的，决定 #14 说的是作业不挡合并；记在 spec §1 同一行）。要日期才能判断的两条（隔离到期、`since` 不在将来）由运行器按当天日期判断。「清单里没有阻塞作业已经跑的用例」这一条由 `tests/ci-product-subset-plan.test.ts` 查：读 `ci.yml` 里阻塞作业（`verify` 的 `needs`）各步点名的测试文件，和这些步骤经 `pnpm <脚本>` 走到的根 `package.json` 脚本点名的（一层层往下跟，`pnpm --filter` 的包脚本不算）；某个脚本文件自己再启动的测试看不到，那种情形要在清单头部的取舍里手工核对。变异用例是 `tests/ci-product-subset-plan.test.ts`（这些规则）和 `tests/ci-product-subset.test.ts`（运行器的每种结果、两份预算、隔离到期、阶段顺序、取消、拒绝启动、`ci.yml` 里这个作业的形状），都在 `checks` 作业的护栏与 CI 脚本自测一步里跑。
- **PR 与 `merge_group` 统一按改动挑选，必要时 fail-closed 整套**（决定 85 扩展自 T-130）：
  - 怎么挑：PR 与合并队列（`merge_group`，比对 `merge_group.base_sha`）先跑不装依赖的 `test-selection`（`scripts/ci-test-selection.mjs`）。它用 `scripts/affected-tests.mjs --base <base> --json --wide` 选出改动碰到的用例，取其中在本清单里的文件，交给运行器的 `--only`。隔离的文件被选中了照样跑、照样不计。
  - 起几片：选中的不超过一片的量（冒烟单独算）就只起一片；一个都没选中且选择器成功时返回 `none` 跳过作业。
  - 什么时候整套跑：`affected-tests` 建议全量（如跨 8 个及以上包、共享核心、核心装配等）；有改动的源码文件没有用例读；改了作业赖以运行的文件（清单、隔离文件、运行器、`ci.yml`、根 `package.json`、锁文件、`skills/`、`vendor/` 等）或挑选与运行器加载的文件（`affected-tests`、`package-dev-requirements.mjs`、`scripts/ci-linux-probe/`、`machine-slot.mjs`、清单的读法；用例顺着 import 找，漏一个就红）；`affected-tests` 的回答缺了 `tests`、`full`、`changes`、`uncovered` 中任何一项；挑选本身出任何错。只有在 PR 或 `merge_group` 上 `test-selection` 成功且对应 mode 为 `some` 时才使用选中的文件和分片输出；`whole`、空值、未知 mode、失败或取消时，即使残留了一部分输出，也 fail-closed 按整张清单 3 片完整跑。
  - 合法跳过：只在 PR 或 `merge_group` 上、选择器明确成功且对应 mode 为 `none` 时跳过该作业（`account-login`、`security-invariants`、`product-subset` 同理）。`Verify` 直接读取选择器结果和对应 mode，分别核每项的 `skipped`；`some`/`whole`、空或未知 mode、选择失败/取消都不能豁免。
  - 其他事件：直推 `main`、每晚和手动运行不挑，完整运行全部 3 片；合并队列已验过的 `push main` 和别的挡合并作业一样跳过（`queue-check`）。
  - `security-invariants` 作业按同一个办法挑 `test:security` 的文件（完整 5 片 Linux；macOS 两片在 PR 与 `merge_group` 均跳过，夜间/手动照跑）。
  - `native-checks`（macOS 的 Rust 和 Swift 检查）读同一个选择的 `native_mode`：`none` 才跳过，PR 和合并队列条目都适用；按决定 85 Item #3，若仅修改 `.github/workflows/ci.yml` 中非原生的 Linux 作业（未触及顶层配置、`native-checks:` 作业块、尾随顶层键或原生源码且基线可读），`decideNative` 返回 `none` 避免饿死 `macos-latest`；工作台词典文件只在其中桌面词（`workbench.native-*`）与基线不同时才算（决定 97、127-4b），其余一律 fail-closed 回落 `whole`（规则与触发路径见 `tooling/gates/README.md`「Rust、Swift、shell 与 Python」；`tests/ci-test-selection.test.ts` RAC-1766、`tests/ci-queue-verified.test.ts` RAC-1907）。
  - 规则钉在 `tests/ci-test-selection.test.ts`（`checks` 作业里跑）。
- **本机**：`node scripts/ci-product-subset.mjs --list` 只列会跑什么、哪些被隔离、哪些已到期，什么也不跑；`--only <正则>` 限定文件，可以在本机试一两个文件（本机的结果不是 Linux 结果，摘要里会写明）。
- **并入 `Verify`**（决定 #14，本次窄合同）：`product-subset` 和 `security-invariants` 在 `verify` 作业的 `needs` 和它最后一步的检查里，没有 `continue-on-error`，作业名不再写「not required yet」；`tests/ci-product-subset.test.ts` 和 `tests/ci-queue-verified.test.ts`（RAC-1901 到 RAC-1903）钉住这个状态。必需检查仍然只有 `Verify`，名字与分支保护都不变。`test-selection` 和 `queue-check` 是辅助 needs，不算九项必须成功的测试结果；失败的选择器不妨碍整套实际成功的结果通过。

门禁由两层组成：

- `packages/test-kit` 的根入口提供纯规则与隔离测试原语：输入“谁在 import 谁”，返回具体违规（不读取数据库，也不复制业务判断）；并按决定 85 提供零内置插件内存假宿主 `createIsolatedPluginHarness`（与 `IsolatedHostBoundaryError` / `ISOLATED_HOST_CROSS_PLUGIN_DENIED`，`<5 ms` 启动、默认挂载 0 个无关内置插件，作为新插件与模块单测的默认隔离夹具，防「改 A 崩 B」）。子路径 `/browser` 是与业务无关的无头 Chrome 驱动（找 Chrome、启动与关闭、DevTools 命令、页内等待与点击），只用 Node 内置的 `WebSocket` 与 `node:child_process` 等内置模块；产品选择器与产品诊断留在 `tests/fixtures/`（`goal-browser.ts`、`plugin-builder-browser.ts`），在它之上加。子路径 `/local-host-http` 是访问本机 Host HTTP 管理接口的客户端（闸门要的请求头、被拒绝的状态与代码，授权、撤权、建项目、装插件，一组授权按声明的依赖排序），只用 Node 内置的 `fetch` 与 `node:crypto`，类型只来自合同包的 `platform/actions`；宿主装配（`serveTestHost`、`openTestHome`）留在 `tests/fixtures/test-home.ts`，在它之上加。例外名单 `APP_IMPORT_ALLOWLIST`、`PLUGIN_MODULE_IMPORT_ALLOWLIST`（`packages/test-kit/src/boundaries.ts`）按包路径记边，只许减少，`packages/test-kit/tests/boundaries.test.mjs` 把它们逐项钉死；`unusedLayerExceptions` 找出名单里没有被用到的边。
- `scripts/check-package-boundaries.mjs` 读取 workspace manifest 与源码 import，把实际仓库信息交给纯规则，并检查依赖环和 Contract/README 清单。它记下每个 import 和 manifest 依赖实际有的边，名单里列了而仓库里没有任何 import 或依赖用到的边会报 `layer-exception-unused`：一条已经不存在的边不会留在名单里等着悄悄回来。 平台模块的「主人文件必须存在、合同必须含某几个名字」锁（Artifacts、Private Work Context、Runtime Host）已在 `113-2` 删除（用户 12-03），点名 Goals、Feed 的历史扫描与命令行/MCP 形状扫描已按用户 11-29 第一堆与 12-01 决定 ① 删除；模块边界由 deep import、层方向（horizontal 不引 module/app/plugin）、依赖成环与平台不 import 插件几项检查兜住，模块入口不新增 Repository/Store 导出由评审把关（原 `moduleRepositoryExports` 计数已随 `113-2` 退役），表的读写归属由护栏 `tooling/gates/table-owners.json` 兜住（逐项对照见 PR #2553 描述）。仍在的 Integration 一段只做反向核对：宿主与工作台除生成的驱动清单外不写集成包名与提供方端点，退役的按提供方文件不许回来。回归：`tests/package-boundary-must-contain.test.mjs`。插件包完整性（`scripts/gates/plugin-package-integrity.mjs`，用户 12-01 决定 ②）对 `plugins/`、`examples/` 下每个随包带 `manifest.json` 的插件统一检查：Manifest 能解析、`plugin_uuid` 是 UUID、`entrypoints` 非空、`package.json` 的 `files` 含 `manifest.json`，`src/index.ts` 若写了 `plugin_uuid` 字面值须与 Manifest 一致；不点名任何插件。
- 动作合同的公共入口 `platform/actions` 另有包内检查。若它导出的协议经静态运行时导入又回到入口，`action-contract-cycle` 打出整条回路。协议可从错误类、动作客户端等定义文件取值；纯类型依赖与延迟导入继续按原规则使用。

原先由 `pnpm health:check` 对照 merge-base 只许减少的结构数字（`contractsPurity`、`hostEntryExports`、`moduleRepositoryExports`、`typedCapabilities`、`layerExceptions` 计数、`hostPluginFiles`、`registerProviderSites`、`hybridPlugins`、`pluginOutsideMentions`）和内核两半的 K1–K5 规则（`scripts/gates/kernel-contextual.mjs`）已随 `113-2` 退役（决定 70）。它们守的规矩照旧，作者自查、评审时看：

- 合同包只放类型、Schema 与无副作用的小函数（N-11）。
- 宿主入口 `apps/local-host/src/index.ts` 不新增 `export *`。
- Module 入口不新增 `…Repository`/`…Store` 导出（§3）。
- 对外只走动作，不再新增 typed 能力定义或注册口（N-12）。
- `APP_IMPORT_ALLOWLIST`、`PLUGIN_MODULE_IMPORT_ALLOWLIST` 只删不加；名单里用不到的边仍由 `pnpm boundary:check` 的 `layer-exception-unused` 拒绝。
- 插件包用 `manifest.plugin_uuid` 声明身份。宿主与工作台从声明读取页面和资源的键，不从包名、贡献名或源码目录推算。
- 新的内置插件只经 Plugin Runtime 装配，包名不出现在它自己的包和生成的登记表之外（`tests/plugin-registry-generation.test.ts` 仍会核对）。
- 内核核心不导入、不转出情境排序（情境排序走子入口 `@molis-ai/molis-work-kernel/contextual`）；情境排序只读 `contracts/platform/actions`、`contracts/services/contextual` 与 `node:crypto`，不做 I/O、不持有模块级可变状态，不点名插件或能力 id。其中导入方向按[决定 89](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-89)又回到 `pnpm boundary:check`（`scripts/check-package-boundaries.mjs` 的 `checkKernelContextualBoundary`，测试 `tests/kernel-contextual-boundary.test.mjs`）。

旧根 `src/` 与 0.1.x 的根 SDK 都已退出产品实现，根包 `@molis-ai/molis-work` 只发布命令行入口，不导出代码。`pnpm boundary:check` 拒绝任何根目录 `src/`（不再有兼容白名单）；原 `pnpm health:check` 的巨大单元门禁（`scripts/gates/giant-units.mjs`）已随 `113-2` 退役，文件（800 行）、类（300 行 / 25 方法）与函数（150 行）的长度上限改为评审建议（见 [代码质量与防腐规范 §1](CODE-QUALITY-AND-ANTICORRUPTION.md#1-单一职责与反过度抽象)）。

Goals 的十四个 typed 桥已删除；`tests/goal-management-identity.test.ts` 验旧 literal 经公开 Host/SDK 一律被拒绝；`tests/typed-registry-inventory.test.ts` 核实际 Host 剩余宿主内注册和 Goals 动作目录。CLI 与管理 MCP 只经宿主造的审阅端口调平台的两个审阅操作（`bindStandaloneReviewActions`／`residentManagementActions`；插件声明的管理动作已于第 44B 批删除；MCP 只接审阅端口或 null）。越权、绕路与身份丢失由 `tests/cli-goals-actions.test.ts`、`tests/mcp-management-actions.test.ts`、`tests/resident-management-actions.test.ts` 的拒绝用例证明（原 `checkGoalTransportCallers` 等形状扫描按用户 12-01 决定 ① 删除）。Host 只对未登记到当前 Home 的项目保留原 `client(reference).withScope(() => undefined)` 空 scope；已登记项目从目录取得原路径与项目身份，避免转发进程先打开项目，Apps MCP 不持有客户端，标准 MCP 按 Action 目录发现，不要求恢复已退出的旧 MCP snapshot 分支。它们仍不得越过 Host 直接读写领域 owner。不再新增 typed 能力（原 `typedCapabilities` 计数已退役，评审时看）。

Repository 仅内部可见是目标约束；当前 Goals/Artifacts 等 public entrypoint 仍导出构造类型，尚待将 Host 装配与普通消费者接口分清。现有导出不再新增（原 `moduleRepositoryExports` 计数已随 `113-2` 退役，评审时看）。不能将现有导出视为任意调用 Store 的许可，也不能把计数退役当成边界已完成收口。


## 7. 现行包清单

状态词汇的 contracts 子路径是 `/platform/state-vocabulary`；SDK 的 `/state-machine` 依赖此层的状态声明与家族合同。插件库、状态转换和写入归事实主人。

包登记的唯一事实源是 `scripts/workspace-packages.mjs`；本表记录层、代码判定的状态及人工审查。本表的核对门禁已随 `113-2` 退役（决定 70）；`node scripts/gates/package-inventory.mjs --check` 仍可按需核对：每个登记包恰好一行，层、状态与代码一致，各列符合取值规则。增删包、插件迁到 Plugin Runtime 或 import 可达性改变后，同一 PR 更新对应行。

`node scripts/gates/package-inventory.mjs --table` 重新量机器列，也重新建议计划深度，并默认输出「待审」。更新时须按包路径保留既有「计划深度」「审查」及审查证据，不能整表覆盖人工结论。数字列只检查写法，不逐次比较实测值；要刷新数字时才重测。

本表沿用 2026-10-26 从 #1295 收口组合（`cbf060ca` 加原 `eb617d59` 增量）生成的记录及后续已采用更新，保留原人工列和证据切点；涉及的 owner 行仍待固定头增量复审。历史逐包结论见[防腐 spec §12.9](../../specs/archive/repository-anti-corruption/spec.md#129-已完成源码审查的逐包结论持续归回整改另计)，缺陷修复与运行未完成项见该 spec §12.8/§12.11。本次迁出不把「待审」改为「已审」，也不以历史包数代替当前登记。

### 列的口径

- 层：登记里的 `kind`，中文名由 `scripts/gates/package-inventory.mjs` 的 `LAYERS` 给出。包的职责、owner 和成熟度仍归 SSOT；不在这里另写一份可修改的包登记。
- 源文件、行数：`<包>/src/` 下的 `.ts`、`.mts`，不含 `.d.ts`、测试、`dist`、`fixtures`；行数按换行切开的段数计算。最大文件路径相对 `src/`。与 `scripts/gates/giant-units.mjs` 共用同一源码计数口径（巨大单元门禁已随 `113-2` 退役，长度改为评审建议，见 [代码质量与防腐规范 §1](CODE-QUALITY-AND-ANTICORRUPTION.md#1-单一职责与反过度抽象)）。
- 公开入口：`package.json` 的 `exports` 条数。依赖内部包：`dependencies` 里的 workspace 包个数。被依赖：反方向的个数。
- 状态：从 `apps/desktop` 出发沿包内 `.ts`/`.mts` 的 import 判断可达性，包含启动器和类型导入，不含测试、声明文件、夹具或模板字符串里的生成代码。非内置插件可达时为「在用」；内置插件可达时再按下表区分。

| 状态 | 代码里的判定 |
| --- | --- |
| 在用 | 从产品入口 `apps/desktop` 可达，且不是内置插件 |
| Runtime | 可达的内置插件，其登记声明工厂（`create`、`package_name`、`factory_export`；预装插件可在 Manifest 中声明 `runtime: { scope: "home" }`，外部包安装到个人空间须经本人确认，见 S-80），或项目监督器 `apps/local-host/src/project-plugins.ts` 包含其包名 |
| 构建期 | 可达的内置插件，没有上述 Runtime 声明且项目监督器没有其包名；旧路径冻结名单在 `tests/builtin-plugin-assembly-gate.test.ts`，只许减少 |
| 非产品 | 从产品入口不可达；有自己的启动器或仅被测试导入不等于从产品入口可达 |

**计划深度**按风险定。四个量各给分：源文件行数 ≥ 9,000 记 2 分、≥ 3,000 记 1 分；2026-09-08（Cutover）以来碰过这个包的非合并提交数 ≥ 100 记 2 分、≥ 40 记 1 分；被依赖数 ≥ 17 记 2 分、≥ 4 记 1 分；按 `package-inventory.mjs --table` 对当前源码量出的超大单元数（仅用于建议计划深度，`113-2` 起不作门禁）≥ 10 记 2 分、≥ 4 记 1 分。总分 ≥ 4 为「深」。另有两个包放在授权脊梁上，也列「深」：`packages/kernel`（`ActionService`：可信身份、`beforeEffect`、撤销后不再写，见 `AGENTS.md` 硬约束）和 `packages/plugin-runtime`（安装、启停与授权生命周期；决定 70 已取消运行期签名）；每个能力调用和每次插件安装都经过它们，体量小，出错的代价最大。其余有 ≥ 1,000 行源码、或有超大单元、或被 ≥ 3 个包依赖的为「中」，再其余为「浅」。深度是人工计划，`--check` 只校验「深/中/浅」取值；跨过风险阈值不会自动改列或让检查失败，审查时再判定。

**审查**：「待审」包含尚未开始和已开始但未审完；「已审」须有完整逐包结论和已核实的实现覆盖。历史结论仍在上述防腐 spec 的对应证据节，后续增量复审注明准确包与证据切点。代码审查、缺陷修复、工程通过、产品实操分别判定，任何一项不能代替另一项。

| 包 | 层 | 源文件 | 行数 | 最大文件 | 公开入口 | 依赖内部包 | 被依赖 | 状态 | 计划深度 | 审查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `apps/cli` | 应用 | 4 | 209 | `protocol.ts` 115 | 1 | 1 | 1 | 在用 | 浅 | 已审 |
| `apps/desktop` | 应用 | 6 | 255 | `shell.ts` 187 | 1 | 5 | 0 | 在用 | 中 | 已审 |
| `apps/local-host` | 应用 | 870 | 122,398 | `connectors/oauth.ts` 2,134 | 1 | 60 | 1 | 在用 | 深 | 待审 |
| `apps/mcp` | 应用 | 14 | 969 | `runtime-context-tools.ts` 188 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `apps/server` | 应用 | 3 | 104 | `main.ts` 88 | 1 | 2 | 0 | 在用 | 浅 | 已审 |
| `apps/workbench` | 应用 | 547 | 78,615 | `browser/plugin-frame/parent.ts` 963 | 4 | 28 | 1 | 在用 | 深 | 已审 |
| `horizontal/account` | 横向 | 18 | 1,642 | `session-manager.ts` 310 | 1 | 2 | 1 | 在用 | 中 | 待审 |
| `horizontal/agent-host` | 横向 | 149 | 24,155 | `reviews.ts` 1,116 | 2 | 3 | 1 | 在用 | 深 | 已审 |
| `horizontal/appearance` | 横向 | 7 | 593 | `selection.ts` 123 | 1 | 4 | 1 | 在用 | 浅 | 待审 |
| `horizontal/blueprints` | 横向 | 6 | 873 | `adopt.ts` 321 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `horizontal/evaluation` | 横向 | 11 | 2,828 | `rules.ts` 723 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/kit` | 横向 | 1 | 355 | `index.ts` 355 | 1 | 1 | 1 | 在用 | 浅 | 待审 |
| `horizontal/knowledge` | 横向 | 11 | 1,613 | `index.ts` 533 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `horizontal/mainline` | 横向 | 4 | 1,247 | `index.ts` 501 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `horizontal/memory` | 横向 | 39 | 6,259 | `service.ts` 1,394 | 1 | 3 | 1 | 在用 | 中 | 已审 |
| `horizontal/observation` | 横向 | 23 | 3,479 | `read-actions.ts` 545 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/permissions` | 横向 | 11 | 1,617 | `permission-service.ts` 552 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/placement` | 横向 | 6 | 1,321 | `index.ts` 1,023 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `horizontal/plugin-studio` | 横向 | 18 | 1,902 | `build.ts` 385 | 2 | 3 | 2 | 在用 | 中 | 已审 |
| `horizontal/prompts` | 横向 | 7 | 488 | `register.ts` 282 | 1 | 4 | 2 | 在用 | 浅 | 待审 |
| `horizontal/runtime-host` | 横向 | 4 | 668 | `adapters/terminal-pty-env.ts` 322 | 1 | 1 | 2 | 在用 | 浅 | 已审 |
| `horizontal/scheduler` | 横向 | 2 | 392 | `due-registry.ts` 362 | 1 | 3 | 1 | 在用 | 中 | 已审 |
| `horizontal/search` | 横向 | 3 | 1,137 | `index.ts` 830 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `horizontal/sessions` | 横向 | 25 | 7,086 | `adapters/shared.ts` 880 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/surfaces` | 横向 | 16 | 1,707 | `objects.ts` 287 | 1 | 2 | 1 | 在用 | 中 | 待审 |
| `modules/acceptance` | 模块 | 6 | 778 | `service.ts` 261 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `modules/artifacts` | 模块 | 30 | 2,836 | `service.ts` 343 | 1 | 2 | 2 | 在用 | 中 | 待审 |
| `modules/attention-resumption` | 模块 | 2 | 226 | `index.ts` 151 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `modules/characters` | 模块 | 17 | 1,361 | `roles.ts` 372 | 1 | 3 | 1 | 在用 | 浅 | 已审 |
| `modules/context-ledger` | 模块 | 7 | 468 | `repository.ts` 122 | 1 | 1 | 1 | 在用 | 浅 | 已审 |
| `modules/judgment-rules` | 模块 | 18 | 2,198 | `store.ts` 337 | 1 | 3 | 1 | 在用 | 中 | 已审 |
| `modules/local-collab` | 模块 | 19 | 1,358 | `identity.ts` 180 | 1 | 3 | 2 | 在用 | 中 | 已审 |
| `modules/private-work-context` | 模块 | 11 | 1,299 | `context-bindings.ts` 367 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `modules/projects` | 模块 | 24 | 3,004 | `workspace.ts` 436 | 1 | 3 | 2 | 在用 | 中 | 已审 |
| `modules/shelf` | 模块 | 94 | 9,255 | `surface/styles.ts` 592 | 4 | 2 | 3 | 在用 | 中 | 已审 |
| `modules/sync-replication` | 模块 | 26 | 1,858 | `index.ts` 679 | 2 | 3 | 1 | 在用 | 深 | 待审 |
| `packages/contracts` | 基础 | 229 | 34,205 | `platform/ui.ts` 849 | 100 | 0 | 66 | 在用 | 深 | 待审 |
| `packages/design-system` | 基础 | 124 | 16,361 | `styles/craft-finish.ts` 1,947 | 8 | 2 | 4 | 在用 | 深 | 已审 |
| `packages/kernel` | 基础 | 21 | 4,073 | `action-service.ts` 1,256 | 2 | 2 | 1 | 在用 | 深 | 已审 |
| `packages/plugin-runtime` | 基础 | 66 | 9,849 | `supervisor.ts` 679 | 2 | 2 | 2 | 在用 | 深 | 待审 |
| `packages/plugin-sdk` | 基础 | 173 | 20,879 | `browser.ts` 447 | 19 | 1 | 57 | 在用 | 中 | 待审 |
| `packages/storage` | 基础 | 40 | 4,941 | `adapters/file-secret-store.ts` 672 | 1 | 2 | 23 | 在用 | 中 | 已审 |
| `packages/sync-journal` | 基础 | 8 | 918 | `replica.ts` 443 | 1 | 3 | 9 | 在用 | 中 | 待审 |
| `packages/test-kit` | 基础 | 16 | 2,098 | `boundaries.ts` 753 | 4 | 2 | 0 | 非产品 | 中 | 已审 |
| `packages/ui-host` | 基础 | 15 | 1,122 | `request-client.ts` 319 | 3 | 2 | 2 | 在用 | 浅 | 已审 |
| `plugins/native/coding` | 插件 | 243 | 27,932 | `ui.ts` 734 | 4 | 2 | 3 | Runtime | 深 | 已审 |
| `plugins/native/cognia` | 插件 | 40 | 2,088 | `store.ts` 185 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/dataset` | 插件 | 36 | 3,075 | `store.ts` 572 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/diff` | 插件 | 15 | 829 | `comparison.ts` 207 | 3 | 2 | 3 | Runtime | 浅 | 已审 |
| `plugins/native/feed` | 插件 | 122 | 13,740 | `store/listener.ts` 788 | 4 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/form` | 插件 | 41 | 3,685 | `store.ts` 541 | 3 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/git` | 插件 | 46 | 4,967 | `operations.ts` 450 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/goals` | 插件 | 268 | 31,087 | `browser/factory.ts` 811 | 6 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/images` | 插件 | 43 | 3,133 | `service.ts` 362 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/inbox` | 插件 | 29 | 2,533 | `plugin.ts` 292 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/issues` | 插件 | 33 | 2,129 | `browser/capture.ts` 188 | 2 | 2 | 2 | Runtime | 浅 | 已审 |
| `plugins/native/jelly` | 插件 | 31 | 3,432 | `browser/client.ts` 754 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/lingguang` | 插件 | 30 | 2,476 | `store.ts` 432 | 3 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/pages` | 插件 | 128 | 18,950 | `styles.ts` 823 | 4 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/ppt` | 插件 | 41 | 3,278 | `store.ts` 327 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/risk` | 插件 | 28 | 2,293 | `browser/client.ts` 441 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/schedule` | 插件 | 52 | 4,648 | `tasks.ts` 352 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/todo` | 插件 | 58 | 6,749 | `organize.ts` 432 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/work-brief` | 插件 | 28 | 2,526 | `briefs.ts` 300 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/workflows` | 插件 | 50 | 5,423 | `model.ts` 438 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/official-integrations/catalog` | 插件 | 59 | 7,983 | `catalog.ts` 1,012 | 4 | 2 | 1 | 非产品 | 中 | 已审 |
| `tooling/design-board` | 工具 | 46 | 5,803 | `catalog.ts` 678 | 1 | 6 | 0 | 在用 | 中 | 已审 |
| `tooling/plugin-cli` | 工具 | 9 | 745 | `cli.ts` 167 | 1 | 3 | 0 | 在用 | 浅 | 已审 |
| `tooling/translation-check` | 工具 | 4 | 1,230 | `scan.ts` 754 | 1 | 2 | 1 | 在用 | 中 | 待审 |

## 8. 第 113 批的终态与五条主链

第 113 批做完时包的去向、各包唯一职责与事实主人，逐包写在[终态包清单](../../specs/slimming-and-unified-permissions/end-state-packages.md)。第 113 批各子 PR 对照它验收，`113-8` 只做对账（总规范 §7.1）。第 7 节仍是现行清单：哪个包被删、被并，由做这件事的 PR 同时改第 7 节的那一行。

**包数：** 第 113 批起步 75 个工作区包，现行 **67 个工作区包**（含 `packages/sync-journal`。`packages/plugin-sandbox`、`packages/im-ui`、`horizontal/home`、`horizontal/evidence`、`horizontal/connector-host`、`horizontal/person-settings`、`horizontal/automation-recommender` 已删或并入宿主/存储，官方集成已 4 合 1；`BLIND-27` 将组件板自 `packages/design-system/src/board` 拆出为开发专用工具包 `tooling/design-board`，仅挂 `devDependencies`、不进生产与桌面打包）。

- **删 5 个 / 迁入宿主或存储：** `packages/plugin-sandbox`（已删）、`packages/im-ui`（已删）、`horizontal/home`（已删）、`horizontal/evidence`（已并入 `packages/storage`）、`horizontal/connector-host`（已并入 `apps/local-host`）；`apps/server` 保留为独立服务器入口。
- **并掉单消费者小包（`BLIND-28`）：** `horizontal/automation-recommender` 与 `horizontal/person-settings` 已并入 `apps/local-host`（`67 → 65` 包）；其余 3 个候选（`horizontal/kit`、`modules/context-ledger`、`modules/attention-resumption`）经核查均存在跨包多消费者（`apps/workbench`、`apps/sync-worker`、`packages/plugin-sdk`、`horizontal/surfaces` 及多插件）而保留。
- **开发专用包隔离（`BLIND-27`）：** 组件板 `packages/design-system/src/board` 迁出为开发专用包 `tooling/design-board`（`65 → 66` 工作区包，仅列在 `devDependencies`，排除出生产/Home/桌面载荷）。
- **合并与运行期加载：**
  - GitHub、Gmail、RSS 三个官方集成包并入 `plugins/official-integrations/catalog`（已落地），并随 Wave B2（PR `#2754` / `#2756`）改为以标准 ExtensionHost 集成包由运行期动态加载（不再由 `apps/local-host` 静态 import，因此在 `package-inventory.mjs` 静态 import 可达性列显示为「非产品」）；
  - 系统自带技能包统一归入 `plugins/content/` 内容包体系（SLIM-09 已落地）。

每条主链只有一个入口，不得再有第二条路：

| 主链 | 唯一入口 | 落在哪些包 | 不得再有的第二条路 |
| --- | --- | --- | --- |
| 权限 | `UnifiedPermissionService` 的 `check`、`recordGrant`、`onRevoked` | 实现：`horizontal/permissions`；类型：`packages/contracts` 的 `platform/permissions`；HTTP 与装配：`apps/local-host`；Prologue 一侧：`horizontal/agent-host` 里唯一的薄适配器 | 各包私建的 `*-authority`、`*-policy`、`*-grants`；私有 TTL 与委托账本；Prologue 自己持久化规则；卸载清权钩子 |
| 插件 | `PartitionPluginHost` 装配 → `ExtensionHost` 扩展进程 → `srcdoc` 帧 | [`apps/local-host`](../../apps/local-host/src/extension-host/) 装配扩展进程，`packages/plugin-runtime` 持有安装记录，`packages/contracts` 定义[身份](../../packages/contracts/src/platform/plugin-identity.ts)与 Manifest。作者接口与帧挂载见[工作台与插件视图](#工作台与插件视图) | `packages/plugin-sandbox`、重复宿主、按来源或官方标签分叉 |
| 模型 | `horizontal/agent-host`；单次文字调用先汇入 `apps/local-host` 的 `hostTextGeneration`（选模型与授权），再交 Agent Host | `horizontal/agent-host`（唯一依赖 `@prologue/sdk`）、`vendor/prologue-sdk/`；重试、等待与切换备用模型只在 Prologue | 别处直调模型；独立的图像供应商孤岛；调用方、宿主或适配器自己包的重试循环与备用模型切换 |
| 动作 | `ActionService` ＋ `/api/internal/action-service` | 目录与调度：`packages/kernel`；HTTP 网关：`apps/local-host`；适配：`apps/mcp`、`apps/cli`、工作流、Agent；合同：`packages/contracts` 的 `platform/actions` | 另外的 `/api/internal/*` 网关；MCP 分流；哈希动作 |
| 刷新 | `invalidate(target)` → 单条复用 SSE → `onRefresh` | 服务端推送：`apps/local-host`；前端分发：`apps/workbench`；插件接口：`packages/plugin-sdk`；类型：`packages/contracts` 的 `platform/refresh` | 分裂的 SSE；`/view-revision` 轮询；全页 `location.reload()`；野生 `setInterval`；无参全局失效广播 |
