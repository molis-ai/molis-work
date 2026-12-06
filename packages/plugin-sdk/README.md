# Plugin 作者接口

Author a package with `plugin_uuid` and `publisher.publisher_id`. The latter is an author label. A package has no version: the plugin is its UUID plus the package digest. Supply the same authored manifest in the payload and in `manifest.json`.


帮助 Plugin 作者声明 Manifest、生命周期和 UI/Artifact 接口，用公共协议对接 Molis Work。

包名：`@molis-ai/molis-work-plugin-sdk`。工作区内部包，通过仓库构建和 Host 装配使用。

动作和权限的清单文案由插件提供。多个动作一起声明时，`localizeManifestActions(definitions, keys)` 按能力 ID 填入标题键与说明键。`localizeManifestPermissions(permissions, reasons)` 按权限名填入默认说明和语言键。对应表中使用完整的键名，供翻译检查找到它们；缺少对应项时沿用原声明。参见[实现](src/manifest-text.ts)和 [Feed 的动作对应表](../../plugins/native/feed/src/manifest-action-text.ts)。

For an authoring tool, `manifestAdvisories(authoredManifest, files?)` returns localized author hints with file and field locations: refresh declarations, and fields in the `agent` block that the SDK does not know and therefore ignores. Pass the JSON as authored so the tool can point out topics that the effective manifest drops. [Author checks](../../skills/molis-plugin-dev/authoring.md#check-refresh-declarations-during-development)

The `/skill-ref` entry point provides `skillRefKey` for a plugin UUID and skill ID, and `skillSelectionKey` for the exact installation chosen for a round.

## Home 插件服务

公共 `createSyncDocument` 用原子 `SyncDocumentStorage.read/compareAndSet` 同次保存业务 JSON、变更日志和冻结上传。owner 显式给出 `authorizeKey/validate/observe/read/apply`；SDK 不遍历 Home，也不解释业务字段。`update` 是一次同步提交，不重跑 CAS 失败的回调；接收不生成回传，ACK 只结算冻结前缀。恢复保留双方并核对所见修订；缺原子存储或键授权声明须拒绝。实际 Runtime 私有 KV 可按单 key 绑定此端口，不用 get/set 模拟 CAS。它不自动注册插件或授予同步权限；完整动态接线仍以个人同步规格为准。

`SyncDocumentOwner.authorizeKey(data, key, value?)` 是必需的纯授权回调：根据当前业务事实、稳定键和可选的保留正文复核作用域，不读取完整快照、外部文件或改写数据。项目型记录必须同时检查当前归属与正文中的原归属；冻结上传、迟到回执、冲突及恢复版本不会因为记录后来移入可见项目而自动获得权限。列表也检查保存的正文，仅过滤明确 `forbidden`；账号撤销与其他错误继续传播。整个 Home 所有的记录可明确校验键和当前账号，不必伪造项目归属；合法的删除键不能仅因当前记录不存在就被拒绝。SDK 副本提供同名 `authorizeKey(key, value?)` 端口，供 Runtime 在附件读取的异步边界复核。

owner 读取完整内容时可明确抛出 `kind: unavailable`：SDK 转成不含原始路径/诊断的 `plugin.sync_unavailable`，保留资产键、原文和待上传队列；它不是永久格式错误。协调器本轮跳过该键而继续健康资产，下轮重试。普通解析错误仍明确拒绝，不按任意异常猜测暂时不可用。

`createSyncConflictState` 是 SQLite 与 JSON owner 共用的比较指纹，不是授权凭据。`inspectConflict` 的 `state` 同时绑定远端事件、本机内容和本机编辑代次；用户确认须把所见 `revision/state` 原样交回 `resolve`。查看之后任一方变化就拒绝旧确认，不为旧页面自动换取新指纹。

SDK 导出 `PluginDatabaseDeclaration`、`PluginDatabase`、读事务接口和 SQL 值类型。可信 Home 目录声明当前库基线，Host 绑定路径和安装授权；业务查询归插件，写入使用 `database.transaction(caller.beforeEffect, tx => …)`，事务回调不能异步。Home 激活的 `context.provider_id` 是插件 ID，`install_id` 仍是安装身份。

`services.artifacts` 是可选的：Home 没有项目成果服务，项目插件使用前应明确要求。HTTP 转动作时 `bindPluginActionRoute` 保留取消、授权复查与带来源的页面上下文，版本冲突返回 409。详见 [Home Runtime 合同](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件安装表分区运行与插件-sqlite)。

## 一次典型调用

动作可声明 `action.delegation`，列出实际输入的有限 string 目标、常量默认值、各项副作用及仅用于版本/幂等的控制字段。注册、Manifest 安装和 `defineAction` 共用声明校验；输入必须是封闭的顶层对象，每个业务字段归一个操作，目标不能当控制字段。改变关联或移动位置的目标字段也属于对应副作用，不能只把它声明成定位字段。无法固定目标或证明其最终归属的入口可声明 `"confirmation-only"`，禁止可复用自动委托；它不禁用人工确认后的原调用。只有提取结果 `undeclared` 能进入完整参数精确授权；准备、授予和实际执行都须区分三态。

目标和操作的 `title_text`、目标空串的 `empty_title` 复用 `TextRef`（不允许 literal），由可信动作提供方绑定原词包。空串的准确名称缺失时，准备和授予都须拒绝对象级候选；一般目标 title 不能替代「根目录」或「不关联」。这些显示字段不提供默认值或授权。完整声明摘要包含它们，更换声明引用会使旧摘要失配，修改词包译文或对象标题不会。

`extractActionDelegation(action, input)` 在原 schema 校验之后提取全部操作和目标，不修改输入、不提供执行授权。字段存在即触发，空串和 false 仍算提供；缺目标、额外字段、不支持的目标值及无操作都返回 `confirmation-required`。有声明但本次无法提取时，执行 owner 不得回退完整参数授权。`resolved` 后仍须核可信项目、动作和目标 owner 的安装世代、当前权限及每项操作的完整范围。根目录/不关联的空串是一个明确值，不能当任意目标。规则和首批适配边界见[有限委托合同](../../specs/agent-approval/delegation-contract-design.md)。

definePlugin 校验定义；definePollingIntegrationPlugin 把 Provider port 组合成 Connector Driver 与 Raw Event → Signal Adapter：插件只启动一次，`createProvider(context, binding)` 在每个来源绑定时被问一次，来源之间的差别（连接、凭据引用、配置）以引用的形式随 binding 给，不含密钥。Manifest 的 `connection_services` 与 `integrations` 声明插件接触的服务和对它做的事，形状由 `integrationDeclarationProblems` 检查（PG-046）。来源拉取时 `sync(input, control)` 的 `control.account` 是本人在这个来源上选的账号（只 GET/HEAD、凭据由宿主加，S-95，C7）；声明 `connections:use` 可以不写 `connections.slots`（第 113 批 #2627，统筹 12-05 裁定，决定 70 不干涉原则）：那是本人一次同意插件引发的事（来源拉取、插件页面转交的调用）可以用到本人连接的账号；只有写了槽的才拿到 `services.connections`。Host 通过 context.services 提供私人存储、Artifact 和 UI 客户端，作者不需要访问数据库。

`context.services.artifacts.publish/read` 是同步接口，由 Host 根据 Manifest 自动注册到同一动作 Kernel；作者只提交成果正文和固定版本。项目、用户、生产者签名及安装身份均由 Host 绑定，不能通过参数覆盖。声明所需 `artifact:read/write` 和 `artifacts.produces/consumes` 后，Runtime 授权才使接口可用；停止或崩溃后的旧客户端不能继续操作。Inputs/Outputs 同样经这个接口交换固定版本，无需另注册一套成果读写或维护 Host 名单。 `artifacts.listConsumable()` 返回当前安装可消费的所有固定版本摘要，每行带平台记下的生产插件 `producer_plugin_id`；传 `{ producer_plugin_id }` 或 `{ artifact_type_id }` 只取某一家或某一类（几个插件可以声明同一种过程项类型，成果类型仍只有一个属主），条件只缩小名单；`processItems.head/readOwn` 读取本插件同签名、同个人 owner 的过程版本供恢复使用，即使归档或内容失效也可读取自己的记录。这些项目服务需要 `artifact:read`，Home 执行器尚不提供。

公开业务能力放入 Manifest `actions`，从 `start` 返回对应 `actions` 处理器。已有 HTTP 入口可用 `bindPluginActionRoute(context, definition, request => input, routeId?)` 转发；仍需声明原 `routes`。这个适配器只转换参数/HTTP 结果，实际执行经过同一 Kernel 的 schema、项目策略和权限检查，禁止缺少动作服务时直调业务兜底。`context.services.actions` 调本插件声明的公开动作时绑定当前本地入口用户；它也能调宿主或别的插件登记的动作：按插件受众、以插件自己的身份调那一个确切的动作，能不能调由宿主的统一权限服务判断（同一分区里已启用插件之间的读和普通写默认放行，命令、外发与删除要授权），不必在 Manifest 里列出对方或申报对方要的权限；受众、可用性与入参 schema 照常检查。每个插件都有这个客户端。整份文件（`kind: "bytes"`，图片与 PDF 预览）只给宿主运行的这类插件：宿主按调用里由它确认的插件身份判断，生成（沙箱）插件以插件受众调用也没有这个身份，会被拒绝。它在停止、崩溃或启动失败后失效；外部 MCP 使用自己的逐客户端授权，不能借用此客户端冒充本地用户。私有同步成果 SDK 不通过这个异步入口递归调用。

存量处理器仍依赖固定用户的私人存储/成果 SDK 时，可用 `bindOwnerPluginAction` 明确限制真实调用者与 owner 一致。它返回可解释的不可用原因，不把 MCP/Agent 身份改为启动用户。处理器拿到 `beforeWrite()`，必须在外部等待后、保存之前调用；它重查原授权、项目启停、Runtime grant 和取消，并复用原 invocation 的 `beforeEffect` 与同步尾检，目录中的新登记不能替旧调用授权。此适配用于渐进迁移，不能据此宣称跨调用者接线完成；新业务处理器应直接以可信 `ActionCallContext` 处理归属。

调用宿主动作后仍要创建审阅等副作用时，把原调用的控制（含 `beforeEffect`）放在 `services.actions.invoke(definition, input, control)` 的第三个参数中。动作服务为处理器提供 `beforeEffect()`，服务在实际副作用前调用；它检查原授权、注册实例和调用是否仍有效。回调不是业务 input，不能接收自 HTTP/MCP JSON、序列化或保存在审阅记录中。审批后的实际执行继续由 Review owner 自己校验，不能复用已经结束的调用上下文。

`context.services.actions.availability(reference)` 只读检查宿主动作及版本（R8 删掉了 typed 的 `services.capabilities`，宿主动作与别的动作一样经 `services.actions.invoke` 调）。它查询同一个 Host 注册表，不执行 handler，也不打开项目实例；缺失或无法检查均有明确原因。它不代表给定参数必能执行，不替代实际调用的权限、目录及异步策略检查。`bindOwnerPluginAction` 的第四个参数可填写该动作必需的宿主能力引用，目录、调用和 `beforeWrite` 会共用检查。不要将所有可选消费能力一律当成每个动作的依赖，也不要将此旧 SDK 检查替代公共动作的 `required_actions` 权限依赖。

嵌入其他插件的界面时，在 `ui.embedded_plugins` 声明其完整 Plugin ID。已启用父插件和其传递嵌入关系共用目录可用性规则，移除最后一个父入口后子能力也变为不可用；单独启用子插件仍有效。声明只表明使用关系，不安装新导航项、不授予调用权限，也不猜缺失插件。不要在 Host 再维护嵌入白名单。当前内置项目组合已使用该声明；第三方加载、通用场景和全部旧路由迁移仍以总迁移清单为准。

`services.actions.invokeQuery(reference, input)` 是正在执行的 Runtime 动作读取另一个插件 query 的入口。Host 从当前动作获取原 actor、项目、audience、精确 allowed refs 与动态权限，再与来源插件的 Manifest 权限和当前 grants 取交集；不借本机 owner 身份补权。引用带 capability_id/version，可固定 provider_id；缺失、歧义、command、结束后的 scope、另一安装及等待中撤权/停用均拒绝。目标的内部 query 仍需原 caller 授权，后代不能转 command。只在需要该内容的分支调用，不用 required_actions 把文本分支也绑到另一个插件；本插件普通 invoke 仍保留原自主消费语义。模型返回的 text/数据写入前仍须执行该返回值的 validateResult（如有），query 委托不替代模型结果检查。

根入口的 `projectRouteFields` 核对查询与正文中传入的项目与绑定项目一致，返回移除 `project_id` 后的正文副本。调用方提供原路由的拒绝文案。时间工具 `zonedParts` 在指定时区创建可重复使用的部件读取器，`isTimeZone` 检查本机 Intl 是否接受时区值。

`/whole-units` 的 `cutWithEllipsis(text, limit, options)` 只在超限时截短，默认按 UTF-16 计量并给省略号留一个单元。码点预算用 `unit: "characters"`。已有调用若分开限制触发长度和保留正文长度，传 `prefixLength` 指定正文预算，再加省略号。截后去尾部空白用 `trimEnd`。页面打包时可以直接导入此函数。

## 错误：一个模型

一个错误是一个码、一句消息，可选一个 kind 和 details。码说明它是谁的：`<主人>.<原因>`，主人的名字开头（`actions.` 是平台自己的，插件不能用）；kind 说明它是哪一种失败（`invalid`、`forbidden`、`not_found`、`conflict`、`too_large`、`rate_limited`、`cancelled`、`internal`、`upstream`、`unavailable`、`timeout`）；HTTP 状态只由 kind 推出，插件不自带状态表。插件用 `defineErrorCodes("notes", { not_found: "not_found", stale: "conflict" })` 把自己的码一次声明好，抛 `notesErrors.not_found("找不到这条笔记")`；平台自己的码（`actions.missing`、`actions.plugin_disabled` 等）在合同的 `ACTION_ERROR_KINDS` 里一码一行，已经有 kind。`actionHttpStatus`、`actionErrorBody`、`actionErrorResponse` 给出状态和统一的响应体 `{ error, code, details? }`（Host 的 Native 插件 HTTP 分发器不传 `mapError` 时，Functions、成果入口与 Host 的几个入口（W3-02 G2）、本包的 `bindPluginActionRoute`（`src/routes.ts`）和 Plugin Runtime 路由器自己的拒绝都这样答；还没换的是仍带 `mapError` 的 Native 入口，见 [Plugin 开发 · 错误](../../docs/platform/PLUGIN-DEVELOPMENT.md#错误码kind-与状态)）；`actionErrorFromResponse` 把响应还原成同样的错误。错误一律按形状读（有 `code` 和 `message`），不用 `instanceof`：Runtime 包和创作台页面里可能有另一份 `ActionError`。有码但没人给 kind 的错误按调用者的错误处理（400），没有我们的码的错误（没有码、码不是 `<主人>.<原因>` 的写法如 `ENOENT`、不是 Error）按内部失败处理（500），响应体的码是 `actions.execution_failed`，原来的码与 details 不带出去。

可用性拒绝可以给 `kind`。`bindOwnerPluginAction` 在开始时的依赖检查、以及命令写入前重读自己登记的可用性时，都把这个分类与原码、原因一起抛出；无 kind 的拒绝仍按共同规则处理。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | definePlugin、轮询 Integration helper 与公开类型 |

可对照现有调用方 [examples/plugin-sample/index.mjs](../../examples/plugin-sample/index.mjs) 阅读装配方式。

## 接入与边界

SDK 不包含 Runtime 或业务 Store。Manifest 解析、动作与 Agent 与方法的声明检查都是 SDK 自己的规则：`parsePluginManifest`（`src/manifest.ts`）和 `inspectActionDeclarations`（`src/action-declarations.ts`；`defineAction` 当场用它检查，内核注册动作时用的也是它），SDK、内核、Plugin Runtime 和命令行共用这一份，不另写第二套。四种来源协议（搜索、片段动作、文件、放置）的细则在 `src/source-declarations.ts`，Agent 块的检查在 `src/agent-declarations.ts`，方法（Skill 声明）的检查在 `src/skill-declarations.ts`，端口与事件的检查在 `src/wiring-declarations.ts`，都只有 `parsePluginManifest` 与 `inspectActionDeclarations` 调用，不对外导出；成果类型的声明规则在 `src/artifact-declarations.ts`（写法见 [成果类型声明](../../docs/platform/PLUGIN-DEVELOPMENT.md#成果类型声明)），也由 `parsePluginManifest` 在同一次解析里检查，所以 `definePlugin`、命令行 `validate`/`create`、Runtime 安装和本地开发加载都会拒绝没有显示名或预览的成果类型；这些检查的文案与先后顺序是作者读到的内容的一部分，`tests/plugin-declaration-rules.test.ts` 把它们逐条锁住。授权的实际执行由 Host/Runtime 控制。把动作挂到 HTTP 路由上的 `bindPluginActionRoute`、把动作限定在本机所有者名下的 `bindOwnerPluginAction`（`src/routes.ts`）也是 SDK 自己的实现：路由按失败的 kind 给状态（状态数字只在 `src/errors.ts` 一处），不再带合同包里的那张状态表。有界的逐行文本比较（`compareTexts`、`splitLines`、`textDiffRow`、`alignSplitRows` 等，`src/text-diff.ts`）也在这里：工作台的 Agent 审查界面、Coding 和 Diff 取同一份，比较结果与行的类型（`TextDiff`、`TextDiffRow` 等）留在合同包的 `modules/workspace-artifacts`；把比较画成页面的 `/diff-view` 子路径（见下文）用的也是它。当前工作区包是 private，不能把包名当作已经发布到 npm 的承诺。插件对外的能力就是它声明的动作，MCP 名称与授权都在 Host。步骤见 [Plugin 开发 · 对外 MCP](../../docs/platform/PLUGIN-DEVELOPMENT.md#对外-mcp)。

Manifest、定义与 Runtime 拒绝共用 `ActionError`；作者捕获 SDK 导出的 `ActionError` 并检查现行 `plugin.*` 码。原因声明 `pluginErrors` 在 contracts 的 `platform/plugin` 公开子路径，SDK 与 Runtime 读取同一份；不再导出 Manifest、Definition 或 Runtime 专有错误类。

工作区依赖：只有 `@molis-ai/molis-work-contracts`。Plugin SDK 属于公共发布面（外部作者装的只有 contracts 与 SDK），不依赖任何私有包：边界规则 `public-sdk-private-dependency` 在 `pnpm boundary:check` 里拦住（源码 import 与 `package.json` 声明的依赖都查），`tests/plugin-sample.e2e.test.ts` 只用打包后的 contracts 与 SDK 离线安装，在本机再兜一层。`createExecutionLifetime`（及 `ExecutionLifetime`、`ExecutionLifetimeOptions`）是 SDK 自己的实现（`src/execution-lifetime.ts`），不是转出；SDK 同时是平台自己的公共运行时底座：内核、宿主、调度服务、Shelf 模块和 ExtensionHost 都直接从这里取，所以改它按共享核心对待（要跑全量）。第三方运行依赖只有 `/rich-text` 子路径要的 `micromark`、`micromark-extension-gfm` 与 `sanitize-html`，写成可选 peer 依赖：作者的项目只装 contracts 与 SDK 就能离线装好，用 `/rich-text` 的插件自己加这三个依赖（Coding、Feed 就是这样）。见 [package.json](package.json)。

可从[本地 Plugin 示例](../../examples/plugin-sample/README.md)开始：示例使用 context.services 存取私人状态、发布 Artifact 并注册 UI，完整授权和开发步骤见开发指南。

安装包都是代码包（合同 `PLUGIN_PACKAGE_FILES`：`manifest.json`、默认导出 `PluginDefinition` 的 `index.mjs`、可选的页面脚本 `client.mjs` 与声明的 `locales/<语言>.json`），Manifest 与 `PluginDefinition` 和自带插件同一种写法。安装确认列出的是 Manifest 的 `permissions`，同意即授予全部。页面由插件自己的 `client.mjs` 画，挂在与自带插件同一个 `srcdoc` 框里。

Integration Manifest 用 `source_presentations` 声明纯展示；`definePollingIntegrationPlugin` 的 `presentSource(id, input)` 只收展示 id 与普通数据，不接收启动 context 或来源 binding。输入只含可选 cursor，返回只含可选 `scope_options`、`conditional_request`、`home_url`（可为 null），由同一 `checkedSourcePresentationInput` / `checkedSourcePresentation` 检查。沙箱展示固定 query、`effects: {}`，不取得拉取的连接效果。回归：`tests/integration-registry.test.ts`、`tests/sandbox-integration.test.ts`。

插件包的 `manifest.json` 由 `parsePluginPackageManifest`（`src/package-manifest.ts`）按 `parsePluginManifest` 校验并返回原对象：`agent` 是标准 Agent 声明，方法就是 Manifest 的方法声明（`description`、`applies_to` 必填，代码包另要求写 `body`），不派生任何角色或提示词。方法的正文与资源由 `readPackagedSkills`（`src/skill-files.ts`）读，内容包与代码包共用这一份。包内正文格式与上限见[插件开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件包格式与安装)。这些文字只作为有来源的不可信材料，不授予执行权限。

## 富文本子路径 `/rich-text`

`@molis-ai/molis-work-plugin-sdk/rich-text` 的 `renderRichText`、`richPlainText` 要用 Markdown 解析器（Micromark 加 GFM）和 HTML 消毒器。SDK 把这三个包写成可选 peer 依赖，不替你装：用这个子路径的插件在自己的 `package.json` 里加 `micromark@^4.0.2`、`micromark-extension-gfm@^3.0.0` 和 `sanitize-html@^2.17.7`（范围与 SDK 的 `peerDependencies` 相同；TypeScript 项目另加开发依赖 `@types/sanitize-html`）。没加就导入 `/rich-text`，加载时会报找不到模块；SDK 根入口和 `/highlight` 不加载这些包，不用装。Coding 和 Feed 声明的就是这些范围，`tests/plugin-sdk-subpaths.test.ts` 核对 README、peer 范围与仓库里每个导入 `/rich-text` 的包一致。

围栏代码块的正文按原文交出：容器与围栏缩进由解析器去掉，其余的 tab、行尾空格、LF、CRLF、CR 原样保留；开围栏后的那个行尾、闭围栏前的那个行尾不算正文，开放到末尾的块保留最后的真实行尾。正文里的 CR 写成 `&#13;`（浏览器会把 HTML 里的裸 CR 改成 LF），单独的 CR 后面再跟一个 `<br>`，因为浏览器把它画成空格；`<br>` 不进 `textContent`。脚注不解析（与以前一样）。

## 比较视图子路径 `/diff-view`

`@molis-ai/molis-work-plugin-sdk/diff-view` 把一处改动画成页面上的比较视图，Diff、Coding 和第三方插件用同一份（PG-062）。输入是通用的改动：`compareChange(group, sides, { before, after, created?, removed? })` 比两份全文，`compareHunks(group, sides, diff, …)` 读一段 unified diff，`emptyDiffView` 给还没有内容可比时的空态；得到的 `DiffView` 交给 `renderDiff({ view, labels, primitives, line_feedback?, fold_context?, sides? })` 画成 html。`parseUnifiedDiff`、`hunkRows`、`countChangedLines`、`unifiedPatch`（把画出的行写回可复制的补丁）也从这里取。

已解析的固定 Coding 变更用 `compareCodingChangeSet(change, source, selection, messages)`。传入生产插件、精确版本和条目索引或文件路径，得到该文件的比较行和整个清单。路径对应多次写入时显示第一条。没有可比内容时用调用方给的空态、缺项和恢复文案。

- SDK 不带词。每个标签（两侧的标题、各条提示、行号上的评论按钮、行首符号的读屏文字、展开折叠的那一行）用调用方自己词表里的哪个键，由 `labels`（`DiffViewLabels`）给：`before`、`after` 填 `{path}`、`{version}`，`pinned` 填 `{workspace}`，两个评论标签填 `{number}`，`reveal` 填 `{count}`。头部的三个只在画头部时需要（`sides` 不为 false），不给就不画头部。
- 转义、文字和图标都由调用方传进 `primitives`（`escape`、`text`、`icon`），SDK 自己不转义、不翻译、不画图标。插件一般传 SDK `/ui` 的 `escapeHtml`、`icon`，`text` 用 `diffViewText(messages, locale, templates)` 从自己的词表里取：带值的句子（包括 `parseUnifiedDiff` 拒绝时的三句）把键列进 `templates`，视图里写成中文的这类句子会先认出是哪一句，再按页面语言带着同样的值说出来。插件有自己的翻译函数时作为第四个参数 `say` 传入。词表照常在插件自己的 `messages` 里登记（翻译门禁要求每个键归它的主人）。
- 这个子路径只加载 SDK 自己的文件和合同包，不需要任何第三方包；页面上的行号评论（`data-coding-line-side`、`data-coding-line`）、折叠（`data-diff-unfold`、`data-diff-folded`）与切换文件（`data-action="diff.show-file"`）这些属性的名字是合同的一部分，工作台的页面脚本按它们找元素。
- 改动来自哪里、怎样合并多次写入（例如 Coding 的净改动）是插件自己的事，SDK 只比较和画。`tests/plugin-sdk-subpaths.test.ts` 的 PG062-08 核对只加载合同包，PG062-10 核对仓库里只有这一份比较和画法。

## 界面部件子路径 `/ui`、`/browser`、`/refresh`、`/subtask-conversation`、`/page-globals`

插件画界面的部件由 SDK 公开，内置插件、创作台生成的插件和第三方插件用同一套（PG-055，2026-10-18「插件同等待遇」）；插件不再 import 私有的 design-system（边界规则 `plugin-private-ui-dependency`，只有创作台例外）。

- `@molis-ai/molis-work-plugin-sdk/ui`：纯字符串部件，数据进、HTML 出，不碰 DOM、不依赖任何包。`icon(name)`（名字表是 `PluginIconName`，一份名单，design-system 的图标表按它逐个画）、`renderPluginStageShell`（插件整页舞台的外壳）、`renderButton`、`renderStateRing` 与 `renderStatusMark`、`renderCollapsible`（纯文本标题与已渲染的正文 HTML，可设 `open`、`className`、`attrs`）、`renderBadge`、`renderEmpty`、`renderAlert`、`renderToast`、输入类（`renderInput`、`renderField`、`renderCheckbox`、`renderSelect`、`renderSwitch` 等）、`renderCalendar` 与 `renderDatePicker`、目录与侧栏（`renderDirectoryPanel`、`renderDirectoryRow`、`renderSidebar` 等）、`processFold`（折叠样式文本）、`renderComposer`（统一输入的多行输入框首屏，`kind: "plain"` 或 `"ai"`，结构照组件板 `#composer`；外壳的样式规则随第 10 批 K2 已进宿主样式表，产品里画出来就是组件板的样子；`kind: "ai"` 还可传 `idleDelivery`（2026-11-09 合后审计修复）：空闲时也画分体按钮与 ▾ 菜单，给已有工作、开始过一轮、此刻不在运行时的「下一轮再做」排队用，不传时只在运行中出现分体按钮）。`icon()` 只写一行引用 `<use href="#icon-名">`，图形在宿主页面带的图标雪碧图里，所以 SDK 不带图形数据。
- `/ui` 里还有界面文字与外观的工具（第 14 批，写法见 [文字与外观](../../skills/molis-plugin-dev/text-and-appearance.md)）：`t`、`say`、`format` 和 `dateArg`、`numberArg`；`TextRef` 的检查与绑主人（`textRefProblems`、`ownedTextRef`、`tryOwnedTextRef`）；Manifest 里可选的多语言字段（`name_text`、`reason_text`、`title_text` 等）按当前语言取词的 `resolveManifestText`（平台与工作台外壳共用这一份，不另写）；语言文件的 `parseLocalePack`、`inspectLocaleSet`、`matchLocale`，给定语言包查词的 `createTextReader`，测试用的 `installTextForTest`；外观文件的解析与取值（`parseUiSpecFile`、`parseSkinFile`、`parseFontScheme`、`parseResourceRegistry`、`resolveSkin`、`resolveFontScheme`、`resolveUiEnvironment` 等）。开发入口 `molis-work plugin dev` 中，`--locale <语言>` 选画页面的语言，不在 `ui.locales.available` 里报 `actions.input_invalid` 并列出可选的，没写 `ui.locales` 却传 `--locale` 也报错并提示先写 `ui.locales`；`validate` 只缺译文的提示放进输出的 `locale_notes`。
- `@molis-ai/molis-work-plugin-sdk/browser`：会被打进插件自己页面包的 DOM 工具，没有 import、不碰 Node。`placeFloating`、`placeOverlay`、`pinAt`（浮层放哪里）、`followScroll`、`scrollShouldFollow`（跟随滚动）。 页面用 `requiredQuery` 绑定缺失节点的诊断，`textCell` 显示带完整提示的单行文字。JSON 请求用 `pluginRequest` 委托页面的 `molisWorkRequest`。调用方按路由传项目参数、回退文案、拒绝说明、挂载作用域及单次取消信号。
- Page hosts import `createRefreshHandlers` from `@molis-ai/molis-work-plugin-sdk/refresh` to deliver refresh events. The page host always supplies `onRefresh`. A view declaring refresh registers `host.onRefresh(handler)` at mount and releases the subscription with the view. A view that shows data owned elsewhere lists the host event that reports it in `refresh.triggers` and subscribes to it in `events.subscribes`; for example a view listing the Assistant's works related to its objects uses `host.assistant.work.changed`, and the delivery rereads the whole view.
- Page hosts import `createOpenRecordHandler` from `@molis-ai/molis-work-plugin-sdk/open-record` to deliver the shell's `open-record` for a view's `record_kinds`. Plugin pages answer with `host.onOpenRecord(handler)` and may mark a search hit with `markRecordText(root, text)`.
- `@molis-ai/molis-work-plugin-sdk/page-drafts`：页面草稿的唯一写法，建在平台的 `host.drafts`（`UiPageDrafts`）上，不另设队列或定时器。每页一个 `new DraftStore(host.drafts, { changed })`，按键（`read`/`write`/`edit`/`update`）存页面自己形状的草稿值，记下保存中/失败并可重试，`unsaved` 只在写入在途或没写下时为真（离开页面只在这时问，读取失败不算）；`update(key, change, { undoOnFailure })` 没写下时把值退回改前（之后又有编辑的不退）。`formDraft(store, key, root, { form, status })` 给「提交才存」的表单，存在 `form-draft:` 前缀下，与页面自己的键分开；基线是本 store 里这个键的 `formDraft` 第一次看到各框时的值（创建时取，同一 store 再次打开同一对象沿用，`clear()` 才放下）：有名字的文本框（text、email、url、tel、number、textarea）一改就交给 `host.drafts`，所以平台重新加载前的 flush 已等到它们，`formDraft` 不另订 flush；`root` 可以是任意容器；`restore()` 从不 reject，只放回仍在基线的框并对它触发 `input`，放回后 `restoredAt` 是当初写下的时间、`note` 每次现算「已放回……」那一行（三语平台键 `common.form-draft.restored`），提交成功或取消后 `clear()`（也从不 reject）；文本框在最近一次保存成功时带 `data-draft-kept`。自己停手一会儿才存、并给字段标 `data-draft-kept` 的页面用 `saveOnDraftFlush(document, save, signal)`：平台在重新加载或切换账号前发 `molis-work:draft-flush` 时立刻调 `save`，把这次保存（成败都算落定）交给 `waitUntil`；存失败由页面自己摘掉标记。每次写都经 `compareAndSwap` 只写在本页上次读到或写下的内容之上：同一页面的另一个视图先写过这个键时，这次没写下（状态 `failed`、原因是三语平台键 `common.form-draft.changed-elsewhere`、摘掉 `data-draft-kept`），之后继续打字也不覆盖，只有人点重试才用这里的内容覆盖；`DraftStore.update` 遇到这种情况重读并在新值上重做 `change`，连续 3 次仍被别处改过就按没存下处理。会重画表单的页面传 `form` 选择器。搜索框、密码、只读框、勾选框、下拉框、文件与隐藏值从不保存。界面文字读页面的 `globalThis.t`（语言入口在客户端运行前装好，官方、外装、创作台插件的框都有），不把 SDK 的文字运行时打进每个插件包；平台外没有它时（作者自己的测试）显示键名、不抛错，要看真词先 `Reflect.set(globalThis, "t", t)`（`t` 取自 `/ui`）。没写下的原因是那次写入自己的：建在一次没写下的写入上的后一次（及再往后的），报前一次的原因，不报「别处改过」，之后的写入建在键上实际的内容上。本 store 读这个键还在路上时的写入，等读到后建在读到的内容上、按写的顺序交出；本 store 从没读过的键按空。`DraftEntry` 是只读的，值只经 store 改。与零 import 的 `/browser` 分开。
- `@molis-ai/molis-work-plugin-sdk/subtask-conversation`：子任务浮窗的公共控制器及读取、输入、控制端口类型；按需打进页面包，只依赖 SDK 自有模块和合同包。它单向复用 `/browser` 的内容过滤，原 `/browser` 继续保持叶子合同。
- `@molis-ai/molis-work-plugin-sdk/page-globals`：宿主往每个插件页面注入的全局（`window.molisReflow`、`molisShowMore`、`molisMediaZoom`、统一输入 `molisComposer` 等）与页面端口（`InteractionClient`、`Reflow`、`ComposerOptions` 等）的类型。`molisComposer` 的客户端随第 10 批 K2 已装上。插件的浏览器文件用 `import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals"` 纳入，运行时什么也不加载。
- 标记和类名是合同：部件写出的 `mw-btn`、`data-slot`、`data-work-surface` 等由宿主的样式表和页面脚本定义，一个类名都不能没有规则。`tests/sdk-ui-markup.test.ts` 把每个部件用典型输入渲染一遍，收集类名，逐个核对宿主样式表里有规则（RAC-551）；改公开形状要在 PR 里写对插件作者的影响。
- 接住「内容在别处变了」的部件（[定样](../../docs/design/archive/rule-stale-reload/README.md)）：`renderAlert` 的 `actions`（提示里的按钮，`MwButtonOptions` 的列表，默认 ghost，转义归 `renderButton`）、`state`（标题前的状态环）、`rise`（第一次出现时升起、对勾落定，重绘时不传）、`role`（默认 `status`，外层已有常驻读屏区时传 `null`）、`attrs`；不传时输出不变。`renderKept`（你写的、最新版那一行）、`renderStepDot`（步骤数字上的小点，带可读名称）。样式现在是组件板自己的（`packages/design-system/src/board/catalog-keep-edits.ts`），N14 的界面把它们挪进页面样式表之前，页面用了也不成样；`tests/keep-edits-parts.test.ts` 的 `UNTIL_N14` 正好列着还差规则的类名。
- 伙伴页面舞台（Git、Diff 嵌进 Coding 页的那种）不在这里：两个插件各自用上面的部件写自己的舞台。

## 动作与判断消费场景

`defineAction` 让同一份定义用于 manifest 的 `actions` 和运行实例的 `actions` 处理器。`action_scenes` 描述消费场景，运行实例的 `action_scenes` 提供 `bindings`、`bind`、`consume`；Runtime 激活时检查声明是否全部兑现。身份、输入输出、权限和作用域来自 contracts/platform/actions，声明本身不授予权限。

`bind`、`consume`、`failed` 接收真实 `ActionSceneExecutionContext`。异步等待后、写入前调用 `await caller.beforeEffect()`，再原子核对 owner 的对象版本；它重新检查原调用者、取消、场景与判断注册及权限，回调返回或抛错后不能继续写入。`bindings`、`targets`、`prepare`、`availability`、`configuration_availability` 是只读回调，允许普通查询及查看原授权目录里的判断/写动作元数据，拒绝直接写入、嵌套写动作和付费查询；宿主从已注册目标读取操作与费用，不接受插件自报的替代值。场景经 `services.actions` 发起嵌套调用时仍保留原场景控制。场景不是动作，不取得模型、后台执行或动作专属查询委托的资格。

场景兼容性同时检查输入、输出语义及对象类型。判断能力的 `subject_kinds` 必须覆盖场景声明的全部对象；例如只能判断 `inbox_entry` 的能力不能绑定同时接收 `feed_item` 和 `inbox_entry` 的场景。不能用相同 JSON 形状代替对象适用性。发现、保存绑定及实际执行使用相同检查。

已注册场景会进入系统规则编辑器的用途目录，无需添加 Host 场景 ID。当前编辑器支持 `molis.behavior-recommendation.v1` 的有限结果映射：在 `result_schema.properties.suggested_behavior_ids.items.enum` 声明可接受的符号，并可用 `recommendation_labels` 提供同名键的显示名称。名称只属于本场景，不能覆盖其他场景的同名结果。使用 `recommendation_source: "subject-offers"` 时名称由原动作查询声明，不能再提供 `recommendation_labels`。尚不支持的结果合同、同 ID 多版本用途明确显示不可配置；底层场景客户端仍按具体版本工作。

`functions.authoring.catalog`、`functions.authoring.usages`、`functions.authoring.targets` 和 `functions.authoring.configure` 是系统注册的查询/配置能力，网页、内部客户端和 MCP 共用实现，要求规则管理权限。使用调用者当前项目及已有授权，不接受项目或权限覆盖参数。管理权限不代替消费场景的配置权限或判断执行权限。

要让系统规则编辑器直接启用插件场景，在场景声明中加入 `configuration_permissions`，并在 handler 中提供 `targets(caller)`。每个位置返回原业务配置的 `binding_id`、`title`、可选本地 `href` 及 `revision`；尚未绑定的固定位置返回 `revision: null`，已有规则返回原配置版本。只有真实存在或业务明确提供的固定位置才能返回，不能靠发现查询创建规则。Feed 返回已有来源规则，Home/Inbox 返回各自单一项目位置。只贡献场景的插件也能从自己的安装授权进入本地用户目录，不必伪造一个动作。

通用服务附加准确场景版本、提供方、项目、原绑定和状态。场景的 `permissions` 控制执行，`configuration_permissions` 独立控制查看和停用原配置。`configuration_availability` 表示能否停用；`availability` 表示能否启用，还包含判断兼容性及运行条件。安装授权也分别检查这两组权限；handler 可通过 `configuration_availability` 声明原配置自身的可用条件。位置可通过 `activation_permissions` 声明仅启用时需要的权限，或通过 `activation_availability` 说明其他启用条件，不能因此阻止停用原引用。例如 Feed 自动入箱位置需要 `inbox:write` 才能启用。

配置请求固定场景提供方，`expected_revision` 可省略，系统编辑器自动使用此合同。原 `bind(caller, binding, options)` 在原存储中原子写入：省略 `options.expected_revision` 时后写为准；传了就必须原子核对，null 仅允许创建未绑定位置，已有版本仅允许条件更新，并发修改、删除或重建后拒绝旧写入。不要把 options（特别是可信回调）序列化进配置。服务核对真实位置、调用者与安装授权、判断提供方和兼容性，再调用同一个 owner；不存在的目标不自动补建。停用只改变原绑定的启用状态，保留函数版本、来源和历史。

Host 为每个提供 `targets` 的场景自动注册三项真实动作：`scenes.targets:<scene_id>`、`scenes.enable:<scene_id>` 和 `scenes.disable:<scene_id>`。它们沿用原场景版本和提供方，随原注册一起撤回。通过 SDK 的 `sceneConfigurationActions(scene)` 可获取相同定义，不要在插件中重复注册。查询参数可带准确 `judgment` 引用；启用/停用参数为 `binding_id`、`expected_revision` 和准确 `judgment` 引用。处理器使用同一个场景 owner 和原配置存储。

只提供场景的插件也会在“能力 → 对外接入”出现这三项动作。MCP 客户端通过现有逐动作授权获得查看、启用或停用权限；本地安装授权不会自动授权外部客户端。授权查看不授予停用，授权停用也不授予运行判断。启用还须获得原场景运行权限、准确判断动作及位置附加权限。系统规则编辑器的配置动作同样转发到这些派生动作。保存前重新核对准确动作授权和 `validate_permissions`，保存中撤权会阻止写入；可信回调不是业务输入。其他作者合同、Agent 目录和消费者迁移进度见[迁移清单](../../specs/action-architecture/migration.md)。

通过系统发布能力发布场景规则时，当前调用者须能发现该场景，且草稿满足共同输入输出及对象合同。发布失败仍保留草稿；异步校验期间草稿被修改则拒绝提交，必须重新检查。独立规则无须选择项目，项目消费规则通过对应项目客户端发布；发布不会替代绑定和执行阶段的再次检查。

规则作者选择用途时保存 `scene_id`、`scene_version` 和 `scene_provider_id`。同名场景的不同版本可分别选择，其结果标签按版本与提供方隔离；失效来源不自动换成新来源。判断规则（保存即生效，D-16）把这项意图放入动作的 `result_scene`，共同核心在兼容性发现、绑定和执行时核对。它限制消费场景，不是判断的运行依赖：原场景失效后仍可独立调用判断。

保存启用绑定时，服务将实际 `provider_id` 固定在判断引用中，场景 owner 应完整保存这个引用。提供方被替换后，即使动作 ID 和版本相同，原绑定也不可用；重新选择新提供方才可继续。停用绑定仍保留原引用和历史。

读取旧绑定时缺少 `provider_id`，共同服务会保留使用位置并标记不可用；不能根据当前目录替它猜一个来源。插件自己的持久化适配必须保存服务返回的完整引用，包含提供方和版本。

当触发事件和判断输入不同，用 `event_schema` 描述事件参数、`prepare` 读取实际业务对象并返回 `{ input, state }`。`input` 满足场景的 `input_schema`，`state` 是消费方私有快照。`consume` 的第四个参数包含本次绑定和私有状态；消费方须核对业务对象版本后落地，不能把模型结果直接当作写入授权。Host 会在准备后和判断后检查绑定修订、提供方实例及实时策略。场景可用 `failed` 显式消费判断失败；失败消费同样经过这些检查。已准备的上下文不满足函数输入合同也可进入该失败路径，事件参数校验或对象读取失败则直接拒绝。失败记录应标明需要人工处理及错误码，不能伪装成功或自动重试。

依赖判断绑定才能执行的动作可声明 `action.required_scene: { scene_id, version }`。LocalHost 的目录与排队执行检查会读取实际绑定，显示缺配置、提供方失效或合同不兼容。此依赖是入口可用性要求，实际触发仍须调用同作用域 `ActionSceneClient.runScene`，不能据此绕过绑定与结果校验。

依赖其他动作的组合能力可声明 `action.required_actions: [{ capability_id, version, provider_id? }]`。Kernel 在同一注册目录递归检查依赖，LocalHost 补充实际安装和连接状态；发现与执行共用这些检查。固定版本和提供方不会静默替换，缺失、权限不足和循环依赖均不可执行。声明不会自动授予依赖权限，也不会替你调用依赖：处理器仍通过同作用域 ActionClient 使用原调用者上下文。只声明执行必需的能力，不把可选增强列成强制依赖。

授权上下文由可信 Host 传入。除权限集合外，`allowed_actions` 可以将调用限制到准确的能力 ID、版本和提供方。组合处理器调用其他能力时保留原上下文，不重新拼一份权限更大的 context。`validate_authority` 是 Host 在实际分发前调用的授权检查回调，处理器不能删除或替换它来绕过撤权；它不是业务输入，也不写入任务 JSON。长期后台任务仍需由业务 owner 接入自己的取消和生命周期规则。

组合能力触发嵌套动作或场景时，可使用 contracts 的 `retainActionAuthority(caller, ownDefinition, caller.beforeEffect)` 保留发起动作的精确授权校验与副作用检查。正在执行的动作可省略 `provider_id`，平台使用本次分发解析出的提供方；其他动作必须明确提供方。它原样保留项目、调用者、权限和取消信号，不授予权限。等待后的副作用边界仍需调用该上下文的 `validate_authority`；共同场景在消费结果前执行此校验。事件队列必须只消费本次操作拥有的事件，不能拿当前调用者去排空其他来源的待处理事件。

`user_action` 由受保护 Host 渠道注入，表示真实用户操作的出处，不能由插件或模型根据文本构造。它不单独授予操作权限。Goals 决定只走现行动作与独立用户权限，插件开发不提供 typed 入口。SDK 的依赖检查与调用始终保留真实插件身份；复制的描述符或调用选项不能恢复已删除入口，用户决定交给产品的受保护入口。

生产 MCP 的动作由用户在「能力 → 对外接入」按客户端与范围授权。界面从同一注册表读取名称、合同、权限和状态，新插件不需修改该页白名单。版本、提供方或权限变化不能继承旧授权；移除插件后保留原记录供撤销。默认开放的系统查询可以被单独撤销。目录注册不等于授权，也不自动授予组合动作的依赖。

需要等待模型、网络或材料处理的能力，可声明 `action.scheduling: "concurrent"`。这只适用于业务 owner 已使用短事务和版本/来源校验保证安全的处理器；Host 默认仍串行执行。调度方式从正式注册定义读取，调用方不能自行打开并发；Host 关闭时等待这些调用完成。使用可信 `ActionCallContext.signal` 取消，`on_progress?.({ stage, progress })` 回传传输进度；回调不是能力参数，也不替代需要持久保存的运行记录。

场景配置由插件自己的存储 owner 持有，`bindings` 返回真实引用，`bind` 检查配置写权限并持久化。Host 场景客户端提供发现、绑定、使用位置及执行接口；它不是所有旧插件已经自动迁移的承诺。可参考 [Inbox 场景](../../plugins/native/inbox/src/scenes.ts)、[正式 Runtime 注册回归](../../tests/action-service.test.ts) 和 [Host 场景集成](../../tests/inbox-action-scenes.test.ts)。

### 为事项提供上下文

需要让首页或其他消费者围绕插件对象发消息时，用 `defineSubjectContextAction(capabilityId, version, subjectKind, title, permissions)` 声明查询，把定义放入 Manifest 的 `actions`，并在 `start()` 返回对应处理器。处理器从插件自己的数据读取当前对象，以 `subjectContext({ subject: { kind, id }, revision, title, content, attached_to })` 返回正文快照和真实关联。`attached_to` 列出插件自己把它挂到的对象（如一个 Goal：`{ kind: "goal", id }`），只填实际关联，不能猜测。转述主人提供的节选时保留原 `truncated` 标记。

消费者使用 `resolveActionSubject(client, caller, subject)`，从同一个能力目录按语义类型与对象类型发现查询，并以原调用者、固定提供方调用。无需在 Home 增加插件白名单；合同不一致会在注册时拒绝，多个可用提供方则要求消除歧义。权限、安装 grant、停用及升级仍走共同服务。对象查询只提供事实，不授予消息发送权限；首页随后从 Work 目录选择关联会话，没有关联时要求用户明确选择。

这个协议负责读取已知对象的上下文；首页事件贡献和其他可执行动作仍须分别实现，不能把上下文声明当成自动创建首页事件。

首页与能力库的本地用户入口会读取原 Plugin Runtime 安装记录中的 grants；未知权限名不需要加入 Home 权限名单。仅已运行、身份匹配且实际授予所需权限的安装可扩展本地用户调用范围，权限绑定准确的能力版本和提供方，不能借给另一个只声明同名权限的提供方。停用、撤权、重启后重新读取当前状态；其他入口（包括 MCP）的独立授权不受影响。声明不等于安装授权，缺 grant 时仍不可用。真实 Web 接线见 [local-web-actions.test.ts](../../tests/local-web-actions.test.ts)。

### 为事项提供可执行动作

用 `defineSubjectOffersAction(capabilityId, version, subjectKinds, title, permissions)` 声明查询，将定义与处理器按常规方式注册。查询接收 `{ subject: { kind, id }, request_id }`，从自己的数据读取当前状态，返回 `{ offers: [{ offer_id, title, action: { capability_id, version }, input }] }`。`action` 指向本插件已经注册的能力，`input` 必须完整且符合该能力的输入合同；例如 Inbox 返回原状态动作和当前 `expected_revision`。已经完成或不适用时返回空数组，读取失败应报错，不能用空数组掩盖故障。

Home 从同一个能力目录发现查询，无需修改首页按钮名单。它固定查询与目标动作的提供方，检查输入和实际权限；点击后重新读取原查询，核对标题、动作和完整参数再调用。输入变化要求用户重新选择，不能悄悄执行新参数。查询不能借用另一个插件的能力；跨插件编排应由自己的组合能力通过共同服务明确实现。来源撤权、停用或目标缺失时拒绝执行。

准备查询不得写业务数据。原执行能力继续负责版本冲突、事务、幂等和恢复，可将 `request_id` 纳入自身幂等合同；Home 不会自动为任意业务操作实现去重。响应未知时首页保留原请求并禁止直接重发，重新读取只核对当前事项。对象变化或原动作消失并不证明上次执行成功；调用者仍须查看原业务结果。此协议不自动创建首页事件，也不替代对象上下文合同。

为规则声明候选动作时，给 `defineSubjectOffersAction` 的第六个参数传入 `[{ offer_id, title, action: { capability_id, version }, subject_kinds? }]`。选项 ID 在该查询内唯一；目标属于本提供方，不能声明别人的 `provider_id`。可省略 `subject_kinds` 以继承查询的对象类型，填写时必须是非空子集。实际返回同一个 offer_id 时必须兑现声明的目标版本和对象类型，不能临时换成另一项操作。

`home.actions.choices` 从当前授权目录派生这些声明，不调用对象查询、不执行操作；返回名称、来源、适用对象、固定 `key` 与能力可用状态。`home.actions.prepare` 在真实事项上准备输入，已声明选项附带相同的 `recommendation_key`。身份包括提供方、原查询与版本、offer_id、目标与版本；显示名称和当前输入不属于身份。更换提供方会产生新 key，同名不能继承。目录可用仅说明能力当前可访问，具体对象参数仍须通过 prepare 和执行前检查。该 key 可作为规则映射中的稳定值，不能把裸 offer_id 当成跨插件身份。

Home 判断与规则编辑器使用这些 key。选择项目后，首页规则的动作选项来自该项目的授权目录；Choice 的自定义结果或 Noul 的 true/false 可通过 scene_map 对应到选项 key。判断动作须在 suggested_behavior_ids.items.enum 声明完整的可能结果；场景声明 recommendation_source: "subject-offers"，共同服务在发现、绑定和运行时检查每个引用。不能以任意字符串输出代替完整声明。

Home 判断前会读取原对象、准备其实际可用动作，并把当前选项传给规则；不存在可推荐动作时不调用模型。结果只接受当次准备的选项，保存前重查对象、动作参数、绑定和权限。建议显示时再次校验，停用、撤权或原输入变化后保留历史、撤回建议。规则编辑器保留失效映射并说明不可用，不会因编辑其他字段而清除引用。未声明的动态按钮可继续由用户手动执行，但不会进入规则候选目录。其他旧场景的作者目录仍在迁移，不能把首页接通视为全部工作流或场景已完成。

完整例子见 [Inbox 动作](../../plugins/native/inbox/src/actions.ts)；未知插件正式注册、真实写入、失效拒绝及 MCP 共用执行测试见 [home-offer-actions.test.ts](../../tests/home-offer-actions.test.ts)，浏览器真实执行见 [home-offers.e2e.test.ts](../../tests/home-offers.e2e.test.ts)。

## 同步接收：`readFields` / `readRow`

从 SDK 根入口取。收到别的设备的同步副本时，按本版本认识的字段读（D-03，SLIM-08）：

- `readFields(value, fields, invalid)`：`value` 须是对象（不论原型），点名的字段缺失或为 `undefined` 就交给 `invalid`，不认识的字段忽略。返回只含点名字段的新对象，不查类型、不做规整。
- `readRow(value, columns, invalid, badCell?)`：一行 SQL；每格只能是文字、有限数字或 `null`，其他类型交给 `badCell`（缺省同 `invalid`）。
- `invalid` / `badCell` 由主人给，错误码仍归主人。比较、保存和冲突副本都只用返回值，多出的字段不会落库。
- 宽容只朝一个方向：缺字段的旧副本照样拒绝，不补默认值。挂起冲突时存的副本由主人的 `readReceived(key, value)` 给出。写法与已知代价见 [`skills/molis-plugin-dev/sync.md`](../../skills/molis-plugin-dev/sync.md)。

## 设置

从 SDK 根入口用 `defineSettingsActions` 生成主人的读写动作，`validateSettingsDeclaration` 检查条目与动作引用。设置值走条目的 `JsonSchema`（contracts `platform/json`；SDK 的 `assertJson` / `assertJsonSchema` / `assertJsonMatches` 核对，失败给 `JsonSchemaFailure`），凭据走连接。公共形状在 contracts 的 `/platform/settings`，项目和操作者从动作上下文读取。

`bindSettingsHandlers` 接主人的存储接口。读返回各层快照，SDK 按项目、个人、提供方默认的顺序解析。写给本人调用，主人在同一个同步事务里读取回执、读取有效 revision、执行写入、回读并保存回执。有效 revision 由主人给出，覆盖各层与默认值的变更。同一个请求重放时返回原回执。主人用 `defineErrorCodes` 提供自己的 `setting_invalid` 和 `setting_conflict`。

## 场景包正文

从 SDK 根入口用 `inspectBlueprint` 检查正文和引用。草稿使用 `{ source: "draft" }`，包版使用 `{ source: "package", owner }`，`owner` 取自调用方已核对的 Manifest。`inspectBlueprintLocales` 检查默认正文和每份包内译文，仅允许文字引用、角色正文和内容建议的 `body` 改值。两者返回带字段路径的问题。实际提供方及设置或内容的主人由采用预览核对。

角色新建输入先过动作 schema，已确认的文字转成 literal，再用 `inspectCharacterTemplateAdoption` 检查模板语义和实际角色标题。复用分支不传模板；采用选择、版本和权限仍由角色主人核对。

`validateAdoptsDeclaration` 用声明者的动作列表核对每种内容的采用、批读和可选撤销。正文 schema 由主人声明，外层输入、CAS 和回执用场景合同的公共形状。批读可增加闭合且不会与既有查询或结果重叠的分支，通用查询、回执和数组边界仍须一致。校验通过只表示声明可用，实际采用、保存回执及授权由主人兑现。

`inspectHomePageDraft` 共用首页草稿正文 schema，并检查文件路径、HTML 入口、UTF-8 字节和精确动作引用。动作存在性、实际可批准的动作集合和隔离运行由首页服务与页面网关核对。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-plugin-sdk typecheck
pnpm --filter @molis-ai/molis-work-plugin-sdk build
```

已有行为示例与回归：[plugin-authoring.test.ts](../../tests/plugin-authoring.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/plugin-authoring.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

动作声明可用公开入口的 `createActionDefinition`。调用方给出 id、操作、输入输出、权限、受众和版本。默认是项目范围，查询的种类为 query，命令为 operation；需要 Home 范围、判断、导航或并发调度时显式声明。`objectSchema` 默认所有字段必填，第二个参数可指定必填字段；`arraySchema` 和 `nullableSchema` 分别声明数组和可空值。`isRecord` 排除 null 与数组，接受非数组对象。`/browser` 的 `messageOf` 保留 Error 的消息，其余抛出值按字符串呈现。

新写的处理器从 schema 拿输入类型，不写 `input as X`。现有的处理器还没有迁完（`specs/action-input-contracts/spec.md` §8.2 的 N22 分片，到 N22-Z），不要假设全仓都是这样。平台在调用处理器之前已经按 schema 查过输入，`bindActionHandler` 把定义和处理函数接起来，处理函数拿到的就是声明的类型。`objectSchema`、`arraySchema`、`nullableSchema` 保留传入的字面量；自己写的共享片段加 `as const`。

按输入类型归谁，有两种写法（`specs/action-input-contracts/spec.md` §4.4）：

- **包内部的动作：从 schema 推。** 不写手写的输入类型。自己的 `define` 帮手用 `const` 泛型接 schema。TypeScript 不支持只推一部分泛型，所以写成柯里化：

```ts
const define = <Output>() => <const S extends ActionSchema>(suffix: string, version: number, input_schema: S) =>
  createActionDefinition<InferActionInput<S>, Output>(`my.${suffix}`, "query", { title, description, audiences, permissions, subject_kinds, input_schema }, version);

const read = define<{ title: string }>()("read", 1, objectSchema({ id: { type: "string", minLength: 1 } }));
bindActionHandler(read, (input, caller) => load(input.id, caller.project_id), { availability });
```

- **输入类型是公开合同的一部分：留手写接口，由编译器钉住。** schema 外面包 `inputSchemaFor<Input>()(schema)`。接口和 schema 说的不是同一个形状就编译失败，包括两边多出来的键，没有关掉的参数。它返回 `ActionSchema`，字面量不进 `.d.ts`。接口是判别联合、schema 是一个扁平对象时写 `inputSchemaFor<FlatUnion<Input>>()(schema)`：键和字段类型由编译器管，哪些字段能一起出现仍归处理器。过不了也修不了的，写进 §4.4 的名单并带理由，不放宽工具。

推不出来的 schema（`$ref`，没写 `type` 和 `properties` 的 `allOf`、`if/then`）推成 `unknown`：读字段时编译报错，不会悄悄变成 `any`。`allOf`、`if/then` 里的必填不参与推导，处理器读的时候还要自己判断。运行时才知道形状的动作用 `input: unknown`，原样转发。

`defineAction` 收到 schema 还是字面量的定义时，处理函数的 `input` 从 schema 推，不用写 `Input`。`createActionDefinition` 的结果里 schema 已经是 `ActionSchema`，这时 `input` 是它声明的 `Input`。注意两边的参数顺序：`bindActionHandler` 的处理函数是 `(input, caller)`，`defineAction` 的是 `(context, input)`。

插件在 Manifest 中给动作与权限声明语言键时，可使用 `localizeManifestActions(definitions, keys)` 和 `localizeManifestPermissions(permissions, reasons)`。动作表以能力 ID 对应标题键和说明键；权限表以权限名对应默认说明和语言键。两个函数保留声明顺序、缺少对应项的原声明及每项权限的必需标志。完整语言键留在插件源码里，便于翻译工具查找引用。

## 开发要求

`overviewRows` 在业务事务内保存全部合格行。周期日程可用 `overviewEventWindowEnd(now, projection)` 读取插件声明的前向窗口，省略窗口时返回 `null`。对象上下文保留每个提供者的完整非空文本。

- Register `host.onRefresh(handler)` on the page port and cancel reads with the supplied signal. Call `host.invalidate(target?)` after reading your own change. Sibling pages receive the notification. Both shell-rendered pages and frames use this lifecycle. A captured embedded source can send its object kind and ID to its containing page. Each handler can run once at a time and has one merged follow-up. While hidden it holds pending work until visible. Unsubscribe, revocation and unmount abort its signal.

统一输入的 `ComposerOutcome.failed.feedback: "page"` 仅用于调用页面已展示完整失败和恢复操作的场景；输入框继续保留草稿/材料并标记 unreadable，不重复错误及通用重试。普通失败、未知结果和成功受理不变。实际消费者及框桥/直接输入回归见 `tests/coding-composer-materials.e2e.test.ts`、`tests/composer.e2e.test.ts` 与 `tests/plugin-frame-input-receipt.e2e.test.ts`（QEA-65/66）。

对象状态声明与对象正文声明分别严格校验：状态只接受项目内单对象 query 及 `molis.subject-state.v1` 的精确输入输出；混用正文输出、额外字段或错误输入仍拒绝。直接回归：`tests/subject-state-protocol.test.ts`。

- 负责：面向插件作者的稳定 API、UI 扩展类型与测试入口，以及作者和平台共用的运行时工具：执行生命周期（`createExecutionLifetime`）、Manifest 解析（`parsePluginManifest`；插件没有版本号，SDK 不读 Manifest `version`，也没有版本比较）、「这次调用由宿主绑定到哪个会话」的判断（`hostBoundSession`，`src/actions.ts`：只认 Agent 轮次自己的会话，外部客户端自报的不算；宿主和 Goals 用同一份）、动作声明检查（`inspectActionDeclarations`，逐个动作的形状）和同一次注册里的交叉引用检查（`inspectActionCrossReferences`，撤销、后台任务、片段与事项选项、结果对象，见 `src/action-cross-references.ts`；查 schema 里的路径用不对外导出的 `src/schema-paths.ts`）；端口与事件、Agent 与方法、四种来源协议、成果类型的检查（每个产出类型有显示名和本插件的预览查询，固定要配比较，继续指向本插件的命令；v1 不能产出成果类型）分别在 `src/wiring-declarations.ts`、`src/agent-declarations.ts` 与 `src/skill-declarations.ts`、`src/source-declarations.ts`、`src/artifact-declarations.ts`，不对外导出；读取分组（Manifest 的 `read_groups`：别的插件的后台任务能被允许读的几组，只收本插件对 agent 开放的只读查询，一个动作只在一组）的检查在 `src/read-group-declarations.ts`，同样不对外导出；任务主体对应的对象种类（Manifest 的 `task_subjects`：只有 `kind` 一项，必须是本插件某个对 user 开放的搜索来源列出的种类，平台以本人身份经它取任务标题）的检查在 `src/task-subject-declarations.ts`，同样不对外导出；动作的两个绑定函数（`bindPluginActionRoute`：HTTP 路由兑现动作，失败按 kind 答；`bindOwnerPluginAction`：动作只对本机所有者开放，`src/routes.ts`）；有界逐行文本比较（`compareTexts`、`splitLines`、`joinLines`、`reconstructSides`、`textDiffRow`、`alignSplitRows`、`DIFF_STEP_BUDGET`，`src/text-diff.ts`；CRLF 与 LF 是不同的行，超过步数预算时退化为整块删加整块插入，结果仍然完整）；问卷的读答与检查（`questionAnswer` 把共享问卷卡的字段值读成答案（字段按题型命名：`q`/`t`/`n`/`d`/`w` 加题号，名字只是读法，答案对不对以问过的题为准），`questionProblems` 按问过的题逐题给出原因，`questionSetFlaw` 检查一组题本身，`src/question-answers.ts`、`src/question-rules.ts`）：不经 Agent 运行、自己先问人的插件（结果形状是合同的 `InteractionRequest`）用它，规则与 Prologue 的 `validateQuestionnaireAnswer` 同结论，由 `tests/question-rules-consistency.test.ts` 锁住；操作卡的判断规则（`draftActionCard`、`runActionCard`、`dismissActionCard`、`sweepActionCard`、`actionCardStatus`、`cardSubject`，端口 `CardStore` 与 `CardAuthority`，`src/action-cards.ts`；卡上控件的值读成输入用的字符串 `cardInputValues`、`instantIn`、`wallClockIn`，`src/card-values.ts`）：一张卡只按它显示的 revision 与精确引用执行一次，先认领再执行，过期、对象改过、能力不再提供都不执行，未知结果不当普通失败重试；认领后被取消或撤权不再写任何东西（C-09），本进程记着在飞的执行（`trackActionCardRun`、`actionCardRunInFlight`），存着 `running`、本进程已不在执行、也没有转交后台工作（`started_work`）的卡由 `actionCardStatus` 读作 `unknown`，读不改存储；`unknown` 的卡本人核对后可以收起（`dismissActionCard`）；Work Brief 的下一步用同一份在飞记录；助理与 Coding 各用自己的存储实现端口（specs/ai-interaction-experience D26），规则由 `tests/action-cards.test.ts` 锁住；整字截（`/whole-units` 子路径，`cutHead`、`cutTail`、`cutCharacters`、`exceedsCharacters`，`src/whole-units.ts`；一处规则，各处不再各自 `slice` 再补代理判断）、技能引用的比对键（`/skill-ref` 子路径，`skillRefKey`，`src/skill-ref.ts`；Agent Host 冻结一轮与插件去重、比对所选技能用同一个键）与代码着色（`/highlight` 子路径，`codeTokens`、`growCodeTokens`、`diffRowTokens`、`codeLanguage`，`src/highlight.ts`）：零 import，页面可把自包含的基础截断与着色函数源码带进脚本，Coding 与工作台的助理用同一份；富文本（`/rich-text` 子路径，`renderRichText`、`richPlainText`，`src/rich-text.ts`）：GFM Markdown（Micromark）加白名单 HTML，结果一律消毒，链接只留 http(s)，围栏代码按原文交出；密钥脱敏（根入口的 `redactSecrets`，`src/redact-secrets.ts`）：外部文字交给模型或显示之前遮住常见的凭据形状。界面文字（`/ui` 的 `t`、`say`、`format`，`TextRef` 的检查，语言文件的解析与成套检查，`src/ui/text*.ts`、`src/ui/message-format.ts`、`src/ui/locale-pack.ts`、`src/ui/text-reader.ts`）与外观文件（共同规格、皮肤、字体方案、资源登记表的解析与取值，`src/ui/appearance-*.ts`、`src/ui/environment.ts`，严格 JSON 读取 `src/ui/strict-json.ts`）：宿主的文字上下文、Plugin Runtime 读语言文件、CLI 的 `validate`、design-system 的基线都用这一份，错误码的主人是 `ui`。三样原来分别住在 Coding 和 Feed，2026-10-22 搬来（PG-062，`specs/coding-plugin/spec.md` §K），由 `tests/plugin-sdk-subpaths.test.ts` 锁住。比较视图（`/diff-view` 子路径，`emptyDiffView`、`compareChange`、`compareHunks`、`renderDiff`、`diffViewText`，`src/diff-view.ts`；unified diff 的读写 `parseUnifiedDiff`、`hunkRows`、`countChangedLines`、`unifiedPatch`，`src/unified-diff.ts`，错误码 `diff.unified.*` 的主人是 diff）：2026-10-23 从 Diff 插件搬来，Diff 与 Coding 的变更阅读器都用它画（PG062-08..10）。连接器 OAuth 声明共用的模板与取值规则（`/oauth` 子路径，`src/oauth.ts`：占位文法 `oauthPlaceholder`、地址与路径模板、请求头和值的写法、setting 值的规则、租户来源、JSON Pointer 转义、码点排序）：Manifest 解析里 `kind: "oauth"` 方法的形状检查（`src/oauth-declarations.ts`，不对外导出）和宿主的解释器（`apps/local-host/src/connector-oauth-declarations.ts`）读同一份规则，不各写一套（写法见 `skills/molis-plugin-dev/integrations.md`「OAuth 与账号」）；根入口不导出它们。
- 技能包的声明（`specs/skill-packs/contract-design.md` 第 3、4 节）：Skill 声明的检查在 `src/skill-declarations.ts`（`methods` 与 `agent.skills` 共用，`applies_to`、`user_invocable`、`argument_hint` 只许写在 `methods`；`methods` 里 `description`、`applies_to` 必填，声明之外的键点名拒绝，C-3），不对外导出；只有声明的插件（`kind: "content"`）的白名单是 `inspectContentPlugin`（`src/content-plugin.ts`，由 `parsePluginManifest` 调用，CLI、Plugin Runtime、安装预览、创作台用的都是这一份）；内容包的读法 `parseContentPackage`（`src/content-package.ts`：文件正好是 `manifest.json` 加声明的技能正文与资源、场景正文及词表，路径不出包根。技能资源核对大小与摘要，场景译文与默认正文共用同一份结构；正文与资源由与代码包共用的 `readPackagedSkills` 读）；作者工具与导入用的 `skillDeclarationFromFrontmatter`（`src/skill-frontmatter.ts`）。拒绝都是 `plugin.declaration_invalid`，`details.problems` 逐条指到 Skill 和文件；回归见 `tests/skill-pack-declarations.test.ts`（SKC-01、SKC-03）与 `tests/security-invariants-sandbox-agent-bodies.test.ts`（SKP-08、SKC-03 的签名代码包一侧）。
- `contentPackageDraft` 把选中的技能组为待签声明和文件。`completeContentPackagePayload` 填入发布者和对应的 `manifest.json`，交 `parseContentPackage` 核对。`contentPackagePayload` 组合这两步，供 CLI 的 `pack-content` 使用。内容包没有版本：`ContentPackageInput` 不收 `version`、`compatible_from`，只有声明的插件的 Manifest 写 `version` 或 `upgrade_compatibility` 键由 `inspectContentPlugin` 点名拒绝。
- 远程 MCP 的方法形状由 `src/integration-declarations.ts` 校验（字段见 [Integration 开发说明](../../skills/molis-plugin-dev/integrations.md)）；合法数据不授予安装准入或部署客户端资格，这两项由 Host 核对。
- 不负责：Host 内部实现、自动发布的市场。
- 公开入口：`@molis-ai/molis-work-plugin-sdk`（`src/index.ts`）、`@molis-ai/molis-work-plugin-sdk/highlight`（`src/highlight.ts`）、`@molis-ai/molis-work-plugin-sdk/rich-text`（`src/rich-text.ts`）、`@molis-ai/molis-work-plugin-sdk/diff-view`（`src/diff-view.ts`）、`@molis-ai/molis-work-plugin-sdk/oauth`（`src/oauth.ts`）、`@molis-ai/molis-work-plugin-sdk/whole-units`（`src/whole-units.ts`；`cutHead`/`cutTail` 按 UTF-16 单元、`cutCharacters`/`exceedsCharacters` 按字符，整字且不超限，零 import）、`@molis-ai/molis-work-plugin-sdk/merge`（`src/merge.ts`；保存时合并（路线书 75）给页面用的两样：`mergeUnseenItems` 把存下的条目收回页面、`liveMarks` 让「另一处的修改」标记随之后的编辑走，页面包能引，与 `/browser` 分开是因为 `/browser` 保持零 import）、`@molis-ai/molis-work-plugin-sdk/page-drafts`（`src/page-drafts.ts`；页面草稿，见上文「界面部件子路径」）、`@molis-ai/molis-work-plugin-sdk/skill-ref`（`src/skill-ref.ts`；`skillRefKey`，只有类型 import，页面包也能引）、`@molis-ai/molis-work-plugin-sdk/presentation`（`src/presentation.ts`；`assertMaterialRef` 比合同的 `MATERIAL_REF_SCHEMA` 严一层：本机文件的 id 要落在目录内，`current` 的 `read_revision` 是文件字节的 sha256 或 `size:<字节数>`，别的 kind 只查长度；`presentationFormFields` 算一个形态用哪种声明过的形态、向主人取哪些字段，没声明的往简单的一侧降，声明了状态的带上状态字段；`validatePresentationDeclaration` 查 Manifest 的 `presentation`，`presentationCatalog` 给它答「有、没有、不知道」；`presentationValuesProblems`、`presentationOverviewProblems` 查主人给的值和概况；`presentationText` 写一个对象的文本形态；`assertSurfaceDescription` 拿候选查组合出的操作面，实现分别在 `src/presentation-declaration.ts`、`src/surface-description.ts`），都经 `dist` 导出，不深入 `src/` 导入；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`（公共发布面，只依赖它，不依赖任何私有包，规则 `public-sdk-private-dependency`）；`micromark`、`micromark-extension-gfm`、`sanitize-html` 是可选 peer 依赖（只有 `/rich-text` 加载它们），不进运行依赖，否则作者项目的离线安装要去取它们。方向：公开发布面（contracts、plugin-sdk）在最下层，其余各层都可以用它的运行时工具（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 状态机定义与 Manifest 的校验共用 `/state-machine`。转换应用先校验状态，再在写入前检查授权并通过原状态比较提交。 回归见 [security-invariants-state-machine-declarations.test.ts](../../tests/security-invariants-state-machine-declarations.test.ts)。
  - 项目、用户、生产者签名与安装身份由 Host 绑定，参数不能覆盖；停止或崩溃后的旧客户端不能继续操作。
  - `ActionExecutionPolicy` 描述提供方的时限、费用与频率；在 `action.execution` 声明，由 Kernel 执行，插件内不另写同一限额。
  - 动作适配只转换参数与结果，执行仍经同一 Kernel 的 schema、项目策略与权限；缺少动作服务时不直调业务兜底。
  - 处理器在外部等待之后、保存之前调用 `beforeWrite()`；owner binder 保留 owner、依赖、安装和 Runtime grant，最终复用原 execution fence，不能借新目录登记继续旧调用。
  - `availability()` 只读检查声明过的宿主能力，不代表给定参数一定能执行。
  - 新写的处理器用 `bindActionHandler`，不写 `input as X`。现有的还没有迁完（N22 分片，到 N22-Z），不要假设全仓只有这一处；防回潮的门禁（N22-G）现在还没有。
  - `objectSchema`、`arraySchema`、`nullableSchema` 的泛型只为保留字面量，返回的值不变，动作快照因此不变。
  - 推出来的输入类型不能比运行时说得多。下面四种写法工具会说多，不要用：元组都写 `maxItems`（没写时运行时放行多余元素）；`required` 写字面量，不写条件表达式或字面量联合的数组；可空用 `nullableSchema`，不写 `nullable: true`；`objectSchema` 的属性不写条件展开（`objectSchema({ a, ...(flag ? { b } : {}) })`：类型说 `b` 必有，运行时可能没有）。
  - `{ enum: string[] }` 只推成 `string`：比运行时宽，精度丢了也没有人报，读字段不会编译失败。所以 `enum` 和它所在的片段都要 `as const`，包内的小片段也一样。
  - `inputSchemaFor` 的键检查走每一层，不含 `Record` 的值：`additionalProperties` 的值不往里走，两边多键都放行。
  - `type: "object"` 和 `properties` 旁边有顶层 `oneOf`、`anyOf` 时只读 `properties`，分支里的 `required` 不算必填，接口是判别联合就包 `FlatUnion`；哪些字段能一起出现仍归 schema 和处理器。
  - 删除确认里的 `databases.partition.deletion.label` 用作者原文，或用插件自己的 `TextRef`。引用键要求声明 `ui.locales`，默认词不能缺、没有占位符或复数；原文和实际短句沿同一个 200 字符单行约束。改动后跑 `node scripts/run-tests.mjs tests/project-deletion-declarations.test.ts tests/partition-library-deletion.test.ts`。
  - Manifest 的 `ui.locales` 在 `src/locale-declarations.ts` 检查：语言标记的形状只认合同里的 `LOCALE_TAG`（它也是文件名 `locales/<语言>.json`，所以形状就是路径的边界），`default` 在 `available` 里，语言不重复，只有 `default`、`available`、`text_prefix` 三个键，拒绝已退役的 `ui.messages` 和 `ui.translations`，即使旧字段单独出现也拒绝。`text_prefix` 与 `ui.locales` 同在时必填，是键的第一段（第 113 批 W1-c：插件身份是 `plugin_uuid`，取不出短名，用户 2026-12-01 定）；语言文件只写 `owner`（`plugin_uuid`），不写 `text_prefix`。主人与前缀是一个值 `TextOwner`（`src/ui/text-owner.ts`，第 113 批 W1-c2），只有两个构造：`pluginTextOwner(manifest)` 与 `platformTextOwner(name)`；绑键、核键、解析语言包（`parseLocalePack` 的 `owner`）都收这个值，前缀从值里读，进程里没有主人→前缀的登记表，也不在检查期间临时覆盖。手上只有插件 id 的调用方用宿主给的值：动作目录的提供方由 Plugin Runtime 按 Manifest 盖上 `text_prefix`（`providerTextOwner`），呈现对象带 `owner_prefix`（`sentTextOwner`），页面与沙箱用宿主随语言包下发的 `prefix`（`projectedLocalePack` / `projectedTextOwner`）。知道主人的查找（带主人的 `TextRef`、插件自己页面）一律按 `plugin_uuid` 找词，前缀只用来认键的写法与 `t()` 按前缀找主人。前缀不能是 `common`；平台自己的前缀由 Host 在安装预览拒（S-reserved-host-prefix）。改动后跑 `node scripts/run-tests.mjs tests/ui-text-manifest-locales.test.ts`。
  - 文字工具不存语言和译文：`t`、`say`、`format` 每次从进程的文字上下文取（`globalThis[Symbol.for("molis.work.ui-text.v1")]`，由 `installUiText` 装，一个进程一次），打进插件包里的那份 SDK 也读到同一个。语言文件的文字不许有 `<`、`>`、`&`、`"`、`'`（只有内容包不查），`t` 先算整句再转义一次，所以结果能直接拼进 HTML，`t.text` 给纯文本。没有语言时，开发路径和测试抛 `ui.text_no_context`，正式运行用主人的默认语言并记问题、不抛；查不到的词、坏日期也不抛。`/ui` 打成浏览器包时不带 Node 内建模块（`tests/ui-text-bundle.test.ts`）。
  - 包是 private，包名不等于已发布到 npm 的承诺。
  - 操作卡给人读的样子只有一份：`actionCardView`（`src/action-cards.ts`），助理和保管卡的插件都用它，插件再交给 `services.interaction.cardHtml` 画（PG-062）。
  - `/diff-view` 只加载 SDK 自己的文件与合同包，不带词；`renderDiff` 不自己转义、翻译或画图标，三样都由调用方的 `primitives` 给，每个标签用调用方自己的键（`labels`），仓库里只有它一份比较画法（PG062-08、PG062-10）。
  - 系统搜索的来源协议（`defineSearchEntriesAction`、`bindSearchEntriesHandler`）与 Host 用的是同一份合同，插件照此声明即可被搜到，不需要 Host 改名单。没有“查询时再搜”的来源（`defineSearchQueryAction` 已按决定 19 删除）。
  - 智能呈现的取值动作（`definePresentationValuesAction`、`bindPresentationValuesHandler`）和插件概况（`definePresentationOverviewAction`，schema 由平台定死）从根入口出，合同在 contracts 的 `platform/presentation`；`bind` 只交回问到的字段，`forbidden`、`deleted` 只留状态。Manifest 的 `presentation` 由 `parsePluginManifest` 调 `validatePresentationDeclaration` 查，作者自查用同一个函数，每条问题写出哪一项错了（SSC-06）：对象种类要是本插件的搜索来源或别的动作已经声明的（给值的动作列出的不算），每种要有一个给值的动作，状态字段的角色是 `status`，引用本插件的动作要写声明过的版本，引用别的提供方的这里答「不知道」、不拦；概况动作和 `start` 都是本 Manifest 自己的，schema 与平台定的一字不差；`mounts` 不收：挂载位是贡献的 `slots` 里带 `accepts_forms` 的 slot（contracts 的 `UiSlotDescriptor`）。给人看的字用 `/ui` 的文字工具查：声明里的 `label`、`note` 不收 `literal`，键要用本插件的前缀或 `common.`；操作面上的词要绑过主人。`presentationText` 按 `text.lines` 写文本形态，值里的词按对象的主人不抛地绑（`tryOwnedTextRef`），绑不上显示不可用；结果是没转义的纯文本，不进 HTML 插值。`/ui` 的状态环取值从 contracts 的 `platform/ui` 取，SDK 只留标签、图标和画法。
  - 自动概况使用 `definePresentationOverviewAction`，明确只读、不调用模型、不外发且不计费。概况只从声明中选择开始动作，`overview.start[].open` 可指定本 Manifest 的 `stage` 视图和有界 `panel`，运行时还须匹配该安装中绑定同一动作的实际表单。`assertSurfaceDescription` 保留候选里的首页插件卡事实，不接受助理改写。
  - `/ui` 的 `renderPresentationForm(object, form, values)` 和组合服务用同一份 `presentationFormFields`。第三参只收语言、可信主人显示、一次读取结果和已绑定的局部控件。撤权、删除、首次读失败先截断正文、操作与说明。旧值标记使用主人返回的读取时间。作者预览可以只画自己的对象和字段，按钮上的局部 DOM key 由位置绑定，SDK 不负责授权或执行。预览卡、浮层、底部单、菜单与菜单项由这份 SDK 源码提供，设计系统原入口同源转出。变更这条路径跑 `node scripts/run-tests.mjs tests/presentation-forms.test.ts`。
  - 宿主自己运行的插件调模型用 `context.services.model`（类型 `PluginModelClient`、`PluginModelRequest`、`PluginModelResult`；超时与输出 token 不设上限，不给就按所选模型派生），指令用 SDK 导出的 `defineInstructionPrompt`、`instructed`（W3-06 E）；插件在 `PluginDefinition.instructions` 里声明自己的指令，由 Host 在插件运行时统一登记，内置与安装的插件走同一条路。规则和错误码在 `packages/plugin-runtime` 与 `docs/platform/PROLOGUE-AI.md` 第 4 节，这里只导出类型和两个帮手。
  - 平台合同里给插件作者用的 `define…Action`、`bind…Handler`、`with…` 辅助函数都从这里导出：到期提醒、情境片段推荐、成果库的预览/固定/比较/继续/被引用。动作效果在定义时就写（`createActionDefinition(id, shape, …)`，`ActionShape = "query" | EffectClass`），没有事后改效果的辅助函数。新增一个辅助函数而没有导出，`tests/plugin-sdk-exports.test.ts` 会失败；确实不该给插件用的，在那个测试的 `NOT_FOR_PLUGINS` 里写明理由。
- 改了公开导出或动作的形状、声明：PR 里写对插件作者的影响（公开 API 快照与 `pnpm api:update` 已随 `113-2` 退役）（见 [CONTRACT-CHANGES](../../docs/system/CONTRACT-CHANGES.md)）。
- 改动后必跑：`node scripts/run-tests.mjs tests/security-invariants-state-machine-declarations.test.ts tests/action-input-types.test.ts tests/material-upload.test.ts tests/plugin-runtime-integration.test.ts tests/home-action-scenes.test.ts tests/plugin-artifact-client.test.ts tests/action-service.test.ts tests/execution-lifetime.test.ts tests/system-search.test.ts tests/plugin-sdk-exports.test.ts tests/plugin-declaration-rules.test.ts tests/plugin-manifest.test.ts tests/side-panel-platform.test.ts tests/contextual-interaction.test.ts tests/work-placement.test.ts tests/action-error-model.test.ts tests/plugin-action-route.test.ts tests/plugin-sample.e2e.test.ts tests/action-cross-references.test.ts tests/action-artifact-references.test.ts tests/diff-plugin.test.ts tests/plugin-model-service.test.ts tests/action-availability-kind.test.ts tests/question-rules-consistency.test.ts tests/form-draft-questions.test.ts tests/action-cards.test.ts tests/assistant-card-outcomes.test.ts tests/assistant-interaction-html.test.ts tests/assistant-business-gateway.test.ts tests/plugin-sdk-subpaths.test.ts tests/plugin-sdk-page-drafts.test.ts tests/feed-rich-content.test.ts tests/code-incremental-colour.test.ts tests/diff-patch.test.ts tests/companion-state-html.test.ts tests/coding-change-html.test.ts tests/plugin-read-groups.test.ts tests/plugin-task-subjects.test.ts tests/action-project-materials.test.ts tests/ui-text-ref.test.ts tests/ui-text-tools.test.ts tests/ui-text-message-format.test.ts tests/ui-text-locale-pack.test.ts tests/ui-text-appearance-files.test.ts tests/ui-text-environment.test.ts tests/ui-text-bundle.test.ts tests/ui-text-manifest-locales.test.ts tests/skill-pack-declarations.test.ts tests/presentation-surface-contracts.test.ts tests/security-invariants-composer.test.ts`
- 文字与外观工具的消费者另跑：`node scripts/run-tests.mjs tests/ui-text-locale-files.test.ts tests/host-ui-text.test.ts tests/ui-baseline.test.ts tests/ui-resources.test.ts`。
- 授权尾检与消费者改动另跑：`node scripts/run-tests.mjs tests/mcp-effect-authority.test.ts tests/mcp-scene-effect-authority.test.ts tests/action-authority-tail.test.ts tests/plugin-owner-effect-fence.test.ts tests/action-before-effect.test.ts tests/functions-scene-configuration.test.ts tests/functions-effect-boundaries.test.ts`。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/platform/PLUGIN-DEVELOPMENT.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。


### 工作流内容站

`defineWorkflowContentActions({ id, title, icon, create, subject_kind, read_permissions, write_permissions })`（`subject_kind` 是站点内容的对象种类，要有读取它的 subject 动作，不是站点 id） 生成内容协议的规范动作（每个角色的现行版本从 `WORKFLOW_CONTENT_VERSIONS` 取，不要写死数字；`receive` 的输入是平铺的标题、正文和必填的 `request_id`；按旧形状声明、或动作 `version` 低于该角色现行版本的，登记时被拒绝；插件可以自己往上升）；将 `Object.values(actions)` 放入 Manifest `actions`，用 `bindWorkflowContentHandlers(actions, { list, read, receive, create })` 兑现处理器并从 `start()` 返回。SDK 会核对权限声明；运行时再次核对协议 schema。处理器拿到可信 `ActionCallContext`，按当前项目读写插件自己的数据。

工作流从统一目录自动发现这些角色，使用同一执行服务，不增加 Host 支持名单或逐插件分支。读写权限须由安装 grant 和调用者同时满足。`receive` 返回该站点的实际内容引用；`list` 返回完整可选内容；不要把无结构输出或另一种业务对象冒充此内容合同。新增版本应保留或明确迁移旧引用，不能靠同名替换。

此协议覆盖内容交接。流程里的其他一步用「动作步骤」：任何 `operation: "command"`、`audiences` 含 `workflow`、输入为平铺字段（字符串、数字、布尔、枚举）的动作会自动出现在流程编辑器的「加一步动作」里，按提供方分组；用户为每个字段选择交过来的标题/正文/来源/链接/日期或固定值，保存和每次运行都按当前输入合同校验。动作步骤没有交付键：若调用已开始但结果未确认，流程停在「结果未确认」，需要人核对后明确重新执行，所以命令应自己接受幂等键（如 `request_id`）或期望版本。字段在编辑器里显示输入 schema 的 `title`（没有时显示原名），请为每个字段写上用户看得懂的标题。能否看到某个动作仍由调用者的权限决定：本机用户对内置原生插件的权限来自它们的 Manifest，可安装插件来自安装时的授予，Host 不另列名单。系统判断、模板转换、AI 整理和人工交接是交接方式，与站点是不同机制。

### 使用位置

插件若保存了对其他能力的引用（例如自己的配置、角色或规则），用 `defineActionUsagesAction(capabilityId, version, title, permissions)` 声明一个只读查询：接收 `{ action: { capability_id, version, provider_id } }`，用 `referencesAction(saved, action)` 比较，返回 `{ usages: [{ usage_id, title, detail?, enabled, href? }] }`。能力库的「已用在哪」、Agent 与 MCP 共用的 `actions.usages.read` 会按合同类型自动发现这些查询，不需要 Host 名单；工作流程（动作步骤、判断交接、内容站）、角色范围和对外 MCP 授权都已这样上报。`title` 用使用方自己的说法，`enabled` 表示那里现在会不会调用；读不到的来源在结果的 `issues` 中列出，而不是当作没有使用。

可信动作上下文可携带 `runtime_session_id`，用于保留由 Host 识别的原会话来源；它不属于插件业务输入，也不授予权限。`user_action` 的整组确认与主体引用由受保护用户入口提供，不能从模型自报的确认字段生成。目标树审批与事件用户决定都走 Goals 的现行动作合同，普通插件通过目录只发现获准调用的能力，独立用户权限仍由 Host 强制。

### 首页事项

用 `defineWorkEventsAction(capabilityId, version, subjectKinds, title, permissions)` 声明事项查询，并把定义与处理器注册到同一套 `actions`。查询接收 `{ from, to, now }`，均为带时区的时间字符串；窗口含 `from`、不含 `to`，`now` 位于窗口内。处理器先调用 `assertWorkEventWindow` 检查窗口顺序，再用 `withinWorkEventWindow` 筛选普通事项。处理器读取插件自己的原记录，返回 `{ source: { surface, title, icon }, events }`，不要另存一份首页数据。

每条事项包含稳定的 `event_id`、原对象 `subject: { kind, id }`、`occurred_at`、标题/摘要/正文、`facts` 二元字符串数组、`category`（`personal` 或 `organization`）和 `needs_attention`。`placement: occurred` 按发生日显示；`active` 把窗口外仍未处理的旧事项放到今天；`today` 始终放到今天。处理完成的记录应由提供方撤回。对象类型须在声明中列出，同一查询不能返回重复 `event_id`；Home 会再按提供方与查询能力隔离身份，避免不同插件互相覆盖。

`open` 可为 `null`，或 `{ kind, surface, id, title, label }`。`item` 打开原对象，`group` 打开所属页面的分组，`surface` 打开页面且 `id` 必须为 `null`。目标必须是实际存在、由产品 UI 支持的页面或对象；它不表示执行业务操作，也不授予目标权限。仍使用这份窗口结果的调用方可以用 `home.events.open` 核对原查询和目标。项目首页改用呈现声明、对象取值和概况，独立的事项窗口继续服务助理材料扫描等原调用方。

事项、上下文和可执行动作是三种不同查询，按需求分别注册。提供事项不会自动生成上下文或写操作。Home 的 `home.events.read`、内部调用及 MCP 都使用同一目录、调用者和原始处理器；单个来源失败时只撤回该来源的事项并返回错误说明，停用或撤权后的下一次读取不会保留旧事项。

验证：[home-event-actions.test.ts](../../tests/home-event-actions.test.ts) 覆盖正式 Runtime、权限、导航变化和原业务记录；[home-events.e2e.test.ts](../../tests/home-events.e2e.test.ts) 覆盖未知插件的真实事项和执行结果，并验证生产首页不再请求事项窗口。

### 首页判断的对象上下文

`home.judgment.evaluate` 接收 `{ subjects: [{ kind, id }] }`，通过对象上下文合同读取原记录，不要求对象存在于 Feed 或 Inbox。提供方仍须注册 `defineSubjectContextAction`，调用者仍须拥有该查询所需权限。首页绑定接收满足输入/结果合同的判断；规则的 `subject_kinds` 非空时只用于其中列出的对象类型，为空时作为通用文本判断。批量请求在调用模型前检查全部对象；尚未提供上下文、权限不足或规则对象类型不符时拒绝调用。

判断使用原标题和正文（上限 8000 字符），在保存结果前再次读取并核对来源、版本、内容及绑定。`home.recommendations.read` 从当前项目与场景的原历史取得每个对象的最新记录，再按当前权限和内容核验；对象撤回、完成、改动或读取提供方变更后，不继续显示旧建议。事项读取本身不会自动启动模型调用。插件若需要业务事件触发判断，应通过已有场景调用接口在真实事件后触发，并保留原调用者身份。

本段只统一判断的对象接入。首页结果仍受现有推荐选项合同约束，不能把任意新 `offer_id` 当成已支持的判断选项；推荐选项和规则编辑器的动态接线仍在迁移。对象接入、具体动作准备和判断选项是独立的合同，目录出现名称不代表三者已经全部具备。

验证：[home-action-scenes.test.ts](../../tests/home-action-scenes.test.ts) 使用正式安装插件的独立 SQLite 记录，检查实际判断历史、首页建议、读取权限、版本变化、来源替换及旧绑定迁移。

判断编辑器的 Agent 用途直接读取当前授权目录中带 `agent` 或 `mcp` audience 的能力，无须声明旧 MCP 名称或增加作者白名单。能力引用同时包含 ID、版本和提供方；Choice/Noul 的可选结果映射保存该引用，调用返回 `recommended_actions`。调用者仍须根据业务输入合同构造参数，再通过共同服务单独调用。推荐不执行、不授权；发布和判断前后检查来源与授权，失效引用保留。旧连接凭据本身不代表可调用能力，只有正式注册动作才进入目录。

`defineAction` 的处理器接收 `ActionExecutionContext`。等待模型、网络或其他异步工作后，写入前调用 `await context.beforeEffect()`，再验证原对象版本。该检查由 dispatcher 创建，不能由业务输入提供；它覆盖取消、注册替换、生命周期与实时授权。嵌套调用保留外层检查时使用合同层 `retainActionAuthority(context, ownDefinition, context.beforeEffect)`；自己的动作可省略提供方，其他动作须明确 `provider_id`。处理器拿到的上下文里还有 `context.call_id`：Host 给这次入口级操作的调用编号，嵌套调用沿用它。只用来写进日志或带进错误说明，方便把一份报告对到这次调用；它不是身份，不授予权限，不能当业务输入，也不能据它做任何判断，插件从请求里读到的 `call_id` 同样不可信。

长任务可使用 `createExecutionLifetime({ signal, timeout, monitor })`。`monitor.check()` 必须同步，检查失败抛出原错误以取消本次执行。将返回的 signal 交给外部等待，返回后 `assertActive()`，再执行所属插件的事务/版本/授权检查；finally 调用 `dispose()`。取消或 shutdown 不应误记成普通业务失败。这个工具不替代幂等请求、持久 lease、执行身份和未知副作用的恢复决策。

### 展示动作结果

`action.result_view` 是可选的提供方声明；不改变原业务返回值或授权。`summary` 说明实际返回的业务事实，`title_pointer` / `text_pointer` 用 JSON Pointer 从该次原输出选取标量，不运行代码。可选 `link` 的 `href_template` 必须是站内绝对路径，`{project_id}` 来自原调用上下文，`{/item/id}` 等值来自原输出并逐个 URL 编码。不要把密钥、内部路径或大段调试数据选成默认摘要。

```ts
result_view: {
  summary: "已保存笔记",
  title_pointer: "/note/title",
  text_pointer: "/note/excerpt",
  link: {
    label: "打开笔记",
    href_template: objectLinkTemplate({ surface: "notes", id: "{/note/id}", title: "{/note/title}" }),
  },
}
```

工作台的地址只用 SDK 的这组函数写，不手拼 `?openPlugin=…&openItem=…`（`tests/object-link.test.ts` 会拦）：

- `objectLink(projectId, { surface, id?, title?, params?, fragment? })`：项目里某个界面、其中一项；`params` 是这个界面自己从地址里读的参数。
- `objectLink(projectId, { kind, id })`：只知道对象引用时这样写；打开时工作台用系统动作 `objects.open@1` 向对象主人的读取器问它开在哪里（读取器返回的 `open`），读不到的人打不开。
- `objectLinkTemplate({ … })`：同一个地址作为 `href_template`，`{project_id}` 与 `{/指针}` 原样保留。
- `objectLinkAt(prefix, …)`：手里已有路由前缀时用。


操作卡在成功返回后也保存同一有界展示快照；助理与 Coding 的卡片重开不会重跑原动作或改用新版声明。`ActionCardPorts.projectId` 由卡片 owner 的可信项目作用域提供，不能从卡片输入或动作输出取。卡片只保存声明选取的展示字段，站内链接按导航打开原请求或成果；失败、未知结果与后台未完成的工作没有成功入口。

工作流在成功返回后保存有界呈现和原结果；重开记录不会套用新版插件的声明。缺字段时省略对应正文或链接；动作可以不声明 `result_view`，这时记录只确认动作已返回，原数据可展开查看。声明不能将失败或仍在运行的工作声称为业务完成；例如启动任务的摘要应写“任务已启动”。对象页面仍负责当前读取权限、已删除对象和恢复。原生工作台插件可处理已有的 `molis-work:select-item` 事件打开准确对象，无需为每个结果增加 Host 分支。

共同同步文档 owner 可声明 `locate(data,key)`，在账号与当前文档格式检查下返回本机位置，供同步比较使用；导航不取得执行、写入或跨空间权限。

共同同步文档支持 owner 的 `belongsToProject(data,key,projectId,retained)`，检查当前变化、冻结上传和等待/保留冲突；缺少声明必须拒绝。跨项目独立的 Home 内容可以由 owner 明确返回 false，项目引用本身不自动取得所有权。

共同同步文档只认现行技术格式，旧格式原样拒绝，不做读取转换。正常 `update` 移除稳定键时，在同一次 CAS 保留 owner 返回的完整原件（`local_delete`），未曾冻结上传也可离线撤销；已有新内容、冻结上传、冲突或修订变化时拒绝。owner 的 `read` 必须自包含完整字节，不能只给可删除路径；读取失败或 CAS 失败保留原目录和原件。不依据设备时钟自动丢弃这些唯一原件。

文件 owner 可选使用 `SyncDocumentStorage.withReadLock` 与 `compareAndSetChecked`，两者必须共用同一跨进程互斥锁。暂存清理在读锁内按当前 owner 事实确定引用；复用旧暂存文件的提交须在 checked CAS 的最终锁内再次验证字节，缺失则拒绝旧提交。只实现普通 CAS 的作者不会因此获得文件清理能力。
`canonicalJsonValue(value)` 返回一份按原始 UTF-16 码元递归排序对象键的值，保留字段值和数组顺序，不修改输入。值为 `undefined` 的对象字段仍保留在返回值中；它不验证输入或序列化非 JSON 类型。JavaScript 枚举对象时会把整数形态的键重新按数值排序，因此摘要和签名应使用 `canonicalJsonText(value)` 直接生成稳定文本。

`canonicalJsonText` 对嵌套及整数形态的键都按原始 UTF-16 码元排序，数组保序。默认先沿用 `JSON.stringify(canonicalJsonValue(value))` 的非 JSON 规则：省略值为 `undefined`、函数或 Symbol 的对象字段，数组中的这些值写成 `null`，顶层返回 `undefined`，BigInt 抛错；对象自有的 `toJSON` 仍按该路径调用。已有字节协议可明确传入 `"null"`，把不支持的标量写成 `null`；传 `"literal"` 则保留原文本序列化边界（对象字段插入 `undefined`、数组元素为空），结果不保证是合法 JSON。这两个显式选项不调用对象的 `toJSON`。这些选项只保留调用方原有规则，不为输入补做校验。

`compareCodeUnits(left, right)` 是这两个函数排键用的比较：原始 UTF-16 码元顺序，不随宿主语言变化。进摘要、签名或持久比较的列表排序都用它；`localeCompare` 只用于排给人看的内容。

`@molis-ai/molis-work-plugin-sdk/browser` 的 `jsonComparisonText(value)` 用于两次读取的 JSON 等价比较。它沿原生 JSON replacer 排键，保留 `toJSON`、空数组槽和不支持值的原生处理；整数形态键仍按 JavaScript 对象枚举顺序输出。Coding 直接使用这个纯比较工具，持久化摘要和签名使用主入口的 `canonicalJsonText`。

FI-C-02：轮询集成的 `health(control)` 与 `sync(input, control)` 必须透传 Host 给出的本次调用控制，它不属于插件 JSON 输入。`controlledConnectorFetch(fetchImpl, control)` 为一次调用创建 fetch，组合调用信号与请求超时，在实际发送前等待 beforeEffect、同步 current。刷新、401重发和响应后写回仍须带同一次控制，不能用安装 live 检查替代原调用。

执行生命周期和动作声明检查的稳定公开入口也可使用 `@molis-ai/molis-work-plugin-sdk/execution`；与根入口是同一实现，平台与插件作者共用，变更按公开 API 快照评审。

### 子任务浮窗对话

`/ui` 的 `renderSubtaskConversation` 画现有任务浮窗的内部；`/subtask-conversation` 的 `createSubtaskConversation(root, options)` 挂接读取、父子导航、具名动作和统一输入。外壳仍拥有任务卡及浮窗位置，组件只收到子任务根节点，对话栏和底部输入保持独立。`open(target)` / `refresh()` 只读；`close()` 释放订阅和输入实例并保留阅读位置，`destroy()` 释放此组件全部监听。样式由宿主现有工作台样式提供。

`source.read` 给稳定的逻辑 `target`、不透明的精确执行 `binding`、原消息稳定 id、权限和原 owner 的控制引用；`subscribe` 就绪后才首读，重连时再次通知失效。临时读取失败保留同目标内容；`denied` 撤下消息、过程和操作。`source.composer(view)` 为每个逻辑目标复用稳定的 `draft.adapter`，发送绑定点击时的已读执行，浮窗输入固定 `placement: "local"`。`source.act(view, action, requestId, signal)` 只在独立动作区被点击时调用；owner 必须核对当前权限、原执行代次并在执行前登记请求，不把这些字符串视为授权。

输入和控制的未确认结果必须沿原请求查询，不能因取消等待而认定未受理。必需的 `source.check(target, requestId, signal)` 按当前读取权限查询原持久回执，即使 pending 已移除或执行已换代；它不重试业务效果。页面恢复时 owner 返回 `pending`，查询已受理或确认未受理后移除此笔 pending，前者只结算原草稿版本；新草稿保留。恢复的输入查到终态后仍保持锁定，等已结算草稿读回再同步显示并解锁，不重挂输入。视图省略或替换 pending 不代表终态，原请求仍可继续查询；unknown.check 的后续查询闭包也会保留。同页输入仍走统一输入框保留的原 check，组件不再加第二个查询入口。没有历史或原回执能力时应给出不可用原因，不以当前运行状态推断发送成功。默认消息正文用 `{ text }`；`{ html }` 只接可信 owner 已清洗的富文本，浏览器还会过滤正文动作钩子。

`createAgentSubtaskSource` 可以消费 `wait(target, since, signal)` 返回的 `{ version, snapshot? }`。首读和版本变化可复用订阅已返回的投影。主动重读与订阅重叠时以原 owner 的当前读取为准，未变的等待版本可以只返回 `version`。投影中的 `extend_budget_available` 让同一个浮窗显示原尝试额度的加额操作，授权和修改仍由原 owner 处理。输入回执只结算编辑器读到或保存的草稿版本。命令交给传输层前若信号已取消，在本地结算并保留草稿。

公共回归见 `tests/subtask-source.test.ts`、`tests/subtask-conversation.e2e.test.ts` 和 `tests/subtask-conversation-board.e2e.test.ts`。助理与 Coding 的真实接线及合后复验见[子代理需求 §12–13](../../specs/subagent-interaction/spec.md#12-第-59-批真实接线开工2026-11-16)。

`ComposerHandle.ready()` 等待本次输入程序实际挂载，加载失败拒绝，后续显式调用可重试；销毁或宿主栏切换接收者拒绝挂起查询。`hold()` 在冷加载首屏也立即锁住输入，重试不会解锁；ready 不表示草稿已读完。恢复子任务先等 ready，再等首次草稿读取及权威草稿回填完成。

## Paging helpers

Use `pageByKey(rows, request, defaultSize, key, pageCaller(caller), [collection])` to publish an in-memory collection with a unique stable key and the owner’s default page size. Use `readPages(read, signal)` to consume one page at a time or `collectPages(read, signal)` when all items are needed. Both follow empty intermediate pages, propagate read failures, and stop on a repeated cursor or cancellation. Inside a registered handler, use `execution_signal` to observe caller cancellation or provider disposal. Completing a traversal leaves the provider registered. Subject readers use `subjectContextPage(snapshot, request, caller)` to serve full text or Unicode code-point pages for the same object revision. For custom orderings, `pageCursor(fields, pageCaller(caller), [collection, ...filters])` authenticates and encrypts each position. A consumer that exposes its own invalid-cursor error can pass its error factory to `decode`. Pass `next_cursor` back unchanged and check current access for every page. A placement picker resolves titles only for its requested page.

For a workflow content station, bind its list handler to the public page contract. The exported `workflowStartPage(items, request, defaultSize, caller)` orders in-memory items by date and ID and resumes after a deleted cursor row.

Plugin-owned choice lists and result fields remain complete. The shared upload decoder validates canonical Base64 and a single filename and returns the complete buffer.
