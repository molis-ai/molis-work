# 第 109 批第 3 项：全插件合流唯一每分区装配与旧双轨清零，设计稿

状态：实施中（2026-11-28，分支 `batch-109-assembly`，基线 `4456a08f8e`）。本稿只写宿主与运行时一侧（109-3 的 ①③④ 与 109-1 留下的尾巴 ①②④）；沙箱包开放 `databases.partition`、SDK `dualInstance` 路由、`plugin-cli --scope home`、`examples/` 与 `skills/molis-plugin-dev` 旧写法（109-3 的 ②）由并行分支做，Workspace Git 搬家（109-2）由另一路做，本稿不碰那些文件。实施进度与没做完的写在第 7 节。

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
