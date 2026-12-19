# Home 数据：库与文件的 owner 表

**开发前阶段（2026-11-26 定，决定 70 / `SLIM-05` / `SLIM-14`）：** 产品尚未对外发布，零存量外部用户、零旧 Home 保留、零数据迁移、零开发金样。Home 级持久化 SQLite 统一收敛为 **4 个块**（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`）加讨论库 `server/server.sqlite`、目录库 `projects/catalog.db`、分区主库 `<partition>/molis-work.db` 与分区插件独立库 `<partition>/libraries/<plugin_uuid>.db`（全线 WAL + `synchronous=NORMAL`）。所有 SQLite 建表采用幂等 `CREATE ... IF NOT EXISTS`，不保留运行期 `user_version` 拒开、`:memory:` 结构比对或原地升级/回滚引擎（`C-11` 空间归属、`C-03` 路径防链接、`C-12` 写锁仍硬守）。

Memory 账本已收口到 `home/home.db`（幂等建表，无运行期版本拒开）。`agent-runtime/records.sqlite` 是 SDK 拥有的 Memory 与运行记录共享库，`agent-runtime/storage.key` 是加密正文密钥；App 不读写其业务 SQL。SDK 清理回执可以多条记录共用同一 DB 路径，不能据单条回执删除整库。

一个 Home（默认 `~/.molis-work`，用 `MOLIS_WORK_HOME` 或入口的 `--home` 改写，解析在 `packages/storage/src/adapters/local-security-paths.ts:19`）下，每个库、每类文件归谁、怎样记版本、要不要备份、`uninstall --purge-user-data` 清不清。

- Home 存储的统一登记（W4-11）：`apps/local-host/src/home-stores.ts` 的 `homeStores()` 列出 Home 里每个有数据的条目和它的 owner，库另带基线；各 owner 在打开它的代码旁声明（类型在 `contracts/platform/plugin-database` 的 `HomeStoreDeclaration`；插件不逐个登记：插件的 Home 库都在宿主登记一次的 `libraries/`，主人文件都在 `plugin-files/`），卸载清除和基线用例都读它（见第 9 节）；它只是 owner 加路径的登记表（库另带基线），不带任何备份策略。整个 Home 的备份与恢复不读这张登记，按目录整体复制（第 7 节）。
- **库不再被登记时的核对：** 删掉或改名一个库时，需同步删除其描述符、本表对应行与 [CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表) 对应行；相关未来 1.0 清理追踪见 [BL-storage-removed-library](../backlog-removed.md)。

## 1. 怎么读

W5-16 A：Home 的排他使用由 storage 的同一 SQLite owner 提供，锁仍为 `agent-runtime/.molis-runtime-owner.db`。Host 在任何业务初始化之前取得它，Agent 借用同一个 owner，关闭全部实际资源后才释放；空闲 Host 也不会给离线操作让出窗口。锁和 SQLite 侧车不是业务数据、不进入备份；离线 `home snapshot`（Host 未运行时）与 `home restore` 复用该 owner，恢复必须持有它（C-12），Host 在运行时拒绝恢复。

`plugin-packages/` 保存本机已安装的软件发行物。整个 Home 备份会复制此目录。插件按唯一 UUID 标识（决定 70 已移除运行期发布者签名与插件版本号），宿主按当前安装记录的插件 UUID 与包摘要核对留存发行包，分区业务库统一存放在 `<partition>/libraries/<plugin_uuid>.db`。

路径从仓库根写起；`installer/X` 指 `apps/local-host/src/installer/X`；一行里以 `src/` 开头的文件，相对这一行前面写出的包目录；`:N` 紧跟在上一个文件后，指同一个文件的第 N 行。Prologue SDK 的文件写作 `node_modules/@prologue/sdk/<路径>`：包本体是 `vendor/prologue-sdk/` 里的 .tgz，里面的文件在 `vendor/` 下找不到；`pnpm install` 后解在 `horizontal/agent-host/node_modules/@prologue/sdk/`（只有 agent-host 依赖它）。

| 列 | 含义 |
| --- | --- |
| owner | 定义这个库或文件的结构、并且是唯一写者的目录。写“宿主”的，结构定义在 `apps/local-host`，宿主是事实上的 owner，这是否合理见第 11 节。 |
| 种类 | SQLite 幂等基线：经 `packages/storage/src/sqlite-baseline.ts` 以 `CREATE ... IF NOT EXISTS` 建表，全线 WAL + `synchronous=NORMAL`；无运行期 `user_version` 拒开或原地升级引擎（`C-11` 空间归属、`C-03` 路径防链接与 `C-12` 写锁仍硬守）。SQLite 自带 meta：如 `projects/catalog.db` 的 `catalog_meta`（校对 owner 与必需表）与可重建派生索引 `search/search.db`。JSON 文件。加密文件。目录。WAL 表示打开时设了 `journal_mode = WAL`，旁边会有 `-wal`、`-shm`；没写 WAL 的是 SQLite 默认回滚日志，旁边可能有 `-journal`。 |
| 版本 | 版本方案和现行版本。 |
| 备份 | 必备份：用户事实或配置，丢了不可再得。密钥：密钥或凭据，必须和它加密的数据取同一时点，不进共享位置与日志。可重建：删了代码会重建。日志：不必备份。前四类是路线图的分类；程序（安装器写入，可由安装包重装）和临时（锁、暂存、残留，从不备份）是本表为了把安装物和锁文件放进同一张表加的。 |
| 卸载 | `purge` 指 `uninstall --purge-user-data`，删除 `apps/local-host/src/installer/uninstall.ts:44-56` 列出的路径。“普通”指不带 purge 的 `uninstall`，只删安装器自有的程序文件（`apps/local-host/src/installer/uninstall-files.ts:15-48`）。“否”表示两者都不碰。 |

## 2. 总览

自 `SLIM-05` 起，Home 级平台与模块 SQLite 全部收敛到封闭的 **4 个 Home 块**（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`：`home/home.db`、`observation/observation.db`、`search/search.db`、`sync/sync.db`），外加 `projects/catalog.db`、`server/server.sqlite`、每分区主库 `<partition>/molis-work.db`、每分区插件独立库 `<partition>/libraries/<plugin_uuid>.db`（所有有状态插件统一用 `databases.partition`，已彻底删除旧插件 Home 独立库与 `plugin-libraries/`），以及 3 种锁库。

| 类别 | 路径 | 说明 |
| --- | --- | --- |
| 4 个统一 Home 块（WAL，`HOME_DATABASE_TABLES`） | `home/home.db`、`observation/observation.db`、`search/search.db`（派生索引，可重建）、`sync/sync.db` | 全部平台与模块 Home 表按 `registerHomeTables` 登记在 `apps/local-host/src/home-stores.ts`，幂等建表，守 `C-11` 空间归属与 `C-12` 事务边界 |
| 目录、讨论与分区库（WAL） | `projects/catalog.db`（`catalog_meta`）、`server/server.sqlite`、`<partition>/molis-work.db`、`<partition>/libraries/<plugin_uuid>.db` | 插件私有业务表与私有 KV（`plugin_private_values`）均落在 `<partition>/libraries/<plugin_uuid>.db` |
| 锁库 | `agent-runtime/.molis-runtime-owner.db`、`images/runners/<uuid>.db`、`security/secrets.lock.sqlite` | 临时互斥锁，不进备份 |

## 3. SQLite 权威库

### 3.1 项目、会话与目录

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `projects/catalog.db` | 宿主；`apps/local-host/src/project-catalog.ts:246-248` 打开，`apps/local-host/src/catalog-schema.ts:11-22` 建表，表归各模块（4.1） | SQLite 自带版本 · WAL · `catalog_meta.schema_version` = 1（`apps/local-host/src/project-catalog-contract.ts` 的 `CATALOG_SCHEMA_VERSION`；含工作目录输入/输出角色、来源链接表与 `project_instruction_settings`），版本不符拒绝（`assertCurrentCatalog`，`apps/local-host/src/catalog-schema.ts:32`） | 必备份。不存项目库绝对路径：由当前 Home 与 project_id 推导（`modules/projects/src/project-paths.ts`）；恢复只回到原 Home 路径（第 7 节，C-11） | purge（`installer/uninstall.ts:46`） |
| `projects/<project_id>/molis-work.db`、`projects/personal/molis-work.db`（每个分区一份） | 宿主；`apps/local-host/src/project-database.ts` 的 `LocalProjectDatabase` 套基线（`apps/local-host/src/project-database-schema.ts`）；文件名 `packages/storage/src/adapters/local-security-paths.ts:8` | SQLite WAL + `synchronous=NORMAL`（`SLIM-05.1` 彻底移除跨库 `DELETE`/`EXTRA` 模式切换与 `pinned_rows` 回滚日志回退），幂等建表，守 `C-11` 空间归属；不含插件业务表或插件私有 KV；发布与引用的四张 `push_*` 表也在这里（第 111 批，归 `horizontal/placement`：个人空间写去向，项目写引用） | 必备份（整个 Home 备份用 SQLite 在线备份复制） | purge（`homeStores()` 登记 `projects/`，含个人空间 `projects/personal/`） |
| `projects/<project_id>/libraries/<plugin_uuid>.db`、`projects/personal/libraries/<plugin_uuid>.db`（按插件 UUID 命名，`SLIM-05.3` 并入插件私有 KV） | 分区独立库：Manifest 写 `databases.partition` 的所有有状态插件（含 Pages、PPT、Form、Dataset、灵光、Workflows、Todo、Issues、Cognia、Images、Jelly、Work Brief、Risk、Coding、Feed、Goals、Inbox、Schedule 及已安装代码包）在每个分区自己一份；同时承载该插件在该分区的私有 KV 表 `plugin_private_values`（`apps/local-host/src/partition-private-storage.ts`），以及声明了成果类型的插件自存固定版本的平台表 `molis_fixed_versions`（`packages/storage/src/fixed-versions.ts`，只由宿主读写，插件的 SQL 碰不到；正文在 `blobs/`）；路径只由插件 UUID 决定（`pluginLibraryFile`），宿主经 `openPartitionPluginDatabase` 按插件实例所在分区打开，统一 WAL + `synchronous=NORMAL` | SQLite WAL · 幂等建表（无版本锁、无升级段） | 必备份 | 删项目时由分区的主人整个删掉（含 `-wal`/`-shm`，`apps/local-host/src/project-deleted-owners.ts`）；不留数据的卸载与放弃保留数据的重装按插件 UUID 逐分区删（不看 Manifest，删前逐分区查链接、有一处就整个拒，`discardPartitionLibraries`，S-91）；purge 随 `projects/`（含 `projects/personal/`） |
| `projects/.staging-<project_id>-<uuid>/` | `apps/local-host/src/managed-project-files.ts:42`：新建项目库时的暂存目录 | 目录 | 临时 | purge（在 `projects/` 内） |
| `projects/.deleting-<project_id>-<uuid>/` | `apps/local-host/src/managed-project-deletion.ts:43-44`：永久删除项目时，先把项目目录改名到这里，清理时删掉（`:128`）。路径由 `modules/projects/src/project-paths.ts` 推导；目录库回执 `project_deletions.staged_directory` 记的路径只认最后一段（S-102） | 目录 | 临时（进程在中途被杀时，这里是用户已确认删除的项目数据，下次清理按未完成的回执删掉） | purge（在 `projects/` 内） |



Host 在业务初始化前取得 Home 独占写锁（`agent-runtime/.molis-runtime-owner.db`，`C-12`），所有业务库以统一 WAL + `synchronous=NORMAL` 幂等打开（无跨库模式切换，也不存在旧 `recovery/` 跨库恢复引擎）；关闭时待插件扩展进程与业务连接退出后归还写锁。

### 3.2 助理与平台服务（Home 级 4 块统一架构 · `SLIM-05.4`）

全部 Home 级平台与模块 SQLite 表统一收口到 **4 个封闭 Home 块**（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`），在 `apps/local-host/src/home-stores.ts` 的 `HOME_DATABASE_TABLES` 集中登记（不再为各子系统单独建 `assistant/`、`memory/`、`placement/`、`agent-definitions/`、`agent-declarations/`、`connectors/`、`web-search/`、`blueprints/`、`plugin-originals/`、`conversation-attachments/conversation-attachments.db`、`functions/`、`characters/`、`external-sessions/`、`due-registry/`、`person-settings/`、`plugin-runtime/` 独立 SQLite 文件；`conversation-attachments/blobs/` 与 `context-onboarding/journeys/` 等文件目录保留各自登记）：

| 路径 | owner 与包含的登记表组（`HOME_DATABASE_TABLES`） | 种类 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `home/home.db`（Home 块 `home`） | `packages/storage/src/home-database.ts` 统一管连接（WAL + `synchronous=NORMAL`、空闲 30 秒关闭、守 `C-11` 空间归属与 `C-12` 事务隔离）。包含全部 31 组平台/模块业务表：`PERMISSIONS_HOME_TABLES`（`permission_grants`，同时承载原桌面/浏览器站点开关、目录写权与工作委托）、`MAINLINE_HOME_TABLES`（`mainline_*`）、`CONTEXT_ONBOARDING_HOME_TABLES`（`context_onboarding_journeys`）、`PLUGIN_STUDIO_HOME_TABLES`（`plugin_studio_drafts`）、`KNOWLEDGE_HOME_TABLES`（`knowledge_*`）、`EVIDENCE_HOME_TABLES`（`evidence_holds`）、`ASSET_BLOBS_HOME_TABLES`（`asset_blobs`：固定资产正文的摘要、大小、类型、主人、所属对象与所在分区）、`CLOUD_IM_TABLES`（`cloud_im_*`）、`APPEARANCE_HOME_TABLES`（`appearance_selection`）、`CONTEXT_LEDGER_HOME_TABLES`（`context_edges`）、`HOME_PLUGIN_RUNTIME_HOME_TABLES`（`plugin_runtime_installs` 含 `manifest_json` 列、`plugin_private_values`；`SLIM-14` 已删除 `plugin_runtime_release_artifacts`）、`ASSISTANT_HOME_TABLES`（`assistant_*`）、`TEAM_PAGE_DRAFT_TABLES`（`team_page_drafts`、`team_room_drafts`）、`TEAM_PUBLICATION_TABLES`（`team_publications_pending`）、`PLACEMENT_HOME_TABLES`（`placement_titles`）、`AGENT_DEFINITIONS_HOME_TABLES`（`skill_*`）、`AGENT_DECLARATIONS_HOME_TABLES`（`agent_declarations`）、`CONNECTORS_HOME_TABLES`（`connector_*`）、`OUTBOUND_MCP_HOME_TABLES`（`outbound_mcp_state`）、`WEB_SEARCH_HOME_TABLES`（`web_search_*`）、`NAVIGATION_PINS_HOME_TABLES`（`navigation_pins`）、`PERSON_SETTINGS_HOME_TABLES`（`person_settings*`）、`ORIGINAL_FILES_HOME_TABLES`（`plugin_original_files`）、`CONVERSATION_ATTACHMENTS_HOME_TABLES`（`attachments`）、`FUNCTIONS_HOME_TABLES`（`functions`、`function_*`）、`DUE_REGISTRY_HOME_TABLES`（`due_*`）、`charactersStore.tables`（`character_*`）、`PROMPT_HOME_TABLES`（`prompt_*`：本人对提示词的改写、历史、用量，和角色指令的正文）、`BLUEPRINTS_HOME_TABLES`（`blueprint_drafts`、`adoptions`、`adoption_steps`）、`EXTERNAL_SESSIONS_HOME_TABLES`（`external_sessions`、`session_*`）、`MEMORY_LEDGER_HOME_TABLES`（`memory_*`）。插件业务表永不进这里 | SQLite WAL · 幂等建表（无版本锁） | 必备份（删项目经各组 `forgetProject` 清理） | purge（随 `home/`） |
| `blobs/<编号前两位>/<资产 UUID>`（写入中的暂存在 `blobs/.staging/`） | `packages/storage/src/asset-blobs.ts`；固定资产的正文与文件，每个编号只写一次，对应行在 `home/home.db` 的 `asset_blobs`。成果库自己存的版本（`111-3b`）的正文和超过 6 MB 的导入原件也在这里，主人是 `system.artifacts`（`modules/artifacts/src/library-bodies.ts`）。读取只经 `apps/local-host/src/asset-reader.ts` 核对权限后打开（[S-asset-bytes](security-invariants/S-asset-bytes.md)） | 普通文件 · 不可变 | 必备份（先复制各分区库，再 `home/`，最后 `blobs/`，所以库里有记录的版本在快照里必有登记与正文；暂存不带） | purge（`blobs` 已登记）；删项目时按所在分区删行与文件 |
| `observation/observation.db`（Home 块 `observation`） | `OBSERVATION_HOME_TABLES`（`horizontal/observation`：`records`、`evidence_blobs`、`record_evidence`、`coverage`、`coverage_gaps`、`writer_state`），用到评测时才建的 `OBSERVATION_HOLDS_HOME_TABLES`（`evaluation_holds`、`evaluation_hold_records`）与 `EVALUATION_HOME_TABLES`（`horizontal/evaluation`：`evaluation_samples`、`evaluation_runs`、`evaluation_reviews`、`improvement_experiments`、`evaluation_rounds`） | SQLite WAL · 幂等建表（无版本锁） | 必备份（证据快照密封保存） | purge（随 `observation/`；删项目排在最后） |
| `search/search.db`（Home 块 `search`） | 派生全文与总览索引（见第 5 节）：`horizontal/search` 的 `text-index-store.ts`、`overview-index.ts`，`horizontal/knowledge` 的 `cards-store.ts` 卡片分词表 | SQLite WAL · 可重建派生索引 | 可重建（不备份） | purge（随 `search/`） |
| `sync/sync.db`（Home 块 `sync`） | `SYNC_HOME_TABLES`（`modules/sync-replication`：`sync_policy`、`sync_partition_cursors`、`sync_blob_parts`、`sync_payload_modes`、`sync_blob_uploads`、`sync_stream_cursors`、`sync_failures`；每个账号子空间内位于 `spaces/<spaceId>/sync/sync.db`） | SQLite WAL · 幂等建表（无版本锁） | 设备绑定状态：Home 备份不复制，恢复时留在原处 | purge（随 `sync/`） |

### 3.3 Home 级插件库（已按 `SLIM-05.2` 彻底删除）

旧插件 Home 独立库与 `plugin-libraries/` 账本已于 `SLIM-05.2` 彻底移除。全部有状态插件（无论内置、创作台生成还是外部安装）均统一使用分区独立库 `<partition>/libraries/<plugin_uuid>.db`（见 §3.1 与 §4.2.1）。

### 3.4 讨论库

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `server/server.sqlite` | `modules/local-collab`；`modules/local-collab/src/database.ts` 的 `openServerDatabase` / `SERVER_DATABASE_BASELINE`；本机由 `apps/local-host/src/im-server.ts` 挂载。右栏讨论的群聊、成员、消息、Thread 与回执都归 local-collab | SQLite WAL · 幂等建表 | 必备份（第 7 节 E 组），有正文与成员事实；`im_rooms.invite_token_hash`、`mw_sessions.token_hash`、`mw_codes.hash` 只存哈希，邀请回执只存安全状态，原令牌不入库。非项目群按令牌的 SHA-256 入群，项目群不开放邀请；原文只留生成时页面内存 | purge（`server` 已登记，普通卸载保留） |

server 库的表：`mw_server_identity`、`mw_members`、`mw_sessions`、`mw_projects`、`mw_access`、`mw_codes`、`mw_commands`、`mw_events`（`modules/local-collab/src/database.ts`），以及 IM 的 `im_rooms`、`im_members`、`im_threads`、`im_messages`、`im_thread_context`、`im_receipts`、`im_read_positions`（`modules/local-collab/src/im/schema.ts`）。

## 4. 共享文件里的表归谁

一个 SQLite 文件里可以有多个 owner 的表。结构由宿主按 owner 导出的建表语句拼出；owner 导出，宿主只拼装。

### 4.1 `projects/catalog.db`（v1，由可信 Home 与 `project_id` 推导项目库路径）

| owner | 表 |
| --- | --- |
| `packages/storage` | `catalog_meta`（`src/catalog-metadata.ts`） |
| `modules/projects` | `projects`、`partition_plugins`、`project_plugin_exclusions`、`project_events`、`project_deletions`、`workspaces`、`workspace_project_memberships`（`is_default` 一列记这个文件夹是不是项目的默认工作目录，每个项目恰好一行为 1；只读 / 可读写开关不在这里，存在统一权限服务的空间授权 `dir:write:<workspace_id>`）、`workspace_source_links`（另一台设备的目录对应到本机哪个文件夹，只在本机、不同步）（`src/repository.ts`），`project_deletion_steps`（`src/deletion-steps.ts`），`project_recycle` 与 `project_recycle_receipts`（`src/recycle.ts`，原项目事实保留，观察时刻不是服务端到期时刻），`project_instruction_settings`（`src/repository.ts` 建、`src/workspace-repository.ts` 读写：项目关读取的开关与本人确认过的默认工作目录；外键随项目删除） |
| `modules/private-work-context` | `runtime_context_bindings`、`runtime_context_binding_events`、`runtime_workspace_defaults`、`runtime_context_setup_requests`、`runtime_context_suggestion_rejections` |
| `modules/context-ledger` | `context_edges` |
| `apps/local-host`（退役表说明） | `goal_desktop_panels`、`goal_desktop_panel_aliases`：已从干净 v1 基线移除，不再建表；现行终端记录归下面的 `plugin_terminal_panels` |
| `apps/local-host` | `model_providers`（`src/model-provider-store.ts`）：模型供应商配置，只存 `credential_ref`；`plugin_terminal_panels`、`plugin_terminal_panel_aliases`（`src/plugin-terminal-panels.ts`）：插件经 `services.terminal` 起的终端记录与运行时会话别名（S-103） |

### 4.2 `projects/<id>/molis-work.db`
当前个人版同步结构在主线平台／插件边界上维护空间归属与技术日志；业务字段仍归原 owner。开发前阶段项目库固定为干净第 1 版基线，改结构直接原地修改基线，零升级段。


基线由各 owner 提供的建表语句组成（`apps/local-host/src/project-database-schema.ts` 的 `PROJECT_DATABASE_BASELINE`）；项目的身份是 `project_root` 的那一行，引用项目的外键指向它。平台可信决定与项目审批规则（`horizontal/permissions`，第 39 批）、项目指导（`modules/projects`，第 44 批）与要求认可（`modules/acceptance`，第 44 批）均在基线里；全部有状态插件（含第 113 批 `113-4 ②` 迁出的 Inbox、Goals、Feed、Schedule）均在各自独立 WAL 分区库 `<分区根>/libraries/<plugin_uuid>.db` 建表，不再向 `molis-work.db` 写业务表（原 `databases.project`、`plugin_project_databases`、`plugin_overview_rows`、共享 `attention_entries`/`attention_events` 与 `schedule_jobs`/`schedule_wakeups`/`schedule_action_bindings` 均已删除）：

| owner | 段 | 表 |
| --- | --- | --- |
| `packages/storage` | `STORAGE_SPACE_SCHEMA_SQL` | `molis_storage_space`（项目库所属同步空间标识） |
| `modules/projects` | `PROJECT_ROOT_SCHEMA_SQL` | `project_root`（一库一行，项目本身） |
| `modules/artifacts` | `ARTIFACTS_SCHEMA_SQL`（`src/repository.ts`） | `artifacts`、`artifact_versions`：成果库（`visibility = 'library'`）与过程项（`visibility = 'internal'`，不进成果库）共用这一对表；建表约束 `visibility = 'internal' OR content_kind = 'reference'` 让成果只能是指向正文的引用，只有过程项在行里存内容（第 111-3b 批） |
| `packages/storage` | `LOCAL_JOURNAL_SCHEMA_SQL` | `events`、`idempotency_records`（共享日志，见 4.5） |
| `modules/context-ledger` | `CONTEXT_LEDGER_SCHEMA` | `context_edges` |
| `modules/attention-resumption` | `ATTENTION_SCHEMA_SQL` | `attention_dispositions`（分区级本人对关注项的处置记录；各插件的关注条目与事件落在各自独立分区库内） |
| `modules/projects` | `PROJECT_GUIDANCE_SCHEMA_SQL`（`src/project-guidance.ts`） | `guidance_entries`、`guidance_revisions`（项目长期说明及其修订，第 44 批从 Goals 接过来） |
| `modules/acceptance` | `ACCEPTANCE_SCHEMA_SQL`（`src/schema.ts`） | `acceptance_subjects`、`acceptance_requirements`、`acceptance_deliveries`、`acceptance_checks`、`acceptance_decisions`（要求与认可，第 44 批从 Home 库搬进项目库），`acceptance_sync_resolving`（同步冲突选择时的临时标记） |
| `packages/plugin-runtime` | `PLUGIN_EVENTS_SCHEMA_SQL` | `plugin_events`、`plugin_event_cursors`、`plugin_event_resolutions`（注：`SLIM-05.3` 起插件私有 KV 表 `plugin_private_values` 迁入各自独立分区库 `<partition>/libraries/<plugin_uuid>.db`，不再写入共享 `molis-work.db`） |
| | `PLUGIN_NOTIFICATIONS_SCHEMA_SQL` | `plugin_notifications` |
| | `PLUGIN_WIRING_SCHEMA_SQL` | `plugin_port_bindings`、`plugin_port_artifact_bindings`、`plugin_input_groups`、`plugin_port_outputs` |
| `apps/local-host` | `MATERIAL_RECENT_USES_SCHEMA_SQL`（`src/material-recent.ts`） | `material_recent_uses`（每个调用方在这个项目里「最近用过」的资料引用，只记引用不记正文；现行干净 v1 基线已不含旧的 `project_browsing_settings`） |
| `apps/local-host` | `PROJECT_REPLICATION_SCHEMA_SQL` | 成果库、过程项及已批准 Studio 例外的项目内复制状态与触发器表（`*_replica_*`） |
| `horizontal/surfaces` | `SURFACE_CORRECTIONS_SCHEMA_SQL`（`src/schema.ts`） | `surface_corrections`（本人对位置中对象的形态、固定和移走选择，不存正文；包含在现行干净 v1 基线内，按 actor 与位置隔离，随项目库备份和删除） |
| `horizontal/surfaces` | `HOME_LAYOUTS_SCHEMA_SQL`（`src/layout.ts`） | `home_layouts`（每人一行的首页排法：块的顺序、隐藏、显示几条、文字块，以及撤销用的上一份；第 113 批首页第一刀，只经个人配置同步到本人自己的设备） |
| `horizontal/permissions` | `PROJECT_APPROVALS_SCHEMA_SQL`（`src/schema.ts`） | `project_review_decisions`、`project_approval_rules`（平台可信用户决定与项目审批规则，第 39 批落入项目库） |
| `horizontal/placement` | `PUBLISHING_SCHEMA_SQL`（`src/publishing-store.ts`；宿主的 `apps/local-host/src/publishing-replica.ts` 的 `publishingLibrarySql` 再加上同步跟踪） | `push_targets`（个人空间记下哪一版发给了哪个项目、撤回与否）、`push_references`（项目收到的引用和当前选的一版）、`push_reference_versions`（这条引用可选的各版）、`push_copy_requests`（另存的重试沿用同一版）；发布与引用（第 111 批，决定 72），插件的 SQL 碰不到 |
| `apps/local-host` | `PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL`（`src/project-runtime-settings.ts`） | `project_runtime_settings`、`project_runtime_setting_receipts`（项目选定的 Agent 运行时及操作回执，仅 `apps/local-host` 读写，Coding 与 Characters 经 `projects.settings.runtime.read` 取） |

项目库的表由这份基线建。安装记录与 `manifest_json` 位于 Home 块 `<Home>/home/home.db`（`plugin_runtime_installs`），项目主库不存安装表；插件私有 KV 与业务表位于各插件自己的分区独立库 `<partition>/libraries/<plugin_uuid>.db`。

### 4.2.1 分区插件独立库 `<分区根>/libraries/<plugin_uuid>.db`

自第 113 批（`113-4 ②`）起，全部有状态内置插件与第三方安装包统一通过 Manifest `databases.partition` 在各自独立 WAL 分区库（`<分区根>/libraries/<plugin_uuid>.db`）建表，并按 `(plugin, partition)` 独立实例化（已删除 `PARTITION_MAIN_GROUP`、`ProjectPluginPlatform`、`databases.project`、`services.project_database`、`services.overview` 与 `services.scheduler`）。总览行写各自库内 `molis_overview_rows`，到期唤醒走 `services.due`，跨插件通知走 `services.notifications.send` 异步投递：

- **Feed**（`plugins/native/feed/src/database.ts`）：`feed_out_rules`、`feed_items`、`feed_materials`、`feed_item_events`、`feed_sources`、`source_events`、`signals`、`signal_revisions`、`signal_events`、`listener_instances`、`listener_deliveries`、`feed_source_runs` 与 `molis_overview_rows`、`molis_attention_entries`。
- **Goals**（`plugins/native/goals/src/project-database.ts`）：`boards`、`goals`、`acceptance_criteria`、`goal_relations`、`goal_trash_records`、`goal_trash_relation_records`、`input_bindings`、`goal_requirement_links`、`goal_event_*`、`goal_tree_*` 及 `molis_attention_entries`。
- **Inbox**（`plugins/native/inbox/src/database.ts`）：`inbox_scene_bindings`。
- **Schedule**（`plugins/native/schedule/src/database.ts`）：`schedule_jobs`、`schedule_wakeups`、`schedule_action_bindings`、`schedule_conversation_tasks`、`schedule_conversation_turns`、`schedule_plugin_reminders`、`schedule_operations`、`schedule_operation_occurrences`、`schedule_pending_notifications` 与 `molis_overview_rows`。
- 以及 Dataset、Form、Pages、PPT、灵光、Todo、Issues、Risk、Coding、Workflows、Images、Cognia 等独立分区库插件。

### 4.3 Sessions（已下线，不在当前 Home 登记）

用户2026-10-30确认删除退役Sessions的技术登记、离线元数据reader、旧夹具与演练。新Home不创建sessions目录。旧数据留在整体搬开的旧Home里，不删除，也不通过现行程序转换。Coding/Prologue当前会话仍由各自owner保存，与这份退役目录无关。重新设计仍是BL-177，本片没有恢复Sessions产品。

Cloud discussion uses the signed-in account's `home/home.db`. The Host registers `cloud_im_links`, `cloud_im_messages`, `cloud_im_threads`, `cloud_im_reads` and `cloud_im_outbox` through `CLOUD_IM_TABLES`. Ordinary uninstall preserves them. Purging the account Home removes them. A room access refusal clears cached shared content and retains the author's pending sends.

### 4.4 `home/home.db`（原独立 Home 子库收口）与 `server/server.sqlite`

见 3.2、3.4。原 `placement`、`assistant`、`memory`、`connectors`、`agent-definitions`、`functions`、`characters`、`blueprints`、`external-sessions`、`plugin-runtime` 等表均已收口至 `home/home.db`（表组清单以 `apps/local-host/src/home-stores.ts` `HOME_DATABASE_TABLES` 为准），`server/server.sqlite` 含 `modules/local-collab` 包的 `mw_*` 与 `im_*`。`modules/context-ledger` 的 `context_edges` 建在目录库、项目库和 `home/home.db`。

### 4.5 共享日志表与跨 owner 直接 SQL 的门禁

规则：一张表只由建它的包读写，别的包要读写就走那个包导出的函数。门禁是 `scripts/gates/table-owners.mjs`（`pnpm health:check` 里跑，没有基线，出现一处就失败）；它从各包 TypeScript 源码的 SQL 字符串里找 `CREATE TABLE` 定出每张表的 owner 包，再找别的包里对这张表的 `SELECT … FROM`、`JOIN`、`INSERT INTO`、`UPDATE`、`DELETE FROM`、`ALTER TABLE`、`DROP TABLE`。读不到的写在门禁文件开头：表名不是字面量的（`FROM ${table}`，Artifacts 的 Repository 从选项取表名、助理清理项目时遍历一个表名数组）、拼接出来的 SQL、非 TypeScript 文件里的 SQL。

- `events` 和 `idempotency_records` 由 `packages/storage` 定义（`src/sqlite.ts`），不属于任何模块或插件自己的声明。storage 自己的 `LocalSqliteJournal` 有完整的日志函数：`eventCursor`、`appendEvent`、`getIdempotency`、`putIdempotency`，都在项目库的同一条连接上，所以模块自己的事务里调用它，事件和它记的事实照样同事务提交。Goals 插件包里的 Goal 与 Governance 存储模块（原 `modules/goals`、`modules/governance-collaboration`）只依赖 `packages/contracts`、没法 import storage，现在由宿主在装配时注入一个日志端口（`GoalsJournal`、`GovernanceJournal`，结构上就是 storage 的那四个函数；Artifacts 用函数注入，做法同类），两个模块里不再有指向这两张表的语句（PG-094 S9-1，`tests/goals-storage-plugin-legal-sql.test.ts`），`tooling/gates/table-owners.json` 里这两条 `shared` 登记已删。
- 一个包新加一句 `CREATE TABLE <别的包已建的表>` 不会让它成为这张表的 owner：同一张表被不止一个包建，必须登记在 `same_name`（表名、建它的包、理由），门禁两头核对。现在没有（原来的两项 `workspaces`、`jobs` 随旧炼金术士在第 44B 批删除）。
- 原先 4 处跨 owner 直接 SQL 已去掉，门禁另量到 2 处，一并改了。都改成 owner 导出的函数：
  - `apps/local-host/src/coding-background-tasks.ts` 读 Coding 的 `coding_sessions`：当时改成 Coding 导出 `listCodingBackgroundSessions`，宿主的路由把它传给跨项目列表。2026-10-21（C4，PG-043）再改：这个文件和导出都删了，Coding 把列表声明成自己的查询 `coding.background.tasks`（`home_aggregate`，`plugins/native/coding/src/home-background.ts`），宿主的 `apps/local-host/src/home-background-tasks.ts` 对每个已打开的项目问这类查询（`apps/local-host/src/home-aggregate.ts`，S-49），不再打开任何项目库、也不认识 Coding。第 108 批（V17）三个文件都已删除：Coding 在写会话的同一事务里经 `services.overview` 写总览行（第 113 批起写在它自己的分区独立库 `libraries/<plugin_uuid>.db` 里，此前写分区主库的 `plugin_overview_rows`），首页经 `apps/local-host/src/home-overview.ts` 只读这些行，休眠分区不唤醒（S-49）。
  - `apps/local-host/src/demo-seed.ts` 更新 Goals 的 `boards`：改用 `setActiveGoal`，所以演示项目的日志里多一条 `board.active_goal_changed`（与用户在界面上设当前目标是同一条路径）。
  - `apps/local-host/src/im-server.ts` 读 `server` 的 `mw_projects`、`mw_members`：`modules/local-collab` 包的 `ContinuityService.projectOwner` 给出项目的所有者。`apps/server/src/main.ts` 的同类 SQL（`mw_access`、`mw_members`、`mw_projects`、`mw_codes`）改成 `Identity.roleOf`、`hasMember`、`memberAccess` 和 `ContinuityService.closeProjectsExcept`。
  - `modules/projects/src/installation-inspection.ts` 读 storage 的 `catalog_meta`：模块只列目录里的项目（`listCatalogProjectsForUninstall`），目录是不是 Molis Work 的由宿主用 storage 的 `LocalCatalogMetadata` 判断。一个没有 `catalog_meta` 表的 `catalog.db` 现在报「项目 catalog 不属于 Molis Work」，以前报「无法安全读取项目 catalog」，两者都是冲突、都挡住卸载。
  - 门禁多量到的：`apps/local-host/src/feed-history-release.ts` 读 Feed 的 `feed_materials` 和 Listener Host 的 `feed_source_runs`：改用 `listFeedMaterialContentRefs`（`modules/feed`）和 `listListenerRunReceipts`（`horizontal/listener-host`）。后者遇到读不出的回执就抛错，不当成没有引用，所以删正文时仍然「证明不了就不删」。2026-10-28（T-001）再改：宿主这个文件随 FI-6 删了，`listFeedMaterialContentRefs` 和 `listListenerRunReceipts` 没有了调用方，也删了。

## 5. 派生库与锁库

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `search/search.db` | `horizontal/search/src/text-index-store.ts:130-146`；同一文件里的总览索引 `horizontal/search/src/overview-index.ts`（`overview_libraries`、`overview_rows`，第 106 批），以及项目资料卡片的字 `horizontal/knowledge/src/cards-store.ts`（`knowledge_card_index`、`knowledge_card_fts`，113-5 ⑥） | SQLite 自带版本 · WAL · `search_meta` 的 `schema` = "1"（`:24`），总览表另用 `overview_meta` 的 `schema` = "1"，卡片字的表不带版本。缺失、损坏或版本不符时清空重建（总览表从各分区库的总览表重读，卡片字从 `home.db` 的卡片重填），这是唯一不拒绝的库 | 可重建 | purge（`search` 已登记） |
| `agent-runtime/.molis-runtime-owner.db` | `horizontal/agent-host/src/adapters/prologue-storage-owner.ts:8`：宿主持有 `BEGIN EXCLUSIVE` 来证明自己是 `agent-runtime/` 的唯一执行者 | 锁库，0 字节 | 临时 | purge |
| `images/runners/<uuid>.db`，旁边 `-journal` | `plugins/native/images/src/store.ts:53`：每个 Images 进程一个锁文件，用来判断“运行中”的任务属于已死进程。进程正常关闭时两个文件都没了（关闭锁连接时 SQLite 回滚并删掉 journal，`releaseLocks` 再删 `.db`）；被杀掉的留下它们，下一次启动时 `reclaimRunnerFiles`（`:88`）把所有能加上独占锁的遗留文件连同 `-journal` 清掉（别的进程持有的、30 秒内新建的、名字不是 `<uuid>.db` 的不动） | 锁库 | 临时 | purge（`images` 目录） |
| `security/secrets.lock.sqlite` | `packages/storage/src/adapters/file-secret-store.ts:86`：跨进程互斥用，从不存密钥 | 锁库 | 临时 | purge |

## 6. 非 SQLite 状态

### 6.1 Agent 运行时、凭据与证据

`security/` 是平台的凭据与证据目录（`HOME_SECURITY_DIRNAME`，`packages/storage/src/adapters/local-security-paths.ts`）。它原来叫 `feed/`，名字是 Feed 的，内容却归平台（BL-b44-feed-home-dir-and-styles，用户 2026-11-21 定）；第 44B 批按 Clean v1 删掉了旧目录的搬家（没有用户，不留兼容），还留着 `feed/` 的 Home 不再被认。Keychain 条目的服务名 `com.molis.work.feed.secretstore` 是存下来的值，冻结不改；证据正文的引用前缀 44B 起是 `molis-work-evidence/`、密钥引用是 `system:evidence:content-key:v1`。

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `agent-runtime/records.sqlite` | Prologue SDK 的 `NodeStorage`（vendored 包 `@prologue/sdk`），根目录由 `apps/local-host/src/agent-runtime-paths.ts:4` 给出（`apps/local-host/src/system-agent-service.ts:48` 传给 Agent 服务）。统一在单一 SQLite WAL 库中保存 SDK 记录（`dispatch`、`io.molis.work~runs`、`~sessions`、`~effects` 等）和宿主记录（`molis-review-decision-<app hash>`、`molis-agent-index-<hash>`、`molis-git-review-<hash>`、`molis-project-work-<hash>`）；工作委托已收口至 `home/home.db` 的统一权限表 `permission_grants`（`capability = delegation:<key>`），不再在 `agent-runtime` 建并行账本；旧版逐文件 `records/` 目录已退役并在快照/恢复时拒绝 | SQLite WAL · 加密正文由 `agent-runtime/storage.key` 密封（无独立旧存储格式版本） | 必备份（经 SQLite 在线备份随快照在同一时刻复制）；记忆条目与加密正文恢复依赖原 `storage.key`（备份不复制密钥，恢复时留在原处） | purge |
| `agent-runtime/checkpoints/` | SDK（`node_modules/@prologue/sdk/dist/host/plugin/node.js:181`）：检查点索引，重启后还在 | JSON 文件 · 无版本 | 必备份（与 `records/` 同一时点） | purge |
| `agent-runtime/leases/` | SDK（`node_modules/@prologue/sdk/dist/host/plugin/node.js:174-177`）：持有者写成 `pid-<进程号>` | 目录 · 无版本 | 临时 | purge |
| `agent-runtime/storage.key` | SDK `node_modules/@prologue/sdk/dist/host/plugin/node-storage.js`（`KEY_FILE`，`:6`）：32 字节，首次以 `wx` 创建，0600 | 密钥文件 | 密钥：丢了 `records/` 里的加密正文读不出 | purge |
| `agent-image-intake/` | `horizontal/agent-host/src/adapters/prologue-images.ts:21`：图片进运行时前的私有中转目录，放在 `agent-runtime/` 旁边（运行时拒绝授权它自己存储里的路径），用完即清空 | 目录 | 临时 | purge |
| `security/secrets.json` | `packages/storage/src/adapters/file-secret-store.ts:82`；`SecretStore` 的密文，含模型 API Key、连接器凭据、MCP 客户端连接凭据（`mcp-client-credential:<客户端编号>`，`apps/local-host/src/mcp-client-credentials.ts`；第 129 批 129-3 起不再有 `config/mcp-client-credentials/` 明文文件）、Feed 证据密钥（`apps/local-host/src/project-catalog.ts:179`、`apps/local-host/src/agent-connector-ports.ts:33`） | JSON，AES-256-GCM 封条 · 文件字段 `version` = 1（`packages/storage/src/adapters/file-secret-store.ts:60`），旧格式拒绝 | 密钥。主密钥在 macOS Keychain，不在 Home 里（第 8 节） | purge |
| `security/secrets.key` | `packages/storage/src/adapters/file-secret-store.ts:134`：没有 Keychain、没有 `MOLIS_WORK_ENCRYPTION_KEY` 时的安装密钥文件 | 密钥文件 · 0600 | 密钥；真实 Home 里不存在，用的是 Keychain | purge |
| `security/evidence/blobs/**` | `packages/storage/src/adapters/evidence-content.ts`：Feed 证据正文，引用形如 `molis-work-evidence/sha256/<hash>` | 加密文件 · 无存储版本 | 必备份，读取要求 `secrets.json`、其原后端主密钥和唯一正文密钥引用 `system:evidence:content-key:v1`；缺钥、错钥或损坏密文拒绝，不另写副本；缺钥时目录里还有正文，就保留旧文件、暂停新写入（Feed 同步先停下说明缺钥），目录为空才在首次保存时建钥（BL-1065） | purge |

### 6.2 文件型状态

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `shelf/catalog.json`、`shelf/catalog.json.lock.sqlite`、`shelf/files/<item>/`、`shelf/jobs/<job>/` | [`modules/shelf` 的目录读写](../../modules/shelf/src/catalog.ts)和[文件声明](../../modules/shelf/src/surface/owner-files.ts)管理这些数据。[桌面适配器](../../apps/desktop/adapters/tauri/src/shelf_http.rs)经 `/api/platform/shelf/` 读取快照中的轮盘设置 | JSON 加文件 · `catalog.json` 的 `version` = 1（[目录结构与版本](../../modules/shelf/src/catalog-shape.ts)；现行条目含偏好回执且不带原件路径） | 必备份 | purge（[安装器清理计划](../../apps/local-host/src/installer/uninstall.ts)） |
| `computer/records/<id>/record.json`、`computer/records/<id>/<序号>.png` | `apps/local-host/src/computer/computer-records.ts`：每一轮用电脑的目标、步骤与回执，步骤的脱敏截图（结束 30 天后删截图，文字留下）。注：桌面操控总开关与允许/禁用应用清单已迁入 `home/home.db` 的统一权限表 `permission_grants`（`apps/local-host/src/computer/computer-settings.ts`），盘上残留旧文件一律忽略（守 `C-09`） | JSON · `version` = 1；截图是文件 | 必备份（截图是屏幕内容，只留在这个 Home 和它自己的备份里） | purge（`computer` 已登记） |
| `browser/profile/` | `apps/local-host/src/browser/browser-host.ts:81`：侧栏浏览器的 Chrome 用户数据目录（`--user-data-dir`，`:147`），含该浏览器里登录过的站点的 Cookie 等登录态。注：侧栏浏览器站点允许/拦截与助理总开关已迁入 `home/home.db` 的统一权限表 `permission_grants`（`apps/local-host/src/browser/browser-surfaces.ts`），盘上残留旧文件一律忽略（守 `C-09`） | 目录（Chrome 自己的格式） | 密钥（登录态）；不在备份范围（第 7 节），恢复后重新登录，不能声称已恢复登录态 | purge |
| `browser/downloads/`、`browser/uploads/`、`browser/browser.pid` | `apps/local-host/src/browser/browser-host.ts:82-83`、`:206` | 目录、PID 文件 | 临时 | purge |
| `outputs/<project_id>/` | `modules/projects`：项目的默认位置（起初就是项目的默认工作目录，人改选别的默认工作目录后仍可留在项目里；也可以关联到别的项目），用户和 Agent 的产物。路径由可信 Home 与 project_id 推导（`modules/projects/src/project-output.ts` 的 `projectOutputDirectoryPath`，读、建、删前都过 `prepareProjectOutputDirectory` 的检查，S-102）；目录库里这一行的 `canonical_path` 是 `project-output:<project_id>`，不存路径。第一次在里面写或运行时才建 | 普通文件 · 无版本 | 设备绑定状态：Home 备份不复制，恢复不动它；要留就自己备份 | 永久删除项目时按人在设置页的选择删或留（选了删是收据里的 `project-output` 一步，`apps/local-host/src/managed-project-deletion.ts`），没问过的入口（MCP、CLI、示例项目、卸载）都留；普通卸载不动；purge 清除，含删项目时留下来的 |
| `plugin-files/<plugin_uuid>/` | 主人文件唯一的路径规则 `<根>/plugin-files/<主人>/` 在 `packages/storage/src/owner-files.ts`（`ownerFilesBase`、包含检查、`preparedOwnerFilesBase`、`removeOwnerFiles`、`stageOwnerFiles`），根由调用方给：插件经 `apps/local-host/src/plugin-sandbox-owner-files.ts` 的 `ownerFilesRoot`（`project_id` 为 null 时是 Home 本身），主人是插件 UUID（一个根里一个 UUID 只有一份安装），条目直接放在里面，插件自己的文件夹第一次写入时才建；平台包用自己的包名作主人（如 `system.shelf`、`plugin-studio`），不能是 UUID 形式。不留数据的卸载经 `removePluginOwnerFiles` 清掉这个插件在 Home 与盘上每个分区里的目录（`ownerFilesRoots`，分区根是链接的跳过）。Home Runtime 里声明 `owner_files` 的插件在 `plugin-files/<plugin_uuid>/`；项目里的在 `projects/<project_id>/plugin-files/<plugin_uuid>/` 随项目走，个人空间里的在 `projects/personal/plugin-files/<plugin_uuid>/`（Images 生成的图片也在这里，按分区各一份，原来的 `images/assets/` 不再有） | 文件目录 · 无版本 | 必备份（插件自己的数据） | purge |
| `projects/personal/plugin-files/plugin-studio/{drafts,builds}/<build_uuid>/` | `horizontal/plugin-studio/src/drafts.ts`：插件创作台的草稿源码与构建产物，属于本人、不属于项目（113 K2）。主人是平台包名 `plugin-studio`，经 `ensurePlatformOwnerFilesBase` 取目录（安装 ID 形式的主人名直接拒绝）；删草稿时两处一起删。旧创作台的 `plugin-builder/` 不再登记，也没有代码写它 | 文件目录 · 无版本 | 必备份（随个人空间） | purge（随 `projects/`） |
| `cache/temp/source-*/` | Host 每次拉取仓库来源独占的临时裸仓库，读取结束即清理 | Git 目录 | 可重建 | purge |
| `storage-space.json` | 宿主；`apps/local-host/src/home-stores.ts` 登记：当前 Home 的不可变存储空间归属标识 | JSON · 现行结构 | Home 备份不复制（属 Home 的密钥目录之外的设备绑定状态），恢复时留在原处 | purge |
| `spaces/<spaceId>/sync/device.json` | `modules/sync-replication/src/device.ts`：本机当前账号是否自动同步，绑定 spaceId，不含凭据，不随空间策略上传 | JSON · `version` = 1；未创建表示尚未选择，错版或跨空间拒绝 | 设备同步状态：不进 Home 快照，恢复时留在原处（§7，用户 2026-12-01 定） | purge（`spaces` 目录） |
| `spaces/<spaceId>/sync/sync.db` | `modules/sync-replication/src/database.ts`：空间策略缓存、分区/共同流游标、永久异常隔离与临时接收延迟、附件上传回执和下载暂存；不是附件的第二份业务事实（结构同 3.2 `sync/sync.db`） | SQLite WAL · 幂等建表（无版本锁）；下载暂存按集合隔离且固定本机保护模式，校验后 owner 接收完成清暂存 | 设备同步状态：不进 Home 快照，恢复时留在原处（§7）；不单独跨账号复制 | purge（`spaces` 目录） |
| `characters/runs/character-*/` | `apps/local-host/src/character-native-execution.ts:16-19`：交给外部 Agent 执行时临时写出的角色包 | 目录 | 临时 | purge |
| `context-onboarding/journeys/<journey_id>/{files,texts,notes}/<sha256>` | 宿主；`apps/local-host/src/context-onboarding-staging.ts`：新建项目「来源」一轮的暂存（2026-10-22 起不限份数与大小）——人交来的文件、读出的全文、摘要分批的笔记，各按内容摘要存一份；整理记录只记摘要。项目采用完成后整轮目录删掉；超过 30 天没有继续的整理，宿主启动时与每 6 小时清一次暂存、保留记录（`removeIdleJourneyStaging`） | 文件目录 · 无版本 | 不必备份（采用前的暂存，采用后原件在成果库、全文在 Pages） | purge（随 `context-onboarding` 目录） |
| `lingguang/imports/<sha256><ext>` | 旧版本留下的上传原始副本；现行 `apps/local-host/src/material-home.ts` 不再写，也没有代码读，上传的文件只在内存里提取文字（读取不保存灵光，副本没有读者也没有主人）。旧 Home 里已有的文件可以直接删除 | 文件目录 · 无版本 | 可重建（不会再被读取；删除不影响任何记录） | purge（`lingguang` 目录） |
| `directory-access/bookmarks.json` | `apps/desktop/adapters/tauri/src/context_directories.rs:109-125`：桌面壳保存的目录授权书签。设了 `MOLIS_WORK_HOME` 时在 Home 里，否则在应用数据目录（第 8 节） | JSON · 无版本 | 授权：随 Home 快照复制，恢复时换回快照时的书签；OS 拒绝后须重选；外部 AppData 不复制 | purge |

### 6.3 配置、日志与安装物

| 路径 | owner 与打开它的代码 | 种类 · 版本 | 备份 | 卸载 |
| --- | --- | --- | --- | --- |
| `config/installation.json` | 安装器；`apps/local-host/src/installer/home.ts`；读取先经 `installer/home-files.ts` 核当前完整形状及引用 release 的版本、摘要 | JSON · `schema_version` = 1（`installer/home-contract.ts`） | 程序 | 普通（`installer/uninstall-files.ts`，不符合当前完整形状则冲突并停止） |
| `config/web-control-token` | `apps/local-host/src/web-control-token.ts:6`；缺失时生成 32 字节随机值，0600；桌面壳也读（`apps/desktop/adapters/tauri/src/shelf_http.rs:348`） | 文本 · 无版本 | 密钥，可重建（重建会使旧持有者失效） | 普通（有效时，`installer/uninstall-files.ts:25-29`） |
| `config/native-session-token` | `apps/local-host/src/personal-native-session.ts`（`NATIVE_SESSION_FILE`）：Local Host 创建（0600）、桌面壳读取的本机账号桥接凭据，绝不写入浏览器 cookie、脚本、HTML 或 URL | 文本 · 无版本 | 密钥；Home 备份不复制，恢复时留在原处 | purge（`homeStores()` 登记） |
| `config/web-service.json` | `apps/local-host/src/installer/web-service-platform.ts:36`：常驻 Web 服务的所有权收据 | JSON · `schema_version` = 1（`installer/web-service-contract.ts:54`） | 程序 | 普通（移除服务时随 plist 删，`installer/web-service-operations.ts:110-111`） |
| `config/uninstall.json` | `installer/uninstall.ts:20`：卸载进度收据 | JSON · `schema_version` = 1 | 临时 | purge 成功后删（`installer/uninstall.ts:190`）；普通卸载保留 |
| `config/onboarding.json` | `apps/local-host/src/onboarding.ts:6`：首次引导状态，0600（`:99`） | JSON · `schema_version` = 1 | 必备份（很小） | purge |
| `config/project-arrival.json` | `apps/local-host/src/project-arrival.ts:11`：最近打开的项目与到达状态，0600（`:66`） | JSON · `schema_version` = 1 | 必备份（很小） | purge |
| `config/automation-offers.json`、`config/automation-recommendations.json` | 宿主 `apps/local-host/src/automation-recommender/`（`offers.ts` 与 `preferences.ts`，原独立 `horizontal/automation-recommender` 已于 `BLIND-28` 并入宿主）按用户与项目身份保存已推荐记录、主动建议开关、采用的技能修订与建议偏好；助理工作的撤销入口存于 `home/home.db`（`ASSISTANT_HOME_TABLES`） | JSON · 第 1 版（`schema_version` = 1） | 必备份（排除同名 `.lock.sqlite` 写锁）。采用记录和工作的撤销入口以同一时点备份 | 删项目时清对应项目行，purge 清除 |
| `config/ui-locale.json` | `horizontal/appearance/src/locale-memory.ts`：最后一次用的语言，给没有页面的工作（定时安排、续轮），不决定任何页面的显示；0600 | JSON · `schema_version` = 1（`format.ui.last-locale`）；高版本或读不了时按没有记录读取且不覆盖 | 必备份（很小） | purge |
| `home/home.db`（`outbound_mcp_state`） | `apps/local-host/src/connectors/outbound-mcp.ts`（`OUTBOUND_MCP_HOME_TABLES`）：项目 MCP 和 Home 连接的工具清单、参数合同与服务声明。每台服务的只读信任和每个主体记住的工具只进同库 `permission_grants`，按目标、来源和必填参数形状判断是否沿用。清单不存授权、参数值或凭据 | SQLite 表 · 幂等建表 | 必备份（随 `home/home.db`） | purge（随 `home/`） |
| `logs/web-service.log`、`logs/web-service.error.log` | `installer/web-service-platform.ts:37-38`：LaunchAgent 的标准输出与错误 | 文本 | 日志 | purge（`installer/uninstall.ts:48`） |
| `logs/desktop-host.log`、`logs/desktop-host.log.1` | 桌面 `apps/desktop/adapters/tauri/src/host_log.rs`：桌面拉起的本机服务的标准输出与错误（`BLIND-01`），服务自己追加写；超过 5 MiB 时桌面把内容移到 `.1` 并清空原文件，最多两份；目录 0700、文件 0600，桌面不往里写东西 | 文本 | 日志 | purge（随 `logs/`） |
| `logs/action-calls.jsonl` | `apps/local-host/src/action-call-log.ts`：诊断记录，不存输入输出。每个命令一行，读取只在失败时一行，处理器之前就被拒的调用一行（标「未执行」）；被拒的行与失败的读取只存谁、什么动作、结果与错误码，执行过又失败的命令另存错误信息；每行带这次操作的编号 `call_id`；按调用逐行追加，查询时合并连续相同的结果并保留各次操作的编号；日志随 Home 保存，不按条数淘汰 | JSON Lines | 日志 | purge（`installer/uninstall.ts:48`） |
| `bin/molis-work`、`molis-work-mcp`、`molis-work-web` | 安装器；`installer/home.ts:24`，名字 `installer/home-contract.ts:26` | 启动脚本 | 程序 | 普通（`installer/uninstall-files.ts:31`，改过的启动脚本算冲突并停止） |
| `releases/molis-work-<version>/` | 安装器；`installer/home.ts`，清单 `release.json` 的 `schema_version` = 1（`installer/home-release.ts`）；暂存目录 `.staging-*`。只读当前完整 embedded 元数据，旧形状拒绝；当前元数据的程序文件损坏仍可修复 | 目录 | 程序 | 普通（`installer/uninstall-files.ts`，release 元数据不符合当前完整形状则冲突并停止） |
| `run/presence.json` | `apps/local-host/src/host-presence.ts`：宿主每 60 秒写一次还活着，正常退出写 `stopped_at`；下次启动据此记一段没在运行（`quit`／`crash`），两次之间隔了 3 分钟以上记一段 `sleep`；只留最近 20 段，只有时间、没有内容（resident-runtime-design §3） | JSON · `format.home.run.presence` 第 1 版 | 关于这一次运行的记录，没有业务内容：备份不复制，恢复时原地保留 | purge（`homeStores()` 登记 `run`） |
| `run/expired-seen.json` | `apps/local-host/src/runs-expired-seen.ts`：人在运行面板上对「7 天没处理、已自动跳过」的汇总点过「知道了」时，按主人（项目＋提供方）记的那一刻；各主人只数之后才到期或才记下的，同一份汇总重启后不再说（BL-missed-runs-never-expire）；只有主人键与时刻，没有内容，超过 1000 个主人时丢最旧的键（不按时间丢） | JSON · `format.home.run.expired-seen` 第 1 版 | 关于这台机器上说过什么，没有业务内容（随 `run`） | purge（`homeStores()` 登记 `run`） |
| `run/endpoint.json` | `apps/local-host/src/host-endpoint.ts`：宿主开始监听后写端口、进程号、开始时间，不含令牌，退出时只删自己写的那份；只是指路，桌面（`host_port.rs`）、启动器与命令行读了照旧核身份（S-07、S-14），核不过就当没有（§6，BL-108） | JSON · `format.home.run.endpoint` 第 1 版 | 同上 | 同上 |
| `run/desktop.lock`、`run/desktop.sock` | 桌面 `apps/desktop/adapters/tauri/src/single_instance.rs`：运行中的桌面对 `desktop.lock` 持排他锁（进程结束系统即释放），在 `desktop.sock` 上等同一 Home 的再次启动来请它显示窗口（`BLIND-04`）；没有内容 | 空文件／套接字 | 不备份 | 同上 |
| `config/desktop.json` | 桌面 `apps/desktop/adapters/tauri/src/desktop_config.rs`：设置 › 运行的「关掉窗口后继续运行」、主窗口位置大小与最大化、页面缩放（`BLIND-03`），原子写、0600，宿主不读；每项单独读，没有或读不出的项按默认（继续运行「开」、默认窗口、100%），写一项保留其他项，不看格式版本号（`BLIND-08`）；「登录时启动」以系统的登录项为准，不存在这里（§5） | JSON | 必备份（很小） | purge |
| `runtime-integrations/<runtime>.json` | `installer/runtime-integration-receipt.ts` / `installer/runtime-integration.ts`：Molis Work 往用户 Runtime 配置里写了哪些条目的所有权收据 | JSON · `schema_version` = 1（`format.runtime.integration.receipt`，干净 v1，不含已退役的 `goal-advance` Skill 链接） | 必备份（很小；没有它，卸载无法证明条目是自己写的） | purge（`installer/uninstall.ts:55`）；移除接入时单独删（`installer/runtime-integration.ts:177`） |
| `runtime-config-backups/<runtime>/<plan>.bak` | `installer/runtime-config-backups.ts`：原 Runtime 配置的 owner 引用，完整正文在现有 SecretStore 中密封；公开 `readRuntimeConfigBackup` 明确恢复读取 `{contents, mode}` | JSON · `schema_version` = 1，owner `molis-work-runtime-config-backup-v1`，含 Runtime/plan 身份、`auth_ref` 与原权限 | 必备份，引用与 vault 同点、依赖同 Home 原 master；非法或旧原文条目拒绝 | purge（`installer/uninstall.ts:54`） |
| `runtime-integration-attempts/<plan>-<uuid>.json` | `installer/runtime-integration.ts:342`：回滚记录 | JSON · `schema_version` = 1 | 日志 | purge；真实 Home 里还没有 |
| `backups/` | 没有任何代码写它；只出现在卸载的清除与保留清单里（`installer/uninstall.ts:47`、`:81`） | 保留名，没有内容可分类 | 无 | purge |

MCP 授权当前完整格式固定为 v1，保留 owner 代次、精确动作引用及客户端/范围/权限/启停字段，不在读取时转换旧格式。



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
- 不变量禁止进快照的凭据材料（C-02、S-07、S-12）：`security/secrets.key`、`agent-runtime/storage.key`、`config/native-session-token`、`config/web-control-token`、残留的 `config/casebook.json`、浏览器登录态 `browser/profile`。恢复后这些就是现在这台机器上的样子；快照里的连接或授权若依赖现在已没有的凭据，表现为要重新登录或重新连接。反过来，快照之后才建立的连接，其记录随恢复消失：MCP 客户端凭据是密钥库 `security/secrets.json` 里的密封条目，随密钥库整份进快照、整份换回（主密钥从不随快照走），所以恢复后凭据与 Runtime 接入记录回到同一时刻——快照里有的客户端能连，快照之后才接入的客户端连不上，被换下的密钥库连同它的密封凭据移进这次的 `restore-originals-<op>`；对应 Runtime 要重新接入（[S-mcp-client-credentials](security-invariants/S-mcp-client-credentials.md)）。
- 可再生、可重装或临时的：`logs`、`agent-runtime/logs`、`run`、`bin`、`releases`、`recovery`、`backups`、`browser/downloads`、`browser/uploads`，以及与 `bin`/`releases` 配套的安装记录 `config/installation.json`、`config/web-service.json`、`config/uninstall.json`。
- 这台设备与服务端同步的状态（`sync/`，以及每个账号 Home 里的 `spaces/<id>/sync/`）：这是这台设备与服务端的当前约定，内容回退后的对齐归以后的服务端同步（用户 2026-12-01 定「不退，保持现在的」）。其中 `sync.db` 的 `sync_policy` 与 `sync_payload_modes` 决定哪些内容外发、以什么方式外发，也是外发授权，但不随快照换回，这是「全部按备份」的有意例外：`sync_policy` 只是服务端空间策略的本机缓存（保存时先写服务端，再缓存回执，下次同步还会从服务端刷新），退回旧缓存不会撤回服务端的策略，只会让本机与服务端不一致；`sync_payload_modes` 钉住每个集合已外发正文的本机保护方式，要和已在服务端与队列里的正文一致，退回后会与这些正文对不上（`pinSyncProtection` 会拒绝）。要改外发范围，在恢复后的设置里改，经服务端生效。项目默认位置 `outputs/`（SSC-23）：维持现状，不进备份（用户 2026-12-01 定）。
- 恢复本身用到的：`storage-space.json`（恢复要求空间一致，C-11）、存储锁（C-12）、恢复日志与暂存区、原内容区。

**账号的 Home 同样备份：** `spaces/<id>/` 是登录账号的整份 Home（`space-web-server.ts`），和顶层 Home 一样进快照、一样换回；上面每条规则都按它里面的相对路径照样适用（`within`）：它的密钥与凭据、`sync/`、`outputs/`、`storage-space.json` 与存储锁留在原处，`agent-runtime/`、`security/`、`config/` 只带登记项，它的 MCP 客户端凭据在它自己的密钥库里，照样随密钥库换回。离线快照与恢复也取得每个账号 Home 的存储锁（C-12），不设旧恢复日志锁或 `recovery_required` 门。

**随快照换回的授权类：** 统一 Home 库 `home/home.db`（含统一权限表 `permission_grants`、插件安装表 `plugin_runtime_installs`、服务连接 `connector_*`、出站 MCP 状态 `outbound_mcp_state`）、插件发行物 `plugin-packages/`、目录授权 `directory-access/`、密文 `security/secrets.json`（由本 Home 的原 key 打开）与 Runtime 接入 `runtime-integrations/`。

**只带已知项（`CARRIED_ONLY`）：** `agent-runtime/`、`security/`、`config/` 下只复制登记过的条目，出现别的（改名的密钥、新版本写的凭据文件）就拒绝快照，清单里出现也拒绝恢复。**完全跳过：** 锁、SQLite 侧车、缓存、`node_modules`；恢复时 Home 当前的这些随被换下的内容一起移走。所有路径规则按 NFC 加小写比较（APFS 默认不分大小写）。

**运行记录在同一时刻：** 助理的运行记录是 `agent-runtime/records.sqlite` 一个 SQLite 库，和别的库一样经 SQLite 备份进快照，一次备份就是一个时刻；`agent-runtime/` 下只带 `records.sqlite`、`checkpoints`、`intake`，出现别的（比如旧版逐条记录的 `records/` 目录）就拒绝快照。

`molis-work home restore --from <备份目录> [--home <Home>] [--json]` 只离线运行：必须取得 Home 写锁（C-12），Host 在运行时拒绝。先核对备份清单的 `home_directory` 等于该 Home 的真实路径、`space_id` 一致（C-11；换机器或换路径是 113-6 的导入，不是恢复），每个路径都是严格相对且不含链接（C-03），哈希与大小都对得上。通过后把完整副本暂存在 Home 内再逐单元交换（含保留项的目录逐个子项交换），被换下的原内容放进 `<Home>/restore-originals-<op>`；目录权限一律收窄到 `0o700` 以内（`SLIM-14` 已删除 `.molis-home-restore.json` / `home-restore-guard.ts` / `--recover` 恢复锁引擎）。

**恢复就是换回快照：** 恢复就是换回快照（用户 2026-12-01 裁定）：快照之后新增、修改、删除、撤销的一切（记忆的删除与停用、候选的清除、授权的撤销与新给、归档）都回到快照时的样子，删掉的记忆会回来，撤销的授权会回来，之后新给的授权与新加的内容会消失；跨设备与合并两边变化归以后的服务端同步。命令在开始前用白话说这一点。没有删除记录、没有恢复后的重做。

**基线与结构：** Home 的四块统一库（`HOME_BLOCKS`：`home/home.db`、`observation/observation.db`、`search/search.db`、`sync/sync.db`）与其他 SQLite 库均遵循开发前阶段零迁移（决定 70 / 决定 88 D7，`SLIM-05` / `SLIM-14`）：打开时只保留幂等 `CREATE TABLE IF NOT EXISTS` 建表，不做 `:memory:` 结构比对或整块移走重建（单个 owner 表结构漂移由其自身读写处报错，不阻断 `home.db` 其余 owner 与 `permission_grants` 长期授权），仅严守 `C-11` 空间归属、`C-03` 路径防链接、`C-12` 独占写锁与加密认证。

**分区在该在的位置（S-personal-partition-reserved）：** 个人空间与普通项目统一落盘在 `projects/` 下，个人空间目录为 `projects/personal/`（已取消旧异形目录名）。快照与恢复核对每个 Home 的分区：目录库列出的每个未回收分区（含 `projects/personal/`）在快照里都有主库，每个主库的根是它自己的分区，每个分区库都有它分区的主库；个人空间总是目录库的一行，所以有个人空间的库就必须有能读的目录库、且个人空间在其中。目录库没列的项目库宿主从不打开，照原样备份、照原样换回。

**加密内容先认证（S-12）：** 恢复在暂存之前，用本 Home 现在的密钥认证快照里的 vault（`inspectSealedSecretsSnapshot`）与证据正文（`inspectEvidenceContentSnapshot`）；密钥从不随快照走、也不另造，认证不过就整次拒绝。助理的运行记录不在恢复前认证（SDK 已不提供整库核对，用户 2026-12-02 定「接受少这一道」）：备份清单仍逐文件核大小与 SHA-256，磁盘坏、拷坏都在恢复前拒绝；但连清单一起改过的运行记录会照常换回，之后读到那一条时 SDK 那一次读取报 `STORAGE_ENCRYPTION_UNAVAILABLE`、不给内容，别的记录照常。

**链接：** 快照拒绝 Home 里的符号链接、硬链接与特殊文件；恢复拒绝快照内容里的链接与硬链接（S-11）。

**换下来的原内容：** 放在 `<Home>/restore-originals-<op>`，不自动删；恢复结束时报告位置与大小。`molis-work home originals` 列出每一份（多次恢复各自一份），`molis-work home originals --remove <名字>` 只清那一份，由人明确执行。

测试：`tests/security-invariants-home-backup.test.ts`（C-03 路径与链接、哈希不符、C-12 独占写锁忙、C-11 他处 Home、C-02 凭据不复制且未知条目拒绝、记忆/候选/授权换回快照、保留设备状态的往返与原内容的列出和清理、目录权限收窄、运行记录作为一个 SQLite 库备份、旧版逐条记录目录拒绝、MCP 客户端凭据随密钥库回到快照那一刻、快照之后才接入的客户端拿不到任何东西、加密内容认证不过拒绝、账号 Home 的备份与恢复），`tests/security-invariants-personal-partition.test.ts`（分区归属与 `projects/personal/` 边界）。用法见 [CLI 与开发](../cli-and-development.md#home-backup-and-restore)。

下表按类别列出 Home 里有什么，仅供阅读，不是备份策略；逐项登记以 `homeStores()` 为准，不另列静态名单。

| 类 | 成员 | 说明 |
| --- | --- | --- |
| A 目录与项目 | `projects/catalog.db`、全部 `projects/<id>/molis-work.db`，以及每个分区 `libraries/` 下的分区独立库 | 目录库（现为 v1）按 Home 与 project_id 推导项目库位置；恢复只回到原 Home 路径 |
| B 会话（旧 Sessions，已下线） | `sessions/sessions.db`、`sessions/content/blobs/`、`sessions/content/content.key` | 退役目录不再登记；旧 Home 整体搬开后保留，不改旧 key、不删除 |
| C Agent 与记忆 | `agent-runtime/`（`records.sqlite`、`checkpoints/`、`storage.key`）与 `home/home.db`（`memory_*`、`assistant_*`、`prompt_*`、`skill_*`、`agent_declarations`） | 记忆正文在 Prologue 条目，账本在 `home/home.db`；Git 操作的细节文字自第 109-2 批起在 Git 插件自己的私有存储里 |
| D 凭据 | `security/secrets.json`、Keychain 里的主密钥（没有 Keychain 时是 `security/secrets.key`）、`security/evidence*/`，以及存 `credential_ref` 的 `home/home.db`（`connector_*`）和目录库的 `model_providers` | 引用与密文必须配对；主密钥不在 Home 里 |
| E 个人内容 | `projects/personal/libraries/<plugin_uuid>.db`、`lingguang/imports/`、`shelf/`、`home/home.db`（含主线、角色、放置、判断规则、蓝图、外部会话、插件创作台草稿等表）、`observation/observation.db`、`server/`（讨论库 `server.sqlite`，带 `-wal`、`-shm`；当前 v1 库的邀请只存哈希，仍含私人正文，见 3.4）、`context-onboarding/` | 彼此独立；按 `project_id` 分区的行引用 A 里的项目 |
| F 配置 | `config/` 里的 `onboarding.json`、`project-arrival.json`、`ui-locale.json`、`desktop.json`，`runtime-integrations/`、`runtime-config-backups/`（原浏览器/桌面授权配置已迁入 `home/home.db` `permission_grants`） | 很小，授权类的丢了不能凭空重建；恢复时随快照换回 |

`releases/`、`bin/`（可重装），`search/`、`cache/`（可重建）和所有锁与暂存不是需要保存的内容；缓存、锁与 SQLite 侧车在备份里直接跳过。

浏览器 profile 里是登录态，恢复后若缺失就重新登录；侧栏浏览器站点授权随 `home/home.db`（`permission_grants`）与快照一起换回。`directory-access/bookmarks.json` 含目录授权能力，随 Home 快照复制、恢复时换回，不能当普通配置导出、刷新或伪造授权；OS 不接受时由用户重选，Home 外 AppData 不复制。受管 CLI 的 `.home` 含独有配置和登录文件，同样不复制、原地保留。预留的 `backups/` 没有现行 owner；若非空，不能默认为派生缓存。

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

`uninstall --purge-user-data` 删除的路径：`homeStores()` 登记的每一项（`installer/uninstall.ts` 的 `purgeDataPaths` 只读登记，不再手列；决定 #20「清除覆盖所有登记的库」）。现行条目以 `apps/local-host/src/home-stores.ts` 登记为准：`projects/`（含个人空间 `projects/personal/`）、`outputs/`、`logs/`、`backups/`、`spaces/`、`storage-space.json`、`plugin-packages/`；4 个统一 Home SQLite 块 `home/`、`observation/`、`search/`、`sync/`；`memory-forgetting.json`、`security/`、`server/`、`context-onboarding/`、`conversation-attachments/`、`agent-runtime/`、`runtime-config-backups/`、`runtime-integrations/`、`runtime-integration-attempts/`、`browser/`、`cache/`、`computer/`、`plugin-files/`、`blobs/`（固定资产的正文）、`run/`、`directory-access/`，以及 `config/` 下属于人的配置文件与凭据目录（`native-session-token`、`onboarding.json`、`project-arrival.json`、`ui-locale.json`、`automation-offers.json`、`automation-recommendations.json`、`desktop.json`）；分区独立的插件库随 `projects/`（含 `projects/personal/`）一起删。普通与 purge 都会删安装器自有的程序文件：当前 3 个启动脚本、`config/installation.json`、有效的 `config/web-control-token`、符合当前完整 release 元数据形状的 `releases/*`（`installer/uninstall-files.ts`）。清完后只有 `config/`、`bin/`、`releases/`、Home 本身是空目录时才会删（`installer/uninstall.ts`）。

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

- Home 存储已有单一登记（W4-11）。登记只认 owner 声明的条目，没有门禁去找代码里**没登记**就写进 Home 的新目录；这一点仍靠评审、本表和上面几条用例（讨论挂载那条用例的写法可以照搬到别的入口）。
- 共享日志表 `events`、`idempotency_records` 的跨 owner 语句已清零：Goals 与 Governance 两个模块改用宿主注入的日志端口（PG-094 S9-1），`shared` 两条登记已删。其余跨 owner 直接 SQL 已由 W2-06 清零并有门禁。
- 备份是 `home snapshot`（Host 运行时在线、否则离线，第 7 节）；恢复是离线命令 `home restore`，要求 Host 未运行。
- 旧 `goalboard-*` 的 release 与启动脚本卸载不认，而 `bin/goalboard-mcp` 还有进程在用（W4-11 的清除范围决策）。
- purge 的用例读登记（W4-11），`sessions/`、`shelf/`、`logs/`、`backups/`、`runtime-integrations/` 也在遍历用例里写入再断言被删。`tests/uninstall.test.ts` 仍有一份写死的目录，只是它自己的场景，不再是清单。
- 结构由宿主文件定义的库（assistant、placement、agent-definitions、context-onboarding、connectors、项目库的几段）按“库归 owner 包”看是错放，处理在 W3-06 与 W5-01。

`GET /api/settings/storage`（`apps/local-host/src/web-storage-use.ts`）把每个文件算进恰好一个数。分区目录之外，按分区归属的文件全部列在这里：

| 路径 | 按什么归到分区 | 算进 |
| --- | --- | --- |
| `outputs/<id>/` | 目录名 | 这个分区的产出 |
| `blobs/<编号前两位>/` | `asset_blobs` 的 `partition_id` 与 `owner` | 这个分区里那个插件的固定版本；主人不是插件时算平台部分 |
| `conversation-attachments/blobs/` | `attachments` 的 `project_id` 与 `plugin_id` | 只有一个分区里的一个插件带过的，算它的图片和文件；主人不是插件时算平台部分（助理带的都记在 `personal`） |

其余都在 `shared`。里面有几处也和分区有关，但不拆：`conversation-attachments/blobs/` 里几个主人共用的同一份字节；Feed 证据正文 `security/evidence/blobs/`（同一份正文可以由几个分区一起持有）；写到一半的暂存（`blobs/.staging/`、`projects/.staging-*`、`projects/.deleting-*`、`context-onboarding/journeys/`、正在复制的项目）；Home 级的库（`home/`、`observation/`、`search/`、`sync/`、`agent-runtime/`）按行记着分区，文件只有一份。置物架的 `plugin-files/system.shelf/` 是 Home 级的，本来就没有分区。别的账号的 `spaces/` 和团队空间的 `teams/` 不在任何一个数里。

新增一处按分区存放的文件时，同一个 PR 里在 `web-storage-use.ts` 把它归到分区，并补上这张表；不补就会落进 `shared`。

维护：新增、改名或删除 Home 里任何库或文件的改动，在 owner 那里声明（或改 `home-stores.ts` 的宿主条目），并在同一个 PR 里改本表对应的行（路径、owner、备份类、卸载覆盖）、[CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表)与 `tests/personal-plugins-review-fixes.test.ts` 钉死的名单；在 `tests/home-store-baselines.test.ts` 中覆盖干净 v1 幂等初始化与重开。开发前阶段所有持久化存储保持幂等 v1 基线，改结构直接原地修改基线，零迁移、零运行期版本拒开。

## 个人分支同步补充

当前 personal 增加 `spaces/`（按账号隔离 Home）、`storage-space.json`（不可变空间归属）、`config/native-session-token`（Local Host 创建、桌面壳读取的本机账号桥接凭据，随用户数据清除，Home 备份不复制）和 `sync/`（策略、设备选择、队列与下载暂存）。同步声明及技术结构通过公共 Runtime 能力接入；不得因同步而扫描任意目录、上传授权、启动停止的插件或维护旧 Home。旧 Work/Sessions 已按主线下线，不登记、不读取或删除其磁盘目录。其他库的 schema 以当前 owner 的完整 v1 基线为准。
