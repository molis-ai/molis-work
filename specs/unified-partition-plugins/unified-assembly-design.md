# 第 109 批第 3 项：全插件合流唯一每分区装配与旧双轨清零，设计稿

状态：已实施，随第 109 批 PR [#2371](https://github.com/molis-ai/molis-work/pull/2371) 合入（与 109-2 同一 PR，用户 2026-11-28 定）。本稿只写宿主与运行时一侧（109-3 的 ①③④ 与 109-1 留下的尾巴 ①②④）；沙箱包开放 `databases.partition`、SDK `dualInstance` 路由、`plugin-cli --scope home`、`examples/` 与 `skills/molis-plugin-dev` 旧写法（109-3 的 ②）由并行分支做，Workspace Git 搬家（109-2）由另一路做，本稿不碰那些文件。实施进度与没做完的写在第 7 节。

依据：[统一工作分区](spec.md) §4.2、§5、§8、§9、§12 B3、UPP-05/21/22/23/29；[批次文件](../post-anticorruption-roadmap/reference/batches/109.md) `109-3` 行与「留给 109-3 的尾巴」；[第 107 批](../post-anticorruption-roadmap/reference/batches/107.md)「主会话定」的偏差移交；[决定 67](../post-anticorruption-roadmap/reference/decisions.md#decision-67)、[决定 69](../post-anticorruption-roadmap/reference/decisions.md#decision-69)。行号是基线上的，实施时再核。

## 1. 现状

| 部件 | 在哪 | 做什么 |
| --- | --- | --- |
| 新装配 | `apps/local-host/src/partition-plugin-assembly.ts:111-260`（`PartitionPluginAssembly`）、`partition-plugin-host.ts:172-512`（`PartitionPluginHost`） | 按（插件, 分区）起停实例；只装 `databases.partition` 的 7 个插件（`assembledPerPartition`，`partition-plugin-assembly.ts:22`）。安装事实读 Home 表，运行态留在实例内存（`plugin-platform.ts:442-491` `partitionInstanceInstallRecords`） |
| 旧项目装配 | `project-plugins.ts:233-350`（`startPlatform`） | 每个打开的项目一份共用 `PluginPlatform`，装其余 13 个内置插件（主库 6 个、Git、Diff、Text-free 的其余）与夹具；安装记录在**项目库**的 `plugin_runtime_installs` / `plugin_runtime_release_artifacts`（`project-database-schema.ts:19-20,62-63`） |
| 已装签名包（项目） | `installed-plugin-host.ts:~110-280` | 每个项目再起一份，安装记录在项目库 |
| Home 装配 | `home-plugins.ts:59-399`（`HomePluginHost`）、`home-installed-plugins.ts:70-217`（`HomeInstalledPlugins`）、`home-plugin-executor.ts` | Home 一份平台：跑托管平台部件 Shelf（`host-surface-list.ts:12-20` 的 `HOSTED_SURFACES`）、Home 夹具与 Home 签名包 |
| Home 包进项目 | `home-plugins.ts:114-117` `outsideBuild()` → `home-registration.ts` `homePluginsOutsideBuild` → `project-action-availability.ts:65-96`（`projectReachablePlugins` 并入、`pluginReachable` 的 `personal`、`reachEntry` 合成 `{ personal: true }`）；`project-catalog.ts:171` 的 `isPersonal` | Home 包默认在每个项目可达，项目只能「隐藏」 |
| 隐藏 | `modules/projects/src/repository.ts:109`（`project_plugin_exclusions`）、`project-records-repository.ts:75-104`、`project-service.ts:107-247`、合同 `packages/contracts/src/modules/projects.ts` 的 `isPersonal?` 与 `ProjectPluginMembership.hidden`、外壳 `apps/workbench/src/plugin-directory.ts:91` `isPersonalPlugin`、`plugin-catalog.ts:204` `group: "personal"` | 个人插件的「隐藏」骨架；108 后已无内置插件带 `personal: true` |
| 双实例 | `plugin-scope-entries.ts`（两半配对）、`plugin-entry-identity.ts`、`plugin-platform.ts:197-240`（`isDualSandbox*`、`dualHomeRunning`、`effectiveGrants`）、`installed-plugin-sandbox-definition.ts`、`plugin-install-service.ts:427`（`assertScopeKept` 三态）、`home-package-admission.ts`、`scripts/gates/dual-instance.mjs`、合同 `plugin-manifest.ts` 的 `runtime.dual_instance`、S-48 | 109-1 后构建里已无双实例插件；只剩机制、夹具与第三方包路径 |
| 跨项目读 | `project-reach.ts`、`plugin-project-reach-consent.ts`、合同 `actions.ts` 的 `project_reach`、`plugin-trust.ts`、`presentation.ts`、权限 `projects:reach`、S-74 | 108 后无内置插件声明；Todo 等已改分区作用域 |
| 旧库钩子 | `plugin-project-rows.ts`（`project_rows`）、`plugin-artifact-root.ts` / `plugin-home-database-client.ts` / `artifact-row-library-declarations.ts`（`artifact_join`）、合同 `plugin-database.ts` | 107 后六个独立库插件已退出；只剩 Home 库声明的机制与夹具 |
| 读项目表的平台路 | Inbox 注意力、数据导出、工作素材（107「偏差」） | 仍直接读项目库里插件的表，不认 Home 安装表与分区实例 |

## 2. 目标

1. **一张安装表。** 内置插件与签名包的安装、升级、发布者固定、同意都只在 Home 的 `plugin-runtime.db`（`home-plugin-store.ts`）。项目库建库语句删 `PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL` 与 `PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL`（Clean v1，就地改基线，不升版本，不写迁移，决定 69）。任何分区的读取方经 `pluginInstallRecords(partitionDb)` 都读 Home 行，正在这个分区运行的实例覆盖自己的运行态（现有 `partitionInstanceInstallRecords` 的拆法推广到所有实例）。
2. **一套装配。** `PartitionPluginHost` 是唯一的插件装配：
   - **分区独立库插件**（`databases.partition`）照旧每个（插件, 分区）一份实例。
   - **分区主库插件**（`databases.project`：Goals、Coding、Feed、Inbox、Risk、Schedule）与**无库插件**（Git、Diff）在每个分区合成**一个分区主库实例**，由装配按「分区主库组」这个固定单元起停：组内共用一份 `PluginPlatform`、一条分区主库连接，因此同连接原子事务（C7：`scheduler.join`、`artifacts.join`、`attention.join`、`notifications.deliver`）、事件总线、端口连线与默认连线（`bindDeclaredDefaults`）原样保留。组内成员由 `partition_plugins` 决定，改成员走组实例的启用刷新，不重起整组。
   - **已装签名沙箱包**：带 `databases.partition` 的按（包, 分区）实例；其余进分区主库组（与内置插件同一条路，PEQ 同等待遇）。安装界面按 Manifest 分流（并行分支开放 `databases.partition` 后生效）。
   - 实例只在分区打开、到期登记、推送或同步写入时起，闲置按 `PARTITION_PLUGIN_IDLE_MS` 停；进程数随打开的分区数。
   - `project-plugins.ts` 的 `startPlatform` 与 `installed-plugin-host.ts` 的项目一份装配删除；`ensureProjectPlugins` 只是「打开分区」的门面，返回分区实例的视图。
3. **托管平台部件留在 Home。** Shelf 是 `system.shelf` 平台部件，不是插件（决定 66）。`HomePluginHost` 改为只跑 `HOSTED_SURFACES` 的托管宿主：删 Home 夹具、Home 签名包（`HomeInstalledPlugins`）、`outsideBuild()`、`projectReach`、双实例与项目清理挂钩。普通插件 `runtime.scope: "home"` 归零；`HostSurfaceRegistration.runtime` 是唯一保留的 Home 运行入口。
4. **密钥与提示词作用域按安装登记一次（4.2⑥）。** 插件密钥按 `install_id` 存在 Home 层，提示词按安装登记一次，不再按 `HOME_INSTALL_SCOPE` 或项目 id 分；S-80、S-84、S-87、S-91 同步改表与拒绝测试。并行分支负责沙箱一侧；本稿负责宿主一侧的作用域键。
5. **平台读取改走 Home 安装表与分区实例。** Inbox 注意力、数据导出、工作素材读取从「项目库里的表」改为「Home 安装表里该分区启用的安装 + 该分区的实例或分区库」，兑现 107 移交。
6. **`enable_with` 通吃签名包。** `enabledWith` 现在只认内置登记（`plugin-registry.ts:216-226`）；改为对 Home 安装表里的签名包同样展开，经 `partitions.plugins.set@1` 同一条启用路径。
7. **决定 67 护栏。** 内置插件声明的 `methods`（技能）与 `roles`（角色）只对调用分区里已启用的插件列出与生效（技能目录、角色列表、Agent 定义读取、子代理授权都按 `partition_plugins` 过滤）；`personal_prompt_overrides` 只在个人 `home-store` 同步域里读写（`agent-definitions/prompt-overrides-replica.ts`）。

## 3. 删除

- 项目库：`plugin_runtime_installs`、`plugin_runtime_release_artifacts`（`project-database-schema.ts`）；`plugin-install-records.ts` 的「项目行 / Home 行」双读与 `notePartitionInstalls`。
- 装配：`startPlatform`、`projectPluginEntries`、`projectScopeEntries`（`plugin-scope-entries.ts` 整个文件）、`installed-plugin-host.ts` 的项目装配、`HomeInstalledPlugins`（`home-installed-plugins.ts`）、`home-package-admission.ts`、`plugin-install-service.ts` 的 `assertScopeKept`。
- 双实例：合同 `runtime.dual_instance`、`PluginPlatformEntry.dual_instance`、`plugin-platform.ts` 的 `dualInstance` / `dualHomeRunning` / `effectiveGrants` 双实例分支、`plugin-entry-identity.ts` 的双实例记号、`scripts/gates/dual-instance.mjs` 与其测试，S-48 退役。
- 个人骨架：`homePluginsOutsideBuild` / `bindHomeRegistration`、`reachEntry({ personal: true })`、`pluginReachable` 的 `personal` 分支、合同 `ProjectPluginRegistry.isPersonal?` 与 `ProjectPluginMembership.hidden`、`listHiddenPlugins`、`catalog.db` 的 `project_plugin_exclusions`（就地改基线）、外壳 `isPersonalPlugin`、`ClientDirectoryEntry.personal`、`group: "personal"`。
- 旧库钩子：`databases.home.project_rows`（`plugin-project-rows.ts`、`project-rows-declarations.ts` 的宿主侧）、跨库 `artifact_join`（`plugin-artifact-root.ts`、`artifact-row-library-declarations.ts`、`plugin-home-database-client.ts` 的连接分支），`tooling/gates/table-owners.json` 对应行。
- 跨项目读：合同 `project_reach`、权限 `projects:reach`、`project-reach.ts`、`plugin-project-reach-consent.ts`、同意账本条目、S-74 退役；S-98 改写为「证据正文引用只由平台（`horizontal/evidence`）记账与回收」。
- 被删机制自己的测试一并删除（列在实施记录），不放宽留下来的断言。

## 4. 不变量与门禁

- **S-48** 退役（无双实例）；**S-74** 退役（无跨项目读）；**S-98** 改写（第 3 节）；**S-80/84/87/91** 按 4.2⑥ 改为按安装；**S-partition-isolation** 加「分区主库组实例只拿本分区主库连接」。
- **G2 零双轨 / 零特权**（`scripts/gates/zero-dual-track.mjs`，接 `pnpm health:check`）：在平台与插件源码、合同里数被删的标识（`dual_instance`、`dualInstance`、`isPersonal`、`isPersonalPlugin`、`listHiddenPlugins`、`project_plugin_exclusions`、`project_rows`、`artifact_join`、`project_reach`、`projects:reach`、`outsideBuild`、`homePluginsOutsideBuild`、`HomeInstalledPlugins`、`assertScopeKept`、`plugin-scope-entries`、`home-package-admission`，以及插件 Manifest 的 `runtime: { scope: "home" }`）。**绝对零**：一处就红，不看 merge-base；尚未清完的项按文件只许减少，清完即转入绝对名单（同一个文件里一张表）。
- **G3 零插件业务表 `project_id`**：现有 `partitionProjectIdSql`（第 108 批）109-1 后为 0，本批给它加 `absolute`，转为绝对零；`validateSyncSections` 拒绝「表里有 `project_id` 列而声明没覆盖」（109-1 尾巴 ④），在运行时也挡住。
- 门禁只变严（AGENTS「门禁只许变严」）：G2/G3 是批准的批次范围，不调大任何既有基线。

## 5. 顺序

1. 109-1 尾巴：`validateSyncSections` 加拒绝；删插件存储层不用的 `_projectId` 参数，Goals 记 `project_id` 统一为一种写法。
2. 删跨项目读（`project_reach`、`projects:reach`、S-74）。
3. 删双实例机制（S-48、`dual-instance.mjs`）与 `plugin-scope-entries.ts`、`assertScopeKept`、`home-package-admission.ts`。
4. 删 `project_rows`、`artifact_join`。
5. 删个人骨架与隐藏（`outsideBuild` 链、`isPersonal`、`hidden`、`project_plugin_exclusions`）。
6. 一张安装表：项目平台改读 Home 安装表，删项目库两张表。
7. 一套装配：分区主库组实例进 `PartitionPluginHost`，删 `startPlatform`、项目一份的签名包装配；`HomePluginHost` 收成托管部件宿主；Inbox / 导出 / 素材改读。
8. `enable_with` 通吃签名包；决定 67 护栏。
9. G2、G3 门禁；三个跳过的用例；快照、文档、不变量。

## 6. 用户拍板（2026-11-28）

用户在本批会话里按推荐项定下以下四条：

1. **起停单位是组实例。** 以（分区主库组, 分区）起停，组内成员仍由 `partition_plugins` 逐个启用、移除；保留 C7 同连接事务、事件总线与默认端口连线。逐插件实例等事件与连线做成跨实例的分区级服务后再议。
2. **无库的 Git、Diff 进分区主库组**，保留 `git-changeset` 端口连线。
3. **删 `outsideBuild` 后的旧测试**：改用分区夹具；只删验证被删机制本身的用例。
4. **WBR-23：从项目里移除分区插件时保留 Home 安装行，状态记为已移除**（与 UPP-03、S-82 一致：数据保留，加回恢复），「加回」卡片从这一行构造，内置与第三方同样适用。

以下为原稿列出的待确认说明（保留供对照）：

1. **分区主库组是一个实例，不是每插件一个。** 规格 §4.2 写「按（插件, 分区）启动实例」，同时 109 批次行要求保留 C7 同连接事务与默认端口连线。今天的事件总线、端口图与默认连线都在一份 `PluginPlatform` 内（`plugin-platform.ts:322-335`），拆成每插件一份会断掉主库插件之间的事件与连线。本稿按「组实例」做：起停单位是（分区主库组, 分区），组里的成员仍由 `partition_plugins` 逐个启用、移除。若要逐插件实例，需要先把事件与连线做成跨实例的分区级服务，另开一项。
2. **无库的 Git / Diff 进分区主库组。** 它们没有库，但 Diff 通过端口收 Git 的数据（`git-changeset`），放进组里才保留连线。
3. **Home 夹具不再有项目可达路径。** 删 `outsideBuild` 后，测试里以 Home 夹具在项目里被调用的用例改用分区夹具或删除（只删验证被删机制的用例）。

## 7. 实施记录

本工作树（`batch-109-assembly`）做到的：

- 第 3 步的双实例部分：删 `dual_instance` 合同、Runtime 的部分兑现、宿主的两半分流与 `dual-instance.mjs`，S-48 退役；`plugin-scope-entries.ts` 收成只核夹具范围与 `host` 信任（`assertFixtureScopes`、`projectScopeEntries`），文件本身与 `assertScopeKept`、`home-package-admission.ts` 仍在，计入 G2 待清名单。项目页里构建外插件（宿主夹具）的舞台与读取改由本分区实例提供（`partitionStageEntries`、`stageEntryFor`）。
- 第 9 步：G2（`scripts/gates/zero-dual-track.mjs`，已删名字绝对零、待清名字按文件只许减少，今天 177 处）与 G3（`partitionProjectIdSql` 转绝对零）；SCS-16 与 W2-18 跳过用例随 Home 运行时删除；WBR-23 仍跳过：把分区插件移出它唯一的项目后，Home 安装表里那一行随之删去，首页目录读不到可给加回卡片的安装记录，要等第 6、7 步的安装表合一（待用户确认：没有安装行时是否按内置 Manifest 给出加回卡片）。
- 未做：第 2、4、5、6、7 步与第 8 步（`project_reach`、`project_rows`/`artifact_join`、个人骨架与隐藏、安装表合一与统一装配、`enable_with` 签名包、决定 67 的方法与角色过滤）。`personal_prompt_overrides` 今天已只在个人 home-store 同步域（`personal-config-sync.ts` 的 `homeConfig`）里读写，无需改动。

本工作树（`batch-109-deletions`，与统一装配无关的删除）做到的：

- 第 2 步的跨项目读协议：合同 `project_reach`、`readable_project_ids`、权限 `projects:reach`、`homeProjectReach` 与 SDK 两条检查删除，S-74 退役（`tests/security-invariants-project-reach.test.ts` 删除，与跨项目读无关的 T405-FULL-08 移入 `tests/system-search.test.ts`）。Home 包按项目的读写同意（同意账本 `project_reach` 条目、`plugin-project-reach-consent.ts`、`plugins.project_reach.*@1`、S-107）挂在 `HomeInstalledPlugins` 的项目调用上，留给第 7 步随 Home 运行时一并删，G2 的 `project_reach` 仍在待清名单。
- 第 4 步：`databases.home.project_rows`、跨库 `artifact_join`、`plugin-project-rows.ts` 与 Home 库成果固定分支删除，S-86 退役（`tests/project-rows-deletion.test.ts` 删除，两条分区库删除用例移入 `tests/partition-library-deletion.test.ts`）。G2 把 `project_rows`、`artifact_join`、`projects:reach` 移进绝对名单。
- 第 8 步的决定 67 护栏：`scope-installations.ts` 按调用分区的启用集合（`projectPluginReach`）滤掉未启用的目录插件安装，技能目录、AI 工具箱报告与角色绑定读同一份清单；证明 `tests/skill-catalog-runtime.test.ts`「decision-67 …」。不带分区的 Home 调用不滤。
- 第 1 步的 `_projectId` 已在 `2eb8e81f1a` 做完，剩下的两处是丢弃字段的解构与接口规定的回调参数。
- 第 5 步（个人骨架与隐藏）未动：`reachEntry({ personal: true })`、`isPersonal?`、`hidden`/`listHiddenPlugins`、`project_plugin_exclusions` 都是 `outsideBuild` → `projectReachablePlugins` 链的一部分；`isPersonalPlugin`/`group: "personal"` 给 Home 包与构建外 Home 插件分组；`home-package-admission.ts` 与 `assertScopeKept` 守 Home 包与项目包的范围；`plugin-scope-entries.ts` 是项目装配本身。都随第 6、7 步删。

本工作树（`batch-109-unified`，统一装配）做到的：

- 第 6 步（装配）：`PartitionPluginAssembly` 增加组单位 `PARTITION_MAIN_GROUP`，每个（分区主库组，分区）一个组实例；成员按 `partition_plugins` 逐个启停，同一连接事务、事件总线与默认端口接线照旧（§6 ①）；无库的 Git 与 Diff 入组，保留 `git-changeset` 端口（§6 ②）。`startPlatform` 删除，`ensureProjectPlugins` 只经 `openPartitionPlugins`；无 Home 的独立平台走 `openHomelessPartition`。
- 第 7 步（安装表合一）：项目库的 `PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL`、`PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL` 删除；分区实例的安装记录持久部分写 Home 唯一安装表（`<home>/plugin-runtime/plugin-runtime.db`），运行态留在实例内存（`partitionInstanceInstallRecords`）；Inbox 关注、数据导出、工作资料与声明类型改读 `pluginInstallRecords`。
- 第 5 步（个人骨架与隐藏）：`reachEntry({personal})`、contracts `isPersonal?`、`hidden`/`listHiddenPlugins`、`project_plugin_exclusions`、`isPersonalPlugin`/`group: "personal"`、工作台个人分组与个人标记删除；可达只看成员表（`projectReachablePlugins`）。
- 第 2 步余下：`HomePluginHost` 只跑平台自带入口（创作台、置物架）；`HomeInstalledPlugins`、Home 夹具（`pluginFixtures.home`）、`outsideBuild`/`home-registration.ts`、`home-package-admission.ts`、`plugin-scope-entries.ts`、`assertScopeKept`、S-107 与同意账本 `project_reach`（含 `approved_capability_ids` 列、`plugins.project_reach.*` 动作、沙箱 `projectReach` 主体）删除。G2 待清名单清零，全部移入绝对名单。
- 删除的测试（主题是已删机制）：`home-installed-plugins`、`home-package-project-reach`（含 e2e 与夹具）、`security-invariants-hidden-personal-plugin`、`security-invariants-sandbox-home-instance`、`security-invariants-sandbox-home-signed-model`、`sandbox-integration-home`，以及 `plugin-trust-rules` 的两条项目同意用例、`health-gates-source-counts` 的 G2 待清变异用例。
- 未做（交下一轮）：①签名包按分区的「装在这里」判定（批准键 `APPROVED_KEY + pluginId` 在该分区 `studioStorage` 里才算装在此处；今天 Home 安装表的一行在所有分区实例里都列出）与安装界面按分区路由 `databases.partition` 包；②沙箱分区库的宿主侧（可杀 `ProjectStatementProcess` 承载 `<分区根>/libraries/<store>.db`）与四个红测试；③密钥与提示词按安装一份（S-80/S-84/S-87/S-91）；④签名包的 `dependencies[].enable_with`；⑤WBR-23 取消跳过；⑥约 66 个测试文件仍用 `pluginFixtures.home`，需改为分区夹具（§6 ③），以及仍读项目库 `plugin_runtime_installs` 的测试；⑦S-18/S-34/S-60/S-66/S-72/S-80/S-84/S-91/S-95 行引用了已删测试，须改指到分区下断言拒绝的测试；⑧创作台与插件 SDK 仍带 `runtime_scope: "home"` 的取值（宿主在预览、创作台检查、发布与同步分发处拒绝），合同取值待删。

本工作树（`batch-109-platform3`，统一装配平台侧）做到的：

- 删除未接线的 `plugins.home.installed.{disable,enable,uninstall,repair}@1`（合同、宿主路由、设置页按钮、版本登记与动作快照）；`plugins.home.installed.list@1` 与 `plugins.home.permissions.set@1` 仍接线，保留；`controlHome` 仍被技能创作调用，保留。S-94 行与 RAC-2603（删）/RAC-2604/RAC-2606 已改。
- 沙箱分区独立库的宿主侧：`plugin-sandbox-partition-library.ts`（`openSandboxPartitionLibrary`、Worker 专用 `initializeSandboxPartitionLibrary`、`discardSandboxPartitionLibraries`），语句进程新增准备操作 `initialize-partition-library`，`plugin-host-services.ts` 给沙箱实例 `database_statements`。签名包今天随分区主库组平台启动，分区作用域由宿主按平台自己的分区派生（库名来自插件 ID 的哈希，不与别的库相撞）；装配给出 `partitionScope` 时须与安装一致。
- 签名包密钥按安装保存在 Home 一级（`installed-plugin-secrets.ts`），删除项目不再删它，卸载删；提示词与方法今天已按安装编号在 Home 引用计数登记（`declaredOnlyHolds`/`forgetPluginAgentDefinitions`），各分区实例只持有一份引用，未改代码。S-91 行已改。
- 测试：`security-invariants-sandbox-signed-resources` 的 RAC2866/RAC2870、B27-UN-02、RAC2867 改为分区库用例（真实签名包装进项目，读 `<分区根>/libraries/sbxdb-…db`）并通过；`agent-built-plugins-network`、`project-deletion-studios`（创作台夹具默认改为项目范围）、`security-invariants-plugin-permissions` 通过。
- 未做（交下一轮）：①「装在这里」判定与安装界面按分区路由；②`signed-resources` 其余 Home 用例（离线检查、RAC2865、RAC2868、RAC2869）、`signed-background` 与夹具、`installed-database-upgrade` 的 Home 用例、`plugin-uninstall-retained` 未改；③`dependencies[].enable_with` 对签名包；④创作台、宿主创作台端口、合同 `runtimeScope` 与 SDK `sandboxPluginManifest` 的 `runtime` 输入里的 `"home"` 取值未删（`studio-signed-publishing` 的 PUB-2、KEY-2、SDK-1 仍红），`sandboxIntegrationManifest` 仍写 `runtime: { scope: "home" }`，签名集成包今天在预览被拒；⑤S-84/S-87 行未改。

协调方 2026-11-28 按现有规则裁定（不再待确认）：

- 换版时机：AGENTS.md「已装签名包在用户确认换版时升级」。确认换版时，平台须对每个有这份库的分区跑 `validateUpgrade` 并升级它的分区独立库，任何一个失败就拒绝换版；今天的「该分区第一次打开时惰性升级」不合规，**尚未改**（交下一轮）。
- 实例单位：声明 `databases.partition` 的签名包按（包，分区）各起一个实例（§6/§7），只有内置主库插件与 Git、Diff 组成分区主库组；今天签名包随主库组平台运行，**尚未改**（交下一轮）。
- 旧的按项目存放的签名包密钥不迁移、不读取（决定 69，干净 v1），已定。
- 不保留数据的卸载按磁盘上的分区根删去每个分区里这份库（`partitionRootsOnDisk`），保留数据的卸载不动。

`batch-109-platform3` 第二轮：创作台、宿主创作台端口、同步分发合同 `runtimeScope` 与 SDK 的 `"home"` 取值删除。`sandboxPluginManifest` 不再收 `runtime`，`sandboxIntegrationManifest` 不再写 `runtime: { scope: "home" }`，读包时的重建也不再带 `runtime`。创作台去掉发布范围选择（`scope` 动作、`runtimeScope`/`checksScope` 字段与相关文案），检查与发布只对所在分区。`HostSurfaceRegistration.runtime`、`skill-folder.ts` 与 `pack-content --scope home` 保留。`studio-signed-publishing` 的 SCOPE-1 与 PUB-2 的 scope 变体随机制删除，KEY-2 改为装进目录里的项目、经项目入口卸载。

本工作树（`batch-109-signed`，签名包进统一装配）做到的：

- 裁定 (b)：声明 `databases.partition` 的签名包按（包，分区）各起一个自己的实例。`PartitionPluginHost.signedInstance` 在分区打开时给它一个裸平台（`startPartitionPluginInstance` 收空条目时只建平台、带 `partitionScope`），安装宿主在其上安装、恢复、升级与卸载（生命周期每个动作先经 `onPlatformOf` 取这个包的平台）；分区关闭、宿主关闭时停。分区主库组只剩内置主库插件与 Git、Diff。没有分区独立库的签名包仍在分区平台上。
- 裁定 (a)（未完成，见下）：确认换版且分区独立库版本变化时，`upgradeSandboxPartitionLibraries` 先对磁盘上每个有这份库的分区在副本上跑声明的升级步骤并核对，全部通过才原地升级（语句进程里跑，S-59），失败一个就拒绝换版并按副本恢复已升级的；换版后续没完成时同样恢复。成功后别的分区里打开着的安装宿主重启这个包的新版本。分区打开时不再惰性升级（`initialize-partition-library` 只有带 `upgrade` 才升级，否则旧版库被拒）。
- 第 1 项：「装在这里」按分区成员表。装进哪个分区就经项目目录（`ProjectPluginHost.catalog`，由 `project-host` 接上）在那个分区的 `partition_plugins` 启用它；目录登记 `homeProjectPlugins` 认 Home 安装表里的签名包。安装宿主只列出、启动、控制本分区启用的签名包；从成员表拿掉后下次刷新时停下。在另一个分区再装同一版本只是在那里启用并按这次确认记下批准，较新版本走换版。
- 第 4 项：签名包的 `dependencies[].enable_with` 经目录登记的 `companions` 在同一次成员变更里启用（内置按目录键，已装签名包按 ID）；SDK `sandboxPluginManifest` 新增 `dependencies` 输入，读包时据包里的 Manifest 重建核对。
- 测试：`security-invariants-sandbox-signed-resources` 新增「109-3 ruling (b) item 1」（通过）、「109-3 item 4」（红：成员表里依赖已启用，但它在本分区的动作还没被列出）、「UPG-02 UPG-03 109-3 ruling (a)」（红）；原有 RAC2866/B27-UN-02/RAC2867 照旧通过。
- 未做完（交下一轮）：①裁定 (a) 的提交点。Runtime 对分区独立库的换版要求包声明 `migratable_from_versions` 和升级校验，然后在自己的锁里调用执行器的 `commitDatabaseUpgrade`，而执行器的分区分支至今直接拒绝（`plugin-executor.ts`）。要把 `upgradeSandboxPartitionLibraries` 挪进这个分支，在校验之后执行，再把 `change.next` 与批准写进 Home 安装表；测试包补上可迁移声明和校验。另外，换版没做完时用 `backupSnapshotSqlite` 往还开着的库写回会失败，恢复要换成别的做法。②第 4 项里依赖在本分区的启动与列出（`startNewlyHere`）。③第 5 项的转换：`signed-resources` 剩下的 Home 用例（离线检查、RAC2865、RAC2868、RAC2869、RAC2865 RAC2870 读包），`signed-background` 及其夹具，`security-invariants-installed-database-upgrade` 的 Home 用例，`plugin-uninstall-retained.e2e`。

本工作树（`batch-109-signed2`，签名包收尾）做到的：

- 裁定 (a) 的提交点：确认换版且分区独立库版本变化时，新版本须声明 `migratable_from_versions` 与 `validateUpgrade`。安装宿主先停下这个包在别的分区里的实例（`beforeInstallationChange`，关掉各自的库），Runtime 在自己的锁里校验后调用执行器的 `commitDatabaseUpgrade`；它的分区分支跑 `upgradeSandboxPartitionLibraries`（每份库先在副本上升级核对，全部通过才原地升级），再经平台给的 `commitInstall` 核对 Home 安装表里的行仍是换版开始时那一行、写入 `change.next`，并把批准写进本分区的批准存储。任何一份库不过或安装行已变就拒绝换版，已升级的库按副本恢复：此时各分区的实例都已停下，没有进程开着这些库，`backupSnapshotSqlite` 写回不再失败。提交点前被拒（`plugin.upgrade_validation_failed`）时没有库被改，Runtime 把旧版本重新启动而不记崩溃；之后别的分区的实例按当时装着的版本重新启动（`afterInstallationChange`）。安装宿主不再在 Runtime 之外先升级库。
- 一个安装是 Home 的唯一一份，所有运行它的分区共用：不论从哪个项目升级或卸载、有没有库要搬，都先停下它在别的分区里的实例（`beforeInstallationChange`），之后这些实例跟着安装走（`afterInstallationChange`）：按新装的版本重新启动，本人在那个分区停用的仍是停用；安装已卸下的，经 Runtime 对卸载记录的重放放下它在那个分区里的代码、授权与登记，连同提供的动作、技能和 Agent 定义。没有项目继续提供旧版本。
- 第 4 项：依赖在本分区的启动。`startNewlyHere` 把监督器对从未在此启动的插件答的 `null` 当成「已在此」而跳过；改为只跳过监督器认得的。依赖经 `enable_with` 带进分区时沿用安装已批准的权限（用户决定 ①）。
- 用户决定 ③：签名集成包在分区实例里由 `sandboxedIntegrationDefinition` 运行，启动后登记进 Home 的集成登记。登记按安装声明一次来源，各分区的实例按分区挂上（`attach`/`detach` 带分区），`bind` 带分区时走那个分区的实例，连接器来源拉取按目标项目带上分区；一个分区停用只摘下那里的实例，最后一个摘下时来源才放开。
- 测试：`security-invariants-sandbox-signed-resources` 的「UPG-02 UPG-03 109-3 ruling (a)」「109-3 item 4」转绿，新增「109-3 user decision (3)」。
- 用户决定 ②（不在 Home 目录库登记的项目库，所有安装都算装在那里）沿用上一轮的实现：成员读取答 `null` 时不按分区过滤。

待用户确认：

- ~~分区里停用一个成员（移出成员表、崩溃、手动停用）只留在该分区实例的内存里~~ 已定（用户 2026-11-28，见 `specs/post-anticorruption-roadmap/reference/batches/109.md` ①）：系统自己停下的（出错、闲置）只留在该分区实例的内存里；本人在分区里「停用」记在目录库 `partition_plugins` 该分区那一行（`disabled_at`/`disabled_by`），重启后仍停用，直到本人再启用；移出分区照旧删行。Home 安装表只记安装、升级与卸载，不写 `disabled`——同一行被多个分区共用，按分区写会互相覆盖。
- 带代码的签名包声明 Home 范围（`runtime.scope: "home"`）一律拒绝安装（`plugin.home_scope_unavailable`），已装进 Home 的签名包不迁移（干净 v1）。例外是只含技能、不带代码的内容包：选个人空间的在 Home 安装表装一次，平台把它加进每个项目（个人技能包，用户 2026-11-28 定，见 `specs/post-anticorruption-roadmap/reference/batches/109.md`）。
- `HomePluginHost.installations()` 仍列 Home 安装表里的全部行（减去按分区运行的插件），设置页 Home 段的签名包控制动作（`plugins.home.installed.*`）保留合同但宿主不再接线，调用答「这个宿主没有个人空间」。是否删去这些动作待定。（已定：用户决定删去，`batch-109-platform3` 已删 `disable`、`enable`、`uninstall`、`repair` 四个；`list` 仍接线；权限开关随「安装即授权」删去，用户 2026-11-28 定。）
- 签名集成包（`kind: "integration"`）不再写 `runtime`，于是和别的签名包一样装进分区；集成登记（`homeIntegrationRegistry`）仍是 Home 一份。（已定：用户 2026-11-28 决定来源归安装，各分区经自己的实例使用，`batch-109-signed2` 已实现。）
