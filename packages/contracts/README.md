# 公共类型与协议

`SyncReplicaAdapter.hasProjectChanges(projectId)` 是 owner 对指定项目未结算内容的只读判断，覆盖待提交变化、冻结上传及保留冲突（包括等待依赖）；删除后的键仍须可判定归属，其他项目不能误计。缺少此端口或归属不可知必须报告不支持/不可用，不能返回 false 冒充已同步；它不确认上传，也不授权回收。SQLite owner 通过可信 `belongsToProject(key,projectId)` 投影现有日志键的业务归属，共同 Storage 不猜键、不跨 owner 查表，查询不受上传启用筛选影响。当前 Aggregate、Pages、Images、Workflows 及已有项目分区已兑现；分区映射由可信组合根显式提供，不从输入猜测，失效分区拒绝观察。Todo 已按当前/删除后归属及未确认保留内容判断；Work 已按 work.project 关系及未确认保留内容判断，交接目标不作为归属；Home 文档和未启用分区的完整被动读取尚待接线，项目云端生命周期仍未因此启用。

让 Module、Host、Plugin 和 App 通过一致的输入输出协作。这里提供真实的公共类型、schema 和解析规则，而不是功能实现。

包名：`@molis-ai/molis-work-contracts`。面向插件作者与平台共用的公开合同包（公开入口见 [package.json](package.json) 的 `exports`，零工作区依赖）。


Home 插件的 `PluginDatabaseDeclaration` / `PluginDatabase` 从 `platform/plugin` 导出，`PluginStartContext.provider_id` 区分公共提供方与安装身份；`services.artifacts` 可缺省，Home 没有项目成果服务。`BoundActionClient.invoke` 支持仅限可信 Host 的控制参数，保留父子取消和 beforeEffect 授权链，页面来源通过 `page_context` 单独传递。详见 [作者合同](../../docs/platform/PLUGIN-DEVELOPMENT.md#the-plugin-install-table-per-partition-running-and-plugin-sqlite)。

`platform/app-host` 的 `HostPluginCaller.project_id` 为 `string | null`：项目执行器给真实项目，Home 执行器给 `null`，插件、安装、操作者与生命周期仍由 Host 绑定。消费方必须先拒绝不适用的 scope；Agent 项目入口拒绝 Home caller，不能从输入补项目。

`platform/plugin` 的 `PluginActionClient` 在 BoundActionClient 上提供 `invokeQuery`。`ActionCallContext.query_only` 是 Host 设置的收窄标记，绑定的新 caller 与父 control 取逻辑或，任何一方为 true 都保留；不能从业务输入建立授权。Kernel 按当前登记的 operation 和 permissions 检查实际派发，发现之后替换定义也不能绕过。

`ActionCallContext.stage_scene_metadata` 只由已认证 Host 的实际舞台读取入口给出，绑定该入口、安装世代、项目与声明的场景版本。它保存本人已接受的精确动作引用，只供该 owner 的实际绑定读取元数据，不授予执行或转授权限；Runtime 从插件的处理器、可用性与场景回调视图中删除它。仅匹配的舞台 `ActionSceneUsage` 可带 `function_title`，普通 usages 的字段不变。读取返回的是当次快照，等待中的撤权、替换和绑定变化会拒绝；返回后的变化由后续读取与真实执行重新校验。

同一 `platform/plugin` 子路径的 `PluginOwnerFilesReader/Writer/Client/Declaration` 表达可信 Home 主人的私有文件树。`services.ownerFiles` 可缺省；独立读取需当前动作读权限，`write(run)` 只接同步回调并在退出后撤销 writer。目录和顶层条目是插件自己 Manifest 的 `owner_files`（PG-102），初始化钩子和实例来自可信启动条目，不从业务参数取得。

`services/account` 表达 Host 私有中央账号适配器及安全 AccountView；DTO 从 Auth 固定 Schema 生成，中央身份与本地 actor 分离，操作映射与环境说明见 [中央账号服务](../../docs/horizontal/account.md)。

## 一次典型调用

调用方按领域子路径导入，例如 @molis-ai/molis-work-contracts/modules/artifacts 或 /platform/plugin。Plugin Manifest 的类型在此定义；解析（`parsePluginManifest`）和动作、Agent、方法的声明检查（`inspectActionDeclarations` 等，内核注册时也用）会运行代码，由 `@molis-ai/molis-work-plugin-sdk` 持有，SDK、内核、运行时和命令行共用同一份；具体命令执行交给对应 owner。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/modules/artifacts.ts](src/modules/artifacts.ts) | 成果的记录与引用契约 |
| [src/services/work-line.ts](src/services/work-line.ts) | 工作线的任务索引、事件归组和排序。浏览器从 `services/work-line` 导入这组纯计算，服务端从 `services/mainline` 使用同一实现。 |
| [src/platform/actions.ts](src/platform/actions.ts) | 动作协议的公共入口，调用方由这里导入 |
| [src/platform/action-client.ts](src/platform/action-client.ts) | 动作目录查询、客户端绑定与嵌套调用的授权复核 |
| [src/platform/plugin.ts](src/platform/plugin.ts) | Plugin 运行协议（启动上下文、定义、Runtime）；`platform/plugin` 子路径的入口 |
| [src/platform/plugin-manifest.ts](src/platform/plugin-manifest.ts) | Plugin Manifest 与各项声明 |
| [src/platform/plugin-host-services.ts](src/platform/plugin-host-services.ts) | 插件拿到的平台服务（`PluginHostServices`） |
| [src/platform/plugin-routes.ts](src/platform/plugin-routes.ts) | 插件路由的请求、回应与执行控制 |
| [src/platform/plugin-package.ts](src/platform/plugin-package.ts) | 插件包与包内文件：代码包 `PLUGIN_PACKAGE_FILES`、内容包 `CONTENT_PACKAGE_FILES`（无插件版本号、无运行期签名） |
| [src/platform/json.ts](src/platform/json.ts) | `JsonValue` 与 `JsonSchema`；`platform/json` 子路径的入口 |
| [src/platform/app-host.ts](src/platform/app-host.ts) | Host Client 与 capability 契约 |
| [src/platform/loopback.ts](src/platform/loopback.ts) | 本机地址的唯一一份（S-09）：判定（`isLoopbackHostname`、`isLoopbackHttpUrl`、`isLoopbackHttpOrigin`、`loopbackHost`、`isPersonalNetworkAddress`；公网 DNS 不答的本机与局域网名字 `isLocalOnlyHostname`，C-04 按名字先拒时唯一的一份后缀清单）与构造（`LOOPBACK_BIND_HOST`、`LOOPBACK_HOSTNAMES`、`DEFAULT_HOST_PORT`、`loopbackOrigin(port, { hostname?, scheme? })`）；无依赖、无副作用 |
| [src/platform/local-process.ts](src/platform/local-process.ts) | C-06 的环境变量名单（`launch`、`redirect` 两组，`startupCodeGroup`、`isStartupCodeVariable`）与本机程序继承的环境（`hostChildEnvironment`、`inheritableEnvironment`、`absoluteSearchPath`）；无依赖、无副作用，Host 与 Agent 宿主共用一份 |
| [package.json](package.json) | 完整公共 exports |

可对照现有调用方 [apps/local-host/src/local-host.ts](../../apps/local-host/src/local-host.ts) 阅读装配方式。

## 接入与边界

页面只需文件后缀时从 `@molis-ai/molis-work-contracts/services/material-formats` 读取 `documentExtensions`。图片选择器从 `@molis-ai/molis-work-contracts/services/conversation-attachments` 读取展示格式和大小限制。两者与服务端共用格式表和限制，页面无需初始化材料读取器。实际文件仍由服务端校验。

公共子路径以 [package.json](package.json) 的 `exports`为准。合同包无数据库或网络依赖，业务类型按领域子路径导出。

工作区依赖：无。其他运行依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-contracts typecheck
pnpm --filter @molis-ai/molis-work-contracts build
```

已有行为示例与回归：[plugin-authoring.test.ts](../../tests/plugin-authoring.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/plugin-authoring.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

总览读取与到期登记列表共用 `platform/refresh` 的 `PageRequest`、`Page<T>`。调用方传每页条数，末页返回 `next_cursor: null`。 列表停在中途必须说出来：`next_cursor` 接着读；主人省掉、哪一页也读不到的条数记在 `omitted`。对象正文 `ActionSubjectContext` 同样用 `truncated` 加可选 `omitted`（按码点）。

对象状态协议使用现 `molis.subject-reference.v1` 输入及独立 `molis.subject-state.v1` 输出，严格单条 `{subject_id}` 返回 `{subject,state}`。`deleted` 仅指当前已获授权主人确认无此记录，不是永久墓碑；状态协议不回正文、不授读取权限，也不证明历史安装代。正文协议原 strict shape 保持。

`memory.learning.enqueue/run/form` 是 plugin-only、concurrent、metered commands，只交换 Session/Run/task refs。permissions=[] 不授予通用记忆写权限：仍经过 issued caller、原 registration、当前 grant、受保护原件及冻结 Run 配方与当前策略。`assert_memory_sources_current` 只收紧来源，绑定客户端对旧、新同步 checker 求交；不进 JSON 或持久数据。

`AgentMemoryRecallFact.retrievals` 可选携带 SDK 已脱敏的 `attempts` 与 `cost`，按 App 的 snake_case 公开；尝试顺序、主算法失败/备用来源和原成本保持，不含正文或路径。未提供的用量保持缺省，物理读取的 `unknown` 与 `complete: false` 不转为零或成功。检索 `ready` 只表示备妥，实际派发仍由原 `contexts` 的 call/receipt 与状态证明；此合同不提供 fallback 配置或执行能力。

插件同步集合/快照合同从 `/platform/plugin` 导出；spaceId 级配置格式从 `/modules/sync-replication` 导出。校验不负责授权、持久化或传输，详见。

`/platform/settings` 提供设置条目、读写输入及共用返回的合同。动作输入只携带设置键和修改内容，主人和项目从可信上下文获得。写入动作携带 `request_id` 并在同一事务内回读生效值，同时返回被覆盖层的原值 `previous` 供一键撤销；可选 `expected_revision` 仅作为观察/三方合并基线，不以单人 CAS 阻断单机保存或丢弃已生成的付费 AI 成果；取消与撤权止写由 `beforeEffect()` 统一守卫（`C-09`）。按决定 88（裁定 28 D6）的封闭白名单评审规则，本机 `expected_revision` / `expected_version` 冲突拒写**仅允许**用于 `grant`（权限授予）、`acceptance`（本人验收决定，`S-acceptance-person-decides`）以及 `C-12` 多端云同步真并发冲突。接入见 [SDK 的设置说明](../plugin-sdk/README.md#设置)。

`/platform/blueprints` 提供场景包正文的 `Blueprint`、`BlueprintPart` 和 `BlueprintProposal`。正文的校验由 SDK 共用，场景身份由外层调用方给出。见 [SDK 的场景包正文说明](../plugin-sdk/README.md#场景包正文)。

`/modules/characters` 的 `characterRoleActions` 定义角色模板采用和同主人批读。新建交模板，复用交固定的个人版本或项目成员的两项观察值；来源只是记录。声明尚未绑定角色层次服务，项目和调用者由实际主人从可信上下文取得。

`/services/blueprints` 的 `blueprintActions` 定义草稿、预览、应用、回读、撤销、移除和另存，供场景服务登记。通用内容采用从 `/platform/blueprints` 取来源、选择、批读和撤销合同，正文 schema 由声明的主人给出。按操作和请求键回读的是原回执，当前状态独立返回。

同步声明解析与依赖展开实现在 plugin-sdk；空间策略解析实现在 sync-replication。这里不定义同步 Error 子类，失败统一使用各 owner 声明的 ActionError。

`SyncRoundSummary` 是现行格式 1 的只读轮次提示，包含策略、容量和每个所选 namespace 的普通变更 head；不是接收回执，不授予推进游标或确认上传的权力。Worker 与协调器同步更新，缺失或错误格式拒绝，不提供旧接口兜底。

`SpaceSyncProgress` 是本机对已选集合的只读汇总；`complete` 限于上次成功检查，不能代替服务端 head、接收回执或离线期间的远端事实。未选择集合的本机队列不混入，未配置不显示完成。

`ProjectReplicaDefinition.beforeClear` 在目标事务内、删除任何 owner 行之前校验刚读取的本机事实，替换与墓碑都须经过；不授予执行权限。`ProjectReplicaTable.journalColumns` 可把 UPDATE 日志限定在已声明的内容列，INSERT/DELETE 仍保留。owner 的 `restore` 只能消费同事务捕获一次的本机状态，不能从网络恢复运行绑定。

- 负责：Module、Service、Platform 的公开合同子路径：类型、schema 与负载解析规则（Manifest 的解析、动作、Agent、方法的声明检查、逐行文本比较、动作的两个绑定函数 `bindPluginActionRoute` 与 `bindOwnerPluginAction` 都在 plugin-sdk，不在这里；比较结果与行的类型 `TextDiff`、`TextDiffRow` 等留在这里）。动作输入的类型工具也在这里：`platform/action-input.ts`，经 `platform/actions` 转出，有 `InferActionInput`、`FlatUnion`、`bindActionHandler`、`inputSchemaFor`。
- 不负责：业务实现、数据库、网络客户端、App 或插件实现。
- 公开入口：`@molis-ai/molis-work-contracts`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入），各子路径见 `package.json` 的 `exports`。
- 依赖：不依赖任何工作区包，也不依赖 App、业务实现、数据库或网络客户端（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 2 节）；所有包都依赖它。
- 不变量：
  - `expected_*` 冲突拒写封闭白名单（决定 88 / 裁定 28 D6 / `P1-06`；规则只写在这里，代码里没有对应常量）：仅允许 **权限授予（`grant`）**、**受保护本人验收决定（`S-acceptance-person-decides`）** 与 **C-12 云端多端同步真并发冲突** 保留因过时 `expected_version` / `expected_revision` / `expected_content_hash` 拒写的语义；其余单机写动作不核对 `expected_*`：处理器不读就不声明，读了也只作合并基线（单人保存不因过时版本阻断，权限收窄/撤权与停止核销尤不得被过时版本挡回，取消/撤权止写统一由 `beforeEffect()` 守卫 `C-09`）。
  - 公开状态表在 `/platform/state-vocabulary`，消费者的状态类型从它派生。家族由 `/platform/ui` 提供。 回归见 [security-invariants-state-machine-declarations.test.ts](../../tests/security-invariants-state-machine-declarations.test.ts)。
  - `PluginConsentRecord` 只有常开以外的三种声明同意（默认连线、默认输入组、本机目录）；插件包按空间安装与运行，没有跨空间的项目同意。
  - 不依赖任何其他工作区包；按显式子路径导出，不做根 barrel。
  - 结果合同读写都只认现行取值：开发前阶段直接改 v1 基线与所有消费者，不做旧数据迁移，schema 里不留历史取值。
  - 动作的 `effect` 必填，五类之一（`EFFECT_CLASSES`）；不按 id 推断。「不能撤回」只看 `isIrreversible(effect)`（`external_send` 或 `destructive`）；`external` 是另一个字段。
  - 错误只有一个模型：`ActionError`（`src/platform/action-errors.ts`）带码、消息和可选的 kind 与 details。码是 `<主人>.<原因>`，平台自己的码在 `ACTION_ERROR_KINDS` 一码一行（只给 kind，不带 HTTP 数字；状态由插件 SDK 的 `actionHttpStatus` 按 kind 给），主人的码用 `defineErrorCodes` 声明；新增一个平台码要同时加一行，`tests/action-error-model.test.ts` 查着。公开出口：`ACTION_ERROR_CODE`、`ACTION_ERROR_KINDS`、`ACTION_ERROR_KIND_NAMES`、`ActionErrorKind`、`ActionErrorOptions`、`defineErrorCodes`（返回类型 `ErrorCodeRaisers`）、`isActionErrorKind`、`platformErrorKind`；后两个函数是给插件 SDK 读 kind 用的，插件作者通常只用 `defineErrorCodes` 与 SDK 的 `actionHttpStatus` 一类。
  - `ActionAvailability` 的拒绝分支可带 `kind`；Kernel 的动作与 typed 派发、SDK owner 绑定保留主人的分类，未给 kind 的取现行共同规则。此字段不改变动作 schema 或版本。
  - 改合同同时更新生产方、消费方、Skill 与手册，不留只有一边认识的字段。
  - 动作输入的类型工具只有类型和两个小函数，不加第三方依赖：外部作者只装 contracts 和 plugin-sdk。
  - 公开合同的动作（`services/*`、`modules/*` 和共享帮手）留手写接口，schema 外面包 `inputSchemaFor<I>()`：调用方在用这些接口的名字，两份事实由编译器钉住。包内部的动作从 schema 推，写法见[插件作者指南](../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input)。接口是判别联合、schema 是一个平铺对象的，写 `inputSchemaFor<FlatUnion<I>>()`：编译器核对键和类型，哪些字段能一起出现由 schema 的 `oneOf` 或处理器查。`inputSchemaFor` 没有关掉的参数，过不了就改接口或 schema。
  - 没有包的只有四处，接口和 schema 走样时编译器不报，靠现有用例：`platform/artifact-pins` 的比较与继续、`platform/file-sources` 的预览（`ArtifactVersionRecord` 是平台自己产出的记录，含递归的 JSON，schema 只写到 `object`），以及 `platform/work-executors` 的 `run.control`（答案条目的形状归 Agent Host，执行方按它问的题核对）。
  - 合同自己的 schema 用 `platform/object-schema.ts` 的 `objectSchema` 保留字面量，它不进公开子路径。插件要从它读类型的 schema 常量（如 `MATERIAL_REF_SCHEMA`、`COMPOSER_PICK_INPUT_SCHEMA`）保留字面量；只给接口核对用的可以标成 `ActionSchema`，字面量不进 `.d.ts`。
  - 导出的 schema 常量和帮手的类型是公开 API，加 `as const` 或改 `const` 泛型都要在 PR 里写对调用方的影响（API 快照已随 `113-2` 退役）。
  - Projects 的 `renameProject` 第四参 `expectedDisplayName` 是编辑方观察到的原始名称（可选，仅作观测基线；单人本机保存不因过期而拒绝）；Host HTTP、Workbench 表单和进程内调用同步传入。
  - 项目目录的动作（`projectDirectoryActions`）和最近资料的动作（`materialRecentActions`）由宿主在打开的项目里登记。`ProjectDirectories.source_links` 只有 id 没有路径；目录的 `state` 是 `ok`、`missing`、`not_created`；撤权按调用方的授权算，不是目录的状态；`projects.directory_revoked` 回答冻结轮次用到已经移除的目录。`MaterialOrigin` 的 `unmapped` 只用于 `source: "directory"`，这时不带 `directory`。规则见 [公共来源与呈现合同](../../specs/shared-sources-and-surfaces/spec.md)。
  - `services/skills` 的 Skill 目录四个动作（`skillCatalogActions`，提供方 `system.skills`）与导入两个动作（`skillImportActions`，由 `plugin-install` 提供方登记，导入就是安装）已由宿主登记（第 08 批 #1984）。范围、操作者、调用方的安装从调用上下文来，输入 schema 都不收；`skills.body.read` 接收调用方选定的非空 `SkillSelection` 列表，逐项回答正文或 `SkillReadRefusal`，不换成别的技能；目录项不带正文。规则见 [技能包合同稿](../../specs/skill-packs/contract-design.md) 第 6～8 节。
  - 能力包：上报协议在 `platform/kit-report`（两个合同类型、`defineKitReportAction`、条目类型与封闭 schema、`KIT_TOOL_ORIGINS`），它单独一个子路径、不经 `platform/actions` 转出，因为它用技能目录的条目，而 `services/skills` 引 `platform/actions`；汇总的 `kit.catalog.list`（`services/kit`，提供方 `system.kit`）由宿主登记，返回当前调用者可见的能力包。包不存、不登记，状态从内容读出；条目 schema 没有放正文、凭据、端点或路径的字段。点名名单是宿主写的调用上下文字段（`ActionCallContext.named_skills` 绑定安装与动作，`skill_round` 只在宿主对 `system.skills` 的调用上），动作输入里的 `SkillSelection`（如工作执行方 `run.start` 的 `skills`）不算点名；`SkillRef` 和 `SKILL_REF_SCHEMA` 仅标识插件 UUID 与技能 ID。目录给出的 `SkillSelection` 只多一个安装 ID（技能只留最新一版，决定 70），读技能和委派沿用这份选择，依 `SKILL_SELECTION_SCHEMA` 核对。改动后跑 `node scripts/run-tests.mjs tests/capability-pack-contract.test.ts`。规则见 [能力包合同稿](../../specs/capability-pack/contract-design.md) 第 2、4 节。
  - 智能呈现的声明在 `platform/presentation`（Manifest 的 `presentation` 字段引用它），组合服务的合同在 `services/surface-composition`（C-2、C-3）。`surfaces.compose`、`surfaces.correct` 和列出操作面候选的 `surfaces.candidates` 由 `system.surfaces` 登记；SDK 的 `parsePluginManifest` 用 `validatePresentationDeclaration` 查 `presentation`。values 与概况动作的 schema 只用 `JsonSchema` 有的写法，字段组合（`stale` 必有 `read_at`、概况的 `start` 是声明的子集）由 SDK `/presentation` 的共用校验查。描述里给人看的字是 `OwnedTextRef`；`excluded` 的件数和插件 id 只给 user 受众，这是服务的规矩，schema 两种都收。挂载位不另起声明：`UiSlotDescriptor`（`platform/ui`）上可选的 `accepts_forms`、`max`、`refuse_kinds` 说平台按形态往这个 slot 放别人的什么，没有 `accepts_forms` 的 slot 平台什么都不放；组合服务的位置叫 `plugin-slot`，带 `plugin_id` 和 `slot_id`。平台的关系类型只有 `modules/context-ledger` 的 `CONTEXT_RELATION_TYPES`，placement 的两种边从它取名。状态环的取值（`STATE_RING_FAMILIES`）在 `platform/ui-state-rings.ts`，经 `platform/ui` 转出，画法留在 SDK 的 `/ui`。规则见 [公共来源与呈现合同](../../specs/shared-sources-and-surfaces/spec.md) 第 5～7 节。

  - 仅插件组的 `plugin_card` 可带本轮概况、说明的 `OwnedTextRef`，以及绑定确切安装的开始、打开和启用入口。开始分为直接动作和打开同 Manifest 视图的表单，项目成员恢复保留原观察的 `expected_revision`。实际路由和权限由宿主在点击时复核。首页块排法（含 `custom_page` 块与 `row_overrides`）收口于 `home_layouts`。
  - 插件的合同（动作、记录、错误码）归插件自己：写在插件包的 `src/contract.ts`、由包的 `./contract` 子路径公开（Shelf 在 `modules/shelf` 的 `./contract`），不放进 contracts，contracts 也不留转发；`tests/plugin-contract-ownership.test.ts` 钉住。`./modules/*` 里留下的是平台的事实（成果库、项目、Characters、情境、系统能力 `functions`、模型提供方、工作区服务等）。跨插件的使用方不 import 提供方的合同，在 Manifest 里按动作 id 消费，源码里自备只写发问所需（id、版本、权限、输入形状）的视图经 `services.actions.invoke` 调，执行时宿主按提供方的定义校验输入、输出与权限。
  - `ActionCallContext.assert_authority_current` 只来自可信宿主和原 dispatcher，必须同步；可选目标与必要权限由当前消费场景/启用声明给出。`bindActionClient` 的 control 尾检只保留真实父调用自己的来源/权限/生命周期，子动作的目标和消费权限仍由绑定 caller 核对；同 caller 的 `retainActionAuthority` 保留来源和目标。`PluginExecutionControl` 不抹除父尾检。无目标尾检仍核原配置权限，不能授予目标权限或复活已结束的调用，不从业务 input、MCP `_meta` 或 run state 读取。
  - 文字引用（`platform/ui-text.ts`，经 `platform/ui` 转出）分两个形状：声明位置的 `TextRef` 没有 `owner`，写了就被 `TEXT_REF_SCHEMA` 拒绝；`OwnedTextRef` 是平台从可信目录绑好主人之后的。`OWNED_TEXT_REF_SCHEMA` 由前者加 `owner` 得来，不复制属性。`JsonSchema` 写不出联合，字段组合不归 schema 管。改动后跑 `node scripts/run-tests.mjs tests/ui-text-ref-contract.test.ts`。
  - 外观与语言文件的类型（`platform/ui-files.ts`）和展示快照（`platform/ui-environment.ts`）只有类型和现行格式常量；解析和每一条拒绝在插件 SDK 的 `/ui`。每种文件的版本数字只写在 `UI_FORMAT_VERSIONS`，接口的 `format_version` 从它取；快照只有身份和问题，不带令牌值和译文。文字工具（`t`、`say`、`format`）的类型在 `ui-text.ts`，实现同样在 SDK。改动后跑 `node scripts/run-tests.mjs tests/ui-text-files-contract.test.ts`。
  - 统一输入的来源（`platform/composer.ts`，第 10 批 K0）：`composer_source` 动作的输入输出 schema 由平台定死，声明者照抄，SDK 逐字比对；挂载页给的实例选项只是类型，在插件 SDK 的 `/page-globals`。改动后跑 `node scripts/run-tests.mjs tests/security-invariants-composer.test.ts`（`S-composer-source-call`）。
- 改了公开导出或动作的形状、声明：PR 里写对调用方的影响，仓库内调用方同 PR 改完（公开 API 快照与 `pnpm api:update` 已随 `113-2` 退役）（见 [CONTRACT-CHANGES](../../docs/system/CONTRACT-CHANGES.md)）。
- 改动后必跑：`node scripts/run-tests.mjs tests/security-invariants-state-machine-declarations.test.ts tests/action-input-types.test.ts tests/action-schema-compiler.test.ts tests/action-plugin-audience.test.ts tests/plugin-manifest.test.ts tests/plugin-declaration-rules.test.ts tests/action-read-history.test.ts tests/runtime-provider-identity.test.ts tests/plugin-capability-availability.test.ts tests/action-error-model.test.ts tests/plugin-model-service.test.ts tests/action-availability-kind.test.ts tests/action-project-materials.test.ts tests/skill-catalog-actions.test.ts tests/presentation-surface-contracts.test.ts`
- 授权尾检与消费者改动另跑：`node scripts/run-tests.mjs tests/mcp-effect-authority.test.ts tests/mcp-scene-effect-authority.test.ts tests/action-authority-tail.test.ts tests/plugin-owner-effect-fence.test.ts tests/action-before-effect.test.ts tests/functions-scene-configuration.test.ts tests/functions-effect-boundaries.test.ts`。
- 相关手册：[docs/platform/CONTRACTS-AND-OPERATIONS.md](../../docs/platform/CONTRACTS-AND-OPERATIONS.md)、[specs/action-architecture/spec.md](../../specs/action-architecture/spec.md)、[docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/system/PACKAGE-BOUNDARIES.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

`SyncReplicaAdapter.locate(key)` 是 owner 声明的本机导航，可用于冲突与恢复内容定位；不能返回来自远端载荷的授权或设备路径，前端只接受同源导航。缺少端口表示没有可用位置，不授权平台猜测业务键。
`retainBackgroundAuthority(additionalPermissions?)` 只增加已有权限的持续检查，不改变动作引用或扩大授权。传入数组被复制，额外权限必须属于原调用者；未提供独立可信入口授权时仍受原取消边界。绑定客户端分别保留父动作与子动作权限，不能彼此替代。回归见 `tests/action-background-authority.test.ts`。

`PluginModelClient` 的 `images` 只收字节与可选名称，在首次等待前复制；`execution` 保留同次真实推理回执，注入文字替身不伪造。成功结果与可记账失败的 `validateResult()` 必须在原 `beforeEffect()` 之后、同步提交之前调用；它绑定原动作及模型配置，不能跨动作持有。`choices()` 只返回现行模型名称和能力，不给地址或凭据。


Agent 子任务列表 `agent.subagents.list.v1` 保留 raw `task` 供查看，`continuation_task` 单独报告 `{status:"available",text}` 或 `{status:"unavailable"}`；复用模型材料不得从 raw 字段兜底。输出合同与调用方同步维护。`AgentStartExecution.beforeDispatch` 的可选返回值只承载原调用的一次同步收紧闭包，不是插件 DTO 或新的授权来源。

会话生命周期新增三个独立 plugin-only Action：`agent.session.lifecycle.read.v1`、`agent.session.archive.v1`、`agent.session.unarchive.v1`，均只接严格 `[AgentSessionRef]`，只回 `{ session, state: "active" | "archived" }`。owner 留在 Host 鉴权，不从 JSON 接收。原 session/status DTO 和执行 recovery 合同不变。


## 选中资料的派发边界

Host-only `subject_state_capture` / `provideSubjectState` 只交接原注册授权和当前 owner 的同步只读函数；`coding.subject.state` 的 JSON 输入输出不变。`disposeDispatch` 只在进程内交给实际 Run，不写入请求、冻结记录或历史。

## Shared collection reads

Use `PageRequest` and `Page<T>` from `platform/refresh` for candidate and preview collections. The final page has a null cursor. Resume progress also reports collection-wide totals. A complete object context carries its entire content by default. A request with an offset or page size selects a Unicode character range and retains the same object revision. A workspace file read may supply `max_bytes` for that caller’s single read. The side reader uses this to switch to a signed file window.

Workflow content stations follow the same page contract. Providers that list existing items receive the page request and the caller’s authority.

The caller of `knowledge.locate` can set `max_data_chars` for this request. The default includes every authorized outline. The response counts sections omitted under an explicit budget.
