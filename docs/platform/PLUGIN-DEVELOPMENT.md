# 本地 Plugin 开发

仓库外的作者可以从完整产品 npm 归档取得公开两包，试跑样例、组包并核对清单与资源。只交技能可直接制作内容包。随产品构建的内置插件另有宿主装配步骤。[安装版作者入门](../../skills/molis-plugin-dev/authoring.md) · [技能内容包](#给-agent-用的技能methods) · [内置插件接线](../../skills/molis-plugin-dev/host.md)

本手册解释动作录取、MCP 和包格式。[插件开发 Skill](../../skills/molis-plugin-dev/SKILL.md)提供开发路径。[设计指南](../design/DESIGN.md)维护界面与交互决策。[插件视图](../../skills/molis-plugin-dev/ui.md)说明实现与输入恢复。

内置插件和另行安装的插件都由 Plugin Runtime 按分区启动。项目与个人空间使用同一套分区规则。声明能力不会自动授予权限。

**构建登记。** 每个内置插件包在 `src/registration.ts` 导出 `registration`，由包的 `./registration` 暴露。每项登记包含 `manifest`、`create`、`package_name` 和 `factory_export`。工厂从 `src/plugin.ts` 导出。一个包提供多个插件时，按顺序导出登记数组，构建把每项的 Manifest 传给工厂。各插件有各自的语言文件时，登记项用 `readLocale` 读取，见[服务插件目录](../../plugins/official-integrations/catalog/src/registration.ts)。

`scripts/build-builtin-plugins.mjs` 从工作区插件包读取登记，把每个插件打成和外装相同的标准代码包（`manifest.json`、`index.mjs`、可选的 `client.mjs` 与 `client.css`、语言文件、提示词与方法正文、图标），用宿主自己的包检查核过，按包摘要展开在 `dist/preinstalled-plugins/<plugin_uuid>/<包摘要>/`，并写一份预装清单 `preinstalled.json`。所以内置插件的 Manifest 和外装包一样：入口写 `./index.mjs`，方法与技能写明正文路径（`skillBodyPath`）。宿主的 [plugin-registry.ts](../../apps/local-host/src/plugin-registry.ts) 读取预装清单，检查重复 UUID、平台保留标识和指向构建外插件的 `enable_with` 依赖。读取清单无需打开包，也不执行插件代码。

**工作台页面。** `plugins/native` 下的包在 `package.json` 的 `molis-work` 块声明 `"registration": "./registration"`，在登记文件同时导出 [`workbench: PluginWorkbenchRegistration`](../../packages/contracts/src/platform/plugin-registration.ts)。`contributions` 和 `start()` 的 `views` 共用页面声明。按需提供帧内 `stylesheet`，用 `clientFactory: new URL("./client.mjs", import.meta.url)` 指向打包后的页面模块，见 [Feed 登记](../../plugins/native/feed/src/registration.ts)；构建把这两样写进预装包的 `client.mjs` 和 `client.css`（样式按 Host 送出时的压缩写），页面、脚本和样式都从包里供给，与外装包同一条路（129-6 ④a）。`workbench.order` 只控制资源顺序。构建时把客户端和样式表写入标准包。`pnpm health:check` 核对各包声明并拒绝应用依赖插件源码包。工作台用宿主提供的 `shown_plugins` 组织导航，插件在自己的隔离框中绘制页面，详见[宿主接入](../../skills/molis-plugin-dev/host.md)。

平台合同变了（Manifest 字段、actions / action_scenes、MCP、事件、Slot、plugin-stage、来源和服务声明），同一任务内更新该 Skill 与本页，不要只改代码。

自动记忆形成的来源主人协议是 `memory.learning.enqueue/run/form`（定义经 contracts 的 services/memory 导出）。它仅面向 plugin，JSON 只传引用，不开放模型工具或 MCP。当前 Host executor 通过真实 session.context.services.actions.invoke 重新进入当前安装；不直调 handler，不自动 enable。owner 在尚未返回的嵌套 form 内提供 `assert_memory_sources_current` 同步收紧检查，Memory 选定实际来源并集后绑定。旧、新检查求交，Promise/thenable 拒绝；不把它放入 payload、后台作业或插件 callback view。原 beforeEffect、grant、issued 身份和最终 Storage/ledger 围栏仍全部成立。queued 重启用当前正常装配，running 未知结果不自动重放。

## 安装 Skill

插件的 `sync` 集合声明、SDK 快照/增量合同、空间配置身份与未实现边界见 [Sync & Replication](../modules/sync-replication.md)。个人空间 Rust/D1/R2 同步已登记覆盖 Goals、Pages、Artifacts、Form、Dataset、PPT、灵光、Workflows、Jelly、Todo、Issues、Schedule、Characters、Feed、Inbox、Images、Cognia、Shelf、Coding 与创作台等同步方（默认关闭，须显式配置同步地址并由本设备开启，完整项目生命周期与公网生产验收仍按 `apps/sync-worker/README.md` 与 [Sync & Replication](../modules/sync-replication.md) 推进）。新增插件按同一合同提供 owner 适配并由可信 Host 注册，不向 Server 添加业务 payload 分支。

[插件开发 Skill](../../skills/molis-plugin-dev/SKILL.md)在 `skills/molis-plugin-dev/`，随 npm 包和 `molis-work install` 的 Home release 一起发布。它**不会**在「设置 → AI 与执行工具」里自动挂到 Codex / Claude；外部 Runtime 只经 MCP 接入并按动作目录发现能力（原 `goal-advance` Skill 已于第 44 批删除）。

安装到自己的 Agent 后才能在别的仓库里用；正文在已装 Home 的 `<release>/skills/molis-plugin-dev`（`<release>` 取 `~/.molis-work/config/installation.json` 的 `release_path`），用 npm 包时在 `node_modules/@molis-ai/molis-work/skills/molis-plugin-dev`，把它链接到 Agent 的技能目录即可。Codex / Claude Code / OpenCode 把目标目录改成各自的 `skills/molis-plugin-dev`。本仓库里 `.cursor/skills/molis-plugin-dev` 已指向这份正文。

## 一套标准：官方插件与生成插件

创作台把 `src/index.ts` 和可选的 `src/client.ts` 分别打包成 `index.mjs` 和 `client.mjs`。视图图标在 `ui.views[].icon` 声明。页面提交时需要连接账号，用 `host.connectionNeed` 请求原处连接卡。

手写和生成插件都按 `skills/molis-plugin-dev` 交付。助理按需读取[随包提供的作者章节](../../plugins/content/plugin-development/skill-sources.json)。创作台用[构建助手提示词](../../horizontal/plugin-studio/prompts/plugin-builder.md)和[高级设置中的开发标准](../../horizontal/plugin-studio/src/settings.ts)指导生成。分批推出的新合同在首次可用时同步作者章节及 SDK 用例。设计中的分区、总览、依赖和推送能力按[统一分区的交付分工](../../specs/unified-partition-plugins/spec.md#author-delivery)逐批接入。

- 创建、调试、打包和独立测试见[作者指南](../../skills/molis-plugin-dev/authoring.md)。
- 先看人要完成的任务，再按[场景](../design/DESIGN.md#composition)选择部件。插件视图可以为业务设计专用布局。[插件视图指南](../../skills/molis-plugin-dev/ui.md)说明宿主合同与常见接法。
- 插件创作台（`horizontal/plugin-studio`）：复用同一 Prologue Coding Agent 与工作区工具，直接产出与官方/手写插件 100% 同构的标准代码包（`manifest.json`、`index.mjs`、可选 `client.mjs`、`locales/*.json`、`prompts/*.md`、`skills/*/SKILL.md`），彻底废除旧封闭 JSON 组件树 DSL；开发质量标准收口为可自由调节的软性 Advanced Settings，并在物理隔离的 Isolated Test Sandbox（临时分区独立库 + 按 `local_access` 分档的 `ExtensionHost` + `srcdoc` iframe 预览）中试跑与验收，详见[创作台](../../horizontal/plugin-studio/README.md)与[设计指南](../design/DESIGN.md#surfaces)。
- [动作合同](../../specs/action-architecture/spec.md)以统一动作服务为目录；每个动作必写 `effect`，五类之一：`read`、`local_write`、`exec`、`external_send`、`destructive`，不按名字推断。`createActionDefinition(id, shape, …)` 的第二个参数就是它（`"query"` 即只读查询）。带 `agent` 受众、不是 `external_send` / `destructive` 的动作自动对生成插件开放，`plugin: false` 可退出。
- 动作收什么只写一份，就是它的 `input_schema`：平台按它检查每次调用，处理器和存储的 TypeScript 类型也从它读，不写 `input as X`，也不另写一份同形接口。写法与样例见[作者指南](../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input)。

插件创作台生成包与手写/外部安装包走完全一致的运行时契约：
- 安装确认单按统一权限服务展示所需能力，本人确认一次即长期有效（卸载与重装绝不清理已授权限）；动作提供方一律为裸 `plugin_uuid`，全部运行在按 `local_access` 分档的 `ExtensionHost`（至多 4 个进程，A9）的独立 worker 中（`execution: "sandbox"`）。
- 联网读资料（`materials:fetch`）：本人同意后可按 `C-04` 边界读取公开 HTTPS 网页（不列域名范围）；插件如需收窄单次读取可自行传 `allowedDomains`。本机代理使用 fake-IP 模式时，带名单读取放行 `198.18.0.0/15`。
- 定时提醒（`services.due` / `reminders.*`）与定时执行（`schedules.*`）经公共目录与 Schedule 服务按分区隔离执行；外部结果不明时保留 `unknown` 状态、不自动重放，由本人核销处理。

创作台的 `plugin_builder.sandbox.preview` 返回预览地址、动作和贡献 ID 等信息。[沙箱中的页面](../../horizontal/plugin-studio/src/sandbox-preview-html.ts)可用 `host.root`、`host.invokeAction` 和简化的 `host.onRefresh`，目前没有 `host.view`、`host.mount` 和 `host.scope`。依赖首屏查询、授权和挂载生命周期的路径要在隔离 Home 中安装后验证。

改作者章节后，可用[随包技能测试](../../tests/system-skill-packs.test.ts)离线核对助理读到的正文。改创作台输入后，用一次真实生成验证。

## 创建和运行

这条路径只用于运行自己信任的源码，不能用来隔离不可信代码。本例用 `--source local-results` 给模板加一个本地服务和轮询来源。试跑时它产生一个个人 Artifact 版本、读回该版本、保存私人计数，并列出已登记的页面表面。

先构建仓库：根目录的 `pnpm build` 包含 Plugin SDK、Contracts、Plugin Runtime、Plugin CLI 与 Local Host；工具链版本见仓库根的 `AGENTS.md`，安装与构建命令见 [CLI 与开发](../cli-and-development.md)。

SDK 的 0.0.0 是本地开发版本，不假设 npm 已有发行物。以下命令在仓库根目录运行，把作者项目和安装数据放在新临时目录：

```bash
plugin_dev_dir="$(mktemp -d)"
node dist/cli/main.js plugin create "$plugin_dev_dir/sample" --name "Notes" --source local-results
pnpm --dir packages/contracts pack --pack-destination "$plugin_dev_dir"
pnpm --dir packages/plugin-sdk pack --pack-destination "$plugin_dev_dir"
npm --prefix "$plugin_dev_dir/sample" install --offline --ignore-scripts --no-audit --no-fund "$plugin_dev_dir/molis-ai-molis-work-contracts-0.0.0.tgz" "$plugin_dev_dir/molis-ai-molis-work-plugin-sdk-0.0.0.tgz"
node dist/cli/main.js plugin dev "$plugin_dev_dir/sample"
```

插件命令只有四条：`create <目录> [--name <名称>] [--source <来源 ID>]` 生成唯一 UUID，目标可以是不存在的或空目录；`dev <目录> [--state <目录>] [--locale <语言>]` 试跑；`pack <目录> [<输出.json>]` 边查边打包（没有单独的 `validate`）；`install <目录或包> [<项目 ID>]` 一步装好（支持传 `personal` 装入个人空间）。

`node dist/cli/main.js` 就是 Molis Work 本体的命令 `molis-work`，contracts、SDK 两个包里没有它。装过 Home 的（见[安装](../installation.md)）也可以写 `~/.molis-work/bin/molis-work plugin …`，参数一样。安装 npm 产品包的项目可用 `npx --no-install molis-work` 调同一个入口。仓库里的独立工具 `molis-work-plugin`（`tooling/plugin-cli`）能 `create`、`pack`，但今天装不到仓库外面（[BL-plugin-cli-standalone-install](../../specs/backlog/BL-plugin-cli-standalone-install.md)），也没有 Host：`dev`、`install` 在它上面报 `plugin.host_required`，要换成 `molis-work plugin …`。插件代码跑在 `molis-work` 的进程里，Node 版本跟它走（24.15.x，仓库的 `.nvmrc`）。

`dev` 会在开发状态目录安装并启动插件，按清单授予权限，有来源时在未绑定账号的情况下对首个来源做健康检查和一次轮询，最后卸载实例并撤销授权。JSON 输出包含健康状态、轮询结果、各个成果版本、核对的语言 `locale`、运行中登记的页面 `pages` 和最终安装记录。`pages` 每项为 `{ contribution_id, surface }`。命令不启动浏览器，也不运行页面代码。退出码 0 表示健康检查和轮询成功。

要试用页面，把生成的项目打包，安装到隔离 Home。安装实例有自己的状态。打开工作台中的插件，确认 `client.mjs` 从 `host.view.initial.data` 读取本次安装的查询结果，在 `host.root` 展示。切换语言后重开，检查复数、列表和原文。

不写 `--state` 时每次用一个新的临时状态目录；写了同一个 `--state` 目录再跑，新进程会从开发数据库恢复私人计数并生成下一版本，已产生的 Artifact 保留。缺少显式源码执行选项不会执行插件。开发代码可以访问进程和文件系统，Host grant 只限制提供给插件的 API，不能阻止任意 JS 自行执行其他操作。

`--state` 指定的状态目录只能是新目录、空目录或已有 `.molis-work-plugin-development.json` 标记的开发目录。普通非空目录不会被用作数据库，也不写进任何东西，报 `host.plugin_development_directory_occupied`（`details.state_directory` 是被拒的目录）；标记不是这个版本认得的报 `host.plugin_development_directory_unsupported`。这些失败都是退出码 1、stderr 一行 `{"developed":false,"code":…,"message":…}`；Manifest 真写错时才是 `plugin.manifest_invalid` 一类的码；这条命令不选择或改动用户项目 catalog。同一状态目录用于串行调试，不是多进程运行服务；强制杀进程后的安装状态恢复、后台托管与发行物安装不是本命令承诺。不要把正式项目或 Team Server 目录作为开发状态目录。

## 界面文字与语言文件

插件折叠明细从 `@molis-ai/molis-work-plugin-sdk/ui` 调用 `renderCollapsible({ summary, body })`。标题传纯文本，正文传已渲染的 HTML，默认收起。

平台语言目录由 `apps/workbench/resources/languages.json` 驱动（当前并行支持 `zh` / `en` / `ja` 三语，结构面向 N 语种扩展，禁止在业务或界面代码中写二元 `zh`/`en` 分支）。插件的界面文字写在自己的语言文件里，每种语言一个 `locales/<语言>.json`，在 Manifest 的 `ui.locales` 声明（`{ "default": "en", "available": ["en", "zh", "ja"], "text_prefix": "<键前缀>" }`。声明了 `ui.locales` 就必须写 `text_prefix`，不写会被 Manifest 校验拒绝；前缀只写在 Manifest 这一处，语言文件不写）；代码里用 SDK `/ui` 的 `t("<键前缀>.<位置>.<元素>", 参数)`、`format`（含 `format.list`）、`dateArg`、`numberArg`、`listArg`、`dateTimeLocale()` 与 `htmlLang()`，语言由平台给；编号写全名，句子不拼接，归属规则见[代码质量规范第 9 节](../system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-界面文字归属决定-97)。文案选择见[设计指南](../design/DESIGN.md#copy)，语言文件检查见[本地化指南](../../skills/molis-plugin-dev/text-and-appearance.md)。`create` 生成的样例已默认带 `en`/`zh`/`ja` 三语词包。

**切语言与存盘引用。** 切语言时平台先让每个框存草稿，再整页重新加载，插件按新语言从头渲染，不需要也没有语言变化事件；提交前要写的正文、标题、名称、回复与规则文字接 `host.drafts`，重新加载后取回（搜索、筛选等瞬时输入不接）；插件自己已在每次输入时存下的字段，在它或容器上写 `data-draft-kept`，切语言就不会为它多问一次；自己停手一会儿才存的输入，在 `document` 上听 `molis-work:draft-flush`，收到就立即存，并把这次保存交给 `event.detail.waitUntil(...)`（`UiDraftFlushDetail`；SDK `/page-drafts` 的 `saveOnDraftFlush(document, save, signal)` 就做这件事），平台等它落定才判断哪些字没保住（截止时间只由顶层页面定，最多等 10 秒，到点按没存下处理：切语言问一次、确定后照常切换，切换账号与退出登录也先问一次「有的字还没存好，离开当前账号后会丢」、取消就留在当前账号，之后再落定的结果不算；自己不必再设计时器）；插件框里的 `host.drafts` 在框回话之前一直开着：监听里发起的写、以及某次草稿调用落定后接着发起的写（先读后写、冲突后重做）都会等它落定，回话之后的写一律拒绝；等计时器或自己另发请求之后才写的看不到，要交给 `waitUntil`；回话前框会逐键读回自己最后写的值，被别的视图改掉就按没保住处理（仍是启发式），写失败或 `compareAndSwap` 碰上别的视图的字时这次切换不进行、可重试：切换账号与退出登录提示「草稿保存未完成」，切语言提示「界面语言未能切换」；存失败就去掉 `data-draft-kept`（统一输入框已自带）。禁止在闭包里缓存译文字符串，也禁止裸拼接半句（如 `t("prefix") + kind` 须改为带 `{kind}` 的整句键）或写死中文顿号 `.join("、")`、固定区域 `Intl.DateTimeFormat("zh-CN")` / `.toLocaleString("en-US")` 与 `<html lang="zh-CN">`。存下来稍后显示的通知、状态或错误记录使用 `OwnedTextRef`（键 + 参数），不在业务表或逻辑中存储/比较译文。

`DOCUMENT_GENERATION_PROTOCOL` 中生成请求和生成记录支持可选 `mode`。按 `DOCUMENT_GENERATION_MODE` 和 `DOCUMENT_GENERATION_REQUIREMENTS` 声明字段和分支。`compose` 表示整理成文稿，`verify` 表示列出核查清单，`synthesize` 表示合成新文档。未改过的预填用 `mode` 加空的 `instructions` 传递，界面恢复时再查词条。人一旦编辑就只存本人要求，非空的 `instructions` 优先，不能比较译文来判断是否编辑过。两者都没有时拒绝。请求标识绑定选项或原文与材料选择，重试恢复同一选项和材料快照。提供方用登记正文解释选项，资料带来源进入 `materials`。

划选推荐的 `fragment_offer_choices[]` 按 `offer_id` 区分。同一动作有多个选项时，每个选项各写一条 `hint` 交给模型，官方用英文，第三方保留原文。`title` 和 `hint` 仍必填。可选的 `title_text`、`hint_text` 与创建入口共用同名的无参词条引用。宿主只在绘制推荐栏时使用译文。准备参数不会自动执行该动作。

**清单与提供方展示字段本地化。** 现行合同统一支持 `name_text`、`summary_text`、视图 `title_text`、成果 `title_text`、创建入口与连接服务 `TextRef`，以及可选的 `permissions[].reason_text`、`read_groups[].title_text/description_text` 与 `actions[].action.title_text/description_text`（内置、创作台与第三方插件同等开放；静态无参短句与字数上限由 `packages/plugin-sdk` 统一校验）。动作提供方（`ActionProvider`）通过 `title_text`（`OwnedTextRef`）与可选 `title_args`（各参数各自绑定归属主人的 `OwnedTextRef`，如 `{ plugin }` 绑定插件的 `name_text`）在展示与能力包汇总时按读者语言解析，缺词时回退 `title`；插件提供方由 Plugin Runtime 自动将 Manifest 的 `name_text` 绑定到 `provider.title_text`。

**开发和安装。** `molis-work plugin dev --locale <语言>` 选择检查语言，省略时用 Manifest 的 `default`。请求的语言不在 `available`，或插件未声明 `ui.locales`，会报 `actions.input_invalid`。工作台将当前语言和本插件的词包交给隔离框。随应用和外部安装的插件沿同一声明路径。打包自动带上声明的语言文件，整包摘要覆盖这些文件。安装会拒绝不一致、缺文件或夹带未声明语言文件的包。

**`dev` 和 `pack` 都检查源码与全部声明语言。** 选择 `--locale` 也会检查其他声明语言。检查器从 `@molis-ai/molis-work-plugin-sdk/ui` 导入的 `t` 出发，识别别名、转发函数和对照表。`dev` 在启动插件前检查，`pack` 在写包前检查，全程无需执行插件代码来找词。

检查器递归读取插件目录中的 `.ts`、`.tsx`、`.mts`、`.cts`、`.js`、`.jsx`、`.mjs` 和 `.cjs`。跳过类型声明文件、`*.test.*`、`*.spec.*`、`*.story.*`、`*.stories.*`，以及隐藏目录、`test`、`tests`、`__tests__`、`spec`、`specs`、`story`、`stories`、`fixtures`、`dist` 和 `node_modules`。源码扫描不跟随符号链接，单独计算 64 MiB 上限，超出剩余额度的文件会跳过并在 `locale_notes` 中列出路径。

`dev` 允许清单和语言文件通过符号链接指向项目内的文件。`pack` 拒绝要打包的文件路径中的符号链接。只有声明、没有代码入口的插件（含 `pack-content.json` 内容包）只检查声明的语言文件。

- 代码只能读取自己在 `ui.locales.text_prefix` 声明的前缀和平台公开的 `common.*`。平台提供公共词，插件不用在自己的词包里重复写。
- 能确定编号的本插件词条必须在默认语言中存在。`ui.locales.available` 声明的每种语言都要有同一组键，每个键的命名参数也要一致。缺词或参数不一致都会返回 `plugin.package_invalid`，退出码为 1。各语言还须通过 SDK 的文件检查，包括文件存在、`owner` 与 `plugin_uuid` 一致、`locale` 与文件名一致、键和占位符合法。代码插件的文字不能含 HTML 式标记（如 `<b>`），普通比较符、引号和 `&` 可以使用。没有代码入口的插件允许在正文中写标签示例。
- 成功输出里的 `locale_notes` 列出源码中的无效编号、越界取词、未找到引用的词条（`ui.locale_unreferenced_key`）、运行时才确定编号的调用（`ui.locale_dynamic_key`），以及复数形式不全或未显示数字的提示。先检查引用，再从所有语言中删除确实不用的词条。动态调用建议改用写全编号的对照表。
- 检查器比较各语言文件中的参数名。请在插件的浏览器页面核对传给 `t` 的实际参数和呈现结果。

清单顶层只能写 `PluginManifest` 定义的字段。打包或安装遇到其他字段时返回 `plugin.manifest_invalid`，`details.field` 指出字段名。

**Refresh advisories.** The SDK’s `manifestAdvisories` inspects the JSON as authored, including topics skipped by the runtime reader. Author validation, packing and Studio builds can report the same field-level notes. Package code is inspected as text when available. These notes are informational throughout development, preview and installation. [Manifest blocks and refresh](../../skills/molis-plugin-dev/elements.md)

## 问题卡、操作卡和下一步

子任务会话调用 `createSubtaskQuestions` 时，在浏览器端提供 `render(question)`。把原问题和 `services.interaction.question(question)` 生成的 `view` 一起交给 `remember`，挂载时用 `renderInteractionQuestion(question.view)` 绘制。草稿与提交仍绑定到原任务、运行轮次和问题版本。

在 `ui.style_features` 中声明 `interaction`。插件动作需要补充信息时返回 `InteractionRequestResult`。页面路由给 `interaction.view` 加上本次请求语言的字段说明。浏览器用 `@molis-ai/molis-work-plugin-sdk/ui` 的 `renderInteractionQuestion(view)` 绘制，再用 `host.interaction(card, { onSubmit })` 绑定并读取答案。保留 `interaction_id`，拒绝后的 `details.errors` 按字段显示。替换或关闭卡片时销毁原绑定。

插件自己管理一轮工作时，`services.interaction.question(question)`、`.card(actionCardView(card))` 和 `.nextSteps(input)` 只根据调用方给的值准备展示数据。三者都不读写记录，也不授权执行。把结果随页面数据传到框里。操作卡用 `renderInteractionOperation(view)`。下一步在有条目时用 `renderInteractionNextSteps(row.steps, row.label, { max: row.steps.length })`。每个操作仍需通过原动作校验权限和版本。参考 [Form 追问](../../plugins/native/form/src/browser/draft.ts) 和 [Coding 轮次](../../plugins/native/coding/src/interaction-data.ts)。

<a id="workbench-directory"></a>
## 主页面和可选目录

在 `ui.contributions` 列出贡献 ID，用 `ui.views[].contribution_id` 引用，默认是 `<plugin_uuid>.<view_id>`。多个视图可以共用一项贡献。[插件入口](../../examples/plugin-sample/index.mjs)在 `start()` 的 `views` 中为每项贡献返回一份 `{ descriptor }`，由宿主填入 `plugin_id`。主页面用 `kind: "primary-page"`。表面的 `format: "declarative-html"` 描述挂载格式，首屏和后续更新都由[页面客户端](../../skills/molis-plugin-dev/ui.md#mount-the-page)在框内生成。

先关掉目录，确认人能在主页面找到内容、打开对象、继续工作。画布、编辑器和列表各用适合自己的布局。列表按需选用 SDK 的 [`renderListDetailStage`、`renderSelectionBar`](../../packages/plugin-sdk/src/ui/list-stage.ts) 和 [`renderDirectoryRow`](../../packages/plugin-sdk/src/ui/directory.ts)。`focus` 和 `split` 是容器的 `mode` 参数。无需声明布局、固定返回键或为切换器预留右上角。

### 只用列表组件

以文章阅读为例。页面在框内生成列表和正文，插入 HTML 前转义外来文字，标签用当前语言的文案。

```ts
import { renderListDetailStage } from "@molis-ai/molis-work-plugin-sdk/ui"

function renderReader(label: string, list: string, detail: string, reading: boolean) {
  return renderListDetailStage({ label, list, detail, view: reading ? "detail" : "list" })
}
```

用到列表容器或多选条时，在 Manifest 的 `ui` 中加 `style_features: ["list-stage"]`，页面框才会加载这两个组件的样式。这个页面不需要声明目录。组件根据窗格宽度和 `view` 显示内容，打开和返回由页面接现有导航。连续分拣可用 `mode: "split"`，窄窗仍要传入当前 `view`。只有选用单独的 `renderStageDetailBar` 才会生成它的返回钮。支持多选时，复用页面已有的选中项计算数量，批量条和列表不各存一份。

### 列表多选

给列表写 `role="listbox" aria-multiselectable="true"`，每行写 `role="option"` 和稳定的记录键。页面挂载时绑定一次。替换行、排序或筛选后调用 `refreshSelection()`，它会从同一个选中集合里去掉已隐藏、已禁用或被移除的记录，并更新行和批量操作条。

```ts
import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui"

const selected = new Set<string>()
const refreshSelection = bindListboxSelection(list, {
  signal: host.scope.signal, selected,
  keyOf: row => row.dataset.recordId!,
  open: id => openRecord(id),
  onChange: rows => updateBatchActions(rows),
})
refreshSelection()
```

空格切换选中，Shift 连选，⌘/Ctrl 加选，Esc 清选。单击和回车调用 `open`，纯选择器省略它即可切换选中。行内操作按钮的选择器传给 `action`，左右键进出按钮，按钮点击仍由页面处理。勾选框的选择器传给 `checkbox`。移走一行后，若要等邻行补位再重绘，可调用 SDK `/browser` 的 `await waitForMotion(list)`。动效取消不会改变写入结果。

### 按需提供导航

工作台左边只有一份目录，只列眼前页面所属的插件，分屏时几个插件各一组。插件不画目录，只声明一个只读动作说「有哪些条目」，工作台画成统一的一列文字，内置和外装一样。没有合适的条目就不声明，目录里只会有插件的名字，点它打开主页面。

```ts
import { defineDirectoryListAction, bindDirectoryListHandler } from "@molis-ai/molis-work-plugin-sdk"

// 放进 Manifest 的 actions。权限和本插件搜索来源用同一组读权限。
const directoryList = defineDirectoryListAction("reader.directory.list", ["reader:read"])

// 和其他动作一起绑定。按本插件自己的顺序给出分组和行，工作台按空间截断并写出「还有 N 条」。
bindDirectoryListHandler(directoryList, () => [
  { rows: store.drafts().map(item => ({ id: item.id, title: item.title, ...(item.review ? { state: "waiting" } : {}) })) },
  ...store.folders().map(folder => ({ title: folder.name, rows: store.articles(folder.id).map(item => ({ id: item.id, title: item.title })) })),
])
```

- `id` 是页面用 `host.openItem` 打开这个对象时的同一个编号，和搜索结果的 `open.id` 一致。要打开的是一个集合（文件夹、来源）时写 `opens: "collection"`，`id` 换成 `host.openView` 认的视图编号。
- `state` 只在主人真的知道时写：`waiting` 是等本人，`running` 是在办。放着的不写。
- `kind` 是这一行对象的种类，和动作的 `subject_kinds` 同一个词，`id` 也是它的对象编号时才写。写了，平台能对对象做的事就直接出现在这一行上：声明了 `push.kinds` 的种类，在个人空间里行尾有「＋」，放进「待发布」，去过几个项目也标在后面。不写就没有这些。
- 分组名是本人起的就用 `title`，是插件自己的词就用 `title_text`。没有分组含义就只给一组。
- 写动作按常写 `invalidates`，或用 `services.ui.invalidate` 通知，开着的目录会自己重读。不用轮询，也不另存一份。

目录返回的对象如果都在页面上，可以像[便笺样例](../../examples/plugin-sample/client.mjs)一样，用 `ui.record_row` 声明行选择器和对象编号的 `id_dataset`。当同一页还声明了 `ui.search_row`，打开记录标签时先按编号查记录行，找不到时再按同一编号查搜索行。如果对象可能在下一页或筛选范围外，监听根节点的 `molis-work:select-item`，接到目标时调用 `event.preventDefault()` 并按 `detail.itemId` 读取对象。返回列表时保留原有筛选和位置。

页面主动打开集合或对象时，沿用已有的打开入口。

```ts
// 打开「草稿」。主页面需要能定位 drafts。
host.openView({ surface: "workbench", id: "drafts", intent: "open" })

// 打开本插件中能独立打开的文章。第一个参数是本插件 ID。
host.openItem(host.pluginId, article.id, article.title)
```

`openItem` 和 `openBeside` 的第三个参数是可选的标签页名称，长度上限为 1000 个 UTF-16 码元。原文很长时，可以省略这个参数，或像成果卡片那样用版本标识作标签名。页面和详情仍显示完整原文。

`select` 仅用于当前窗格已打开的本插件页面。让宿主选择窗格和安装实例。可对照 [Pages 按文件夹分组](../../plugins/native/pages/src/actions.ts)、[Feed 按来源分组](../../plugins/native/feed/src/content-actions.ts)和 [Git 按冲突、已暂存、改动分组](../../plugins/native/git/src/projection.ts)。内置、创作台生成与外装插件共用这条路径。目录只提供导航。插件可以只产生成果。要发布，还须在 `artifacts.produces` 声明要固定的成果类型，并用 `push.kinds` 声明可发布的对象和动作。JSON 对象可以用 [`definePublishedKind`](../../skills/molis-plugin-dev/elements.md#example-a-note-with-an-editable-copy) 一次生成这些声明。

**走一遍。** 关目录，筛选草稿、打开文章再回去，检查筛选词、滚动位置和焦点行。在分屏里再试一次。声明了目录时，从目录打开同一篇文章，确认定位正确、重复点击不产生重复对象标签；改名、删除后目录跟着变。没声明的跳过这一步。

### 右栏视图

把已经打开的对象移到右栏再移回，沿用原来的主视图和标签。需要单独打开、收起的工具才声明右栏视图。两条路径见[右栏视图](../system/CALL-CHAINS.md#右栏视图)和[对象移位与嵌入](../system/CALL-CHAINS.md#对象移位与嵌入)。

在 `ui.views` 中声明 `slot: "side"`，把视图对应的表面挂到 `workbench.side`。它在底栏右边有一个工具，点开是右边一列里的一块，能和别的块同时开着；工作台负责排序、折叠和宽度。插件可用 `host.side` 区分右栏和主区，在同一入口选择布局。普通工具切换正文时保留自己的选择。只有需要跟随本插件主区对象的视图才加 `context_binding: "focused-object"`。字段、贡献与表面的对应关系见[右栏声明](../../skills/molis-plugin-dev/elements.md#side-views)。

用 [`host.scope` 和 `host.onRefresh`](../../skills/molis-plugin-dev/ui.md#side-view-lifecycle) 管理显示期间的读取，按 `host.placeKey` 区分位置上的偏好和草稿。处理过的行直接加 `data-dimmed` 即可。照[便笺样例](../../examples/plugin-sample/README.md#试用两个右栏视图)外装后，检查切换对象、刷新恢复、停用、重新启用和卸载。[宿主生命周期](UI-PLATFORM.md#原生客户端生命周期)说明了隐藏与销毁的区别。

### 在页面中显示另一个对象

在主视图里留出有宽高的元素，调用 `host.view.embed(element, { surface, itemId })`。目标须属于当前项目的另一个 `surface`。如果上层已经打开了同一对 `surface` 和 `itemId`，宿主会拒绝这次嵌入，避免循环。并排的两个位置可以显示同一对象。插件应在原位置显示 `ready` 返回的错误，换目标或关闭时调用 `dispose()`。见[随包接入示例](../../skills/molis-plugin-dev/ui.md#objects-and-host-controls-in-your-page)和[工作流步骤](../../plugins/native/workflows/src/browser/run.ts)。

要让自己的视图能接住打开请求，从 `host.root` 上的 `molis-work:select-item` 读取对象和视图。全局搜索在目标项目核对搜索来源插件的 `record_kinds`，把记录交给该插件声明的视图。对象读取器返回的局部表面名只在所属插件内有效。视图用 `host.onOpenRecord` 回答记录是否已显示。工作台在收到回答时再次核对当前分屏和标签。人已切走或关闭该页时，迟到的回答不会在新页面触发提示。`host.search` 只提供公开导航参数，按 `host.placeKey` 恢复所在位置的偏好，见[位置键与结构化选择](../../skills/molis-plugin-dev/ui.md#position-and-selection)。同一对象双开时，试着在一边切换选择，检查另一边的筛选和草稿保持原样。

安装单、连接卡、已声明的插件位和评审槽继续使用[宿主控件](UI-PLATFORM.md#原处卡片与定位)。插件只需预留位置。

### 输入框里的分组选择

页面通过 `@molis-ai/molis-work-plugin-sdk/page-globals` 的 `ComposerOptions.mentionChoices(query, signal)` 增加一组或多组 `@` 选项。空查询也会调用，异步加载要响应取消。返回 `Promise<readonly ComposerChoiceMention[]>`，每行提供 `title`、`hint`、`group`、`icon` 和 `pick()`，可用 `disabled: true` 禁止选择。选中可用项时调用 `pick()`，不会把选项名称写进正文。

页面自己的 `@` 引用（Coding 的文件、文件夹和定义）用 `ComposerOptions.mentions(query, signal)`，代替系统搜索。每行是 `ComposerMention`：`title`、可选的 `hint` 和 `take(signal)`。本人选中一行时输入框等 `take` 返回 `ComposerMentionPick`（`ref`、`title`、可选 `hint` 与 `label`）：`label` 作为普通文字换掉打的 `@词`，照原样发出，平台和插件都不再从文字里读回；引用作为 `kind: "mention"` 的一行放进附件条，发送时只交回给这个页面。`take` 失败时它的消息留在菜单里，什么都不插入。在工作台的输入栏里，页面的答复只把每行的字过界，选中的行以 `mention-take` 回到页面取，取到的引用先过 `assertMaterialRef` 才放进附件条。插件把这些引用作为开轮的挑选交给 `agent.run.start`（`materials`，见 [PROLOGUE-AI.md](PROLOGUE-AI.md)），由平台按调用方的权限读取。

`chip()` 返回 `ComposerChip` 或 `null`。可用 `kind: "folder"` 显示文件夹，`name` 为名称，`source` 为范围，`remove.label` 和 `remove.run()` 负责移除。省略 `kind` 沿用命令样式，也可以显式指定 `"command"`。设计系统的 `renderComposerFolderChip(name, scope, removeLabel)` 只渲染这个标记。

选择和标记只管理本页交互，不能授予目录权限。工作台的助理仅接受本人发送或回答时选定的 `workspace_id`。插件页不能替本人选择、回答目录问题或调用 `works.handoff`。见 [Agent 轮次的目录与交接](PROLOGUE-AI.md#one-round-folders)。

## 成果类型声明

写进成果库的类型要在 Manifest 的 `artifacts.produces` 声明，并满足下面几条（成果库只收人要留存、引用的固定版本，见 [Artifacts 模块](../modules/artifacts.md)）。规则在 `packages/plugin-sdk/src/artifact-declarations.ts`，由 `parsePluginManifest` 在解析时检查，所以 `definePlugin`、命令行 `pack` 与 `create`、Runtime 的安装与内容替换、本地开发加载走的是同一份；不满足时一次报出全部问题（`plugin.declaration_invalid`，Runtime 安装包成 `plugin.manifest_invalid`）。

- **显示名与多语言 `title_text`**：每个产出类型有非空的 `title`，成果库用它给人看；可同时声明本插件的 `title_text`（`{ "key": "<前缀>.artifacts.type-title" }`，默认语言须提供不超过 80 字的无参单行短句，多语言缺词时按默认语言优雅回退）。
- **预览**：每个产出类型有 `preview`，指向本 Manifest 里用 `defineArtifactPreviewAction` 定义的预览查询，并用 `bindArtifactPreview` 绑定处理器（Runtime 要求 Manifest 声明的动作都有处理器）。
- **固定与比较**：对象可以当场固定成新一版的类型写 `pin`，指向 `defineArtifactPinAction` 定义的命令，且只对一种对象（`subject_kinds` 恰好一个）；写了 `pin` 就必须同时写 `compare`（`defineArtifactCompareAction` 的查询），成果库才能告诉人「原文已改」。
- **固定版本由插件自己存**（第 111 批，[发布与引用设计稿](../../specs/unified-partition-plugins/publish-and-reference.md)）：`pin` 的处理器读出对象此刻的内容，交给 `services.fixedVersions.fix({ object_kind, object_id, artifact_type_id, schema_version, title, content })`。平台算摘要：内容和最新一版相同就答那一版（`created: false`）；不同就按新的版本编号先存正文、再在插件自己的库里记一行（平台自有的 `molis_fixed_versions` 表，插件自己的 SQL 读写不到），然后告诉成果库。不要往对象自己的行上写成果编号或版本号，固定也不改对象的修订号。返回给调用方的是版本编号 `{ version_uuid }`。
- **读回固定版本**：成果库的记录一律是引用（`content_kind: "reference"`），内容不在记录里，预览、比较、另存的处理器拿到的也一样；把 `uuid => services.fixedVersions.readJson(uuid, artifactTypeId)` 作为最后一个参数传给 `bindArtifactPreview`、`bindArtifactCompare`、`bindArtifactContinue`，它们会读出内容再交给处理器。自己的版本列表、对比用 `list`、`latest`、`open`。
- **引用一版一律用版本编号**：别处保存或传递某一版时只存 `ArtifactReference`（`{ version_uuid }`），链接写 `/artifacts/versions/<uuid>`；成果线编号和第几版只用于分组和显示。
- **继续**：能从一版成果新建对象的插件，用动作的 `intake.accepts` 声明 `kind: "artifact"` 和具体 `artifact_types`，并兑现动作的业务写入。
- **导入文件**：继续入口在该 `accepts` 条目的 `file` 中声明可读扩展名和已保存的正文要求。匹配结果决定哪些入口可见，执行时仍需动作授权。
- **都在本插件里**：这些引用只认本 Manifest 的 `actions`，同时核对种类与 `operation`（预览、比较是查询，固定、继续是命令）；指向别的插件的动作、不存在的动作、种类不对的动作都被拒绝。
- **成果要有预览**：Manifest 不写格式号（`schema_version`、`host_api_version` 已随第 113 批 W1-a 删除）。产出成果类型的插件在同一份声明里提供预览动作。只在插件之间交换数据、不需要人留存的，声明成 `process_items`（过程项），不进成果库，也就不要名称和预览。

`plugin pack` 打包时用 SDK 检查当前清单的类型和预览动作声明。安装时，Runtime 另查整个 Home 内各安装持有的成果类型和链接种类；已停用或卸载但保留数据的安装继续持有名字，其他主人登记相同名字会被拒绝。仓库的内置目录门禁额外检查每个对象种类的固定者和续写覆盖。新插件用自己的插件 ID 命名成果类型，并在保存、消费和预览时引用同一份清单。[安装规则](../../packages/plugin-runtime/src/install-rules.ts) · [内置目录检查](../../tests/artifact-type-gate.test.ts)

## 作者 API 与公共测试入口

安装、升级、启用、重启和创作台试运行都会立即执行 `start(context)`，启动错误会当场报告。打开或后台唤醒分区时，声明了 `ui.views`、`events.subscribes`、`background.jobs`、`ports.inputs`、`action_scenes`、`databases.partition`、`sync` 或 `overview_projection` 的插件立即执行 `start`，其他插件先登记声明，首次调用动作、路由、来源绑定、来源展示或网页搜索时再加载，并发调用共用一次加载。允许按需加载的 worker 空闲 10 分钟后可被回收，回收前执行 `stop(context)`，再次调用会重新执行 `start`，需要保留的数据请写入存储。`start` 和回收时的 `stop` 不能等待本插件自己的动作，这样的调用会收到 `actions.plugin_unavailable`。

作者从 `@molis-ai/molis-work-plugin-sdk` 导入 `definePlugin` / `pollingSource` 及公开类型，在 `start(context)` 中使用 `context.services`：

- `storage`：字符串 get/set/delete，仅自身安装数据；同空间已启用的插件都拿得到，每次调用问权限服务 `storage:private`（本机写，按同空间默认放行，第 113 批 P3）。支持的 Host 还提供可选 `compareAndSet(key, expected, value)`，原子地按旧值更新；null 表示仅在 key 不存在时创建。冲突返回 false 且不写入。需要此能力的插件须检查方法是否存在，不能用 get/set 模拟；它不是跨 key 事务或团队同步。
- `artifacts`：只读。`read` 按版本编号给记录，`content` 给正文，`listConsumable` 列出能消费的版本；固定成果经 `fixedVersions.fix`。Host 按安装实例自动注册到共同动作 Kernel，绑定项目、用户、生产者并检查实时 grant。通过 Artifact type/schema 互通，不要求指定哪个插件生产；这类私有 SDK 动作不导出成普通 MCP 工具。
- `ui` 管理贡献和刷新。常规页面在 `start` 返回的 `views` 中列出，宿主填写 `plugin_id`。显式调用 `services.ui.register` 和 `unregister` 需要声明并获授 `ui:register`，只能登记清单中的自身贡献。正常安装后，动作以外的变化可用 `services.ui.invalidate(target)` 通知，无需另申请登记权限。[创作台沙箱](../../apps/local-host/src/plugin-studio-sandbox.ts)只在有 `ui:register` 时提供 `services.ui`。
  - 命令成功后自动通知 `invalidates` 声明的主题，默认是 `self`。写入影响索引时加上 `search`。可用 `result_subject` 指明宿主需核验读取权限的对象。没有页面的插件也能通知声明的聚合视图。
  - 客户端用 `host.onRefresh` 订阅，按当前页面授权重新读取。省略 `subjects` 表示发布分区内的整个主题，删除对象后也适用。见[客户端生命周期](UI-PLATFORM.md#原生客户端生命周期)。

这些是公开 Contract，不向作者开放 Store、SQL 或其他模块内部路径。缺权限、停用的旧上下文和未声明的类型/界面贡献都会被实际 owner 拒绝。本样例不请求网络、不自动 Team 分享；分享仍是用户明确选择的业务操作。

子任务浮窗使用 [SDK 对话适配](../../packages/plugin-sdk/README.md#子任务浮窗对话)。在 `ui.style_features` 声明 `subtask-conversation`，需要输入栏时再声明 `composer`。浮窗由原页面用 `host.view.openTask(input)` 打开，在自己的框里读取 `host.view.task.input`。如果等待入口已经返回完整对话，适配器可直接用该投影绘制首屏和更新。尝试额度由 Agent Host 投影是否可增加，页面沿原命令和精确执行引用提交。

**物理隔离单测默认入口（决定 85）**：仓库内新增插件与模块单元测试，默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（与 `IsolatedHostBoundaryError` / `ISOLATED_HOST_CROSS_PLUGIN_DENIED`），`<5 ms` 在内存中启动、**挂载零个无关内置插件**，支持显式 `stubs` 模拟单个跨边界调用，防「改 A 崩 B」；改到存量插件时按童子军法则顺手将其重型整机单测迁移至 `createIsolatedPluginHarness` 并清重复（详见 [`skills/molis-plugin-dev/authoring.md`](../../skills/molis-plugin-dev/authoring.md) 与 [`packages/test-kit/README.md`](../../packages/test-kit/README.md)）。不要在单插件单测里启动整机 `local-host` + 20 个无关内置插件。

只有在需要验证完整真实安装/运行/卸载链路时，嵌入式集成测试才使用 `@molis-ai/molis-work-app-local-host` 的公共 `runPluginDevelopment(input, options)`：输入是已授权的源码目录、项目、grants（`PluginDevelopmentInput` 没有操作者字段）；options 注入操作者 `actor_id`（嵌入的调用方自己传：这个函数既不固定它，也不读 `input` 里的身份）、真实 Artifact owner、UiHost、Plugin Runtime repository、私有存储工厂，以及 `actions: { registry, client, project_id }`。registry/client 必须来自同一 Host：分别使用 `host.actionRegistry(reference)` 和 `host.syncActionClient(reference)`；项目已打开后才可同步调用。独立测试可显式共享一个 ActionService，不在生产创建临时注册表兜底。它与应用命令使用同一安装/运行/卸载实现，返回 `PluginDevelopmentResult`，不要求导入仓库测试文件。数据库装配属于应用 Host，不属于 SDK 或 CLI。CLI 的 `PluginCliHost.runDevelopment` 是具名的注入接口，不是任意方法总线。命令行的开发入口（`runLocalPluginDevelopment`）复用 Host 函数 `developInPrivateHost`，在本次私有 Host 打开的 reference 中运行。操作者固定为 `local-plugin-developer`，输入中的 `actor_id`、`actor_kind` 或 `audit_actor_id` 在加载代码前拒绝；项目必须匹配 reference。旧开发 typed ID 已删除，插件的 consumes 声明、身份参数或复制的描述符均不能恢复入口。开发状态仍必须带当前 marker，普通非空目录拒绝，只有本次创建的 Host 由本次调用关闭。

## 提供无需账号的来源

在 `connection_services` 声明自己的服务，写 `auth_kind: "none"` 和 `auth: { methods: [] }`。在 `integrations` 的 `kind: "source"` 条目上引用它的 `service_id`。只读本地结果的来源不需要 `setup`，见[样例插件](../../examples/plugin-sample/manifest.json)。

需要宿主代发 HTTPS 请求或读取 Git 仓库时，必须声明 `setup`。用 `setup.fields` 声明输入，可用 `setup.presets` 提供预设。Feed 从 `services.sourcePull.connector.catalog()` 取得文字与表单，保存用户原文和 `configure` 返回的规范值。提供方用 `pollingSource({ manifest, normalize, createProvider })` 实现读取，`normalize` 只处理输入格式。

- HTTPS 来源声明 `sources:pull_public_feed`。`setup.target` 的 `transport` 为 `https`，手填地址用 `url_field`，固定地址用 `url_template`。预设与模板的源站必须列在服务的 `origins`。在 `sync` 里调用一次 `control.request(validators?)`，只能传 `etag` 与 `last_modified`。把下次请求需要的状态放进游标。返回 `304` 时保留游标，成功返回空列表。
- Git 来源声明 `sources:read_repository`。`target` 写 `transport: "git"`、`origin` 和 `repository_field`。安装页告知用户插件能读取其输入的仓库，含本机 Git 有权访问的私有仓库。`await control.snapshot()` 返回当前提交号 `revision` 与 `readText(path)`。Host 运行本机 Git，插件只读这个提交内的普通文件。
- 消费方调用 `connector.pull` 要有 `sources:pull_connector` 和对应的传输权限，用 `integration_id`、`values`、可选 `preset_id` 标识配置，传入 `record_key`、`operation_id` 和 `cursor`。账号来源仍需 `connections:use` 与本人绑定的记录槽。`limits.source_pull` 的默认值可被请求逐项覆盖，提供方和传输层的上限始终有效。

完整示例见 [probe 的笔记来源](../../examples/probe-plugin/src/service.ts) 与 [集成开发说明](../../skills/molis-plugin-dev/integrations.md)。

## 项目后台调度与投递

项目 Runtime 插件可使用以下公共服务；不存在 Schedule 专用装配口。平台服务按宿主服务表（`apps/local-host/src/plugin-service-permissions.ts`）一处定效果（第 113 批 P3）：读与本机写（下表绝大多数）对同空间已启用的插件一律发出，每次调用只问权限服务、按同空间默认放行，Manifest 不声明也能用；查看本机（`local-tools:read`，只看这台电脑装了哪些声明的命令行工具、不运行；`commands:read`，读本人家目录下的命令文件，项目里的命令仍按同空间默认；两者按读来问但同样要本人同意，12-05 评审）、执行（`terminal:run`、`vcs:run`、`materials:fetch_local`）与外发（`materials:fetch`、`connections:use`、`sources:*`）只认本人安装、启用时记下的长期允许，Manifest 声明了、本人同意了才有；Home 级插件（自带的与装进来的一样）在这个 Home 第一次启用时按它自己的 Manifest 记在 Home 范围（口径（二十四），`recordHomeEnabledConsent`）。动作自己的 `permissions` 写了某项许可时，Manifest 仍要声明它（读 Manifest 时核对）。会跑程序、外发或用本人账号的动作把对应许可写在动作自己的 `permissions` 上（例如 Git 读仓库的动作写 `vcs:run`），调用方要自己持有，不能借提供方的许可（12-05 安全复审）；调用方只在 Manifest 写 `vcs:run`、不写 `vcs` 即可，这样它不会拿到自己跑 git 的服务。身份和项目来自当前激活，插件不能指定安装、actor 或数据库连接。所有服务都随停用、撤权、取消与原调用结束失效，查询动作不能转为写入。

| 服务 | 声明与输入 | 行为 |
| --- | --- | --- |
| `services.due` + `PluginDefinition.onDue` | 不需要声明权限：只能登记、读取本插件在本分区自己的到期项（`apps/local-host/src/plugin-partition-services.ts` 的 `pluginDueFor`）；不再使用已退役的 `services.scheduler` 与 `background.wakeups` | 通过 `services.due.register({ entry_key, due_at })` 登记到期唤醒、`services.due.list({ cursor, page_size })` 游标分页读取；到点后由宿主冷唤醒该分区内插件并回调 `PluginDefinition.onDue(entries, context)`（内置与外装同链，调用前先查 `context.beforeEffect()`；离线错过不补跑，见 D14 与 [elements.md](../../skills/molis-plugin-dev/elements.md)）。 |
| `services.installations` | `plugins:read` | 返回当前项目的安装 ID、安装代次、名称、包里写的作者和状态（无插件版本号）。`list()` 排除已卸载记录，`get(id)` 保留其最小状态，供业务主人收尾。 |
| `services.projects` | `projects:exist`（读：同空间已启用的插件都有这项服务，每次调用问权限服务；本人收回或停用后调用被拒） | `exist(ids)` 只回答你传进来的项目 id 现在还在不在：`{id: boolean}`，每个传入的 id 一条（重复的算一条），不列项目、不返回名字或状态，也不返回你没问的 id。先去重，再按每批至多 200 个只查所问的活跃分区，每个 id 须为不含空字符的非空字符串。宿主读不到项目目录时报错，不会说成「已删除」；权限服务不放行时调用被拒（`plugin.grant_denied`），实例停用后调用没有回答。Home 实例和项目实例都能用；沙箱用 `sdk.projects.exist(ids)`，操作声明 `effects.projects: ["exist"]`。应用包清单只从已校验合同派生这一项权限，仍逐项比对完整清单形状，不接受任意新增权限；安装即授权，安装后就持有它，效果批准与 Runtime 当前 grant 同时满足才回答。用途：你自己存了项目 id 做出处，要知道出处还在不在（Shelf 据此在副本上标「项目已删除」，BL-680，S-96）。 |
| `services.agents.run` | `agent:run` 与已声明的 role，任务、标题、可选 `goal`（本人的原话，见 `agent.conversation_board`）、工作区 id 和时限。可用工具的只读角色可选一项本安装的 `report_action` | 复用本 Home 的 Prologue。报告动作须向 Agent 开放，仅限写入本插件数据的项目内 `local_write` 命令，按本轮授权与动作权限派发。处理器可以写自己的私有存储，后续动作调用只读。需要人审或委托的命令，以及拥有进程级文件或网络权限的安装，均不能绑定。返回完整正文、运行引用，以及可选的最后一次成功动作回执 `report`。等待人工交互、超时或失去权限时取消本次运行。须在对应 concurrent command 或保留 job 内使用。 |
| `services.notifications` | `notifications:write`；通知键、标题、摘要、正文与可选目标插件 id | `deliver(transaction, input)` 把通知作为平台自己的队列行与业务记录同笔提交；提交后由平台交给项目里 Manifest 声明了 `notifications.receive` 的插件（现在是 Feed，收进「插件发送的通知」来源并按规则判断，D6-2），没有这样的插件时通知留在队列里、有了再交。提交后在原调用中等待 `receipt.settle()`（等的是这次交付）；重复键是同一条通知（回执的 `notification_id` 相同、`created` 为 false），回滚的回执不能触发交付。插件想**接收**通知：Manifest 写 `notifications: { receive: { capability_id, version } }`，指向自己的一个只给 `workflow` 受众的 command，动作里认调用者是 `PLUGIN_NOTIFICATION_DELIVERY_ACTOR`，别的调用一律拒绝。 |
| `services.scenes` | `scenes:use`；Manifest 要有自己的 `action_scenes` | 自己声明的消费场景：`usages`、`discoverScenes`、`discoverScenesFor`、`targets`、`bind`、`runScene`，方法名同内核的场景客户端，只是不传调用者。批量只读的 `discoverScenesFor` 要求每条引用带动作 id、版本和提供方，每个输入位置返回一组场景，保留输入顺序与重复项。只在本插件正在执行的动作里用，原调用者与安装权限在调用前后都检查；别人的场景、没声明的场景或版本以 `plugin.scene_not_declared` 拒绝。别的插件登记了同号场景时两份并存，服务自动点名本插件，只到自己的那份。`bind`、`runScene` 不能出自查询动作，`runScene` 要等判断结果，只能出自 `scheduling: "concurrent"` 的动作。内核对函数与场景兼容、受众、权限的检查一条不放宽。 |
| `services.judgments` | `judgments:read` / `judgments:write`；Manifest 要有自己的 `action_scenes` | 自己声明的消费场景的判断账（Home 的 Functions 库）。`latest(sceneId)` 返回当前项目里**本安装自己记的**、每个对象最新的一条（任何调用里可读；别的插件声明同一场景号也读不到，行随本安装的数据走，卸载不保留数据或丢弃保留的数据时删掉）；`record(input)` 记一条判断，函数键由平台从 `input.function` 推出，对象必须属于当前项目、种类在场景的 `subject_kinds` 里，别人的场景以 `plugin.scene_not_declared` 拒绝。写的条件与 `services.attention` 一致：声明了 `judgments:write` 的并行动作，或自己场景的可写回调（场景的 `permissions` 声明了它，回调先等过 `caller.beforeEffect()`）；取消、撤权、停用之后不写。**判断账不在插件的项目事务里**：`record` 自己提交，先记判断、再写项目库，项目库失败时那一行仍在。采用判断前核对 `scene_provenance` 只挡得住对象已不在、内容变了的行；对象仍在、内容没变时，回滚之后这一行照样被采用，所以不要把 `latest()` 当作自己的行已经落下的证据，以自己的项目库为准。 |
| `services.attention` | `attention:read` / `attention:write`；有条目的主人要在 Manifest 的 `attention.subjects` 里声明自己的对象种类与原因 | 各主人的注意事项与人的处置。条目归主人：所有声明关注项的插件在各自独立分区库（`databases.partition.schema`）建 `ATTENTION_TABLE_SQL`（`molis_attention_entries`），在业务事务里用 SDK `attentionEntries(tx, declaration)` 写（`create`、`setStatus` 重新提出、`deleteSubject`），要同步就在 `sync.collections` 原样列 `ATTENTION_SYNC_COLLECTION`，绑定由平台给、主人不写同步代码；没有 `attention:write` 的安装不贡献条目。`attention.waiting`（`subjects` 的子集）声明哪些种类出现在人的 Inbox 与概览的「等你处理」（只对声明者自己的条目）。读 `list/listWaiting`（游标分页，`AttentionPage`）、`get({owner_plugin_uuid, entry_id})`、`getWaiting({owner_plugin_uuid, entry_id})`（不是声明进 Inbox 的种类就当找不到）、`findActiveForSubject/findForSubject`，每一行按主人声明再核对；`setStatus(ref, status, seenRevision)` 记人的处置，只写平台的 `attention_dispositions`，返回生效记录，不报冲突——主人之后写出更高修订时以主人为准。写处置的动作自己的 `permissions` 要声明 `attention:write` 且是可等待并行的写动作（`beforeEffect` 之后）；场景回调同 S-88 条件。项目、行为人由调用给出。 |
| `services.contextLedger` | `context-ledger:read` / `context-ledger:write` | 项目的关联边。读 `get/list/history`；写 `join(transaction, writer)` 的 `put`、`remove`，范围永远是本项目，行为人是调用者。写的动作自己的 `permissions` 要声明 `context-ledger:write`。 |
| `services.actions.dependencies` | `actions:invoke` | `discover/check/invoke` 以本安装自己的 grants 和 plugin 受众访问当前项目的动态依赖；不能借用人的权限或 workflow 受众。固定提供方、版本和输入合同后再保存引用。 |
| `services.terminal` | `terminal:run`；工作目录根另要 `workspace:read` | `open({ key, title?, program, subject?, directory })` 在允许的目录里起本机交互终端，回 `{ panelId, started }`（S-103）：`program` 是平台的运行时配方 `{ runtime }`（`codex`、`claude-code`、`opencode`、`pi-agent`、`grok-build`），或 `{ command, args? }`，即绝对路径或由平台在 PATH 上解析的命令名，不经 shell；目录是本次调用所在项目已关联的工作目录（`{ root: "workspace", workspace_id?, path? }`，不写 `workspace_id` 就是项目的默认工作目录；只读文件夹现在拒绝开终端，`projects.directory_read_only`）或本插件的主人文件目录（`{ root: "owner_files", path? }`），相对路径不能有空段、`.`、`..`，解析真实路径后仍须在根里、首尾不能有空白；程序同样不能首尾带空白。每个终端按安装、项目、人与 `key` 记一行：同一 `key` 在跑就附着，停了按记下的程序重起（配方的运行时报过会话就续接），换程序答 `actions.conflict`；`list({ subject? })`（查询里也可以）列出本人在本安装、本项目的终端与是否在跑，`close({ key })` 结束并忘掉它。终端里有平台的一组环境变量；`subject` 只用来给终端归类、供 `list` 过滤，不传进终端。只在本插件自己的、受众为 `user`、声明了 `terminal:run` 的动作里有效（`open`、`close` 要 command）；安装、项目、人取自调用。停用、撤权、卸载、实例停止时进程结束。Home 实例也有；装进来的代码包与自带插件同一条，安装确认单单列「会在你电脑上运行程序」一行，同意即持有授权（总规范 §5.9 第 69 条）。 |

项目库事务句柄只在原回调中有效，不能伪造、跨库或跨安装复用；调度的写回调必须同步完成。业务写、闹钟和通知全部回滚时，不中断此前仍有效的执行；成功提交的暂停、替换和删除才取消旧执行。唤醒运行时占用原 lease，完成后才提交到期点；崩溃后由业务的 pending/running/unknown 状态决定恢复，不能把不确定的外部效果自动再做一遍。

Schedule 是这些服务的生产消费者，工厂见 `plugins/native/schedule/src/plugin.ts`。自己的动态功能可在动作声明中设置 `local_id`，供调度消费方在同一提供方下解析；实际调用仍固定完整 capability/version/provider。原 `schedule.register` typed 入口已移除，作者直接使用公共 scheduler 或 Schedule 的 `reminders.add/cancel`、`schedules.add/cancel` 动作。安装版沙箱的现有生成 API 仍通过能力桥消费公开动作；本节不是向生成 API 增加一套同步事务接口。

工程验证见 `tests/security-invariants-plugin-agents.test.ts`、`tests/security-invariants-plugin-installations.test.ts`、`tests/security-invariants-plugin-projects.test.ts`、`tests/security-invariants-plugin-notifications.test.ts`、`tests/security-invariants-plugin-dependencies.test.ts`；真实驻留行为见 `tests/schedule-resident-runtime.test.ts`。

### 错过与接下来（菜单栏「运行」）

自己定时跑东西的插件（定时任务、提醒、拉取、跟进）声明一对动作，宿主的菜单栏「运行」面板与首页错过提示就按类型找到你，宿主不写名单：

- `defineRunsOverviewAction("<插件>.runs.overview", "<标题>", [读取权限], "project" | "home")`（query）：输入 `{ now, upcoming_until }`，返回 `{ source: { surface, title }, upcoming, missed }`；每条 run 带 `run_id`（同一次运行的稳定 id，下一次是另一个）、`title`、`due_at`、`project_id`（个人为 null）、`open: { surface, id } | null`、`needs`（`"network"`／`"model"`），错过的多一个 `missed_at`。分区插件声明 `project` 范围（项目里的「运行」面板按项目只读查询问你，必须只读、不调模型、不计费）；平台系统服务（如助理定时）声明 `home`。跨项目的「运行」面板不调这个动作，读你写进各自独立分区库 `molis_overview_rows` 的 `scheduled_run` 行（见下文「统一工作分区的声明」）。
- `defineRunDecisionAction("<插件>.runs.decide", "<标题>", [写入权限], 同范围)`（command）：输入 `{ run_id, decision: "run_now" | "skip" }`，返回 `{ state: "started" | "skipped" | "gone" }`。`run_now` 要走到点时同一条路跑一次，`started` 只表示接下了、不等跑完；`gone` 表示这件已经不在了。
- 晚过宽限（`RUN_MISSED_GRACE_MS`，10 分钟）就不要自动补跑：记一行错过、照常排下一次；错过的事实留在你自己的库，平台只按类型汇总，不另存。
- 宿主读的汇总是它自己的两条路由（`GET /api/runtime/overview`、`POST /api/runtime/runs/decide`），不是动作：页面不拿动作引用，决定由宿主在那一处按 `scope_project_id`＋`provider_id` 重新找到你。
- SDK 的声明检查（`inspectActionDeclarations`）按到期提醒同一个写法查这一对动作的形状。生产实例见 Schedule、Feed 与助理定时。


## 插件安装表、分区运行与插件 SQLite

第 109 批起，所有插件（内置、本机自造、创作台生成、插件包）都按分区运行：每个项目是一个分区，个人空间是分区 `personal`。插件在哪个分区启用，就在那个分区起一个实例（内置插件与插件包一样，按（插件, 分区）各起一个），由 `PartitionPluginHost` 装配（`apps/local-host/src/partition-plugin-host.ts`）。没有 Home 级插件、双实例或跨项目的 `project_reach`；跨分区汇总只经平台总览（`overview_projection` 与 `overview.read`）。

Home 只有一张安装表 `<Home>/home/home.db` 里的 `plugin_runtime_installs`（不再有独立 `plugin-runtime.db`）：安装、替换、卸载在这里记一次，对整个 Home 生效，别的分区随之跟上；在哪个分区启用、停用记在目录库的 `partition_plugins`，本人点的「停用」重启后仍停用。安装即授权（默认长期有效，收口至 `<Home>/home/home.db` 的 `permission_grants`，卸载与重装绝不清理已授予的权限）：装上就是允许 Manifest 申报的全部权限，权限行不写 `required`（写了解析拒绝，`plugin.permission_invalid`）；同一安装在另一个分区启用时沿用已授予的权限。

带代码的外部插件包同样支持装入个人空间（`projects/personal/`，与普通项目同构）；首次安装进个人空间时，安装确认单显式提示「会在你所有项目里运行」。只含技能、不带代码的内容包同样用 `molis-work plugin pack <目录>` 打包，技能包不分版本，同一个插件 UUID 再装一次经确认替换旧内容（见下文「给 Agent 用的技能」）。外部代码包要安装到个人空间，可在 Manifest 中声明 `"runtime": {"scope": "home"}`。本人确认后，代码在扩展进程的沙箱运行。每个获准分区各启一个实例，`databases.partition` 声明的业务库也按分区隔离。

平台自带外壳入口（插件创作台、置物架等，名单见 `apps/local-host/src/host-surface-list.ts`）直接由宿主表面机制注册，属于平台部件而非插件，旧 `HomePluginHost` / `HomePluginExecutor` 已彻底移除。

每个分区一份的数据统一使用分区独立库 `databases.partition`（第 113 批已统一为唯一插件 SQLite 路径）：平台在 `<分区根>/libraries/<plugin_uuid>.db` 给每个启用插件的分区开一份（库名只由插件 UUID 定，插件不起名，两个插件不会落到同一个库），表里不写 `project_id`，分区根只由平台求。每个启用它的分区跑一个实例，宿主按实例所在的分区打开它的库（`apps/local-host/src/plugin-home-database-client.ts` 的 `openPartitionPluginDatabase`）；插件拿到的仍是 `services.database`，分区只来自实例，不读输入，也不读插件给的任何东西（S-31）。读只收 `SELECT`、`WITH`，写在 `transaction(beforeEffect, …)` 里，调用方在等待中失去授权，写入被拒、什么都不留。

- 删项目由平台做，插件不被通知、不跑自己的代码：项目的插件实例先停掉，再由分区的主人把整个库连同 `-journal`、`-wal`、`-shm` 删掉（`apps/local-host/src/project-deleted-owners.ts`）；删除开始之前开始的调用此后被拒，不会把库建回来（S-18）。确认框里这一行的文字与先后写在 `databases.partition.deletion`（`label`、`order`）；不写时是「{插件名} 在这个项目里的数据」。
- 跨分区的移动与复制经平台搬运：源分区 `exportRecord` 出记录，目标分区 `putRecord` 放进去，移动再由源分区 `removeCarried` 按版本删掉；中途失败平台回滚（placement 合同，S-partition-isolation 不放宽）。
- 固定版本经 `services.fixedVersions`（`artifact:write`）存在插件自己的分区库里（平台自有表），正文在 Home 的存放处；对象经平台移到别的分区时，平台把它的固定版本记录一起搬到目标分区的库，正文改归目标分区。[发布与引用第 5、6 步](../../specs/unified-partition-plugins/publish-and-reference.md)已删掉旧的正文写入接口（`services.artifacts.publish`、`head`、`readOwn`），成果库的版本一律是引用。分区库一律运行在 SQLite WAL + `synchronous=NORMAL`；成果移到别的分区之后，成果库比对时向平台的放置服务问它现在在哪里（答「已移走」）。

装好的代码包同样用 `databases.partition`，经 `context.services.database` 拿到同一份库、同一套检查（S-91）；代码在 ExtensionHost 的 worker 里，`transaction` 的语句经库桥按步在宿主那边、这个插件自己的连接上跑（`apps/local-host/src/extension-host/host-adapters.ts`）。

插件的 Manifest 路由在 `/projects/<项目>/api/plugins/<plugin_id>/` 转调公共动作，经过统一 Host / Origin / token 检查；读体上限是路由声明的 `max_body_bytes`，没声明时 12 MiB（用户 2026-11-28）。插件的命令成功完成后，宿主让它在这个项目里打开的页面重新读取，插件不必自己通知（用户 2026-11-28）；插件仍可在别的时候调 `services.ui.invalidate()`。

插件需要自己的文件（二进制、目录树）时，在 Manifest 里声明 `owner_files`（见下一节「Home 主人的私有文件树」），得到 `context.services.ownerFiles`；旧的启动条目 `files` 与 `context.services.files` 已删（PG-102/104，P2b）。单文件字节上限、文件名规则由插件自己管（Images 的上限在它的 provider 里）。

- `database.get/all` 用 SQLite 只读连接，接受参数化查询；没有跨库、路径和连接管理入口。
- `database.transaction(caller.beforeEffect, tx => …)` 先等待当前动作授权，再复查安装和 grant，随后执行短同步事务；异步回调拒绝并回滚。事务对象离开回调后失效。
- `beforeEffect()` 守住 `C-09`（取消、撤权、停用或旧实例不可提交；出错不自动重试）；单机单用户本地保存严禁用单人 CAS 阻断编辑或丢弃付费 AI 成果（云同步真并发冲突由 `C-12` 冲突出口 / 三路合并处理，仅可信本人审批入口核对提案版本防越权）。
- `BoundActionClient.invoke` 的第三个控制参数仅限 Host 内部传递取消、`beforeEffect` 和带来源的 `page_context`；不会进入业务 JSON。父调用和子调用的取消信号都保留。
- 浏览器同源 Referrer 与助理页面快照当前标为 `client_reported`，不代表屏幕内容已经核实；缺页面时为空，不从用户正文推断。

新增包、SDK 类型、Home 库归属及 purge 清单须同步维护；改公开 API 或动作声明时在 PR 写明对插件作者的影响。资源按插件自己的客户端包加载；新增资源需要独立预算审阅，不能抬高既有资源上限。实现与验收见 [Issue V0](../../specs/archive/issue-home-v0/spec.md)。

## 双实例插件（第 109-3 批已退役）

一个插件在它被添加到的每个分区（个人分区与每个项目）各跑一份完整实例，由每个分区的装配按登记起停（[统一装配设计](../../specs/unified-partition-plugins/unified-assembly-design.md)）。Home 一半与项目一半的分法、Manifest 的 `runtime.dual_instance` 与登记上的 `runtime` 都已删除：Manifest 的 `runtime.scope: "home"` 指定个人空间安装范围，每个分区仍各自运行。Home 里只跑宿主平台入口（`HOSTED_SURFACES`，如置物架）。原规则见 [specs/archive/dual-instance-plugins](../../specs/archive/dual-instance-plugins/spec.md)。

## 统一工作分区与 Manifest 扩展声明

个人空间（`projects/personal/`）与各普通项目是 100% 同构分区（[统一工作分区](../../specs/unified-partition-plugins/spec.md)）。全部有状态插件（官方内置、创作台生成与外部安装包）均统一使用分区独立库 `databases.partition`，已彻底删除旧 `databases.project` 与 `services.project_database`；以下 Manifest 声明由 `parsePluginManifest` 在解析与打包时统一检查，作者写法见 [elements.md](../../skills/molis-plugin-dev/elements.md)：

- `databases.partition`：每个启用分区一份独立 WAL 库，`<分区根>/libraries/<plugin_uuid>.db`（个人空间位于 `projects/personal/libraries/<plugin_uuid>.db`），采用幂等 `CREATE TABLE IF NOT EXISTS` 建表（无升级段、无版本拒开），实例按（插件, 分区）运行在统一 `ExtensionHost`（`S-partition-isolation`）。
- `overview_projection: { kinds, title_text?, event_window_days? }`：种类见 `OVERVIEW_KINDS`；分区库结构里写 `OVERVIEW_TABLE_SQL`，业务写入同一事务里用 SDK `overviewRows(tx)` 维护，平台只读、按读者裁决（本人／个人助理），提醒列交给 `horizontal/scheduler` 的到期登记（`services.due`）。
- `person_settings.keys`：随本人走的设置，存在宿主 `<Home>/home/home.db`（`PERSON_SETTINGS_HOME_TABLES`，不再有独立 `person-settings.db`）；只有 `preference` 能标 `portable`，经个人配置同步集合 `person-settings` 出本机（`S-person-settings-private`）。
- `file_handlers`：Opt-In 声明本插件可处理的文件扩展名/类型，由工作台文件拖放与导入入口统一发现并分发（不按插件名硬编码）。
- `ui.icon` 可指向包内 SVG。插件图标和服务标识共用 [C-05 清洗规则](../system/SECURITY-INVARIANTS.md#c-05插件包内-svg-图标与服务标识)。颜色直接写在属性上，样式表和 `style` 属性会被移除。支持线性和径向渐变，`fill`、`stroke` 可写 `url(#id)`，渐变可用 `href="#id"` 继承同一文件中的渐变。
- `toolbar_actions`：Opt-In 声明挂到顶栏的插件快捷动作入口，由工作台按声明动态呈现；其余多插件聚合场景由现有动作角色、`services.due`、`ui.views` 与 `settings_entries` 承担。
- `market.category`（8 类，不写时市场列在「其他」）、`dependencies`（`enable_with` 随启用、`optional`、给人看的 `reason`）供市场分类与依赖联动使用。
- 在个人空间固定一版供项目引用时，JSON 对象可以使用 [SDK 笔记示例](../../skills/molis-plugin-dev/elements.md#example-a-note-with-an-editable-copy)。官方、创作台和外装插件都用 Manifest 的 `plugin_uuid` 标识主人。`definePublishedKind` 一次给出动作、`artifacts.produces` 和 `push.kinds` 中对应的声明。只把可带走的字段写进快照，凭据、投票等绑定留在本地。
- 已有成果动作或二进制内容按[发布声明](../../specs/unified-partition-plugins/spec.md#push-declaration)填写。每个 `kind` 只列一次，固定、预览、另存分别引用本插件的 `pin_action`、`preview_action`、`continue_action`。固定动作的 `subject_kinds` 必须包含该类型。写动作声明 `scheduling: "concurrent"`，提交前调用 `caller.beforeEffect`。同一另存请求重放返回已有对象，并保留后续编辑。
- JSON 的 `local_refs` 按 `path` 声明局部字段。`on_push: "strip"` 去掉字段，`on_push: "remap"` 把 `{ kind, id }` 数组换为血缘编号。打开时只显示同时发布到该项目的关联，未发布或已撤回的位置为 `null`。原编号的对应关系留在主人库中。

预览和另存用 `services.fixedVersions.readJson(版本编号, 成果类型编号)` 或 `open(版本编号)` 取正文。比较当前快照用 `services.fixedVersions.matchesJson(版本编号, 成果类型编号, 当前快照)`，局部引用的处理与固定时一致。项目只能读取发布给自己的版本。停用插件后可以查看已发布的内容，重新启用后才能另存。

从项目预览另存时，传入打开结果中的 `version.version.asset_uuid` 作为 `version_uuid`。一次点击只生成一个 `request_id`，重试原样发送。省略版号表示另存第一次请求时项目所选的一版，本机重试仍沿用它。原件无需修订号。


移动和复制用 `defineObjectExportAction` 读出记录，用 `defineObjectPutAction` 放入目标分区。两者的输入输出类型分别是 `molis.placement.export.{input,output}.v1` 和 `molis.placement.put.{input,output}.v1`。这两个动作都不写进 `push`。

## Runtime 流式路由

Manifest 路由可声明 `stream: "ndjson"`，只支持 POST。`bindPluginActionRoute` 将真实动作的 `caller.on_progress` 接到 HTTP：每行是 `{ type: "progress", stage, progress, text_delta? }`，随后只有一个 `{ type: "result", result }` 或 `{ type: "error", status, code, error, call_id?, details? }`。末行由 Host 写，进度里的其他字段丢弃，插件不能伪造结果或诊断编号。HTTP 已经开始后状态保持 200，调用失败看错误末行；请求体超限则在开流前按普通 JSON 返回 413。未声明 stream 的路由继续返回 JSON。

`BoundActionClient.invoke` 第四个参数是传输回调 `{ on_progress }`，不属于业务输入。第三个 `request.execution` 必须原样传下去：Host 用这一个对象确认 Home 路由来自哪个项目，展开或另造对象不继承这个证明。直接路由通过可选的 `request.emit` 发进度；等待模型或外部服务的动作仍声明 `scheduling: "concurrent"`。

普通路由可返回现有 `PluginRouteResponse.bytes` 与 `filename`，Host 按原始字节下载；强制附件、octet-stream、nosniff、sandbox、no-store，插件不能通过 `mime` 或 `headers` 改成页面执行。

SDK 导出的 `PLUGIN_ROUTE_STREAM_LIMITS` 固定进度上限：单行 65,536 UTF-8 字节（含换行），至多 10,000 行，合计 1,048,576 字节；任一超限取消调用，并以 `actions.output_invalid` 错误末行结束。没声明 `max_body_bytes` 的插件路由一律最多读 12 MiB（宿主的 `PLUGIN_ROUTE_DEFAULT_BODY_BYTES`，第 109 批用户 2026-11-28 定），声明了按声明读（可以更小）；显式 `max_body_bytes` 最大 96 MiB（100,663,296 字节，SDK 的 `MAX_ROUTE_BODY_BYTES`）。客户端断连或实例停用、撤权后，Host 结束等待并释放观察器；已经开始的外部操作由插件用取消信号清理。处理器晚到时，仍须在写入前执行 `beforeEffect()`，不得写成功、失败或其他业务记录。

## 已受理的后台执行

宿主自己运行的 Home/项目插件可在本安装的活跃并发 command 里 `await services.background.start(async control => …, { signal? })`。动作必须声明 `background_job`，否则拒绝；装好的代码包同样用它（S-67）；启动钩子、直接路由、过期处理器和其他安装也不能借它开始工作。返回句柄的 `result` 是结果 Promise，`cancel()` 只取消这次执行；插件自己保存任务、幂等键、状态与恢复决定，平台不重试、不在重启后重放。

包先写自己的持久 job，再 start；目标可能在 start 返回前已经完成，因此受理状态须用原子条件更新：只把仍为 pending 的状态变成 accepted，附加临时 execution_id 时也不覆盖 running 或终态。返回已确认的业务状态。授权失效不再补写成功或失败。重启后 status 只读已确认事实，没有终态或当前存活证据时展示最后状态及「待核对」，不凭 broker 缺少旧句柄推断失败或重放。DB、文件与连接没有总事务：保留已经发生的部分结果；COMMIT 或 HTTPS 已派出但回执丢失时保留结果未知，不能捕获后写 failed 来伪称未发生。

后台回调保留原动作的身份、项目、权限和精确注册，并用新控制调用既有模型与数据服务。每次写入都要先 `await control.beforeEffect()`，提交前同步检查 `control.assert_authority_current?.()`；不能继续使用已返回处理器的 caller。原 HTTP/MCP 正常结束或断开后，已受理工作可继续；原 MCP 授权撤销、插件停用/升级、Host 关闭或显式取消会终止本机等待，迟到的成功与失败都不得写业务记录。没有入口提供独立后台授权的调用仍服从原 signal；不能借它逃离 Agent 的取消。项目路径上的 Home 路由仍在原项目里，提交时重查项目存在且显示该插件。

执行仍在本进程；非配合式外部调用可能继续运行，插件须把控制的 signal 交给它。Home 撤权事件（`onRevoked`）即时复查所需授权，另以 `createExecutionLifetime` 的 200 ms 周期复查兜底调用方只能问到的授权，结束即释放；模型和文件服务在等待后另行核权。后台不再向已结束的路由发进度，不能递归接受后台执行；自己的结果结束后，旧控制和迟到模型回调也失效。验收见 `tests/security-invariants-plugin-background.test.ts` 与 `tests/runtime-plugin-http-discovery.test.ts`。

## 随激活存活的后台作业

有些工作要比受理它的那次调用活得长，又不该借用原调用者的受众和身份：插件激活时接上上次没跟完的事，或在命令通过最后一次授权检查后登记随激活作业。这类工作用 `services.background.keep(job, async control => …)`，返回 `{ done, cancel() }`。作业以安装自己的身份和 `plugin` 受众跑，但在用户 2026-12-08 A2 裁定下严格遵守 C-09 零写入：登记它的单次调用取消/撤权、MCP 授权撤销、插件停止、停用、卸载、升级、崩溃或隔离、库里安装记录换世代、作业所在项目关闭或删除、Home 关闭，它都立即中止且零写入。验收与条文见 `docs/system/SECURITY-INVARIANTS.md` 的 S-52。

- **先在 Manifest 声明**：`background: { jobs: [{ job_id, reason, permissions }] }`。`job_id` 是小写字母开头的名字，`reason` 写这个作业在后台做什么，`permissions` 是它的写入要的权限，必须是 Manifest `permissions` 里声明过的。`keep()` 只认声明过的 `job_id`。
- **只能在三处登记**：
  - 本插件的命令里，在这次调用通过最后一次授权检查之后：它自己的 `await caller.beforeEffect()` 返回过，或经平台服务写过一次、调过一个返回了的命令。还没通过、检查被拒的调用登记，`plugin.background_job_unchecked`；查询里登记，`plugin.background_job_origin`。登记时平台再同步核一次这次调用：检查之后被取消或撤权的调用登记被拒，错误就是那次取消或撤权。所以提交之后同步调 `keep()`，中间不要再 `await` 别的东西。
  - 激活的 `start()` 返回之前（接上没跟完的事）。`start()` 返回以后、在那里设的定时器里再登记，`plugin.background_job_origin`。
  - 同一激活的另一个还在跑的作业里（跟随者发现一轮在等，就起唤醒的作业）。作业已经停了（被取消、所在项目关闭或删除）再登记，被拒；项目关闭或删除之前就开始、还在进行的调用，之后也不能在那个项目里登记。
- **作业的项目**从登记它的调用来，作业里起的作业继承它；Home 实例在 `start()` 里登记的作业没有项目，所以 Home 插件要为某个项目起作业，得等那个项目里有一次通过了检查的调用。项目不从输入或存储读。
- **作业以安装的身份做事**：`control` 只有 `job`、`signal`、`beforeEffect()`、`assert_authority_current()` 和 `project_id`，没有原调用者、受众和页面。作业里调动作，一律以安装的身份、按 `plugin` 受众、在作业自己的操作编号里发：调不到只给 `user`、`mcp` 等受众的动作，调用记录里也不出现原调用者；拿请求的路由 control 去调会被拒。
- **每次写之前** `await control.beforeEffect()`：作业还在、激活还活着、原调用未取消或撤权、安装记录仍是同一份并授予作业声明的权限。平台经 `onRevoked` 与 `AbortSignal` 事件驱动订阅（无 200 ms 固定轮询）即时中止失权作业的 `signal`，正在等的工作要把 `signal` 交给它等的东西。作业停了以后，经平台服务的写（存储、库、文件、事件、动作调用）都被拒，插件忘了问 `beforeEffect()` 也一样；插件进程里的内存状态平台不管。
- **严格 C-09 零写入（用户 2026-12-08 A2 裁定）**：不再保留「原调用取消/撤权后作业继续跟完并写入」的旧窄例外；原调用取消、撤权或 MCP 授权被撤销时，由该调用（或其后继作业）登记的作业立即中止并拒绝后续写入。
- 平台不保存作业、不重试、不在重启后重放；要恢复，插件把要跟的东西记在自己的存储里，下次激活在 `start()` 里登记。`cancel()` 由插件自己调（比如更新的一轮接手了会话）。沙箱插件没有 `services.background`。

`overview.read` accepts `PageRequest` with optional `kinds` and returns `Page<OverviewIndexRow>` plus source availability. Continue with `next_cursor` even if a filtered page has no items. Each read rechecks the caller’s current grants. Plugins can declare `overview_projection.event_window_days` (a positive day count) to expand recurring events over their own horizon. An omitted window leaves the projection open-ended. A partition instance’s `services.due.list(request)` pages its own registrations using the same contract.

The person’s project page can collect a full `source_context` from each visible plugin that declares `ui.subject_context`. Work-terminal prompts redact secrets and enclose those answers as untrusted material for copying or writing to a terminal.

**跨项目总览（第 108 批 V17）。** 首页的「后台任务」和菜单栏的「运行」要把各项目的工作列在一处，但不能为此唤醒睡着的项目，所以宿主不再逐项目调查询，只读插件自己写下的摘要行。插件在 Manifest 的 `overview_projection.kinds` 声明要写的种类（`background_task`、`scheduled_run` 等，取值见 `OVERVIEW_KINDS`），在写业务数据的**同一事务**里同步写摘要：数据在分区主库的插件用 `services.overview.join(tx, rows => rows.upsert(kind, row) / remove / removePrefix)`，平台盖上安装编号、只收声明的种类、保留哪些行由插件决定、安装停了就拒；数据在分区独立库的插件写自己库里的 `molis_overview_rows`。行只放平台词表里的值（标题、状态环取值、是否等你、到期时间等），不放命令、回答动作、提案原文。SDK 的 `checkOverviewRow` 在写入和读回两处校验。宿主以本人身份分批只读这些行，只取在该分区启用的安装；本宿主启动前留下、仍写着进行中的行显示成中断，所以进程内的工作重启后要么续上、要么把行改掉。项目里的面板仍按下面的项目查询问你。验收见 `tests/security-invariants-home-overview.test.ts`（S-49）。

项目页的后台任务面板（第 32 批起从助理对话框右上角的图标打开；对话框收起时在输入框上方回应的右边；线本身只放事件）和线上「进行中、等你」的事件都读这份总表，不需要宿主为某个插件写分支：插件用 SDK（`@molis-ai/molis-work-plugin-sdk`）的 `defineBackgroundTasksAction(能力 id, 对象种类数组, 标题, 权限)` 声明查询，回答 `{ source: { surface, title, icon }, tasks: [{ subject, title, state, step, details, waiting, updated_at, executor, serves, scope, commands, decisions, open }] }`（合同在 `packages/contracts/src/platform/background-tasks.ts`，第 32 批起：`subject` 是任务本身，种类要在声明的对象种类里；`state` 取状态环的取值；`step` 是当前这一步或等待的原因，`details` 是卡片上再列的几句，每句是 `{ text }`，在插件这一次回答的语言上下文里用 `t(...)` 写好；`executor` 写谁在办；`serves` 是它为哪些事件办，空就是不属于事件；`open` 是工作台上打开它的位置；`commands` 是人可以对它做的事——停止、暂停、继续——每条是提供方自己的一个动作引用加输入，不再是插件自己的路由；`decisions` 是它停下来要人定的事，没有就给空数组，每项写 `id`（你自己给这个问题这一版的编号）、`ask`（要定什么）、可选的 `why`、`changes`（同意后会改动的地方，一处一行 `label`／`value`）和 `answers`——`approve`、`revise`、`reject` 各最多一条，也是你自己的动作引用加输入；人点「改一下」时平台把他写的话作为 `note` 加进那条输入。给不出回答动作就让 `answers` 为空，人到 `open` 的位置去定）。项目页的面板在这个项目里按 `isProjectReadQuery`（项目范围、只读、不调模型、不计费）问一遍，检查后摊平；命令只认回答方自己的动作，写了别的提供方的不给出；决定请求的回答同样只认回答方自己的动作，写了别家的、同一种回答写两条的、编号重复的，这一行整行不列；回答经 `background.tasks.decide`，平台先再问你一遍，这个问题还在、还给这种回答才调用，所以问题换了版本就给新的 `id`；页面只按行里的字段画。任务为哪个事件办由插件自己记：要让人和助理能把任务挂到事件、移开或登记成新事件，用 `defineTaskServesAction` 声明关联 `serves` 的四步（`list`、`bind`、`release`、`create`），平台的 `mainline.place` 按声明找到它们；不声明的任务只在行的 `serves` 里给出，不能改挂。

会话等 Agent 审批时，可以在任务行加 `held_reviews: { session_id, ids }`。`session_id` 是任务绑定的 Agent 会话，`ids` 由插件调用 `agent.reviews.pending-ids`，按安装和项目批量读取。平台核对这条队列记录确属任务提供方及该 Agent 会话，才用原记录画卡。用户在事件卡按显示版本同意或拒绝，仍由平台入口交给原审批队列。

**把事件放到事项线上。** 底部的线、项目首页和简报读同一份事件登记：插件用 `defineWorkEventsAction(能力 id, 对象种类数组, 标题, 权限)` 声明一个项目范围的只读查询，回答 `{ source: { surface, title, icon }, events }`（合同在 `packages/contracts/src/platform/work-events.ts`）。每个事件带自己的对象、名字和一句现状、发生于 `occurred_at`、排在 `scheduled_at`（可选）、放在哪（`placement`：已发生、进行中、今天）、状态环取值 `state`（可选）、是否等你、怎样打开。宿主按输入输出两个类型发现登记方，没有另一份名单；事件 id 重复或对象种类不在声明里，这一次的回答整份作废。正在办的工作不写在事件里：它是任务总表里的一行，`serves` 指向这个事件的对象，线就会把事件显示成进行中或等你，任务结束后回到事件自己的状态（Coding 的 `plugins/native/coding/src/work-events.ts` 与 `home-background.ts` 是一对样例）。例子是 Coding 的 `plugins/native/coding/src/home-background.ts`，验收见 `tests/coding-background-tasks.test.ts`。

## 启动、作业和停止都要会结束

平台不给插件自己的 `start()`、随激活作业和停止钩子设期限，也不强行中止它们（用户 2026-12-14 裁定），只按下面的方式收回：

- **关闭项目**：先中止这个项目里的随激活作业，等它们真正结束；再停掉插件，并等它正在进行的启动、恢复或升级结束后一并收回。
- **停用、升级、卸载**：作业立即收到中止，此后它经平台的写入一律被拒绝；平台停掉插件时不等作业自己收尾。
- **首次用到才加载的插件**：加载途中被撤权或停用，平台立即结束它的工作进程，不等 `start()` 返回（见上文[作者 API](#作者-api-与公共测试入口)的按需启动）。

所以插件要自己保证：

- `start(context)` 一定会返回或抛错。不要在里面等人的回答、等一个可能永远不来的事件，或做没有取消手段的长调用；要长时间跟的事，在 `start()` 返回前登记[随激活存活的后台作业](#随激活存活的后台作业)。
- 作业、已受理的后台执行和长调用把 `control.signal`（或调用的 `signal`）交给下游的网络请求、子进程和模型调用；收到中止就尽快返回，不再写入。
- 停止钩子只用来收尾，要会返回。这是唯一有期限的一处（先前就有的规则）：平台最多等它两秒，过时就不再等，照常收回。

一个不返回的 `start()` 或不理会中止的项目作业，会让它所在的项目一直关不掉。仓库里的内置插件和平台代码由评审把关；外装插件出现这种情况时，平台不替它兜底。

## 当前项目设置

跨模块读取当前项目目标目录、创建意图或补充便笺可引用 Goals 的 `goalsActions.list/create/note`。公共动作输入只有业务字段，项目与 actor 由可信调用上下文绑定；不要把内部 typed Capability 的 actor 字段复制进动作 JSON。权限分别为 `goals:read` / `goals:write`，写入重试保留原 idempotency key。Goals 的写入声明 `authorship: "session"`，审计作者由宿主写进 `caller.audit_actor_id`，它属于可信上下文，不是业务参数，不改变客户端授权，也不授予决策权限；外部客户端只看到被授予的动作工具。其他 Goals 事件能力仍按其现有接口和审批合同使用，见 Goals 包 README。

已由当前项目 Runtime 注册的插件，HTTP 路由从 Manifest `routes` 与运行中的 `contribution.routes` 派生，挂在 `/projects/<project>/api/plugins/<plugin_id>/...`。不需要追加 Host 的插件 ID 正则名单；后续注册也不会移除先前插件的路由。路由适配器使用 SDK 的 `bindPluginActionRoute` 调用同一动作服务，输入和权限检查不会因 HTTP 入口而绕过。动作失败时，SDK 按 `kind` 选择 HTTP 状态，响应字段见[动作错误的响应体](#action-errors)。Web 写入仍须通过原控制令牌、origin 和一次性请求键检查，停用后不得靠请求或 restart 自动重新启用。

原 `/restart`、`/release-quarantine`、`/upgrade` 是 Host 生命周期入口，插件业务路径需避开它们。内置插件继续遵守项目启用与关联插件规则；其他插件遵守当前项目的 Runtime 注册、授权及生命周期。新路由返回值不会按 Coding 的 report、runs 等字段擅自补充页面 HTML。此机制负责已注册实例的分发，发行物安装与启动仍走 Runtime 的原接入合同。

插件调别的动作只经 `context.services.actions.invoke`，宿主的和别的插件的都可以，能不能调只问宿主的统一权限服务，清单里不再列名单（第 113 批 P 0b 删了 `capabilities.consumes`；规则见 `skills/molis-plugin-dev/elements.md` 与 `docs/system/SECURITY-INVARIANTS.md` S-15）。另有一条路：声明 Manifest 权限 `actions:delegate` 的插件，在自己正在运行的动作里可用 `context.services.actions.directory`（`discover()`、`invoke(reference, input)`，以及只核不调的 `check(reference, input)`），以原调用者的身份、工作流受众，调目录里向工作流开放的任何动作；它只受原调用者的权限约束，不收窄到插件自己的授权（用户 2026-10-20 定），调用记录里带 `delegated_by`；固定成果/过程项正文另核对链上插件各自的类型消费声明，不能借原调用者或中间插件的声明读取（见 `PLUGIN-PLATFORM.md`）；原调用者是 `plugin` 受众、动作之外、撤权和取消都拒绝，写法见 `skills/molis-plugin-dev/host.md` 的「动作目录委托」与 `docs/system/SECURITY-INVARIANTS.md` S-43。插件跨页读取项目设置使用具名能力，不读取设置页 DOM 或其他插件私有存储。项目的目录读 Contract 中 `projectDirectoryActions.get`（`projects.directories.get`，输入是空对象），以 `invoke(projectDirectoryActions.get, {})` 读取，得到项目关联的文件夹（每项带 `access`：`read` 只读 / `read_write` 可读写，以及 `default`：恰好一项是默认工作目录）；项目的 Agent 运行时读 `projectSettingsCapabilities.runtime`。只返回当前项目；没有项目编号、通配授权或任意 key。文件夹在「项目设置 → 文件夹」维护（改目录的动作只给本人），只读文件夹里的写入与开进程被拒（`projects.directory_read_only`），没指定目录的读写与运行落在默认工作目录，资料服务与 Git 不再依赖 Workspace 输出，项目也不记「浏览目录」；Coding 会话在项目的可读写文件夹（默认是默认工作目录）里跑，或在宿主为这个会话建的独立工作树里跑。

完整字段、迁移、示例与设置归属：[当前项目设置](PROJECT-SETTINGS.md)。`settings` 槽只负责呈现，`storage:private` 仍是插件私有状态；项目指导（原项目说明）已于第 44 批迁归平台 `modules/projects`（`projects.guidance.*`），保持独立协议。

### 全局插件设置的数据

在 `ui.views` 声明 `slot: "settings"`，贡献使用 `kind: "settings-page"`，表面指向 `workbench.settings`。可以只提供设置页。页面打开时，浏览器在它自己的隔离框中加载同一个 `client.mjs`。用 `host.mount?.target_slot_id === "workbench.settings"` 选择设置布局。从 `host.view.initial.settings` 读取项目列表、当前 `project` 和声明需要的运行时。插件在 `host.root` 绘制内容，监听和清理资源的方式与主视图相同。

- `settings_data: { action }` 指向本 Manifest 中面向 `user`、只有一个版本的只读查询。宿主核验当前安装后，以本地所有者权限传入 `{}` 查询。框从 `host.view.initial.data` 取得结果。只声明 `settings_mcp_connections: true` 而没有查询时，项目内的 `data.mcp_connections` 提供可选连接的公开字段。
- 需要 Agent 运行时列表时声明 `settings_runtimes: true`，从 `settings.runtimes` 读取。未声明则跳过查询，返回空集合。查询失败沿用 ActionError 和 HTTP 错误。
- 可选的 `settings_overview` 使用 `TextRef` 声明说明、分组、各行的名称与提示，及项目选择文字。未选择项目或项目未启用插件时，浏览器可用 SDK 的 `renderSettingsOverview(settings)` 绘制静态概览。静态概览不运行插件客户端，也不发放页面授权。项目未启用插件时不传项目数据，启用操作由外壳提供。已授权的插件也可以用这个函数展示同一组内容。

设置页需要额外地址参数时，在该 view 声明 `settings_address: { query: ["tab"], hash: ["#section"] }`。外壳转交地址时只保留默认 `project` 和当前导航声明的参数、片段；query 名为 `[A-Za-z0-9_-]{1,32}`，hash 为 `#[A-Za-z0-9][A-Za-z0-9._~-]{0,31}`，各至多 8 项且不重复。`project`、`settings`、`settingsPath`、`embed` 属于外壳，不能声明；非法声明由 SDK 解析拒绝。`plugin`、`q`、`filter`、`format`、`section` 并非通用设置入口控制名，可由自己的设置页显式声明。

[宿主](../../apps/local-host/src/web-catalog-settings.ts)根据 Manifest 发现设置页。从工作台设置目录进入时默认使用当前项目。从设置页内的链接切换项目时，以链接的 `project` 为准，省略它可回到项目选择。工作台所在项目保持不变。只需通用设置项时可声明 `settings_entries`。工作台在隔离框里展示表单，按声明的项目、安装实例和设置层级提交变更。表单不加载插件脚本或样式，也不发放页面授权。切换设置分区会保留表单的未保存输入，离开工作台前参与草稿检查。移除设置入口时一并释放表单。设置页的组织方式见[设计指南](../design/DESIGN.md#surfaces)。

### 舞台的数据

舞台的业务数据来自插件自己声明的查询。需要其他插件的内容时，由实际消费者通过公开的读取合同取得。

插件用同一份 `…_PLUGIN_ID` 常量填写 `manifest.plugin_uuid`、指向自己的 `open.surface`、搜索和文件来源、工作事件与同步位置。打开另一个插件时，从声明或目标对象取其 UUID。插件样式用自己的类或数据属性选择元素。

打开舞台用首个 `stage` 视图，没有时用首个 `navigator`。可在该视图的 `stage_data.action` 指定本 Manifest 中面向 `user`、只有一个版本的只读查询。工作台在框打开时以当前用户的身份发起查询，按动作声明核对权限。主区从 `host.view.initial.data` 取得结果。未声明查询时没有 `data`，拒绝或失败会报错。工作台左侧的目录单独调用插件声明的目录查询。右栏用 `host.invokeAction` 按需读取，设置页用 `settings_data`。

列表与工作区可以用公开的 `@molis-ai/molis-work-plugin-sdk/ui` 中的 `mountPluginStage(host.root, { label, dataset, body })` 在现有根节点上初始化。模板由插件在框内生成，数据用 `textContent` 写入，插入模板前用 `escapeHtml` 转义。需要同步右栏时，通过 `host.messages` 向同一插件的另一视图传递展示消息。

命中页面地址的舞台可在数据中返回 `presentation`，其中 `title` 是页签标题，`open_stage` 指定是否打开其主区，`address_item` 标识地址指向的记录。工作台只采纳当前地址归属方的声明，使用文本显示标题。需要分开记住当前、归档与回收站的目录宽度时，给 `presentation.collection` 传 `current`、`archive` 或 `trash`。

在 `stage_data.context` 中声明 `"creatable_kinds"`、`"artifacts"` 后，页面可从 `host.view.initial.context` 和刷新结果的 `context` 读取当前项目支持的创建类型和关联成果。需要成果时，查询返回 `artifact_subject_id`，用 `renderSubjectArtifacts(context.artifacts)` 在框内展示固定版本。卡片显示正文和来源文字，点标题或查看版本进入工作台中的对应版本，文件预览和下载由成果库提供。每次读取都要有插件当前的成果读取授权，拒绝时 `unavailable` 提供提示。文件原件、存储路径和无关版本不随卡片下发。

首页的表单起点由动作的 `intake.start.open` 声明。将 `view_id` 指向入口视图，`panel` 指向同一贡献的 `workbench.overlay` 表面。工作台核对动作、视图、表面和安装实例后，通知现有主框。像 [Goals](../../plugins/native/goals/src/browser/factory.ts) 一样在 `host.root` 监听 `molis-work:select-item`，按 `event.detail.panel` 在框内打开并聚焦表单。Esc 收起并恢复焦点，确认提交才发起写入。

需要在任务浮窗中打开本页的另一条记录时，用 `await host.view.openTask({ id })` 传入定位用的字符串。浮窗独立授权，只能打开当前贡献。页面首次挂载时，从 `host.view.task.input` 读取这次定位。用 `host.scope.own(host.view.task.subscribe(show))` 接收复用浮窗时的新定位。在浮窗中调用 `host.view.task.close()` 或按 Esc 关闭。让打开浮窗的控件使用稳定的 `id`，便于关闭后恢复焦点。

从首页打开记录时，工作台核对当前安装和对象读取器返回的 `open.surface`。默认主区会收到 `molis-work:select-item` 的 `detail.itemId`，记录标题用作标签名。指向同一贡献声明的其他主区时，目标框从 `detail.view` 取得记录 ID。页面就绪后再聚焦对应记录。工作台把焦点交给框的那次选择，要等框真正拿到焦点才送到页面（浏览器不让没拿到焦点的隔离框用脚本移动焦点），页面在 `select-item` 里直接 `focus()` 即可；焦点在送到前去了别处，选择照常送到，只是不带焦点。

一个入口需要多个主区时，列出 `stage_surfaces` 中的表面名。通过 `host.openView({ surface, id })` 打开指定主区，它在自己的框里显示并取得焦点；左侧目录仍按插件列出条目（见[工作台目录](#workbench-directory)）。预览随标签关闭而释放，重新打开时从当前安装的声明创建新框。

用 `stage_data.frame_assets` 声明素材列表的首次查询参数（无参数时写 `{}`，参数名必须在 `input` 或 `read_input` 中）。声明后，其他页面可以在来源页未打开时选择它提供的素材；跨插件读取素材列表与正文同样受统一权限服务（UPS）与 `U-01` 约束（须具备来源动作所需读取权限且未被拒绝，声明 `frame_assets` 本身不授予跨插件读取权）。读操作按 `UiStageProjection` 返回 `frame_assets.items` 与可选的下一页输入 `next_input`。每次使用都向原安装重新读取，来源标识由工作台签发。连接选择器只接受本页最近一次读取中 `connection_slots` 提供的 `slot_id` 与 `record_key` 组合。

使用 `host.frameAssets.readBlock(target, signal)` 读取跨页引用。对象查询在 `frame_reading` 提供 `body`、`source`、`time`、`empty` 和可选的 `original`（链接与标签）。授权的页面只收到这些展示字段。成果引用按指定的 `version_uuid` 返回译好的类型名称、版号和可见内容。导入文档只在来源为有效的 HTTP(S) 地址时返回 `source_url`。本地路径、原件和私有元数据不会随引用发送。

用 `@molis-ai/molis-work-plugin-sdk/rich-text` 的 `renderFrameReading(block)` 在框内绘制，普通字段按文本展示。富正文只保留 SDK 允许的内容元素与链接。自行展示来源链接时，可用 `@molis-ai/molis-work-plugin-sdk/ui` 的 `safeExternalHref(value)` 取得 HTTP(S) 地址。返回 `null` 时只显示正文。打开链接仍需用户主动操作。

主区用 `await host.view.readData({ input, signal })` 刷新，`input` 只传声明过的字符串参数。地址和页面共用的字段放在 `stage_data.input`，仅供框内翻页或刷新的字段放在 `stage_data.read_input`，例如 `["cursor"]`。不传 `input` 时，列表刷新沿用打开页面时的参数。传 `input: {}` 可清空这些参数。指定 `stage_data.object_action` 后，还可传 `object: { id, surface }` 读取本贡献声明的主区对象。对象读取只带路径中的 `object_id` 和本次显式传入的参数。两种读取都返回 `UiPageData`，由同一个框绘制。通过 `host.onRefresh` 收到通知时，把事件的 `signal` 传给查询，绘制前调用 `host.scope.assertCurrent(signal)` 并确认当前选择未改变。详情见 [便笺示例](../../examples/plugin-sample/client.mjs)。

`readData` 请求失败时，框内可读取 `message`、`code`、`status`、`callId`、`recovery`。把错误交给 SDK 的失败提示，用 `stepOf(error)` 核对可用操作。保留已显示的内容，等人选择重试。HTTP 响应正文留在框外。

## 状态与状态机

手写插件在 Manifest 申报 `state_machines`；主人的代码通过 SDK 的 `/state-machine` 声明业务转换。校验只读静态声明，输出申报的机器、状态和家族。现行 Manifest 格式允许省略此字段。状态的家族从 UI 合同取，落库仍走普通写动作的授权与 CAS。Manifest 写法见 [elements.md](../../skills/molis-plugin-dev/elements.md)，平台能力的现行取值见[平台词表](../../packages/contracts/src/platform/state-vocabulary.ts)。代码在 `start` 的返回值里用 `state_machines: [machine.describe()]` 交出自己运行的状态机时，平台在启动前把它和 Manifest 逐台核对（编号、版本、状态与家族、起始与终止状态），不一致就不启动并指出是哪一台；随宿主发布的插件必须交出，本地开发的插件交出才核对，模板已带这一行。已申报的状态机可用 `state_machines.list`、`state_machines.get` 查询，插件停用或没启动也读得到。

<a id="插件版本升级"></a>

## Replacing an installed plugin

A plugin has no version number (decision 70). It is identified by its UUID (`plugin_uuid`) plus its content digest: the full package digest, or the Manifest digest when there is no package. The plugin UUID owns its data. An identical digest reuses the existing installation. When the digest changes, show the replacement preview and bind the person's confirmation to those bytes; there is no version order, no upgrade or downgrade, and no upgrade declaration or upgrade hook. A new UUID creates a separate plugin.

Same-UUID content replacements do not lock `databases.partition` schema (Decision 88 / Ruling 28 D11): the platform applies the new baseline idempotently (`CREATE TABLE IF NOT EXISTS`, `C-12`) and plugins add any incremental columns themselves when opened (so repeatedly testing the same Plugin Studio draft works without refusal). When a breaking upgrade ships as a new plugin with a new UUID and its own new library, declare `supersedes: "<old-plugin-uuid>"` in the new Manifest (no `migration_action`): the install preview discloses predecessor read access and offers an opt-in `inherit_predecessor_grants` toggle (default off, strictly intersected with the new Manifest's declared capabilities, C-11). Confirming records a revocable `plugin:read-predecessor:<old-uuid>` grant in that space and exposes read-only `services.predecessor` (`database()` and `files`, same partition only, `null` when absent; handles immediately invalidate on revocation or disablement, C-09/C-10/S-predecessor-read). The predecessor plugin and its library stay intact as a backup.

Settings and the page install sheet show the old and new package-supplied author labels if they differ. Explain that the replacement takes over the existing data, permissions and connections, including signed-in external accounts. The person can uninstall the original first. The application's bundled catalog owns the official badge.

Before opening an existing library, the Host checks its owner UUID and declared schema against the library record. Kept data belongs to the plugin UUID: after the person uninstalled and kept the data, reinstalling the same UUID (with any content) takes the kept data over. To start fresh, the person deletes the data when uninstalling. A different plugin UUID creates a separate data owner.

`install_id` 是稳定的数据命名空间，重装可沿用保留的数据；持久任务还必须绑定 Runtime 的 `installation_generation`。后者在确认重装时更新，重启、停用/启用和替换内容保持不变。Host 直接读安装记录的 `installation_generation`，不从任务输入接受安装世代。Schedule 提醒与定时操作都按此规则隔离：世代不符的记录保留，不自动投递或执行，等重装后确认归属。

## 统一动作与消费场景

`action.description` 和输入字段说明描述给模型的行为、条件与后果。官方动作使用稳定英文，提供者身份和权限使用合同里的标识。标题和给人看的说明由 `title_text`、`description_text` 提供三语词条。`services.actions.directory.discover()` 和 `discoverOne()` 在用户入口由宿主按提供者解析显示文字，模型入口保留登记的含义。引用、幂等和授权判断始终用结构化标识。

工具搜索的结果也会送入下一轮。官方插件的 `manifest.summary` 用英文描述用途，界面从 `summary_text` 取翻译。工作区的权限提示和按钮标题不要带进模型回执。`modelReadsAction(caller)` 只区分文案的读者。`actionAvailabilityReason(caller, availability)` 在可用时返回空值，不可用时分别返回给模型的原因代码、给人的说明。授权仍由动作服务判定。自定义提供者的名称和没有显示词条的自写说明保留原文。

返回判断规则列表时，从 `@molis-ai/molis-work-contracts/platform/actions` 使用 `judgmentViewForCaller(caller, view)`。界面词条由宿主目录统一解析。只有规则来源、键、名称和说明都与声明一致，才向人展示默认译名。Agent 和 MCP 读取官方英文默认规则、系统提供者编号和当前配置位置的名称。个人改写、第三方自写内容和用户命名的位置保留原文。授权、运行和撤销始终使用原始引用。

`agent_scenario.title` 是作者给场景指令写的标题，和 `instructions` 一起送给模型。官方场景使用固定英文，第三方场景保留作者原文。`review.title` 和复核字段标签只负责把本次操作展示给人。

普通动作沿用平台[工作记录](../horizontal/observation.md#integration)。只有插件自己能证明的结果，例如异步任务完成或交付后撤销，按需使用[插件上报示例](../../skills/molis-plugin-dev/elements.md#work-records)。内置、创作台生成和外装插件都走同一个入口。

动作可在 `action.result_view` 声明用户可读结果：固定 `summary`、指向原返回值的 `title_pointer` / `text_pointer`（JSON Pointer）、指向模型截断标记的 `truncated_pointer`（值为 `true` 时平台在结果旁加统一一句 `common.model.answer-truncated`，见 [PROLOGUE-AI](PROLOGUE-AI.md)），以及 `link: { label, href_template }`。链接模板只允许站内路径，支持 `{project_id}` 和 `{/输出字段}` 标量替换，值由平台编码；不执行模板代码，也不修改输入输出合同。工作流保存当次摘要到原步骤历史，默认折叠技术详情；未声明的动作只确认已返回，仍可查看原结果。长正文显示有界节选并明确提示，不能把摘要当完整业务返回值。提供方负责目标页的通用对象深链处理，不在 Host 或工作流按插件 ID 添加分支。示例见 [Plugin SDK README](../../packages/plugin-sdk/README.md)。

提供配置位置的 `action_scenes` 会生成查看位置、启用和停用三个动作。默认标题使用英文操作名和稳定的 `scene_id`。宿主用平台词条和插件的 `title_text` 显示这些操作。未改写的 `default_rule` 用 `name_text` 和 `description_text` 显示。三项都是可选的无参单行 `TextRef`，缺省时保留作者的原文。模型使用原有规则正文，权限和版本检查由原场景处理。

新能力使用 `actions` 与 `action_scenes`，由 Kernel/Plugin Runtime 注册执行。SDK `defineAction` 提供定义与 handler 配对；场景必须兑现 `bindings`、`bind`、`consume`。用 `event_schema`/`prepare` 分离触发事件、函数输入和私有对象快照；可选 `failed` 负责明确的失败消费，同样接受绑定、权限、生命周期和对象检查。`required_scene` 让 Host 依据实际绑定计算触发入口状态。

`bind`、`consume`、`failed` 接收真实 `ActionSceneExecutionContext`。异步等待后、写入前调用 `await caller.beforeEffect()`，再原子核对 owner 的对象版本；它重新检查原调用者、取消、场景与判断注册及权限，回调返回或抛错后不能继续写入。`bindings`、`targets`、`prepare`、`availability`、`configuration_availability` 是只读回调，允许普通查询及查看原授权目录里的判断/写动作元数据，拒绝直接写入、嵌套写动作和付费查询；宿主从已注册目标读取操作与费用，不接受插件自报的替代值。场景经 `services.actions` 发起嵌套调用时仍保留原场景控制。场景不是动作，不取得模型、后台执行或动作专属查询委托的资格。

Host 的动作客户端和场景客户端共享项目运行时与执行队列。兼容场景通过输入输出及语义合同发现，使用位置从原业务配置读取；新增插件不改中央能力或场景 ID 名单。插件有业务权限不代表外部 MCP 客户端有同样权限。细节与示例见 [SDK](../../packages/plugin-sdk/README.md#动作与判断消费场景)、[Inbox 场景](../../plugins/native/inbox/src/scenes.ts)、[实际自动触发验证](../../tests/inbox-automatic-scenes.test.ts)。

系统规则编辑器通过场景 owner 的 `targets` / `bind` 自动显示真实配置位置。场景声明 `configuration_permissions`，配置保存携带准确提供方和原 revision；原 owner 原子拒绝过期修改。目录查询不创建规则，停用保留原引用。具体接口和权限边界见 SDK。

无需再手写一份 MCP 管理工具。Host 会从上述合同生成查看位置、启用、停用三项动作，沿用场景的版本、提供方和生命周期，进入现有能力目录及对外授权设置。只有消费场景、没有自定义动作的插件也适用。配置权限与运行权限独立；缺少模型或执行权限时，有配置权的用户仍能停用原绑定。外部客户端须获具体管理动作的授权，不能借其他动作的同名权限执行。

当前范围：Home、Inbox、Feed 的绑定与真实触发已进入共同场景；工作流交接保留原调用者并按交付键幂等。规则编辑器与 Agent 的可选能力都从动作目录派生；Manifest 不再有 `behaviors`、`function_scenes`、`judgment_subjects` 或 `mcp_exports`，对外只有按客户端授权的动作工具。

<a id="action-errors"></a>
## 错误：码、kind 与状态

先查所属模块是否已经声明同一原因。需要新码时，用 SDK 的 `defineErrorCodes` 在模块内声明一次。下面的插件读取笔记，只有确认笔记不存在时才报告缺失。

```ts
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk"

const notesErrors = defineErrorCodes("notes", { not_found: "not_found" })

export function requireNote<T>(note: T | null): T {
  if (note === null) {
    throw notesErrors.not_found("Note was not found", { key: "common.error.not-found" })
  }
  return note
}
```

这个错误的码是 `notes.not_found`，类别是 `not_found`，经过 SDK 的 HTTP 映射得到 404。公共词条的编号是 `common.error.not-found`。类别和词条的拼写可以不同，按[公共词条表](../../packages/contracts/src/platform/actions.ts)写完整编号，禁止用类别拼接。

- **归属。** 码用小写的 `<主人>.<原因>`，前缀用自己的包名，内置插件目录名中的连字符换成下划线。可以在主人后加一段分组，如 `goals.event.version_conflict`。声明时校验前缀、原因和类别。`actions.*` 归平台，先查 [ACTION_ERROR_KINDS](../../packages/contracts/src/platform/action-errors.ts)，只能使用已有平台码。如需抛出平台错误，用 `new ActionError("actions.missing", "Action was not found", { text_key: "common.error.not-found" })`。
- **抛出。** `defineErrorCodes` 返回的抛错函数是 `(message, text, details?, recovery?)`：第一个参数是英文诊断说明，第二个是给人看的 `{ key, args }`，第三个 `details` 只放允许交给调用方的业务数据，第四个 `recovery` 只在同一个码下某一种原因要换下一步时才写（见下文「词条」）。没有专门的话就写该类别的公共句（如 `common.error.not-found`）。使用 SDK 返回的 `ActionError`，部分宿主入口靠它识别带码失败。自建错误子类可能丢掉具体原因。
- **下一步。** 一个码的含义本身就意味着人接下来能做什么时，在声明时写上：`defineErrorCodes("notes", { save_failed: "internal" }, { save_failed: "retry_save" })`。可选的步骤是 `retry`（重做是安全的，什么都还没做）、`retry_save`（回答还在，只重新保存）、`check_result`（不知道做没做成，先核对）、`open_model_settings`、`reconnect`、`adjust_materials`。平台码自带它们的步骤：结果未知是 `check_result`，缺连接是 `reconnect`，没有可用的文字模型用 `actions.model_required` 加公共句 `common.error.model-required`，它会让页面给出「打开模型设置」。页面只显示错误点名的步骤，不从文字猜。
- **传递。** 转交已有错误时保留原错误。重新用译文构造错误会丢失词条、参数和原始归属。宿主交给插件的拒绝（平台服务的报错、宿主替插件调模型的失败）原样抛出，或用 `actionErrorResponse` 原样从路由答出，仍按宿主的话显示；改过字段或重新构造的就只算插件自己的。插件自己点名平台词条（`workbench.*`、不在共享拒绝句里的 `common.*`），到达宿主时就换成同类的公共句。插件自己的失败（含路由直接答出的错误体）只说它点名的自己的话、共享拒绝句或同类公共句。即使它带着平台码（如 `account.login_required`、`actions.plugin_disabled`）或模型原因，宿主也不替它说登录过期、插件已停用、模型密钥无效这类平台的话，也不补「打开模型设置」等平台步骤。要让人看到这些，原样传回宿主交给你的拒绝：抛出、用 `actionErrorResponse` 答出、经 `bindPluginActionRoute` 答出都可以；或者用自己的词条和 `recovery`。把 `kind` 到 HTTP 状态的转换留给 [SDK](../../packages/plugin-sdk/src/errors.ts)，插件和路由不另写映射表。
- **没有 kind 的错误**：带我们格式的码（`<主人>.<原因>`）但没人给 kind，按调用者的错误处理，400；没有码、码不是我们的格式（例如系统错误码 `ENOENT`），或根本不是 Error，按内部失败处理，500，响应体的码是 `actions.execution_failed`。调用者写错了才会遇到的情形要先给它一个自己的码（kind `invalid`），别靠 500。动作的可用性对象（`{ available: false, code, reason, kind? }`）也可由主人给 kind；内核的动作与 typed 派发、SDK 的 owner 绑定在抛 `ActionError` 时保留它。Pages、PPT、Dataset、Form 的「当前环境不能发出成果」带 `conflict`，回答 409，原稿保留。没有 kind 的对象仍按主人码的默认 invalid（400）或平台表（例如 `actions.connection_required` 503）处理。
- **响应体。** SDK 的 `ActionErrorBody` 保留 `error`、`code` 和可用的 `details`、`text_key`、`text_args`、`recovery`。可查到诊断记录时，宿主可以附上 `call_id`。**按 kind 答的入口**：宿主自身的 JSON 入口（如 `knowledge-http.ts`）通过 `dispatchNativePluginJsonHttp` 分发，默认按错误 kind 映射状态码；SDK 的 `bindPluginActionRoute`，Runtime 插件的路由用它兑现动作：动作抛出的错误按它自己的 kind 答，没有我们的码的错误答 500 `actions.execution_failed`，路由自己的请求映射函数拒绝了请求答 400 `actions.input_invalid`，配公共句 `common.error.invalid`，不带映射函数的原话（映射函数抛的是带码错误时，按它自己的码答）；不经它、自己写 `handle` 的路由，处理器抛出的带码错误由 Plugin Runtime 的路由派发按 kind 答（BL-404，不用自己写 catch），没有码的交给 Host 答通用句子，不带原消息；还有 Plugin Runtime 路由器自己的拒绝，用的是动作层已有的码和句子：没有路由要的权限 403 `actions.forbidden`，本项目没有启用该插件 403 `actions.plugin_disabled`（页面外层对「这个项目没有启用这个插件」答的也是它），插件未运行 503 `actions.plugin_unavailable`，声明了路由却没有处理器 500 `actions.execution_failed`。Host 自己的几个入口同样按 kind 答（成果入口还在这一个地方把消息翻成当前语言，`/api/project-references/`，设置页的项目插件开关），Host 对 Host、Origin、控制令牌检查的拒绝统一是 `host.request_refused`（403，不说哪一项没过）；读不出请求体也是同样的错误：`actions.input_invalid`（400）、`actions.input_too_large`（413）。
- **词条。** 选择自己 `ui.locales.text_prefix` 下的词条，或合同中 `pluginMayNameTextKey` 接受的共享拒绝句，如每类错误的公共句、场景不匹配和输入不合合同的提示。参数是数据：文字、数字，或 SDK 的 `listArg(items)`、`numberArg(value, style?)`、`dateArg(at, style, options?)`（第二个参数选日期的写法，如 `"date"`、`"datetime"`、`"relative"`；第三个可选参数给时区），由显示的出口按读者的语言排版，抛错处不先排版（抛错的进程可能没有语言上下文，也不知道谁来读）。同一个码下原因不止一种、某一种需要别的下一步时，抛错处可以传第四个参数 `recovery`。声明语言中的参数名必须一致，删除最后一处引用时同时删除各语言的词条。
- **显示。** 宿主按实际调用的插件身份取词，不信错误体自报的归属。对人和 MCP 客户端，优先显示获准的词条，缺失时按错误码找公共句，再用通用句。排错用错误码与可查的诊断编号，不把原始异常、内部路径、密钥或用户原文写进诊断。说明（message）只给开发者看，任何出口都不显示它，也不按语言猜测替换。每个抛错处都要带词条（类型上必填：抛错函数的第二个参数、`ActionError` 的 `text_key`），见[代码质量规范第 9 节](../system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-界面文字归属决定-97)。
- **调用方。** 按结构化的 `code` 和业务事实决定下一步。跨包时按字段读取，避免依赖同一份类定义。需要还原 HTTP 错误时用 `actionErrorFromResponse(status, body)`。读失败不能当作对象缺失，写入丢了回执要[先核对结果](UI-PLATFORM.md#浏览器请求)。用[动作错误测试](../../tests/action-error-model.test.ts)核对错误码、状态和词条归属，再换语言验证页面与 MCP 的实际显示。

## 连续工作：对象上下文、版本前提与助理

同一件工作会在底栏助理、插件页面和用户手动操作之间交替进行。插件的对象、版本和删除状态由插件自己拥有；工作与对象的关系由助理写进 Context Ledger；运行与确认归 Agent Host。插件不另存“助理做过什么”，也不复制正文。要点：

- 每种展示的对象提供 `defineSubjectContextAction("<plugin>.subject.read", "<kind>", 标题, 权限)`，返回当前正文、所有者版本 `revision`、关联 Goal、会话与 `open: { surface, id }`；不存在时抛 `<plugin>.not_found`。个人范围的对象传第五个参数 `"home"`。
- 修改类动作只声明一种 `subject_kinds`，用 `result_subject` 指出输出里的对象标识与新版本，例如 `{ id: "document.id", revision: "document.version" }`；必须写成对象，两个位置都要在本动作的 `output_schema` 里写出来，写成字符串等别的形状、写错位置、或没有输出合同，注册时就被拒绝（规则见后面“指向别的动作”一条）。修改已有对象后保存的为准；要把别处的改动合并进来时才收读取时的版本（如 `read_version`）作三方合并基线，不以单人 CAS 阻断本机保存（见 D6）。处理器不读的版本字段不要声明。
- 没写 `result_subject` 时，助理按下面的明文规则认结果对象，只对“恰好涉及一种对象”的修改动作生效（涉及多种对象或不涉及对象的动作，以及查询和导航，不记结果对象）：输出本身是带字符串 `id` 的对象，就用它；否则输出的顶层字段里恰好有一个带字符串 `id` 的对象，就用那一个（有两个或没有，则这一步没有结果对象）；版本取该对象的 `version`，没有就取 `revision`（数字或非空字符串）；输出里认不出，就看输入：输入本身带字符串 `id`，就用它，没有版本。这是兜底，平台不检查它猜得对不对；会写东西的动作最好显式写 `result_subject`。
- 插件根元素维护 `data-assistant-context`（当前对象、版本、未保存状态与草稿、起步建议）；这只是屏幕说明，发送时才成为材料，不写记录、不授权。
- 监听 `molis:assistant-effect` 并在没有未保存修改时重读；用户在页面上改变了助理可能展示的对象时发 `molis:assistant-surface-changed`。
- 页面缓存的设置在本页没有未保存改动时采用已保存值，避免把别处的修改写回。
- 要给助理发信息，发 `molis:assistant-message` 并写明用途：`background`（只作上下文）、`change`（对象变了）、`suggest`（由用户决定是否发送）、`delegate`（用户刚在页面上要求交给助理，只有真实用户操作才立即开始）、`reply`（把结果交回某项工作）。不要自称“用户已同意”。
- 动作声明里的引用（`undo`、`background_job.status`、片段与事项推荐的选项目标）在 Manifest 中必须指向同一份 `actions` 的实际动作。`definePlugin`、命令行 `pack`、Runtime 安装与替换检查完整声明（SDK 的 `inspectActionCrossReferences`）。宿主注册时通常限同一次 `registerProvider` 的 `definitions`；只有后台状态查询允许指向已经注册、提供方、项目与范围均相同的实际 query，供逐操作替换时保留未变化的状态查询；不补占位声明，也不接受跨提供方目标，其他引用仍限同一次注册。跨提供方依赖写 `required_actions`，使用时按调用者核对。声明本身不完整由形状检查另外报告，不重复报；谁能用目标（受众、权限、效果）在调用时核对。
- 可以撤回的修改声明 `undo`：`{ capability_id, input: { 字段: "输出路径" } }`（无 `version` 字段），指向同一次注册里的撤销命令，以及它的输入在本次输出里的位置；需要数组时写 `["路径"]`。注册时检查：撤销命令存在、是命令、与本动作同一范围；`input` 里的每个字段都是撤销命令输入 schema 的属性，它必填的输入都要填上；每个输出路径都在本动作的 `output_schema` 里写出来了（沿属性、`anyOf`/`oneOf`/`allOf` 分支和本 schema 内的 `$ref` 找；只写 `type: "object"` 的开放对象找不到，要先把字段写出来；没有 `output_schema` 就没有位置可指）。这样的修改在用户明确要求时由助理直接执行、事后可撤销，用户也可以把它设成每次确认。删除、对外发送这类撤不回的修改不要声明。样例：灵光“记下灵光”用“丢弃灵光” `{ ids: ["spark.id"] }` 撤回。
- 用户可以在插件里设提醒（今天只有 Todo 的提醒时间在用）时，提供到期提醒查询：`defineDueRemindersAction("<插件>.reminders.window", [对象种类], "到期提醒", [读取权限])`（Home 范围、只读）。输入 `{ from, to }`，只返回 `from ≤ 到期时间 < to` 的提醒，每条带稳定的 `reminder_id`（改了时间就换新的）、`due_at`、`title`、`subject`、`project_id`（个人为 null）、`open`。插件不需要计时器：Host 每分钟来问一次，每条只提醒用户一次，并按用户的提醒规则处理。只返回用户自己要求的提醒，新条目、未读数、逾期清单都不算；用户已在插件里处理过的提醒不要返回。辅助函数 `assertDueReminderWindow`、`withinDueReminderWindow` 和类型随 `defineDueRemindersAction` 一起从插件 SDK 导出。
- 会启动后台任务的命令（研究、生成等）声明 `background_job`：`{ status: { capability_id }, id: "run.jobId", input: "id", state: "status", done: [...], failed: [...] }`（无 `version` 字段）——输出里任务标识的位置、本提供方的实际状态查询、它接收标识的字段、状态的位置和结束状态。注册时检查：状态查询存在、是查询、与本动作同一范围；`id` 在本动作的 `output_schema` 里，`input` 在状态查询的输入 schema 里，`state` 在状态查询的输出 schema 里。片段与事项推荐的选项同样要指向同一次注册里、同一范围的动作，事项推荐的目标还要支持选项对应的事项种类（目标没写事项种类则不限）。可选的 `background_job.deadline_ms` 是从开始跟进起算的正整数毫秒数。省略时，跨重启一直等到结果或用户停止跟进。助理（或用户点的建议按钮）启动后，Host 按状态查询跟进，结束时提醒用户、按钮显示结果，并在下一轮告诉助理；不必自己推送。
- 修改已有对象的动作，输入里用 `<种类>_id`（或 `subject_id`、`id`）写对象标识：助理的建议按钮据此在用户手动改过该对象后自动失效。
- 设置“助理”里的“插件接入诊断”会列出你的插件为助理提供了什么、缺什么（对象读取、结果关联、能力说明），按那里的提示补齐即可。
- 插件新增路由或动作会改变 Manifest 内容。内置插件随宿主构建跟随；其他插件的新内容是同一 UUID 的替换，由本人确认后才运行，未确认前已安装项目仍按原内容运行（决定 70：没有版本号顺序）。

Pages 与 Coding 是完整样例；需求与验收见 `specs/archive/system-assistant/spec.md` 第 10.4 节与 AC46—AC51。

## 对象的呈现

不同位置共用一份对象声明。读取、动作、挂载位和自查方法见[插件对象呈现](../../skills/molis-plugin-dev/ui.md#object-presentation)与 [Plugin SDK](../../packages/plugin-sdk/README.md)。展示方式见[表格与卡片](../design/DESIGN.md#tables-and-cards)。

动作和技能不用另外声明，就能被选进平台拼出来的操作面。什么样的会被选到、怎么写才容易选对，见[操作面上的动作与技能](../../skills/molis-plugin-dev/ui.md#actions-and-skills-on-composed-surfaces)。

## 系统搜索

插件的内容经共同动作目录进入系统搜索（`search.query`，工作台 ⌘K、助理、工作流与 MCP 共用），插件不写索引、不调用搜索服务：

- 可搜索的每种对象提供对象读取器（`defineSubjectContextAction`，不存在时抛 `<plugin>.not_found`）；
- 声明一个搜索来源 `defineSearchEntriesAction(id, [{ kind, title, surface }], title, permissions, scope?, audiences?)`（无 `version` 参数），用 `bindSearchEntriesHandler` 返回当前全部条目：`subject`、`revision`（内容一变就变）、`title`、`summary`、`updated_at`、`content`（`context` 正文经读取器进索引，`summary` 只索引标题与摘要）、`open: { surface, id }`；
- 来源的受众不能比你原有的读取更宽：原来只给本机界面看的内容（例如剪贴板历史）单独声明一个来源，受众限为 `["user"]`，助理、工作流与 MCP 客户端就搜不到它。

系统负责首次建立、按集合版本与条目版本增量更新、删除清理、失败保留与重试、停用/卸载清理、按调用者授权过滤和打开前核对。清单里声明的来源经 `inspectActionDeclarations` 校验规范合同。需求见 `specs/archive/system-search/spec.md`。

## 选区与去处：用户手上有一样东西时

用户选中一段字、拿起右栏的一条材料或看着一个对象时，工作台在它旁边给出几个下一步，名单从目录里读，没有按插件名的分支。插件声明一次：

- 对象读取器与页面的 `data-assistant-context`（见上节）：选中文字就有通用的下一步；
- 选区动作 `defineFragmentOffersAction` / 对象动作 `defineSubjectOffersAction`，选项可用 `places`（`main`、`side`、`assistant`）收窄出现的位置；
- 创建入口 `intake`：写在你的创建 command 的 `action` 上，名称、动词、说明、一到三条示例、接收选中文字的顶层字段 `material_field`；动词是情境浮条上的按钮字，名称出现在插件目录的「从…新建」里，分别用 `verb_text`、`title_text` 指向自己的词条，平台按页面语言显示，`title`、`verb` 留作原文；`accepts: []` 的入口不上浮条，不写 `verb_text`；说明与示例只给模型读；撤销沿用该动作的 `undo`，不写第二份；`effect: "proposes"` 只提交提案；第一个接文字、写了 `prepare` 和 `undo`、`places` 不写或含 `main`、当场只建一项的入口，也是个人空间「记一句」里「存到」的一项；
- 追加 `attach`：写在往已有对象里添加的 command 上，动词同样用 `verb_text` 指向自己的词条，`item_kind` 只能是你自己有读取器的种类，`positions` 取 `cursor`、`selection`、`end`（落在光标或选区的写入入参必须有 `expected_version`，指明落点所属的版本；文档之后被改过时不按旧位置写，由插件决定改放到哪里，Pages 放到文末、两边都保留）；
- 侧栏视图的 `objects`：这一格里能拿起的对象种类，每个都要有读取器。

这些声明在登记与 Manifest 解析时由插件开发包检查（`plugin-context-declarations` 用例写明每条报错原文）；不可撤回的动作不能声明为去处。仅本人可见的对象（个人范围）内容不进判断。

## 放在哪里：位置、关联与完成提示

对象存在个人空间还是某个项目、和哪项工作有关、谁能读取、做完后从哪里找回，由系统放置服务统一说明。插件要做的是：为展示的对象提供 `*.subject.read`（带 `open`）；能移动、复制的对象声明放置协议（`defineObjectMoveAction` / `defineObjectCopyAction`，只对本人）；能接收内容的做成工作流内容站；页面写 `data-assistant-context` 并留 `data-placement-slot`；新建、导入、导出、存固定版本后发 `molis:placement-result`。不要在插件里自己记“用于哪个项目”“复制自哪里”，也不要把内部动作写成交付。需求见 `specs/archive/work-placement/spec.md`。

## 调用模型：登记的指令

插件发给模型的要求（指令 Prompt）和 Agent 的角色 Prompt 一样，由 Host 统一登记，用户在设置“Prompt 与 Character”里能看到、修改、恢复默认，也能看到最近一次用的是默认版还是自己的版本。

- 在 Manifest 顶层 `prompts` 里声明每一段：`prompt_id`、`kind`（`agent` 是角色的一部分，`instruction` 是直接调模型的指令）、`class`（一般写 `editable`；不该给用户看和改的写 `internal`）、`reply_language`（给人读的写 `follow`，结构化抽取写 `none`）、`title`、`purpose`、`used_by`（词条键 `{ key, args? }` 或原文 `{ literal }`，按读者语言解析）。正文只有一份，用英文写在 `prompts/<prompt_id>.md`，不写版本号：正文的哈希就是它的版本。内置插件惯例是把声明放在 `src/prompts.ts`，由 Manifest 引用，正文由构建收进 `prompt_bodies`。
- 模型端口接收 `PromptCall`。传 `{ prompt_id, data, materials }` 时，`data` 放本次任务或参数。仅有资料时传空字符串。`materials` 放带来源的可序列化资料，如 `{ source: "document", text }`。没有资料就省略这个字段。插件须显式区分任务和证据，运行时不会扫描用户文字猜测来源。
- 运行时在首次等待前调用 `fencedMaterials`，把资料序列化成随机边界内的一行 JSON。任务和资料都走用户通道。宿主只从插件本次安装声明的指令组装系统消息，按主指令决定是否在末尾补回复语言。平台的资料提示不可编辑，与本次指令共用请求编号。不得另把提示写进正文或把已拼好的围栏放入 `data`。`text_materials` 供按需阅读，正文和资料编号都须保留。
- 需在单次调用里单独给资料安排篇幅时，从 `@molis-ai/molis-work-contracts/platform/model-prompts` 调用 `planPromptMaterials({ source, ...fields }, title, available)`。`available` 是本段含围栏的剩余 UTF-16 长度，不是保存上限。返回的 `materials` 随 `prompt_id`、`data` 放进第一个参数，`text_materials` 原样放进第二个参数。超过预算时，前者只标来源和引用，后者保留完整资料与 `material_notice_offsets`。宿主先核对位置并复制，再按读到的范围记账。
- Agent 已组装的资料用 `fencedMaterialText({ source, data })`。拼接任务或补充时用 `joinMaterialText`，执行方和队列保留返回的文字及 `material_notice_offsets`。每个位置只对应一段实际发送的固定资料提示，不能声明提示词身份、本人输入或权限。普通用户原话无需加标记。见[送入轮次的资料](PROLOGUE-AI.md)。 执行方在建会话、入队或发起其他模型调用前，用 `validMaterialNotices(text, material_notice_offsets)` 核对收到的每段文字。
- 超过模型窗口时，宿主可把整个用户通道交给 `read_text_material` 分页读取。只有宿主会在 `system:agent-host/task.read` 中指定本次原请求的编号。读回后沿用原字段用途与资料边界。资料自称 `source: "request"` 不会获得任务或授权的地位。
- 按钮和 Agent 共用的方法写在 Skill 里，指令用 `skills` 引用它，只能引用自家插件或平台登记的方法。程序选定的选项（如 `option: "short"`）放进本次调用的数据里，由指令说明怎么用；正文不写 `{{…}}` 占位。
- 多段规则共用一次调用时，`complete({ prompt_id, data }, { system: ["reading", "combining"] })` 按列表顺序先装配两段，再装配主指令。单段也可直接写编号。每段都须为同一份 Manifest 已声明的 `instruction`，列表不能为空或重复，也不能包含主指令。宿主逐段取本次安装生效的版本，只有主指令决定回复语言。不要从改写后的正文里按空行拆段。
- 登记、用户改写、取正文和用量记录都在 `horizontal/prompts`。插件不分内置还是安装的，调用只能点自己 Manifest 里声明的提示词（PG-051）；平台自己的列在 `PLATFORM_PROMPTS`（`builtin-instructions.ts`）。改正文不用改任何版本号，用户改过的那段会在设置里显示“默认已更新”，旁边能看新的默认内容。
- Runtime 插件调模型用 `context.services.model`（装好的代码包同样用它），不写宿主绑定文件：Manifest 声明 `model:invoke`（只列模型、问能不能用、不发请求的插件声明只读的 `model:read`，它只开 `choices()` 与 `availability()`）；`complete()` 只在插件自己的、声明了 `model:invoke` 且 `scheduling: "concurrent"` 的动作处理器里能调；传 `{ prompt_id, data, materials? }`，发送用户改过的版本；发出前、返回后宿主各问一次这次调用的 `beforeEffect()`，动作返回之后再调是 `actions.expired`。文件、网页以及 `services.materials` 的读取结果都要经上述 `materials` 通道发送。限额、错误码和不做的事见 [Prologue AI 手册第 4 节](PROLOGUE-AI.md)。
- 模型请求可带 `selection: { provider_id, model_id }`，可用性用 `services.model.availability(selection)`；明确选择失败不改用默认模型，也不换备用模型。仅指定已有目录项，地址、凭据和供应商配置仍由 Host 管理。
- 临时故障由平台处理：没点名模型的调用先在原模型上有限重试，本人在「设置 › 模型」确认过备用模型时，请求没发出或服务方说可以重发（限流、临时 5xx、断线）才改用它（[104-1](../../specs/post-anticorruption-roadmap/reference/batches/104.md#scope-104-1)）。插件不写自己的重试循环或换模型逻辑，`validateResult()` 按实际回答的模型核对。
- 模型提供方让调用失败时（密钥被拒、限流或额度用完、模型不存在、提供方或网络出错、超时、内容过长、拒答、输出超限），插件收到 `plugin.model_failed`，`details.reason` 是 `model_provider.<原因>`。给人看的话由宿主按这个码和原因选：插件把错误原样抛出，页面就显示具体原因；也可以按原因在自己的场景里呈现，但不要按原话猜原因。这几句是宿主的词条，插件不能用 `text_key` 点名。
- 已发送的纯文本请求遇到空白回答时，插件仍收到 `plugin.model_failed`。宿主把已判定的空答写为 `details.reason === "agent.inference.empty"`，插件可据此呈现本场景的空答提示。其他异常不能按文案猜原因。写入失败记录前仍检查原调用的权限，保留原执行回执。
- `services.model.choices()` 只返回当前可用模型的名称与能力，不解密或联网。原图输入用 `images: [{ bytes, label? }]`，首次等待前复制，插件服务不设张数与大小上限（所选模型与供应商收不收照旧由它们答），不收路径或 URL；Host 临时副本和 SDK intake 各自清理。成功结果带真实 `execution` 回执和同步 `validateResult()`，失败及 JSON 解码失败在已有推理事实时也保留回执；未知用量保持未知。写业务前先 `await caller.beforeEffect()`，随后立即 `result.validateResult()` 再同步提交；失败记账用相同检查，不能借另一动作或新模型绑定提交旧结果。细节与示例见 Prologue AI 手册第 4 节。
- 对于付费回答已经生成、临时保存失败后能从原卡重试的操作，生成时可指定 `retain_for_retry: true`。只在当次插件运行的内存中保留回答、原输入和 `result.retry`。同一人原样重试，先 `await retry.recheck()`，再在写前执行本次 `await caller.beforeEffect()` 并核对业务对象。复核失败不得写入或自动重新生成。成功、换答案或原卡失效后调用 `retry.release()`。原来的 `validateResult()` 仍只对原调用有效。
- 门禁 `tests/prompt-registration.test.ts`：没登记的指令、收裸字符串的端口、绕开登记直接调模型的 Host 模块都会失败；确需过渡的写进清单并写明原因。
- 设置“Prompt 与 Character”底部的“开发者诊断”列出每个来源登记了什么、哪些没有生效及原因。

## 给 Agent 用的技能（`methods`）

插件可以把本领域的做法（Skill，界面叫「技能」）给助理和 Coding 用，例如 Pages 的“会议纪要整理”。合同是[技能包合同稿](../../specs/skill-packs/contract-design.md)第 4 节。

- 声明写在 Manifest 的 `methods`（`PluginMethodDeclaration`，无 `version` 字段）：`skill_id`、`name`、`summary`、`tools`、`description`（什么时候用）和 `applies_to`（`assistant`／插件在 Manifest `memory_scene` 申报的场景名，如 Coding 的 `coding`／`both`）必填，可选 `when_to_use`、`when_not_to_use`、`user_invocable`、`argument_hint`、`native_only_reason`、`resources`、`connector_categories`。内置插件、扩展包、内容包写的是同一种，过 SDK 的同一个检查（`parsePluginManifest`）。
- `tools` 只能是 `SKILL_TOOLS`（能力网关 find/read/change-capability、suggest-action，加上 ask-user、update-todo 等不碰目录的工具），而且只是说明：一轮开始时宿主只取「技能写的 ∩ 角色有的」，技能永远不扩大角色的工具。
- 正文：内置插件与按源码装的插件放在 `PluginDefinition.methods`（`AgentSkillDefinition[]`），标识与 Manifest 一致（无整数版本号），插件启动时登记、停用和卸载时收回、替换内容后登记最新正文（`apps/local-host/src/plugin-instructions.ts` 的 `registerPluginAgentDefinitions`，用例 `tests/plugin-methods-runtime.test.ts`）。插件包（扩展包、内容包）的正文是包里的 `skills/<skill_id>/SKILL.md`，由 SDK 的 `readPackagedSkills` 读。声明了却没有正文的不登记，开发者诊断里会说明；主人是平台自己登记的（助理、插件创作台）时，定义被拒绝启动。
- 只做技能、不带代码的，打成只有声明的插件的内容包：目录里放 `pack-content.json` 与 `skills/`，再 `"$molis_cli" plugin pack <目录>`（见[插件包格式与安装](#插件包格式与安装)与 [CLI 文档](../../tooling/plugin-cli/README.md#打包与安装)），frontmatter 的读法是 SDK 的 `skillDeclarationFromFrontmatter`。
- 与 `agent.skills` 的区别：`agent.skills` 是插件自己的 Agent 用的方法；`methods` 给别的 Agent 用。
- 角色装配（`agent.roles[].skills`）：角色写明它要用的目录技能（`{ source: { kind: "plugin", plugin_id }, skill_id }`，可以是自家 `methods`、平台自己登记的方法（如个人助理的 `assistantMethod()`）或别的包），这个角色的每一轮都会列出它们，任务用得上时按需读取，不受 `applies_to` 和默认开关限制；本人在技能设置里关掉的不出现。装配了技能的插件要声明 `skills:read`。角色提示词只写身份、职责、工作方式和硬规则，场景方法写成技能再装配，不写进提示词。
- 单次调用照技能做（`prompts[].skills`）：`instruction` 写明它照哪份技能正文做，宿主调用时把正文接在指令后面、回复语言之前；指令只写输入输出和硬规则。同一种方法给 Agent 读、给按钮调一次，用的是同一份正文。技能不在时调用直接失败。
- 装上以后进这个范围的技能目录（`system.skills`：`skills.catalog.list`、`skills.body.read`、`skills.settings.set` 等），每项以唯一标识引用最新版正文（无多版本冻结；修改权由 `UnifiedPermissionService` 的 `asset:edit:skill:<id>` 控制）。默认关，本人在「设置 › 能力包」里选自动（助理、Coding 按适用条件自己选用，只把名称和说明放进每轮）或仅手动（只有本人点名那一轮用：助理里 `/`，Coding 里「选择方法」）。助理交活给 Coding 时，这一轮点名的技能随委派带过去。
- 技能 `scripts/` 里的脚本今天不执行（[BL-skill-scripts-sandbox](../../specs/backlog/BL-skill-scripts-sandbox.md)）。
- 正文写步骤和边界，不要写死对象标识；需要改数据的步骤照常经 change-capability，由统一权限服务按实际操作决定授权或确认。

### 场景声明的判断规则

`action_scenes[].default_rule` 已经声明了选项、条件和正文。宿主用 `sceneRulePrompt` 把指令登记为本插件的内部指令，键为 `judgment.` 加 `function_key`（下划线换为短横线）。请不要另放同名 `prompts/*.md`。例如 `choose_one` 对应 `judgment.choose-one`。给用户的选项名称放在 `recommendation_labels`，选项含义由 `options[].description` 提供。官方预置的指令和选项含义用英文，TypeSafe 仍按原有结构化协议求值，没有回复语言段。

宿主在派发前核对已登记的来源和正文，发出后按本次调用登记使用。设置中另存的副本由用户维护，沿用判断规则自己的编辑与执行路径。导入外部角色时，角色的初始说明来自 `system:characters/import.initial-instructions`。保存后由该角色独立持有，外部规则和用户自行修改的说明保留原文。

<a id="skill-frontmatter"></a>
### SKILL.md 文件头

以 [SDK 读取器](../../packages/plugin-sdk/src/skill-frontmatter.ts) 的 `skillDeclarationFromFrontmatter` 和 `skillFromFolder` 为准。文件头由两行 `---` 包围，每个字段占一行，列表写作 `[a, b]`。字段名用下划线。正文、引用和附件各只有一份。官方文件头里的模型文案和正文用英文，导入时保持作者原文。

| 键 | 必选性与含义 |
| --- | --- |
| `name` | 必填。既是 `skill_id` 也是文件导入时的模型名，与技能目录同名。 |
| `description` | 必填。告诉模型在什么情形下使用。 |
| `applies_to` | 打包必填。适用于 `assistant`、已声明的场景或 `both`。仅在导入时可由用户选择补齐。原文已有则以原文为准。 |
| `summary` | 可选。模型目录短说明，最长 300 个 UTF-16 单元。省略时从 description 生成目录摘要，原文保留。 |
| `when_to_use` | 可选。适合的任务和触发条件。 |
| `when_not_to_use` | 可选。不适用的情形。 |
| `user_invocable` | 可选。布尔值，默认可由用户点名。 |
| `argument_hint` | 可选。点名时提供哪些参数。 |
| `native_only_reason` | 可选。只能在原环境运行的原因。 |
| `tools` | 可选。使用的业务工具列表，缺省为空，不能获得额外权限。 |
| `connector_categories` | 可选。方法所需的连接类别列表，缺省无要求。 |

资源路径、字节数和摘要由打包器核对实际文件生成，`body` 由目录确定。不要另写一个文件头解析器。宿主读 Manifest，预览与表单共用 SDK 去文件头，原始方法正文完整保留。超过单次模型预算的材料分段取用。包体、单文件字节数与 UTF-8 检查照常执行。

`skills.catalog.list` 默认给界面读当前语言的名称、用法和参数提示。`view: "model"` 取声明原文，保持同一安装、场景、开关和权限。插件在 `ui.locales` 提供 `<prefix>.skill.<skill_id>.name` 以及 `description`、`when-to-use`、`when-not-to-use`、`argument-hint`。请勿按语言打包方法正文。

对模型使用 SDK 的 `skillChoiceRow` 生成目录行。`resources` 保存声明中的完整相对路径，读参考文件时将同一轮的技能引用和选中的路径交给 `skills.resource.read`。点名的技能仍可读它声明的附件，即使这次停用了自动选择。宿主每次核对安装、权限和文件摘要。读取附件与正文都返回同一技能的 `ref` 和 `name`，轮次按首次成功读取的顺序记录，每项只记一次。只列目录、读取失败或续读同一结果不会增加记录。

`skills.body.read` 原样返回作者正文，包括 `~~project tracker` 等已声明的类别占位符。`connections` 在正文之外给出匹配的类别、占位符、可选账号和选择状态。在支持提问的工作中，多账号待选时还会有 `question_id`。账号显示名只作为本轮资料，不能拼回方法或用作授权。自动选择的文本预算同时计算正文与账号资料。

重新提问只能在工作空闲时开启新的一轮。要是另一轮仍在运行，保留原草稿，等它结束后再试。不能把重新提问当作补充、打断、排队或回答。先按会话、轮次和问题核对原卡已关闭。用 SDK 的 `questionDraftMaterial` 从已保存的卡片生成只读资料，启动时传 `reask: true`、`task: QUESTION_REASK.task`，把资料放在 `text_materials`。宿主选用 `system:agent-host/question.reask`。草稿未提交、未确认，不构成本人输入证明或授权。显示文字从词条读取，不能代替任务。

`agent.conversation_board: { goal_verifier_action }` 让插件自己判断对话目标是否达成。动作用 `defineGoalCheckAction(capability_id, permissions)` 写，处理器按插件保存的内容回答 `met`、`continue`、`park` 或 `stalled`，不看模型怎么说。不声明时，目标的任务都办完就算达成；用不了任务板的角色开不了任务，这时一轮按回复结束，目标留着。目标、每步先问、换新会话接着做、从某一轮分出新对话和旁问都用 `agentConversationActions`，插件不另写循环、也不另存一份状态。做法和限制见 [AI 手册](PROLOGUE-AI.md#conversation-goal)，可运行的例子是 `examples/plugin-sample` 的 `helper.*`。

`agent.work_policies: true` 表示角色和委派角色使用宿主登记的五段可改写工作策略。宿主逐段解析，按完整主人和标识记录使用。插件无需复制它们，声明也不授予任务板或其他工具权限。

## 能力包：插件在里面怎样出现

「设置 › 能力包」把做一类事要用的东西放在一起看：技能、MCP、工具，以及搭配的角色和角色的提示词。合同是[能力包设计稿](../../specs/capability-pack/contract-design.md)第 4 节。

- 插件就是包，Manifest 不加键。条目由各自的事实主人上报（`defineKitReportAction`，`@molis-ai/molis-work-contracts/platform/kit-report`），`horizontal/kit` 只汇总、拼包（`kit.catalog.list`，只给本人）。插件一般不写上报；自己另存了提示词、角色或 MCP 的才写，只能报这三类，来源与所属的包由汇总处按安装盖（设计稿第 4.6 节）。
- 直接调模型的指令可选写 `role_id`，必须是同一份 Manifest 声明的角色，否则 Manifest 校验不过；不写归个人助理。
- 导出成 `molis.kit-pack` 文件时，导出原样保存已确认的内容包，提示词改写是本人的数据另成一部分（`molis.prompt-overrides`），导回逐条确认；改写时依据的默认内容和现在的不一样，会标出来再由本人决定；装包本身从不改任何提示词。

项目外部 MCP 配置由同一 Home 的 Prologue owner 保存；来源插件仅说明来历，关闭添加页或停用该入口不撤销连接。共同动作保留项目范围，按实际消费者权限调用，派出前复核原工作区与配置版本。持久认证只引用 Home Connector owner，不持久使用 SDK 进程内的凭据引用。连接启停独立于凭据，所有消费方尊重启用状态。

## 对外 MCP

Molis Work 对外只有一个 MCP 进程：`molis-work-mcp`。插件的 MCP 能力就是它在 Manifest 里声明的 `actions`：每个动作在共同目录里登记一次，对外就是动作工具 `molis_work_v1_action_<动作>`，由用户在「能力 → 对外接入」按客户端与范围逐项授权。插件不另外登记 MCP 工具、不开自己的 MCP 端口，也不新开 MCP 包；没有按名称的开关。

`agent.mcp` 是反过来的：插件里的 Agent 能不能去调外面的 MCP。不要拿它当对外贡献开关。

Cognia 的网页和 MCP 都用 `cognia.material.update` 保存资料，按 [D6 本机保存原则](../system/CODE-QUALITY-AND-ANTICORRUPTION.md) 由最后一次写入生效，返回修改前的资料和新版本。参数见 [Cognia 动作合同](../../plugins/native/cognia/src/action-schema.ts)。

Shelf 的 `shelf.items.edit` 必传读取动作 `shelf.items.read` 的完整字节 `content_hash` 作为 `expected_content_hash`，同一同步提交前验证；网页使用同次原文件响应的 ETag。Home 和项目的插件二进制响应由宿主对实际发送的所有字节计算 SHA-256，以双引号包住小写十六进制摘要作为强 ETag，响应头由宿主设置。冲突保留输入和旧前提，不能临保存时重取。原件 `origin_hash` 不代表当前内容。对应 MCP 名为 `molis_work_v1_action_shelf.items.edit`（无版本后缀）；现行输入须带所读内容指纹，缺失时拒绝。

JSON 文件或私有 KV owner 的同步可用 SDK `createSyncDocument`，将业务文档和队列、冻结上传、回执、冲突放进单次原子 CAS。owner 定义稳定键、完整内容令牌、格式校验及恢复；保存期间 CAS 失败不自动重跑回调，异步业务操作先等待后复查授权再进入同步提交。冻结内容须自足，不用可被编辑/删除的本机路径充当附件。该工具只提供本机原子存储技术，不负责自动注册、空间授权或安装生命周期。

用户对比同步冲突后，确认必须携带 `inspectConflict` 的 `revision` 与 `state`。共同 `createSyncConflictState` 绑定远端事件、双方内容和本机编辑世代，owner 在同事务核对；即使云端修订未变，后来本机编辑也拒绝旧确认。Host 不接受缺失 state，不临提交时重取。低层可信 owner 主动协调的可选前提不是用户入口；该指纹不授予权限。

对应 MCP 工具无版本后缀（`molis_work_v1_action_<capability_id>`），调用方须补充上述并发校验字段。

### 作者要做的

1. 把要对外的能力写成动作（见上文 SDK 的动作合同）：输入只含业务字段，`project_id`、数据库路径、Web 地址和操作者身份都由 Host 从调用上下文注入。
2. 个人、不绑项目也能用的动作用 `scope: "home"`；项目能力用 `scope: "project"`。
3. 动作声明里的 `audiences` 决定谁能发现它；包含 `mcp` 才会出现在 MCP 授权列表里。声明和可发现都不等于已授权。

### 不要做的

- 新开 MCP 进程、MCP 包，或在 `apps/mcp` 的工具目录里写死插件工具。
- 在 `LocalMcpServer.callTool` 里按名称写 `if`。
- 复用 `agent.mcp`。

Host 侧改哪里、调用链怎么走，见 [CLI 与开发 · 对外 MCP](../cli-and-development.md#对外-mcp)。协议与 Runtime Skill 仍以 [MCP 接入](../mcp.md) 为准。

## 事件去向的动作名单

Runtime 插件的持久事件总线与这里的判断场景不同。订阅声明和权限属于安装实例；处理器使用 `delivery.signal/beforeEffect()`，等待后写入前复查，不保存发布者的临时调用上下文。游标绑定安装世代，旧发布 client 停止后失效；重装不重放旧工作，处理中断的未知结果隔离而不自动重试。事件处理与外部副作用不能凭游标宣称 exactly-once。具体协议见 [插件平台](PLUGIN-PLATFORM.md)。

Functions「用在哪」里，首页 / Inbox / Feed 是事件去向：判断本身不改数据，也不在现场长出新按钮。默认建议人点击已有处置。Feed 来源规则另有用户显式配置的 `admission: "inbox"`：Feed 用例消费判断后加入 Inbox（失败或不确定进入待复核），不改变 Functions 的只判断职责，也不授权其他自动动作。旧规则默认 `suggest`。Agent 去向才放「能调、但不长在这张卡片上」的动作（含 MCP 写工具）。

Inbox → Pages 通过 Host 组合各插件公开能力，输入快照与幂等收据归 Pages，Attention 仍归 Inbox 对应 Module。Workbench 助手复用这些 HTTP 动作；未新增对外 MCP 或 Native 事件总线。内置插件的 Host 接线见 [Host 接线](../../skills/molis-plugin-dev/host.md)。

**判断可推荐的动作，必须是该对象上真实可执行的处置。** 推荐不是执行授权；用户执行建议时仍要准备实际参数并核对当前对象和权限。

首页从插件的 subject offers 声明派生推荐选项。动作身份包含原查询、版本、提供方及 offer_id，插件返回真实事项对应的输入；不能用同名字符串把两个插件的处置混为一谈。未声明为规则选项的按钮仍可手动操作，不因此自动进入判断结果。

新增判断消费者应声明 `action_scenes`，说明触发时机、实际输入、接受的结果和消费效果，并兑现原数据的读取与写入。系统从合同检查兼容性；不能靠 Host 白名单获得一个看似可用的用途。仅有场景名称、没有业务触发和消费，不能宣称接入完成。

例如 Feed 捕捉读取原消息，只有规则明确配置自动入箱时才消费相应结果；Home 返回推荐，执行仍由原 offers 处理器完成。导航、来源设置和账号管理是否出现在某个场景，应由实际对象和消费合同决定，不把插件所有能力都加入一个统一选项池。

接入步骤与当前迁移边界见 [SDK](../../packages/plugin-sdk/README.md#动作与判断消费场景)及[迁移清单](../../specs/action-architecture/migration.md)。旧 Agent 行为目录尚待清理，新增消费者不再扩充旧池。

## 打包

运行 `molis-work plugin pack <目录> [<输出.json>]`（不写输出时在当前目录写 `<目录名>.json`，已有同名文件不覆盖）。打包同时检查清单、文件与声明，没有单独的检查命令。每份包声明唯一的 `plugin_uuid` 和作者显示名 `publisher.publisher_id`。包内文件、清单副本与资源摘要会在安装前校验。

## 插件包格式与安装

Manifest 顶层不写 `kind`。提供代码入口的插件用代码包，声明的每个方法都要随包带上正文。没有代码入口（`entrypoints: []`）的插件用内容包，至少声明一个带正文的方法或一个 `blueprint`，权限、能力、成果与界面贡献列表留空。只有这样的插件能声明 `blueprint`。

用上面的 `pack` 直接生成可导入的代码包。

只有技能的内容包也用 `pack`：目录里放 `skills/<skill_id>/SKILL.md` 和一份 `pack-content.json`（写 `plugin_uuid`、`name`、`publisher_id`，可选 `summary`、`locales`，个人空间写 `"scope": "home"`）。

创作台发布的分发包从插件设置导入。预览列出作者、范围和权限。同一 UUID 的内容有变化时，本人确认后替换。

包使用 `{ payload: { manifest, files } }`。代码包包括下表中的文件，以及 Manifest `ui.locales.available` 声明的 `locales/<语言>.json`（打包时逐一检查缺译与参数）、`prompts` 声明的单份英文提示词正文 `prompts/<prompt_id>.md`（运行期统一单点注入 `reply_language`）、`methods` 每项声明的正文 `skills/<skill_id>/SKILL.md` 与资源：

| 文件 | 内容 |
| --- | --- |
| `manifest.json` | 与 `payload.manifest` 逐字段相同的清单 |
| `index.mjs` | 插件代码：一个自包含的 ES module，默认导出它的 `PluginDefinition`，与自带插件同一写法；只在 ExtensionHost 里运行 |
| `client.mjs` | 有页面时提供自包含的 ES 模块。可见的授权页面在自己的 `srcdoc` 框内调用默认导出，参数为 `host` |
| `client.css` | 可选：页面的样式表，UTF-8 的普通 CSS，非空。页面框在平台样式之后链它 |

`plugin pack` 优先打包根目录中的 `index.mjs`、`client.mjs`。某个入口不存在时，分别查找 `src/index.ts`、`src/client.ts`。`client.css` 放在项目根目录，按原样打包；空文件或不是 UTF-8 的会被拒绝并指名。

页面的三样都从插件安装的包供给，预装的与本人装的一样：页面 `/plugins/<UUID>`（带安装实例的投影），脚本和样式在 `/plugins/<UUID>/client.mjs`、`client.css`，地址带文件的摘要和本机 Host 的钥匙，只答页面框自己的加载（`Origin: null`）。样式里 `url()` 取的图片只能是 `data:`、`blob:` 或 Host 自己的 `/assets/`，字体只能取 `/assets/`，`@import` 只能取 `/assets/` 和这份 `client.css` 自己（仍要带钥匙），取不到别的网站，也取不到别的插件包里的文件；需要图片就画在页面里或用包内 SVG 图标。

动作、库、后台作业、设置与界面都照本手册前面各节在 Manifest 与 `PluginDefinition` 里写，和自带插件一样；安装确认列出 Manifest 的 `permissions`（同意即授予全部），插件要用的密钥只在连接卡片里填（S-57）。

**Agent 声明**：代码包的 `agent` 就是 Manifest 的标准 Agent 声明，与自带插件写的是同一种，过同一个检查（`parsePluginManifest`）；包里没有另一种角色资料写法。

**方法**：`methods` 就是 Manifest 的方法声明（`PluginMethodDeclaration`），与内置插件、只有声明的插件写的是同一种，过同一个检查。每项声明 `skill_id`（小写字母、数字与连字符）、`name`、`summary`、`tools`、`description`（什么时候用）和 `applies_to`（`assistant`、`both` 或插件声明的 `memory_scene`，如 `coding`），不设版本号与任意业务条数上限（`SKILL_LIMITS` 128/20/50 业务上限已移除，仅保留 `[L5]` 物理/DoS 护栏，如 UTF-8 合法性与防炸弹体积上限）；可选 `when_to_use`、`when_not_to_use`、`user_invocable`、`argument_hint`、`resources`、`connector_categories`。代码包另有一条：`body` 必须写，且就是 `skills/<skill_id>/SKILL.md`。方法声明的 `tools` 与别的插件一样，调用时照常走声明与授权；`resources` 里的文件必须在包里，大小与 SHA-256 与声明相符。早先的 `methods: [{ name, purpose, body }]` 不是方法声明，以 `plugin.declaration_invalid` 拒绝，不读也不转换。

`parsePluginPackageManifest` 按 `parsePluginManifest` 校验 `manifest.json`，保留包内声明以核对清单副本；宿主不替包派生角色、提示词或方法。

安装预览在 `skills` 里列出每个方法的名字及正文前 200 个 Unicode 码点。替换时按 `skill_id` 全文比较，标明新增、正文已变化、移除，摘要相同也显示尾部变化。确认使用本次预览的包；取消不安装或登记。方法进技能目录，与别的技能一样按 `SkillRef` 用 `skills.body.read` 读或开轮冻结（见[给 Agent 用的技能](#给-agent-用的技能methods)），正文及包内元数据都以固定不可信说明后的 JSON 数据进入上下文，不加入 system/role prompt；方法不增加编辑账。技能按插件 UUID 与技能 ID 识别。读取前核对本次选择的安装与技能仍在目录里（技能只留最新一版，按当时的内容读），已移除的选择需重选。代码包可以在 Manifest 的 `prompts` 中声明 `{ "prompt_id": "reviewer", "kind": "agent", "class": "editable", "reply_language": "follow", "title": { "literal": "Reviewer" } }`，在 `agent.roles` 中引用 `{ "role_id": "reviewer", "name": "Reviewer", "execution": "read-only", "prompts": ["reviewer"] }`，正文放在 `prompts/reviewer.md`。安装单与设置页预览提示词、使用它的角色及变更。预览不代表本人已采用该角色。真实模型质量另验。

上手流程接收草稿时，声明 `kind: "drafts"` 以及同一 Manifest 的 `get` 与 `keep` 动作引用，两者各给出 `capability_id`。按项目分区读写，合同见 `packages/contracts/src/platform/item-intake.ts`，校验见 `packages/plugin-sdk/src/context-declarations.ts`。

### 在同一插件中提供服务、来源和动作

`connection_services` 声明插件带来哪些服务，平台据此在「设置 › 外部连接」展示登录方式。
`connections.slots` 声明插件需要哪个服务的账号，具体账号由本人选择。只需要已有服务的账号时，槽里引用它的 `service_id`，不要再登记同名服务。插件自带服务又通过槽使用它时，两处都要写。登记服务本身不授予账号访问权。

来源和网页搜索也可以在 `integrations` 里引用其他插件登记的服务。请求地址和凭据规则取自 Home 的服务登记，读取方法由使用方声明。每个服务只能登记一个网页搜索实现。更换搜索插件后，本人要重新选择默认搜索来源。文档导入仍需在本插件里声明服务和支持的连接方式。

Home 保存服务声明、各语言文案和登记插件。停用插件或关闭分区不影响其他使用方。卸载会取消进行中的授权，已有账号、凭据和服务保留到最后一个账号断开。期间原插件可重新接手，其他插件不能登记同名服务。本人为每个使用方分别选账号，Agent 沿用已有授权。服务的请求来源、账号来源、租户、凭据形式、刷新方式、OAuth 或 MCP 地址变更时，已有账号暂停使用。本人在「设置 › 外部连接」核对原值和新值并确认后即可继续使用。缺少确认记录的账号也在这里确认，无需重新登录。

以[本地样例](../../examples/plugin-sample/)为例。在 `connection_services` 声明服务及其认证方式，在 `integrations` 写 `{ integration_id: "sample-results", kind: "source", service_id: "sample-notes" }`。前一个 ID 用来找实现，后一个 ID 指向服务。把查询写进同一份 Manifest 的 `actions`，把处理器和来源放进同一次启动的返回值。

```js
export default definePlugin({
  manifest,
  async start(context) {
    const source = pollingSource({ manifest, createProvider: binding => makeProvider(context, binding) });
    return {
      sources: { "sample-results": source },
      actions: [bindActionHandler(readAction, () => readResults(context))],
    };
  },
});
```

示意中的 `readAction` 来自 Manifest，`makeProvider` 为每个绑定创建提供 `health` 和 `sync` 的对象。来源绑定可以直接返回结果，也可以返回 Promise，调用方用 `await` 取得来源绑定。也可以同时声明页面、路由和设置。网页搜索在 `integrations` 写 `kind: "web_search"`，在 `web_search[integration_id]` 交付带 `search` 的对象。只有网页搜索可以在该声明中写 `max_query_characters`（正整数，按 Unicode 码点计），宿主在调用前按声明拒绝超长查询。列出或解析搜索提供方不会加载按需运行的插件。声明了 `source_presentations` 就交付 `presentSource`。加载代码时会核对全部声明，漏交实现或多交未声明的键会让启动或触发加载的调用失败，并指出不匹配的项。

需要账号的来源声明 `connections:use` 和服务允许访问的精确公开 HTTPS 来源 `origins`，拉取时用 `control.account`。凭据由宿主在请求时附加。安装包不能占用随应用提供的插件或服务 ID。停用或撤权后该使用方下一次请求即被拒绝，已保存的连接与 Feed 来源保留。

新增服务时，声明和实现都放在插件包里。构建读取工作区每个插件包的 `./registration`，为每个 UUID 写入目录、语言文件和隔离入口。宿主运行时按声明和当前分区查找实现。测试可用隔离 Home 和模拟网络响应验证授权、绑定与读取。

### 文档、最近邮件和特定网站

在 `integrations[]` 声明下表的读取方式，在 `start` 的返回值中按 `integration_id` 交付对应实现。漏交或多交都会导致加载失败。随应用提供和另行安装的插件都在隔离进程里执行。读取接口从 [`@molis-ai/molis-work-contracts/platform/plugin-readers`](../../packages/contracts/src/platform/plugin-readers.ts) 导入，包括 `DocumentReader`、`RecentMailReader`、`SiteReader`、`WebSearchReader` 和搜索结果 `WebSearchReaderResult`。可运行的声明与实现见 [probe](../../examples/probe-plugin/src/service.ts)。

| kind | 声明 | 交付 |
| --- | --- | --- |
| `document_import` | 本插件的 `service_id`、唯一的 `document_source` 和支持的 `connection_methods` | `documents[id].read({ url }, control)` 返回 `{ title, content, format, warnings, source_id, source_url }`。格式为 `markdown` 或 `text`，来源链接去掉分享参数。 |
| `recent_mail` | 本插件的 `service_id`，每个服务一份 | `recent_mail[id].read({ days }, control)` 返回 `{ path, text }` 或 `{ path, reason }` 组成的数组。引导按声明顺序使用服务的 `title` 和 `card.provider`。 |
| `site_reader` | `hosts` 写精确域名或 `*.example.com`，不写服务。通配符只匹配子域。安装时拒绝重叠域名。 | `site_readers[id].read(source, response, ports)` 接收宿主取得的公开页，返回 `MaterialSourceContent`。普通文章路径返回 `null`。 |

文档和邮件声明 `connections:use`。用户未指定账号时，宿主只在有唯一合适的已连接账号时自动选择。调用 `control.account.request({ url })` 时只用服务允许的地址。邮件可从 `await control.account.describe()` 取得显示名称。只有服务确实拒绝凭据时，文档读取器才抛出带 `details.credential_refused: true` 的 `ActionError`，宿主对 OAuth 最多刷新并重读一次。不要保存或转交账号句柄。

网站读取声明 `materials:fetch`，需要提取图片文字时再声明 `materials:read`。用 `ports.fetch(url, { headers, maxBytes })` 取字幕或图片，沿用调用方允许的域名、公开地址检查和大小限制。粘贴私有链接的许可不传给插件。停用或读取器故障时，宿主把已取得的公开页按普通文章处理。宿主拒绝、取消或中途撤权会终止整个读取。

### 账号检查和预览

在 `connection_services[]` 声明自己带来的服务。需要检查粘贴的密钥时，声明 `account_reader: {}` 和 `connections:use`，在启动时按服务 ID 交出 `accounts`。OAuth 方法已声明 `identity` 的，宿主按声明读取授权身份。仅有身份接口的服务可把固定的 HTTPS 源站写进 `account_reader.origin`，该地址不开放给连接槽或来源。普通服务复用 `origins` 或 `tenant`，默认只读 GET、HEAD。只读查询确需 POST 时，在相应的 `read_methods` 里声明。

```ts
const accounts = {
  example: {
    async identity(control) {
      const reply = await control.account!.request({ url: "https://api.example.org/me" });
      if (reply.status !== 200) return { ok: false, failure: "provider", http_status: reply.status, message: "Identity unavailable" };
      const user = JSON.parse(reply.body);
      return { ok: true, login: user.name, account_id: String(user.id) };
    },
  },
} satisfies Record<string, PluginAccountReader>;
```

每次调用只用这一次的 `control.account`。本人刚填的密钥、已存连接和预览各有独立的调用期限，插件不能选连接、填凭据头或留用句柄。需要知道站点时调用 `describe()`。宿主核对用户确认的地址和凭据格式，在发出前挂上凭据。拒绝、取消或授权变化后丢弃本次结果。设置预览和 `connectors.records.read` 取本插件对应服务的 `source` 第一页，传入空游标，逐条返回事件的 `payload`。不提供来源时没有记录预览。

有多项输入的密钥在 `card.credential` 声明分隔符 `separator` 和每一项的 `role`。站点是 `site`，用户名是 `username`，最后的 `secret` 保留其中的分隔符。额外的客户端键使用 `{ header: "x-api-key", query: "client_id" }`。应用凭据的 `exchange` 用 `url`、`username`、`secret` 和 `result` 指明交换地址、两个参数名和令牌字段名。`expires_in` 写返回剩余秒数的字段名。宿主按连接在内存中复用临时令牌，未报告有效期时不复用。指定 `as_query` 时，宿主用临时令牌做一次查询。插件只收到核实的应用标识。声明的地址和凭据格式变化后，已有账号需本人重新确认。

命令行登录只运行应用随版提供的方式。和本机 stdio MCP 一样，宿主读取 Manifest 时逐项比对整份 `kind: "cli"` 声明。程序、全部命令和参数、环境、身份字段、只读 API 桥或 PowerShell 模块有一处不同就拒绝安装。外装插件可使用密钥、OAuth 或远程 MCP。安装确认单列出本机程序和参数、每一对 `environment`、`login_environment` 的变量名、`api.origin` 和 `api.paths`、`powershell_module` 及账号请求的 `account_reader.read_methods`。声明环境不接受 `*_PROXY`、`SSL_CERT_*`、`*_CA_BUNDLE` 或 `NODE_EXTRA_CA_CERTS`。

登录和身份命令的输出只留在宿主。宿主选取 `account` 中首个符合 `when` 的声明，用 JSON 指针或 `line:字段名` 读取 `label` 和 `stable`，按需执行声明的 `follow_up`，只保留显示名和账号指纹。身份字段最长 256 个 UTF-16 码元，拒绝空白、控制字符、换行和疑似密钥的值。插件的 `identity` 返回的账号名和账号编号也受此限制。宿主在只读 API 请求和预览的 `read` 前后核对账号，检查响应没有回显凭据后才交出数据。

### 给服务写动作

本人连接账号后，提供这个服务的插件就能在声明的动作里使用它。跨插件调用还需有调用该动作的权限，且只能用本人为调用方选进槽里的账号。只允许本人使用的动作在 Manifest 的 `action.owner_only` 写 `true`，目录在加载插件前就能判断。

下面从 [Probe](../../examples/probe-plugin) 取一个服务、一个动作和一个页面。按本文开头的步骤装好 SDK 和合同包，把三个文件放在同一目录。导航和舞台共用一个页面，打开时显示插件名。动作单独从选定账号读取两条笔记。开发自己的服务时换用自己的 UUID、服务 ID 和源站，示例地址不提供真实数据。

`index.mjs`

```js
import { definePlugin, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";

const note = objectSchema({ title: { type: "string" } });
const readNotes = serviceAction("probe.account.read", {
  title: "Read notes", description: "Read the first two notes in the selected account.",
  title_text: { key: "probe.read" }, description_text: { key: "probe.service" },
  account: { service_id: "probe", methods: ["token"] }, effect: "read",
  input: objectSchema({}), output: objectSchema({ first: note, second: note }),
}, async (_, { request }) => {
  const first = await request("/first", { response: note });
  const second = await request("/second", { response: note });
  return { first: first.data, second: second.data };
});

const plugin_uuid = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
const pageId = plugin_uuid + ".notes";
const manifest = {
  plugin_uuid, name: "Probe", name_text: { key: "probe.name" },
  publisher: { publisher_id: "example" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [{ permission: "connections:use", reason: "Read notes", reason_text: { key: "probe.read" } }],
  connection_services: [{
    service_id: "probe", title: { key: "probe.name" }, group_id: "work", summary: { key: "probe.service" },
    auth_kind: "token", auth: { methods: [{ kind: "token", label: { key: "probe.token" } }] },
    capabilities: [{ label: { key: "probe.service" }, fulfillment: "live" }], origins: ["https://probe.example.org"],
  }],
  capabilities: { provides: [] },
  artifacts: { produces: [], consumes: [] },
  actions: [readNotes.definition],
  ui: {
    contributions: [pageId],
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "probe" },
    views: [
      { view_id: "directory", slot: "navigator", contribution_id: pageId, title: "Probe", icon: "book" },
      { view_id: "notes", slot: "stage", contribution_id: pageId, title: "Probe" },
    ],
  },
};
const page = {
  descriptor: { contribution_id: pageId, kind: "primary-page", label: "Probe", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] },
};
export default definePlugin({
  manifest,
  async start() { return { actions: [readNotes.handler], views: [page] }; },
});
```

`client.mjs`

在 `start()` 的 `views` 里返回视图描述。页面入口是 `client.mjs` 的默认导出。工作台等到视图可见、核对安装实例与授权后，才在隔离框里用 `host` 调它。直接在 `host.root` 上画，保留这个节点供焦点、导航和刷新使用。用 `host.mount` 区分主区和侧栏，用 `host.scope` 管理监听器和清理。声明了首屏查询时，`host.view.initial.data` 是该视图自己的结果，`request` 只含声明的输入。把外来文字赋给 `textContent`，不要把它当成标记。

```js
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

export default function showNotes(host) {
  host.root.textContent = t.text("probe.name");
}
```

`prepare.mjs`

```js
import { mkdirSync, writeFileSync } from "node:fs";
import plugin from "./index.mjs";

writeFileSync("manifest.json", JSON.stringify(plugin.manifest));
mkdirSync("locales", { recursive: true });
for (const [locale, read, service, token] of [
  ["zh", "读取笔记", "读取所选账号的前两条笔记", "令牌"],
  ["en", "Read notes", "Read the first two notes in the selected account", "Token"],
  ["ja", "ノートを読む", "選択したアカウントの最初の2件のノートを読む", "トークン"],
]) {
  const messages = { "probe.name": "Probe", "probe.read": read, "probe.service": service, "probe.token": token };
  writeFileSync("locales/" + locale + ".json", JSON.stringify({
    format_version: 1, owner: plugin.manifest.plugin_uuid, locale, messages,
  }));
}
```

在该目录运行 `node prepare.mjs` 生成 `manifest.json` 和三份词典，再运行 `molis-work plugin pack . ../probe.json`。声明和处理器共用同一个 `readNotes`，修改声明后重新生成清单再打包。

要装到个人空间，在 Manifest 顶层加 `runtime: { scope: "home" }`。预装插件也可以这样声明。外部包须经本人确认。插件默认在所有项目生效，每个分区有自己的实例，可单独关闭。安装范围不授予账号使用权。

- 调用 `connectors.accounts.list`，传入 `{ service_id: "probe", methods: ["token"] }`。用返回的 `label` 显示选项，把选中的 `account` 原样传给动作。省略时只有一个可用账号才自动选择。遇到 `service.account_choice`，页面展示 `details.accounts` 和各选项的 `missing_scopes`，Agent 请本人选择。只有一个账号已补权限时也要让本人选。指定的账号不可用时保留原选择，按错误提示修复。
- Host 在调用前拿走 `account`。处理器只用相对路径。普通读取用 GET 或 HEAD。POST 读取仍声明 `effect: "read"`，在 `account.post` 写 `{ path: "/search", fixed: { kind: "note" }, parameters: ["term"] }`。处理器调用 `request("/search", { parameters: { term }, response })`。搜索参数叫 `query` 时，输入 schema 必须有同名的必填字符串或对象，原样传给 `parameters`。分开翻页的接口可在 `post.cursor_path` 声明固定路径，只传 `{ cursor: cursor.read() }`。见 [Dropbox 搜索](../../plugins/official-integrations/catalog/src/services/dropbox/actions.ts)。GraphQL 把 `fixed` 换成常量 `graphql: "query ..."`，参数只进入 `variables`。Host 核对方法、路径、固定字段和参数名，拒绝改写文档或夹带其他操作。见 [Linear 读取](../../plugins/official-integrations/catalog/src/services/linear/actions.ts)。
- 账号已有服务声明的任一 `additional_scopes`，或服务未报告粘贴密钥的权限时，代为执行普通 JSON POST 查询须逐次确认。按 `parameters` 顺序传同名输入字段，翻页参数用 `cursor_parameter` 声明位置，例如 `start_cursor` 或 `pagination.starting_after`。宿主在运行处理器前生成预期正文，实际请求须与确认内容逐字节一致。GET 和声明了固定查询的 GraphQL 读取不受影响。
- 遇到 `service.review_required` 时，`read-capability` 和固定动作工具都还没发出请求。Agent 用原来的 `provider_id`、`capability_id` 和 `input` 调用 `change-capability`。本人核对账号、完整地址、请求头和正文后，这次确认只允许发送一次。
- `post.path` 和 `send.path` 共用下述路径模板规则，处理器传模板原文。用 `post.origin` 或 `send.origin` 指定服务 `origins` 中的精确源站，不能用 `account_origins`。多个源站时 OAuth 身份查询写完整网址。GET 和 HEAD 的每次跳转都要通过同一账号的源站检查，跨源时移除凭据。POST 和发送动作不跟随跳转。
- 默认解析 JSON。对其他响应，在 `account.response` 用 `"text"` 读取原文，用 `{ material: "report.pdf" }` 把字节存为资料并取得引用，用 `"empty"` 将成功的空响应读成 `null`。解压后上限 1 MiB。处理器的 `response` schema 分别校验字符串、资料引用对象和 `{ type: "null" }`。见 [README](../../plugins/official-integrations/catalog/src/services/huggingface/actions.ts)。
- 在 `account.headers` 声明固定协议头，例如 `{ "LinkedIn-Version": "202601", "X-Restli-Protocol-Version": "2.0.0" }`。确认卡将固定头和参数头列在目标地址下。凭据、连接、重写地址、转发、编码和方法覆盖头由 Host 保留。`response_header: "x-restli-id"` 让处理器从返回的 `header` 取编号。`cursor: { link: "after" }` 只取下一页链接的 `after` 值，`cursor: { header: "X-Next" }` 从头中取值。用 `cursor.next(nextCursor)` 保存非空值，下次从 `cursor.read()` 读出，自己构造相对路径。Host 不跟随或交出下页链接。
- 发送用 `effect: "external_send"`。在 `account` 声明 `scopes` 和 `send: { method: "PATCH", path: "/notes/{id}?teamId={teamId}&notify=true" }`。只有 `send.path` 可带查询串，参数名固定。占位符必须占满一个路径段或一个查询值，来自必填字符串或整数。Host 对每个值单独编码，拒绝空值、正反斜杠、点路径和控制字符。确认卡显示代入这些值后的完整地址。`request` 传声明的模板和方法，正文用 `JSON.stringify` 序列化去掉地址字段的原输入，头为 `{ "content-type": "application/json" }`。见 [Vercel 重新部署](../../plugins/official-integrations/catalog/src/services/vercel/actions.ts)。
- 上传加 `send.upload: { field: "file", content_type: "application/octet-stream" }`。输入只给本人选定的完整文件资料或固定成果引用。处理器不传正文或文件头。Host 取原件，复核文件与权限。Agent 每次都请本人确认账号、解析后的完整业务地址、正文或文件名和字节数，确认只用一次。其他插件和自动工作流不能发送。见 [Drive 上传](../../plugins/official-integrations/catalog/src/services/google-drive/actions.ts)。
- 有上传参数时，Host 从原输入里去掉地址和文件字段，把其余字段作为 JSON 显示并发送。`send.upload.json_header` 指定协议头，下载原件用 `post.json_header` 将读取参数放入协议头，头名须列入服务的 `parameter_headers`，不得覆盖保留头或与固定头混用。分段表单用 `send.upload.metadata_part` 指定 JSON 部分的名字，紧接着用 `field` 传原件。`multipart/related` 用 `metadata_part: { filename: "name" }` 把选中原件的文件名写入第一部分的 JSON。见 [Box 上传](../../plugins/official-integrations/catalog/src/services/box/actions.ts)。
- 纯文本邮件用 `send.encoding: "rfc5322"`，输入为 `to`、可选的 `cc`、`subject`、`text`。回复另传原邮件的 `in_reply_to`（Message-ID 头）和服务的会话编号。处理器只传路径、方法和响应 schema。Host 核对邮件头无换行，按确认卡中的原文组装邮件，在 JSON 的 `raw` 中发送 base64url，保留会话编号。见 [Gmail 回复](../../plugins/official-integrations/catalog/src/services/gmail/actions.ts)。
- 只有服务和所有登录方式都没有声明授权范围时，发送动作才可以写 `scopes: []`。服务将可补的权限列在 `additional_scopes`，`scope_upgrade` 选 `incremental` 或 `reconnect`。已知缺权时先补权。粘贴的令牌若未报告权限，允许尝试一次发送，服务明确拒绝所需权限时返回 `service.scope_required`。在 `send.definite_failures` 只列保证未发出的错误码，例如 `{ missing_scope: "scope_required" }`，收到后调用 `refuse(code)`。其他发送后错误和撤权均按 `actions.outcome_unknown` 处理，先核实结果，禁止自动重发。补权后也须重新确认。[Slack 消息搜索](https://docs.slack.dev/reference/methods/search.messages/) 需要用户令牌，动作只接受 `methods: ["token"]`。
- 需要换取短期令牌的服务在 `origins` 声明请求源站，用 `card.credential.exchange` 声明同源换取方式。Host 保管应用密钥和短期令牌，只有已确认的源站能收到对应凭据。见 [飞书发送](../../plugins/official-integrations/catalog/src/services/feishu/actions.ts)。
- 目录包按 `src/services/<service_id>/actions.ts` 发现动作。动作引用的账号必须属于目录所指的服务。文件默认导出 `{ actions: [read] }`，额外权限也在同一对象声明。独立安装的插件直接按上例注册，见[探针插件](../../examples/probe-plugin/src/service.ts)。

### 服务标识和接入方式

服务标识和接入方式都写在同一个 `connection_services[]` 条目里，由宿主读取。

- `mark: { svg_path: "assets/brand.svg" }` 指向包内 SVG，沿用插件图标的路径、打包与清洗规则。设置页用独立的 `<img>` 展示。省略时显示服务类型图标或服务 ID 的前两个字符。
- 在 `auth.methods` 的 OAuth 授权码方法中，已向服务商登记固定回调的应用可写 `callback: { path: "/api/settings/connectors/example-feed/oauth/callback" }`。把 `example-feed` 换成本服务的 `service_id`。安装包只能登记自己的这条路径，不能占用通用回调或加项目前缀。服务商要求主机名时可加 `host: "localhost"`，保留本机端口。未声明时使用通用回调。宿主按 state 取出这次授权，逐字核对实际返回地址（S-101）。
- 桌面应用的本机 MCP 可写 `{ kind: "mcp", loopback: "http://127.0.0.1:3827/mcp" }`。地址固定，不能带凭据、查询或片段。同时声明远程 MCP 时，默认使用本机地址，显式选择 HTTPS 才用远端。
- 本机程序写 `{ kind: "mcp", endpoint: "https://open.feishu.cn/", stdio: { package, entry, args, environment } }`。安装包只能复用宿主随附并锁定的整份启动配置（目标源站、入口、参数和环境变量都要一致），宿主不下载程序。参见[完整声明](../../plugins/official-integrations/catalog/src/mcp-methods.ts)。`environment` 的值是字符串模板，可引用 `{client_id}`、`{client_secret}`、`{origin}`、`{access_token}`，也可用 `{ with_token, without_token }` 按是否有用户令牌选择模板。没有令牌时省略引用它的变量。安装单单列要运行的程序和目标，用户确认后才可使用。

Host 解析 MCP 账号时可交出可信的同步 `assertCurrent`，闭包固定本次原声明与安装世代，不序列化进 SDK 配置。Agent 库让同一闭包覆盖凭据桥的等待、连接/刷新、工具调用后续配置和工作区读取、调用者等待、实际 SDK 网络派发及结果交付；validate 返回或缓存 revision 相同都不代表后续自动获准。旧调用不能在末尾换捕新世代；失效前已发出的外部请求不回滚，但晚到正文不交付且不通知 succeeded。回归：`tests/connector-mcp.test.ts` 的「RAC2885 Agent source withdrawal after validate」「RAC2885 Agent source withdrawal during an actual in-flight tool」。

**远程 MCP 声明（决定 92①）**：服务的 `auth.methods` 可写 `{ kind: "mcp", endpoint, auth }`；`endpoint` 必须为无凭据 HTTPS，`auth` 为 `oauth|bearer|either|none`。可选 `registration: "manual"`（省略为 dynamic）、`endpoint_pattern: { source, flags }`（source 以 `^` 开头、`$` 结尾，flags 为 `u` 或 `iu`）与 `token_scheme: "Sentry-Bearer"`。SDK 验证形状，目录、setup、授权、发现、刷新、工具调用和 Agent 读取同份声明。外装连接器在安装单同时确认接入方式、固定公开 HTTPS 源站和宿主回调路径。MCP 除了服务端点的源站，发现与 OAuth 请求只能去 `oauth_origins` 明写的额外源站。OAuth 授权码声明须用 S256，凭据与令牌响应只留在 Host，插件通过既有账号句柄发请求。更改包声明须重新确认，卸载或断开连接清除凭据。只写 kind 的槽保持原义。

部署客户端只给 Host 原始构建的同一插件 UUID、完整方法与原默认资源。已激活连接保存稳定来源 pin；pending、held 与单次请求另固定真实安装世代，任何等待后及 staged→final 凭据和连接提交前都核对原快照，最终同步检查到写入之间没有 await。held 释放核本次实际提交的 completion。同源重启的新操作可用，旧在途及 Agent 缓存不能借 disable/enable 复活；缺来源 pin 的旧远程 MCP 连接须重新新增，不自动猜测或迁移。飞书/Lark 的 stdio 和 Figma 的本机服务也核对原声明。显式选择 Figma HTTPS 时仍需手动注册 OAuth 应用。详见 [Integration 开发说明](../../skills/molis-plugin-dev/integrations.md)。

安装管理当前合同为 `plugins.install.preview`、`plugins.installed.list`：范围/来源与当前权限是各自输出的一部分。两者只给本人，没有 MCP 工具；确认安装仍为 `plugins.install.confirm`。

运行 `molis-work plugin install <源码目录或 package.json> [<project-id>]`，由本人的常驻 Host 一步装好（命令本身就是本人的意图，不再另加确认；不写项目装进个人空间）。给源码目录时先按 `pack` 的规则在内存里打包。界面使用相同的 `plugins.install.preview` 和 `plugins.install.confirm`。新装或更新带 OAuth／远程 MCP 声明的连接器须先在界面确认安装单列出的授权范围。相同 UUID 和内容已安装时直接返回现有安装。

包路径越界、清单副本不一致、缺少声明资源或资源摘要不符，都会在持久化之前拒绝。已确认安装的留存字节损坏时，只能用匹配安装记录摘要的包进行修复。

## 可复现验证

构建后运行 `node --import tsx --test tests/plugin-sample.e2e.test.ts tests/plugin-package.test.ts`。前者从干净目录实际调用 CLI、安装本地 SDK tarball、运行两个独立进程并核对结果/历史版本/权限/目录边界；后者验证打包、路径和链接边界。其他 Host/Runtime 定向测试覆盖崩溃恢复、卸载失败撤权和不同 UUID 的数据隔离。整体前后端用户 E2E 仍在所有重组开发完成后单独执行。

## 异步动作与原调用授权

等模型或外部服务的动作声明 `scheduling: "concurrent"`，返回后调用 dispatcher 提供的 `caller.beforeEffect()`（守 `C-09` 取消/撤权零写），随后直接保存（本机并发编辑走三方合并或两版并留，不以单人 CAS 阻断本机保存；仅「授予权限」「验收决定」与 `C-12` 云同步核精确版本，见决定 88 D6）；确认交互用 `host.confirm()`，且宿主/MCP 网关原样转出插件的 `ActionError` 拒绝文案（`#117`）。发起嵌套动作/场景时用 `retainActionAuthority(caller, originReference, caller.beforeEffect)` 保留外层执行检查（原动作就是正在执行的这个时不写 `provider_id`）；仅复查权限字符串不能识别同名提供方已被替换。来源同步另持有按数据库、项目和来源隔离的活动租约。失去授权时保留此前的未确认记录用于恢复，不补写失败记录或伪造成功。

提供方在 `action.execution` 声明执行事实：`timeout_ms` 是处理器开始执行后的等待上限，`cost` 为 `none` / `metered` / `unknown`，`max_calls_per_minute` 是同一 actor、项目、安装实例滚动一分钟内的接受次数。未声明费用保持 unknown；未声明时限/频率不自动加限。Kernel 对声明的时限与频率统一执行，切换用户、Agent、Workflow、MCP 或插件入口不能重置同一身份的预算。限额是当前注册实例的本机保护，不是跨进程计费账本；重启或重新注册会重置计数。

例如调用收费文字模型的能力声明 `execution: { timeout_ms: 120000, cost: "metered", max_calls_per_minute: 20 }`。声明不代替 `scheduling: "concurrent"`、权限或模型服务自己的预算。超时停止本机等待并中止传给处理器的 signal，外部副作用可能已经发生，不自动重试；每次异步等待后仍须调用 `beforeEffect()` 才能提交。同步阻塞代码无法靠 JavaScript 定时器抢占。Agent 可以使用更严格的入口时限；生成插件的 sandbox 依据共同目录选择时限和慢操作通道，费用未知不能显示成免费。老生成物只转换历史输入输出，模型和提醒执行仍走当前 ActionService。

记录要算在某个 Runtime 会话名下的写入动作声明 `authorship: "session"`（Goals 的写入都是）：经 MCP 调用时宿主要求客户端给出稳定会话，否则拒绝（动作服务在派发处检查，经包装动作发起的嵌套调用同样被拒），并把 `runtime:<客户端>:<会话>` 作为审计作者传进 `caller.audit_actor_id`。没有声明的动作，客户端有会话时同样带上，没有也照常执行。

## 单次 AI 能力与 Host 取消

Coding 草稿、Cognia 知识生成等工具为空的调用使用 Home 共享推理入口；插件拥有提示词和领域校验，Host 拥有模型/凭据绑定。需要结构结果、执行引用、进度或 typed usage 时使用 `hostTextGeneration`，标准接线见 [Prologue AI 手册](PROLOGUE-AI.md) 与 [开发 Skill](../../skills/molis-prologue-ai/SKILL.md)。

Host Capability 可选调用参数 `signal` 由 Plugin SDK 传递给 Host invocation；取消只收紧本次操作，不授予任何身份/权限。`before_effect` 与原调用持续授权检查仍保留，不能用成功收到模型文字代替提交前检查。

Artifact 输入通知刷新当前投影，不是一次性业务命令。`onUpstreamReady(inputs, context)` 接到完整固定版本；异步读取后、更新投影前调用 `context.beforeEffect()`，并把 `context.signal` 传给可取消操作。Host 从领域已提交 journal 发现失效/归档并重新计算已有输入图；不可用版本不再投递，旧实例和旧输入的晚结果拒绝提交。新实例重新读取当前输入，不能把重启通知当成再次执行外部操作的授权。

Coding `run-updated` 与 Git `operation-updated` 是 v1 刷新提示：前者来自后台 Run 的停止/待核对状态，后者来自 Prologue 已核对的 Effect/dispatch 回执。失败和 unknown 保留原语义，不宣称文件修改成功。恢复历史不产生新执行通知；Git 订阅后只让 Host 视图 revision 失效，页面重新读取原接口。提示丢失靠首次进入、重新连接时读当前事实恢复，不能据此自动重跑模型或 Git；可靠业务提交仍须其 owner 的事务/持久协议。

Coding 固定计划 `coding.plan.v1` 保存原任务、计划与会话/轮次引用，不保存本机目录。目录仍留在本机草稿和原规划 Run；实际执行通过当前授权读取本机已完成的 planner Run，核对同一目录，不从可携带来源取得权限。同步的固定版本可只读引用，没有原执行时须重新规划。旧 schema 不作读取回退；这不包括 Coding 私有草稿同步。

同步轮次开始时，精确身份下已选择但不可用的集合使整轮保持未完成，不更新上次成功时间；其他健康集合继续。停用或格式改变不会被冒充空成功，也不会自动选择新版。

同步接收不能只凭外层标题创建目标项目。Goal 聚合在创建前完整纯校验各 owner 声明的表/字段、业务关联、Journal/回执及序号锚点；坏内容不留下空项目。共享 Journal 格式检查复用 Storage 的公开 `validateProjectReplicaJournal`；真正应用仍在目标事务核对稳定 ID 归属与外键，纯检查不授予权限。

项目 section 的 `beforeClear` 在目标事务内、删行之前检查同一次读取的本机事实；替换和墓碑都经过，拒绝不留下可复用捕获。Coding 用它保护活动执行，恢复仅合并本机已有 Runtime 绑定，不继承源设备权限。`journalColumns` 只允许本 section 已声明的列，用于避免本机执行缓存更新反复入同步队列。Coding 会话元数据、计划及未发送输入共同占一个项目一致性单元（在 Coding 自己的分区库里，经 `services.database`），本机编辑高水位不上传且删除后保留；库版本以当前 owner 声明为准，不匹配的库只拒绝，Runtime 对话以只读历史保存，不恢复执行授权。

Coding 的未发送文本及待答草稿由 `CodingSessionStore.inputs` 单一 SQL owner 维护。正常 `coding.sessions.read` 返回 `input_revision`；`coding.sessions.update` 在写入任一草稿字段时要求原 `expected_input_revision`，缺失或过期返回冲突，不能同时写入请求内其他偏好。页面保留原编辑基线（包括刷新后的窗口缓存），后台新版本不替旧编辑补权；冲突通过标准对比对话框明确采用或按所见版本保存。已接受 Run 只清除启动前捕获的同版本、同正文草稿，不清除后来的输入或待答内容。现行动作固定 v1，既有调用须补充原编辑版本；该修改动作仍仅本人 LOCAL 使用，不新增 MCP 工具。


Runtime 插件用 `context.services.materials` 读取材料（第 113 批 P3：同空间已启用的插件都拿得到这项服务，每次调用问权限服务；`materials:read`、`materials:original` 是读，按同空间默认放行，`materials:fetch` 外发、`materials:fetch_local` 读本机页面，只认本人安装、启用时记下的长期允许；调用所在的动作仍要在自己的 `permissions` 里写对应许可）：`materials:read` 下有 `extract({ file_name, bytes }, options)` 与按上传文件批量读文档的 `readDocuments([{ file_name, data_base64 }], options)`（文本、Markdown、HTML、CSV、Word 等文档文件，返回名字、格式、内容、覆盖情况和警告，格式或体积不合格直接以 `material.*` 码拒绝），`materials:fetch` 下有 `readSource(url, options)`。插件主动调用时只许公网地址。本人在工作台粘贴的确切网址可在当前安装的本次直接动作中读取内网文档，回环服务必须有明确的回环主机名或字面地址。插件自调按公网规则处理。`readSource(url, { allowedDomains })` 可以把整次读取限在最多 20 个精确的小写域名内：首个请求、每次重定向、来源的接口、字幕与图片请求都只许这些主机，别的主机在查找和连接之前就以 `material.source.domain_not_allowed` 拒绝，列表不合格以 `plugin.materials_domains_invalid` 拒绝；不给就是所有公网主机。同在 `materials:read` 下还有 `imageTextAvailable()`，只回答本机能不能识别图片文字。`materials:fetch_local` 下有 `readLocalPage(url)`，读本机 HTTP 页面：地址只是 `127.0.0.1`、`[::1]`、`localhost`，不带账号密码，宿主自己的端口不在内，重定向每一跳再查；没有本人同意的长期允许，本机地址仍然读不了。`materials:original` 下有 `claimOriginal(recordKey)`、`readOriginal(recordKey, { maxBytes })`、`releaseOriginal(recordKey)`：用户导入文件时，宿主入口把那个文件的路径交给这一次路由请求，插件在导入的动作里用自己的记录键 `claimOriginal` 把它登记下来（插件拿不到路径，也给不出路径；不是宿主入口交来的导入调用一律 `plugin.materials_original_not_offered`），之后 `readOriginal` 只读这份登记，读之前宿主重新解析真实路径，与登记值不同（文件被换成符号链接、移走、变成目录）就拒，上限 32 MiB，不列目录、不写。登记按插件、安装和记录键存，同一个安装重装后仍在。升级预检没有这项服务；沙箱执行的包经 broker 的 `sdk.materials` 用同一份（第 113 批 X-2a 起代码包在 ExtensionHost 里拿到同一份宿主客户端，同意 `materials:fetch` 即可读任何公开网页，S-93）；调用必须位于自己安装、声明对应权限的并发动作。上传解析用 SDK `decodeMaterialUpload`（安全文件名、支持格式、规范 Base64、非空且最多 25 MiB），不再复制检查。公共材料提取遵守 `contracts/services/materials`：Host 负责 UTF-8/HTML、PDF worker 与原生 OCR（识别语言为简体中文、繁体中文、英文、日文）；音视频不转写（第 112 批），上传会以 `material.unsupported` 拒绝；插件持有原件身份和业务引用。检查覆盖信息与容量截断，传递取消，在等待后复查执行权限。灵光和 onboarding 已共用提取口；生成摘要继续走 Prologue。

声明 Agent 的插件可用 `services.savedHistory.view(json)` 校验并展示已持有的 SDK 归档。该服务是纯解析，不读会话文件、不启动 Runtime、不导入会话；停止的实例不能调用。

导出已有历史用 `services.savedHistory.read(runtimeId, sessionId)`，传入记录原有的 Runtime 与会话标识；宿主校验当前授权、Runtime 支持情况及项目、插件、actor 归属。插件不按引擎名分支，不把其他 Runtime 的同名会话交给默认引擎读取；不支持时保留待同步记录并报告失败。

Shelf 的 PDF 预览与文字提取、OCR 同样走此端口。语言选项属于提取请求，逐行置信度来自 `pages[].lines`，不以页平均值代替；“待确认”、来源标题和不完整提示由业务组织。多选逐项处理。标准输入仍限 25 MiB，Shelf 由可信 Host 明确采用 32 MiB，不改变其他上传端限额。原调用撤权、取消或输入 hash 改变后不写成果或失败成果。

显式网页读取用同一合同的 `MaterialWebsiteReader`：Host 限制 HTTP(S)、跳转、总时限与解压后字节数，复用 HTML 提取；传递 signal / beforeDispatch，业务提交前仍需 beforeEffect 和来源版本检查。Shelf 只组织网页材料、链接与失败提示，Artifacts 只组织导入文档，不得互相导入解析实现。普通抓取失败可以按产品约定保留链接，取消或撤权不能退化成“成功保存链接”。

HTML 与 PDF/文档解析复用 Host 的可终止 worker 生命周期；不能只给网络阶段设定时器，却让畸形 HTML 在主线程无限解析。Artifacts 的异步 readHtml 保留原 HTML 与既有正文限额，解析后复核 beforeSave 和 signal；不要套用网页的部分正文策略。

Pages 的 prepareImport 是 Host 注入端口：公共 MaterialDocumentReader 负责 UTF 编码、ZIP/DOCX 和容量限制，插件的 preparePagesImport 只将公共正文转换为编辑器文档。预览和提交共用装配，解析等待后复核权限与取消，再沿原事务提交；批次损坏不能导致部分写入。

页面通过 `ui.style_features` 声明所需的组件样式，客户端只使用本框的 `host` 和公开 SDK。隐藏时框可能保留。用 `host.scope.whenVisible` 启停依赖可见性的读取与订阅，用 `host.scope.own` 登记卸载清理。资源加载失败时，重试只重载界面，不重发模型或副作用请求。

### 跟随主区对象的侧栏与原线程助理回复

按[右栏视图](#右栏视图)声明跟随关系。工作台依据聚焦窗格的对象决定入口是否可用，切换文档不会自动展开已收起的右栏或抢走普通工具。对象上下文只供定位，读写仍由提供方检查项目和权限。按[跟随对象的步骤](../../skills/molis-plugin-dev/ui.md#following-the-focused-object)发布主区选择、接收上下文并核对回执。需要向主区发命令时，可对照 [Pages 评论](../../plugins/native/pages/src/comment-side-client.ts)。

提供方用两条用户专属、项目范围动作声明 `action.thread_source: { role: "context" | "reply", subject_kind }`。同一提供方和对象种类只能有一个可用的读取入口与回复入口。context 查询接收 `subject_id, thread_id, message_id`，返回 `AssistantThreadContext`（文档与线程快照、截断标记、原用户消息）。其中 `text` 最多 100,000 个 UTF-16 单元（一个 🟢 算两个），超出时宿主拒收整份上下文（`actions.output_invalid`），不替提供方截断；提供方自己挑要带的部分并置 `truncated`（Pages 文档开头与线程最近部分各取至多 30,000 个单元）。宿主再把它按每段至多 18,000 个单元交给模型，只在完整字符之间分段，每段能单独解码，各段按序拼回即原文。reply 命令只接收 `subject_id, thread_id`，内容、作者和运行标识从可信的 `ActionCallContext.assistant_reply` 读取，业务输入不得提供这些身份。

宿主的 `assistant.threads.start/status/retry/stop` 统一管理执行与投递，使用同一个 Home 的 Prologue。普通评论不调用它；只有用户明确请求助理回复才发 start。保存评论与调用模型分别幂等，重试已完成的运行只重投递；正文仍由原插件独占管理。Pages 是第一项实现，动作与侧栏协议不要求助理导入 Pages。

评论上下文读取动作可接受用户明确提供的 `draft: { text, revision }`（公开类型 `AssistantThreadDraft`）：owner 先核对它的基准版本与当前对象权限，再返回带「未保存草稿」标识的上下文。它不授予写正文的权限，也不替换保存后的对象；未声明支持的 owner 不接收该可选输入。
### 个人同步附件投影（2026-10-17，本地隔离验证）

本机保护提供方可复用 Storage `createLocalPayloadProtection`，显式绑定原 SecretStore、密钥引用、空间/集合作用域和完整已存数据检查。它与 Search 复用同一个内部 AEAD 实现，保留 Search 原密文格式；指纹仍在或仍有保护数据时，密钥丢失或替换拒绝读写。只有密钥、指纹均不存在且没有任何保护数据时，才可作为全新状态初始化。读取不创建 key，实际业务 owner 仍须接线和验证。

私密 SQLite owner 的本机技术记录可经 `SyncLocalProtection` 保护；`createSqliteReplica({..}, {protection,..})` 对待发送、冲突及恢复正文使用同一个稳定键/用途绑定序列化器。端口仅来自可信组合根，不进入网络或携带密钥，提供方另须绑定 Home/空间/集合。可信 Host 同时在 `SyncRegistration.protection` 提供该端口，共同协调器在本机库按集合固定模式，下载分块和延迟事件密封且不降级；`hasProtectedSyncPayloads` 供密钥 owner 只读检查缓存，不创建缺失库。当前格式不是旧库转换器，也不表示 Work 会话已接入。

跨对象关系的被动历史通过 contracts `ContextHistoryReplication` 交给 Ledger 的公开 `createContextHistoryReplication`，可信 owner 明确来源模块、分区及关系/目标类型。完整历史的替换和尾检在同连接事务执行，拒绝跨来源键占用、非连续修订和未知字段；不经正常绑定命令重放，不授予内容访问或执行权限。上层 replica 仍须负责冲突确认与未采用分支保留，不向页面或插件直接暴露该可信端口。

旧 Work 会话及其交接同步已随 SC-4 移除，当前 Host 个人空间同步目录里不再有「工作会话与交接」集合；外部 AI 会话由 `horizontal/sessions` 在本机管理、原文不落库也不进入个人空间同步目录。

成果与过程项的固定版本是平台集合（`PLATFORM_SYNC_COLLECTIONS` 的 `artifacts` 主人，`store:'library'|'process'`），属于分区主库平台表（`partition-platform`），不是插件绑定。成果和过程项由原 Artifacts Module 的同一个版本引擎处理，但分别勾选，使用各自的表、日志与游标；过程项不进入成果库。过程项带着内容同步；成果库只同步自己保存正文的版本（本人导入的文件、从工作资产包还原的版本），正文和超过 6 MB 的导入原件作为这条同步事件的附件；主人自存的版本成果库不同步，另一台设备上的成果库从主人重建（主人的记录见下一段）。Host 完整解码并通过 owner 的纯校验，但**从不创建目标分区**：分区只由目录集合建立，目标分区未到时这条内容记为暂时不可用、等目录同步后自动重试。同版本正文不同、跨项目身份与迟到撤权拒绝。恢复固定计划、变更集等内容不安装、启用或执行生产者，也不继承批准。此集合不包括插件私有草稿或 Work 会话。

插件自存的固定版本（`molis_fixed_versions`）由平台另外同步，插件不用声明：每个这样的插件有一个平台集合 `@fixed_versions`，随「成果及固定版本」这一个选择一起开关，后装的插件自动加入。每条记录的正文作为附件走；对象移到别的项目后，另一台设备上的记录和正文跟着走，不重新下载。

同步范围按分区 3 种（`PARTITION_SYNC_SCOPES`：分区主库平台表、插件独立库、分区文件）+ Home 2 种（`HOME_SYNC_SCOPES`：`home-document` 归 `system.shelf`、`home-store` 归系统），定义在 `@molis-ai/molis-work-contracts/modules/sync-replication`。Shelf 的 `copies` 在 Manifest 声明 `owner_document`，由宿主目录的 `syncDocuments` 提供文件操作。发现不会建立分区、启用插件或自动勾选集合。每个集合有独立的日志和游标。

插件在 Manifest 的 `sync.collections` 声明每个集合的键、可携带的表和列、依赖，以及 `adapter.conflict: "keep-both"`。分区库普通父子记录使用 `aggregates`，整组项目事实使用 `sections`。选择 `adapter.projection: "declared"` 时，平台按声明跟踪本机写入、生成增量和应用远端记录。安装外部插件后，当前分区立即可发现其集合，是否同步由本人选择。

例如，笔记表在本安装的分区库中，用 `id` 作主键，另有只在本机使用的列。以下集合只传 `id` 和 `text`。

```json
{
  "id": "notes", "title": "笔记", "schema_version": 1, "requires": [],
  "adapter": { "projection": "declared", "conflict": "keep-both" },
  "aggregates": [{ "kind": "note", "table": "notes", "columns": ["id", "text"], "children": [] }]
}
```

需要领域校验、附件字节或接收后处理的集合使用 `projection: "owner"`。插件通过 `syncProjection` 或当前激活的 `syncProjections` 提供这些操作。Host 校验表和字段属于当前安装，持有同步日志，复核成员、读写权限和实例。Coding 只在会话插件运行时准备已保存的历史，活动或待核对的执行会阻止替换。收到远端删除时，本机未上传的编辑和删除请求一并保留，供本人选择。

私有 KV 的字典可声明 `private_document.storage_key` 和 `records`，动作与同步适配器通过 SDK 的 `openPrivateSyncDocument` 使用同一份原子文档。[可独立打包的样例](../../examples/personal-sync-plugin/README.md)

Module 项目内容的 `ProjectReplicaDefinition` 明确声明 `assetKind`、可携带字段及范围、语义校验，可提供纯 `project`/`restore` 投影：导出删除本机连接状态，恢复只合并同事务捕获的目标本机状态，不把这些状态传给云端。Host 在可信组合根解析 owner 定义，同步模块的 `createProjectContentReplicaFactory` 负责事务技术。工作台不新增 Module 实现依赖，Host 不另维护逐插件名单。没有自己根表的 owner 经可信组合根传入明确的项目 ID 安装日志，不能借用别人的根表声明。Sources、Attention、Feed/Signal 使用此路径。

`contentRefs` 是 owner 对已选字段中确切证据正文引用的声明，不是扫描任意 JSON 的提示。Feed/Signal 经共同 JSON/R2 投影传递原字节，Host 校验归属、字段、固定历史、摘要和全部内容后复查授权，目标使用自己的 Home 密钥重加密；密钥、密文路径与监听状态不传。未知引用或缺失正文不能假报同步成功。Storage `receiveProjectReplicaRows` 按本版本读收到的副本（决定 105）：在场的单元格检查类型、`_json`、键与归属；缺的表与列在应用时沿用本机值（新行取列默认值，`NOT NULL` 又无默认值则成冲突）；本版本不认识的表、列与部分原样保存并随本机副本回传。它不授予内容读取权。写入按键原地比对：先在同事务捕获本机行交 owner 的 `beforeClear`/`restore`，再删副本里没有的行、更新变了的行、插入新行，本版本不认识的表不动。

集合 `requires` 从同一目录派生成 `SyncRegistration.dependencies` 的插件 UUID、集合与同步格式标识。保存配置前检查所选依赖闭包，不能替用户自动选择；远端共享策略缺失依赖只阻止对应消费者，不清它的原队列，也不阻断无关集合。接入了声明但缺少必要适配器时不能视为可同步。

持续实施中的公共辅助：平台按集合提供 SDK `createSyncJsonContent`，有自定义附件的插件在领域投影中提供 codec，投影 owner 选出的业务 JSON，不是 SQLite 备份；owner 的 `project/restore` 可声明实际图片字节（Pages 正文、Issue 图片列）。`next({excludeKeys})` 跳过坏项但保留源和队列；显式 `receive(event,{retry:true})` 不回退游标、不覆盖该资产更新的 head。共同隔离与流游标使用同步控制库，不变更各 owner 的领域 Schema。当前新增内容以本轮回归记录为准，不因有导出就宣称全部插件覆盖完成。

冲突读取与保留版本经 `SyncReplicaAdapter` 的 owner 端口：`inspectConflict` / `recoveries` / `inspectRecovery`；处置携带查看时的远端修订，`restoreRecovery` 同事务核对当前 head、待提交/冲突和授权，再经原 owner 恢复并产生新上传。分区只转换恢复标识，不恢复审批、运行租约或执行现场。

当前 `acknowledge(key,operationId,revision)` 必须原子核对冻结操作并仅确认其序号前缀，后来的编辑保留；服务端写入及幂等重放均给出相同 revision。ACK 不推进集合下载游标，已确认的同键 head 重播不再应用，不能因此跳过其他资产。公共 Storage 和分区包装共用此语义；压缩冗余传输事件仍保留 head、紧凑回执及 owner 固定历史。

`platform/sync-transport` 新增 `SyncBlobReference`、`SyncBlobSource`、`SyncContentCodec`。owner 在现有 `SyncRegistration.content` 中把真实保存内容投影为摘要和长度，以及其有权读取的字节；平台统一处理私有 R2、D1 容量预留、分块回执和恢复，不扫描 JSON 猜附件，不上传数据库或任意目录。接收端仅可读取当前事件声明且 owner 认可的引用，校验长度与 SHA-256、重查授权后交回 owner 原子应用。可见业务格式仍由 owner 负责，网络引用不是可执行代码或外部授权。

Goal 项目一致性单元也消费该接口：超过 64 KiB 的完整事实按 1 MiB 字节块表示，D1 保留绑定空间/项目的摘要清单。所有引用、块与全体摘要验证完成，再还原原格式并交给 Goals/Governance/ContextLedger 的既有校验与同一事务。最大完整聚合 100000000 字节，不等于可绕过账号额度；并发冲突仍是整项目，不按块合并。现行 inline 与块表示不接受未知格式，不包含执行授权；其他插件不因此自动获得大对象或本地文件同步。

Artifact 的导入原文件、较大版本正文和 Goal 项目聚合均使用这条传输路径。已安装的插件也可以通过声明集合和附件投影传输自身有权读取的字节。D1 的结构化记录及 R2 字节/预留共用 100 MB；暂存到期与 30 天引用清理待后续。设备开关和手动单轮行为不变，线上部署需单独批准。

Host 生命周期接纳使用 `SyncRegistration.withMutation(scope, commit)`：普通接收、自动/显式重试、冲突选择和本机历史恢复共用异步预留边界，预留内只能调用一次同步提交。等待后的实际 adapter 仍重检 CAS；预留结束后保存的回调已关闭，不能迟到写入。`prepare` 只能做非破坏性准备，不得提前回收/删除。此端口属于可信 Host 装配，不增加插件权限。

Projects 的同步生命周期只在可信 Host 预留许可 `authorizeLifecycle(key,recycled)` 下由 owner 在最终接收事务写入；无许可继续拒绝删除和回收项恢复。目录的回收记录可独立于项目原件保留未知项目墓碑，不能创建占位项目，也不把墓碑当可见回收条目。不自动迁移旧库；当前 Host 注册接线尚未完成。

项目注册经可信常驻 `ProjectDeletionService.admitSync` 接纳删除和恢复；许可只在最终同步提交回调中有效。旧事件/本人回执/已知冲突不提前释放 Runtime；显式选择和恢复在等待前检查所查看的版本，最终 owner 仍复查。未知项目删除不创建原件；恢复的准备只创建被墓碑隐藏的原件，不改变回收状态。所有已注册子 owner 都需给出指定项目的未结算判断，未覆盖或不可用时继续拒绝，不能以当前接线声明整体生命周期已验收。

本地空间复制经独立 `ProjectCopyOwner` 数据端口，源只读、目标新身份，普通正文不搜索替换 ID。放置服务 `previewProjectCopy` 求明确依赖闭包，确认前重新读取完整根记录及关联；缺失 owner/内容、未选项目或旧指纹拒绝。`projectCopyIdentities` 绑定源/目标空间和持久操作身份，重试映射相同；映射函数不是持久回执。当前 4 类 owner 端口与双项目验证不代表整项目入口或全部覆盖。离线/容量不足允许完整个人本机副本并显示待同步，不改变设备同步开关或集合选择。接入约束见 [Sync & Replication](../modules/sync-replication.md)。

个人空间复制当前另有 `createProjectCopyJournal`/`executeProjectCopy` 的本机持久计划与阶段编排：先落回执再写 owner，新尝试使旧检查失效，完成或失败后保留的检查均关闭；批次让出事件循环后复核授权。目标编辑或删除历史拒绝覆盖/重建。Images 已沿同一目录增加完整原件复制端口，连接和 runner 不复制。Host 文档注册在授权生命周期内复用适配器，使 Shelf 清理游标跨批次推进；缓存每次仍复查授权。这些能力尚未替代实际项目文件暂存、其余 owner 和整项目 HTTP/UI 装配。

服务提供方的 `health()` 可返回非敏感的 `account: { login, account_id? }`。该字段只能来自本次已认证的服务身份响应；优先携带稳定账号 id，不从显示标签或 message 文案推断。Host 连接检查将它与当前配置修订关联，跨入口恢复等待据此防止自动换用另一账号；没有身份查询能力的服务保持账号未知。

连接的业务使用位置由消费方通过 `defineConnectorUsagesAction` 报告（contracts 的 `services/connector-host`）。输入是连接 id，输出是 owner 当前保存的使用位置、启用状态和已有业务动作引用及非敏感对象参数。共同目录按 `molis.connector-usages.input.v1` / `output.v1` 发现查询，由 `connectors.usages.read` 以原调用者权限汇总；没有宿主插件白名单和第二份绑定库。Feed 只返回当前项目来源，Images 返回原生图配置，Functions 返回使用当前绑定账号的判断规则；模型配置不伪称所有文本动作都固定使用该账号。查询不调用业务操作，展示的操作仍按当前目录权限、作用域与可用性决定是否可用。


## 用本人的服务账号发请求（`services.connections`）

插件要以用户本人的身份读写某个服务（例如读 GitHub 通知），不自己存令牌，也不让人把令牌填进插件：Manifest 声明权限 `connections:use`，并在 `connections.slots` 里列出连接槽：

```json
"connections": { "slots": [{ "slot_id": "github", "service_id": "github", "reason": "读取本人的 GitHub 通知" }] }
```

`service_id` 对应 Home 已登记的服务。每个服务 ID 只由一个插件登记，多个插件可以在槽里引用同一个 ID。服务包括 GitHub、Gmail、Google Calendar、Microsoft Graph 系、Notion、Slack、Discord、GitLab、Figma、Linear、ClickUp、monday.com、Cloudflare，以及按租户分地址的 Salesforce、Jira、Confluence——绑定后用 `describe(slot_id)` 读 `origin`；先用应用凭据换令牌的飞书、Lark、企业微信不走槽请求。没有权限的槽、多写的字段、重复的槽，解析 Manifest 时就拒（`plugin.declaration_invalid`）。槽绑哪个账号由人选（`connectors.plugin_slot.bind`，只对 `user` 开放，只认这里装着的、Manifest 里声明了这个按安装绑定的槽与服务；人在「外部连接 › 插件用的账号」里选）；没绑时请求照发，不带凭据。

一条记录一个账号（例如每个订阅来源各用一个账号）时，槽写 `"binding": "per_record"`：人在某个项目里为插件的一条记录选账号（`connectors.plugin_slot.record.bind`，只对 `user`，项目取调用上下文），插件发请求时写 `record_key`（至多 128 个字符，不含 `/`、`:` 和控制字符），只在本项目的调用里有效；`describe(slot_id, record_key)` 读有没有绑、账号显示名和状态，看不到是哪条连接；插件删记录时用 `release(slot_id, record_key)` 解除，之后这条记录的请求不带凭据。插件不能绑账号。不写 `binding` 就是按安装（`installation`）：一个安装一个账号，各项目共用。绑了 OAuth 账号的请求得到 401 时，宿主刷新一次令牌、把同一个请求重发一次；第二次还是 401 就原样交回，插件看到的只有 `status`，看不到令牌。

在本插件自己声明了 `connections:use` 的并发动作（`scheduling: "concurrent"`）里调：

```ts
const response = await context.services.connections!.request("github", { url: "https://api.github.com/notifications" });
// { status, headers, body, authenticated }
await caller.beforeEffect(); // 写业务记录之前
```

- 地址必须是该服务的固定来源；别的地址（没绑账号也一样）都是 `connector.plugin_requests.origin_refused`。按租户分地址的服务只能发到所绑账号连接时的那个站点（`describe` 给的 `origin`），没绑账号时不发；Jira、Confluence 的 OAuth 账号也照写站点地址，宿主转到 Atlassian 网关。
- 不能自己写 `Authorization`、`Cookie`、`Proxy-Authorization`、`PRIVATE-TOKEN`、`X-Figma-Token`、`Host` 与连接类的头，不带账号密码与片段；GET/HEAD 不带内容，内容多大由插件自己定（平台不设上限）；只读动作只能发 GET/HEAD。
- 绑了账号时宿主按该服务要的写法加凭据（多数是 `Bearer`；Discord 令牌 `Bot`、GitLab 令牌 `PRIVATE-TOKEN`、Figma 令牌 `X-Figma-Token`、Linear/ClickUp/monday.com 令牌不带前缀、Jira/Confluence 令牌 `Basic`），插件看不到凭据，`authenticated` 说这次带没带；绑的账号断开或不能用时拒绝（`connector.plugin_requests.connection_unavailable`），不改成匿名发。
- 跳转只跟到这个请求本身能去的地方：该服务的来源之内（按租户分地址或钉住站点的账号只在同一个来源内），每一跳重新检查，离开原来源就不带凭据；去别处的跳转不跟，3xx 原样交回（`location` 在头里），所以写请求被服务端收下后跳去别处，你拿到的就是那个 3xx；写请求派出后下一跳才失败的，是 `actions.outcome_unknown`，先核对再重试；返回的头只留内容类型、缓存、`link`、`x-ratelimit-*` 等固定的一组；15 秒超时，1 MB 上限；令牌过期的 401 原样交回。
- 只能在本实例自己的动作或保留的后台作业里用；`start`、路由、场景回调、别的安装的调用都拒（`plugin.connections_call_required`）。授权每次都重查，取消、撤权、停用后不发也不交回。
- 装好的代码包与自带插件同一套：在 Manifest 声明、经 `context.services.connections` 拿到同一份客户端，宿主按上面各条查（`docs/system/SECURITY-INVARIANTS.md` S-60）。

规则与拒绝测试见 `docs/system/SECURITY-INVARIANTS.md` S-57。

## 读人授权的本机目录（`services.directory`）

插件要读人指定的本机目录（不是项目工作目录），在 Manifest 声明 `directory:read` 权限，安装确认里照常列出。目录只能由人经宿主的系统选择器给出：插件页面向 `POST /api/host/directory-grants`（项目页走 `/projects/<id>/api/host/directory-grants`）发 `{ plugin_id }`，选中后拿到 `grant_id`，再交给自己的动作，动作里用 `context.services.directory.read({ grant_id, path, kind })` 按相对路径读（`kind` 是 `directory`、`text` 或 `bytes`，各有上限；链接、`..` 和目录之外的路径拒）。

授权一直有效，直到人在平台设置「权限与放行」的本机目录一节（`/settings/authorizations`）撤回；插件升级照用，卸载或删项目时撤掉（用户 2026-10-25 定，PG-049）。Agent、工作流、MCP 和插件自己的后台任务调到你的动作时也能读，但每一次读都记进那一页并通知本人，所以只在需要时读。目录被移走或换掉时读到 `changed`，请人重新选。插件自己的设置里可以放一个跳转：`/settings/authorizations?plugin=<你的 plugin_id>`。规则与拒绝测试见 `docs/system/SECURITY-INVARIANTS.md` S-83。

## Home 主人的私有文件树

插件在自己的 Manifest 里声明 `owner_files: { entries, read_permission, write_permission }`（PG-102，写在 Manifest、不写在宿主条目上；读写权限和 `storage:private` 都要在 Manifest 的 permissions 里）。文件夹是实例所在根下的 `plugin-files/<plugin_uuid>/`（分区里是分区根，Home 实例是 Home），声明的条目直接放在里面；路径只由 `packages/storage` 的 `ownerFilesBase` 按插件 UUID 求，插件不起目录名，一个根里一个 UUID 只有一条安装记录，所以文件夹就是这个安装的；文件夹在第一次写时才建，只读或启动不留任何东西。项目插件声明文件被拒，代码包不在宿主启动名单里声明（它的文件走按安装分开的文件端口），码 `plugin.declaration_invalid`；升级预检不能获得服务。Images 插件与平台置物架都使用此服务。

`services.ownerFiles.stat/read/list(relative)` 在本安装正在执行的真实动作里需要动作和原调用者的读权限。`write(run)` 需要 command 和原写权限，等待原 `beforeEffect()` 后才给 writer；回调可以是异步的，writer 活到回调落定为止，每个原语继续复核原调用（仍在进行）、安装与取消，回调返回、抛错或 Promise 落定后 writer 永久失效。每次调用各自是一笔写入，回调在等待中被结束时之前已写的留着，要紧的写用 `replaceFileAtomic` 或放在等待之前。Writer 内读取沿写权限，不借新动作延长旧句柄。动作之外（`start`、`start` 里设的定时器、路由）没有原调用者可问，凭这个安装当前的授权决定：`storage:private` 加文件权限都在现行授权里才读写（与其他服务在动作之外的规则一致，`assertPluginActionCurrent`）；停用、卸载、撤权、停止之后不能写（停止后的调用静默失效，BL-411），别的实例的动作里、场景里一律拒绝。初始文件由实例在自己的 `start` 里写（平台置物架的首次示例也走这条路径），不再有宿主启动钩子。新建文件和目录只有 Host 的用户可读写（0o600/0o700），`setAccess` 的只读是 0o400/0o500、读写是 0o600/0o700，不留组和其他人的权限位（V-30）。

路径是已声明顶层下的严格相对路径，可包含 Unicode；软硬链接、特殊节点和不安全子树均拒绝。create/copy 独占，replace 要已有文件；replaceFileAtomic 使用同目录独占临时文件，rename 前失败保留原字节并清本次临时文件。removeTree 先预检且不删除声明目录顶层。读写无额外32MiB限制，仍受运行环境字节上限约束。没有多文件事务、掉电持久或同 OS 用户并发替换父目录防护的承诺；同步成功后又抛错不会回滚此前合法写入。

## 生图与项目清理

插件在自己的 Manifest 里声明 `image_generation`（PG-102，和 `databases.partition`、`owner_files` 一样写在 Manifest、不写在宿主条目上；`storage:private`、`model:invoke` 和声明里的权限都要在 Manifest 的 permissions 里），得到 `services.imageGeneration`。声明只写读、绑定、生成三项权限（`read_permission`、`write_permission`、`generate_permission`）；生图槽绑定在宿主按插件 UUID 派生的命名空间下，插件不写名字。装在任意分区里的插件同样拿到这项服务（用户 2026-11-28 定，第 109 批），用的是本人在设置里配好的生图服务，连接与绑定在 Home、跟着本人；装好的代码包同样在 Manifest 写 `image_generation`。

插件不在 Manifest 里自报模型选择，平台也不替插件存模型选择（第 113 批 X-2a 删去了 `effects.modelSettings` 与 `services.model.configuration`）。要让人给插件选模型，把选择当作普通的个人设置，由插件自己的设置动作读写，调用时把它作为 `services.model` 的 `selection` 传入：所选模型不可用就拒绝，不替换；`availability(selection)` 先问能不能用。

生图服务提供 connections/inspect/bind/unbind/generate，命名空间与权限来自 Manifest 的声明。只读发现只查看连接信息，解密凭据和固定目标地址由 Host 在对应的授权操作中完成。连接、凭据及派出归 Host/Connector/agent-host，插件负责任务调度、业务记录与字节验证。调用方从 `inspect` 取得 `revision` 作为派出前提，并记住当次绑定的 `authorization_id`。账号改名会改变修订号，已发出的任务仍可保存图片。后续写文件和提交任务前要经过 `beforeEffect()`，并同步核对原绑定仍可用且授权标识一致。取消、撤权、停用或解绑都会阻止后续业务写入，重新连接可用于新请求。

删项目时插件不被通知，也不跑自己的代码：平台在同一轮里先停掉它经 `services.background` 在这个项目里受理的执行和登记的作业（control 的 signal 中止，结果与失败都不交付），再删它的这个项目的数据，中间不 await。

每个分区一份的数据在 Manifest 声明 `databases.partition`（统一 WAL + `synchronous=NORMAL`）：删项目时平台在项目的插件实例停掉之后删掉这份库文件，插件不提供清除代码。成果的固定经 `services.fixedVersions`，读取经 `services.artifacts`（`read` 给记录，`content` 给正文）；原 `pinned_rows` 已随 `SLIM-05.1` 退役。确认框的 `label` 可以写 `{ key: "插件键前缀.project-deletion.data" }`，在自己的默认语言文件里提供无参单行短句；原文和词条都必须非空、不超过 200 字符，不含控制字符或换行。项目只是关闭时，项目实例随项目停。不经 `services.background`、自己在内存里另起的工作删项目时没有人去停，所以等模型或外部服务的工作要经它受理或登记。

非流式路由的 bytes 默认作为附件。PluginRouteResponse 可显式给 disposition 为 inline 或 attachment；Host 只保留 image/png、image/jpeg、image/webp，其他 MIME 强制 octet-stream 附件。nosniff、sandbox、no-store 始终由 Host 设置，插件不能覆盖。HTTP 项目来自已核对存在且显示该插件的路径，query/body 不授予身份。

可信同步绑定在插件自身的 registration.sync 中声明；Module 持有的 Home 内容按 home-store 的 path/owner 引用现有 HomeStoreDeclaration.replication，Host 校验主人后调用，插件不 import Module 实现。项目 section 墓碑在同一事务以空行集完成 owner restore，保留本机编辑高水位，不重建业务对象。
### 打包的插件客户端公共类型

从 `@molis-ai/molis-work-plugin-sdk` 导入 `UiPluginClientHost`、`UiClientTranslate`、`UiClientScope` 和 `UiRequest` 类型。Todo 与 Form 用 `Pick` 取实际消费的字段。SDK 主入口声明全局 `molisWorkRequest` 的类型。浏览器文件需要 `window` 上的页面助手类型时用 `import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals"`。作用域请求在卸载时取消，迟到结果被拒绝。宿主从 Manifest 提供展示身份 `pluginId`，`pluginRoute(path)` 拼当前项目与插件路径，`route(path)` 保留平台路径语义；这些展示字段不授予权限，父框架仍用可信安装与页面授权。源码中的 DOM 类型作为泛型参数，contracts 不依赖 DOM 或私有实现。现有问卷卡通过 `UiPageInteraction` 返回读取、报错、聚焦和销毁操作。

## 有限委托声明

`action.delegation` 有三种情况：未声明只可考虑完整参数精确授权，有限声明对象可提取对象范围，`"confirmation-only"` 明确拒绝可复用自动委托。准备、授予与实际执行都须检查；该标记不禁用人工确认后的原调用及嵌套调用。间接调用无法固定目标的入口时，外层动作也须明确标记，不能借委托改变 audience 绕过。

动作的 `action.delegation` 描述实际输入中的有限目标与全部副作用，不授予权限。封闭顶层字段须完整分类，修改关联／位置也须列为副作用；仅版本和幂等字段属于控制。原输入 schema 校验后使用公共 SDK `extractActionDelegation`，所有激活操作均须在原 owner 授权范围内；不支持的目标不能回退精确参数放行。文字引用与空串目标名称沿可信动作提供方词包，空名称缺失时不能准备或授予对象级候选。目标名复用 `presentation.values` 按 owner 批读，不读正文。写前仍由业务 owner 核对象、项目、版本和当前权限，授予时的标题读取不代替最终检查。写法和 Pages 的首批边界见[有限委托合同](../../specs/agent-approval/delegation-contract-design.md)。

### 例子：一次调用既改内容又移动

每个能改变对象、目的地或外部结果的输入字段，都要在动作声明里写明它触发哪一项操作、落在哪些目标上。准备和授予时，用已校验的实际输入提取全部影响，按目标归属逐项核对；没有足够事实时不提供自动委托，需要本人确认的完整提案仍走受保护审查。只有版本、幂等这类不改变目标或后果的字段才能归为控制字段。Pages 的 `update`（`plugins/native/pages/src/delegation.ts`）把一次更新拆成三项：

```ts
{ key: "edit", fields: ["title", "body", "markdown", "starred"], targets: ["document"], when: content },
{ key: "move", fields: ["folder_id"], targets: ["document", "folder"], when: ["folder_id"] },
{ key: "associate", fields: ["goal_id"], targets: ["document", "goal"], when: ["goal_id"] },
```

| 实际输入 | 提取出的操作 | 只授权了「编辑文档 A」时 |
| --- | --- | --- |
| `{ id: "A", body }` | 编辑 A | 覆盖 |
| `{ id: "A", body, folder_id: "归档" }` | 编辑 A、把 A 移到归档 | 缺移动许可，整次调用不能自动执行，卡上指出多出来的移动 |
| `{ id: "B", body }`（与 A 同名） | 编辑 B | 不覆盖，标题不参与匹配 |
| 已有「移 A 到甲」「移 B 到乙」两条 | 移 A 到乙 | 不覆盖，两条不能拆开再拼 |

授权的粒度要和执行检查的粒度一致：Pages 的 `edit` 同时包括标题、正文和星标，界面就不能说「只改正文」；要提供这种选择，先在声明和执行检查里把它拆成单独的操作。不要私删参数后替用户执行。可运行的用例见 `tests/action-delegation.test.ts`，平台怎样把这些操作交给统一权限服务见 [Prologue AI 手册 §6](PROLOGUE-AI.md#6-tools-permissions-review-budgets-usage)。

## Reading paged plugin results

Placement candidates and Home preview subjects use `PageRequest` and return `items` with `next_cursor`. Resume summaries put that page in `progress`, alongside `total` and `done` for the complete collection. An owner chooses its ordering and default page size. A caller may request a different size and must pass the returned cursor unchanged to the same action and provider. Every list page has the shape `Page<T>` (`{ items, next_cursor, omitted? }`, `platform/refresh`). A page that stops short says so: `next_cursor` reaches the rest, and `omitted` counts items the owner left out that no page returns.

Keep the caller and its authority on every continuation. When a complete collection is required, use the SDK’s `collectPages`. For an assembled Home preview, use `readPresentationOverview` from `platform/presentation` to keep the first page’s header and collect the subjects in the order the owner published. Pass the caller’s AbortSignal to the SDK paging helpers. Resolve titles when the picker requests that page.

A material reference can carry the owner’s complete identifier, revision and anchor. Use `materials.recent` with `PageRequest` for history and follow `next_cursor`. A call to `materials.origins` or `materials.pinned` accepts the set of references the caller selects. Document imports may include more than 100 documents. Archive expansion guards still apply.

Skill body reads and explicit round selections accept every unique exact reference in the request. Each reference keeps its installation scope and manual or automatic provenance. Context tool publications carry all valid groups, actions and labels.

Subject readers accept `{ subject_id, cursor?, page_size? }`. Use the SDK’s `subjectContextPage(snapshot, request, caller)`. A plain read returns the entire text. A paged read counts Unicode code points and returns an opaque continuation bound to the caller, object and revision. Authorize each read and pass its `next_cursor` back unchanged until it is null. The declared schema includes all input fields and guarantees the common output fields. Owners can add fields and choose their own business limits. An owner that cuts its own text sets `truncated` and can count the cut, in code points, as `omitted`.

### Realtime editing

Declare `realtime: { rooms: true }` to open SDK rooms from a team plugin view. The Host scopes the connection to its originating page, project, plugin and tenant. A plugin owns its operation format and decides how to present conflicts. Keep the view’s authored draft separate from received room content.

For a writable team room pass the page host to `connectRealtimeRoom`. The SDK uses `host.drafts.room` to append each operation and its edits before sending, restore outstanding IDs before replay, and remove only the acknowledged ID. Supply a restore callback to rebuild the local projection. Pass only the realtime bridge to a read-only preview so it cannot drain a writer's queue. Closing a connection leaves unconfirmed operations in the authorized replica. Treat `REALTIME_DRAFT_FAILED` as unsaved.

Only the editor knows which ranges came from a person's input. The third argument to `submit` receives the operation ID and returns changed ranges grouped by their original ID. Return empty ranges for deleted contributions. Never attribute a snapshot, remote replay, programmatic replacement or model output to the person. The Host binds the installation, account replica, project and room, and recovers only surviving human contributions into Shelf. The operation payload stays in the team replica.

### Following an Agent round

A page shows a round of its own plugin's Agent session live with `host.runs.follow(session, run, receive, done)` (`UiRunFollower`). The Host checks that the session belongs to the page's project, plugin, installation and person, and checks the page's grant again before every frame. It never queues behind a slow page: `receive` gets the round's whole current view each time it changes, at most as fast as the page reads. `done(true)` follows the round's end. `done(false)` means the stream was refused or cut (access withdrawn, account switched, connection lost); read the round again with `agent.run.read` if the page still needs it. Call the returned function to stop following. Use it for live progress instead of polling a wait action.

### Following a conversation's task board

A conversation's task board is the Prologue TaskBoard its AI works on (`molis-conversation:<session>`, one board per conversation). Work keeps no second copy. A page follows its own plugin's conversation with `host.boards.follow(session, receive, unreadable, done)` (`UiBoardFollower`).

- **Ownership:** the Host checks ownership as it does for a round and rechecks the page's grant before every frame.
- **Frames:** `receive` gets the whole board (`AgentConversationBoardView`) each time it changes, newest version only.
- **`unreadable()`:** the board could not be read just now and the work goes on. Never show it as an empty board.
- **`done()`:** the stream was refused or cut.

Draw it with the SDK rather than by hand. Both helpers below come from `@molis-ai/molis-work-plugin-sdk/ui`:

- **`followConversationBoard(host.boards, session, paint)`** separates loading, the board, an unreadable board and a dropped connection. It keeps the last board, marked offline, while it reconnects by itself. Act on nothing while offline.
- **`conversationTaskLines(view, { words, worker, now, current })`** turns the board into lines for `renderTaskBoard`. Pass them through `foldTaskLines` first.
  - Only a stage under way says how many of its tasks are done.
  - A running task says how long it has run.
  - A task that waits, failed, is held, is being checked or was skipped says so in one word.
  - The board carries no totals, results or buttons.

Only a task's `title` is the AI's words (`title_from`); everything else is what the Host observed. A field the board lacks is left out, never guessed. Do not ask the model to fill the board in. A running task's `attempt` names the session, the round, the commands it ran and the files it wrote (`checkpoints`, each the checkpoint a write was recorded under; the round's `turn_changes` give the path and digest), all from the runtime's own receipts, and these identify its record:
- **A conversation:** open it with `createSubtaskConversation`, in a tab of the conversation it belongs to. Pass `input: "bar"` so the workbench's one input speaks to it while that tab is open.
- **A script:** read its commands through `AgentBackgroundCapability`.

A person's change to a round's plan (`agent.collaboration.revise`) applies to the graph as it is now. It carries no version; the step's own state decides whether the change is allowed (decision 88 D6).
