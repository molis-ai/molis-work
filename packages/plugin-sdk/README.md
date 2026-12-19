# Plugin 作者接口（Public Plugin SDK）

`@molis-ai/molis-work-plugin-sdk` 是面向**外部插件作者、插件创作台与内置插件共用**的公开作者 SDK。它只依赖公开合同包 `@molis-ai/molis-work-contracts`（零私有工作区依赖；发布到 npm 前在仓库中标记 `private: true`），提供 Manifest 声明与校验、类型安全动作定义、分区数据库与合并工具、分页原语、草稿与刷新桥接、UI 部件以及国际化工具。

内置插件、本机自造插件、创作台插件与第三方外装插件共用同一套 SDK、Manifest 协议与运行期合同，逻辑完全一致。

## 插件身份与 Manifest 协议

- **无版本号、唯一 UUID 身份**：每个插件由唯一 `plugin_uuid` 加上安装包内容摘要识别，**没有插件版本号**（不写 `version`、`compatible_from` 或 `upgrade_compatibility`），也没有运行期或安装期签名校验。`publisher.publisher_id` 是普通作者标识（允许不同插件同名，AI 发现遇到同名候选时一并返回全部候选供上下文判断）。升级等价于安装带新 UUID 的新插件，确有数据承接需求时通过可选 `supersedes` 声明前代插件 UUID。
- **安全块严格拒未知键 vs 演进块宽容解析**：
  - `parsePluginManifest`（[src/manifest.ts](src/manifest.ts)）与 `parsePluginPackageManifest`（[src/package-manifest.ts](src/package-manifest.ts)）对退役字段（`version`、`consumes`、`signature`、`capabilities.consumes`）及安全块（`databases`、`owner_files`、`permissions`、`local_access`）中的未知键 fail-closed 拒绝，防止退役声明误用或拼写错误静默扩权。
  - 演进块（`agent`、`sync`、`refresh`、动作扩展属性等）运行期宽容忽略未知键；开发与打包阶段由 `manifestAdvisories(authoredManifest, files?)`（[src/manifest-advisories.ts](src/manifest-advisories.ts)）输出非阻断提示（文件位置、字段路径、刷新声明建议与多语言缺失键 `locale_notes`），CLI 打包入口为 `molis-work plugin pack`（见 [Author checks](../../skills/molis-plugin-dev/elements.md#core-design-rules)）。
- **核心 Manifest 扩展块（含 A3 标准块）**：
  - `limits.source_pull` 为公开订阅源拉取声明默认预算。可选字段为 `max_items`（最多保存的材料数）、`max_bytes`（最多保存的正文总字节数）和 `deadline_ms`（毫秒），均须为正的安全整数。单次请求可逐项覆盖，双方都省略时沿用服务默认行为。提供方的上限和传输层的读取保护始终生效。
  - `databases.partition`：声明独立 WAL 分区库（落盘 `<partition>/libraries/<plugin_uuid>.db`），业务事务使用 `database.transaction(caller.beforeEffect, tx => ...)`（回调必须同步）。
  - `overview_projection`：声明首页总览行投影（`overviewRows(tx)`、`overviewEventWindowEnd`），零唤醒直读，不写 `databases.home` 或 `databases.project`。
  - `file_handlers` 声明插件能处理的扩展名或 MIME 类型。材料读取器用 `extract_action` 引用本插件已声明的动作，可用 `skip_directories` 列出要跳过的目录名。持有 `materials:read` 的调用方通过 `context.services.materials.extractors({ path, mime_type })` 查询本分区的匹配项，省略参数可列出全部。调用返回的插件动作仍走已有动作权限。
  - `ui.icon`：声明打包内的自定义 SVG 图标，宿主按 `C-05` 消毒后注入工作台导航与卡片（A3）。
  - `toolbar_actions`：声明插件挂接到工作台顶栏的快捷动作入口（A3）。
  - `ui.locales`：仅包含 `default`、`available`（符合 `LOCALE_TAG`）与 `text_prefix`（不可为 `common` 或平台保留前缀）；语言文件为 `locales/<lang>.json`，由 `owner`（`plugin_uuid`）标识，工具 `localizeManifestActions` / `localizeManifestPermissions` 辅助补全键引用（见 [src/manifest-text.ts](src/manifest-text.ts) 与 [Feed 动作词表](../../plugins/native/feed/src/manifest-action-text.ts)）。
  - `methods`（Skill 声明）与 `agent`（角色/提示词声明）：Skill 无版本号且保存即生效，已移除无意义的业务数量硬顶（仅保留 `[L5]` 技术/DoS 护栏）；Manifest 顶层 `prompts` 对应单份英文 `prompts/<id>.md`，Skill 正文对应 `skills/<id>/SKILL.md`。文件夹统一用 `skillFromFolder` 导入，展示用 `stripSkillFrontmatter`，见[文件头与模型目录](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter)。

## 动作定义、类型推导与错误模型

- **类型安全的动作定义**：使用 `createActionDefinition(id, shape, ...)`（`ActionShape = "query" | EffectClass`）与 `defineAction` 声明动作；用 `InferActionInput<typeof schema>`、`inputSchemaFor<Iface>()(schema)`、`objectSchema`/`arraySchema`/`nullableSchema` 与 `bindActionHandler` 推导强类型输入，避免处理器内手写 `input as T` 强转（`enum` 及字面量片段务必加 `as const`，元组显式写 `maxItems`，可空字段用 `nullableSchema`）。
- **调用控制与权限复查**：
  - 公开动作通过 `context.services.actions.invoke` / `invokeQuery` 互相调用；同一已启用分区内常规读写默认放行（`scope_default`，无需再写 `capabilities.consumes` 二次白名单），高危副作用、跨分区或外部私密账号 Feed 读取（A2 `U-01`）由宿主 `UnifiedPermissionService` 强制检查。
  - 等待模型或外部网络返回的动作须声明 `scheduling: "concurrent"`，写盘前必须调用 `await context.beforeEffect()`（或 `bindOwnerPluginAction` 提供的 `beforeWrite()`）复查取消与撤权（`C-09`）。嵌套调用通过 `retainActionAuthority` 保留外层检查；长任务可配合 `createExecutionLifetime`。
  - HTTP 路由通过 `bindPluginActionRoute` 转发到动作目录，禁止缺动作服务时直调业务兜底。
- **统一错误模型**：用 `defineErrorCodes("<owner>", { ... }, recoveries?)` 声明 `<主人>.<原因>` 业务错误码并映射到标准 `kind`（`invalid | forbidden | not_found | conflict | too_large | rate_limited | cancelled | internal | upstream | unavailable | timeout`），第三个参数给码默认的下一步（`retry`、`retry_save`、`check_result`、`open_model_settings`、`reconnect`、`adjust_materials`）。抛错函数是 `(message, text, details?, recovery?)`，给人看的词条 `text`（`{ key, args }`）必填，`message` 只给开发者；参数用文字、数字或 `listArg` / `numberArg` / `dateArg`，由显示的出口按读者的语言排版。`actionErrorResponse` / `actionErrorBody` / `actionErrorFromResponse` 负责 HTTP 映射与还原，始终按形状读错误（不依赖 `instanceof`），不暴露内部堆栈或原始路径。详见[插件开发手册的错误一节](../../docs/platform/PLUGIN-DEVELOPMENT.md)。

## 动作与判断消费场景

插件通过统一动作与标准协议参与平台聚合与判断，无需任何宿主特例名单：

- **搜索来源**：`defineSearchEntriesAction` / `bindSearchEntriesHandler` 声明全局搜索索引条目；变更动作声明 `invalidates: ["search"]`。
- **对象上下文与状态**：`defineSubjectContextAction` 提供对象正文（配合 `subjectContextPage` 分页），对象状态协议遵循 `molis.subject-state.v1`。
- **工作流与使用位置**：`defineWorkflowContentActions` / `bindWorkflowContentHandlers` 与 `workflowStartPage` 接入工作流内容站；`defineActionUsagesAction` / `referencesAction` 向上汇报能力引用位置；`defineWorkEventsAction` 声明时间窗口事项。
- **智能呈现与操作面**：`definePresentationValuesAction` / `bindPresentationValuesHandler` 与 `definePresentationOverviewAction` 接入项目首页与呈现组合；`/presentation` 子路径导出 `validatePresentationDeclaration`、`presentationFormFields`、`presentationText`、`assertSurfaceDescription` 与 `assertMaterialRef`。
- **有限委托与操作卡**：动作可声明 `action.delegation`（由 `extractActionDelegation` 提取），操作卡共享 `draftActionCard` / `runActionCard` / `dismissActionCard` / `actionCardStatus` / `actionCardView`（单次认领执行、取消/撤权零后续写入）。

### 展示动作结果

动作可声明可选 `action.result_view`（`summary`、`title_pointer`、`text_pointer`、模型截断标记 `truncated_pointer` 与可选站内 `link.href_template`），通过 JSON Pointer 从原输出选取标量摘要，不执行代码、不修改业务返回值。工作台站内地址统一用 `objectLink`、`objectLinkTemplate` 与 `objectLinkAt` 生成，禁止手拼查询串。

## 分区同步、并发合并与分页原语

- **游标分页**：根入口导出 `pageByKey`、`pageCursor`、`readPages`、`collectPages`、`subjectContextPage` 与 `workflowStartPage`，用于替代任何硬编码业务列表上限或静默 `.slice()` 截断。消费者原样传回不透明 `next_cursor`，每页均重核当前授权并响应 `execution_signal` 取消。
- **并发编辑合并（`/merge`）**：导出 `mergeUnseenItems` 与 `liveMarks`，支持按格/按行/按块三方合并；单机编辑严禁以 CAS 冲突阻断用户保存或丢弃付费 AI 成果，同处冲突保留双版并附三语结构化「另一处的修改」标记。
- **页面时间**用 `/ui` 的 `formatDate(at, style, locale)`。列表用 `month-day-time` 显示月、日和时间，版本卡片用 `datetime-numeric` 显示数字年月日与 24 小时时间，排列和分隔符随语言变化。
- **本地日期与周首日**：根入口与 `/ui` 导出 `localDate(at?, timeZone?)`（本机或指定时区的日历日 `YYYY-MM-DD`）、`addLocalDays(date, days)` 与 `firstDayOfWeek(locale?)`（`Intl.Locale` 周信息，1 = 周一 … 7 = 周日，引擎无数据时回落周一）；「今天」不得用 `toISOString().slice(0, 10)`（那是 UTC 日），`renderCalendar` 按界面语言的周首日排列。
- **多端同步文档**：`createSyncDocument`、`createSyncConflictState` 与 `SyncDocumentOwner`（`authorizeKey` / `locate` / `belongsToProject`）提供 additive-only 宽容同步辅助，严禁经同步中转密钥（`C-02`）。

## 设置

插件设置页优先通过 Manifest 的 `settings_entries` 声明可序列化条目，并注册对应的 `settings.read` / `settings.write` 动作（合同见 `@molis-ai/molis-work-contracts/platform/settings`）；写入动作携带 `request_id` 并在事务内回读生效值，采用后写覆盖（`expected_revision` 为可选观察字段，不以单人 CAS 拒写）并返回被覆盖层的原值 `previous` 供一键撤销。需要自定义交互时可声明 `slot: "settings"` 视图。

## 场景包正文

`/blueprints` 相关辅助（[src/blueprints.ts](src/blueprints.ts)）校验场景包正文 `Blueprint`、`BlueprintPart` 与 `BlueprintProposal` 的声明结构，与合同 `@molis-ai/molis-work-contracts/platform/blueprints` 对齐。

## 富文本子路径 `/rich-text`

`@molis-ai/molis-work-plugin-sdk/rich-text` 提供 `renderRichText` 与 `richPlainText`（GFM Markdown 解析 + 白名单 HTML 消毒，链接仅保留 `http(s)`，围栏代码块保留原文与换行）。

这三个解析与消毒依赖声明为 SDK 的**可选 `peerDependencies`**，避免普通插件离线安装时拉取额外第三方包。使用 `/rich-text` 的插件需在自己的 `package.json` 中显式添加对应范围依赖：
- `micromark@^4.0.2`
- `micromark-extension-gfm@^3.0.0`
- `sanitize-html@^2.18.2`（TypeScript 项目可加 `@types/sanitize-html`）

根入口、`/highlight` 及其他子路径不加载上述三个包。

## 子路径入口总览

所有子路径均在 [package.json](package.json) 的 `exports` 中声明，经 `dist` 导出，禁止 deep import `src/`：

| 子路径 | 职责与核心导出 |
| --- | --- |
| `.`（[src/index.ts](src/index.ts)） | `definePlugin`、`pollingSource`、`parsePluginManifest`、`manifestAdvisories`、`defineAction`、`bindActionHandler`、`defineErrorCodes`、`pageByKey`、`redactSecrets`、`SECRET_TOKEN_PATTERNS`、`canonicalJsonText`、`objectLink` 等 |
| `/ui` | 用 `mountPluginStage(host.root, …)` 在隔离框已有的根节点挂载页面。部件（`icon`、`renderButton`、`renderAlert`、`renderComposer`、`renderPresentationForm` 等）返回 HTML，文字和外观工具包括 `t`、`say`、`format`、`parseLocalePack`、`resolveManifestText`。 |
| `/browser` | 零 import 浏览器 DOM 工具（`placeFloating`、`followScroll`、`requiredQuery`、`pluginRequest`、`jsonComparisonText`），以及读失败的 `stepOf`（失败点名的下一步）、`isAbort`、`createFailureToast`。页面的失败一律交给共用失败视图：行内用 `molisWorkRequest.show(el, error, fallback, steps)`，提示条用 `createFailureToast`；它们带诊断编号和失败点名的下一步，不要把失败读成文字（`error.message`）自己画 |
| `/page-drafts` | `DraftStore`、`formDraft`、`saveOnDraftFlush`：绑定平台 `host.drafts` 与 `molis-work:draft-flush` 离开前保存流程（10 秒确认机制、仅保存文本草稿、不存密码/隐藏项） |
| `/refresh` | `createRefreshHandlers`：桥接 `host.onRefresh` 与 `host.invalidate`（按视图可见性合并刷新，撤销/卸载自动中止 `AbortSignal`） |
| `/open-record` | `createOpenRecordHandler`、`markRecordText`：响应外壳 `open-record` 导航并高亮搜索命中 |
| `/page-globals` | 宿主注入全局对象的纯类型声明（`window.molisReflow`、`molisComposer`、`molisCopy`、`molisBusy`、`molisAutosave`、`molisAnnounce`、`molisOptimisticToggle` 等），零运行时代码 |
| `/diff-view` | 逐行比较视图（`compareTexts`、`compareChange`、`compareHunks`、`renderDiff`、`parseUnifiedDiff`），词表与转义由调用方传入 |
| `/highlight` | 零 import 增量代码着色（`codeTokens`、`growCodeTokens`、`diffRowTokens`、`codeLanguage`） |
| `/whole-units` | 零 import 整字截断（`cutHead`、`cutTail`、`cutCharacters`、`cutWithEllipsis`） |
| `/merge` | 页面端并发合并辅助（`mergeUnseenItems`、`liveMarks`） |
| `/oauth` | 连接器 OAuth 声明模板与占位文法（`oauthPlaceholder`），Manifest 校验与宿主解释共用 |
| `/presentation` | 智能呈现声明校验与文本/表单投影（`validatePresentationDeclaration`、`presentationFormFields`、`assertSurfaceDescription`） |
| `/state-machine` | 按需自愿状态机声明校验与转换辅助 |
| `/subtask-conversation` | 子任务浮窗控制器（`createSubtaskConversation`、`createAgentSubtaskSource`） |
| `/prompt-commands` | 斜杠提示词指令解析辅助 |
| `/skill-ref` | 技能引用稳定键（`skillRefKey`、`skillSelectionKey`） |
| `/execution` | 执行生命周期（`createExecutionLifetime`）与动作声明检查稳定入口 |

### 子任务浮窗对话

在 Manifest 的 `ui.style_features` 声明 `subtask-conversation`。使用输入栏时也声明 `composer`。浮窗有独立的页面框，正文在标题和输入栏之间滚动。关闭浮窗会把焦点还给原页面中打开它的控件。

在自己的框内用 `/ui` 的 `renderInteractionQuestion`、`renderInteractionOperation`、`renderInteractionNextSteps` 展示问题、操作和下一步。传递字段、选项、状态和动作标识。组件按文本展示标签与原文，选择组用 `aria-checked` 表示单选、`aria-pressed` 表示多选。操作的页面链接只接受站内路径。

`/ui` 的 `renderSubtaskConversation` 与 `/subtask-conversation` 的 `createSubtaskConversation(root, options)` 提供统一的子任务浮窗读取、父子导航、具名动作与统一输入接驳；未确认命令沿 `source.check(target, requestId, signal)` 查持久回执，不凭取消或当前运行态猜测成功。子任务开在对话自己的标签里时传 `input: "bar"`：话从工作台的输入框送给它，离开时页面重新挂上自己的输入。

## 本地开发与示例

可从 [examples/plugin-sample/README.md](../../examples/plugin-sample/README.md) 与 [examples/plugin-sample/index.mjs](../../examples/plugin-sample/index.mjs) 对照查看最小插件装配。在仓库根目录运行构建与类型检查：

```bash
pnpm --filter @molis-ai/molis-work-plugin-sdk typecheck
pnpm --filter @molis-ai/molis-work-plugin-sdk build
```

## 开发要求

- 负责：面向插件作者与平台共用的稳定公开 SDK：Manifest 声明与解析（无插件版本号）、非阻断 `manifestAdvisories`、动作/输入类型推导、统一错误模型、分区数据库与合并/分页原语、草稿与刷新桥接、UI/文字/富文本/比较视图部件，以及执行生命周期工具。
- 不负责：Host 内部装配与存储实现、权限持久化、自动发布的插件市场或运行期签名校验。
- 公开入口：`@molis-ai/molis-work-plugin-sdk`（`src/index.ts`）及 `package.json` 声明的全部子路径（`/ui`、`/browser`、`/page-drafts`、`/refresh`、`/open-record`、`/page-globals`、`/rich-text`、`/diff-view`、`/highlight`、`/whole-units`、`/merge`、`/oauth`、`/presentation`、`/state-machine`、`/subtask-conversation`、`/prompt-commands`、`/skill-ref`、`/execution`），经 `dist` 导出，不深入 `src/` 导入；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`（公开作者面，唯一工作区依赖，严禁依赖任何私有工作区包，受 `public-sdk-private-dependency` 护栏约束）；`micromark`、`micromark-extension-gfm`、`sanitize-html` 仅作为 `/rich-text` 的可选 `peerDependencies`。方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 公共发布面纯净度：SDK 仅依赖 `@molis-ai/molis-work-contracts`，`/highlight`、`/whole-units`、`/browser` 保持零运行时 import，`/ui` 打包不含 Node 内建模块，仅 `/rich-text` 加载可选 Markdown/消毒 peer。
  - 无版本、无签名与安全块严格性：插件、Skill 与 Character 无版本号，无运行期签名与发布者信任分级；Manifest 退役字段（`version`、`consumes`、`signature`、`capabilities.consumes`）及安全块（`databases`、`owner_files`、`permissions`、`local_access`）中的未知键 fail-closed 拒绝，前向兼容的非退役顶层及演进块字段宽容忽略并由 `manifestAdvisories` 给出非阻断提示；Skill 仅保留 `[L5]` 技术/DoS 护栏，不设任意业务条数上限。
  - 身份由宿主绑定：项目、用户、安装身份、会话归属（`hostBoundSession`）与 `beforeEffect()` 均由宿主绑定，业务输入参数不可覆盖；停止、崩溃或撤权后的旧客户端句柄一律拒绝（`C-09`）。
  - 输入推导不宽于运行时：`bindActionHandler` + `InferActionInput` 推导的类型必须与运行时 JSON Schema 严格对齐（`enum` 加 `as const`、元组加 `maxItems`、可空用 `nullableSchema`、禁条件展开属性）；处理器不再新增 `input as X` 强转。
  - 状态机与文字边界：状态机为按需自愿声明，共用 `/state-machine` 校验；`ui.locales` 仅接受 `default`/`available`/`text_prefix` 且词包正文禁止原始 HTML 字符（`C-05`），文字工具从进程上下文读取语言、不缓存静态译文；`ui.icon` SVG 经宿主消毒。
  - 统一分页、草稿与刷新合同：长列表走 `pageByKey` / `pageCursor` 游标分页不静默截断；`DraftStore` / `saveOnDraftFlush` 响应 `molis-work:draft-flush`；`host.onRefresh` 在撤权与卸载时中止 `AbortSignal`；所有给插件作者使用的 `define*Action` / `bind*Handler` 辅助函数须从本包导出（受 `tests/plugin-sdk-exports.test.ts` 守卫）。
  - 改公开导出或动作/Manifest 形状时，在 PR 说明对插件作者的影响（见 [CONTRACT-CHANGES](../../docs/system/CONTRACT-CHANGES.md)）。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-sdk-exports.test.ts tests/plugin-sdk-subpaths.test.ts tests/plugin-manifest.test.ts tests/plugin-declaration-rules.test.ts tests/action-input-types.test.ts tests/action-error-model.test.ts tests/plugin-action-route.test.ts tests/execution-lifetime.test.ts tests/plugin-sdk-page-drafts.test.ts tests/ui-text-manifest-locales.test.ts tests/ui-text-bundle.test.ts tests/security-invariants-state-machine-declarations.test.ts tests/skill-pack-declarations.test.ts tests/presentation-surface-contracts.test.ts tests/action-cards.test.ts tests/plugin-sample.e2e.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md)、[skills/molis-plugin-dev/text-and-appearance.md](../../skills/molis-plugin-dev/text-and-appearance.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

### One plugin with several capabilities

Use `definePlugin({ manifest, start })`. In the same Manifest, declare a service in `connection_services`, a `source` in `integrations` referring to its `service_id`, and the actions in `actions`. Return `{ sources: { [integration_id]: pollingSource({ manifest, createProvider }) }, actions }`. Each source gets its own provider for each binding. See [the local sample](../../examples/plugin-sample/). Omit unused contributions. An empty `entrypoints` list is for methods with packaged bodies or a blueprint.

### Web search integrations

Declare one `web_search` integration per searchable service in the Manifest. Each account is selectable as one search source. Supply a `web_search` entry keyed by that integration's `integration_id` on the running contribution. Its `search({ query, count }, control)` returns `{ ok: true, results }` or a structured provider refusal. A connected provider declares `connections:use`, its service's public origins and, for a POST search, `read_methods: ["POST"]`. It sends the request through `control.account.request`. The Host attaches the selected account's credential.

## Team realtime rooms

Declare `realtime: { rooms: true }` to use `connectRealtimeRoom` from the SDK’s `./realtime-room` export. The Host scopes a room to the signed-in tenant, project and plugin. Submit stable operations through the room and render presence separately. Close the room when its owning view unmounts.
