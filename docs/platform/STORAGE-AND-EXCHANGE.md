# Storage and Exchange

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：全员有状态插件统一独立分区库 `<partition>/libraries/<plugin_uuid>.db`（WAL + 懒打开连接池，删除 `databases.project` / `databases.home`），平台 Home 69 存储收敛为 4 块内聚存储，合并 Artifact/ProcessItem 与 6→1 Home CAS，删除休眠升级引擎（仅留 ~250L 最小 `C-12` 护栏），备份恢复精简为轻量 SQLite 热备 + APFS `clonefile`（`D-57`），已登录用户断网或登录过期时本机 SQLite 照常可用、只暂停同步（`BLIND-10`）。
> 本文中涉及休眠升级链、`databases.project` / `databases.home.project_rows`、`horizontal/evidence`、重型离线拷贝与演示项目特例的条款仅为过渡期现役记录，将于 `113-4`～`113-8` 随代码同步删改。

## 1. Storage

`packages/storage` 提供 SQLite、Filesystem、Blob、事务、单一现行结构基线（`applySqliteBaseline`，版本不符即拒绝、不就地升级）和备份恢复的技术端口。打开与基线这一层只拒绝、不升级：低版本的库由启动升级过程先升到当前版本（`apps/local-host/src/platform-upgrade-stores.ts`、`packages/storage/src/sqlite-upgrade.ts`，[U1 设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §3、§4）。每个 Module/Plugin 逻辑隔离自己的 Store 与 schema；共享 SQLite 进程不等于允许跨 Store 查询。

- 分区库的打开走 `packages/storage` 的 `openPartitionLibrary`（`<partition>/libraries/<plugin_uuid>.db`，文件名只是插件 UUID，经 contracts 的 `pluginLibraryPath` 与 storage 的 `pluginLibraryFile`；WAL + `synchronous=NORMAL`，`CREATE TABLE IF NOT EXISTS` 式初始化，不带版本与基线）与按键懒打开、空闲即关的 `createLibraryPool`（113-4 ①；库文件与 `-wal`/`-shm` 不许是链接，池按所属 Home 登记、`releaseHeldHomeSqlite` 一并关闭）；旧的 `partitionLibraryPath` 已随第 113 批 S 线删除；`apps/local-host` 的 `openPartitionPluginLibrary` 待 X 线切换后整删（[BL-partition-library-old-open](../../specs/backlog/BL-partition-library-old-open.md)）。
- Module 是表和字段业务含义的 owner。
- Plugin 私有 Store 不能成为其他 Plugin 的查询接口。
- 跨 owner 写入使用本地事务、幂等 Event 和补偿；Durable Outbox 是后续目标（[BL-070](../../specs/BACKLOG.md)）。
- Secret 只存安全引用；日志、Artifact 与普通数据库不保存明文。

### 1.1 数据生命周期规则（2026-09-28 按代码核实）

| 情形 | 业务数据（各 owner 的库） | 派生数据（系统搜索索引） |
| --- | --- | --- |
| Home 隔离 | 每个库跟随打开它的 Home（`openHomeSqliteDatabase(home, name)`、项目库路径由可信Home与project_id推导）；不同 Home 不共享库、密钥或索引 | `{home}/search/search.db` 只属于这个 Home |
| 结构版本 | 每个库只有一份现行结构加版本号：新库一次建好，版本不符拒绝打开、不就地升级；低版本在打开之前由启动升级过程按登记的段先升上去（打开层本身仍只拒绝、不升级，[U1 设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §3、§4；登记在 `apps/local-host/src/platform-upgrade-stores.ts`）。基线库（项目库 `PROJECT_DATABASE_BASELINE`、Pages 等，经 `applySqliteBaseline`）版本在 `PRAGMA user_version`；项目目录库 `projects/catalog.db` 在 `LocalCatalogMetadata`（`CATALOG_SCHEMA_VERSION`）；Session Registry 在 `session_meta.schema_version` | schema 版本不符时清空重建，不做迁移 |
| 备份与恢复 | Home 整体离线拷贝，恢复到一个 Home 目录（目录库不存库路径，W5-17）；加密正文需要原密钥（`tests/home-backup-recovery.test.ts`） | 可随备份一起恢复，也可缺失：下次查询按各来源版本追平或重建 |
| 插件在项目里停用 | 数据保留，动作不可用（`actions.plugin_disabled`） | 该来源的索引内容删除；重新启用后从 owner 数据重建 |
| Runtime 插件卸载 | 安装记录置为已卸载；未要求保留时，Host 删除其私有存储（`retain_private_data` 可保留） | 来源从目录消失后删除其索引内容 |
| 删除项目 | 设置页和 MCP 的 `project_delete` 走同一份 Host 删除服务（有终端还活着就拒绝，释放项目的运行环境，再由目录删除；终端和运行环境在常驻 Host 里，所以 stdio MCP 在有常驻 Host 时转给它做，没有时自己用同一份服务删）。项目库目录暂存后删除并留回执；回执同时为每个登记的数据所有者记一步（`project_deletion_steps`，清单见 `apps/local-host/src/project-deleted-owners.ts`），目录提交后各所有者清掉自己按 `project_id` 保存的数据：按声明清理的内置插件（按 `databases.partition` 清理分区独立库的 Pages、Form、Dataset、PPT、Workflows、灵光、Todo、Images、Work Brief 等）、`characters`（本项目原生运行记录）、`artifacts`（成果库导入原件）、`functions`（判断场景绑定与判断记录）、插件创作台（构建、发布包、已保存的密钥）、助理工作、`mainline`（项目主线事项）、`home-pages`（生成的首页、版本与审批回执）、`knowledge`（项目资料卡片）、`plugin-originals`（导入原文件读取授权记录）、`conversation-attachments`（对话附件副本）、`plugin-connections`（按记录服务账号绑定）、`task-grants`（后台任务授权对象）、`automation-recommendations`（自动化建议偏好与卡片）、`observation`（工作记录）、`blueprints`（蓝图采用记录）、`partition-platform`（分区平台到期/总览/证据保留记录）、`evaluation`（评测记录）、`external-sessions`（外部 AI 会话本项目 AI 许可与归属建议）、记忆（项目与其角色，含账本历史）以及搜索索引（已删除的旧 Work `sessions/` 与旧炼金术士不再在列表中）。某一步失败、被所有者推迟，或所有者不在收尾的进程里，回执都保持 pending 并带着错误，用同一个删除请求重试，和暂存目录的清理一样；运行中的 Molis Work（Web 服务）启动时和运行期间每分钟都会把所有这样的回执接着做完；确认框列出这些数据。记忆放在 Agent 运行环境里，只有执行进程（Web 服务、进程内嵌入式 MCP）会为这一步启动它：命令行、卸载程序和没有常驻 Host 可转发时自己删的 stdio MCP 在 Home 有 Agent 运行环境时把记忆一步留给 Web 服务（Home 有搜索索引时命令行、卸载程序同样留下搜索一步），执行进程里运行环境正被另一个进程使用时也先推迟。演示项目的 id 固定：再创建（之前删除过）前所有所有者都会先清一遍，回执里这些步骤没做完、或所有者在当前进程里不可用而没有回执证明它已做过时，演示项目不会再创建；重建不写回执：能清的所有者先清，运行环境正被占用（只需等待）就在改动任何东西之前拒绝，服务属于另一个进程的所有者（命令行没有 Agent 运行环境和搜索索引）留给运行中的 Molis Work，结果的 `owners_left` 列出它们。**尚未清理**：助理工作在 Prologue 里的对话记录（Agent Host 没有删除入口）、Feed 证据库里按内容寻址且全 Home 共用的加密正文（见下一行） | 该项目的索引内容全部删除（运行中的 Host 在所有者步骤里直接删；否则项目不在目录、也没有打开运行环境时下次查询追平） |
| 删除 Feed 来源并连同本地历史 | 来源的 Item、Material、拉取记录与故障条目从项目库删除；Home 证据库（`{home}/security/evidence`）里按内容寻址、全 Home 共用的加密正文，和项目库里 SEL 为每次拉取保存的记录，在同一次删除里清理：只删没有任何项目的 Material 或拉取收据引用的正文，任何一个项目库读不出来时一律保留（事件 `feed_source.history_released` 记结果）。删除整个项目不走这条路径，其正文留在证据库里 | 不涉及 |
| 卸载 `--purge` | 清除 Home 存储登记（`apps/local-host/src/home-stores.ts` 的 `homeStores()`，已装插件的库经账本并入）里登记的 Home 级库（含 `search` 与讨论库 `server/server.sqlite`）与用户项目，须再次确认 | 随之删除 |

派生数据只是可重建的缓存，从不被当作业务事实读取或写回；业务事实的读取总是回到 owner 的动作。

### 1.2 空间归属（2026-09-30）

归属和同步状态分开：`StorageSpace` 用 `spaceId` 标识空间，用 `kind: local | personal | team` 区分类型，不把 `-1/0` 混进项目或团队 ID。

- 根 Home 的 `storage-space.json` 首次建立本地归属，旧数据原地保留。登录不会重标记、迁移或上传旧数据。
- 个人空间 ID 从 Auth issuer、applicationId 和稳定 userId 派生；名称、邮箱与本机路径不参与。个人 Home 位于 `{root}/spaces/{spaceId}`；同账号重新登录复用，不同账号不共享库、附件、密钥、索引或 Host 缓存。
- 项目目录、托管项目库及 `openHomeSqliteDatabase` 打开的插件库保存唯一 `molis_storage_space` 行；冲突即拒绝打开，不覆盖归属。资产及版本通过所属 Store/项目继承空间，而非为每张业务表复制一个可修改的字段。其他文件/私有 Store 通过所属 Home 继承，不是所有 SQLite 文件都新增这张表。
- `ProjectRecord.spaceId` 由 Host 注入项目模块。独立交换引用使用 `SpaceAssetRef {spaceId, owner, assetId, projectId?}`；仅凭 assetId 或 projectId 不足以跨空间寻址。
- Web `/api/spaces` 返回当前空间和可选择空间；账号菜单显式选择本地、个人或有权访问的团队空间。服务端从已验证会话确定个人归属，并按实时成员资格和席位校验团队访问。
- 切换账号/空间会断开旧页面连接，停止不再被有效会话使用的个人 Host；同一 Home 关闭完成后才能重新打开。内部 MCP 网关必须持有对应 Home 的控制令牌，且个人空间已在有效登录会话中打开。独立 CLI/MCP 默认仍使用其配置的 Home，不跟随任意浏览器切换；终端启动时由 Host 固定 `MOLIS_WORK_HOME`。
- 这是本机产品的数据归属与访问路由，不是对同一操作系统用户的文件访问沙箱。显式关联的外部工作目录仍是用户自己的磁盘文件，不会被复制到个人 Home。

空间归属本身独立于同步开关：个人空间的增量云同步由 `modules/sync-replication` 与 `apps/sync-worker`（Cloudflare Worker/D1/R2）实现，默认关闭，须显式配置同步地址且在每台设备上经用户同意后才启用（详见 [Sync & Replication](../modules/sync-replication.md) 与 `apps/sync-worker/README.md`）。团队空间在独立租户命名空间同步项目目录和指引。整项目复制从设备的本地空间进入个人空间。验证：`tests/space-ownership.test.ts`、`tests/personal-http.test.ts`、`tests/personal-menu.e2e.test.ts`。

## 2. Exchange

`packages/exchange` 目前不存在（`absent`），下面是目标设计：它提供 Envelope、路由、顺序、CAS、ACK、Cursor、Replay、Blob、Quota、Retention 与审计，Server 只理解官方 Envelope 外壳和平台控制字段，不解释 Plugin payload。

```text
Local Module / Plugin
→ Artifact Envelope
→ Exchange client
→ Lightweight Server
→ Exchange client
→ Receiving Local Host
→ compatible Module / Plugin consumer
```

接收方没有兼容 Plugin 时，opaque Artifact 仍可保存、同步和重放；以后安装 consumer 再解释。

## 3. Exchange 与 Sync 分工（目标设计）

- Exchange 拥有传输事实：接受、顺序、重放、Blob、ACK/Cursor、CAS。
- Sync & Replication Module 拥有业务事实：发布意图、replica、冲突、等待 consumer、用户处置和 materialized version。
- Server Receipt 只表示传输结果，不表示本地业务对象已成功 materialize。
- 默认按 Team Project 使用独立数据密钥；Plugin 只声明共享目标，不实现密码学。

当前状态：`packages/exchange` 仍为 `absent`（未来通用团队 Exchange 需独立 Spec）；`modules/sync-replication` 已落地为 `slice`（配合 `apps/sync-worker` 提供默认关闭、按集合勾选的个人云同步与私有 R2 附件投影，详见 [Sync & Replication](../modules/sync-replication.md)）。
