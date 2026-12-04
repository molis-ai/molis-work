# Package 边界规则

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 Ed25519 发布者签名与 `plugin_publishers`、Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

状态：已确认（F1）  
包的事实 owner 与成熟度：[`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)；层、状态和人工审查记录：[现行包清单](#7-现行包清单)。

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

内核（`packages/kernel`）有两半：核心（目录、分发、可用性、授权、场景兼容）只读 `contracts/platform/*`；放在内核里的平台产品服务「情境排序」（`contextual.ts`，纯函数，N-03：位置不变）另可读 `contracts/services/contextual`，也只许这一份，由 `pnpm health:check` 的 K2 守着（§6）。平台包读 `contracts/services/*` 在内核之外还有三处（`packages/storage` 的记忆账本与搜索索引适配、`packages/im-ui`），不属于内核这条例外，记在 BL-123。

`modules/local-collab/`（身份、设备、接续回执与群聊领域）按 Module 规则检查，不算平台包：它有自己的业务事实（2026-10-08 决定第 4 项）。分类以 `scripts/workspace-packages.mjs` 的 `kind` 为准。

这里的工作区登记指 `modules/local-collab/package.json` 的 Node 包，TypeScript 只编译 `modules/local-collab/src/**/*.ts`。Rust 同步业务也在统一源码目录下的 `server/src/sync`，由根部 `server/Cargo.toml` 指定库入口并由 native-checks 检查，不新增 pnpm 包；`apps/sync-worker` 通过该库的公开入口装配，不持有同步 SQL 或业务实现。

## 2. 强制禁止

- Module implementation 或 Store 导入另一个 Module implementation 或 Store。
- Module 导入 Horizontal Service、App 或 Plugin（代码 import 与 `package.json` 依赖都查，`module-upward-dependency`）。
- Plugin 导入另一个 Plugin implementation、Store 或未公开 UI 组件。
- 项目库的同步连接只由 `packages/storage` 打开（底下是 `node:sqlite`）；测试使用 test-kit 的 `/sqlite` 子路径。没有例外：最后一个 `better-sqlite3` 用户（旧 Alchemist）随第 44B 批删除，例外名单 `sqlite-driver-owners.json` 一起删了。`project-sqlite-driver` 检查所有放代码的目录（不按工作区包名单，所以没有 `package.json` 的 `apps/sync-worker` 也在内）里的字面量 import、require、`createRequire(...)(...)`，以及交给别的东西运行的程序文本（`node -e` 及同类参数、shell 命令、`eval`、`new Function`、`vm`、`new Worker(x,{eval:true})`）；动态拼出的模块名不在此检查内。
- Git、Coding、Diff 引入 `node:child_process`，或 Git 引入 `node:fs`、`node:fs/promises`、`node:module`（`plugin-builtin-import`，第 109-2 批，用户 2026-11-28 定，无例外）：起进程只经平台的受限执行服务，Git 写用户仓库只经审查写入，随包的页面脚本在构建时打成模块再 import。口径见 [`scripts/gates/README.md`](../../scripts/gates/README.md#改仓库的插件不碰-node-内置模块plugin-builtin-importsmjs109-2)。
- Plugin 导入 App、Horizontal Service 或 Module implementation（`plugin-upward-dependency`）。没有在册例外（第 44B 批 Shelf 成为平台部件，原 `plugins/native/shelf → modules/shelf` 一条随包删除）。Goals 插件曾声明却从未导入 `modules/goals`，该依赖已删。
- 生产源码导入任何插件的 `./testing` 出口，或插件自己的其他模块导入它的 `testing` 模块（`plugin-testing-entry-import`）。`./testing` 是测试在运行时之外开插件数据的入口（现在没有插件带这个出口：Pages 的 `openPagesStore` 已搬进测试夹具 `tests/fixtures/plugin-home-stores.ts`，PG-023；规则留着，不让它再长出来）；生产代码经 Plugin Runtime 取数据，不经它。同一条线上：插件包（Todo、Form、灵光、Dataset、PPT、Workflows、Jelly、Cognia、Pages、Images）的 `package.json` 不依赖私有的 `@molis-ai/molis-work-storage`，不导出 `openXStore` 一类按路径开 Home 库文件的函数；运行中的插件用 Runtime 给的 `services.database`，测试要开库就用夹具 `tests/fixtures/plugin-home-stores.ts`（`tests/plugin-storage-dependency.test.ts` 钉住）。目前已无内置插件依赖 storage。
- Plugin SDK 导入或依赖 contracts 以外的任何工作区包（`public-sdk-private-dependency`，源码 import 与 `package.json` 依赖都查）。外部作者只装 contracts 与 SDK 两个包；SDK 依赖了私有包，打包后的示例就装不上（2026-09-30 出过一次）。所以作者和平台共用、会运行的工具放在 SDK 里，而不是私有的 kernel 或 plugin-runtime，平台各层从 SDK 取同一份。现在在 SDK 里的是执行生命周期（kernel、宿主、调度服务、Shelf 模块和沙箱从 SDK 取）、Manifest 解析与版本比较（`parsePluginManifest` 等，Plugin Runtime 与命令行从 SDK 取）动作、Agent、方法的声明检查（`inspectActionDeclarations` 等，kernel 注册时用）和逐行文本比较（`compareTexts` 等，工作台审查界面、Coding 与 Diff 从 SDK 取；结果与行的类型留在合同包）以及动作的两个绑定函数（`bindPluginActionRoute`、`bindOwnerPluginAction`，失败按错误的 kind 答，合同包里的那张状态表随之删除）；W3-03 要从合同包搬出的三样会运行的东西都已在 SDK 里；W3-02-C 又把这两个绑定函数从合同包搬了进来。
- Plugin 导入私有的界面包 `design-system`、`im-ui`、`ui-host`（`plugin-private-ui-dependency`，源码 import 与 `package.json` 依赖都查）。插件画界面用 SDK 公开的部件（`/ui` 的字符串部件、`/browser` 的 DOM 工具、`/page-globals` 的页面全局类型），外部作者装的也是这一套，内置插件不另走私有的路（2026-10-18「插件同等待遇」）。创作台是[由宿主装配的平台表面](../../apps/workbench/src/host-surfaces.ts)（第 47 批 #2239）。测试工具仍导出 `PRIVATE_UI_EXEMPT_PLUGINS`，其中的创作台路径属于平台包，当前规则只检查插件包。伙伴页面的舞台（Git、Diff）不是公开部件，两个插件各自用公开部件写。
- App 导入另一个 App，列出的启动器边之外都拒绝（`app-dependency-not-allowed`）：产品根的启动器 → desktop / local-host / mcp / server，desktop → local-host，local-host → cli / mcp / workbench。2026-11-09 用户批准 server 组合入口迁至产品 CLI：移除 server 的两个反向边，只在组合根引入 server 公共端口；具体 App import 点逐文件计数，见 `docs/reviews/daily-quality/2026-11-08-medium-supplement.md`。
- App Shell、CLI、MCP、Workbench 或 Desktop 直接写业务数据库。
- Horizontal Service 或平台产品服务（记忆、放置、搜索、情境排序）拥有或决定 Goal、Signal、Action、Session 等插件或 Module 的业务事实。
- 内核核心调用情境排序（核心文件导入它，或经入口转手导入它的名字）；情境排序做 I/O、持有模块级可变状态，或在代码里点名插件或能力 id（`pnpm health:check` 的 K1–K5，§6）。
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
2. 在 `scripts/workspace-packages.mjs` 加一条 `entry(路径, 包名, "horizontal", 合同子路径, 迁移目标, 一句话, 不负责什么, 旧来源, 状态)`。归属由 `scripts/package-owners.mjs` 的规则算出：`node scripts/package-owners.mjs --write` 刷新 SSOT 的「归属」列与 `.github/CODEOWNERS`。
3. 包 README 写「开发要求」（写法见 `docs/system/DEVELOPMENT-REQUIREMENTS.md`），并在 `docs/horizontal/` 加手册。
4. 要给页面、工作流、Agent、MCP、插件用的，都写成动作：动作定义写 `audiences`；Host 的装配点是 `apps/local-host/src/<名>-actions.ts`，返回 `registration: { provider, definitions, handlers }`（样例 `knowledge-actions.ts`）。插件使用它，要在自己的 Manifest `capabilities.consumes` 里声明。
5. 改了公开合同就跑 `pnpm api:update`，提交 `tooling/gates/api/`。
6. 用 `node scripts/gates/package-inventory.mjs --table` 核对本文「现行包清单」的机器列，补入新增包；保留原包的「计划深度」「审查」及证据，不用生成器默认的「待审」覆盖人工结论。
7. `pnpm boundary:check` 与 `node scripts/check-health-gates.mjs --base origin/main` 都要过。

### 不另建包的横向能力：技能目录

> **2026-11-30 [决定 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)（第 127 批）衔接**：提示词与角色指令正文将在第 127 批升格为独立横向包 `horizontal/prompts`（[提示词与文案资产治理](../../specs/prompt-governance/spec.md)）；**技能目录（`system.skills`）仍留在 Agent 定义登记，不另建包**。原 `packages/system-skills` 于 `113-5`（`D3-06`）并入 `plugins/content`。

技能目录（`system.skills`：`skills.catalog.list`、`skills.body.read`、`skills.resource.read`、`skills.settings.set`、`skills.import.preview`、`skills.import.confirm`、`skills.kit.report`，以及第 42 批的 `skills.drafts.*`、`skills.cases.*`、`skills.trials.run`、`skills.versions.list`、`skills.lineage.dismiss`；采用在 `plugin-install`）没有自己的 `horizontal/` 包，是宿主 Agent 定义登记的扩展。这是有意的，不是漏建：

- 技能和提示词、角色一样是插件声明给 Agent 的东西。Agent 定义登记已经按安装、发布者签名和范围算出谁在用、谁停用；另起一个服务包，就要再读一遍安装与签名、再存一份状态，成了第二份事实（[SSOT](../SSOT-MATRIX.md)「Skill 包、目录和范围设置」）。
- 归属：技能的声明和正文归提供它的插件（Manifest 的 `methods`，内容包里验签的正文与资源，SDK 的 `skill-declarations.ts`、`skill-files.ts` 读写）；目录、开关、用量与草稿归 `apps/local-host/src/agent-definitions/`（`skill-catalog*.ts`、`skill-settings*.ts`、`skill-drafts.ts`，Agent 定义库里的 `skill_settings`、`skill_uses`、`skill_drafts`、`skill_cases`、`skill_trials`、`skill_lineage` 六张表）；合同在 `packages/contracts/src/services/skills.ts` 与 `services/agent-definitions.ts`（`SkillRef`）；一轮冻结与读正文在 `horizontal/agent-host`。
- 消费者：助理、Coding、委派（都只认目录给的 `SkillRef`，在一轮开始时由宿主核对）和能力包（`horizontal/kit` 读 `skills.kit.report`）。
- 能力包（`horizontal/kit`）是包，因为它汇总好几个主人的上报（八个 `*.kit.report` 动作）、自己不存东西，只做汇总；技能目录只有一个主人，所以不是包。
- 随系统自带的技能包（`packages/system-skills/<包>/pack-content.json`，第 44B 批迁入；`plugins/content/` 禁止声明 `system`）不是 workspace 包，也不进安装记录：`pnpm build` 将其构建输出到 `apps/local-host/dist/system-skills/`（非源码跟踪目录），技能目录直接读取构建产物并与安装包共用同一目录；自己写的技能是每范围一个签名内容包（两个固定 UUID，`SKILL_AUTHORED_PLUGIN_UUIDS`），走同一条安装路径，同样不新增包。

## 5. Adapter 放置

不设顶层 `adapters/`：

- SQLite、Filesystem、Blob：`packages/storage/src/adapters/`
- PTY：`horizontal/runtime-host/src/adapters/`
- Tauri、Keychain、Updater：`apps/desktop/adapters/`
- GitHub、Gmail、RSS 等：对应 `plugins/official-integrations/<provider>/`

Adapter 只翻译 Port 与具体技术调用，不拥有业务事实。只有形成独立发布物或多个真实消费者的版本压力时，才升格为 package。

## 6. 自动门禁

F3 已建立自动门禁，覆盖：public entrypoint、禁止 deep import、Module/Plugin/App 依赖禁区、Contract 清单一致性、package 独立 typecheck/build、循环依赖、README/状态矩阵存在。门禁通过不等于功能实现完成；行为还需由对应垂直 Goal 的兼容与端到端测试证明。

本地使用：

```bash
pnpm boundary:test   # 用失败样例证明规则真的会拦截
pnpm boundary:check  # 扫描当前实际 workspace package
pnpm workspace:verify # 门禁 + 所有目标 package 的 build（每个包的 tsc 同时做类型检查，类型错误在这里就失败）
```

2026-11-06 CI P0/P1：`scripts/ci-test-selection.mjs` 统一选择检查，普通 Markdown 文档（明确的根文档或 docs/specs 路径，排除 AGENTS、Skill、包 README、机器读取规范与发布资料）在 PR 和整个纯文档合并组上只保留健康门禁、版本检查、验收编号报告和密钥扫描，省去构建及运行测试。混入代码、未知路径或选择失败保留正常检查。代码构建固定验证 S-19 的密钥扫描和 S-48 的插件双实例约束。PR 和合并组按改动选择其余门禁自测。公开 API 快照会触发检查整目录的 API 自测，存储版本登记会触发版本自测。产品代码与这些数据一起变化时，保留直接读取文件、使用夹具、依赖同包和包 README 要求的自测。改动规则实现时仍使用更宽的依赖查找。公共执行框架或未映射的输入运行整组，缺失或无效的文件选择也回到整组。产品源码照常经过实际健康门禁。夜间、手动和未复用的 main push 完整运行。`Verify` 只接受选择成功且明确允许的 skipped，失败和取消不能冒充跳过；名字及必需检查身份不变。

核心完整安全测试 8 片、产品子集 6 片；局部 PR 按预计时长选择片数，目标每片测试不超过 6 分钟（长单文件不可拆）。非纯文档合并组仍跑完整核心清单。合并组比较 `merge_group.base_sha`，不只看最后一个父提交。shell/Python 按自身输入触发，不因普通 shell/Python 文件变动占用 macOS；Rust/Swift、原生辅助程序和相关配置仍触发。所有分片用同一份权重，按总 worker 与浏览器容量分配；Full 配置和刷新命令见 [并行开发](PARALLEL-DEVELOPMENT.md) 第 7 节。下列作业细节在对应检查被选择时适用。

Linux 先构建一次，`gates` 和 `gate-rules` 并行使用同一次构建的产物。`gates` 在真实工作树上检查健康、版本、资源预算、包边界、类型和合同，并运行固定的安全回归。动作与插件合同同时跑两个文件，其他批次至多四个。选中门禁自测时，`gate-rules` 在临时仓库构造违规变更，验证工具会拒绝；同一作业的 Node 子进程复用编译结果。两个作业的结果都交给 `Verify`。安全不变量（`pnpm test:security`）是单独的 `security-invariants` 作业，和下面的 `product-subset` 一样在 `Verify` 的 `needs` 里（决定 #14，本次按只许变严合同落实）：非纯文档合并队列里跑整张清单；PR 的 some 跑选中项，whole 或选择故障仍跑整套，只有成功且明确 none 才跳过（见「产品子集作业」的 PR 选择规则）。两者是挡合并的作业里最长的（T-128 统计窗口里最长一次成功运行 21.9 和 15.7 分钟，原来最长的 `action-contracts` 是 15.4），合并队列里一组要多等一些。全量产品测试在 CI 跑（见并行开发第 7 节），但这些定向行为回归和 package 边界检查持续执行；用户动线上的一部分产品用例由下面的 `product-subset` 作业在 Linux 上跑。

健康门禁里还有静态检查（Biome：空 `catch`、`as unknown as`、没处理的 promise、显式 `any`、`console`、`debugger`，按文件计数、只许减少，口径与按包开新规则见 `tooling/gates/README.md`「静态检查」）。非 TypeScript 的代码由两个作业查，都在 `Verify` 的 `needs` 里，不看数字、有告警就失败：`native-checks`（macOS：`apps/desktop`、`apps/sync-worker` 与 `server/src` 的 `rustfmt --check` 与 `cargo clippy -D warnings`，Rust 版本固定，同步 Worker 用 `wasm32-unknown-unknown` 目标；Swift 的 `swiftc -typecheck`）和 `shell-checks`（Linux：被跟踪的 `.sh` 的 `shellcheck`，被跟踪的 `.py` 能解析）。脚本是 `scripts/gates/native-checks.mjs`，规则的测试是 `tests/native-checks.test.mjs`。

`ci.yml` 原先另有不挡合并的 `linux-probe` 定时作业，已由每晚的 `.github/workflows/full-suite.yml` 全量替代并从 `ci.yml` 移除；本地仍保留 `scripts/ci-linux-probe.mjs` 及共享分类/执行模块（`scripts/ci-linux-probe/{select,run}.mjs`），按需执行 `--list`、`--only` 或 `--shard`：

- 每个文件经 `scripts/run-tests.mjs` 单独跑（环境和本地一样，每个文件一份新的 `MOLIS_WORK_HOME`），CI 里同时跑两个（`--jobs 2`）；失败的文件重跑一次（`--retries 1`），重跑通过的记为 `flaky`；每次尝试最多 10 分钟（`--timeout-seconds 600`），超时记 `timeout` 且不重跑；整体开始新文件的时间上限 85 分钟（`--budget-minutes 85`，每片各自），剩下的记 `not-run`，作业本身硬上限 120 分钟（每片各自，到点按取消处理，见下）。
- 每个文件按自己的源码（连同它引用的 `tests/` 下的辅助文件：沿着相对路径的 import 一路跟下去，测试里写的 `./fixtures/x.js` 指的是 `x.ts`，也跟）打标记。这是读文本的静态规则，看不到 `tests/` 以外的文件、拼出来的路径、测试起的子进程里发生的事，所以标记是线索不是证明。规则在 `scripts/ci-linux-probe/select.mjs`：`browser` 是文件名带 `.e2e.test.`，或出现 Chrome 的路径、调试端口，或引用 test-kit 的浏览器子路径 `@molis-ai/molis-work-test-kit/browser`（不跑，记 `excluded`）；`darwin` 是平台判断、Seatbelt、Keychain、launchctl、Swift 助手、`/Applications/` 这类 macOS 专有的路径与工具（照跑并标出，失败时先当作平台差异读）；`live` 是文件名带 `live`，或用 `MOLIS_WORK_LIVE_*` 这类真实模型、真实网络的开关（探针不把这些开关传给测试，所以文件里的 live 测试会跳过）。整个文件只有 live 测试的（如 `tests/prologue-node-live.test.ts`）记 `skipped`，不算通过；文件里还有别的测试在跑的（如 `tests/plugin-sandbox-network.test.ts`、`tests/agent-built-plugins-dependencies.test.ts`），没失败就是 `pass`，跳过的个数记在 `report.json` 的 `skipped`，摘要里列在「Passed with some tests skipped」下，仍进 `pass.txt`（通过的只是在 Linux 上真正跑到的那一部分）。
- 结果：`pass`（至少一个测试体跑过且没有失败，文件里跳过的测试只计数）、`flaky`、`skipped`（整个文件没有测试体运行）、`fail`、`timeout`、`not-run`（没有结果：时间上限用完、或这次运行被取消时还没出结果，包括当时正在跑的那个）、`excluded`。测试文件失败是数据，探针照常以 0 退出；退出 2 只表示探针自己跑不了（参数错、没选中文件、平台不是 `--expect-platform`）；被信号取消时退出 128 加信号号，部分报告已经写好。
- 写出三个文件，作为名为 `linux-probe-<k>` 的产物保留 30 天（k 为 1 到 6，每片一份；上传步骤是 `if: always()`），摘要在运行结束时每片各附一次到作业摘要里，被排除的浏览器文件只由第 1 片报告：`report.json`（每个文件的标记、计数、耗时、尝试次数和失败信息节选，`endedBy` 记这次怎么结束）、`pass.txt`（通过的文件，一行一个，将成为 W2-16 的 `tests/ci-product-subset.txt` 的底稿）、`summary.md`（没有 darwin 或 live 标记却失败的文件列在最前，那些先看）。
- 被取消也有结果。`ci.yml` 的 `concurrency` 是 `cancel-in-progress: true`（同一个 PR 或 `main` 上有更新的推送，正在跑的 CI 就被取消），作业到 `timeout-minutes` 也被停掉，约 100 分钟的运行常遇到这种事。所以三个文件在每个文件跑完后都重写一次（先写临时文件再改名，被杀在写的当口留下的是上一份完整的）；收到 SIGINT、SIGTERM、SIGHUP（取消和超时发的就是这些）时，探针先停掉正在跑的测试进程，写一份部分报告并附到作业摘要，再以 128 加信号号退出（130、143、129）；没出结果的文件记 `not-run`，`endedBy` 写信号名，摘要最上面写明「Incomplete」。被 `kill -9` 这类拦不住的方式杀掉时，留下最后一次逐文件报告（`endedBy: "running"`），没有作业摘要。部分报告只覆盖已跑到的文件（顺序固定，按文件名）；要完整的一份，等一次没被取消的运行，或勾上 `linux_probe` 手动触发（`workflow_dispatch`，选 `main` 以外的分支：并发组按分支，`main` 上的合并取消不到它）。

本地：`node scripts/ci-linux-probe.mjs --list` 只列选择和标记、什么都不跑；`--only <正则>` 限定文件，`--shard <k>/<n>` 只跑其中一片。本机跑出来的结果不是 Linux 结果，摘要里会写明。规则的测试是 `tests/ci-linux-probe.test.ts`，在 CI 的 `gates` 作业里跑。探针本身一直只记录、不挡合并（一片跑不完全部文件，所以分六片跑）；它第一次在 main 上的运行（run 37895261962）是产品子集清单的底稿，并入 `Verify` 的是下面的产品子集作业。


### 产品子集作业（W2-16，决定 #14）

`ci.yml` 的 `product-subset` 作业把用户动线上的产品用例放进 CI。依据同一个决定：先单独作为一个作业跑了约两周，不挡合并；本次落实决定 #14 后，它在 `Verify` 的 `needs` 里，红了 `Verify` 就红。必需检查仍只有 `Verify`，分支保护不动。它在两个独立 ubuntu runner 上分别先 `pnpm build`，再用 `scripts/ci-product-subset.mjs` 把 `tests/ci-product-subset.txt` 里的文件逐个跑一遍。`--shard 1/2` 与 `--shard 2/2` 按清单序号分配，互斥且合起来覆盖完整清单；完整清单与隔离规则在分片之前校验，不要求单片再次包含全部冒烟。两个分片都必须通过才算完整子集通过，`fail-fast: false` 保留另一片的结果。逐个跑的做法和探针共用一份（`scripts/ci-linux-probe/run.mjs`：每个文件经 `scripts/run-tests.mjs` 单独跑，各有一份 `MOLIS_WORK_HOME`，非浏览器文件 4 个同时跑（`--jobs 4`，2026-10-14 从 2 提上来，趁作业还不挡合并看负载会不会让文件变得不稳定），失败的文件重跑一次，重跑通过的记 `flaky`，超时的杀掉整个进程组）；和探针不同，它有结论，会让作业变红。

- **清单** `tests/ci-product-subset.txt`：一行一个文件，`#` 开头是注释，开头那段注释写着取舍的规矩。第一版（377 个文件；`pnpm test:security` 进了阻塞作业之后，去掉与它重复的 11 个，再因 `CliAgentAdapter` 删除（W2-18 决定 1）去掉它的三个测试文件 `tests/cli-agent-adapter.test.ts`、`tests/cli-command-receipts.test.ts`、`tests/cli-node-process.test.ts`，剩 363 个；此后陆续增加；原候选从 434 个去重 27 个，本次在当前 main 的 436 个中去掉 SI 已承接的 28 个，剩 408 个，安全与产品并集不减少）取自探针在 main 上的那次运行：在 Linux 上通过、没有 darwin 或 live 标记、不在阻塞作业里已经跑的合同与门禁用例之列（包括它经 `pnpm workspace:verify` 里的 `boundary:test`、`pnpm test:contracts` 这类脚本跑的）、当时用时不超过 5 秒的文件，加上各产品领域的主流程（每个当时不超过 60 秒）、`tests/i18n.test.ts`（W2-16 要求翻译测试进 CI）和 5 个浏览器冒烟。清单是产品用例里「快而稳、走用户动线」的那部分，不是全量；浏览器用例的全量、慢用例和 macOS 专有的用例仍在本机跑。
- **浏览器冒烟**：3 到 5 个（清单里被探针规则认作浏览器文件的就是冒烟），分别从新建项目、直接地址进工作台、Goal 页跟随外部改动、离开 Coding 会话回项目选择器、助理底栏收消息进去。先于其他文件跑，一次一个，不与别的测试争 CPU；每个有自己的时限（`--browser-timeout-seconds 240`）和一份整体预算（`--browser-budget-minutes 8`）。作业用 runner 镜像里的 Chrome，经 `MOLIS_WORK_TEST_CHROME` 指向一个加了 `--no-sandbox` 的包装脚本（内核限制非特权用户命名空间的 runner 上需要）。没有 Chrome 时冒烟全部跳过，而整个文件都跳过的算失败：什么也没验证过。冒烟在 Linux 上还没有跑过，作业的第一次运行就是验证。
- **时间预算**：每片其余文件 15 分钟（`--budget-minutes 15`），每个文件 180 秒；到点不再开始新文件，也不再重试失败的文件（重试是新的一次开始），没轮到的记 `not-run`，算失败（清单比预算长了：缩短清单，或在评审里调预算）；作业总上限 35 分钟，装得下最坏的情形：安装与构建约 2 分钟，冒烟预算 8 分钟加最后一个冒烟的一次尝试 4 分钟，其余文件预算 15 分钟加最长的一次尝试（隔离的冒烟排在最后，也是 4 分钟），共 33 分钟（`tests/ci-product-subset.test.ts` 里有一条断言按参数算这个数）。原定目标是作业和当时的 `architecture-boundaries`（约 20 分钟）一样长；挡合并的检查拆成几组并行作业后（`ci.yml` 里 T-128 统计的最长一次成功运行：`gates` 6.8 分钟、`health-gate-rules` 5.2、`architecture-boundaries` 5.8；`action-contracts` 的 15.4 是合并队列里一台慢 runner 上的那次），这个作业约 15 分钟（T-128 统计窗口里最长一次 15.7 分钟），并入 `Verify` 后和 `security-invariants`（21.9）是合并队列里最长的两个；本次按观察后并入的决定将两项纳入 `Verify`，保留现有预算；PR 仅对成功选择的 `some` 定向、合法 `none` 跳过，`whole` 或选择故障仍完整运行，非纯文档队列同样整套执行，以保留完整回退和合并前的实际检查结果。摘要里列出各阶段用了多少、最慢的文件。
- **结论**：被计入的文件里有失败、超时、整个文件都跳过、或没轮到的，退出 1；`flaky`（重跑通过）不算失败，在摘要里单列并附一条可贴的隔离条目，重跑时整个文件都跳过的不算重跑通过，文件仍记为失败；退出 2 是起不来（参数、平台不是 `--expect-platform`、清单或隔离文件违反规则、隔离项的 `since` 比当天晚一天以上）；被信号取消时退出 128 加信号号，先停掉正在跑的测试、写一份部分报告并附到作业摘要（和探针一样；`report.json`、`summary.md` 分别作为名为 `product-subset-1`、`product-subset-2` 的产物保留 30 天）。
- **隔离名单** `tests/quarantine.json`（`{ "entries": [...] }`）：不稳定的文件记一条，写 `file`、`owner`（`.github/CODEOWNERS` 里的账号）、`since`、`expires`、`reason`。被隔离的文件仍在清单里，仍然会被跑（排在计入的文件之后，用剩下的预算，不重试），结果显示在摘要里，但不计入结论；不跳过、不放宽任何断言，CI Full 和探针也照跑，本机按文件定向复验。`expires` 当天仍有效，过了那天文件自动重新计入，摘要里单列「Quarantine ended」；到期日不能超过 `since` 之后 30 天，而 `since` 不能比运行当天晚（晚一天以内按时区放过，更晚的运行器退出 2、什么也不跑），所以不能靠把日期写到将来来拉长。续期只有一种办法：把 `since` 改成较新的日期，那是对一个看得见的文件的改动，要过评审；规则分不出它和新开一条隔离的区别。要么修好，要么在评审里把它从清单拿掉。最多 10 条，且仍计入的冒烟不少于 3 个。
- **规则的检查**：清单和隔离文件的规则（行格式、文件存在、不重复、不含 live 与 macOS 专有的文件、冒烟 3 到 5 个、i18n 测试在内、隔离项的字段、账号、日期、30 天、条数）在 `scripts/ci-product-subset/plan.mjs`，运行器和 `pnpm health:check` 读同一份（`scripts/gates/product-subset.mjs`，没有基线，出一处就失败）。这些规则随挡合并的 `gates` 作业检查，产品子集作业本身也在 `Verify` 里：清单里的用例重命名、删除，或被加上 macOS 专有、live 的用法，要在同一个 PR 里改清单（W2-16 实现时加的，决定 #14 说的是作业不挡合并；记在 spec §1 同一行）。要日期才能判断的两条（隔离到期、`since` 不在将来）不在门禁里，由运行器按当天日期判断。「清单里没有阻塞作业已经跑的用例」这一条由 `tests/ci-product-subset-plan.test.ts` 查：读 `ci.yml` 里阻塞作业（`verify` 的 `needs`）各步点名的测试文件，和这些步骤经 `pnpm <脚本>` 走到的根 `package.json` 脚本点名的（一层层往下跟，`pnpm --filter` 的包脚本不算）；某个脚本文件自己再启动的测试看不到，那种情形要在清单头部的取舍里手工核对。变异用例是 `tests/ci-product-subset-plan.test.ts`（这些规则）和 `tests/ci-product-subset.test.ts`（运行器的每种结果、两份预算、隔离到期、阶段顺序、取消、拒绝启动、`ci.yml` 里这个作业的形状），都在 `gates` 作业里跑。
- **PR 按改动挑选，必要时整套**（T-130，2026-10-29，CI 拥堵时统筹定）：
  - 怎么挑：pull request 上先跑一个不装依赖的小作业 `test-selection`（`scripts/ci-test-selection.mjs`）。它用 `scripts/affected-tests.mjs --base HEAD^1 --json --wide` 选出改动碰到的用例，取其中在本清单里的文件，交给运行器的 `--only`。隔离的文件被选中了照样跑、照样不计。
  - 起几片：选中的不超过一片的量（冒烟单独算）就只起一片；一个都没选中就跳过作业。
  - 什么时候整套跑：`affected-tests` 建议全量；有改动的源码文件没有用例读；改了作业赖以运行的文件（清单、隔离文件、运行器、`ci.yml`、根 `package.json`、锁文件、`skills/`、`vendor/` 等）或挑选与运行器加载的文件（`affected-tests`、`package-dev-requirements.mjs`、`scripts/ci-linux-probe/`、`machine-slot.mjs`、清单的读法；用例顺着 import 找，漏一个就红）；`affected-tests` 的回答缺了 `tests`、`full`、`changes`、`uncovered` 中任何一项；挑选本身出任何错。只有 PR 上 `test-selection` 成功且对应 mode 为 `some` 才使用选中的文件和分片输出。whole、空值、未知 mode、失败或取消时，即使残留了一部分输出，也按整张清单两片跑。
  - 合法跳过：只在 PR、选择器明确成功且对应 mode 为 `none` 时跳过该作业。`Verify` 直接读取选择器结果和两个 mode，分别核每项的 skipped；some/whole、空或未知 mode、选择失败取消都不能豁免。
  - 其他事件：合并队列、直推 main、每晚和手动运行不挑，整张清单两片；合并队列已验过的 push main 和别的挡合并作业一样跳过（`queue-check`）。
  - `security-invariants` 作业按同一个办法挑 `test:security` 的文件。
  - `native-checks`（macOS 的 Rust 和 Swift 检查）读同一个选择的 `native_mode`：`none` 才跳过，PR 和合并队列条目都适用（用户 2026-11-04 批准，规则与触发路径见 `tooling/gates/README.md`「Rust、Swift、shell 与 Python」；`tests/ci-test-selection.test.ts` RAC-1766、`tests/ci-queue-verified.test.ts` RAC-1907）。
  - 规则钉在 `tests/ci-test-selection.test.ts`（`gates` 作业里跑）。
- **本机**：`node scripts/ci-product-subset.mjs --list` 只列会跑什么、哪些被隔离、哪些已到期，什么也不跑；`--only <正则>` 限定文件，可以在本机试一两个文件（本机的结果不是 Linux 结果，摘要里会写明）。
- **并入 `Verify`**（决定 #14，本次窄合同）：`product-subset` 和 `security-invariants` 在 `verify` 作业的 `needs` 和它最后一步的检查里，没有 `continue-on-error`，作业名不再写「not required yet」；`tests/ci-product-subset.test.ts` 和 `tests/ci-queue-verified.test.ts`（RAC-1901 到 RAC-1903）钉住这个状态。必需检查仍然只有 `Verify`，名字与分支保护都不变。`test-selection` 和 `queue-check` 是辅助 needs，不算九项必须成功的测试结果；失败的选择器不妨碍整套实际成功的结果通过。

门禁由两层组成：

- `packages/test-kit` 的根入口提供纯规则：输入“谁在 import 谁”，返回具体违规；不读取数据库，也不复制业务判断。子路径 `/browser` 是与业务无关的无头 Chrome 驱动（找 Chrome、启动与关闭、DevTools 命令、页内等待与点击），只用 Node 内置的 `WebSocket` 与 `node:child_process` 等内置模块；产品选择器与产品诊断留在 `tests/fixtures/`（`goal-browser.ts`、`plugin-builder-browser.ts`），在它之上加。子路径 `/local-host-http` 是访问本机 Host HTTP 管理接口的客户端（闸门要的请求头、被拒绝的状态与代码，授权、撤权、建项目、装插件，一组授权按声明的依赖排序），只用 Node 内置的 `fetch` 与 `node:crypto`，类型只来自合同包的 `platform/actions`；宿主装配（`serveTestHost`、`openTestHome`）留在 `tests/fixtures/test-home.ts`，在它之上加。例外名单 `APP_IMPORT_ALLOWLIST`、`PLUGIN_MODULE_IMPORT_ALLOWLIST`（`packages/test-kit/src/boundaries.ts`）按包路径记边，只许减少，`packages/test-kit/tests/boundaries.test.mjs` 把它们逐项钉死；`unusedLayerExceptions` 找出名单里没有被用到的边。
- `scripts/check-package-boundaries.mjs` 读取 workspace manifest 与源码 import，把实际仓库信息交给纯规则，并检查依赖环和 Contract/README 清单。它记下每个 import 和 manifest 依赖实际有的边，名单里列了而仓库里没有任何 import 或依赖用到的边会报 `layer-exception-unused`：一条已经不存在的边不会留在名单里等着悄悄回来。 平台模块的「主人文件必须存在、合同必须含某几个名字」锁（Artifacts、Private Work Context、Runtime Host）已在 `113-2` 删除（用户 12-03），点名 Goals、Feed 的历史扫描与命令行/MCP 形状扫描已按用户 11-29 第一堆与 12-01 决定 ① 删除；模块边界由 deep import、层方向（horizontal 不引 module/app/plugin）、依赖成环与平台不 import 插件几项检查兜住，模块入口不导出 Repository/Store 由 `pnpm health:check` 的 `moduleRepositoryExports` 兜住，表的读写归属由 `tooling/gates/table-owners.json` 兜住（逐项对照见 PR #2553 描述）。仍在的 Integration 一段只做反向核对：宿主与工作台除生成的驱动清单外不写集成包名与提供方端点，退役的按提供方文件不许回来。回归：`tests/package-boundary-must-contain.test.mjs`。插件包完整性（`scripts/gates/plugin-package-integrity.mjs`，用户 12-01 决定 ②）对 `plugins/`、`examples/` 下每个随包带 `manifest.json` 的插件统一检查：Manifest 能解析、`plugin_uuid` 是 UUID、`entrypoints` 非空、`package.json` 的 `files` 含 `manifest.json`，`src/index.ts` 若写了 `plugin_uuid` 字面值须与 Manifest 一致；不点名任何插件。
- 动作合同的公共入口 `platform/actions` 另有包内检查。若它导出的协议经静态运行时导入又回到入口，`action-contract-cycle` 打出整条回路。协议可从错误类、动作客户端等定义文件取值；纯类型依赖与延迟导入继续按原规则使用。

结构数字另由 `pnpm health:check` 对照 merge-base 只许减少（模块在 `scripts/gates/`，测试 `tests/health-gates-structure.test.ts`，规则与取数口径见各模块文件头）：

| 数字 | 量什么 | 为什么 |
| --- | --- | --- |
| `contractsPurity` | `packages/contracts/src` 里：定时器与 `AbortController`/`fetch`/`process`/`globalThis`，`Date.now()`、`new Date()`、`Math.random()`；Node 内置模块导入；模块级可变状态——`let`/`var`、`new Map/Set/WeakMap/WeakSet`，以及同一文件里被写入的模块级对象或数组字面量（成员赋值、`++`/`--`、`delete`、`push` 一类修改数组的方法、`Object.assign` 等；`as const` 和 `Readonly…` 类型的不算）；字面 HTTP 状态码；20 行以上的函数，不管写成声明、变量里的箭头或函数表达式、类和对象字面量的方法/访问器/构造函数/函数属性，还是交给某个调用的回调（逐个记行数，名字如 `validators.validateThing`；嵌套在别的函数里的算在外层里，匿名的按出现顺序叫 `<anonymous#N>`） | 合同包只放类型、Schema 与无副作用的小函数（N-11）；现有的运行时代码是基线，搬到所有者那里（W3-03）后数字下降 |
| `hostEntryExports` | `apps/local-host/src/index.ts` 的 `export *` 个数 | 宿主入口过宽，每个新 helper 都变成公开面（N-11）。另有只报告、不挡的「有效宽度」一行（R4，第 27 批）：用编译器顺着每个 `export *`、别名与 namespace 解析出入口实际可导入的名字数与 namespace 成员数，merge-base 与当前各量一遍；整批组合头核过在途变化后再定是否改成只许减少 |
| `moduleRepositoryExports` | 各 Module 入口（`src/index.ts`）导出的 `…Repository`/`…Store` 名字，和导出的类、接口上公开的 `repository` 成员；顺着 `export *`、`export {…} from`、对 import 的 `export {…}` 找到声明，命名空间再导出（`export * as ns from "./x.js"`，或 `import * as ns` 后 `export { ns }`）里的每个名字按 `ns.<名>` 记（嵌套按 `a.b.<名>`）。没有追的：别名声明（`export const repo = GoalsRepository`、`export type R = GoalsRepository`）和把命名空间包进对象（`export const api = { ns }`），靠评审。Module 指 `scripts/workspace-packages.mjs` 里 `kind` 为 `module` 的包（`modules/*`），另加任何 `modules/<名>` 目录；对照 merge-base 时两边都读这份清单 | Repository 仅内部可见（§3）；去掉导出是下一步，这一步先不让它变多 |
| `typedCapabilities` | 按文件三项：①对 `HostCapabilityDefinition` 和包装它的类型别名的引用（别名由扫描仓库发现，R8 删除前是 `HostMethodCapability`，含 `import { 别名 as 本地名 }`；只读取定义类型的 `HostCapabilityInput` 一类不算）；②没有 `action` 的描述符字面量（转成上述类型的；同时带 `capability_id`、`version`、`operation` 的任何字面量，不管有没有转型；以及展开一个基础描述符、又给 `capability_id` 一个字符串字面量新 id 的，如 `{ ...base, capability_id: "x.y.v1" }`）；③typed 注册调用：`registerCapability(…)`；对“注册型”接收者的 `.register(…)` 或 `["register"]` 索引调用——接收者在本文件里声明为注册型类型（`LocalHost`、`CapabilityRegistry`、Agent 与 Schedule 的 registrar 等：凡有一个 `register`/`registerCapability` 方法且第一个参数是 typed 定义的类或接口，也由扫描发现）、用 `new` 造出、是这类接收者的 `typeof`，或经一个声明了返回类型为注册型的函数取得（`getHost().register(…)`，本文件里的或导出的）；对这类接收者的 `register` 的非调用引用（`.bind(host)`、`.call(…)`、`.apply(…)`、`const add = host.register`、`const { register } = host`、`list.forEach(host.register)`，每处记一次，绑定出的名字再按下一条追）；调用第一个参数是 typed 定义的函数（本文件里的，如 `horizontal/agent-host/src/capability-registration.ts` 的局部 `register` 助手，它有 40 多处调用；或别的文件导出的，含 import 改名）；调用把自己的第一个参数原样交给上述任一种注册的本地函数（不论参数类型，逐层追到不再增加）；以及名为 `register`/`registerCapability` 的调用，第一个参数是内联的描述符字面量（有 `capability_id`，有 `operation` 或展开，无 `action`），不管接收者是什么类型 | 2026-10-07 N-12 决定：对外的只走动作，不再新增 typed 条目；R8「删 typed 通道」删掉了定义类型、注册口与插件的 `services.capabilities`，三项现在都是 0。三项里任何一项变多都会失败，所以新的 typed 描述符（用类型名或别名）、新的注册点、新写出这些的文件都放不过；已有的 typed 能力被调用不在其内（见下面「看不到的」） |
| `layerExceptions` | `APP_IMPORT_ALLOWLIST`、`PLUGIN_MODULE_IMPORT_ALLOWLIST` 里的条目，一条边一条记录 | 名单和钉死它的测试可以在同一个 PR 里一起改；这里对照 merge-base，新增条目放不过，只能删。名单读不出来时也失败（合入前的 merge-base 还没有这两个名单，那一次不比）：读得出来指两个名单各是一个同名变量，初值是只含字符串字面量的数组；改名、挪走，或往里放展开（`...EXTRA_EDGES`）、标识符、函数调用、带替换的模板，都算读不出来 |
| `hostPluginFiles`、`registerProviderSites` | 宿主里以内置插件命名的 `<插件>-actions.ts`、`<插件>-native-plugin-http.ts`；`apps/local-host/src` 里每个文件的 `registerProvider(` 调用 | 第 44B 批删除旧 Alchemist 后构建期装配例外已归零（`tests/builtin-plugin-assembly-gate.test.ts` 的 `APPROVED_BUILD_TIME_EXCEPTIONS` 与 `NATIVE_PLUGIN_HTTP_FILES` 均为空）；名单测试之外，这里对照 merge-base，改名单放不过 |
| `hybridPlugins` | 已由 Plugin Runtime 启动、宿主却还有同名文件或手工 `registerProvider(<插件>…Provider(…))` 的插件（门禁 `tests/builtin-plugin-assembly-gate.test.ts` 的 `HYBRID_RUNTIME_PLUGINS` 现为空），报告里标出 | 混合装配既不是 Runtime 形状也不是构建期形状，名单看不出来。Goals 已随第 44 批复核与第 44B 批清零宿主私路并离开名单；Shelf 已收归纯平台模块 `modules/shelf`，Coding、Git 已收拢，Characters 并进了宿主和 `modules/characters`，不再是 Runtime 插件 |
| `pluginOutsideMentions` | 每个内置插件的包名在它自己的包之外出现在多少个源码或配置文件里（import、`package.json` 依赖、工作区清单） | 加一个插件除了它自己的包还要改几处。新插件的额度是 0（W5-02 PR-C，统筹 10-23 定）：生成器写的两份文件不算，两个应用与根的 `package.json` 只在插件依赖正好等于生成文件 import 的那一组（根是两份的并集）时不算 |

已装沙箱包运行时（`installed-*.ts`）读的旧发行物形状（`AgentRelease`）及几样常量暂放在 `apps/local-host/src/installed-release-shape.ts`（`113-5` 波 2 删旧创作台时原样搬入，不再从创作台包取）；这个文件随 X 线单扩展进程（`113-5` ②，波 3）连同 `installed-*` 运行时一起删，`model.generate` 的定义除外（搬到平台模型能力提供方），期间不许新增引用。

这些数字**看不到**的（没有类型检查器和跨文件数据流，靠评审；每个模块的文件头写得更细）：

- 所有结构数字按文件记录，只扫 `apps`、`horizontal`、`modules`、`packages`、`plugins`、`server`、`tooling` 下的 `.ts`/`.mts` 源码，不含声明文件、`dist/`、`node_modules/`、`tests/` 目录和 `*.test.ts`；`tests/` 之外的 `fixtures/` 目录会扫，生产代码躲不进名叫 fixtures 的目录。**拆文件会红**：把带记录的文件拆成两个，只有 git 认作改名的那一半带着记录走，另一半里搬来的条目算新增。W2/W3 里拆 `apps/local-host/src/project-capabilities.ts`（49 处注册）这类文件的重构，要么让带记录的那部分留在被判为改名的文件里，要么在同一个 PR 里改门禁（过评审）。
- `typedCapabilities`：只数定义和注册，不数使用者。R8 删掉 typed 通道后已经没有 typed 能力可调（`host.invoke(…)` 只收动作定义）；规则留着，防的是定义、注册口回来。新文件里这样的调用若同时按包名点名了插件，由 `pluginOutsideMentions` 拦。也看不到：展开基础描述符、又没写字符串字面量 id（`{ ...base, capability_id: id }`），并经一个在本文件里没写出类型名的接收者（或只是别处导入的某物的 `typeof`）按变量注册；`host[name]` 这类计算键调用、`Reflect.apply(host.register, …)`、放在数组或 Map 里的 registrar、解构出来的参数（`({ register }) => register(…)`）；另一个文件里的、第一个参数没有类型的包装函数；签名里没写返回类型的注册型函数。
- `contractsPurity`：看不到经别名写入的字面量（`const alias = cache; alias.x = 1`）、交给别的函数去写（`fill(cache)`）、被别的文件导入后写入；函数里只要声明了与模块级字面量同名的局部，整个函数跳过这项检查；类的静态字段和闭包里的状态（`const counter = makeCounter()`）；经对象取的全局（`window.setTimeout`、`self.fetch`）；名字不像状态码的变量里的字面状态码（`const code = 404`）。
- `moduleRepositoryExports`：别名声明和把命名空间包进对象，见上表该行。
- `pluginOutsideMentions` 数的是包名字符串出现在多少个文件里；用相对路径指到另一个插件源码的 import 不在其内（那条路径由 `pnpm boundary:check` 的 import 规则管）。

内核的两半（`scripts/gates/kernel-contextual.mjs`，W3-04，测试 `tests/health-gates-kernel-contextual.test.ts`）不是数字，而是没有基线的规则，出现一处就失败，和 `tableOwnerProblems`、`domEventProblems` 同类：

| 规则 | 查什么 | 为什么 |
| --- | --- | --- |
| K1 | 核心文件（`packages/kernel/src` 里不是 `contextual.ts` 或 `contextual/` 的文件）不导入、不转出、不动态加载情境排序，也不从别的核心文件取它转出的名字；包入口也不转出它：情境排序走自己的子入口 `@molis-ai/molis-work-kernel/contextual`（`export *` 一律不许） | 核心保留目录、分发、可用性，不调用产品策略；加载核心的导入闭包里没有情境排序 |
| K2 | 内核里只有情境排序读 `contracts/services/*`，且只读 `services/contextual` | 把本文 §1 的规则落到内核，例外写在一处 |
| K3 | 情境排序的包导入只能是 `contracts/platform/actions`、`contracts/services/contextual`、`node:crypto`；相对导入可指向内核里的任何文件，但不能出 `packages/kernel/src`，也不能指向 `index.ts` | 不读 storage、agent-host、其他 Node 内置模块：I/O 留在宿主 |
| K4 | 情境排序按 `contracts-purity.mjs` 的口径数：副作用与模块级可变状态都是 0 | 同样输入同样陈列；缓存、计时、取消、模型调用留在宿主 |
| K5 | 情境排序和 `subject-offer-choices.ts` 里没有形如能力 id 的小写带点字符串、以 `io.molis.work.` 开头的字符串和插件包名；只豁免内核自己的错误码（`new ActionError(…)` 的第一个参数、`code:` 的值） | 基本合同 C1「注册一次」的**部分**守卫：候选只从目录来 |

按目录认文件：把 `contextual.ts` 拆成 `contextual/*.ts` 不用改规则；新增的核心文件情境排序可以直接导入。看不到的：拼出来的能力 id（`"pages" + ".discard"`）、不带点的前缀比较、从合同包导入的能力 id 常量、动态拼出的模块名（核心里的不报，情境排序里的会报）、不经 import 的依赖。新的合同子路径要加进 `CONTEXTUAL_PACKAGES`，那是一次有意的评审。

typed 条目的新增、Repository 导出的新增、宿主入口的变宽、合同包里新副作用的出现、层间例外的新增，都不是加数字能放过的事：改动门禁本身要过评审。

旧根 `src/` 与 0.1.x 的根 SDK 都已退出产品实现，根包 `@molis-ai/molis-work` 只发布命令行入口，不导出代码。`pnpm boundary:check` 拒绝任何根目录 `src/`（不再有兼容白名单）；各包的大文件由 `pnpm health:check` 的巨大单元门禁只许变小。

Goals 的十四个 typed 桥已删除；`tests/goal-management-identity.test.ts` 验旧 literal 经公开 Host/SDK 一律被拒绝；`tests/typed-registry-inventory.test.ts` 核实际 Host 剩余宿主内注册和 Goals 动作目录。CLI 与管理 MCP 只经宿主造的审阅端口调平台的两个审阅操作（`bindStandaloneReviewActions`／`residentManagementActions`；插件声明的管理动作已于第 44B 批删除；MCP 只接审阅端口或 null）。越权、绕路与身份丢失由 `tests/cli-goals-actions.test.ts`、`tests/mcp-management-actions.test.ts`、`tests/resident-management-actions.test.ts` 的拒绝用例证明（原 `checkGoalTransportCallers` 等形状扫描按用户 12-01 决定 ① 删除）。Host 只对未登记到当前 Home 的项目保留原 `client(reference).withScope(() => undefined)` 空 scope；已登记项目从目录取得原路径与项目身份，避免转发进程先打开项目，Apps MCP 不持有客户端，标准 MCP 按 Action 目录发现，不要求恢复已退出的旧 MCP snapshot 分支。它们仍不得越过 Host 直接读写领域 owner。`typedCapabilities` 只许减少，不许新增。

Repository 仅内部可见是目标约束；当前 Goals/Artifacts 等 public entrypoint 仍导出构造类型，尚待将 Host 装配与普通消费者接口分清。`moduleRepositoryExports` 把现有导出冻结住，只许减少。不能将现有导出视为任意调用 Store 的许可，也不能通过删除此约束宣称边界已完成收口。


## 7. 现行包清单

状态词汇的 contracts 子路径是 `/platform/state-vocabulary`；SDK 的 `/state-machine` 依赖此层的状态声明与家族合同。插件库、状态转换和写入归事实主人。

包登记的唯一事实源是 `scripts/workspace-packages.mjs`；本表记录层、代码判定的状态及人工审查。`node scripts/gates/package-inventory.mjs --check` 与健康门禁读取本表，作为不比较 merge-base 的绝对规则：每个登记包恰好一行，层、状态与代码一致，各列符合取值规则。增删包、插件迁到 Plugin Runtime 或 import 可达性改变后，同一 PR 更新对应行。

`node scripts/gates/package-inventory.mjs --table` 重新量机器列，也重新建议计划深度，并默认输出「待审」。更新时须按包路径保留既有「计划深度」「审查」及审查证据，不能整表覆盖人工结论。数字列只检查写法，不逐次比较实测值；要刷新数字时才重测。

本表沿用 2026-10-26 从 #1295 收口组合（`cbf060ca` 加原 `eb617d59` 增量）生成的记录及后续已采用更新，保留原人工列和证据切点；涉及的 owner 行仍待固定头增量复审。历史逐包结论见[防腐 spec §12.9](../../specs/archive/repository-anti-corruption/spec.md#129-已完成源码审查的逐包结论持续归回整改另计)，缺陷修复与运行未完成项见该 spec §12.8/§12.11。本次迁出不把「待审」改为「已审」，也不以历史包数代替当前登记。

### 列的口径

- 层：登记里的 `kind`，中文名由 `scripts/gates/package-inventory.mjs` 的 `LAYERS` 给出。包的职责、owner 和成熟度仍归 SSOT；不在这里另写一份可修改的包登记。
- 源文件、行数：`<包>/src/` 下的 `.ts`、`.mts`，不含 `.d.ts`、测试、`dist`、`fixtures`；行数按换行切开的段数计算。最大文件路径相对 `src/`。这是同一脚本和巨大单元门禁的计数口径。
- 公开入口：`package.json` 的 `exports` 条数。依赖内部包：`dependencies` 里的 workspace 包个数。被依赖：反方向的个数。
- 状态：从 `apps/desktop` 出发沿包内 `.ts`/`.mts` 的 import 判断可达性，包含启动器和类型导入，不含测试、声明文件、夹具或模板字符串里的生成代码。非内置插件可达时为「在用」；内置插件可达时再按下表区分。

| 状态 | 代码里的判定 |
| --- | --- |
| 在用 | 从产品入口 `apps/desktop` 可达，且不是内置插件 |
| Runtime | 可达的内置插件，其登记声明 `runtime` 或 `project_runtime`，或项目监督器 `apps/local-host/src/project-plugins.ts` 包含其包名 |
| 构建期 | 可达的内置插件，没有上述 Runtime 声明且项目监督器没有其包名；旧路径冻结名单在 `tests/builtin-plugin-assembly-gate.test.ts`，只许减少 |
| 非产品 | 从产品入口不可达；有自己的启动器或仅被测试导入不等于从产品入口可达 |

**计划深度**按风险定。四个量各给分：源文件行数 ≥ 9,000 记 2 分、≥ 3,000 记 1 分；2026-09-08（Cutover）以来碰过这个包的非合并提交数 ≥ 100 记 2 分、≥ 40 记 1 分；被依赖数 ≥ 17 记 2 分、≥ 4 记 1 分；按当前源码测出的巨大单元数 ≥ 10 记 2 分、≥ 4 记 1 分。总分 ≥ 4 为「深」。另有两个包放在授权脊梁上，也列「深」：`packages/kernel`（`ActionService`：可信身份、`beforeEffect`、撤销后不再写，见 `AGENTS.md` 硬约束）和 `packages/plugin-runtime`（安装、grant、签名）；每个能力调用和每次插件安装都经过它们，体量小，出错的代价最大。其余有 ≥ 1,000 行源码、或有巨大单元、或被 ≥ 3 个包依赖的为「中」，再其余为「浅」。深度是人工计划，门禁只校验「深/中/浅」取值；跨过风险阈值不会自动改列或让门禁失败，审查时再判定。

**审查**：「待审」包含尚未开始和已开始但未审完；「已审」须有完整逐包结论和已核实的实现覆盖。历史结论仍在上述防腐 spec 的对应证据节，后续增量复审注明准确包与证据切点。代码审查、缺陷修复、工程通过、产品实操分别判定，任何一项不能代替另一项。

| 包 | 层 | 源文件 | 行数 | 最大文件 | 公开入口 | 依赖内部包 | 被依赖 | 状态 | 计划深度 | 审查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `apps/cli` | 应用 | 4 | 159 | `command-dispatch.ts` 63 | 1 | 1 | 1 | 在用 | 浅 | 已审 |
| `apps/desktop` | 应用 | 6 | 233 | `shell.ts` 160 | 1 | 6 | 0 | 在用 | 中 | 已审 |
| `apps/local-host` | 应用 | 935 | 101,938 | `context-onboarding-service.ts` 798 | 1 | 68 | 1 | 在用 | 深 | 待审 |
| `apps/mcp` | 应用 | 15 | 997 | `runtime-context-tools.ts` 193 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `apps/server` | 应用 | 3 | 103 | `main.ts` 87 | 1 | 3 | 0 | 在用 | 浅 | 已审 |
| `apps/workbench` | 应用 | 500 | 65,675 | `tab-workspace-ops.ts` 794 | 2 | 30 | 1 | 在用 | 深 | 已审 |
| `horizontal/account` | 横向 | 14 | 1,225 | `session-manager.ts` 262 | 1 | 1 | 1 | 在用 | 中 | 待审 |
| `horizontal/agent-host` | 横向 | 99 | 13,928 | `adapters/prologue-stream.ts` 723 | 1 | 3 | 1 | 在用 | 深 | 已审 |
| `horizontal/appearance` | 横向 | 6 | 536 | `selection.ts` 164 | 1 | 4 | 1 | 在用 | 浅 | 待审 |
| `horizontal/blueprints` | 横向 | 5 | 590 | `adopt.ts` 193 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `horizontal/automation-recommender` | 横向 | 5 | 413 | `scan.ts` 150 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `horizontal/connector-host` | 横向 | 6 | 897 | `connection-store.ts` 452 | 1 | 2 | 1 | 在用 | 浅 | 已审 |
| `horizontal/evaluation` | 横向 | 11 | 2,428 | `rules.ts` 553 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/evidence` | 横向 | 1 | 127 | `index.ts` 127 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `horizontal/home` | 横向 | 4 | 1,291 | `store.ts` 760 | 1 | 3 | 1 | 在用 | 浅 | 待审 |
| `horizontal/kit` | 横向 | 1 | 224 | `index.ts` 224 | 1 | 1 | 1 | 在用 | 浅 | 待审 |
| `horizontal/knowledge` | 横向 | 11 | 1,388 | `index.ts` 426 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `horizontal/mainline` | 横向 | 1 | 269 | `index.ts` 269 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `horizontal/memory` | 横向 | 23 | 3,180 | `service.ts` 1,151 | 1 | 1 | 1 | 在用 | 中 | 已审 |
| `horizontal/observation` | 横向 | 21 | 2,721 | `read-actions.ts` 520 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/person-settings` | 横向 | 1 | 178 | `index.ts` 178 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `horizontal/placement` | 横向 | 6 | 908 | `index.ts` 617 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `horizontal/plugin-studio` | 横向 | 19 | 2,960 | `agent-authoring.ts` 800 | 2 | 2 | 2 | 在用 | 中 | 已审 |
| `horizontal/permissions` | 横向 | 5 | 248 | `rules.ts` 85 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/runtime-host` | 横向 | 2 | 436 | `adapters/terminal-pty.ts` 424 | 1 | 1 | 2 | 在用 | 浅 | 已审 |
| `horizontal/scheduler` | 横向 | 2 | 622 | `index.ts` 541 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `horizontal/search` | 横向 | 2 | 722 | `index.ts` 648 | 1 | 1 | 1 | 在用 | 中 | 已审 |
| `horizontal/sessions` | 横向 | 25 | 6,664 | `adapters/shared.ts` 705 | 1 | 3 | 1 | 在用 | 中 | 待审 |
| `horizontal/surfaces` | 横向 | 13 | 1,214 | `objects.ts` 277 | 1 | 2 | 1 | 在用 | 中 | 待审 |
| `modules/acceptance` | 模块 | 5 | 442 | `service.ts` 195 | 1 | 2 | 1 | 在用 | 浅 | 待审 |
| `modules/artifacts` | 模块 | 30 | 2,693 | `service.ts` 339 | 1 | 2 | 2 | 在用 | 中 | 待审 |
| `modules/attention-resumption` | 模块 | 3 | 470 | `index.ts` 424 | 1 | 1 | 1 | 在用 | 浅 | 待审 |
| `modules/characters` | 模块 | 17 | 990 | `action-handlers.ts` 147 | 1 | 3 | 1 | 在用 | 浅 | 已审 |
| `modules/context-ledger` | 模块 | 7 | 399 | `service.ts` 104 | 1 | 1 | 1 | 在用 | 浅 | 已审 |
| `modules/judgment-rules` | 模块 | 17 | 1,958 | `store.ts` 290 | 1 | 3 | 1 | 在用 | 中 | 已审 |
| `modules/private-work-context` | 模块 | 11 | 1,217 | `context-bindings.ts` 305 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `modules/projects` | 模块 | 8 | 1,215 | `repository.ts` 470 | 1 | 1 | 1 | 在用 | 中 | 已审 |
| `modules/sync-replication` | 模块 | 21 | 875 | `index.ts` 272 | 1 | 2 | 1 | 在用 | 深 | 待审 |
| `modules/shelf` | 模块 | 36 | 3,634 | `contract.ts` 364 | 2 | 2 | 2 | 在用 | 中 | 已审 |
| `packages/contracts` | 基础 | 187 | 29,017 | `services/memory.ts` 847 | 82 | 0 | 73 | 在用 | 深 | 待审 |
| `packages/design-system` | 基础 | 137 | 19,778 | `styles/primitives.ts` 1,161 | 2 | 2 | 5 | 在用 | 深 | 已审 |
| `packages/im-ui` | 基础 | 24 | 1,920 | `views.ts` 171 | 1 | 3 | 3 | 在用 | 中 | 已审 |
| `packages/kernel` | 基础 | 14 | 1,879 | `action-service.ts` 487 | 2 | 2 | 1 | 在用 | 深 | 已审 |
| `packages/plugin-runtime` | 基础 | 72 | 10,357 | `index.ts` 777 | 1 | 2 | 2 | 在用 | 深 | 待审 |
| `packages/plugin-sandbox` | 基础 | 14 | 1,681 | `broker.ts` 336 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `packages/plugin-sdk` | 基础 | 121 | 13,635 | `manifest.ts` 455 | 11 | 1 | 51 | 在用 | 中 | 待审 |
| `packages/storage` | 基础 | 54 | 6,450 | `adapters/file-secret-store.ts` 764 | 1 | 2 | 11 | 在用 | 中 | 已审 |
| `packages/test-kit` | 基础 | 12 | 1,526 | `boundaries.ts` 609 | 4 | 2 | 0 | 非产品 | 中 | 已审 |
| `packages/ui-host` | 基础 | 8 | 808 | `request-client.ts` 298 | 1 | 1 | 2 | 在用 | 浅 | 已审 |
| `plugins/native/coding` | 内置插件 | 219 | 23,733 | `styles.ts` 758 | 3 | 2 | 2 | Runtime | 深 | 已审 |
| `plugins/native/cognia` | 内置插件 | 36 | 1,789 | `store.ts` 149 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/dataset` | 内置插件 | 33 | 2,535 | `store.ts` 423 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/diff` | 内置插件 | 18 | 829 | `comparison.ts` 192 | 2 | 2 | 2 | Runtime | 浅 | 已审 |
| `plugins/native/feed` | 内置插件 | 111 | 11,493 | `store/listener.ts` 776 | 4 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/form` | 内置插件 | 36 | 3,245 | `store.ts` 466 | 3 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/git` | 内置插件 | 32 | 2,722 | `browser/source.ts` 276 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/goals` | 内置插件 | 294 | 30,780 | `contract/goals.ts` 769 | 6 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/images` | 内置插件 | 34 | 2,092 | `service.ts` 181 | 3 | 3 | 2 | Runtime | 中 | 待审 |
| `plugins/native/inbox` | 内置插件 | 19 | 1,443 | `scene-runtime.ts` 190 | 2 | 1 | 2 | Runtime | 中 | 待审 |
| `plugins/native/issues` | 内置插件 | 28 | 1,908 | `browser/capture.ts` 183 | 2 | 2 | 2 | Runtime | 浅 | 已审 |
| `plugins/native/jelly` | 内置插件 | 56 | 4,517 | `messages.ts` 257 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/lingguang` | 内置插件 | 28 | 2,264 | `store.ts` 362 | 3 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/pages` | 内置插件 | 119 | 17,374 | `styles.ts` 771 | 5 | 2 | 2 | Runtime | 深 | 待审 |
| `plugins/native/ppt` | 内置插件 | 36 | 2,853 | `store.ts` 295 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/risk` | 内置插件 | 26 | 1,995 | `browser/client.ts` 361 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/schedule` | 内置插件 | 46 | 3,103 | `tasks.ts` 300 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/todo` | 内置插件 | 49 | 5,225 | `organize.ts` 328 | 3 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/native/work-brief` | 内置插件 | 26 | 2,084 | `briefs.ts` 263 | 2 | 2 | 2 | Runtime | 中 | 已审 |
| `plugins/native/workflows` | 内置插件 | 44 | 4,602 | `model.ts` 438 | 2 | 2 | 2 | Runtime | 中 | 待审 |
| `plugins/official-integrations/catalog` | 官方接入 | 10 | 2,184 | `catalog.ts` 1,013 | 1 | 2 | 1 | 在用 | 中 | 已审 |
| `plugins/official-integrations/github` | 官方接入 | 6 | 960 | `provider.ts` 592 | 1 | 2 | 1 | 在用 | 浅 | 已审 |
| `plugins/official-integrations/gmail` | 官方接入 | 16 | 2,641 | `history-cursor.ts` 529 | 3 | 2 | 2 | 在用 | 中 | 已审 |
| `plugins/official-integrations/rss` | 官方接入 | 9 | 1,635 | `catalog.ts` 513 | 2 | 2 | 2 | 在用 | 中 | 已审 |
| `modules/local-collab` | 模块 | 18 | 1,182 | `continuity/service.ts` 185 | 1 | 3 | 2 | 在用 | 中 | 已审 |
| `tooling/plugin-cli` | 工具 | 8 | 359 | `sample-source.ts` 108 | 1 | 3 | 0 | 在用 | 浅 | 已审 |

## 8. 第 113 批的终态与五条主链

第 113 批做完时包的去向、各包唯一职责与事实主人，逐包写在[终态包清单](../../specs/slimming-and-unified-permissions/end-state-packages.md)。第 113 批各子 PR 对照它验收，`113-8` 只做对账（总规范 §7.1）。第 7 节仍是现行清单：哪个包被删、被并，由做这件事的 PR 同时改第 7 节的那一行。

**包数：** 75 个工作区包，做完后约 65 个，不新增包。

- **删 5 个：** `packages/plugin-sandbox`、`packages/im-ui`、`apps/server`、`horizontal/evidence`、`horizontal/home`。
- **并掉 5 个只有一个使用者的小包：** `modules/attention-resumption`、`modules/context-ledger`、`horizontal/automation-recommender`、`horizontal/kit`、`horizontal/person-settings`。
- **合并：**
  - GitHub、Gmail、RSS 三个官方集成包并成一个；
  - `packages/system-skills` 并入 `plugins/content`。

每条主链只有一个入口，不得再有第二条路：

| 主链 | 唯一入口 | 落在哪些包 | 不得再有的第二条路 |
| --- | --- | --- | --- |
| 权限 | `UnifiedPermissionService` 的 `check`、`recordGrant`、`onRevoked` | 实现：`horizontal/permissions`；类型：`packages/contracts` 的 `platform/permissions`；HTTP 与装配：`apps/local-host`；Prologue 一侧：`horizontal/agent-host` 里唯一的薄适配器 | 各包私建的 `*-authority`、`*-policy`、`*-grants`；私有 TTL 与委托账本；Prologue 自己持久化规则；卸载清权钩子 |
| 插件 | `PartitionPluginHost` 装配 → `ExtensionHost` 扩展进程 → `srcdoc` 帧 | 装配：`apps/local-host`；扩展进程与安装记录：`packages/plugin-runtime`；作者 API 与帧内运行时：`packages/plugin-sdk`、`packages/ui-host`；帧挂载：`apps/workbench`；身份与 Manifest 类型：`packages/contracts`（`platform/plugin-identity`） | `packages/plugin-sandbox`；重复宿主；按来源或官方标签分叉 |
| 模型 | `horizontal/agent-host` | `horizontal/agent-host`（唯一依赖 `@prologue/sdk`）、`vendor/prologue-sdk/` | 别处直调模型；独立的图像供应商孤岛 |
| 动作 | `ActionService` ＋ `/api/internal/action-service` | 目录与调度：`packages/kernel`；HTTP 网关：`apps/local-host`；适配：`apps/mcp`、`apps/cli`、工作流、Agent；合同：`packages/contracts` 的 `platform/actions` | 另外的 `/api/internal/*` 网关；MCP 分流；哈希动作 |
| 刷新 | `invalidate(target)` → 单条复用 SSE → `onRefresh` | 服务端推送：`apps/local-host`；前端分发：`apps/workbench`；插件接口：`packages/plugin-sdk`；类型：`packages/contracts` 的 `platform/refresh` | 分裂的 SSE；`/view-revision` 轮询；全页 `location.reload()`；野生 `setInterval`；无参全局失效广播 |
