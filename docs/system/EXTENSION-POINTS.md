# 扩展点清单：怎么加、现在要改几处、目标几处

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 Ed25519 发布者签名与 `plugin_publishers`、Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

状态：2026-10-08 按 origin/main `31c357df` 核实（数字都在这个提交上重量过）。全文没有重新核对：之后各次提交只改了当时点名的几处，名字、文件和数字要用先到代码核对。2026-10-30（UTC）按 origin/main `24685fcbf` 把「界面语言」一节（3.14）的数字重新数过（命令与结果见 PR）。15 个方向各写「怎么加」「现在要改的位置」「目标」；第 4 节用六个下一步功能推演一遍；迁移到 Plugin Runtime 的计划见 [RUNTIME-MIGRATION.md](RUNTIME-MIGRATION.md)，第三方插件的安装方案见 [THIRD-PARTY-PLUGINS.md](THIRD-PARTY-PLUGINS.md)。除内置插件和服务集成的少数方向外，目标大多还没有对应实现，写出来是为了让后面的切片有数字可对。

用户决定见 `specs/archive/repository-anti-corruption/spec.md` §1 的 2026-10-07 与 2026-10-08 各行；其中 2026-10-08 的第五批（宿主设置写入、界面翻译、调用编号上界面、右栏「讨论」页签与 IM、第三方插件信任、Characters 并进宿主、Runtime 插件的 methods 等）在 PR #312，合入前不在 main 上。

任务来源：`docs/prompts/repository-anti-corruption.md` §4.6；路线图切片 W1-15（`specs/archive/repository-anti-corruption/roadmap-2026-10-07.md`）；用户决定见 `specs/archive/repository-anti-corruption/spec.md` §1（2026-10-07「插件平台范围」「第一个迁到 Runtime 的样板」「两套能力机制收敛」「记忆、放置与情境启发式的层次」等行）。

## 白话说明

Molis Work 是插件基座加多个插件。想加一个东西时，最好只动那个东西自己的包和它的声明，平台里的名单不用改。2026-10-08 建表时，加一个内置插件要改十几处平台文件，加界面语言依赖旧的中文键与英文词典；现行架构下，内置插件已全部经 Plugin Runtime 与生成脚本装配（包外手改点名额度为 0，`pluginOutsideMentions = 0`，另需 SSOT 文档一行），界面语言已于第 16 批切换为稳定键加多语言清单（`apps/workbench/resources/languages.json`，原生支持 `zh`/`en`/`ja` 并面向 N 语种扩展，文字归各主人自己的 `locales/<语言>.json`）。这份清单保留 2026-10-08 基线与后续演进的对照记录，把每个方向要改的位置与目标数字列出，并用六个典型功能（风险记录插件、Coding 质量保证、新的外部服务、团队与权限、自动化规则、调用诊断）演练扩展成本。

## 1. 口径

- **基线**：origin/main `31c357df`。数字都是从这个提交的代码量出来的，每个方向列出了具体文件，读者可以逐个核对；代码改了，数字跟着改。
- **一处 = 一个文件。** 计入新功能自己的包之外、必须新增或修改的源码和配置文件（含在宿主里新建的文件）。不计测试、文档、`pnpm-lock.yaml` 和生成物。
- **分两栏记**，「现在」和「目标」都按同一口径：
  - **登记**：不改它功能起不来或不可见（包依赖、装配条目、目录条目、渲染接线）。
  - **名单**：不改它功能能用，但某处退化（没有英文、没有色调、不在分组里）。
- **外加一项，两端都不计入「处」**：新内置插件还要在 `docs/SSOT-MATRIX.md` 加一行 owner（文档，按上一条本来就不计）。门禁 `tests/builtin-plugin-assembly-gate.test.ts` 的 `RUNTIME_ASSEMBLED` 从生成的登记读，新插件不改它（W5-02、PG-067；2026-10-31 W6-01 第二片改）。
- **不计功能本身的产品集成**。例如待办被助理、首页、简介引用，是待办这个产品功能的一部分，不是扩展点。
- **目标是上限**，等于对应切片完成后手改的文件数。没有对应切片的写「无切片」，并在第 4.3 节给出建议。路线图以外的建议不算已定。
- **复核方法**（Text Stats，包外的包名引用；Text Stats 2026-11-22 已退役删除，下面的命令要在基线提交上跑）：

```bash
git grep -l -E '@molis-ai/molis-work-plugin-text-stats|plugins/native/text-stats/|TEXT_STATS_(PROJECT_)?PLUGIN_ID' \
  -- . ':!plugins/native/text-stats' ':!tests' ':!docs' ':!specs' ':!skills' ':!pnpm-lock.yaml' ':!*.md' ':!*.html'
git grep -l -E '"text-stats"|text-stats:' -- apps packages scripts package.json ':!*.md'
```

第一条得到 7 个文件（包依赖与装配）。第二条得到 4 个按名字登记的位置（见 3.1），合计 11 个里去掉 `coding-surface.ts`（PG-036 C9 已删，伙伴页由各插件自己的舞台声明画）后是 10（W4-03 删掉默认连线表之前是 12）。

## 2. 总表

| # | 方向 | 现在 | 目标 | 靠什么到目标 |
| --- | --- | --- | --- | --- |
| 1 | 内置插件（项目插件，经 Plugin Runtime） | 现行 0 处包外源码手改（`pluginOutsideMentions = 0`，由 `node scripts/generate-plugin-registry.mjs` 生成登记与依赖；另需 SSOT 文档一行）；2026-10-08 历史基线 11 | 1（另需 SSOT 文档一行） | 已达成（W5-02、PG-067/069/075 与第 44B 批构建期清零） |
| 2 | 第三方插件 | 0，用户可预览并安装支持的签名沙箱包 | 0 | 现行安装与发布者信任见 §3.2 |
| 3 | 服务集成 | token 型 1；公开来源型 5–7；OAuth 原实测基线 11，父采用后按 §3.3 分场景核定（未实测） | 1 | OAuth 型靠 W5-11；公开来源型无切片 |
| 4 | AI 能力、Agent 角色、提示词 | 已有插件 0；新 Runtime 插件 +1；系统级 2 | 0 / 0 / 2 | W3-06（`services.model`） |
| 5 | 动作与消费场景 | 0 | 0 | 已达到 |
| 6 | 设置分区 | 插件自带 0；宿主自有 9（含项目页 11） | 0 / 3 | 无切片，建议并入 W5-02 |
| 7 | 底栏、侧栏、标题栏入口 | 底栏 0（落在「更多」）+ 分组或常驻 1；侧栏 0；标题栏新增一种状态项 4–7 | 0 / 0 / 0 / 2 | 分组与常驻靠 W5-02；标题栏无切片 |
| 8 | 搜索来源 | 0 | 0 | 已达到（W5-02、W5-06 余项） |
| 9 | 记忆作用域 | 10 | 3 | 无切片，建议并入 W4-08 的边界规则 |
| 10 | 新 Module | 6（有项目库表 7） | 4 | X-1（包登记生成）；表登记靠 W4-11、X-5 |
| 11 | 新横向服务 | 6 | 4 | 同上 |
| 12 | 新 Agent Runtime | Agent Host 内自写适配器 3；外部 Runtime 接入 5，接入加角色导入 12–15 | 3 / 2 | 无切片，建议新增 |
| 13 | 界面插槽 | 5 | 2 | 无切片 |
| 14 | 界面语言 | 现行：`apps/workbench/resources/languages.json` 清单 + 每个文字主人各自一份 `locales/<语言>.json`（支持 `zh`/`en`/`ja` 及 N 语种；历史基线 15 代码文件 + 53 旧词典已于第 16 批删除） | 1 + 每个词典所有者各交一份 | 已达成（第 16 批稳定键切换与三语治理） |
| 15 | 操作系统平台 | 20 个 macOS 专用文件 | 4 个适配器 | 属 W1-21（C 端计划），本阶段不实现 |

## 3. 逐个方向

### 3.1 内置插件

**怎么加**：新的内置插件只走 Plugin Runtime（`AGENTS.md` 硬约束；门禁 `tests/builtin-plugin-assembly-gate.test.ts`）。步骤见[插件开发手册](../../skills/molis-plugin-dev/host.md)「内置插件：经 Plugin Runtime 装配」：在 `plugins/native/<id>` 包中提供 Manifest、动作、界面贡献等，并从自己的 `src/registration.ts` 导出 `registration`；项目级插件在同一登记声明 `project_runtime: { create, package_name, factory_export }`，包的 `package.json` 声明 `exports["./registration"]` 与 `molis-work.registration`，再运行 `node scripts/generate-plugin-registry.mjs`。`apps/local-host/src/project-plugins.ts` 按登记统一装配，不为新插件修改；生成的 `builtin-plugins.ts` 也不手改。HTTP 由 Manifest `routes` 声明，挂在 `/api/plugins/<plugin_id>/`，不在宿主里为插件写 HTTP 文件。

下表及其成本数字保留 2026-10-08 基线与各行注明的后续修订，不是新增插件的操作清单；没有逐项重新计量。新增步骤按上面的现行入口与插件开发手册执行，旧宿主装配和词典接线只用于解释历史成本。

**现在要改**：现行包外源码手改 **0 处**（`pluginOutsideMentions = 0`，由 `node scripts/generate-plugin-registry.mjs` 从包内 `src/registration.ts` 与 `package.json` 生成注册表及依赖，另需 SSOT 文档一行；以下表格保留 2026-10-08 历史基线 11 处作迁移对照）。最小样本是 Text Stats（2026-11-22 已退役删除，数字是基线时的）：包外被 11 个源码或配置文件点名；SSOT 的 owner 文档行在两端都不计入源码/配置处数；现行门禁名单从生成登记读取，新插件不手改。一个带自己舞台页的新插件，把 `demo-plugin-seed.ts` 一项换成舞台渲染的两处和英文词典（`coding-surface.ts` 已在 C9 删除，舞台由插件的声明画，不再是一项）。端口的默认来源由插件自己的 Manifest 声明（输入口的 `default_source`、输入组的 `default`，W4-03），宿主里没有名单：

| 栏 | 文件 | 要做什么 |
| --- | --- | --- |
| 登记 | `scripts/workspace-packages.mjs` | W5-02 PR-C（PG-069）后不改：登记表读各插件 `package.json` 的 `molis-work` 块，两个应用的插件依赖由登记推导（`registeredPluginDependencies`） |
| 登记 | `package.json`、`apps/local-host/package.json`、`apps/workbench/package.json` | 依赖行（根下的测试按包名 import 工作区包，靠根包的依赖解析）。PR-C 后由 `node scripts/generate-plugin-registry.mjs` 写，`--check` 核对，与生成文件 import 的包一致时门禁不计 |
| 登记 | `apps/local-host/src/project-plugins.ts` | 历史接线：当时在此 import / 构造 `PluginSupervisorEntry`；现行新增项目插件在自己的 `registration.project_runtime` 登记，由此文件统一装配，不为新增插件改此文件（PG-067） |
| 登记 | `plugins/native/<目录>/src/registration.ts`、该包的 `package.json` | 在包里：导出 `registration`（manifest、`summary`、`personal`，以及 `workbench` 包：`order`、`contributions`、`stylesheet`、`clientFactory`、`searchRow`，可选 `instructions`、`agent`、`methods`）；`package.json` 声明 `exports["./registration"]` 与 `molis-work.registration`。再运行 `node scripts/generate-plugin-registry.mjs`，它写出 `apps/workbench/src/builtin-plugins.ts`（生成的，不手改，不计一处） |
| 登记 | 插件自己的 Manifest 与登记 | 有 `workbench` surface 的插件按 Manifest 视图进入 `apps/workbench/src/declared-stages.ts`。PG-036 C9 后，Coding、Git、Diff 均从各自声明提供舞台（Files 第 06 批、Text Stats 2026-11-22 退役，资料归平台），Characters 归平台设置。旧基线的两处宿主接线只用于历史计数 |
| 名单 | 插件自己的 `locales/<语言>.json` | 第 16 批起每个插件自带每种语言一个词表，在 Manifest 的 `ui.locales` 声明；新增插件不改工作台的词表（`apps/workbench/resources/locales/`），也没有要 import 的总表 |
| 外加 | `docs/SSOT-MATRIX.md` | 一行 owner |

Text Stats 原来的 12 个文件是：上表的 `scripts/workspace-packages.mjs`、3 个 `package.json`、`project-plugins.ts`、`palette.ts`、`icons.ts`、`catalog.ts`，加 `demo-plugin-seed.ts`（`palette.ts`、`icons.ts`、`catalog.ts` 三处按插件手写的名单（`MW_PLUGINS`、`PLUGIN_ICON`、`PLUGIN_NAMES`）已随 PG-075 删除，现在是 2026-10-25 起的 9 个：插件的图标是视图的 `icon`，tab 组的颜色是视图的 `hue`，两者都写在 Manifest 里，设计系统不再保留插件名单。）（原来还有 `coding-surface.ts`，宿主里写死的伙伴页渲染分支，PG-036 C9 已删）。原来还有 `workspace-plugin-bindings.ts`（13 行的默认连线表），W4-03 改为各输入口在 Manifest 里声明 `default_source`，宿主的 `plugin-default-bindings.ts` 只读声明。W5-02 PR-1a 起目录条目在包自己的 `registration.ts` 里、生成的 `builtin-plugins.ts` 不手写，这一项不再是包外一处。原来 Coding 与 Files 两个包点名过它（嵌入声明和客户端），属于它与 Coding 的伙伴关系，不计；第 06 批起 Files 退役、Coding 也不再嵌入它，资料经平台读取。

**个人（Home 级）插件与纯平台 Shelf**：Home 级插件（如 Issue、Todo、Jelly、Cognia、Images）在目录的实际 runtime 声明上由唯一 `HomePluginHost` 装配（待统一工作分区批 108 迁为标准分区插件），与项目执行器共用 `services.database`、`services.model`、指令与可信提供方规则，Home 私有 KV 在完整的安装库。Shelf 已于第 44B 批彻底剥离插件壳收归纯平台模块 `modules/shelf`（`system.shelf`，路由 `/api/platform/shelf/…`，由运行时作为平台部件托管，不再有插件安装记录、双实例或常开），不再作为插件样本；Characters 也早已并进宿主和 `modules/characters`（[RUNTIME-MIGRATION.md](RUNTIME-MIGRATION.md) 第 5.4 节，CHR-1）。Home 当前接线与工程证据按防腐 spec §10.2 核对。

**历史目标推演：1（另需 SSOT 文档一行）。** 新增一个内置插件 = 自己的包 + `scripts/workspace-packages.mjs` 一条登记，另需 SSOT 的 owner 文档一行；门禁名单从生成登记读取，不手加。其余由声明产生，下面五项都做到才是 1：

- W3-06：模型服务、Home 库服务、Home 级 Runtime 实例（2026-10-07 已定：个人插件装在一个 Home 级实例，按项目启用照旧，数据留在 `{home}/<id>/<id>.db`）。Home 级实例已经有了：Issue 插件（#396）在目录条目（现在是它自己的 `registration`）上声明 `runtime: { scope: "home" }`，宿主的 `home-plugins.ts` 装配它；W3-06-F 复用这个实例（spec §1 2026-10-12），登记位置按用户 2026-10-14 的决定写进 `AGENTS.md`。
- W4-03：伙伴页按 Manifest 视图渲染，去掉 `coding-surface.ts`（PG-036 C9 已删）和默认连线表里按插件写的分支。默认连线表已删（第一片），改为各插件 Manifest 的 `default_source`，现在只在随 Host 发布的插件之间生效；已安装的插件不能声明默认连线（用户 2026-10-16 定：暂只在随宿主发的插件之间；装插件时的同意流程有了再议）。2026-10-18 改：这是只给内置的特权，要改成按声明与授权，见 `specs/archive/repository-anti-corruption/spec.md` §1 的 2026-10-18 各行；改完之前仍按此。
- W5-02：目录、监督器列表、设计系统名单、搜索标签面、分组与常驻提示都由各包的声明生成。
- W5-06：声明式贡献挂载，取代每个插件一套的渲染接线。
- **X-1（4.3）**：应用的 `package.json` 依赖和根包依赖由脚本生成。路线图第 4.6 节的普查已经把「应用的 package.json 依赖」列进声明式注册该生成的东西（`specs/archive/repository-anti-corruption/roadmap-2026-10-07.md` 第 607 行），W5-02 的切片描述却没有写它。没有 X-1，目标是 4（`scripts/workspace-packages.mjs` 加三个 `package.json`），不是 1。

门禁名单不再要手加一行：`RUNTIME_ASSEMBLED` 从生成的登记读（2026-10-31 W6-01 第二片改）。

### 3.2 第三方插件

**怎么加**：作者用 `tooling/plugin-cli`：`create`、`validate`、`pack`、`identity`、`sign`、`verify`（`tooling/plugin-cli/src/cli.ts`）。本机试跑用 `molis-work plugin dev <源码目录> <隔离状态目录> <授权列表> --allow-unsigned-development`，在隔离目录里 `import()` 源码，不进用户的 Home，授权也「不是 OS sandbox」。手册：`docs/platform/PLUGIN-DEVELOPMENT.md`「创建和运行」「打包与签名」。

**现在**。作者改本仓库 0 处。设置里的「安装插件包」先用 `plugins.install.preview@1` 验证包并展示发布者、声明和所需权限。本人确认后由 `plugins.install.confirm@1` 安装，首次接受的发布者公钥在 Home 固定，插件经 Runtime 在独立沙箱进程运行。开发目录的试跑仍走上面的隔离加载路径。发布者撤销和安装拒绝见 S-84／S-87。[设置入口](../../apps/workbench/src/settings-plugins.ts) · [安装服务](../../apps/local-host/src/plugin-install-service.ts) · [原信任设计](THIRD-PARTY-PLUGINS.md)

**目标**。作者改本仓库 0 处，本地签名包已达该口径。面向第三方的上架与审核仍按 BL-058 跟踪。

### 3.3 服务集成

计量口径：一处是包外必改的源码或配置文件，包内 Manifest 不计入。下列 OAuth 11 处保留为原实测基线；父采用后的当前值按限定样本核定，本片不把目标 1 当作实测结果。

**怎么加**：`plugins/official-integrations/<id>` 用 `definePollingIntegrationPlugin`（`skills/molis-plugin-dev/integrations.md`）。三种形状，成本不同：

| 形状 | 例子 | 现在 | 文件 |
| --- | --- | --- | --- |
| token 型目录连接器 | Linear、Slack、Jira 等 | 1（另可选 1 个图标） | `plugins/official-integrations/catalog/src/catalog.ts` 加一条 `spec(...)`；每个连接器的 Manifest 带自己的 `connection_services` 与 `integrations`，服务连接目录由已装插件的声明汇成（`apps/local-host/src/connector-directory.ts`、`integration-registry.ts`）；图标写在同一个包的 `src/marks.ts`（驱动的 `marks`，44C），卡片上的用途、账号提供方、首选方式与分栏凭据写在声明的 `card` 里；没有图标时显示服务 id 的前两个字母 |
| 公开来源型 | RSS（第 44B 批已将 YouTube 频道收编进 `plugins/official-integrations/rss`） | 5–7（历史基线；第 44B 批后由集成包 `./drivers` 导出 `public_feed` 驱动经生成清单装配） | 3 处包登记（`scripts/workspace-packages.mjs`、`package.json`、`apps/local-host/package.json`，RSS 另有 `apps/workbench/package.json`）+ 通用拉取入口 `apps/local-host/src/source-pull-runtime.ts`、`apps/local-host/src/builtin-drivers.ts` 与 `feed-source-service.ts`（驱动清单由 `apps/local-host/src/plugin-registry.generated.ts` 生成，不再在宿主里按 RSS/YouTube 写分支；RSS 的 Feed 页面随 #1725 迁回 Feed 插件，工作台不再有 `feed-projection-ui.ts`） |
| 自带 OAuth 或专属协议型 | GitHub、Gmail | 11（历史基线；第 44C 批后宿主没有按服务的文件与分支） | 包登记 3（`scripts/workspace-packages.mjs`、`package.json`、`apps/local-host/package.json`）；鉴权方法、账号读取、研究库与邮箱读取、卡片用途与图标都写在集成包自己的 Manifest 与 `./drivers` 里，宿主经生成的驱动清单（`apps/local-host/src/plugin-registry.generated.ts` → `builtin-drivers.ts`）取；除生成的清单外，宿主与工作台不导入集成包（`scripts/check-package-boundaries.mjs` 的集成节核对）。新增 service_id 时 `packages/contracts/src/services/connector-host.ts` 的 S-69 两表仍按一处计 |

**目标：1。** 集成包声明鉴权方法，平台通用流程执行；回调与连接库仍归平台，不要求每个 provider 新写授权执行代码。按两类样本结算：

- 已有平台服务/账号来源，只补同类授权声明：列包内 Manifest 改动，核包外确需文件；没有包外改动才记 0，不能把包内一个 Manifest 算成包外 1。
- 新增 service_id 或账号请求来源：S-69 的 CONNECTOR_REQUEST_SERVICES / CONNECTOR_ACCOUNT_ORIGINS 仍是平台边界，两表同在 `packages/contracts/src/services/connector-host.ts`，按文件只计一处；宿主构建声明不能自行写 origins。新包登记、同步提供方等若确需改动，另按真实文件计，不由 OAuth 声明完成推断归零。

上述样本在最终 OAuth 父采用树上尚未实测；原目标 1 和原 11 处实测均保留，不为数字改 S-69，也不重测整张表。公开来源型的同步接线不由本片结账。

**已知缺口（第三方自定义 `service_id` 与 Feed 账号来源，V-BASE-01）：** 目前只有登记在平台 `packages/contracts/src/services/connector-host.ts` 的 `CONNECTOR_REQUEST_SERVICES` 里的内置服务会接入 Feed 的账号来源：`apps/local-host/src/connector-directory.ts` 仅对属于 `CONNECTOR_REQUEST_SERVICES` 的服务开启 `source_pull`，`plugins/native/feed/src/manifest.ts` 的 `connections.slots` 与 `plugins/native/feed/src/source-actions.ts` 的 `feed.sources.add_account@1` 输入枚举也仅覆盖这组静态服务。因此，**第三方集成包声明自定义 `service_id` 时，尚不能直接接入 Feed 账号来源**；该限制记录为已知设计缺口，待连接器目录与 Feed 来源槽支持按已安装集成声明动态扩展后再打通。

### 3.4 AI 能力、Agent 角色、提示词

**怎么加**：AI 能力就是一个动作（`model:invoke` 权限，`scheduling: "concurrent"`，返回后 `await caller.beforeEffect()`）；模型调用只经 `horizontal/agent-host`。骨架见 `docs/platform/PROLOGUE-AI.md` §4、§7，提示词登记见 `docs/platform/PLUGIN-DEVELOPMENT.md`「调用模型：登记的指令」。

| 场景 | 现在 | 位置 |
| --- | --- | --- |
| 已有插件里再加一个 AI 动作 | 0 | 包内 `actions.ts`、`prompts.ts`；指令追加到包导出的 `X_INSTRUCTIONS`，目录条目已引用它 |
| 新的 Runtime 插件要调模型 | 0 | Manifest 声明 `model:invoke`（只要列表和能不能用的声明只读的 `model:read`），在动作处理器里用 `context.services.model`（W3-06 E，`packages/plugin-runtime/src/model-service.ts`，宿主端口 `apps/local-host/src/plugin-model-service.ts`，只对宿主自己运行的非沙箱插件）；没有目录条目的插件在 `PluginDefinition.instructions` 里声明指令，不新建宿主端口文件；Agent 轮次若材料附带已登记说明，在 `AgentTextMaterial.instruction_prompt_id` 申报（如 `coding.auto-skill-catalog`），由 `AgentHost.start()` 按调用插件命名空间解析用户覆盖与用量。第 44B 批删除旧 Alchemist 后构建期模型适配已清零 |
| 宿主自己的模型调用（不属于任何插件） | 2 | `apps/local-host/src/agent-definitions/system-prompts.ts`（定义）、`builtin-instructions.ts`（`BUILTIN_INSTRUCTIONS`、`SYSTEM_INSTRUCTION_SOURCES` 登记）；调用方是功能本身，不计 |
| 内置 Agent 的角色提示词与方法 | 0 | 插件定义的 `agent_prompts`、`agent_skills`、`methods`，插件运行时登记（PG-051）；平台自己的内联角色（插件创作台）在 `builtin-instructions.ts` 的 `BUILTIN_INLINE_AGENT_*` |
| Runtime 与已安装插件的 `methods` | 0 | Manifest `methods` 加 `PluginDefinition.methods` 的正文；插件启动时登记，停用、卸载时收回，升级后登记新版本的（决定 #18，W4-02，`apps/local-host/src/plugin-instructions.ts` 的 `registerPluginAgentDefinitions`，与指令同一处；用例 `tests/plugin-methods-runtime.test.ts`）。停用后声明按「未运行」留在设置里、方法不给别的 Agent，卸载才删（PG-051 Q1 b，`agent-declarations` 库）。目录已登记该主人时拒绝启动；沙箱执行的生成插件不登记 |
| 用户自定义角色 | 0 | 运行时数据（Characters），不改代码 |

模型服务负责真实调用；消费者独立模型选择与设置由 `model-configuration.ts` 按可信声明提供，Images 的有限生图端口由 `plugin-image-generation-service.ts` 对接 Connector 和 agent-host。第 44B 批删除旧 Alchemist 后全仓构建期模型适配已归零；随系统自带的技能包迁入 `packages/system-skills`（不再放 `plugins/content` 写 `system`）；决定 67（`#2301`）起安全门控提示词支持零 DDL `override_policy: "protected"`（`S-protected-prompt-override`，保存/重置/导入/同步一律拒绝覆盖并进 `WORDING_HISTORY`）。

**目标：0 / 0 / 2。** W3-06 E 已把模型做成 Runtime 插件服务（`services.model`，由 agent-host 支撑，带登记指令、concurrent 调度和 `beforeEffect`），不是新的 typed 宿主能力（2026-10-07「两套能力机制收敛」：typed 注册表只留作 Runtime 插件的宿主内服务通道，不许再加新项）。系统级调用保持 2：定义加登记是有意的显式登记，`tests/prompt-registration.test.ts` 已升级为覆盖 `apps/local-host/src`、`plugins/native/*/src`、`modules/*/src` 与 `horizontal/*/src` 的逐调用点 TS AST 门禁（覆盖低层入口与 `services.model.complete`），`scripts/gates/content-versions.mjs` 同步守住 `modules/*/prompts/*.md`、`horizontal/*/prompts/*.md` 与 `packages/system-skills/*/skills/*/SKILL*.md`。`methods` 随 W4-02 生效：Runtime 和已安装插件声明的方法由监督器和安装宿主在启动时登记、在停用、卸载、升级时收回，目标同内置插件（0 处宿主改动）。

### 3.5 动作与消费场景

**怎么加**：Manifest 声明 `actions`，在 `start()` 返回处理器（Runtime 插件）；构建期插件的处理器由包里的 `create<X>ActionHandlers` 生成，宿主文件只注入端口（如 `apps/local-host/src/artifact-actions.ts`，`definitions: ARTIFACT_ACTIONS`）。合同：`specs/action-architecture/spec.md` §3；写法：`skills/molis-plugin-dev/capabilities.md`；消费场景：`skills/molis-plugin-dev/host.md`「接到统一判断场景」。

**现在：0。** 权限集合由动作自己推出（例如 `TODO_ACTION_PERMISSIONS` 是 `TODO_ACTIONS.flatMap(...)`），页面、工作流、Agent、外部 MCP 从同一个目录发现（MCP 工具名 `molis_work_v1_action_<动作>__v<版本>`，`apps/mcp/src/action-tools.ts`），场景不再改宿主白名单。**目标：0，已达到。** 这个方向是其他方向的参照。

### 3.6 设置分区

**怎么加**：插件的设置页在 Manifest 的 `ui.views` 里声明 `slot: "settings"` 并给 `order`；宿主分类占 10–90，插件页跟在前一个宿主分类的分组里，其余在「插件」组（`apps/workbench/src/settings-sections.ts`、`plugin-settings-catalog.ts`）。当前项目设置见 `docs/platform/PROJECT-SETTINGS.md`。

| 场景 | 现在 | 文件 |
| --- | --- | --- |
| 插件自己的设置页 | 0 | Manifest；图标取 `settings` 视图的 `icon`，没写或宿主不认识这个图标名时为 `settings`（W5-06 第 2b 片，宿主不再有图标表） |
| 宿主自有的全局分区（以「记忆」为例） | 3 | `apps/workbench/src/platform-settings-registry.ts` 的一行（id、名称、图标、分组、顺序、地址参数与搬走的旧名）、`apps/workbench/src/settings-renderer.ts` 的 `PLATFORM_SETTINGS_PAGES` 里一个渲染函数（类型要求登记的每个页面都有，漏了编译不过），和分区自己的渲染文件；分区要读宿主数据的，再在 `apps/local-host/src/web-catalog-settings.ts` 的 `PLATFORM_SETTINGS_DATA` 给一个读取函数（可选，不需要宿主数据的页面没有这一项） |
| 同时有项目版 | 2 | 同一个登记文件里的项目页登记（`PLATFORM_PROJECT_SETTINGS_REGISTRY` 一行）与它的渲染 |

**目标：0 / 3，已达到（第 44C 批，X-2 同时结掉；原写的 2 处漏数了渲染函数表）。** 路由、导航、搜索、页面资源与文件名规则都由登记推出，没有另一份分区名单；`tests/plugin-global-settings.test.ts` 与 `tests/web-catalog-routes.test.ts` 核对。「角色」2026-10-22 并进宿主后也是登记里的一行。

### 3.7 底栏、侧栏、标题栏入口

**怎么加**：入口由 Manifest `ui.views` 的 `slot` 决定（`UI_VIEW_SLOTS`：`navigator`、`stage`、`settings`、`island`、`side`，`packages/contracts/src/platform/ui.ts`），写法见 `skills/molis-plugin-dev/ui.md`，布局规则见 `DESIGN.md` 和 `specs/craft-finish/spec.md`。

| 入口 | 现在 | 说明 |
| --- | --- | --- |
| 底栏插件切换器 | 0 | `navigator` 视图加目录条目的 `summary`（`pluginMarketCards()` 只收有 `summary` 且有 `navigator`/`island` 视图的条目）；没有分组的插件落在「更多」（`immersive-shell.ts` 注释：adding a Plugin never edits the shell） |
| 分组、默认固定 | 0 / 1 | 分组：`navigator`/`island` 视图的 `group`（`advance`、`make`、`personal`、`code`，见 `packages/contracts/src/platform/ui.ts` 的 `UI_VIEW_GROUPS`；原 `research` 随旧 Alchemist 删除移除），宿主只管组名与顺序；骨干与扩展入口：`navigator` 视图的 `rail`（`core` 列在第一个标题下、按视图 `order` 排；`extend` 是 Dock 菜单与切换器头部的入口，不进工具列表）；扩展入口经 `extendPluginIds()`（`plugin-catalog.ts`）读，只采信项目选择的内置插件（W5-02 PR-D，PG-074）；默认固定：同一个视图的 `pinned_default: true` 仍在合同里，但顶部栏按逐屏打磨方案 C 不再有留用插件，工作台不再读它（2026-11-18，留给壳层批清理） |
| 设置页的数据 | 0（以前 `web-catalog.ts` 里 Shelf、Coding 各有一条分支） | `settings` 视图的 `settings_data: { action }`：本 Manifest 自己的、只读、面向用户（audience `user`）、只有一个版本的查询（SDK 检查）。宿主只有一条路：调这个动作，加上固定的平台上下文（`SettingsPageContext`：项目、打开设置的那个项目），一起交给贡献的 `render`（`SettingsPageModel`）；Agent 运行时列表另用 `settings_runtimes: true` 明确请求，不声明则不查询并给空集合，查询失败仍报错。目前只对内置设置贡献兑现，已安装 Runtime 插件的动态接线仍待补（W5-02 PR-D，PG-072） |
| 舞台的数据 | 0（Schedule 已改；Feed、Inbox 在 `plugin-stage-fragment-http.ts`、`stage-renderers.ts` 里仍按名字，T-133 第 2 片收） | 打开舞台的视图的 `stage_data: { action }`，规则同 `settings_data`（SDK 检查，还要求写在打开舞台的那个视图上）。宿主按这个人、只带该动作自己的权限调用，结果是 `StagePageModel.data`；整页和 `GET /api/stage/<project_plugin_id>` 原地重画走同一条路（`apps/local-host/src/project-stage-data.ts`、`stage-renderers.ts` 的 `declaredStageFragment`）。只对内置目录兑现（T-133，PG-060） |
| 对象的关联原文 | 0（新加，第 27 批 BL-911） | `ui.subject_context: [{ subject_kind: "goal", action }]`，规则同 `stage_data`，每种对象一条。宿主在本人页面上以这个人、只带该动作自己的权限按当前对象读（输入恰好是 `{ goal_id }`，回 `{ source_context }` 或 `null`，每个插件至多 12,000 个 UTF-16 单元），「推进这个 Goal」把它当不可信数据附进提示（`apps/local-host/src/subject-context-http.ts`，SDK `subjectContextProblems`）。今天只有 `goal` 一种对象、只经有舞台的运行中实例读，沙箱包写不进这项声明（BL-subject-context-sandbox） |
| 新建入口、项目首页起点 | 0（W5-06 余项第 1 片以前是 3：`goal-inputs-html.ts`、`apps/workbench/src/scripts/client/placement.ts` 与旧首页的客户端脚本（第 15 批随旧首页删去）里各有一张手写的表，已删；服务端按 `creatableKinds`、`homeStarts` 把声明写进页面，客户端只读页面上的值） | 同一个视图的 `creates`（指向本 Manifest 里能新建的工作流内容站，默认标题为「未命名」加 `title`）与 `start`（`title`、`hint`，可选 `icon`），工作台经 `creatableKinds`、`homeStarts`（`plugin-catalog.ts`）读 |
| 侧栏标签 | 0 | `side` 视图，贡献的目标槽是 `workbench.side`；插件启用才出现 |

**工作台地址只有一个写法**（第 32 批）：服务端、插件和页面都用 `objectLink`／`objectLinkAt`／`objectLinkTemplate`（合同 `platform/object-link`，SDK 转出）写 `?openPlugin=…&openItem=…`，不手拼；只知道对象引用（类型与 id）时写成 `?openObject=<类型>&openItem=<id>`，工作台经系统动作 `objects.open@1`（`system.mainline`）向对象主人的读取器问它开在哪里，调用方读不到的对象不给位置。`tests/object-link.test.ts` 拦手拼的地址。

**打开插件时落在哪里由声明决定**（W2'-2）：`?openPlugin=`、搜索命中的 `open.surface`、助理通知与放置卡片的 `open`、页面里各处的「打开某插件」都只说是哪个插件（和可选的条目 id），不说位置。工作台在一处（`apps/workbench/src/plugin-catalog.ts` 的 `sideOpenedPlugins`，按本项目运行时目录算出的结果由 `sidePlaces` 写进页面的插件目录数据，页面一侧只读这份数据）按声明决定：有工作区界面（Manifest 声明了 `navigator` 或 `stage` 视图，或内置插件的界面登记有 `workbench.main`、`workbench.directory`；内置插件两者一致，运行时装上的插件只看 Manifest）的在工作区打开，和以前一样，即使它也有 `side` 视图；只有 `side` 视图的打开它的侧栏格，条目 id 原样交给那个视图（`molis-work:select-item`），工作台不解释。所以加一个只住在侧栏的插件不用改任何打开它的地方，存着的链接与 `open` 也不用迁移。第 17 批（风险插件）加一条：有工作区界面的插件，可以让一个 `side` 视图写 `opens_items: true`（一个插件至多一个，别的槽写了 SDK 拒绝），这时**带具体条目**的打开（`openItem`、带 `openItem` 的 `?openPlugin=` 链接）先落在这个侧栏视图里，推导在 `sideOpenedItemPlugins`（同一文件）；不带条目的打开照旧进工作区，人明确选的 `openBeside` 照旧分栏；这个插件自己的帧（舞台或侧栏）发来的打开不改道，所以侧栏里的「展开成整页」直接进工作区——发起方插件由 `apps/workbench/src/browser/plugin-frame/parent.ts` 按帧的身份给，不读页面传来的字。
| 标题栏 | 插件没有入口 | 标题栏的状态项（后台任务、插件通知铃铛）是宿主的。插件通过 `background_job` 声明（后台任务）或到期提醒、插件事件间接出现，不是自己的槽。新增一种宿主状态项要改 4–7 个文件：`immersive-shell.ts`、一个客户端脚本（如 `apps/workbench/src/scripts/client/attention.ts`）、`apps/workbench/src/scripts/client/initialization.ts`、`styles/immersive-navigation.ts`；进入流程页也要显示时再加 `arrival/shell.ts`、`arrival/chooser.ts`、`styles/arrival.ts` |

**目标：0 / 0 / 0 / 2。** 分组、常驻、默认固定作为 Manifest 或目录的放置提示（W5-02 已把「shell placement hints」列入范围）；标题栏状态项做成声明加一个渲染入口。标题栏这一项无切片。

### 3.8 搜索来源

**怎么加**：每种对象一个读取器（`defineSubjectContextAction`），再声明一个搜索来源（`defineSearchEntriesAction`）；宿主从动作目录读 `search_source`，插件不写索引（`skills/molis-plugin-dev/search.md`，`docs/platform/PLUGIN-DEVELOPMENT.md`「系统搜索」）。

**现在：0。** 索引和发现都是声明驱动；命中后怎么打开也是：目录条目的 `workbench.searchRow`（条目本来就要写，不另计），或在打开舞台的 Manifest 视图上声明 `accepts_objects: true`（按标签打开对象；W5-06 余项以前要把插件加进 `global-search.ts` 的 `SEARCH_ITEM_TAB_SURFACES`，现在那里只保留平台自己的成果，Sessions 入口已由 SC-4 移除；名单由宿主写进页面的插件目录（`<script type="application/json" data-plugin-directory>`，取自 Runtime 里运行中安装的 Manifest）下发，客户端启动时读一次，内置与运行时装的插件同一份；W5-06 余项第 2 片）。另有一个已知缺口 BL-040：生成插件不能声明搜索来源。

### 3.9 记忆作用域

**怎么加**：此前没有写。作用域目前是 `"personal" | "project" | "character"`（`packages/contracts/src/services/memory.ts`）。现行做法是按「现在」列出的文件逐个加分支：合同里加作用域值、校验 schema 的 `enum` 和文案；`horizontal/memory/src/service.ts` 里加所有者解析、写入门和召回过滤；`prefs.ts` 里加默认开关；`memory-host.ts` 里映射到 Prologue；`prologue-action-gateway.ts` 里让 `remember` 工具认识它；设置页和助理界面里加显示。相关说明：`horizontal/memory/README.md`、`specs/archive/memory-system/spec.md`。

**现在：10。** 作用域名在这些文件里分支：`packages/contracts/src/services/memory.ts`、`packages/contracts/src/services/agent-host.ts`、`packages/contracts/src/services/assistant.ts`（后两个各自重写了一遍字面量联合）、`horizontal/memory/src/service.ts`、`horizontal/memory/src/prefs.ts`、`horizontal/agent-host/src/adapters/prologue-action-gateway.ts`（`remember` 工具解析）、`apps/local-host/src/memory/memory-host.ts`（映射到 Prologue 的 `user | project | character`）、`apps/local-host/src/assistant/assistant-service.ts`、`apps/workbench/src/settings-memory.ts`、`apps/workbench/src/scripts/client/assistant-island.ts`。此外记忆正文和作用域隔离在 Prologue Memory（`horizontal/memory/README.md`），加新作用域前要先确认 Prologue 那边支持。

**目标：3。** 作用域在合同里声明一次（id、所有者解析、默认开关、显示名、可见受众），其余按声明读取；Prologue 那边是否支持另算。2026-10-07 已定记忆归「平台产品服务」、代码不搬，W4-08 只改文档与边界规则，所以这一项没有现成切片，建议在 W4-08 的边界规则里一并登记作用域表。

### 3.10 新 Module

**怎么加**：先写包 README 的「开发要求」，再写代码（`docs/system/DEVELOPMENT-REQUIREMENTS.md`；`docs/system/PACKAGE-BOUNDARIES.md` §4）；归属见 `docs/modules/README.md`。

**现在：6（项目库里有表时 7）。** 以 `modules/characters` 为样本：`scripts/workspace-packages.mjs`、`package.json`、`apps/local-host/package.json`（3）；`packages/contracts/src/modules/<id>.ts` 和 `packages/contracts/package.json` 的 `exports`（2）；宿主装配一处，如 `apps/local-host/src/characters-host.ts`（1）；表建在项目库时再加 `apps/local-host/src/project-database-schema.ts`（它在 `PROJECT_DATABASE_BASELINE` 里逐个引入各 owner 的建库 SQL；开发前阶段版本号固定 v1、改表直接原地更新基线且不写 `upgrades`，1.0 对外发布后再按升级链升版本）。

**目标：4。** 包登记 1（依赖清单生成），合同 2，宿主装配 1。表在项目库的 Module，登记也由 owner 声明（X-5）。

### 3.11 新横向服务

**怎么加**：同 3.10，边界见 `docs/horizontal/README.md`。以 `horizontal/search`、`horizontal/placement` 为样本：包登记 3，合同 2（`packages/contracts/src/services/<id>.ts` 及其 `exports`），宿主动作文件 1（`apps/local-host/src/search-actions.ts`、`placement-actions.ts`）。**现在：6，目标：4**，原因与 3.10 相同。

### 3.12 新 Agent Runtime

「Agent Runtime」有两种，改动处差别很大（Agent Host 里的 `claude` 命令行适配器已于 2026-10 删除，不再是一种）：

| 种类 | 现在 | 位置 | 目标 |
| --- | --- | --- | --- |
| Agent Host 里自写适配器 | 3 | `horizontal/agent-host/src/adapters/<名>.ts`（实现 `AgentRuntimeAdapter`，`packages/contracts/src/services/agent-host.ts`）、`horizontal/agent-host/src/index.ts` 导出、`agent-host-composition.ts` 注册 | 3 |
| 外部 Runtime（Codex、Claude Code、OpenCode 这类，经 MCP 和 Skill 接入 Molis Work） | 接入 2；接入加角色导入 3–6 | 以 `pi-agent` 为例（2）：`packages/contracts/src/platform/external-tools.ts`（登记表一行：id、显示名、命令名、恢复参数、配置根目录，三份名单由它派生）、`apps/local-host/src/installer/runtime-config-adapters.ts`；`grok-build` 还有 Characters 的扫描（`apps/local-host/src/character-import-runtimes.ts`，3 个文件），`opencode` 再加 Characters 的原生执行（`apps/local-host/src/character-native-execution.ts`）和 Shelf（`modules/shelf/src/runtimes.ts`、`modules/shelf/src/surface/local-tools.ts`）（6 个文件，分布在 4 个包） | 2 |

外部 Runtime 的描述表就是外部工具登记表（BL-955）：id、可执行名、恢复参数、导入根、显示名都在一行里，各处读它；`runtime-config-adapters.ts` 的配置与 Skill 路径是行为，留在宿主，Shelf 的引擎名单是另一套键，留作 BL-955 的余项。`horizontal/agent-host/README.md` 没有写怎么加适配器，这一节补上。

### 3.13 界面插槽

**怎么加**：先区分两层：Manifest 的视图槽 `UI_VIEW_SLOTS`（`packages/contracts/src/platform/ui.ts`）和工作台 HTML 槽 `WORKBENCH_UI_SLOTS`（`apps/workbench/src/document-shell.ts`：`directory`、`main`、`overlay`、`settings`、`side`）。契约见 `skills/molis-plugin-dev/ui.md`、`docs/platform/UI-PLATFORM.md`。

**现在：5。** 以最近加的 `side` 槽为样本：`packages/contracts/src/platform/ui.ts`、`apps/workbench/src/document-shell.ts`、`apps/workbench/src/plugin-catalog.ts`（`sideEntries`）、`apps/workbench/src/side-view-document.ts`（把贡献渲成独立文档）、`apps/workbench/src/shell-page-renderer.ts`（`sideTabs`）。**目标：2**，槽的定义合并成一张表（视图槽与 HTML 槽同表，放在合同里），外壳里放这块区域的渲染一处。无切片。

### 3.14 界面语言

**现行（2026-11-11 第 16 批 #2031 切换后）：** 文字主人各自拥有语言文件 `locales/<语言>.json`。插件在 Manifest 的 `ui.locales` 声明；平台主人（工作台 `apps/workbench/resources/locales/`、im-ui `packages/im-ui/resources/locales/`）在 `packages/design-system/resources/registry.json` 的 `locale` 行登记。加一种语言：该主人加一份语言文件（插件再加 `ui.locales.available` 一个词）；平台主人还要按 [A 段设计稿 §1.4](../../specs/font-and-skin-system/a-section-contract.md#14-日常改动各动几处) 的登记、测试名单、`files` 清单一起改。`WEB_LOCALES` 与 `ActionLocale` 已由语言描述驱动（`ActionLocale = UiLanguageTag`；`WEB_LOCALES` 从 `WORKBENCH_LANGUAGES` 聚合，见 `apps/workbench/src/i18n.ts:11-12`），旧的按主人聚合的 `*_EN` 词典（含已删除的工作台旧聚合词典 28 个文件）已删除，不再按 `locale === "en"` 分支取词。加语言仍要跑 `pnpm health:check`（`scripts/gates/translations.mjs`）和 `tests/workbench-language.e2e.test.ts`。

**以下「怎么加」「现在」「第 14 批之后」三段是第 16 批切换前的历史记录**，保留作迁移史料，不再作现行做法。

**怎么加**：此前没有写。中文原文是 key，英文是词典（`apps/workbench/src/i18n.ts`）。现行做法：在 `i18n.ts` 里加语言值，并让 `isWebLocale`、`htmlLang`、`dateTimeLocale`、`listJoin` 认识它；在 `renderLocaleSwitch` 和设置页的语言开关里加一项；客户端 `L` 本身只查 `MOLIS_WORK_MESSAGES[key] ?? key`；`apps/workbench/src/i18n.ts` 的 `clientI18nScript` 注入的几张表（`catalogJson` 写 `MOLIS_WORK_MESSAGES`，`pluginWordsJson` 写 `MOLIS_WORK_PLUGIN_WORDS`，`pluginTabTitles` 写 `MOLIS_WORK_PLUGIN_TITLES`）里按 `locale === "en"` 取英文词典、`pluginTabTitles(currentLocale() === "en")` 也是，要一并改；给「现在」列出的 53 份词典各补一份同形的目标语言词典并在汇总处接入；跑 `tests/i18n.test.ts`。

**现在**：按上面那一节的口径计。第 16 批以前的「15 个代码文件 + 53 份词典」（中文作键、`*_EN` 词典与汇总表）已随第 16 批删除，旧文件从 Git 历史取。

**用户 2026-10-08 的决定（#16，`specs/archive/repository-anti-corruption/spec.md` §1「界面翻译」，PR #312；用户没有选推荐的「中文作键」）：全部换成稳定键。** 约 164 个源文件改用稳定键（spec 该行给的数字），词典按所有者分，CI 查缺失、无用与冲突；第 5 波的「翻译按主人分」改成「稳定键」，并先做一个插件样板（W5-03）。换完以后键不再是中文原文，所以中文也要有自己的词典，加语言的做法随之变成：语言清单加一项，每个词典所有者各交一份该语言的词典；上面「怎么加」里 `catalogJson`、`pluginWordsJson`、`pluginTabTitles` 和服务端 `L` 里按 `"en"` 取英文词典的判断因此要改成按词典查。「怎么加」和「现在」写的是换成稳定键之前的做法和数字。

**目标：1 + 每个词典所有者各交一份。** 语言清单声明一处，词典按所有者注册、键是稳定键（W5-03 把插件词典从 `en.ts` 的 import 里拆出，W1-08 加缺失检查）。翻译内容是内容工作，不计改动处。加语言的清单项（字面量联合和开关）W5-03 不一定覆盖，要在那一片里明确。

**第 14 批（字体皮肤语言 A 段）之后：** 每个主人一张词表的新路已有（[文字与外观](../../skills/molis-plugin-dev/text-and-appearance.md)），但还没接到页面的语言选择上，今天只在 `molis-work plugin dev` 跑的插件和组件板上用。走新路的插件加一种语言是 2 处：一个 `locales/<语言>.json`，Manifest 的 `ui.locales.available` 加一个词；平台主人（今天只有工作台，`apps/workbench/resources/locales/`）今天至少 3 处：语言目录里一个文件、`apps/workbench/src/i18n.ts` 的 `WEB_LOCALES`、`tests/ui-resources.test.ts` 钉住的语言名单；加一个平台主人另有几处，都见 [A 段设计稿](../../specs/font-and-skin-system/a-section-contract.md#14-日常改动各动几处)第 1.4 节。页面能选哪种语言仍由 `WEB_LOCALES` 和上面「现在」点名的位置决定，工作台、宿主和内置插件也还在旧词典上，所以上面的数字不变；第 16 批已完成切换（见本节开头「现行」），不再以这三段为现行做法。

### 3.15 操作系统平台

**怎么加**：此前没有写，`docs/platform/DESKTOP.md` 只有 macOS。现行做法是逐个能力补第二个平台的实现，不是一处开关：常驻服务换成该系统的服务管理；沙箱换成该系统的隔离机制；素材原生组件换成该系统的实现；桌面外壳补该系统的 Tauri 适配器和打包脚本。已有非 macOS 分支的能力不用动。

**现在：20 个 macOS 专用文件，没有一个接口有第二个平台的实现。**

| 能力 | 文件 | 平台情况 |
| --- | --- | --- |
| 常驻服务 | `apps/local-host/src/installer/web-service-platform.ts`、`web-service-detection.ts`、`web-service-process.ts`、`scripts/start.mjs`（4） | 全靠 `launchctl`；非 darwin 时 `detectWebService` 返回 `unsupported`（「当前系统尚未提供 Molis Work 常驻服务集成」） |
| 生成插件的沙箱 | `packages/plugin-sandbox/src/runner.ts`、`seatbelt.ts`、`apps/local-host/src/plugin-builder/build-checks.ts`（3） | `runner.ts` 非 darwin 直接抛 `sandbox.unsupported_platform`（失败即关闭），构建检查直接调 `/usr/bin/sandbox-exec` |
| 素材原生组件 | `apps/local-host/src/material-native.ts`、`apps/local-host/native/materials/build.mjs`（2；Swift 源码 `MolisMaterial.swift` 另算） | 非 darwin 报 `native_unavailable` |
| 桌面外壳 | `apps/desktop/adapters/tauri/src/` 的 5 个 `*_macos.rs`；`apps/desktop/tooling/` 的 4 个 `*-macos-*.sh`；`apps/desktop/src-tauri/Cargo.toml`、`tauri.conf.json`（11） | 只有 macOS |

已经带非 macOS 分支、不计入的：密钥库（`packages/storage/src/adapters/file-secret-store.ts` 非 darwin 用安装密钥文件加 AES-GCM）、目录选择器（`directory-picker.ts` 有 darwin、linux、win32 三分支）、浏览器定位（`browser/locate.ts`）、终端 helper 的执行位修正（`horizontal/runtime-host/src/adapters/terminal-pty.ts` 只在 darwin 上做）、侧栏浏览器的快捷键映射（`browser/surface-driver.ts`）。

**目标：4 个适配器。** 常驻服务、沙箱、素材原生组件、桌面外壳各一个按平台选择的适配器；新平台 = 每个接口加一个适配器，其余文件不动。属 C 端计划（W1-21：跨平台桌面、没有 `sandbox-exec` 的沙箱），本阶段不实现。

## 4. 扩展性演练

做法：从 `specs/risk-plugin/spec.md`、`specs/coding-quality-assurance/spec.md`、`PRODUCT.md`、`specs/BACKLOG.md` 和还没实现的目标包（团队与权限、自动化、可观测性）里选六个有代表性的下一步功能，在当前代码上数要改哪些位置，再对照目标。这是纸面推演：F1 到 F3 的各项由第 3 节已核实的位置相加；F4 到 F6 是平台级功能，没有设计稿，按现有代码里已经点名这些假设的文件推出上限，标为「推演」。「交换与同步」没有入选：`docs/platform/STORAGE-AND-EXCHANGE.md` §3 写明它默认按 Team Project 使用独立数据密钥，要等 F4 的身份模型定下来才有意义。

### 4.1 结果

| # | 功能 | 现在 | 目标 | 补扩展点后再推演 | 补什么 |
| --- | --- | --- | --- | --- | --- |
| F1 | 风险记录插件 | 已落地（`plugins/native/risk`，经 Plugin Runtime 装配，包外源码手改 0 处，另需 SSOT 文档一行；2026-10-08 历史推演 12/13） | 1，另需 SSOT 文档一行 | 已达成（0 处包外源码手改） | W3-06、W4-03、W5-02、W5-06 加 X-1 已落地 |
| F2 | Coding 质量保证 | 0（库与运行接入） | 0 | 0 | Coding 自有数据库与 Runtime 登记已接入 |
| F3 | 新的外部服务（自带 OAuth） | 11（原实测基线；父采用后待核） | 1（目标） | 1（目标，未实测） | W5-11 |
| F4 | 团队与权限（成员、角色、访问决定） | 约 52（推演） | 10 | 10 | X-1、X-2、X-5、X-7、W4-11 |
| F5 | 自动化规则（事件触发动作） | 约 21（推演），另需 SSOT 文档一行 | 6，另需 SSOT 文档一行 | 6，另需 SSOT 文档一行 | X-1、X-6 加 4 项已有切片 |
| F6 | 调用诊断（按调用编号追查、导出诊断包） | 约 13（推演） | 3 | 3 | W3-01、W3-02（W5-13 在宿主里已铺好） |

### 4.2 逐个推演

**F1 风险记录插件**（`specs/risk-plugin/spec.md`：记风险、关联 Goal 与会话、动作进共同目录、只走 Plugin Runtime、插件只提供内容）。

- 现行（已于第 17 批落地，`plugins/native/risk`）：完全经 Plugin Runtime 装配（`databases.project` 声明项目表、`src/registration.ts` 声明登记与生成脚本接管包依赖），包外源码手改 **0 处**（`pluginOutsideMentions = 0`，另需 SSOT 文档一行）。关联 Goal、会话、消息、成果走公开对象引用，不 import 其他插件；到期复查提醒用 Schedule 任务，搜索用 `defineSearchEntriesAction`，均在包内完成。Goals 亦已随第 44B 批迁入 Plugin Runtime（不再是构建期例外），在 Goal 事件里以「顾虑」引用风险属产品集成而非平台扩展点成本。`services.model` 已作为 Runtime 插件服务就位，不再需要额外宿主端口文件。
- 历史推演记录（2026-10-08 基线）：当时需改包外 12 处（带 AI 建议为 13 处，登记 8 + 名单 4），经 W3-06、W4-03、W5-02、W5-06 加 X-1 后降为现行 0 处包外源码手改（原推演目标 1 处 + SSOT 文档一行）。

**F2 Coding 质量保证**（`specs/coding-quality-assurance/spec.md`：自检、交叉评审、对抗评审，设置放在 Coding，结论写回关联 Goal 的事件）。

- 现行库与运行接入成本为包外 0 处。Coding 的表与版本由自己的 `databases.project` 声明，项目监督器按 Coding 的 `registration.project_runtime` 装配。宿主的项目库基线只管宿主和 Module 的表，旧的 `codingPorts` 装配已撤。设置贡献、给 Goals 的公开动作消费声明与角色指令按原需求在 Coding 包内处理。[库声明](../../plugins/native/coding/src/database.ts) · [Runtime 登记](../../plugins/native/coding/src/registration.ts)

**F3 新的外部服务（自带 OAuth，GitHub、Gmail 形）**（来源：BL-060、BL-061）。

- 原实测基线：11（3.3）。token 型原值仍为 1；OAuth 声明化后的限定样本按包外文件口径核定，当前未实测。
- 补什么：集成包声明，平台执行通用 OAuth；包外来源表、包登记、同步提供方按 §3.3 的两类样本分别核定。**再推演目标：1；尚未实测。** 不把包内 Manifest 与包外文件混计。

**F4 团队与权限**（`docs/modules/identity-team-access.md` 目标；BL-071；第一步：项目有多个成员、成员有角色、调用动作前做访问决定）。

- 现在（推演，约 52）：
  - 新 Module 6，表建在项目库再加 1：7；
  - 单人身份常量 `LOCAL_PERSON_ACTOR_ID`（`packages/contracts/src/platform/local-person.ts`）被 33 个非测试源码文件点名（`git grep -l LOCAL_PERSON_ACTOR_ID -- . ':!tests' ':!docs' ':!specs' ':!skills' ':!*.md' ':!*.html'`：`apps/local-host` 25、`apps/mcp` 1、`packages/contracts` 1、`plugins/native` 6），要逐个复核：33；
  - 访问决定的落点：`packages/kernel/src/action-service.ts`、`apps/local-host/src/local-owner-permissions.ts`、`apps/local-host/src/mcp-action-grants.ts`：3；
  - 成员设置页，按 3.6 的宿主自有分区：9。
- 超过目标：身份常量的 33 处和设置分区的 9 处。
- 补什么：X-7「入口调用者解析集中」——Web 入口与宿主各处（`apps/local-host` 的 25 个文件）和 `apps/mcp` 的一个文件直接写死 `LOCAL_PERSON_ACTOR_ID`，用来构造调用上下文，或像 `ArtifactsModule` 的 `homeOwner` 那样指定个人范围成果的主人（CLI 不用这个常量，身份从命令输入的 `actor_id` 读），改成入口只调一个解析函数，其余文件不再点名；X-1 包登记生成（新 Module 6 变 4）；X-2 设置分区登记表（9 变 2）；X-5；W4-11。**再推演：10** = 新 Module 4 + 入口解析 1 + 访问决定 3 + 目录库或项目库表 1 + 设置分区 2 − 1（访问决定与入口解析共用 `local-owner-permissions.ts`）。该功能还会碰到 `server/` 与 `apps/server`（`server/README.md`：公共身份、设备、项目访问与事件传输，另有 `/im` 群聊）。右栏「讨论」页签与 IM 代码按 2026-10-08 决定 #4 是在用、继续迭代的产品功能，不是实验；`apps/server` 独立启动器的去留另定。这几处不在上面的计数里。

**F5 自动化规则**（`docs/modules/automation.md`：Trigger、Rule、Run；Automation 是动作的触发来源，不是另一套执行系统）。

- 现在（推演，约 21，另需 SSOT 文档一行）：
  - 新 Module 7（含表）；
  - 一个「自动化」插件：12（另需 SSOT 文档一行）；
  - 触发源：现有可订阅的事件总线面向经 Plugin Runtime 启动的插件（`skills/molis-plugin-dev/host.md`「接到插件事件总线」）；Goals、Feed 等内置插件已全部迁入 Plugin Runtime（不再是构建期插件），可经插件事件总线发布事件；若规则引擎还需订阅平台 Module 写进项目库 `LocalSqliteJournal` 的领域事件，则需给规则引擎一个读领域事件的端口，宿主装配和合同各一处：2。
- 执行规则里的动作：沿用现有受众（`ActionAudience`，`packages/contracts/src/platform/actions.ts`，目前是 `user | agent | workflow | mcp | plugin`），不新增受众（新增要改这个联合并复核所有按受众分支的位置）；无人在场执行的授权语义要在设计稿里单独定。
- 补什么：X-6「领域事件订阅口」（读项目库事件流、按声明订阅）；插件部分靠 3.1 的四片加 X-1；Module 部分靠 3.10 的目标。**再推演：6，另需 SSOT 文档一行** = Module 4 + 插件 1 + 订阅口 1。

**F6 调用诊断**（合同包里的 `platform/observability` 占位子路径已在 W2-01 删除；[`docs/platform/CONTRACTS-AND-OPERATIONS.md`](../platform/CONTRACTS-AND-OPERATIONS.md) 写明独立的观测包还是计划、尚未创建；路线 W3-01 的调用编号）。

- 现在（推演，约 13）：内核给每次调用编号（`packages/kernel/src/action-settlement.ts` 的 `bindCall`、`packages/contracts/src/platform/actions.ts` 的 `call_id`）2；六类入口各自带出编号：Web（`apps/local-host/src/web-server.ts`）、MCP（`apps/local-host/src/mcp-request-lifetime.ts`）、助理（`apps/local-host/src/assistant/assistant-authority.ts`）、Agent 工具（`apps/local-host/src/agent-host-composition.ts`）、CLI（`apps/local-host/src/cli-project.ts`）、调度（`apps/local-host/src/web-project-schedulers.ts`）6；调用记录 `apps/local-host/src/action-call-log.ts` 1；诊断界面：调用记录 `apps/local-host/src/web-capabilities.ts`、`apps/workbench/src/settings-capability-library.ts`，「设置 › 诊断」按编号查找 `apps/local-host/src/web-call-diagnostics.ts`、`apps/workbench/src/settings-call-diagnostics.ts` 4。`apps/local-host/src` 里已经没有 `console.*` 调用，日志统一走 `hostLog`（`apps/local-host/src/host-log.ts`，W5-13）。
- 补什么：W3-01（编号贯通）、W3-02（一个错误模型）；W5-13（结构化日志）在宿主里已铺好，见上一条。这些是一次性铺设，不是每个功能都付的成本。界面形态按用户 2026-10-08 的决定 #5（`specs/archive/repository-anti-corruption/spec.md` §1「调用编号是否上界面」，PR #312）：错误详情里显示可复制的短编号，「设置 › 诊断」按编号列出最近的调用。**再推演：3**（面板、导出路由、登记一项）。

### 4.3 补充的扩展点（不在 §10 的 87 片内，待用户并入路线时定）

| 编号 | 扩展点 | 解决什么 | 对应推演 |
| --- | --- | --- | --- |
| X-1 | 应用的 `package.json` 依赖和根包依赖由 `scripts/workspace-packages.mjs` 生成并带一致性检查；新建包只登记一处。路线图普查（`roadmap-2026-10-07.md` 第 607 行）已列入声明式注册要生成的东西，W5-02 的切片描述没有写，需要补进去 | 内置插件的包登记从 4 处降到 1 处，Module、服务从 3 处降到 1 处 | F1、F4、F5、3.1、3.10、3.11 |
| X-2 | 宿主自有设置分区登记表：已做（第 44C 批，`platform-settings-registry.ts`） | 3.6 的 9 处降到 3 处 | F4 |
| X-3 | 记忆作用域登记（并入 W4-08 的边界规则） | 3.9 的 10 处降到 3 处 | — |
| X-4 | 外部 Runtime 描述表 | 3.12 的 6–15 处已降到 2–6 处（BL-955，余项是 Shelf） | — |
| X-5 | 项目库基线由各 owner 包声明的 SQL 汇总，版本由声明推出 | `project-database-schema.ts` 不再逐个 import；Module 和插件加表不碰宿主 | F2、F4 |
| X-6 | 插件按 Manifest 声明订阅、发布者不是运行中插件的事件（10-22 ① 定）。两种来源：宿主事件（宿主自己发，定向投给一个安装，或广播给持有类型表登记权限的安装；`host.review.settled@1`（定向）与 `host.workspace.changed@1`（广播，`workspace:read`）已做，S-54）；领域事件（构建期插件与 Module 写进项目库事件流的事件，按声明订阅，未做，沿用宿主事件的声明与接收写法） | 构建期插件发的事件也能触发规则；宿主不再为某个插件手写结算回调（PG-044） | F5 |
| X-7 | 入口调用者解析集中：Web、MCP 入口和宿主各处不再直接写 `LOCAL_PERSON_ACTOR_ID`，入口只调一个解析函数（与 W2-07「5 个 MCP 连接工具的身份取自可信会话」同方向，但只覆盖 MCP 的一部分） | F4 的身份常量 33 处降到 1 处 | F4 |

这些都只是建议：X-1 是把路线图普查里已有的一条写进 W5-02，X-2 到 X-7 是新增的，都要用户同意并入路线。没有写进路线之前，上面带 X 的「目标」不算承诺。

## 5. 数字怎么保持往下走

- W1-05 的门禁要「按插件统计包外点名次数并只许减少」，口径就是第 1 节的第一条命令，可以直接放进去。
- 每个方向的「现在」是基线快照，不是门禁。迁移或登记表落地时，在同一个 PR 里更新这里对应行的「现在」，目标不变。
- 第 4 节的推演在 W6-04 重量一次（路线图 W6-04：重新量 §3 的所有指标）。F1 可以直接用 W4-01 的探针插件夹具核对「再推演：1」。

## 6. 待改的 Skill 与手册（不在本切片内改）

本切片不改 `skills/`（W1-12 的回放工具验证每次 Skill 修改）。核对当前代码后，下列是真实存在的偏差，留给 W6-03 或单独一次 Skill 改动：

1. `skills/molis-plugin-dev/host.md`「必改」第 1–11 步缺少：根 `package.json`、设计系统的三处名单（`MW_PLUGINS`、`PLUGIN_ICON`、`PLUGIN_NAMES`；PG-075 已删，不再是必改项）。（W5-02 PR-1a 已改：第 4 步改为在包里写 `registration` 再生成 `builtin-plugins.ts`，`AGENTS.md` 对应一句同改，原来「两句并存」的偏差不在了。）
2. `host.md`「数据落哪」写本机数据放 `{home}/<id>/<id>.db`，当前库由可信 Host 条目的 `database` 声明、插件经 `services.database` 访问；Home/项目都复用同一服务，作者不能从 Manifest/参数选库（见 3.1）。
3. `skills/molis-plugin-dev/SKILL.md`「选 kind 和家族」：Shelf 的 Manifest 是 `native` 但 `start()` 返回 `app` 贡献，Coding 一族是 `app`（Characters 原来也是，CHR-1 后不再是插件）；新内置插件写哪个 kind 没有明说，而授权有两层，要分开写清：
   - **调用者的权限**：Plugin Runtime 登记的提供方（带 `plugin_install_id`），不论内置与否、`kind` 是什么，都只按运行中安装的 `grants`（`local-web-actions.ts` 的 `localWebActionContext` 要求它覆盖动作的全部权限；插件路由声明的权限只对照路由背后那份安装的授权，派发时现读，`plugin-route-operations.ts`）。`apps/local-host/src/local-owner-permissions.ts` 的本机所有者内置权限只对宿主自己登记、背后没有安装的提供方起作用，按提供方给（`localOwnerPermissionsOver`，PG-007 阶段 4，#1241）：目录里 `manifest.kind === "native"`、不带 `runtime` 的条目持有 Manifest 里动作声明的权限；首页、连接器、插件同意与安装、信息助手、判断规则、项目工作区、Characters、助理规则、搜索、项目资料、放置、记忆、成果库各持有自己的权限常量或动作声明的；宿主提供方 `platform` 持有每个动作自己要的；外部 MCP 的提供方只持有 `mcp:external`；没写进 `ownerProviders` 的宿主提供方一项都不持有。2026-10-18 改：宿主自有的 native 插件迁到 Plugin Runtime 后，按目录拼的这一部分也删掉，所有者的权限逐个插件按安装授权给（`specs/archive/repository-anti-corruption/privileges.md` PG-007）。
   - **动作可不可用**与 kind 无关：每个经 Plugin Runtime 安装的提供方，都要求安装的 `grants` 覆盖该动作的全部 `permissions`，否则报 `actions.plugin_permission`（`packages/plugin-runtime/src/action-provider.ts`；发现时由 `packages/kernel/src/action-metadata.ts` 调注册表的 `availability`，实际调用时由 `packages/kernel/src/capability-registry.ts` 的 `requireCapability` 再查）。授予什么按插件是不是随宿主发布的分。不是 `host` 信任的条目：监督器安装时只授予 Manifest 里 `required: true` 的权限，除非条目传 `grants`（`packages/plugin-runtime/src/supervisor.ts` 的 `#activate`、`install-rules.ts` 的 `defaultGrants`），所以这类插件的动作用到的权限要标 `required: true`，或由安装的人确认授权。`host` 信任的条目（监督器条目给 `trust: HOST_BUILD_TRUST` 的内置插件）：全新安装时拿到 Manifest 声明的全部权限，可选的默认打开，条目自己的 `grants` 不起作用；之后与其他插件同一规则，可选的按人留下的给，人关掉的启动和跟随新构建都不打开（用户 2026-10-18 的决定，改 2026-10-10 W3-06 B；`install-rules.ts` 的 `hostBuildGrants`、`recordToFollow`、`followHostBuild`；[POLICY.md](../releases/POLICY.md) 第 7.8 节；[RUNTIME-MIGRATION.md](RUNTIME-MIGRATION.md) 4.2 第 5 点）。所以内置插件不必为让动作可用而把权限标成 `required: true`；标不标只看 `required` 自己的意思：缺它插件就不能运行，撤销它整个提供方就不可用（`action-provider.ts` 的 `availability`，`actions.plugin_permission`）。Shelf 能用，是因为它是 `host` 信任、全新安装时拿到清单声明的全部权限（今天它的三项权限恰好都是必需的，`modules/shelf/src/surface/manifest.ts`、`runtime-actions.ts`），不是因为它是 `native`。
   需要在选 kind 一节和 host.md 的监督器条目里写清。
4. `tests/builtin-plugin-assembly-gate.test.ts` 开头注释把 `builtin-plugins.ts` 目录条目算作构建期路径的一部分，但 Runtime 装配的 7 个插件同样有目录条目（同一个测试第二项断言要求它们有）。这是测试里的注释，随 W1-05 改。（W5-02 PR-1a 评审已改：注释写明目录条目由各包的 `registration` 生成，不再算手接的一环。）
5. Characters 并进宿主（2026-10-08 已定）合入后，`skills/` 里把 Characters 当 Runtime 插件的说法要同步改：`SKILL.md` 第 51、84、119 行，`host.md` 第 97、101 行，`elements.md` 第 137 行，`examples.md` 第 5 行，`search.md` 第 62 行；`elements.md` 第 52 行把它当作「页面只放在设置里的插件」的例子，也要换。（CHR-1 已改完，2026-10-22：这些行里 Characters 的说法已按现行代码改掉，上面的行号是改之前的。）

任务书点名的 `SKILL.md:82` 和 `host.md:24` 已核对，当前不含过时说法：前者是「对外调用」一条（写明 Manifest 没有 MCP 导出块），后者是「英文」一步。`docs/platform/PLUGIN-DEVELOPMENT.md` 第 143 行（「Manifest 不再有 `behaviors`、`function_scenes`、`judgment_subjects` 或 `mcp_exports`」）已按代码核对属实，不需要改。
