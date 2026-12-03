# Home 数据：库与文件的 owner 表

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：只守 `C-01..C-12` 硬安全底线与【不干涉原则】，全员插件统一为唯一 UUID、独立分区库、单扩展进程与按需懒加载 `srcdoc` iframe（零运行期签名与插件版本号），权限与跨能力同域默认放行收口至统一轻量权限服务（默认长期有效、卸载重装不清理），Plugin Studio 重塑为特化 Coding Agent。
> 本文中涉及旧 Ed25519 发布者签名与 `plugin_publishers`、Seatbelt 双轨宿主、`databases.project` / `databases.home`、休眠升级引擎、`tooling/versions.json` 及 380 条 `studio:replay` 的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

**开发前阶段（2026-11-26 定）：** 产品尚未对外发布，零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样。所有持久化 SQLite 库与带版本文件一律固定为干净 v1 基线（见 [CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表)），改结构直接原地修改 v1 基线、不写 `upgrades` 升级步骤；版本或结构不符时直接拒绝打开（只有派生搜索索引清空重建），不兼容的旧本机开发 Home 直接删除并干净重建。通用升级引擎代码仅休眠保留供未来 1.0 对外发布启用（见 [升级连续性](../../specs/upgrade-continuity/spec.md)）。

索引 Home 容器门：Memory ledger 基线 1，普通打开只认当前版本。`agent-runtime/records.sqlite` 是 SDK 拥有的 Memory 共享材料，原 `storage.key` 仍是密钥依赖；App 不读写其业务 SQL。SDK 清理回执可以多条记录共用同一 DB 路径，不能据单条回执删除整库。

一个 Home（默认 `~/.molis-work`，用 `MOLIS_WORK_HOME` 或入口的 `--home` 改写，解析在 `packages/storage/src/adapters/local-security-paths.ts:19`）下，每个库、每类文件归谁、怎样记版本、要不要备份、`uninstall --purge-user-data` 清不清。

- Home 存储的统一登记（W4-11）：`apps/local-host/src/home-stores.ts` 的 `homeStores()` 列出 Home 里每个有数据的条目和它的 owner，库另带基线；各 owner 在打开它的代码旁声明（插件经目录条目的 `home_store` 带进来，类型在 `contracts/platform/plugin` 的 `HomeStoreDeclaration`），卸载清除、插件库的发放和基线用例都读它（见第 9 节）；它只是 owner 加路径的登记表（库另带基线），不带任何备份策略。整个 Home 的备份与恢复不读这张登记，按目录整体复制（第 7 节）。
- **库不再被登记时的核对：** 删掉或改名一个库时，需同步删除其描述符、本表对应行与 [CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表) 对应行；相关未来 1.0 清理追踪见 [BL-storage-removed-library](../../specs/backlog/BL-storage-removed-library.md)。

## 1. 怎么读

W5-16 A：Home 的排他使用由 storage 的同一 SQLite owner 提供，锁仍为 `agent-runtime/.molis-runtime-owner.db`。Host 在任何业务初始化之前取得它，Agent 借用同一个 owner，关闭全部实际资源后才释放；空闲 Host 也不会给离线操作让出窗口。锁和 SQLite 侧车不是业务数据、不进入备份；离线 `home snapshot`（Host 未运行时）与 `home restore` 复用该 owner，恢复必须持有它（C-12），Host 在运行时拒绝恢复。

`plugin-packages/` 保存本机已安装的软件发行物。整个 Home 备份会复制此目录。检查动态 Home 库时，宿主按当前安装身份和发布者公钥重新验证留存发行包，并核对库名、版本、声明摘要及实际表与索引。没有可独立复核的发行声明时，版本收据只允许没有触发器和视图的业务库；原目录保留供核对。

路径从仓库根写起；`installer/X` 指 `apps/local-host/src/installer/X`；一行里以 `src/` 开头的文件，相对这一行前面写出的包目录；`:N` 紧跟在上一个文件后，指同一个文件的第 N 行。Prologue SDK 的文件写作 `node_modules/@prologue/sdk/<路径>`：包本体是 `vendor/prologue-sdk/` 里的 .tgz，里面的文件在 `vendor/` 下找不到；`pnpm install` 后解在 `horizontal/agent-host/node_modules/@prologue/sdk/`（只有 agent-host 依赖它）。

| 列 | 含义 |
| --- | --- |
| owner | 定义这个库或文件的结构、并且是唯一写者的目录。写“宿主”的，结构定义在 `apps/local-host`，宿主是事实上的 owner，这是否合理见第 11 节。 |
| 种类 | SQLite 带版本：经 `applySqliteBaseline`（`packages/storage/src/sqlite-baseline.ts`）建库，打开时版本或结构不符即拒绝（通用升级引擎 `apps/local-host/src/home-upgrade.ts` 休眠保留供 1.0 启用，开发前阶段全部固定 v1、零升级段）。SQLite 自带版本：用自己的 meta 表或自己读写 `user_version`。JSON 文件。加密文件。目录。WAL 表示打开时设了 `journal_mode = WAL`，旁边会有 `-wal`、`-shm`；没写 WAL 的是 SQLite 默认回滚日志，旁边可能有 `-journal`。 |
| 版本 | 版本方案和现行版本。 |
| 备份 | 必备份：用户事实或配置，丢了不可再得。密钥：密钥或凭据，必须和它加密的数据取同一时点，不进共享位置与日志。可重建：删了代码会重建。日志：不必备份。前四类是路线图的分类；程序（安装器写入，可由安装包重装）和临时（锁、暂存、残留，从不备份）是本表为了把安装物和锁文件放进同一张表加的。 |
| 卸载 | `purge` 指 `uninstall --purge-user-data`，删除 `apps/local-host/src/installer/uninstall.ts:44-56` 列出的路径。“普通”指不带 purge 的 `uninstall`，只删安装器自有的程序文件（`apps/local-host/src/installer/uninstall-files.ts:15-48`）。“否”表示两者都不碰。 |

## 2. 总览

Home 里有 46 种 SQLite 文件。42 种权威库中，30 种按 Home 保存，12 种按分区保存（分区主库及 11 种插件独立库）。其余为 1 种派生库和 3 种锁库。

| 版本方案 | 个数 | 哪些 |
| --- | --- | --- |
| `PRAGMA user_version`，经 `applySqliteBaseline` | 37 | 分区主库（1：`projects/<project_id>/molis-work.db`、`personal-space/molis-work.db`）、助理与平台服务库（21：assistant、memory、knowledge、placement、agent-definitions、agent-declarations、connectors、web-search、blueprints、plugin-originals、conversation-attachments、plugin-directories、functions、characters、observation、evaluation、external-sessions、sync、due-registry、evidence、person-settings）、分区独立库（12：pages、form、dataset、ppt、lingguang、workflows、todo、issues、cognia、images、jelly、work-brief，每个分区 `libraries/` 下一份）、其他 Home 级库（3：plugin-runtime、plugin-libraries、server） |
| 自己的 meta 表 | 1 | `projects/catalog.db`（catalog_meta）；退役Sessions登记与reader已删除 |

派生库 `search/search.db` 用 `search_meta`，版本不符就重建，不属于“拒绝”。

真实 Home 一级条目 41 个（第 10 节）：37 个有 owner，4 个没有。

## 3. SQLite 权威库

### 3.1 项目、会话与目录

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `projects/catalog.db` | 宿主；`apps/local-host/src/project-catalog.ts:246-248` 打开，`apps/local-host/src/catalog-schema.ts:11-22` 建表，表归各模块（4.1） | SQLite 自带版本 · WAL · `catalog_meta.schema_version` = 1（`apps/local-host/src/project-catalog-contract.ts` 的 `CATALOG_SCHEMA_VERSION`；含工作目录输入/输出角色、来源链接表与 `project_instruction_settings`），版本不符拒绝（`assertCurrentCatalog`，`apps/local-host/src/catalog-schema.ts:32`） | 必备份。不存项目库绝对路径：由当前 Home 与 project_id 推导（`modules/projects/src/project-paths.ts`）；恢复只回到原 Home 路径（第 7 节，C-11） | purge（`installer/uninstall.ts:46`） |
| `projects/<project_id>/molis-work.db`、`personal-space/molis-work.db`（第 106 批起每个分区一份） | 宿主；`apps/local-host/src/project-database.ts` 的 `LocalProjectDatabase` 套基线（`apps/local-host/src/project-database-schema.ts`），再为声明了表的插件按声明建表（4.2）；文件名 `packages/storage/src/adapters/local-security-paths.ts:8` | SQLite 带版本 · `user_version` = 1（含 `guidance_entries`/`guidance_revisions`、`acceptance_*`、`surface_corrections` 与呈现组合日志、`project_runtime_settings` 及审批表）。新建和未登记库使用 WAL，持匹配 Home 租约的 Host 打开登记项目时采用 DELETE／EXTRA，插件的表另记在 `plugin_project_databases.version` | 必备份（整个 Home 备份用 SQLite 在线备份复制） | purge（`homeStores()` 登记 `projects/` 与 `personal-space/`） |
| `projects/<project_id>/libraries/<库名>.db`、`personal-space/libraries/<库名>.db`（第 107 批起） | 分区独立库：Manifest 写 `databases.partition` 的插件（第 107 批 Pages、PPT、Form、Dataset、灵光、Workflows；第 108 批 Todo、Issues、Cognia、Images、Jelly，原来的 Home 库 `todo/`、`issues/`、`cognia/`、`images/`、`jelly/` 随之去掉；第 109 批 Work Brief，原来的 `work-brief/` 随之去掉）在每个分区自己一份，表里不再有 `project_id`；路径由 `apps/local-host/src/partition-plugin-assembly.ts` 的 `partitionLibraryPath` 给出，宿主经 `apps/local-host/src/plugin-home-database-client.ts` 的 `openPartitionPluginDatabase` 按插件实例所在的分区打开（不从输入读分区），版本与表结构就是插件的声明（`plugins/native/<插件>/src/database.ts`）。每个分区里有这个文件的算一个 Home 升级单元（`<partition>/libraries/<库名>.db`，`apps/local-host/src/platform-upgrade-stores.ts` 的 `partitionLibraryDescriptor`，按插件自己的检查升级，与 Home 里的插件库相同）；声明了 `pinned_rows` 的库用 DELETE 日志，其余 WAL | SQLite 带版本 · `user_version` = 声明的版本（现为 1） | 必备份 | 删项目时由分区的主人整个删掉（含 `-journal`/`-wal`/`-shm`，`apps/local-host/src/project-deleted-owners.ts`）；purge 随 `projects/`、`personal-space/` |
| `projects/.staging-<project_id>-<uuid>/` | `apps/local-host/src/managed-project-files.ts:42`：新建项目库时的暂存目录 | 目录 | 临时 | purge（在 `projects/` 内） |
| `projects/.staging-<project_id>/` | `apps/local-host/src/demo-project-lifecycle.ts:56`：新建示例项目的暂存目录，建成后改名为 `projects/<project_id>/`，失败时删（`:69`） | 目录 | 临时 | purge（在 `projects/` 内） |
| `projects/.resetting-<project_id>-<uuid>/`、`projects/.reset-backup-<project_id>-<uuid>/` | `apps/local-host/src/demo-project-lifecycle.ts:87-88`：重置示例项目时的新库暂存目录，和被换下的旧库。成功后 `.reset-backup-*` 被删（`:121`），失败时尝试改回（`:113`）；改回也失败就抛 `AggregateError`，消息里写出两个路径（`:116`） | 目录 | 临时（进程在中途被杀时 `.reset-backup-*` 是示例项目的旧库，示例项目可重建） | purge（在 `projects/` 内） |
| `projects/.deleting-<project_id>-<uuid>/` | `apps/local-host/src/managed-project-deletion.ts:43-44`：永久删除项目时，先把项目目录改名到这里，清理时删掉（`:128`）。路径由 `modules/projects/src/project-paths.ts` 推导；目录库回执 `project_deletions.staged_directory` 记的路径只认最后一段（S-102） | 目录 | 临时（进程在中途被杀时，这里是用户已确认删除的项目数据，下次清理按未完成的回执删掉） | purge（在 `projects/` 内） |



Host 持同一 Home 租约，按实际 Catalog 成员和声明的 Home 库检查主文件与侧车。可信热日志先由 SQLite 恢复，旧发布记录必须为零才读取 U1 戳记或续跑升级。项目模式切换发生在托管打开时。关闭时等已安装项目插件的 SQL 子进程实际退出才归还租约。

### 3.2 助理与平台服务（Home 级）

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `home/home.db`（Home 块 `home`） | `packages/storage/src/home-database.ts`：块名是封闭集合 `HOME_BLOCKS`，路径 `<Home>/<块>/<块>.db`，下列规矩按块各自成立。唯一入口 `openHomeDatabase` / `withHomeDatabase`（借用只收同步函数，要等的放在借用之外；事务的开始、提交、回滚只在 `homeTransaction` / `withHomeTransaction` 一处，不嵌套，事务里再借用同一块即拒绝，在一块的事务里借用另一块可以（各块的连接与事务互不相干）；每个 Home 每块一个共用连接，WAL 写连接加只读连接，`releaseHeldHomeSqlite` 一并关）。表归各平台包：主人用 `registerHomeTables({ block, owner, schema, forgetProject? })` 登记，`schema` 只写可重复执行的 `CREATE … IF NOT EXISTS`；别的主人登记过的名字（不论在哪一块）、同名不同结构、不在 `HOME_BLOCKS` 里的块都拒绝。删项目的步骤由登记里的 `forgetProject` 推出（`apps/local-host/src/project-deleted-owners.ts` 不为主人各写一步），在该块的一个事务里删行。宿主在 `apps/local-host/src/home-stores.ts` 的 `HOME_DATABASE_TABLES` 列出全部平台包的表，模块加载时登记，这是唯一的登记处。登记只记数据、不开库（转发进程 import 宿主也不碰 SQLite），语句在第一次用到时解析并核对、每条一次：被拒的条目让它的主人打开时失败，备份恢复的比较遇到它就抛，不会少比一个主人（`tests/home-store-baselines.test.ts` 把宿主名单整个解析一遍）；`openHomeDatabase` 拒绝名单里没有的表。插件的表永不进这里，各用自己分区里的库 | SQLite 无版本 · WAL · 0（Home 收 4 块的第一块，113-4 ②；现有主人：`horizontal/permissions`、`horizontal/mainline`、`horizontal/home`、`horizontal/plugin-studio` 与宿主的新建项目引导，各自的表见本节下方「各库的表」） | 必备份。打开、备份、恢复同一口径（`homeDatabaseMismatch`）：已有的登记表与登记的语句结构不同即拒绝（打开时 `storage.schema_structure_mismatch`，写明表与主人），不迁移；登记了而库里还没有的表下次打开时建；没人登记的表原样留着、原样备份与带回 | 删 |
| `assistant/assistant.db` | 宿主的 `apps/local-host/src/assistant/assistant-store.ts#ASSISTANT_STORE_BASELINE` 含 11 张助理表与 `modules/context-ledger` 的 `context_edges`。轮次保存图片与文档引用，原件及提取文字归对话附件库。 | SQLite 带版本 · `user_version` = 1 | 必备份 | purge |
| `memory/memory.db` | `packages/storage/src/adapters/memory-ledger.ts` 的 `openMemoryLedger`，基线 `MEMORY_LEDGER_BASELINE` | SQLite 带版本 · WAL · 1 | 必备份。记忆的正文在 Prologue 条目里（即 `agent-runtime/`），账本只存修订、候选、使用回执等（`packages/storage/src/adapters/memory-ledger.ts`），两者取同一时点；`memory-forgetting.json` 记录顶层遗忘决定 | purge（`memory` 已登记） |
| `restore-originals-<op>/`、`restore-stage-<op>/` | `apps/local-host/src/home-backup.ts`：恢复时被换下的 Home 内容与暂存的快照；原内容留着，由用户用 `home originals --remove` 手动清，从不在后台删（用户 2026-12-01） | 目录 | 不复制 | purge（`homeStores(home)` 按名字列入） |
| `knowledge/knowledge.db` | `packages/storage/src/adapters/knowledge-cards.ts` 的 `openKnowledgeCards`，基线 `KNOWLEDGE_CARDS_BASELINE`，由 `apps/local-host/src/knowledge-actions.ts` 打开 | SQLite 带版本 · WAL · 1 | 必备份。项目资料的卡片（含人改过的字段、「不给 Agent 用」）、每天的整理用量，与资料原文被谁在哪一轮读过的使用记录（保留 30 天、每个项目最多 5000 条）；不存资料正文 | purge（`knowledge` 已登记；删项目时在数据库提交后按 `project_id` 清） |
| `placement/placement.db` | 宿主；`apps/local-host/src/placement-actions.ts:63-64` 打开，`:58` 基线 | SQLite 带版本 · 1 | 必备份 | purge |
| `agent-definitions/agent-definitions.db` | 宿主；`apps/local-host/src/agent-definitions/agent-definitions.ts` 的 `agentDefinitionsFor` 打开，`AGENT_DEFINITIONS_BASELINE` 定义基线，构造器套用 | SQLite 带版本 · 1，含本人提示词改写的同步日志 | 必备份（用户改过的提示词、技能设置与用量历史，以及技能草稿/已知答案/回放/来源） | purge |
| `agent-declarations/agent-declarations.db` | 宿主；`apps/local-host/src/agent-definitions/agent-declarations.ts` 的 `AgentDeclarations`（基线 `AGENT_DECLARATIONS_BASELINE`，表 `install_declarations`），由 `agentDeclarationsFor` 打开。每个安装最近一次登记的 Agent 声明（角色、Prompt、指令、方法），整份替换；Host 启动时按「未运行」恢复进登记册，只供设置里显示和本人先改，方法不给别的 Agent；卸载时删（PG-051 Q1 b） | SQLite 带版本 · 1 | 可重建（插件下次启动时重新登记），随 `agent-definitions` 一起备份 | purge |
| `connectors/connectors.db` | 连接、绑定、目标、协议、授权会话与技术观察的表结构归 `horizontal/connector-host`（`src/connection-store.ts`、`src/protocol-store.ts`、`src/connection-observations.ts`）；宿主在 `apps/local-host/src/connectors-store.ts` 定义授权结果表 `connector_authorization_results` 并组装、打开基线 | SQLite 带版本 · 1 | 必备份。启用状态独立保留，移除后保留失效引用；只存 `credential_ref`，凭据本体在 `security/secrets.json` | purge（`plugin-connections` 已登记：删项目时清插件为该项目里的记录选的账号绑定，账号本身不动） |
| `home/home.db` 的 `context_onboarding_journeys` | 宿主；`apps/local-host/src/context-onboarding-store.ts` 的 `CONTEXT_ONBOARDING_HOME_TABLES` 登记、`withContextJourneys` 经 `withHomeDatabase` 读写；暂存的文件不在库里，在 `context-onboarding/journeys/<id>/`（见 3.5） | `home.db` 里的表 · 无版本 | 必备份（随 `home.db`） | purge（随 `home/`；`context-onboarding/` 目录另行登记）。删项目时按登记的 `forgetProject`（步骤 `context-onboarding`）删这个项目的行；暂存文件还不随项目删，随第 11 项进 `blobs/`（[BL-onboarding-journeys-project-deleted](../../specs/backlog/BL-onboarding-journeys-project-deleted.md)） |
| `web-search/web-search.db` | 宿主；`apps/local-host/src/web-search-store.ts` 的 `WEB_SEARCH_BASELINE`（第 61 批，§13.7） | SQLite 带版本 · 1 | 必备份。保存用户选的默认来源及最近一次搜索来源，密钥归连接 owner | purge（`web-search` 已登记；不按项目清，Home 级设置） |
| `blueprints/blueprints.db` | `horizontal/blueprints/src/store.ts` 的 `AdoptionStore` 经 `openBaselineHomeSqlite` 打开，基线 `horizontal/blueprints/src/schema.ts` 的 `BLUEPRINTS_BASELINE`（`BLUEPRINTS_HOME_STORE`），由 `apps/local-host/src/blueprint-host.ts` 装配；保存场景草稿、采用预览、逐项进度与撤销回执，设置值仍归声明它的主人 | SQLite 带版本 · `user_version` = 1，含个人草稿的同步日志 | 必备份 | purge（`blueprints` 已登记；删项目时经 `AdoptionStore.clearProject` 清理该项目草稿与采用记录并解除来源关联） |
| `plugin-originals/plugin-originals.db` | 宿主；`apps/local-host/src/material-original-files.ts` 打开并套用基线（`plugin_original_files`，主键 plugin_id + install_id + 激活所在的分区（项目 id 或 `personal`，Home 级激活亦经 `activationPartition` 记为 `personal`，不再用空串）+ 插件自己的记录键，存的是宿主入口交来的原始文件的真实路径）；只由 `materials:original` 服务读写，插件拿不到路径 | SQLite 带版本 · 1 | 必备份（登记的是人导入过的原始文件的位置） | purge（`plugin-originals` 已登记；删项目时在数据库提交后按 `project_id` 清登记，原始文件本身不动） |
| `conversation-attachments/conversation-attachments.db` 与 `conversation-attachments/blobs/` | 宿主；`apps/local-host/src/material-attachments.ts` 打开并套用基线（`attachments`，主键 plugin_id + install_id + 分区（项目 id 或 `personal`，Home 级调用亦经 `activationPartition` 记为 `personal`，不再用空串）+ sha256，记名字、种类、类型、大小与附上时读出的文字）；字节按 sha256 在 `blobs/` 只存一份、不改，没有行再指时删除；只经平台素材服务的附件接口读写（S-conversation-attachments） | SQLite 带版本 · 1 | 必备份（人带进对话的文件） | purge（`conversation-attachments` 已登记；删项目、卸载插件时按主人清行，没人再指的字节一并删） |
| `plugin-directories/plugin-directories.db` | 宿主；`apps/local-host/src/plugin-directory-store.ts` 打开并套用基线（`plugin_directory_grants`：人经系统选择器授权给插件读的本机目录，一条绑定插件、安装、项目（Home 级激活与每分区插件的本人级授权为空串）与人，记目录的真实路径和设备号、inode；`plugin_directory_reads`：每次读的时间、发起来源、调用者与结果，不记文件名和内容，每条授权留最近 200 条）；只由 `apps/local-host/src/plugin-directory-service.ts` 读写，插件只拿到授权 id（PG-049，用户 2026-10-25） | SQLite 带版本 · 1 | 必备份（人给出的授权，撤回之前一直有效） | purge（`plugin-directories` 已登记；删项目时按 `project_id` 删授权与记录，卸载时按安装删，每分区插件的本人级授权留到本人撤回（签名包在最后一处连同数据移除时删），目录本身不动） |
| `functions/functions.db` | Functions 模块；`modules/judgment-rules/src/service.ts:53` 的 `createFunctionsService` 经 `openFunctionsStore` 打开（`modules/judgment-rules/src/store.ts:284`），基线 `modules/judgment-rules/src/store-schema.ts:7`；`function_judgments.install_id` 记是哪个插件安装经 `services.judgments` 记的（宿主自己记的为空），插件只读、只丢自己的（S-90） | SQLite 带版本 · 1；`install_id`、判断记录与个人规则定义的同步日志都在 v1 基线里 | 必备份 | purge（卸载且不保留数据时，按安装和项目删它记的判断） |
| `characters/characters.sqlite` | `modules/characters/src/open.ts` 的 `openCharacters` 和 `openCharacterRuns`。角色动作由 `apps/local-host/src/characters-host.ts` 装配，原生执行由 `apps/local-host/src/character-native-execution.ts` 使用同一库 | SQLite 带版本 · 1（`CHARACTERS_STORE_BASELINE`，含全部角色版本与项目成员表）。普通打开只认现行结构 | 必备份 | purge |
| `home/home.db` 的 `mainline_*` | 主线服务；`horizontal/mainline/src/store.ts` 的 `MAINLINE_HOME_TABLES`（`mainline_items`、`mainline_arrangements`、`mainline_holds`），由 `apps/local-host/src/mainline-actions.ts` 的 `mainlineItemPorts` 每次调用经 `withHomeDatabase` 借用共用连接；删除项目时 `apps/local-host/src/project-deleted-owners.ts` 在一个事务里清掉这个项目的行 | `home.db` 里的表 · 无版本 | 必备份。每个人在每个项目的事项、排列与「装进」关联；只存轻量事项的名字、事项修订、对象引用和排列，不存插件对象的标题、状态或正文（specs/work-mainline/contract-design.md §6）。个人同步合同落地前只在本机 | purge |
| `home/home.db` 的 `home_*` | 首页服务；`horizontal/home/src/store.ts` 的 `HOME_PAGES_HOME_TABLES`（6 张 `home_*` 表），由 `apps/local-host/src/home-pages-actions.ts` 的 `withStore` 经 `withHomeDatabase` 借用共用连接；按 `project_id` 分区存每个项目的首页选择、生成页面版本、按 SHA-256 核验的文件正文、批准记录与回执；删项目时 `apps/local-host/src/project-deleted-owners.ts` 在一个事务里按 `project_id` 清理 | `home.db` 里的表 · 无版本 | 必备份（生成首页定义、版本与本人批准回执随 Home 备份） | purge |
| `home/home.db` 的 `plugin_studio_drafts` | 插件创作台；`horizontal/plugin-studio/src/drafts.ts` 的 `PLUGIN_STUDIO_HOME_TABLES`，`StudioDrafts` 经 `withHomeDatabase` 读写，四个动作 `plugin_builder.drafts.*` 是唯一入口。每行一份本人的草稿：草稿 ID、插件 UUID（建稿即定）、标题、时间；草稿属于本人、不属于项目。草稿源码与构建产物不在库里，在个人空间的创作台主人目录（见 `plugin-files/plugin-studio` 那行），删稿连同它们一起删 | `home.db` 里的表 · 无版本 | 必备份（随 `home.db`） | purge（随 `home/`） |
| `observation/observation.db`（Home 块 `observation`） | 与 `home/home.db` 同一原语、同一套规矩（每块各一个共用连接、各自的事务与结构核对，无版本）。主人：`horizontal/observation`（`src/lifecycle.ts` 的 `OBSERVATION_HOME_TABLES`：工作记录、加密证据快照、覆盖登记与缺口、上报配额、写入状态、评测样本留存）与 `horizontal/evaluation`（`src/schema.ts` 的 `EVALUATION_HOME_TABLES`：`evaluation_samples`、`evaluation_runs`、`evaluation_reviews`）；都不复制业务事实。采集层写入器不常开连接，每批借用一次、在一个 `homeTransaction` 里写；评测的存储按调用借用，宿主启动时不为评测开库。随块改为 WAL 加 `synchronous=NORMAL`（原独立库是 FULL）：断电可能丢最后几个已提交的批次，下次启动由写入状态记成 `unknown_exit` 的缺失段，不会悄悄少一段 | SQLite 无版本 · WAL · 0（113-4 ② 第 9 项；旧开发 Home 的 `evaluation/evaluation.db` 不再有代码读，零迁移） | 必备份（证据快照密封保存，随 Home 备份）。打开、备份、恢复同一口径（`homeDatabaseMismatch("observation", …)`），不看 `user_version`：有意从原来的「版本为 1、表集合与基线完全相同」改成块的口径，只比已登记的表，没人登记的表与 `user_version` 不为 0 原样放行，与 `home/home.db` 和打开时一致（HB-17） | purge；删项目时 `observation`、`evaluation` 两步由登记的 `forgetProject` 推出，以 `WORK_RECORDS_PRIORITY` 排在所有其他步骤之后（其他任何一步都可能还会记这个项目的工作），`evaluation` 因与 `observation` 同块而紧跟其后；运行中的 Host 按 id 接管时带同一优先级（采集层先清写入队列，评测先清进行中的运行） |
| `external-sessions/external-sessions.db` | `horizontal/sessions/src/store.ts` 经 `openBaselineHomeSqlite` 打开，基线 `horizontal/sessions/src/schema.ts` 的 `EXTERNAL_SESSIONS_BASELINE`，由 `apps/local-host/src/sessions-actions.ts` 装配打开 | SQLite 带版本 · WAL · `user_version` = 1（子代理标记在 v1 基线里） | 必备份（含本人的来源读取范围、项目 AI 读取开关与会话归属决定；索引、目录缓存与模型建议可重算，不存对话全文（标题/建议短引文除外）） | purge（`external-sessions` 已登记；删项目时经 `sessionsProjectData` 清 `session_project_ai_reads` 与指向该项目的 `session_suggestions`，`session_attributions` 保留以显示 `project_gone`） |
| `due-registry/due-registry.db` | 到期登记表：`horizontal/scheduler/src/due-registry.ts` 的 `openDueRegistry`（基线 `DUE_REGISTRY_BASELINE`），由 `apps/local-host/src/partition-platform-services.ts` 装配；`due_entries` 按（安装, 分区, 来源, 键）记插件自己登记的到期项与从总览表提醒列读来的提醒，`due_done` 记已唤醒或已过期（到点后满七天才处理到）的项，供只响一次与过期查询（统一工作分区 §6.1，第 106 批） | SQLite 带版本 · 1 | 必备份（插件登记的到点事；总览来的提醒可从总览表重读） | purge（`due-registry` 已登记；删分区时 `project-deleted-owners.ts` 的 `partition-platform` 清该分区的项，插件在分区停用或卸载时按安装与分区清） |
| `evidence/evidence.db` | 证据正文持有账：`horizontal/evidence/src/index.ts` 的 `openEvidenceLedger`（基线 `EVIDENCE_BASELINE`）；`evidence_holds` 按（正文引用, 分区, 安装, 持有键）记谁还引用哪份正文，正文本身仍在内容库（统一工作分区 §5，第 106 批只加不接；第 109 批起 Feed 经 `services.evidence` 登记来源的正文，原 Feed 的 Home 库 `feed-content/` 不迁移，也没有升级步骤去删它，旧开发 Home 按[决定 69](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-69)需要时删掉重建） | SQLite 带版本 · 1 | 必备份（回收依据；丢了会让仍被引用的正文看起来没人持有） | purge（`evidence` 已登记；删分区时清该分区的持有，卸载且删数据时按安装与分区清） |
| `person-settings/person-settings.db` | 随本人设置：`horizontal/person-settings/src/index.ts` 的 `openPersonSettings`（基线 `PERSON_SETTINGS_BASELINE`）；`person_settings` 按（安装, 键）存插件申报的设置值、种类、是否 `portable` 与修订号，`person_settings_replica_changes` 只记 `portable` 偏好的变化，供个人配置同步集合 `person-settings`（统一工作分区 §4.1、`S-person-settings-private`） | SQLite 带版本 · 1 | 必备份（人自己的偏好；密钥只存引用） | purge（`person-settings` 已登记；插件在任何地方都不再安装且删数据时按安装清） |
| `sync/sync.db` | `modules/sync-replication/src/database.ts` 的 `openSyncDatabase` 经 `openBaselineHomeSqlite` 打开，基线 `SYNC_STORE_BASELINE`（`SYNC_HOME_STORE` 登记在 `apps/local-host/src/home-stores.ts`）；存空间策略缓存、分区／共同流游标、失败隔离与重试截止、附件上传回执与下载暂存；不是附件的第二份业务事实（每个账号子空间内位于 `spaces/<spaceId>/sync/sync.db`，见 6.2） | SQLite 带版本 · `user_version` = 1（`sync_failures` 的重试计数与下次重试时刻在 v1 基线里；错版拒绝） | 设备绑定状态：Home 备份不复制，恢复时留在原处（设备同步队列、游标与暂存属于原机当前 Home） | purge（`sync` 已登记） |

各库的表（除注明的外都归该库的 owner）：assistant（12 张，2026-11-19 v1 复位移除死表 `assistant_jobs`）：`assistant_works`、`assistant_rounds`、`assistant_cards`、`assistant_settings`、`assistant_notices`、`assistant_followups`、`assistant_undos`、`assistant_usage`、`assistant_unsettled`、`assistant_observed`、`assistant_requests`，以及来自 `modules/context-ledger` 的 `context_edges`（`apps/local-host/src/assistant/assistant-store.ts:63` 把 `CONTEXT_LEDGER_SCHEMA` 拼进基线）。memory：`memory_revisions`、`memory_candidates`、`memory_changes`、`memory_prefs`、`memory_signal_events`、`memory_uses`、`memory_owners`、`memory_pairs`、`memory_markers`。placement：`context_edges`（来自 `modules/context-ledger`）、`placement_titles`。agent-definitions：`prompt_overrides`、`prompt_history`、`prompt_uses`、`skill_settings`、`skill_uses`、`skill_drafts`、`skill_cases`、`skill_trials`、`skill_lineage`。agent-declarations：`install_declarations`。connectors：`connector_connections`、`connector_bindings`、`connector_connection_targets`、`connector_protocols`、`connector_authorization_sessions` 归 `horizontal/connector-host`，`connector_authorization_results` 由宿主定义（`apps/local-host/src/connectors-store.ts:9-12`）。web-search：`web_search_default`、`web_search_last_use`。blueprints：`blueprint_drafts`、`adoptions`、`adoption_steps`。functions：`functions`、`function_judgments`、`function_scene_bindings`。characters：`character_drafts`、`character_runs`（原生执行记录：谁、哪个项目、哪个版本、任务、目录、是否派发成功；不存终端输出）、`character_versions`、`character_origins`、`character_members`、`character_member_versions`、`character_defaults`、`character_adoptions`。home（`home/home.db`，每张表写明主人）：`permission_grants`（`horizontal/permissions`）；`mainline_items`、`mainline_arrangements`、`mainline_holds`（`horizontal/mainline`）；`home_selections`、`home_page_versions`、`home_page_blobs`、`home_page_approvals`、`home_page_receipts`、`home_page_pruned`（`horizontal/home`）；`context_onboarding_journeys`（宿主 `apps/local-host`）；`plugin_studio_drafts`（`horizontal/plugin-studio`）。observation：`records`、`evidence_blobs`、`record_evidence`、`coverage`、`coverage_gaps`、`report_quota`、`writer_state`、`evaluation_holds`、`evaluation_hold_records`。evaluation：`evaluation_samples`、`evaluation_runs`、`evaluation_reviews`。external-sessions：`external_sessions`、`session_directories`、`session_sources`、`session_read_scopes`、`session_project_ai_reads`、`session_attributions`、`session_suggestions`、`session_meta`。due-registry：`due_entries`、`due_done`。evidence：`evidence_holds`。person-settings：`person_settings`、`person_settings_replica_state`、`person_settings_replica_changes`、`person_settings_replica_heads`、`person_settings_replica_outbox`、`person_settings_replica_conflicts`、`person_settings_replica_resolutions`。sync：`sync_policy`、`sync_partition_cursors`、`sync_blob_parts`、`sync_payload_modes`、`sync_blob_uploads`、`sync_stream_cursors`、`sync_failures`。

### 3.3 Home 级插件库

路径由 `homeSqlitePath` 给出（`packages/storage/src/home-sqlite.ts`），目录权限 0700、文件 0600。备份都是必备份，卸载都是 purge（每个库都登记在 `homeStores()`，由它的 owner 声明：插件的 `<插件>_HOME_STORE`，经插件自己 `registration` 的 `home_store` 带进登记（目录由 `registration` 生成）；插件的库是它 Manifest 的 `databases.home`，登记从 Manifest 推出）。项目里或 Home 里的 Runtime 插件在 Manifest 里声明的库（`databases.home`，PG-022；W3-06 D），必须是登记里**这个插件自己**的库、基线与声明相同（`apps/local-host/src/plugin-database-entries.ts`）：宿主、模块或别的插件的库，以及登记里不是库的条目，都拒绝；测试夹具的库按夹具自己的 id 登记，不能占用已登记的名字（`apps/local-host/src/home-side.ts`）。库里按 `project_id` 分区的行，删除项目时由各 owner 清理（`docs/platform/STORAGE-AND-EXCHANGE.md:21`；各插件包的 `project-data.ts`，登记在 `apps/local-host/src/project-deleted-owners.ts`）。旧 Home 的 `lingguang/` 目录里历史曾留有 `imports/`（见 6.2）；音视频转写模型缓存曾于第 44 批迁至独立平台目录 `materials/models/`，第 112 批删除本机语音转写后不再使用。

Pages、PPT、Form、Dataset、灵光、Workflows 在第 107 批改用分区独立库。Todo、Jelly、Cognia、Images、Issues 在第 108 批改用同一机制。两批插件都按 `databases.partition` 在启用的分区内读写，路径见本页 §3.1。以下两种库仍按 Home 登记。

| 路径 | owner 与打开它的代码 | 版本 · 日志 | 表 |
| --- | --- | --- | --- |

Home Runtime 当前把安装、发行物与安装隔离 KV 放在同一库，错版或结构不完整的库拒绝，不就地迁移或补表。各库干净 v1 基线初始化、重开、错版／篡改结构拒绝及热读零 DDL 见 `tests/home-store-baselines.test.ts`、`tests/home-plugin-private-store.test.ts`、`tests/issue-home-runtime.test.ts`。

### 3.4 其他按 Home 与按项目的库

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `plugin-runtime/plugin-runtime.db` | 平台 Home Runtime；安装/发行物/KV 事实，以及 Home 级的同意账本 `plugin_consents` 与发布者固定表 `plugin_publishers`（ac-trust），归 `packages/plugin-runtime`；`apps/local-host/src/home-plugin-store.ts` 组合当前结构 | SQLite 当前基线 1 · 回滚；错版或坏结构拒绝 | 必备份 | purge |
| `plugin-libraries/plugin-libraries.db` | 宿主；`apps/local-host/src/installed-plugin-libraries.ts`（PG-022 P1b）：装进来、由宿主自己运行的插件的 Home 库的账本，一个插件 ID 一行（发布者取自安装记录、库名、版本、表的哈希）；用到时才建，库本身在 `<home>/<库名>/<库名>.db`，不在登记里，由账本的行带出 | SQLite 当前基线 1 · 拒绝；`uninstall --purge-user-data` 读它清这些库 | 必备份 | purge |
| `server/server.sqlite` | `modules/local-collab`；`modules/local-collab/src/database.ts` 的 `openServerDatabase` / `SERVER_DATABASE_BASELINE`；本机由 `apps/local-host/src/im-server.ts` 挂载。右栏讨论的群聊、成员、消息、Thread 与回执都归 local-collab | SQLite 当前基线 1 · WAL；错版/错结构拒绝 | 必备份（第 7 节 E 组），有正文与成员事实；`im_rooms.invite_token_hash`、`mw_sessions.token_hash`、`mw_codes.hash` 只存哈希，邀请回执只存安全状态，原令牌不入库。非项目群按令牌的 SHA-256 入群，项目群不开放邀请；原文只留生成时页面内存 | purge（`server` 已登记，普通卸载保留） |

server 库的表：`mw_server_identity`、`mw_members`、`mw_sessions`、`mw_projects`、`mw_access`、`mw_codes`、`mw_commands`、`mw_events`（`modules/local-collab/src/database.ts`），以及 IM 的 `im_rooms`、`im_members`、`im_threads`、`im_messages`、`im_thread_context`、`im_receipts`、`im_read_positions`（`modules/local-collab/src/im/schema.ts`）。

## 4. 共享文件里的表归谁

一个 SQLite 文件里可以有多个 owner 的表。结构由宿主按 owner 导出的建表语句拼出；owner 导出，宿主只拼装。

### 4.1 `projects/catalog.db`（v1，由可信 Home 与 `project_id` 推导项目库路径）

| owner | 表 |
| --- | --- |
| `packages/storage` | `catalog_meta`（`src/catalog-metadata.ts`） |
| `modules/projects` | `projects`、`partition_plugins`、`project_plugin_exclusions`、`project_events`、`project_deletions`、`workspaces`、`workspace_project_memberships`（`role_input`、`role_output` 两列记这个文件夹对项目是输入、输出或两者）、`workspace_source_links`（另一台设备的目录对应到本机哪个文件夹，只在本机、不同步）（`src/repository.ts`），`project_deletion_steps`（`src/deletion-steps.ts`），`project_recycle` 与 `project_recycle_receipts`（`src/recycle.ts`，原项目事实保留，观察时刻不是服务端到期时刻），`project_instruction_settings`（`src/repository.ts` 建、`src/workspace-repository.ts` 读写：项目关读取的开关与本人确认过的输出；外键随项目删除） |
| `modules/private-work-context` | `runtime_context_bindings`、`runtime_context_binding_events`、`runtime_context_setup_requests`、`runtime_context_suggestion_rejections` |
| `modules/context-ledger` | `context_edges` |
| `apps/local-host`（退役表说明） | `goal_desktop_panels`、`goal_desktop_panel_aliases`：已从干净 v1 基线移除，不再建表；现行终端记录归下面的 `plugin_terminal_panels` |
| `apps/local-host` | `model_providers`（`src/model-provider-store.ts`）：模型供应商配置，只存 `credential_ref`；`plugin_terminal_panels`、`plugin_terminal_panel_aliases`（`src/plugin-terminal-panels.ts`）：插件经 `services.terminal` 起的终端记录与运行时会话别名（S-103） |

### 4.2 `projects/<id>/molis-work.db`
当前个人版同步结构在主线平台／插件边界上维护空间归属与技术日志；业务字段仍归原 owner。开发前阶段项目库固定为干净第 1 版基线，改结构直接原地修改基线，零升级段。


基线由各 owner 提供的建表语句组成（`apps/local-host/src/project-database-schema.ts` 的 `PROJECT_DATABASE_BASELINE`）；项目的身份是 `project_root` 的那一行，引用项目的外键指向它。平台可信决定与项目审批规则（`horizontal/permissions`，第 39 批）、项目指导（`modules/projects`，第 44 批）与要求认可（`modules/acceptance`，第 44 批）均在基线里；插件私有表（Goals、Feed、Coding、Inbox、Risk、Schedule）不在基线里，由各自插件的 Manifest `databases.project` 声明建（见下）：

| owner | 段 | 表 |
| --- | --- | --- |
| `packages/storage` | `STORAGE_SPACE_SCHEMA_SQL` | `molis_storage_space`（项目库所属同步空间标识） |
| `modules/projects` | `PROJECT_ROOT_SCHEMA_SQL` | `project_root`（一库一行，项目本身） |
| `modules/artifacts` | `ARTIFACTS_SCHEMA_SQL` | `library_artifacts`、`library_artifact_versions`（成果库） |
| | `PROCESS_ITEMS_SCHEMA_SQL` | `process_items`、`process_item_versions`（过程项，不进成果库） |
| `packages/storage` | `LOCAL_JOURNAL_SCHEMA_SQL` | `events`、`idempotency_records`（共享日志，见 4.5） |
| | `LOCAL_OPAQUE_BLOB_SCHEMA_SQL` | `opaque_blobs` |
| `modules/context-ledger` | `CONTEXT_LEDGER_SCHEMA` | `context_edges` |
| `modules/attention-resumption` | `ATTENTION_SCHEMA_SQL` | `attention_entries`、`attention_events` |
| `modules/projects` | `PROJECT_GUIDANCE_SCHEMA_SQL`（`src/project-guidance.ts`） | `guidance_entries`、`guidance_revisions`（项目长期说明及其修订，第 44 批从 Goals 接过来） |
| `modules/acceptance` | `ACCEPTANCE_SCHEMA_SQL`（`src/schema.ts`） | `acceptance_subjects`、`acceptance_requirements`、`acceptance_deliveries`、`acceptance_checks`、`acceptance_decisions`（要求与认可，第 44 批从 Home 库搬进项目库），`acceptance_sync_resolving`（同步冲突选择时的临时标记） |
| `packages/plugin-runtime` | `PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL` | `plugin_runtime_installs`（含 `publisher_trust` 列） |
| | `PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL` | `plugin_runtime_release_artifacts` |
| | `PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL` | `plugin_private_values`（每个启用的 Runtime 插件的私有值） |
| | `PLUGIN_EVENTS_SCHEMA_SQL` | `plugin_events`、`plugin_event_cursors`、`plugin_event_resolutions` |
| | `PLUGIN_NOTIFICATIONS_SCHEMA_SQL` | `plugin_notifications` |
| | `PLUGIN_WIRING_SCHEMA_SQL` | `plugin_port_bindings`、`plugin_port_artifact_bindings`、`plugin_input_groups`、`plugin_port_outputs` |
| | `PLUGIN_PROJECT_DATABASES_SCHEMA_SQL` | `plugin_project_databases`（插件的表的账本：谁的、哪个发布者、第几版） |
| `horizontal/scheduler` | `SCHEDULER_SCHEMA_SQL` | `schedule_jobs`、`schedule_wakeups`、`schedule_action_bindings` |
| `modules/projects` | `MATERIAL_RECENT_USES_SCHEMA_SQL`（`src/material-recent.ts`） | `material_recent_uses`（每个调用方在这个项目里「最近用过」的资料引用，只记引用不记正文；现行干净 v1 基线已不含旧的 `project_browsing_settings`） |
| `apps/local-host` | `PROJECT_REPLICATION_SCHEMA_SQL` | 成果库、过程项及已批准 Studio 例外的项目内复制状态与触发器表（`*_replica_*`） |
| `horizontal/surfaces` | `SURFACE_CORRECTIONS_SCHEMA_SQL`（`src/schema.ts`） | `surface_corrections`（本人对位置中对象的形态、固定和移走选择，不存正文；包含在现行干净 v1 基线内，按 actor 与位置隔离，随项目库备份和删除） |
| `horizontal/permissions` | `PROJECT_APPROVALS_SCHEMA_SQL`（`src/schema.ts`） | `project_review_decisions`、`project_approval_rules`（平台可信用户决定与项目审批规则，第 39 批落入项目库） |
| `apps/local-host` | `PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL`（`src/project-runtime-settings.ts`） | `project_runtime_settings`、`project_runtime_setting_receipts`（项目选定的 Agent 运行时及操作回执，仅 `apps/local-host` 读写，Coding 与 Characters 经 `projects.settings.runtime.read` 取） |

项目库的表由这份基线建。个别 owner 打开时还会执行 `IF NOT EXISTS`（见 BL-context-ledger-initialize-schema），在这里是空操作；开发前阶段改任何一段直接原地修改 v1 基线，版本号保持 `1`。

插件自己的表不在基线里（规则见 [PLUGIN-DEVELOPMENT 项目库里插件自己的表](../platform/PLUGIN-DEVELOPMENT.md#项目库里插件自己的表)）：插件在 Manifest 的 `databases.project` 声明，宿主开库时经平台的打开函数第一次建表、在账本 `plugin_project_databases` 记一行（列与拒绝码见上面链接），之后每次打开核对发布者、版本和形状，不符只停这个插件（`apps/local-host/src/project-plugin-databases.ts`）。现在声明了的：

| 插件 | 库名 | 表 |
| --- | --- | --- |
| Coding（`plugins/native/coding/src/database.ts`） | `coding`（版本 1） | `coding_sessions`、`coding_plan_drafts` |
| Feed（`plugins/native/feed/src/database.ts`；语句分在 `out-rules.ts` 与 `store/` 下） | `feed`（版本 1，现行完整声明） | `feed_out_rules`、`feed_items`、`feed_materials`、`feed_item_events`、`feed_sources`、`source_events`、`signals`、`signal_revisions`、`signal_events`、`listener_instances`、`listener_deliveries`、`feed_source_runs` |
| Goals（`plugins/native/goals/src/project-database.ts`；语句分在同目录的 `project-database-{goals,event-facts,event-state,governance}.ts`） | `goals`（版本 1） | `boards`、`goals`、`acceptance_criteria`、`goal_relations`、`goal_trash_records`、`goal_trash_relation_records`、`input_bindings`、`goal_requirement_links`、`goal_event_configs`、`goal_event_config_versions`、`goal_event_types`、`goal_event_requirement_bindings`、`goal_work_events`、`goal_event_state_owners`、`goal_event_agreements`、`goal_event_progress_summaries`、`goal_event_concerns`、`goal_event_decision_requests`、`goal_event_applied_decisions`、`goal_event_closures`、`goal_event_work_status`、`goal_tree_proposals`、`goal_tree_proposal_items`、`goal_tree_item_effects`（24 张）。审批规则/决定（第 39 批）、规划方法（第 41 批）、项目指导与要求认可表（第 44 批）均已迁出或删除。 |
| Inbox（`plugins/native/inbox/src/database.ts`） | `inbox`（版本 1） | `inbox_scene_bindings` |
| Risk（`plugins/native/risk/src/database.ts`） | `risk`（版本 1） | `risk_items`、`risk_links`、`risk_events`、`risk_editor_versions` |
| Schedule（`plugins/native/schedule/src/database.ts`） | `schedule`（版本 1） | `schedule_conversation_tasks`、`schedule_conversation_turns`、`schedule_plugin_reminders`、`schedule_operations`、`schedule_operation_occurrences` |

各插件的库版本记在账本行里，发版时按 `docs/releases/CHECKLIST.md` §3 各一行核对。`boards` 的 `project_id` 指向 `project_root`，不再存项目名（名字的主人是目录库）。Goal 与 Governance 两个存储模块已并入插件包（`src/module/`、`src/governance/`，S9-3），读写这些表的 SQL 与建表的包是同一个包，`tooling/gates/table-owners.json` 的 `shared` 里这批登记已删。

### 4.3 Sessions（已下线，不在当前 Home 登记）

用户2026-10-30确认删除退役Sessions的技术登记、离线元数据reader、旧夹具与演练。新Home不创建sessions目录。旧数据留在整体搬开的旧Home里，不删除，也不通过现行程序转换。Coding/Prologue当前会话仍由各自owner保存，与这份退役目录无关。重新设计仍是BL-177，本片没有恢复Sessions产品。

Cloud discussion uses the signed-in account's `home/home.db`. The Host registers `cloud_im_links`, `cloud_im_messages`, `cloud_im_threads`, `cloud_im_reads` and `cloud_im_outbox` through `CLOUD_IM_TABLES`. Ordinary uninstall preserves them. Purging the account Home removes them. A room access refusal clears cached shared content and retains the author's pending sends.

### 4.4 `placement/placement.db`、`assistant/assistant.db`、`server/server.sqlite`

见 3.2、3.4。placement 含 `context_edges` 和宿主的 `placement_titles`。assistant 含宿主的 11 张 `assistant_*` 表及 `context_edges`。server 含 `modules/local-collab` 包的 `mw_*` 与 `im_*`。`modules/context-ledger` 的 `context_edges` 分别建在目录库、项目库、placement.db 和 assistant.db。

### 4.5 共享日志表与跨 owner 直接 SQL 的门禁

规则：一张表只由建它的包读写，别的包要读写就走那个包导出的函数。门禁是 `scripts/gates/table-owners.mjs`（`pnpm health:check` 里跑，没有基线，出现一处就失败）；它从各包 TypeScript 源码的 SQL 字符串里找 `CREATE TABLE` 定出每张表的 owner 包，再找别的包里对这张表的 `SELECT … FROM`、`JOIN`、`INSERT INTO`、`UPDATE`、`DELETE FROM`、`ALTER TABLE`、`DROP TABLE`。读不到的写在门禁文件开头：表名不是字面量的（`FROM ${table}`，Artifacts 的 Repository 从选项取表名、助理清理项目时遍历一个表名数组）、拼接出来的 SQL、非 TypeScript 文件里的 SQL。

- `events` 和 `idempotency_records` 由 `packages/storage` 定义（`src/sqlite.ts`），不属于任何模块或插件自己的声明。storage 自己的 `LocalSqliteJournal` 有完整的日志函数：`eventCursor`、`appendEvent`、`getIdempotency`、`putIdempotency`，都在项目库的同一条连接上，所以模块自己的事务里调用它，事件和它记的事实照样同事务提交。Goals 插件包里的 Goal 与 Governance 存储模块（原 `modules/goals`、`modules/governance-collaboration`）只依赖 `packages/contracts`、没法 import storage，现在由宿主在装配时注入一个日志端口（`GoalsJournal`、`GovernanceJournal`，结构上就是 storage 的那四个函数；Artifacts 用函数注入，做法同类），两个模块里不再有指向这两张表的语句（PG-094 S9-1，`tests/goals-storage-plugin-legal-sql.test.ts`），`tooling/gates/table-owners.json` 里这两条 `shared` 登记已删。
- 一个包新加一句 `CREATE TABLE <别的包已建的表>` 不会让它成为这张表的 owner：同一张表被不止一个包建，必须登记在 `same_name`（表名、建它的包、理由），门禁两头核对。现在没有（原来的两项 `workspaces`、`jobs` 随旧炼金术士在第 44B 批删除）。
- 原先 4 处跨 owner 直接 SQL 已去掉，门禁另量到 2 处，一并改了。都改成 owner 导出的函数：
  - `apps/local-host/src/coding-background-tasks.ts` 读 Coding 的 `coding_sessions`：当时改成 Coding 导出 `listCodingBackgroundSessions`，宿主的路由把它传给跨项目列表。2026-10-21（C4，PG-043）再改：这个文件和导出都删了，Coding 把列表声明成自己的查询 `coding.background.tasks@1`（`home_aggregate`，`plugins/native/coding/src/home-background.ts`），宿主的 `apps/local-host/src/home-background-tasks.ts` 对每个已打开的项目问这类查询（`apps/local-host/src/home-aggregate.ts`，S-49），不再打开任何项目库、也不认识 Coding。第 108 批（V17）三个文件都已删除：Coding 在写会话的同一事务里经 `services.overview` 写分区主库的 `plugin_overview_rows`，首页经 `apps/local-host/src/home-overview.ts` 只读这张表，休眠分区不唤醒（S-49）。
  - `apps/local-host/src/demo-seed.ts` 更新 Goals 的 `boards`：改用 `setActiveGoal`，所以演示项目的日志里多一条 `board.active_goal_changed`（与用户在界面上设当前目标是同一条路径）。
  - `apps/local-host/src/im-server.ts` 读 `server` 的 `mw_projects`、`mw_members`：`modules/local-collab` 包的 `ContinuityService.projectOwner` 给出项目的所有者。`apps/server/src/main.ts` 的同类 SQL（`mw_access`、`mw_members`、`mw_projects`、`mw_codes`）改成 `Identity.roleOf`、`hasMember`、`memberAccess` 和 `ContinuityService.closeProjectsExcept`。
  - `modules/projects/src/installation-inspection.ts` 读 storage 的 `catalog_meta`：模块只列目录里的项目（`listCatalogProjectsForUninstall`），目录是不是 Molis Work 的由宿主用 storage 的 `LocalCatalogMetadata` 判断。一个没有 `catalog_meta` 表的 `catalog.db` 现在报「项目 catalog 不属于 Molis Work」，以前报「无法安全读取项目 catalog」，两者都是冲突、都挡住卸载。
  - 门禁多量到的：`apps/local-host/src/feed-history-release.ts` 读 Feed 的 `feed_materials` 和 Listener Host 的 `feed_source_runs`：改用 `listFeedMaterialContentRefs`（`modules/feed`）和 `listListenerRunReceipts`（`horizontal/listener-host`）。后者遇到读不出的回执就抛错，不当成没有引用，所以删正文时仍然「证明不了就不删」。2026-10-28（T-001）再改：宿主这个文件随 FI-6 删了，`listFeedMaterialContentRefs` 和 `listListenerRunReceipts` 没有了调用方，也删了。

## 5. 派生库与锁库

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `search/search.db` | `packages/storage/src/adapters/text-search-index.ts:128-146`；同一文件里的总览索引 `packages/storage/src/adapters/overview-index.ts`（`overview_libraries`、`overview_rows`，第 106 批） | SQLite 自带版本 · WAL · `search_meta` 的 `schema` = "1"（`:22`）。缺失、损坏或版本不符时清空重建，这是唯一不拒绝的库。总览表是派生索引（`packages/storage/src/derived-index.ts`），不带版本：宿主每次启动就绪后在后台清空、从各分区库的总览表重读，期间读总览得到「还在整理」 | 可重建 | purge（`search` 已登记） |
| `agent-runtime/.molis-runtime-owner.db` | `horizontal/agent-host/src/adapters/prologue-storage-owner.ts:8`：宿主持有 `BEGIN EXCLUSIVE` 来证明自己是 `agent-runtime/` 的唯一执行者 | 锁库，0 字节 | 临时 | purge |
| `images/runners/<uuid>.db`，旁边 `-journal` | `plugins/native/images/src/store.ts:53`：每个 Images 进程一个锁文件，用来判断“运行中”的任务属于已死进程。进程正常关闭时两个文件都没了（关闭锁连接时 SQLite 回滚并删掉 journal，`releaseLocks` 再删 `.db`）；被杀掉的留下它们，下一次启动时 `reclaimRunnerFiles`（`:88`）把所有能加上独占锁的遗留文件连同 `-journal` 清掉（别的进程持有的、30 秒内新建的、名字不是 `<uuid>.db` 的不动） | 锁库 | 临时 | purge（`images` 目录） |
| `security/secrets.lock.sqlite` | `packages/storage/src/adapters/file-secret-store.ts:86`：跨进程互斥用，从不存密钥 | 锁库 | 临时 | purge |

## 6. 非 SQLite 状态

### 6.1 Agent 运行时、凭据与证据

`security/` 是平台的凭据与证据目录（`HOME_SECURITY_DIRNAME`，`packages/storage/src/adapters/local-security-paths.ts`）。它原来叫 `feed/`，名字是 Feed 的，内容却归平台（BL-b44-feed-home-dir-and-styles，用户 2026-11-21 定）；第 44B 批按 Clean v1 删掉了旧目录的搬家（没有用户，不留兼容），还留着 `feed/` 的 Home 不再被认。Keychain 条目的服务名 `com.molis.work.feed.secretstore` 是存下来的值，冻结不改；证据正文的引用前缀 44B 起是 `molis-work-evidence/`、密钥引用是 `system:evidence:content-key:v1`。

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `agent-runtime/records/<kind>/<id>.json` | Prologue SDK 的 `NodeStorage`（vendored 包 `@prologue/sdk`，文件 `node_modules/@prologue/sdk/dist/host/plugin/node-storage.js`），根目录由 `apps/local-host/src/agent-runtime-paths.ts:4` 给出（`apps/local-host/src/system-agent-service.ts:48` 传给 Agent 服务）。`<kind>` 有 SDK 的（`dispatch`、`io.molis.work~runs`、`~sessions`、`~effects` 等）和宿主的 `molis-review-decision-<app hash>`（`horizontal/agent-host/src/adapters/prologue-review-decisions.ts` 与 `horizontal/agent-host/src/review-decisions.ts` 拥有决定、来源、原请求的唯一 CAS 记录；正文 schema 1、首次 expectedVersion=0、记录 version 固定 1，不覆盖、不补造旧来源）、`molis-work-delegation-<app hash>`（`horizontal/agent-host/src/adapters/prologue-delegations.ts`、`horizontal/agent-host/src/delegations.ts`；正文 schema 1，按可信工作/持续主体聚合，storage_version 与 SDK CAS version 相同，授权 epoch 与条目 revision 分开；保留 ending/ended 和撤销记录）、`molis-agent-index-<hash>`、`molis-git-review-<hash>`、`molis-project-work-<hash>`（`horizontal/agent-host/src/adapters/prologue-node.ts:530`、`:278`、`:582`） | JSON 文件，临时文件加 fsync 加原子改名；元数据明文，安全正文（若有）用 `storage.key` 加密 · 没有存储格式版本，只有每条记录乐观并发用的 `version` | 必备份（运行、会话、副作用回执、记忆条目都在这里）；记忆条目的恢复依赖原 `storage.key`；备份不复制 Home 的密钥目录，恢复时它留在原处 | purge |
| `agent-runtime/checkpoints/` | SDK（`node_modules/@prologue/sdk/dist/host/plugin/node.js:181`）：检查点索引，重启后还在 | JSON 文件 · 无版本 | 必备份（与 `records/` 同一时点） | purge |
| `agent-runtime/leases/` | SDK（`node_modules/@prologue/sdk/dist/host/plugin/node.js:174-177`）：持有者写成 `pid-<进程号>` | 目录 · 无版本 | 临时 | purge |
| `agent-runtime/storage.key` | SDK `node_modules/@prologue/sdk/dist/host/plugin/node-storage.js`（`KEY_FILE`，`:6`）：32 字节，首次以 `wx` 创建，0600 | 密钥文件 | 密钥：丢了 `records/` 里的加密正文读不出 | purge |
| `agent-runtime/image-intake/` | `horizontal/agent-host/src/adapters/prologue-documents.ts:33` | 目录 | 临时 | purge |
| `security/secrets.json` | `packages/storage/src/adapters/file-secret-store.ts:82`；`SecretStore` 的密文，含模型 API Key、连接器凭据、Feed 证据密钥（`apps/local-host/src/project-catalog.ts:179`、`apps/local-host/src/agent-connector-ports.ts:33`） | JSON，AES-256-GCM 封条 · 文件字段 `version` = 1（`packages/storage/src/adapters/file-secret-store.ts:60`），旧格式拒绝 | 密钥。主密钥在 macOS Keychain，不在 Home 里（第 8 节） | purge |
| `security/secrets.key` | `packages/storage/src/adapters/file-secret-store.ts:134`：没有 Keychain、没有 `MOLIS_WORK_ENCRYPTION_KEY` 时的安装密钥文件 | 密钥文件 · 0600 | 密钥；真实 Home 里不存在，用的是 Keychain | purge |
| `security/evidence/blobs/**` | `packages/storage/src/adapters/evidence-content.ts`：Feed 证据正文，引用形如 `molis-work-evidence/sha256/<hash>` | 加密文件 · 无存储版本 | 必备份，读取要求 `secrets.json`、其原后端主密钥和唯一正文密钥引用 `system:evidence:content-key:v1`；缺钥、错钥或损坏密文拒绝，不另写副本；缺钥时目录里还有正文，就保留旧文件、暂停新写入（Feed 同步先停下说明缺钥），目录为空才在首次保存时建钥（BL-1065） | purge |

### 6.2 文件型状态

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `shelf/catalog.json`、`shelf/catalog.json.lock.sqlite`、`shelf/files/<item>/`、`shelf/jobs/<job>/` | [`modules/shelf` 的目录读写](../../modules/shelf/src/catalog.ts)和[文件声明](../../modules/shelf/src/surface/owner-files.ts)管理这些数据。[桌面适配器](../../apps/desktop/adapters/tauri/src/shelf_http.rs)经 `/api/platform/shelf/` 读取快照中的轮盘设置 | JSON 加文件 · `catalog.json` 的 `version` = 1（[目录结构与版本](../../modules/shelf/src/catalog-shape.ts)；现行条目含偏好回执且不带原件路径） | 必备份 | purge（[安装器清理计划](../../apps/local-host/src/installer/uninstall.ts)） |
| `computer/settings.json` | `apps/local-host/src/computer/computer-settings.ts`：助理能否用这台 Mac 的总开关、人加的禁用应用 | JSON · `version` = 1 | 必备份 | purge（`computer` 已登记） |
| `computer/records/<id>/record.json`、`computer/records/<id>/<序号>.png` | `apps/local-host/src/computer/computer-records.ts`：每一轮用电脑的目标、步骤与回执，步骤的脱敏截图（结束 30 天后删截图，文字留下） | JSON · `version` = 1；截图是文件 | 必备份（截图是屏幕内容，只留在这个 Home 和它自己的备份里） | purge（`computer` 已登记） |
| `browser/sites.json` | `apps/local-host/src/browser/browser-surfaces.ts:36`：侧栏浏览器允许、拒绝了哪些站点，助理能否使用浏览器 | JSON · `version` = 1（`:61`） | 必备份 | purge |
| `browser/profile/` | `apps/local-host/src/browser/browser-host.ts:81`：侧栏浏览器的 Chrome 用户数据目录（`--user-data-dir`，`:147`），含该浏览器里登录过的站点的 Cookie 等登录态 | 目录（Chrome 自己的格式） | 密钥（登录态）；不在备份范围（第 7 节），恢复后重新登录，不能声称已恢复登录态 | purge |
| `browser/downloads/`、`browser/uploads/`、`browser/browser.pid` | `apps/local-host/src/browser/browser-host.ts:82-83`、`:206` | 目录、PID 文件 | 临时 | purge |
| `outputs/<project_id>/` | `modules/projects`：项目的默认输出目录，用户和 Agent 的产物。路径由可信 Home 与 project_id 推导（`modules/projects/src/project-output.ts` 的 `projectOutputDirectoryPath`，读、建、删前都过 `prepareProjectOutputDirectory` 的检查，S-102）；目录库里这一行的 `canonical_path` 是 `project-output:<project_id>`，不存路径。第一次在里面写或运行时才建 | 普通文件 · 无版本 | 设备绑定状态：Home 备份不复制，恢复不动它；要留就自己备份 | 永久删除项目时按人在设置页的选择删或留（选了删是收据里的 `project-output` 一步，`apps/local-host/src/managed-project-deletion.ts`），没问过的入口（MCP、CLI、示例项目、卸载）都留；普通卸载不动；purge 清除，含删项目时留下来的 |
| `plugin-files/<install_id>/<store_name>/` | 主人文件唯一的路径规则 `<根>/plugin-files/<主人>/` 在 `packages/storage/src/owner-files.ts`（`ownerFilesBase`、包含检查、`removeOwnerFiles`、`stageOwnerFiles`），根由调用方给：插件经 `apps/local-host/src/plugin-sandbox-owner-files.ts` 的 `ownerFilesRoot`（`project_id` 为 null 时是 Home 本身），主人是安装 ID；平台包用自己的包名作主人。不留数据的卸载经 `removeInstallationFiles` 清掉这个安装的目录。沙箱插件在 Home Runtime 里声明 `owner_files` 的文件，按安装各一份；项目里的在 `projects/<project_id>/plugin-files/<install_id>/` 随项目走，个人空间里的在 `personal-space/plugin-files/<install_id>/`（第 108 批起 Images 生成的图片也在这里，按分区各一份，原来的 `images/assets/` 不再有） | 文件目录 · 无版本 | 必备份（插件自己的数据） | purge |
| `personal-space/plugin-files/plugin-studio/{drafts,builds}/<build_uuid>/` | `horizontal/plugin-studio/src/drafts.ts`：插件创作台的草稿源码与构建产物，属于本人、不属于项目（113 K2）。主人是平台包名 `plugin-studio`，经 `ensurePlatformOwnerFilesBase` 取目录（安装 ID 形式的主人名直接拒绝）；删草稿时两处一起删。旧创作台的 `plugin-builder/` 不再登记，也没有代码写它 | 文件目录 · 无版本 | 必备份（随个人空间） | purge（随 `personal-space/`） |
| `cache/research-library/<sha256>/` | `apps/local-host/src/research-library-source.ts:17`：研究库仓库的 bare Git 缓存 | Git 目录 | 可重建 | purge |
| `storage-space.json` | 宿主；`apps/local-host/src/home-stores.ts` 登记：当前 Home 的不可变存储空间归属标识 | JSON · 现行结构 | Home 备份不复制（属 Home 的密钥目录之外的设备绑定状态），恢复时留在原处 | purge |
| `spaces/<spaceId>/sync/device.json` | `modules/sync-replication/src/device.ts`：本机当前账号是否自动同步，绑定 spaceId，不含凭据，不随空间策略上传 | JSON · `version` = 1；未创建表示尚未选择，错版或跨空间拒绝 | 设备同步状态：不进 Home 快照，恢复时留在原处（§7，用户 2026-12-01 定） | purge（`spaces` 目录） |
| `spaces/<spaceId>/sync/sync.db` | `modules/sync-replication/src/database.ts`：空间策略缓存、分区/共同流游标、永久异常隔离与临时接收延迟、附件上传回执和下载暂存；不是附件的第二份业务事实（结构同 3.2 `sync/sync.db`） | SQLite · `user_version` = 1；下载暂存按集合隔离且固定本机保护模式；错版拒绝，不在打开时补表；校验后 owner 接收完成清暂存 | 设备同步状态：不进 Home 快照，恢复时留在原处（§7）；不单独跨账号复制 | purge（`spaces` 目录） |
| `characters/runs/character-*/` | `apps/local-host/src/character-native-execution.ts:16-19`：交给外部 Agent 执行时临时写出的角色包 | 目录 | 临时 | purge |
| `artifacts/projects/<编码后的 project_id>/originals/<sha256>` | `modules/artifacts/src/artifact-original-store.ts`（`storeArtifactOriginal`、`openArtifactOriginal`）：成果库导入的超过 6 MB 的原文件，按内容摘要存一份；6 MB 以内的仍在版本记录里（`original_file.data_base64`），两种都是现行形状，按大小选 | 文件目录 · 无版本 | 必备份（人导入的原件，版本记录只存摘要） | purge（`artifacts` 已登记；删项目时整个项目目录删掉） |
| `context-onboarding/journeys/<journey_id>/{files,texts,notes}/<sha256>` | 宿主；`apps/local-host/src/context-onboarding-staging.ts`：新建项目「来源」一轮的暂存（2026-10-22 起不限份数与大小）——人交来的文件、读出的全文、摘要分批的笔记，各按内容摘要存一份；整理记录只记摘要。项目采用完成后整轮目录删掉；超过 30 天没有继续的整理，宿主启动时与每 6 小时清一次暂存、保留记录（`removeIdleJourneyStaging`） | 文件目录 · 无版本 | 不必备份（采用前的暂存，采用后原件在成果库、全文在 Pages） | purge（随 `context-onboarding` 目录） |
| `lingguang/imports/<sha256><ext>` | 旧版本留下的上传原始副本；现行 `apps/local-host/src/material-home.ts` 不再写，也没有代码读，上传的文件只在内存里提取文字（读取不保存灵光，副本没有读者也没有主人）。旧 Home 里已有的文件可以直接删除 | 文件目录 · 无版本 | 可重建（不会再被读取；删除不影响任何记录） | purge（`lingguang` 目录） |
| `directory-access/bookmarks.json` | `apps/desktop/adapters/tauri/src/context_directories.rs:109-125`：桌面壳保存的目录授权书签。设了 `MOLIS_WORK_HOME` 时在 Home 里，否则在应用数据目录（第 8 节） | JSON · 无版本 | 授权：随 Home 快照复制，恢复时换回快照时的书签；OS 拒绝后须重选；外部 AppData 不复制 | purge |

### 6.3 配置、日志与安装物

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `config/installation.json` | 安装器；`apps/local-host/src/installer/home.ts`；读取先经 `installer/home-files.ts` 核当前完整形状及引用 release 的版本、摘要 | JSON · `schema_version` = 1（`installer/home-contract.ts`） | 程序 | 普通（`installer/uninstall-files.ts`，不符合当前完整形状则冲突并停止） |
| `config/mcp-client-credentials/` | `apps/local-host/src/mcp-client-credentials.ts`；显式 Runtime 接入或实验 Server 本机管理员授权建立独立客户端凭据 | JSON · `format.mcp.client.credential` = 1 | 私钥不导出、不进快照；恢复时原地保留，快照之后才建立的移进原内容（§7）；缺凭据时须重新接入 | 普通卸载保留；purge 依 Home store 登记删除；移除 Runtime 接入只撤销对应客户端 |
| `config/web-control-token` | `apps/local-host/src/web-control-token.ts:6`；缺失时生成 32 字节随机值，0600；桌面壳也读（`apps/desktop/adapters/tauri/src/shelf_http.rs:348`） | 文本 · 无版本 | 密钥，可重建（重建会使旧持有者失效） | 普通（有效时，`installer/uninstall-files.ts:25-29`） |
| `config/native-session-token` | `apps/local-host/src/personal-native-session.ts`（`NATIVE_SESSION_FILE`）：Local Host 创建（0600）、桌面壳读取的本机账号桥接凭据，绝不写入浏览器 cookie、脚本、HTML 或 URL | 文本 · 无版本 | 密钥；Home 备份不复制，恢复时留在原处 | purge（`homeStores()` 登记） |
| `config/web-service.json` | `apps/local-host/src/installer/web-service-platform.ts:36`：常驻 Web 服务的所有权收据 | JSON · `schema_version` = 1（`installer/web-service-contract.ts:54`） | 程序 | 普通（移除服务时随 plist 删，`installer/web-service-operations.ts:110-111`） |
| `config/uninstall.json` | `installer/uninstall.ts:20`：卸载进度收据 | JSON · `schema_version` = 1 | 临时 | purge 成功后删（`installer/uninstall.ts:190`）；普通卸载保留 |
| `config/onboarding.json` | `apps/local-host/src/onboarding.ts:6`：首次引导状态，0600（`:99`） | JSON · `schema_version` = 1 | 必备份（很小） | purge |
| `config/project-arrival.json` | `apps/local-host/src/project-arrival.ts:11`：最近打开的项目与到达状态，0600（`:66`） | JSON · `schema_version` = 1 | 必备份（很小） | purge |
| `config/automation-offers.json`、`config/automation-recommendations.json` | `horizontal/automation-recommender` 的 `offers.ts` 与 `preferences.ts` 按用户与项目身份保存已推荐记录、主动建议开关、采用的技能修订与建议偏好；助理工作的撤销入口存于 `assistant/assistant.db` | JSON · 第 1 版（`schema_version` = 1），Host 升级登记 `apps/local-host/src/platform-upgrade-stores.ts` | 必备份（排除同名 `.lock.sqlite` 写锁）。采用记录和工作的撤销入口以同一时点备份 | 删项目时清对应项目行，purge 清除 |
| `interface/state.json` | `horizontal/appearance/src/state.ts`：Home 的精确外观选择、修订、恢复组合及应用／撤销回执 | JSON · `schema_version` = 1 | 必备份，选择、回执与个人同步日志同次提交 | purge（`interface` 已登记） |
| `config/ui-locale.json` | `horizontal/appearance/src/locale-memory.ts`：最后一次用的语言，给没有页面的工作（定时安排、续轮），不决定任何页面的显示；0600 | JSON · `schema_version` = 1（`format.ui.last-locale`）；高版本或读不了时按没有记录读取且不覆盖 | 必备份（很小） | purge |
| `config/plugin-publisher.json` | `apps/local-host/src/installed-plugin-publisher.ts`：每 Home 的发布密钥引用、指纹和公钥；私钥只由既有 SecretStore 持有，初始化不固定信任 | JSON · 无私钥 | 与 security 密文一同备份；已有元数据对应的密钥丢失、或二者不匹配时拒绝发布，不自动轮换 | 普通卸载/删项目保留；显式 Home purge 删除 |
| `config/mcp-tools.json` | `apps/local-host/src/mcp-settings-store.ts`：MCP 客户端的动作授权与逐条 generation（ACA005） | JSON · `version` = 1 | 必备份（授权及其代次不能丢，也不能凭空恢复） | purge |
| `config/external-mcp-tools.json`、`config/connector-mcp-tools.json` | `apps/local-host/src/external-mcp-actions.ts:10`、`apps/local-host/src/connector-mcp-actions.ts:12`：见过的工具清单 | JSON · 无版本 | 可重建；真实 Home 里还没有 | purge |
| `config/external-mcp-actions.json`、`config/connector-mcp-actions.json` | `apps/local-host/src/external-mcp-actions.ts:11`、`apps/local-host/src/connector-mcp-actions.ts:18`：工具的动作版本簿，保存的引用靠它不悄悄换成另一个工具 | JSON · 无版本 | 必备份 | purge |
| `logs/web-service.log`、`logs/web-service.error.log` | `installer/web-service-platform.ts:37-38`：LaunchAgent 的标准输出与错误 | 文本 | 日志 | purge（`installer/uninstall.ts:48`） |
| `logs/action-calls.jsonl` | `apps/local-host/src/action-call-log.ts`：诊断记录，不存输入输出。每个命令一行，读取只在失败时一行，处理器之前就被拒的调用一行（标「未执行」）；被拒的行与失败的读取只存谁、什么动作、结果与错误码，执行过又失败的命令另存前 200 字的错误信息；每行带这次操作的编号 `call_id`；连续相同的结果合并成一行（另存最近 20 个编号）；超过 2000 行时重写，执行过的命令留最近 1000 条、其余留最近 200 条；没有编号的旧行不读，重写时去掉 | JSON Lines | 日志 | purge（`installer/uninstall.ts:48`） |
| `bin/molis-work`、`molis-work-mcp`、`molis-work-web` | 安装器；`installer/home.ts:24`，名字 `installer/home-contract.ts:26` | 启动脚本 | 程序 | 普通（`installer/uninstall-files.ts:31`，改过的启动脚本算冲突并停止） |
| `releases/molis-work-<version>/` | 安装器；`installer/home.ts`，清单 `release.json` 的 `schema_version` = 1（`installer/home-release.ts`）；暂存目录 `.staging-*`。只读当前完整 embedded 元数据，旧形状拒绝；当前元数据的程序文件损坏仍可修复 | 目录 | 程序 | 普通（`installer/uninstall-files.ts`，release 元数据不符合当前完整形状则冲突并停止） |
| `releases/previous/` | 安装器；`apps/local-host/src/installer/home-rollback.ts` 的 `keepPreviousRelease`：换程序时留下的上一版，`installation.json`（换之前的安装记录原样）、`rollback.json`（`format.home.release.rollback` 第 1 版：版本、摘要、程序所在的相对路径、换程序那一刻的升级戳记、留下的时间）和同版本重建时搬进来的 `release/`；不同版本的旧程序留在 `releases/molis-work-<旧版本>/` 原处。只留一个，`home rollback` 用完即删（U3 §5） | 目录 + JSON · `schema_version` = 1 | 程序 | 普通（`installer/uninstall-files.ts`，记录读不了则冲突并停止） |
| `config/rollback-hold.json` | 安装器；`home rollback` 写、任何真的换了程序的安装删（`installer/home-rollback.ts`）；桌面 `web_service.rs` 读，内置运行时不比 `rolled_back_from` 新就不自动装 | JSON · `format.home.release.rollback_hold` 第 1 版 | 程序 | 普通（同上，读不了则冲突并停止） |
| `run/presence.json` | `apps/local-host/src/host-presence.ts`：宿主每 60 秒写一次还活着，正常退出写 `stopped_at`；下次启动据此记一段没在运行（`quit`／`crash`），两次之间隔了 3 分钟以上记一段 `sleep`；只留最近 20 段，只有时间、没有内容（resident-runtime-design §3） | JSON · `format.home.run.presence` 第 1 版 | 关于这一次运行的记录，没有业务内容：备份不复制，恢复时原地保留 | purge（`homeStores()` 登记 `run`） |
| `run/expired-seen.json` | `apps/local-host/src/runs-expired-seen.ts`：人在运行面板上对「7 天没处理、已自动跳过」的汇总点过「知道了」时，按主人（项目＋提供方）记的那一刻；各主人只数之后才到期或才记下的，同一份汇总重启后不再说（BL-missed-runs-never-expire）；只有主人键与时刻，没有内容，超过 1000 个主人时丢最旧的键（不按时间丢） | JSON · `format.home.run.expired-seen` 第 1 版 | 关于这台机器上说过什么，没有业务内容（随 `run`） | purge（`homeStores()` 登记 `run`） |
| `run/endpoint.json` | `apps/local-host/src/host-endpoint.ts`：宿主开始监听后写端口、进程号、开始时间，不含令牌，退出时只删自己写的那份；只是指路，桌面（`host_port.rs`）、启动器与命令行读了照旧核身份（S-07、S-14），核不过就当没有（§6，BL-108） | JSON · `format.home.run.endpoint` 第 1 版 | 同上 | 同上 |
| `config/desktop.json` | 桌面 `apps/desktop/adapters/tauri/src/runtime.rs`：设置 › 运行的「关掉窗口后继续运行」，原子写、0600，宿主不读；没有文件或版本不认得都按默认「开」；「登录时启动」以系统的登录项为准，不存在这里（§5） | JSON · `format.home.desktop` 第 1 版 | 必备份（很小） | purge |
| `runtime/connectors/` | Local Host 的受管连接工具安装器；`apps/local-host/src/connector-tool-download.ts` 的 `CONNECTOR_TOOLS_HOME_STORE` 声明整个 `runtime/`，由 `home-stores.ts` 登记；`connector-tool-install.ts` 拥有安装及所有权记录，`connector-tool-runtime.ts` 拥有共享运行时；`connector-cli-launch.ts` 将 HOME/XDG 指到安装的 `.home` | 安装专有目录、共享运行时与缓存；`installs/<id>/.home` 含第三方 CLI 自己的登录凭据和独有配置 | 安装所有权与固定版本记录必备；CLI 私有状态（含登录凭据）随 Home 备份整体复制，不能按包或缓存省略；包、共享运行时与已证缓存可重建 | 普通卸载保留，purge 随登记的 `runtime` 清除；移除连接只清理未引用的专有安装 |
| `runtime-integrations/<runtime>.json` | `installer/runtime-integration-receipt.ts` / `installer/runtime-integration.ts`：Molis Work 往用户 Runtime 配置里写了哪些条目的所有权收据 | JSON · `schema_version` = 1（`format.runtime.integration.receipt`，干净 v1，不含已退役的 `goal-advance` Skill 链接） | 必备份（很小；没有它，卸载无法证明条目是自己写的） | purge（`installer/uninstall.ts:55`）；移除接入时单独删（`installer/runtime-integration.ts:177`） |
| `runtime-config-backups/<runtime>/<plan>.bak` | `installer/runtime-config-backups.ts`：原 Runtime 配置的 owner 引用，完整正文在现有 SecretStore 中密封；公开 `readRuntimeConfigBackup` 明确恢复读取 `{contents, mode}` | JSON · `schema_version` = 1，owner `molis-work-runtime-config-backup-v1`，含 Runtime/plan 身份、`auth_ref` 与原权限 | 必备份，引用与 vault 同点、依赖同 Home 原 master；非法或旧原文条目拒绝 | purge（`installer/uninstall.ts:54`） |
| `runtime-integration-attempts/<plan>-<uuid>.json` | `installer/runtime-integration.ts:342`：回滚记录 | JSON · `schema_version` = 1 | 日志 | purge；真实 Home 里还没有 |
| `upgrade/` | `apps/local-host/src/home-upgrade.ts`、`apps/local-host/src/home-upgrade-ledger.ts`：通用升级引擎目录（`ledger.json`、`state.json`、`notice.json` 与快照）；开发前阶段通用升级引擎休眠保留、零具体迁移段 | JSON · `schema_version` = 1 | 休眠的通用升级引擎目录，属于这台机器：备份不复制，恢复时原地保留 | purge |
| `backups/` | 没有任何代码写它；只出现在卸载的清除与保留清单里（`installer/uninstall.ts:47`、`:81`） | 保留名，没有内容可分类 | 无 | purge |

MCP 授权当前完整格式固定为 v1，保留 owner 代次、精确动作引用及客户端/范围/权限/启停字段，不在读取时转换旧格式。


受管工具的维护边界：`runtime/connectors/installs/<id>/installation.json` 记录安装 id、固定来源和版本、命令路径、运行时路径及完成状态，npm 的锁文件与 Python 的 `requirements.lock` 记录依赖。它们与 `connectors/connectors.db` 中的 `installation_id` 引用应在停止宿主后一起备份；平台管理的连接凭据归现有 SecretStore，而第三方 CLI 写在私有 `.home` 的文件也可能含凭据，整个 Home 的快照不复制它们（连同 `node_modules`、`.venv`、`release`），恢复时原地保留（第 7 节）。路径是本机绝对路径，恢复限原 Home 路径；换机器或路径应重新准备、安装和验证连接，不能只复制清单并改成完成。`runtimes/` 是多个安装可共享的运行时，`cache/` 是可重建缓存；停止安装及连接进程后才做缓存清理。连接移除经安装器重新核对引用、真实路径与所有权记录，只删除已无连接引用的那一份 `installs/<id>`，保留共享运行时和业务工作目录。当前不提供自动清除孤立安装或共享运行时的维护任务；维护真实 Home 仍须随发布取得授权，不由本 PR 提前操作。

`config/casebook.json`（从前由 Casebook 通道读取）自 2026-10-10 起不再被任何代码读取；Home 里留着的这个文件是残留，含服务端凭据，按密钥对待，处置见 `specs/archive/repository-anti-corruption/spec.md` §4.1 的维护六。


### Original key recovery

现行 `security/secrets.json` 存在时，正常重开只认它记录的原后端。即使条目为空，CLI 密封状态也可能仍依赖原钥匙；改变偏好或提供一把新钥匙不能恢复旧密文。先保持旧 vault、原钥匙及备份不变，按记录的后端找回对应原值：

| 已记录的后端 | 必须找回的原依赖 | 恢复边界 |
| --- | --- | --- |
| `aes-gcm-file` | 这个 Home 的原 `security/secrets.key`，普通单链接文件、原字节 | 从本人保留的原文件恢复到同一 Home 的原位置；不能新生成一份，也不能用设置环境密钥代替 |
| `env-key+aes-gcm` | 最初用于该 Home 的 `MOLIS_WORK_ENCRYPTION_KEY` 值 | 为应用或对应 MCP 进程重新提供原值；任意新值无法解开旧 vault，不能改成文件或 Keychain 后端绕过绑定 |
| `keychain+aes-gcm` | Keychain 的原条目：service `com.molis.work.feed.secretstore`、account `install-master-key`，以及对该原条目的访问 | 找回或恢复访问原条目，不能用新条目值覆盖；设置环境密钥或文件偏好不会替代 vault 已记录的 Keychain 后端 |

恢复原依赖后重启 Molis Work 或受影响的 MCP 连接再试。Keychain 的拒绝、超时或无效读取会在当前进程内停止自动重试，恢复权限后持续刷新并不能解除这个进程内状态。不会自动换后端、生成替代 key 或重写旧密文。格式正确但不同的 key 仍不能通过旧密文认证或 payload 的原 key 引用；空 vault 本身没有正文可用来识别一把格式正确但不同的 key，不能以“空库能打开”当作旧备份可恢复的证明。

只有本人已明确放弃旧凭据及依赖它们的旧引用时，才在宿主、MCP 与受管连接进程全部停止后，人工将 `security/secrets.json` 移到 Home 外保留原件，再按首次初始化路径建立新 vault。这是重新开始，不会自动恢复旧凭据、Runtime 原配置备份、证据或其他旧引用；本功能不会替人执行这一步。

单独移开 vault 不改写旧密文，也不会自动破坏仍持有完整原依赖的备份。B2b payload 的只读预检按其原 backend/key 引用独立读取，不依赖活 vault 完好；原 Home/安装/来源、后端位置及原 key 均仍匹配时才可解封。如果原 key 已丢失、被新值覆盖或无法找回，对应的旧 vault 与旧 payload 无法靠新 key 恢复。保留旧密文和仍持有的原钥匙，不将清空 vault 或换后端描述为恢复办法；真实 Home/Keychain 的维护仍需当次明确授权。

## 7. 备份：整个 Home 的热备份与恢复

备份的单位是整个 Home，不再按 owner 逐库登记策略（实现只在 `apps/local-host/src/home-backup.ts`，登记表 `homeStores()` 不参与）。

`molis-work home snapshot --to <新目录> [--home <原Home>] [--json]` 复制整个 Home：Host 在运行时经 Host 在线完成（`createOnlineHomeSnapshot`，由 `home-maintenance-gateway.ts` 转发），Host 未运行时在 Home 写锁下离线完成（`createHomeSnapshot`）。SQLite 文件用 SQLite 在线备份复制（含已提交 WAL，不直接拷贝 `.db` 或侧车）；其余文件用 APFS 克隆（写时复制）并算 SHA-256；复制途中变化的文件先重试，仍变化则拒绝（`host.home_snapshot.changed`）。输出目录含 `manifest.json`（`home_directory`、`space_id`、`created_at`，每项 `{path, kind, mode, size, sha256, sqlite}`）和 `data/`；先在目标旁的 `.molis-home-snapshot-<uuid>` 暂存再改名，目标已存在则拒绝。没有备份的保留期与清理，也没有 `snapshots.json`。

**不复制、恢复时留在原处（`PRESERVED_PATHS`，每组的理由也写在代码里）：**
- 不变量禁止进快照的凭据材料（C-02、S-07、S-12）：`security/secrets.key`、`agent-runtime/storage.key`、MCP 客户端凭据、`config/native-session-token`、`config/web-control-token`、残留的 `config/casebook.json`、浏览器登录态 `browser/profile`、受管 CLI 的私有 `.home`。恢复后这些就是现在这台机器上的样子；快照里的连接或授权若依赖现在已没有的凭据，表现为要重新登录或重新连接。反过来，快照之后才建立的连接，其记录随恢复消失：快照清单只记下当时已有的 MCP 客户端凭据的**文件名**（`client_credentials`，不含内容），恢复交换完后，Home 里不在这份名单上的客户端凭据，以及快照里没有安装记录的受管工具目录（`runtime/connectors/installs/<id>/`，连同私有 `.home` 与依赖），一起移进这次的 `restore-originals-<op>`，不再替一个已不存在的连接应答；对应 Runtime 要重新接入，工具要重新安装。这一步在恢复日志之下做，`--recover` 也会做完。
- 可再生、可重装或临时的：`logs`、`agent-runtime/logs`、`run`、`bin`、`releases`、`upgrade`、`backups`、`runtime/connectors/runtimes` 与受管工具的 `node_modules`/`.venv`/`release`、`browser/downloads`、`browser/uploads`，以及与 `bin`/`releases` 配套的安装记录 `config/installation.json`、`config/web-service.json`、`config/uninstall.json`、`config/rollback-hold.json`。
- 这台设备与服务端同步的状态（`sync/`，以及每个账号 Home 里的 `spaces/<id>/sync/`）：这是这台设备与服务端的当前约定，内容回退后的对齐归以后的服务端同步（用户 2026-12-01 定「不退，保持现在的」）。其中 `sync.db` 的 `sync_policy` 与 `sync_payload_modes` 决定哪些内容外发、以什么方式外发，也是外发授权，但不随快照换回，这是「全部按备份」的有意例外：`sync_policy` 只是服务端空间策略的本机缓存（保存时先写服务端，再缓存回执，下次同步还会从服务端刷新），退回旧缓存不会撤回服务端的策略，只会让本机与服务端不一致；`sync_payload_modes` 钉住每个集合已外发正文的本机保护方式，要和已在服务端与队列里的正文一致，退回后会与这些正文对不上（`pinSyncProtection` 会拒绝）。要改外发范围，在恢复后的设置里改，经服务端生效。项目默认输出目录 `outputs/`（SSC-23）：维持现状，不进备份（用户 2026-12-01 定）。
- 恢复本身用到的：`storage-space.json`（恢复要求空间一致，C-11）、存储锁（C-12）、恢复日志与暂存区、原内容区。

**账号的 Home 同样备份：** `spaces/<id>/` 是登录账号的整份 Home（`space-web-server.ts`），和顶层 Home 一样进快照、一样换回；上面每条规则都按它里面的相对路径照样适用（`within`）：它的密钥与凭据、`sync/`、`outputs/`、`storage-space.json` 与存储锁留在原处，`agent-runtime/`、`security/`、`config/` 只带登记项，库照样核对版本与基线，快照之后才有的客户端凭据与受管工具照样移进原内容。离线快照与恢复也取得每个账号 Home 的存储锁（C-12）；恢复没做完时，账号 Home 的入口同样以 `recovery_required` 拒绝（`assertNoPendingHomeRestore` 连带查上层 Home 的恢复日志）。

**随快照换回的授权类：** 插件授权与安装（`plugin-runtime/`、`plugin-packages/`）、目录授权 `directory-access/`、密文 `security/secrets.json`（由本 Home 的原 key 打开）、服务连接 `connectors/`、Runtime 接入与 MCP 登记（`runtime-integrations/`、`config/*mcp*`）、统一权限库 `permissions/`（#2429 合入后）。

**只带已知项（`CARRIED_ONLY`）：** `agent-runtime/`、`security/`、`config/` 下只复制登记过的条目，出现别的（改名的密钥、新版本写的凭据文件）就拒绝快照，清单里出现也拒绝恢复。**完全跳过：** 锁、SQLite 侧车、缓存、`node_modules`；恢复时 Home 当前的这些随被换下的内容一起移走。所有路径规则按 NFC 加小写比较（APFS 默认不分大小写）。

**运行记录在同一时刻：** 复制完各 Home 的 `agent-runtime/` 后，若复制前后有没写完的记录（记录旁的写入认领文件），或 SDK 的只读核对（`verifyPrologueNodeStorageContents`）不认这份副本，整份重拍，至多 `RUNTIME_SNAPSHOT_ATTEMPTS`（3）次，仍不一致就以 `host.home_snapshot.changed` 拒绝并说明。

**换包前已知的不足（统筹 2026-12-01 定：接受，不另做暂停写入的机制）：** 现在 vendor 的 SDK（rc.4）把运行记录存成逐条文件加一个索引库，在线快照下有三种跨记录不一致这道核对认不出：(a) 写入认领文件不进副本，「写到一半」只靠复制前后各看一眼；(b) 一笔涉及多条记录的写在两次查看之间开始又完成，各条都认证通过，副本却是两个时刻拼起来的；(c) 索引库 `records.sqlite` 是另一次在线备份，与逐条文件不在同一时刻。离线快照没有这些问题。波 3 换包（上游 278afc70c）后运行记录合成一个 `records.sqlite`，一次在线备份就是一个时刻，(a)–(c) 随之消失；届时 `verifyPrologueNodeStorageContents`（上游已删，没有替代）、认领文件检查（`runtimeWriteInProgress`、`CLAIM` 与跳过规则里的认领正则）、`RUNTIME_SNAPSHOT_ATTEMPTS` 的重拍理由，以及恢复前对运行记录的认证，都要改写或删去（已记进换包清单，R 线评审 issuecomment-7306167848）。

`molis-work home restore --from <备份目录> [--home <Home>] [--json]` 只离线运行：必须取得 Home 写锁（C-12），Host 在运行时拒绝。先核对备份清单的 `home_directory` 等于该 Home 的真实路径、`space_id` 一致（C-11；换机器或换路径是 113-6 的导入，不是恢复），每个路径都是严格相对且不含链接（C-03），哈希与大小都对得上。通过后把完整副本暂存在 Home 内，在 `agent-runtime/.molis-home-restore.json` 写持久日志（含备份目录与清单条目），再逐单元交换（含保留项的目录逐个子项交换），被换下的原内容放进 `<Home>/restore-originals-<op>`；目录权限一律收窄到 `0o700` 以内。中途中断时，所有入口都以 `recovery_required` 拒绝，直到运行 `molis-work home restore --recover` 向前完成（只向前，不回滚）。`--recover` 先核对日志：单元不能是保留项或含着现存保留项的目录，备份目录不在 Home 内，暂存目录在 Home 内；每个尚未换入的单元必须还在暂存区，丢了就从备份目录重新核对哈希后暂存，备份也不在时在动任何东西之前拒绝。所以备份目录要留到恢复完成；中断后它不见了，把同一份快照放回原处再运行 `--recover`。

**恢复就是换回快照：** 恢复就是换回快照（用户 2026-12-01 裁定）：快照之后新增、修改、删除、撤销的一切（记忆的删除与停用、候选的清除、授权的撤销与新给、归档）都回到快照时的样子，删掉的记忆会回来，撤销的授权会回来，之后新给的授权与新加的内容会消失；跨设备与合并两边变化归以后的服务端同步。命令在开始前用白话说这一点。没有删除记录、没有恢复后的重做。

**版本：** 清单的每个库记 `user_version`。恢复在暂存之前核对快照里的每个库，对照的是这个版本登记的基线，不是 Home 现在有什么：`homeStores()` 登记的库须是基线的版本，表集合与基线完全相同（带空间绑定表时连它一起），每张表结构一致；分区主库（项目的与个人空间的）须带齐项目基线的每张表且结构一致（插件的表在其上）；Home 的每一块（`HOME_BLOCKS`：`home/home.db`、`observation/observation.db`）没有版本、不看 `user_version`，与打开时同一处比较（`homeDatabaseMismatch(块, …)`）：快照里有的登记表须与登记结构一致；登记了而快照里没有的表不算不一致（打开时建）；没人登记的表原样带回、不拒（主人删掉的表留在盘上，没人读它）。其余的库（插件自己的库、目录库）没有登记基线，恢复前只和 Home 里同一路径的现有副本比较版本和两边都有的表；Home 没有它、或现有副本读不出时不比。这类库形状不对时恢复照样换回，之后由它打开时自己的基线检查拒开（报错、不静默用错格式），不在恢复时预判。不一致就以 `host.home_restore.version_mismatch` 整次拒绝，Home 一个字节不动（开发前阶段零迁移，不升级旧快照）。快照写出前对自己的副本做同样的核对，登记库不对就不写快照。

**分区在该在的位置（S-personal-partition-reserved）：** 快照与恢复都核对每个 Home 的分区：`projects/personal` 下不得有任何东西（个人空间只在 `personal-space/`）；目录库列出的每个未回收分区在快照里都有主库，每个主库的根是它自己的分区，每个分区库都有它分区的主库；个人空间总是目录库的一行，所以有个人空间的库就必须有能读的目录库、且个人空间在其中。目录库没列的项目库宿主从不打开，照原样备份、照原样换回。

**加密内容先认证（S-12）：** 恢复在暂存之前，用本 Home 现在的密钥认证快照里的 vault（`inspectSealedSecretsSnapshot`）、证据正文（`inspectEvidenceContentSnapshot`）与助理运行记录（`verifyPrologueNodeStorageContents`）；密钥从不随快照走、也不另造，认证不过就整次拒绝。

**链接：** 快照拒绝 Home 里的符号链接、硬链接与特殊文件；恢复拒绝快照内容里的链接与硬链接（S-11）。

**换下来的原内容：** 放在 `<Home>/restore-originals-<op>`，不自动删；恢复结束时报告位置与大小。`molis-work home originals` 列出每一份（多次恢复各自一份），`molis-work home originals --remove <名字>` 只清那一份，由人明确执行。

测试：`tests/security-invariants-home-backup.test.ts` HB-01..HB-16（C-03 路径、链接、哈希不符、C-12 忙、C-11 他处 Home、C-02 凭据不复制且未知条目拒绝、中断交换的恢复、记忆/候选/授权换回快照、保留设备状态的往返与原内容的列出和清理、目录权限收窄、暂存丢失时 `--recover` 重新暂存或拒绝、伪造日志拒绝、运行记录没写完时重拍或拒绝、存储版本不一致拒绝、快照之后才有的客户端凭据与受管工具移进原内容且该客户端拿不到任何东西、加密内容认证不过拒绝、账号 Home 的备份与恢复），`tests/security-invariants-personal-partition.test.ts` UPP-33（分区）。用法见 [CLI 与开发](../cli-and-development.md#home-备份与恢复)。

下表按类别列出 Home 里有什么，仅供阅读，不是备份策略；逐项登记以 `homeStores()` 为准，不另列静态名单。

| 类 | 成员 | 说明 |
| --- | --- | --- |
| A 目录与项目 | `projects/catalog.db`、全部 `projects/<id>/molis-work.db`，以及每个分区 `libraries/` 下的分区独立库 | 目录库（现为 v1）按 Home 与 project_id 推导项目库位置；恢复只回到原 Home 路径 |
| B 会话（旧 Sessions，已下线） | `sessions/sessions.db`、`sessions/content/blobs/`、`sessions/content/content.key` | 退役目录不再登记；旧 Home 整体搬开后保留，不改旧 key、不删除 |
| C Agent 与记忆 | `agent-runtime/`（`records/`、`checkpoints/`、`storage.key`）、`memory/memory.db`、`assistant/assistant.db`、`agent-definitions/`、`agent-declarations/` | 记忆正文在 Prologue 条目，账本在 `memory.db`；Git 操作的细节文字自第 109-2 批起在 Git 插件自己的私有存储里 |
| D 凭据 | `security/secrets.json`、Keychain 里的主密钥（没有 Keychain 时是 `security/secrets.key`）、`security/evidence*/`，以及存 `credential_ref` 的 `connectors/connectors.db` 和目录库的 `model_providers` | 引用与密文必须配对；主密钥不在 Home 里 |
| E 个人内容 | 3.3 的个人插件库、`lingguang/imports/`、`shelf/`、`characters/`、`home/`（`home.db` 里的主线与首页表）、`server/`（讨论库 `server.sqlite`，带 `-wal`、`-shm`；当前 v1 库的邀请只存哈希，仍含私人正文，见 3.4）、`placement/`、`functions/`、`context-onboarding/`、`external-sessions/` | 彼此独立；按 `project_id` 分区的行引用 A 里的项目 |
| F 配置 | `config/` 里的 `onboarding.json`、`project-arrival.json`、`ui-locale.json`、`mcp-tools.json`、`desktop.json`，`interface/state.json`、`runtime-integrations/`、`runtime-config-backups/`、`browser/sites.json` | 很小，授权类的丢了不能凭空重建；恢复时随快照换回 |

`releases/`、`bin/`（可重装），`search/`、`cache/`（可重建）和所有锁与暂存不是需要保存的内容；缓存、锁与 SQLite 侧车在备份里直接跳过。

浏览器 profile 里是登录态，恢复后若缺失就重新登录；`browser/sites.json` 的站点授权与其他授权类一样随快照换回。`directory-access/bookmarks.json` 含目录授权能力，随 Home 快照复制、恢复时换回，不能当普通配置导出、刷新或伪造授权；OS 不接受时由用户重选，Home 外 AppData 不复制。受管 CLI 的 `.home` 含独有配置和登录文件，同样不复制、原地保留。预留的 `backups/` 没有现行 owner；若非空，不能默认为派生缓存。

## 8. Home 之外的状态

| 位置 | 内容 | 代码 |
| --- | --- | --- |
| macOS Keychain，服务 `com.molis.work.feed.secretstore`，账户 `install-master-key` | `security/secrets.json` 的主密钥；环境变量 `MOLIS_WORK_ENCRYPTION_KEY` 或 `security/secrets.key` 可代替 | `packages/storage/src/adapters/file-secret-store.ts:62-63`、`:134` |
| `~/Library/LaunchAgents/com.molis.work.web.plist` | 常驻 Web 服务 | `apps/local-host/src/installer/web-service-platform.ts:35`，标签 `installer/web-service-contract.ts:2` |
| 用户 Runtime 的配置与 Skill 链接：`~/.claude.json`、`~/.codex/config.toml`、`~/.config/opencode/opencode.json`、`~/.pi/agent/mcp.json`、`~/.grok/config.toml` | 经用户确认的 Runtime 接入写入。改名前写下的 MCP 条目指向 `bin/goalboard-mcp`；真实 Home 上 2026-10-07 已改指 `bin/molis-work-mcp`（第 10 节） | `apps/local-host/src/installer/runtime-config-adapters.ts:11-90` |
| `~/.goalboard` | 指向 `~/.molis-work` 的符号链接，2026-09-13 建（改名前的 Home 路径）。当前 main 里没有任何代码引用 `.goalboard`；它让旧 Runtime 配置里的 `~/.goalboard/bin/goalboard-mcp` 还走得到 Home 里的启动脚本（第 10 节） | 无，旧安装留下的，不是当前代码建的 |
| 应用数据目录下的 `directory-access/bookmarks.json` | 没设 `MOLIS_WORK_HOME` 时的目录授权书签 | `apps/desktop/adapters/tauri/src/context_directories.rs:109-125` |
| 用户授权的工作区目录 | 项目绑定的外部目录，不归 Molis Work 备份 | `docs/installation.md` 离线备份一节 |
| 插件开发状态目录（调用时给定的 `state_directory`） | 标记文件 `.molis-work-plugin-development.json` 加 `development.db` | `apps/local-host/src/local-plugin-development.ts:10-20` |
| macOS Keychain（其他系统是各自的系统凭据库），服务 `lark-mcp`，账户 `encryption-key` | 飞书/Lark MCP 连接器的包（`@larksuiteoapi/lark-mcp`）给自己的令牌存储文件加密用的 AES 密钥。**只在 `keytar` 已构建时才有，即 npm 归档路径**：装好后连接器每启动一次子进程就读这一项，没有就生成一个写进去，与是否保存登录无关。仓库检出、Home release、桌面安装包里 `keytar` 不构建，加载失败被包自己接住，不碰钥匙串。不受 `MOLIS_WORK_HOME` 约束，不联网，卸载不删。用户 2026-10-10 决定接受（`specs/archive/repository-anti-corruption/spec.md` §1，说明在 `docs/installation.md`「npm 路径上的飞书/Lark 连接器」） | 读写在 `node_modules/@larksuiteoapi/lark-mcp/dist/auth/utils/storage-manager.js:74-78`，名字在 `dist/auth/config.js:6-7`；Molis Work 一侧只是按 catalog 集成的声明用 `apps/local-host/src/stdio-mcp-launch.ts` 起这个子进程 |
| `~/Library/Application Support/lark-mcp-nodejs/`（其他系统是 `env-paths` 的用户数据目录） | 同一个包的数据目录。**同样只在 `keytar` 已构建时才建**（`keytar` 读写成功之后）。令牌存储文件 `storage.json` 只有该包自己的登录或保存令牌流程才会写，Molis Work 用环境变量传令牌，不触发，所以通常只有一个空目录。不受 `MOLIS_WORK_HOME` 约束，卸载不删 | `node_modules/@larksuiteoapi/lark-mcp/dist/auth/utils/storage-manager.js:87-91`，路径常量 `dist/utils/constants.js:10`、`dist/auth/config.js:8` |
| `~/Library/Logs/lark-mcp-nodejs/`（其他系统是 `env-paths` 的用户日志目录） | 同一个包的日志目录，`lark-mcp-<日期>.log` 追加告警和错误，包自己只留最近 7 天的文件。**不限于 npm 路径、与 `keytar` 无关**：包一加载就建这个目录，仓库检出、Home release、桌面安装包和 npm 归档都一样；连接器子进程的环境里有 `HOME`，写的是用户真实的目录。不属于用户 2026-10-10 决定的那两件事，作为事实记在这里和 `docs/installation.md` 同一小节末尾。不受 `MOLIS_WORK_HOME` 约束，卸载不删 | `node_modules/@larksuiteoapi/lark-mcp/dist/utils/logger.js:21-25`（建目录）、`:26-49`（清 7 天前的）、`:97`（导入时就实例化），路径常量 `dist/utils/constants.js:10` |
| 用户其他 Agent 的目录：`~/.claude`、`~/.codex`、`~/.cursor`、`~/.grok`、`~/.config` | 角色导入只读扫描，不写 | `apps/local-host/src/character-import-discovery.ts:86-100` |

## 9. 卸载覆盖

`uninstall --purge-user-data` 删除的路径：`homeStores()` 登记的每一项（`installer/uninstall.ts` 的 `purgeDataPaths` 只读登记，不再手列；决定 #20「清除覆盖所有登记的库」）。现行条目以 `apps/local-host/src/home-stores.ts` 登记为准（退役 Sessions 不再登记）：`projects/`、`personal-space/`、`outputs/`、`logs/`、`backups/`、`shelf/`、`upgrade/`、`spaces/`、`storage-space.json`、`plugin-packages/`；宿主的库 `plugin-runtime`、`plugin-libraries`（装进来的插件的库账本，账本里每个库名的目录也一起清）、`assistant`、`placement`、`agent-definitions`、`agent-declarations`、`connectors`、`web-search`、`context-onboarding`、`plugin-originals`、`conversation-attachments`、`plugin-directories`；模块的 `functions`、`artifacts`、`characters`、`sync`；主线与平台服务的 `mainline`、`interface/`、`memory`、`knowledge`、`observation`、`blueprints`、`evaluation`、`external-sessions`、`due-registry`、`evidence`、`person-settings`、`search`、`security/`；讨论库 `server/`；分区独立的插件库随 `projects/`、`personal-space/` 一起删；`agent-runtime/`、`runtime/`（`CONNECTOR_TOOLS_HOME_STORE`）、`runtime-config-backups/`、`runtime-integrations/`、`runtime-integration-attempts/`、`browser/`、`computer/`、`plugin-files/`、`cache/`、`git-operation-details.json`、`config/` 里属于人的 `native-session-token`、`onboarding.json`、`project-arrival.json`、`ui-locale.json`、`automation-offers.json`、`automation-recommendations.json`、`mcp-tools.json`、`mcp-client-credentials/`、`external-mcp-tools.json`、`connector-mcp-tools.json`、`external-mcp-actions.json`、`connector-mcp-actions.json`、`plugin-publisher.json`、`desktop.json`，宿主这一次运行的 `run/`，以及 `directory-access/`。普通与 purge 都会删安装器自有的程序文件：当前 3 个启动脚本、`config/installation.json`、有效的 `config/web-control-token`、符合当前完整 release 元数据形状的 `releases/*`（`installer/uninstall-files.ts`）。清完后只有 `config/`、`bin/`、`releases/`、Home 本身是空目录时才会删（`installer/uninstall.ts`）。

测试覆盖到哪里：

- `tests/uninstall.test.ts` 的 purge 用例写死 4 个目录（`images`、`jelly`、`todo`、`functions`），另放一份 `server/server.sqlite` 加 `-wal`、`-shm`。它断言：这些条目和 `runtime-config-backups/` 在 purge 计划里；确认数不对时被拒绝、项目库文件和讨论库还在；确认后讨论库没了、状态是 `purged`、Home 目录整个没了。同文件的普通卸载用例断言 `server/` 不在计划里、确认后讨论库还在。
- 同一个 purge 用例还往本表登记的其余条目（宿主的四个库、`agent-runtime/`、`security/`、`browser/`、`cache/`、`directory-access/`、`runtime-integration-attempts/`、`config/` 里属于人的五个文件）各放一份内容，断言它们都在计划里，并以 Home 目录整个没了证明一件不留。
- 登记的每一项由另一个文件盖到：`tests/personal-plugins-review-fixes.test.ts` 用 `deepEqual` 钉死登记的路径，再按登记往每一项写内容（库写库文件，`.json` 写文件，其余目录里放一个文件），断言每一项都在 purge 计划里、确认后都被删。新的条目只要登记，就进清除与这条用例；钉死的名单要在同一个 PR 里改。
- 讨论库的登记另有一条用例：`tests/im-local-project.test.ts` 启动本机的讨论挂载（`apps/local-host/src/im-server.ts`），断言它在 Home 里只写出 `server/server.sqlite`，且 `server` 已登记；挂载以后改写到别的目录，这条用例会红。

purge 之后仍留下的（由代码推出，没有在真实 Home 上试过）：

- 原先漏掉的 10 个一级条目（`agent-definitions/`、`agent-runtime/`、`assistant/`、`browser/`、`cache/`、`characters/`、`feed/`、`git-operation-details.json`、`placement/`、`plugin-builder/`）与 `config/` 里属于人的 JSON 已在 C-05（2026-10-15）补进清除范围。`plugins/` 没有现行代码拥有（真实 Home 里是已删的实验插件留下的，第 10 节），不在清单里。
- Keychain 里的主密钥不在 Home 里，purge 不碰它。
- `bin/` 里改名前的启动脚本不在清单里，其中 `bin/goalboard-mcp` 仍有在跑的进程用它，手工清理前要先核对（第 10 节）；改名前的 `releases/goalboard-*` 会被当成冲突（第 10 节）。
- Home 之外的飞书/Lark 连接器状态（第 8 节的三行：钥匙串里的 `lark-mcp` 一项、`lark-mcp-nodejs` 数据目录、`lark-mcp-nodejs` 日志目录）：`uninstall`（含 `--purge-user-data`）只处理 Home 里的路径和安装器自有的程序文件，没有任何代码碰这三处，所以卸载之后它们都还在。日志目录在所有安装路径上都会有；钥匙串项和数据目录只在 npm 归档路径（`keytar` 已构建）上有。清理要用户自己动手，且先想清楚：钥匙串里的密钥是该包给它自己的令牌存储文件加密用的，删掉它会让该包用自己的登录流程存下的令牌读不出来，Molis Work 不依赖这个文件。

## 10. 真实 Home 的孤儿与残留（2026-10-07）

一台开发者机器上真实 Home（`~/.molis-work`）的一级条目 41 个，只读列出（`ls -A`、`find -maxdepth 3`、`stat`、`du`），没有打开任何库或数据文件（读过一个启动脚本，见开头第二条）。37 个条目对应上面的行；下面 4 个一级条目和 8 处目录内残留，当前 main 里没有任何代码拥有：对这些名字在 `apps packages modules plugins horizontal server scripts tooling skills` 里 grep，都是 0 处引用，Home 根目录的 `catalog.db`、`molis-work.db` 则没有任何代码打开 `<home>/` 下这两个名字。`plugin-builder/<project_id>/model/` 的名字太泛，没有按名字 grep，改查了创建它的代码是否还在。

| 条目 | 看到的 | 为什么说没有 owner |
| --- | --- | --- |
| `catalog.db`、`molis-work.db`（Home 根目录） | 各 0 字节，2026-09-17 | 目录库在 `projects/catalog.db`（`apps/local-host/src/project-catalog.ts:246`），项目库在 `projects/<id>/`。[推断] `molis-work.db` 来自相对当前目录的默认库路径 `.molis-work/molis-work.db`，在 `$HOME` 下运行时正好落在这里。这个默认值已删（W2-04）：CLI 的 `--db` 与管理 MCP 的 `database_path`（或环境变量 `MOLIS_WORK_DATABASE`）必须明确给出，没给就报错，不再按当前目录猜；这两个 0 字节文件本身仍在真实 Home 里，要等真实 Home 的清理（决定 #21）。根目录的 `catalog.db` 来源没有查清 |
| `maintenance-3-replaced/` | 约 1.9 GB，2026-10-07；`home/`、`projects/`、`alchemist/`、`maintenance3-report.json`；`home/` 下有 `assistant`、`connectors`、`form`、`memory`、`config`、`sessions`、`feed`、`functions` 的副本 | 2026-10-07 真实 Home 维护留下的被换下的库，不是产品功能。它在 Home 里面，所以任何整份拷贝都会带上它，包括其中 `feed` 的副本 |
| `agent-drafts/` | 空目录，2026-09-25 | 写它的代码在 `8074b30c`（2026-09-28）删除 |
| `alchemist/alchemist.db` | 约 40 KB，2026-09-22 | 旧的 Alchemist 演示库，没有代码打开；整个 `alchemist/` 目录在第 44B 批之后都没有 owner。2026-11-24 已按用户决定删除（V15） |
| `images/.runner-lock.db` | 一个文件 | 旧版 Images 的锁文件；`b98cf812` 加入，`703bf122`（2026-10-05）删除 |
| `images/runners/` 里的文件 | 92 个 `.db` 加 92 个 `-journal`，合计约 46 KB，2026-09-25 到 09-27 | 目录有 owner（`plugins/native/images/src/store.ts:53`），当时文件没人回收：`releaseLocks` 只删 `.db`，`recoverInterrupted` 只回收“有 running 任务的 owner”的文件。W2-04 已改：`recoverInterrupted` 现在连 `-journal` 一起删（实际遗留的是空 `.db`，SQLite 自己在加锁探测时就丢掉它的 journal；`.db` 里有数据而 journal 头是零的那种，只有这一步删得掉），启动时再扫一遍整个目录（`reclaimRunnerFiles`，`:88`）。这些遗留文件会在真实 Home 的 Images 服务装上新构建后的第一次启动时被清掉，不需要手工处理 |
| `cognia/runtime/runs/<uuid>/` | 9 个，各有 `records/`、`leases/`、`storage.key`，2026-09-24 | 以前每次 Cognia 运行一个 Prologue 存储根；代码在 `8074b30c` 删除。每个里有一个 `storage.key`，是没有 owner 的密钥材料 |
| `bin/goalboard`、`goalboard-mcp`、`goalboard-web` | 各约 1 KB，2026-09-13 | 改名前的启动脚本。`CURRENT_LAUNCHER_NAMES`（`installer/home-contract.ts:26`）只有 `molis-work*`，卸载不会删它们。**但 `goalboard-mcp` 还有人在用**：它读 `config/installation.json`，启动当前 release 的 `dist/mcp/server.js`；核对时（2026-10-07 21:35）有 4 个 `node ~/.goalboard/bin/goalboard-mcp` 进程在跑，启动于 19:21 至 19:28，[推断] 是配置改指之前启动的 Runtime 会话。Claude Code、Codex、Grok 三个配置的 MCP 条目现在都指向 `~/.molis-work/bin/molis-work-mcp`（`grep -o` 核对；opencode、pi 的配置文件不存在），Codex 配置里只剩一条 `.goalboard/releases/goalboard-0.1.0/dist/mcp` 的目录信任条目。所以这三个脚本和第 8 节的 `~/.goalboard` 符号链接，要等没有配置指向、没有进程在跑之后才算残留；在那之前清理会让还在用旧条目的客户端起不来 |
| `releases/goalboard-0.1.0` 至 `goalboard-0.2.0` | 11 个目录，约 1.7 GB，2026-08-24 到 09-12 | 改名前安装的版本。当前安装器只认 `molis-work-home-install-v1`（`installer/home-contract.ts:3`、`installer/uninstall-files.ts:41-48`），`INSTALLER_ID` 在 `9824f6e6`（2026-09-15）改名时换了值，所以 [推断，`release.json` 没打开] 卸载会把它们报成冲突并停止 |
| `plugin-builder/<project_id>/model/` | 3 个项目目录里有 2 个有，2026-09-26 至 09-27；里面共 4 个 `studio.<uuid>/`，没有打开 | 目录属于 plugin-builder（6.2），但当前没有任何代码创建 `model/`。写它的代码（`join(root, 'model', pluginId)`，生成插件做模型调用的工作目录）在 `8074b30c`（2026-09-28）删除，所以它是残留，不是 plugin-builder 现在拥有的子目录 |
| `projects/<id>/goalboard.db-wal`、`goalboard.db-shm` | 15 个项目目录里共 30 个文件，WAL 合计约 21 MB，2026-09-11 到 09-13；`goalboard.db` 本体在整个 `projects/` 下 0 个 | 项目库现在叫 `molis-work.db`（`packages/storage/src/adapters/local-security-paths.ts:8`）。[推断] 改名前的残留。注意：WAL 里可能有尚未并入主文件的提交，改名时是否已并入没有查清，清理前要先核对 |

属于 owner 但值得注意的：`agent-runtime/checkpoints/` 有 1622 个文件，仓库代码里没有保留期限 [未核对 SDK 内部是否清理]；`agent-runtime/.molis-runtime-owner.db-journal` 是锁库旁一个 512 字节的残留日志（2026-10-01，持有进程被杀的痕迹）。没有核对 `projects/` 下的目录和目录库里的项目是否一一对应，那需要打开 `catalog.db`。

## 11. 已知缺口，与怎样维护这张表

缺口（按处理它的路线图条目）：

- `materials/` 已随第 112 批删除本机语音转写而不再使用：没有代码创建或读写它。旧 Home 里留下的 `materials/models/` 不迁移、不清理，可以手动删除；`homeStores()` 保留一条只排除、不建目录的登记（卸载时清除），让带着它的旧 Home 照常备份，第 90 批 v1 封板时删除（`CONTRACT-CHANGES.md`「当前保留机制」）。

- Home 存储已有单一登记（W4-11）。登记只认 owner 声明的条目，没有门禁去找代码里**没登记**就写进 Home 的新目录；这一点仍靠评审、本表和上面几条用例（讨论挂载那条用例的写法可以照搬到别的入口）。
- 共享日志表 `events`、`idempotency_records` 的跨 owner 语句已清零：Goals 与 Governance 两个模块改用宿主注入的日志端口（PG-094 S9-1），`shared` 两条登记已删。其余跨 owner 直接 SQL 已由 W2-06 清零并有门禁。
- 备份是 `home snapshot`（Host 运行时在线、否则离线，第 7 节）；恢复是离线命令 `home restore`，要求 Host 未运行。
- W5-17 真实维护前的只读清单还须按各项目与 Home 的 Runtime 库分别列出违反 S-75 的安装：宿主保留 ID 或点分段嵌套、unsigned 同/异标签嵌套、不同 pinned key 嵌套及签名与信任不符；输出安装编号、插件号、信任等级与拒绝码，不输出私有数据或密钥。本片只记录后继检查要求，不扫描或改写真实 Home；正常启动重验拒绝并记诊断，既存记录的处置仍需维护窗口授权。
- 旧 `goalboard-*` 的 release 与启动脚本卸载不认，而 `bin/goalboard-mcp` 还有进程在用（W4-11 的清除范围决策）。
- purge 的用例读登记（W4-11），`sessions/`、`shelf/`、`logs/`、`backups/`、`runtime-integrations/` 也在遍历用例里写入再断言被删。`tests/uninstall.test.ts` 仍有一份写死的目录，只是它自己的场景，不再是清单。
- 结构由宿主文件定义的库（assistant、placement、agent-definitions、context-onboarding、connectors、项目库的几段）按“库归 owner 包”看是错放，处理在 W3-06 与 W5-01。

维护：新增、改名或删除 Home 里任何库或文件的改动，在 owner 那里声明（或改 `home-stores.ts` 的宿主条目），并在同一个 PR 里改本表对应的行（路径、owner、版本、备份类、卸载覆盖）、[CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表)与 `tests/personal-plugins-review-fixes.test.ts` 钉死的名单；在 `tests/home-store-baselines.test.ts` 中覆盖干净 v1 初始化、重开与错版／篡改结构拒绝。开发前阶段所有持久化存储保持版本 `1`，改结构直接原地修改 v1 基线。

## 个人分支同步补充

当前 personal 增加 `spaces/`（按账号隔离 Home）、`storage-space.json`（不可变空间归属）、`config/native-session-token`（Local Host 创建、桌面壳读取的本机账号桥接凭据，随用户数据清除，Home 备份不复制）和 `sync/`（策略、设备选择、队列与下载暂存）。同步声明及技术结构通过公共 Runtime 能力接入；不得因同步而扫描任意目录、上传授权、启动停止的插件或维护旧 Home。旧 Work/Sessions 已按主线下线，不登记、不读取或删除其磁盘目录。其他库的 schema 以当前 owner 的完整 v1 基线为准。
