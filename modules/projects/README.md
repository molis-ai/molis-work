# 项目与目录事实

维护项目记录、项目目录（每个文件夹只读或可读写，其中一个是默认工作目录）及相关查询，让桌面目录、项目设置和 Runtime 项目选择使用同一套事实。

包名：`@molis-ai/molis-work-module-projects`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

ProjectsModule 用注入数据库在包内建立 repository 与 service，公开 query、commands 和供 Host 装配的 lifecycle；不公开 Repository 类或实例。Host 负责文件准备和跨资源操作，Desktop 负责项目目录呈现。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | ProjectsModule 公开接口与装配 |
| [src/project-service.ts](src/project-service.ts) | 项目记录操作 |
| [src/workspace.ts](src/workspace.ts) | 项目目录规则：只读 / 可读写（读 Host 注入的 `directory_access`）、默认工作目录、默认位置、路径到行、来源对应 |
| [src/workspace-repository.ts](src/workspace-repository.ts) | 成员表（`is_default`）与 `workspace_source_links` |
| [src/project-output.ts](src/project-output.ts) | 默认位置（`outputs/<project_id>`）：id 推导、建行、碰磁盘前的检查与删除 |
| [src/material-recent.ts](src/material-recent.ts) | 项目库里的「最近用过」`material_recent_uses` |
| [src/project-paths.ts](src/project-paths.ts) | 项目库/暂存目录的路径推导 |
| [src/installation-inspection.ts](src/installation-inspection.ts) | 卸载只读检查 |
| [src/project-root.ts](src/project-root.ts) | 项目库里的项目根行 `project_root` |
| [src/project-guidance.ts](src/project-guidance.ts) | 项目长期说明：表与读写（`createProjectGuidance`） |
| [src/project-guidance-replica.ts](src/project-guidance-replica.ts) | 「项目长期说明」同步集合的副本与传输表 |

可对照现有调用方 [apps/local-host/src/project-catalog.ts](../../apps/local-host/src/project-catalog.ts) 阅读装配方式。

## 接入与边界

Team project catalogs project the authorized tenant membership list from the existing `partition_enablement` rows. Receiving the list updates those rows and the local partition membership in one transaction, advances membership revision events and preserves local pause for members that stay. Packages missing from the local installation remain available for a later explicit install. Personal projects continue to use their own V4 enablement collection. Team guidance reuses the existing project library and checks the project key and space on receipt.

Before a team Home is retired, the guidance owner can read locally authored revisions that still have a journal entry. The reference is written in the same transaction as the revision and removed with the acknowledged prefix. Draft recovery reads the existing revision body and its previous revision.

An ordinary received guidance snapshot with a divergent revision opens a conflict. Choosing the compared remote copy replaces that project's entries and revisions in the replica transaction that retains both branches for review.

Host 通过 `ProjectsModuleOptions` 注入数据库与目录：`projects_directory` 是项目库的位置（目录库不存项目库路径，由它和 `project_id` 推导），`outputs_directory` 是默认位置的根（`<Home>/outputs`，目录库同样不存它的路径），`root_home_directory` 供另一台设备的目录对应使用，`directory_access` 读本人存在统一权限服务里的只读 / 可读写开关（`dir:write:<workspace_id>`，由 Host 的 `apps/local-host/src/directory-access.ts` 提供；未注入时每个文件夹按默认开关）；目录 Store 的固定归属用 `spaceId` 注入，项目记录查询及创建返回同一个 `spaceId`，注册记录不得声明另一个空间。模块不读取其他 owner 的技术元数据表，也不决定登录身份、空间切换或云同步。

**项目目录。** 目录两层模型（第 113 批 D-10）：项目关联的每个本机文件夹各有一个开关，只读（`read`）或可读写（`read_write`）；本人加的文件夹与默认位置默认可读写，工具绑定带入、本人还没确认的默认只读。开关不在目录库，存在统一权限服务（`dir:write:<workspace_id>`），本模块经 `directory_access` 读取；改开关时本模块核对文件夹与 revision、记 `project.workspace_access_set` 事件，Host 在提交后写开关。没有数量上限，同一个文件夹可同时关联到多个项目（包括别的项目的默认位置）。关联记在目录库的 `workspaces`、`workspace_project_memberships`（`is_default` 一列，每个项目恰好一行为 1）和 `workspace_source_links`（另一台设备的目录对应到本机的哪个文件夹，只在本机）。读是 `query.projectDirectories`（即 `projects.directories.get` 的形状），写是 `commands.changeDirectories`（对应 `projects.directories.{add,remove,set_access,set_default,repair,map_source,unmap_source,set_instructions}@1`，都带读到的 `expected_revision`）。默认工作目录是任务、终端和写入没指定文件夹时去的地方，总是可读写、不能移除（先 `set_default` 换一个）；起初是项目的默认位置 `<Home>/outputs/<project_id>/`：目录库里是真实的一行（`canonical_path` 记为 `project-output:<project_id>`，不存路径），文件夹第一次写或运行时才建；改选别的默认工作目录后之前那个仍留在项目里。`query.defaultOutputDirectoryId`、`query.workspaceIdAt` 与 `query.defaultDirectory` 给 Host 认这些行。项目不记「浏览目录」：页面看哪个文件夹是页面自己的状态。

**最近用过。** 项目库的 `material_recent_uses`（`src/material-recent.ts` 的 `MaterialRecentUses`）按调用方（本人或插件 id）记引用的 `MaterialRef`，不记正文；项目随库删除时一起清。`materials.recent`、`materials.recent.record`、`materials.origins` 三个动作由宿主装配，出处每次现读，不在本模块。

**升级。** 目录库与项目库当前均为第 1 版基线（预发 v1 重置后已收平历史开发期升级段；`material_recent_uses` 建表语句由本包 `material-recent.ts` 导出并直接写入项目库 v1 基线）。后续结构变更仍沿通用升级框架升级，较新的库拒绝。

**项目长期说明。** 本人确认过、项目里每次 Agent Run、助理回合和连接的客户端都先读到的说明（第 44 批从 Goals 移来，`specs/plugin-equal-standing/contract-design.md` §9）。表 `guidance_entries`、`guidance_revisions`、`guidance_proposals` 在项目库基线里；动作 `projects.guidance.{read,add,update,propose,withdraw,decide}@1` 由宿主以提供方 `system.project-guidance` 登记（`apps/local-host/src/project-guidance-actions.ts`），读要 `projects:guidance-read`（用户 2026-11-18 定，避免未授权 MCP 默认读取），写要 `projects:guidance` 与幂等键。只有本人写（`add`、`update`、`decide` 只开给 `user` 受众）：助理、Agent、工作流只能用 `propose` 提议，提议存在 `guidance_proposals`、不进 Runtime 前缀，本人在项目说明页采用后才按本人的写入生效；连接的 MCP 客户端只读（用户 2026-12-06，C-05 指令与数据分层）。本人在设置页的写入一步生效，回执里带撤销。日志与收据写在平台的 `events`、`idempotency_records`（宿主给的 `ProjectGuidanceJournal`）。Agent 用修订条数标识说明版本，编辑同一条也产生新的冻结版本。设置页的写入已成功而随后的重读被拒时，HTTP 返回保存回执和单独的重读错误，不把已保存报成失败。同步是平台的「项目长期说明」集合，本人另行勾选。本模块只存和读条目，不渲染：每轮的项目层由 Agent Host 按项目自己读取，用 `horizontal/prompts` 的 `projectGuidancePrompt` 渲染（见 [AI 手册](../../docs/platform/PROLOGUE-AI.md) §13.1）。

项目身份和关联规则属于此处；Session 事实、Panel UI 和 Runtime 进程不属于此处。卸载检查只提供项目目录事实，不自行删除用户文件。

`projectReplicationOwner` 只携带当前项目名称与时间；`validatePortableProject` 在准备目录前完整验证。各分区（含个人空间）启用了哪些插件是单独的同步种类 `partition-enablement`（V4，`partition-enablement.ts`）：本机启用、停用、移除时在 `partition_enablement` 记一条本人记录并入同步；另一台设备收到「启用」就把插件加进该分区（包未装时只留成员行，装上后生效），收到「关闭」就记为停用（可恢复，不删数据）。只认本人自己的启用记录（`S-sync-enablement-own-choice`）：业务数据、项目资料都不会启用、安装、连接插件或创建分区；分区还没到本机时等待，不代建。`projectPluginRequirements` 用启用记录对照本机安装与启用状态，供入口呈现缺失插件。被动准备项目不生成上传，路径、目录关联及执行状态不进入可携带内容。

项目资料当前拒绝直接接收空删除；完整删除/恢复仍须接入唯一 Host 删除服务，不能把资料同步通过记作项目生命周期已完成。错版的目录在打开可写连接前拒绝，不就地补表或改写旧库。

`commands.renameProject` 必须带编辑器最初观察到的 `expectedDisplayName`。Projects 在同一事务内重读并比较当前名称，过期观察先于同名空操作检查而拒绝，不写事件或同步队列；调用方不能在保存旧草稿前读取新名称来补观察值。HTTP 的 `expected_display_name` 来自渲染表单的初始值，冲突保留用户草稿并要求重新核对。

由 Local Host 装配数据库与协作端口；跨 Module 协作使用公开 Contract，不从另一 Module 深层导入实现。完整依赖见 [package.json](package.json)。

The recent-material service keeps the complete per-caller history. Read `materials.recent` with `page_size` and pass back `next_cursor` to continue in descending use order. Each page reads origins under the caller’s current authority. Reusing a reference moves it to the front.

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-module-projects typecheck
pnpm --filter @molis-ai/molis-work-module-projects build
```

已有行为示例与回归：[projects-module.test.ts](../../tests/projects-module.test.ts)、[project-directories.test.ts](../../tests/project-directories.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/projects-module.test.ts tests/project-directories.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

- 负责：项目身份、目录（Catalog）、项目目录的关联与默认工作目录（只读 / 可读写开关本身存在统一权限服务）、默认位置与「最近用过」、生命周期；项目库里代表项目本身的根行（`project_root`）。
- 不负责：Session、桌面面板、Goal、Artifact、Runtime 进程状态；「最近用过」的出处读取（宿主装配 `materials.*`）。
- 公开入口：`@molis-ai/molis-work-module-projects`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/modules/projects`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-sync-journal`。方向：只依赖 contracts、plugin-sdk、sync-journal 与 kernel；不导入另一个 Module 的实现或 Store（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 目录库不保存项目库路径：由必填的 `projects_directory` 与单段 `project_id` 推导，合同的 `database_path` 是读出值。不是普通目录名的 id 在创建和读取时拒绝，项目库不由本模块移动（W5-17、S-102）。
  - 每个项目恰好一个默认工作目录（成员表 `is_default`，部分唯一索引保证），它总是可读写：`set_access` 不能把它改成只读，`set_default` 拒绝本人设成只读的目标（别的文件夹被本人选中即可读写，D-16），`remove` 不能移除它。换了默认工作目录，之前那个留在项目里；项目自己的默认位置除外，它离开项目、文件不动，设回时按原 id 加回。建项目时默认位置那一行就是默认工作目录，`canonical_path` 是 `project-output:<project_id>`，路径由 `outputs_directory` 与 `project_id` 推导，第一次用到才建。还没建时它的 `state` 是 `not_created`，不是 `missing`（SSC-20、SSC-24），读的人据此答「还没有」而不去建。默认位置的 id 以已写下的行为准（首个事件按 `created_at, rowid` 排，设备时钟回拨也不换 id）。
  - 目录事实只在本模块：一个文件夹的 id 在第一次关联时定下并跟路径走；写只经 `changeDirectories`，带读到的 revision；另一台设备来的引用只经 `workspace_source_links` 对应到本机文件夹，不按同名路径猜。
  - 身份只有 `project_id`：目录条目、项目数据库、库里的根行 `project_root` 与 Goals 的看板同值。项目库正好有一行根行，项目库里引用项目的外键（插件声明的表也一样）指向它，不指向 Goals 的表；根行不存标题，显示名只在目录里（`docs/platform/PLUGIN-DEVELOPMENT.md`「项目库里插件自己的表」）。
  - 目录关系的来源在 `bound_by`：等于本人的 id（`LOCAL_PERSON_ACTOR_ID`）才算本人建的，别的值一律不算，这是白名单，判法只在 `workspace-repository.ts`；是不是默认工作目录同样判。别的包读 `ProjectWorkspaceDirectoryRecord.person_project_ids`，不比 actor。`lifecycle.upsertWorkspaceMembership` 是工具绑定的入口，本人打开的终端也走它，新建的关系写 `binding:<actor>`，已有的关系和目录行（含 `realpath_verified`）一概不改（用户 2026-11-09 定 A）；`addWorkspaceProject` 与 `changeDirectories` 写调用者，都只给本人。重写不降级本人的值，本人再连一次就升为本人的：新建与重写是同一句 `upsertWorkspaceMembership`，已有关系只可能改 `bound_by`——本人的值替换任何值，没有值替换本人的，工具的值不改已有关系，默认标记、id 与时间都不动；工具带入的文件夹默认只读，本人在设置页「确认连入」（对同一路径再 `add` 一次）后升为本人的、默认可读写。`lifecycle.unlinkWorkspaceMembership` 解除不了本人建的关系（`person_kept`）和默认工作目录（`default_kept`），本人解除走 `remove`。默认位置的关系记建项目的人；目录库 1→2 升级补出来的，项目原来的关联里有一条是本人建的就记本人，否则记 `molis-work-upgrade`，不算本人（用户 2026-11-09 定 A，判法同一个白名单，`projectHasPersonMembership`）。
  - `query.projectPluginMembership` 在一次同步查询中返回存下的成员与过滤后的隐藏标记。结果不留在实例中，后续调用及等待后的写前检查仍须重新读取当前状态。`storedProjectPluginMembership` 只返回显示事实，不能代替它作可达性判断。
  - `query.projectPluginMembershipWithRevision` 在同一目录事务内读取成员、隐藏标记和按写入顺序的最后一条成员事件，返回不透明 revision。`commands.setProjectPlugin` 取得写锁后先核对 revision，再走已有增删规则和事件写入。使用正确 revision 重复启用已有成员时，直接返回当前成员。
  - 卸载检查只提供目录事实，不删除用户文件。
  - `query.wasProjectPluginRemoved` 只读本项目的移除事实，供可信 Host 区分从未安装和用户主动移除；同步到达不能覆盖后者的本机选择。
  - 卸载检查只列 `projects` 表里的项目（`listCatalogProjectsForUninstall`）；`catalog_meta` 归 storage，目录是不是本产品的，由宿主用 `LocalCatalogMetadata` 判断后再问本模块。
  - 删除回执（`project_deletions`）带每个数据所有者的一步（`project_deletion_steps`：pending、complete），与目录自己的清理在同一个事务里写入；回执只有目录暂存已删且每一步都是 complete 时才是 complete。一步的所有者不在收尾的进程里时，这一步保持 pending 并留着上次的错误，等有这个所有者的进程来做，不会被当作无事可做。所有者清什么不归本模块。
  - 删除回执记下的暂存目录不可信（目录库可能被手改、恢复，或随 Home 一起拷走）：只认最后一段，且必须是这个项目的 `.deleting-<project_id>-<uuid>`，上层目录一律取本 Home 的 projects 目录（`recordedStagedProjectDirectoryPath`）。宿主在清理的第一步之前先推导；推不出来就拒绝（`catalog.project_storage_invalid`）：所有者不跑、步骤保持原样，不删文件，回执保持 pending 并留下错误（S-102）。
  - 开发前阶段（2026-11-26 决定 69）目录库与项目库固定 v1、零 `upgrades` 升级段，结构改动直接修改 v1 基线，不在打开路径补表；错版或较新的库直接拒绝，不转换（零迁移；休眠升级引擎已在第 113 批 113-8 删除）。
- 改动后必跑：`node scripts/run-tests.mjs tests/projects-module.test.ts tests/project-plugin-registry.test.ts tests/project-directories.test.ts tests/current-project-settings.test.ts tests/project-settings-deletion.test.ts tests/project-deletion-hooks.test.ts tests/project-recycle.test.ts tests/security-invariants-project-storage.test.ts`；目录、只读开关与默认位置另跑 `node scripts/run-tests.mjs tests/project-directories-read-only.test.ts tests/default-output-first-use.test.ts tests/material-recent-uses.test.ts`。
- 个人资料同步另跑：`node scripts/run-tests.mjs tests/security-invariants-project-metadata-sync.test.ts tests/project-catalog.test.ts tests/personal-sync.test.ts`。
- 项目长期说明另跑：`node scripts/run-tests.mjs tests/project-guidance-store.test.ts tests/project-guidance-characters.test.ts tests/project-guidance-actions.test.ts tests/project-guidance-sync.test.ts`。
- 相关手册：[docs/modules/projects.md](../../docs/modules/projects.md)、[docs/platform/PROJECT-SETTINGS.md](../../docs/platform/PROJECT-SETTINGS.md)、[共同设计](../../specs/shared-sources-and-surfaces/spec.md) §3；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/modules/projects.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

`ProjectsModule.recycle` 保留原项目、插件与目录事实，以持久操作回执提交回收/恢复：同一操作号重试返回原回执，请求项目已处的状态时原样返回，不带确认标记，也不比对观察指纹（D-16，单机不靠 CAS 拦保存）。回收项目从正常查询与选择中隐藏；普通同步准备不能复活它。状态世代阻止旧回执在恢复后重放。本机 observed_at 仅作诊断，不作为服务端 30 天期限。Host 的 `ProjectDeletionService.changeRecycled` 在运行环境释放后再提交；同步接收与 UI、服务端期限和各 owner GC 仍待连接，不能据此声称项目生命周期已交付。

回收状态独立保留未知项目的删除事实，不创建占位项目；正常回收列表只展示仍有项目原件的记录。`projectReplicationOwner` 仅在可信 `authorizeLifecycle` 许可下于接收事务写入删除/恢复状态，缺少许可仍拒绝；不写本机命令事件或回执，最终版本和幂等性由同事务同步日志维护。已回收项目的普通非空写入同样要求恢复许可。这是 Host 接线的 owner 能力，尚未代表生产入口已启用。

A partition membership batch checks every named plugin against the catalog, then commits the ordered changes in one transaction. Empty or duplicated selections fail before any write.
