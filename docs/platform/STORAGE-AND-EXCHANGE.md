# Storage and Exchange

## 1. Storage

`packages/storage` 提供 SQLite（统一 WAL + `synchronous=NORMAL` 与幂等 `CREATE TABLE IF NOT EXISTS` 建表，无运行期版本拒开或原地升级引擎）、Filesystem、Blob、事务和备份恢复的技术端口。Home 级持久化表统一收敛为 **4 个块**（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`），加 `projects/catalog.db`、`server/server.sqlite`、每分区主库 `<partition>/molis-work.db` 与每分区插件独立库 `<partition>/libraries/<plugin_uuid>.db`（个人空间位于 `projects/personal/`，与普通项目完全同构）。每个 Module/Plugin 逻辑隔离自己的 Store 与 schema；共享 SQLite 进程不等于允许跨 Store 查询。

- 分区库的打开统一经 `packages/storage` 的 `openPartitionLibrary`（`<partition>/libraries/<plugin_uuid>.db`，文件名只由插件 UUID 决定，经 contracts 的 `pluginLibraryPath` 与 storage 的 `pluginLibraryFile`；WAL + `synchronous=NORMAL`，`CREATE TABLE IF NOT EXISTS` 幂等初始化，无版本锁与升级段）与按键懒打开、空闲即关的 `createLibraryPool`（库文件与 `-wal`/`-shm` 严禁符号链接，池按所属 Home 登记、`releaseHeldHomeSqlite` 一并关闭）。旧的 `databases.project`、`partitionLibraryPath` 与休眠期升级链（原 `platform-upgrade-stores.ts` / `sqlite-upgrade.ts`）已彻底移除。
- Module 是表和字段业务含义的 owner。
- Plugin 私有 Store 不能成为其他 Plugin 的查询接口。
- 跨 owner 写入使用本地事务、幂等 Event 和补偿；Durable Outbox 是后续目标（[BL-070](../../specs/BACKLOG.md)）。
- Secret 只存安全引用；日志、Artifact 与普通数据库不保存明文。

### 1.1 数据生命周期规则（2026-09-28 按代码核实）

| 情形 | 业务数据（各 owner 的库） | 派生数据（系统搜索索引） |
| --- | --- | --- |
| Home 隔离 | 每个库跟随打开它的 Home（`openHomeSqliteDatabase(home, name)`、项目库路径由可信Home与project_id推导）；不同 Home 不共享库、密钥或索引 | `{home}/search/search.db` 只属于这个 Home |
| 结构初始化 | 开发前阶段零迁移、零兼容、无原地升级链：4 个统一 Home 块（`home/home.db`、`observation/observation.db`、`search/search.db`、`sync/sync.db`）、分区主库与分区插件独立库统一采用幂等 `CREATE TABLE IF NOT EXISTS` 建表，不再设运行期 `user_version` 拒开或休眠升级引擎，严守 `C-11` 空间归属、`C-03` 路径防链接与 `C-12` 独占写锁；目录库 `projects/catalog.db` 保留 `catalog_meta` 归属与必需表校验 | 缺失、损坏或结构不符时清空重建，不做迁移 |
| 备份与恢复 | `molis-work home snapshot`（Host 运行时在线、否则离线）与离线 `molis-work home restore`（`C-12` 独占写锁，无 `--recover` 锁引擎），被换下内容放 `<Home>/restore-originals-<op>`；目录库不存绝对路径，加密正文需要原密钥（`tests/security-invariants-home-backup.test.ts`） | 可随备份一起恢复，也可缺失：下次查询按各来源版本追平或重建 |
| 插件在项目里停用 | 数据保留，动作不可用（`actions.plugin_disabled`），长期授权保留 | 该来源的索引内容删除；重新启用后从 owner 数据重建 |
| Runtime 插件卸载 | 安装记录置为已卸载；未要求保留时，Host 删除其私有存储（`retain_private_data` 可保留）；**卸载与重装绝不清理统一权限服务里的长期授权** | 来源从目录消失后删除其索引内容 |
| 删除项目 | 设置页和 MCP 的 `project_delete` 走同一份 Host 删除服务（有终端还活着就拒绝，释放项目的运行环境，再由目录删除；终端和运行环境在常驻 Host 里，所以 stdio MCP 在有常驻 Host 时转给它做，没有时自己用同一份服务删）。项目库目录暂存后删除并留回执；回执同时为每个登记的数据所有者记一步（`project_deletion_steps`，清单见 `apps/local-host/src/project-deleted-owners.ts`），目录提交后各所有者清掉自己按 `project_id` 保存的数据：按 `databases.partition` 清理各自独立分区库的全部有状态插件、以及宿主与平台模块在 `home/home.db` / `observation/observation.db` / `search/search.db` 中的项目行（Characters、Artifacts 原件、判断规则、插件创作台、助理工作、Mainline、首页排法、Knowledge、导入原件、对话附件、连接绑定、自动化建议、Observation、Blueprints、分区平台到期/总览/证据保留、Evaluation、外部会话、记忆及搜索索引）。某一步失败、被所有者推迟，或所有者不在收尾的进程里，回执都保持 pending 并带着错误，用同一个删除请求重试，运行中的 Molis Work（Web 服务）启动时和运行期间会接着做完。**尚未清理**：助理工作在 Prologue 里的对话记录、Feed 证据库里按内容寻址且全 Home 共用的加密正文（见下一行） | 该项目的索引内容全部删除（运行中的 Host 在所有者步骤里直接删；否则项目不在目录、也没有打开运行环境时下次查询追平） |
| 删除 Feed 来源并连同本地历史 | 来源的 Item、Material、拉取记录与故障条目从项目库删除；Home 证据库（`{home}/security/evidence`）里按内容寻址、全 Home 共用的加密正文，和项目库里 SEL 为每次拉取保存的记录，在同一次删除里清理：只删没有任何项目的 Material 或拉取收据引用的正文，任何一个项目库读不出来时一律保留（事件 `feed_source.history_released` 记结果）。删除整个项目不走这条路径，其正文留在证据库里 | 不涉及 |
| 卸载 `--purge` | 清除 Home 存储登记（`apps/local-host/src/home-stores.ts` 的 `homeStores()`，已装插件的库经账本并入）里登记的 Home 级库（含 `search` 与讨论库 `server/server.sqlite`）与用户项目，须再次确认 | 随之删除 |

派生数据只是可重建的缓存，从不被当作业务事实读取或写回；业务事实的读取总是回到 owner 的动作。

### 1.2 空间归属（2026-09-30）

归属和同步状态分开：`StorageSpace` 用 `spaceId` 标识空间，用 `kind: local | personal | team` 区分类型，不把 `-1/0` 混进项目或团队 ID。

- 根 Home 的 `storage-space.json` 首次建立本地归属，旧数据原地保留。登录不会重标记、迁移或上传旧数据。
- 个人空间 ID 从 Auth issuer、applicationId 和稳定 userId 派生；名称、邮箱与本机路径不参与。个人 Home 位于 `{root}/spaces/{spaceId}`；同账号重新登录复用，不同账号不共享库、附件、密钥、索引或 Host 缓存。
- 项目目录、托管项目库及 `openHomeSqliteDatabase` 打开的插件库保存唯一 `molis_storage_space` 行；冲突即拒绝打开，不覆盖归属。资产及版本通过所属 Store/项目继承空间，而非为每张业务表复制一个可修改的字段。其他文件/私有 Store 通过所属 Home 继承，不是所有 SQLite 文件都新增这张表。
- `ProjectRecord.spaceId` 由 Host 注入项目模块。独立交换引用使用 `SpaceAssetRef {spaceId, owner, assetId, projectId?}`；仅凭 assetId 或 projectId 不足以跨空间寻址。
- Web `/api/spaces` 返回当前空间和可选择空间；账号菜单显式选择本地/个人空间。服务端只从已验证会话确定个人归属，不接受前端 userId 指定 owner。团队类型仅预留，目前拒绝启用。
- 切换账号/空间会断开旧页面连接，停止不再被有效会话使用的个人 Host；同一 Home 关闭完成后才能重新打开。内部 MCP 网关必须持有对应 Home 的控制令牌，且个人空间已在有效登录会话中打开。独立 CLI/MCP 默认仍使用其配置的 Home，不跟随任意浏览器切换；终端启动时由 Host 固定 `MOLIS_WORK_HOME`。
- 这是本机产品的数据归属与访问路由，不是对同一操作系统用户的文件访问沙箱。显式关联的外部工作目录仍是用户自己的磁盘文件，不会被复制到个人 Home。

空间归属本身独立于同步开关：个人空间的增量云同步由 `modules/sync-replication` 与 `apps/sync-worker`（Cloudflare Worker/D1/R2）实现，默认关闭，须显式配置同步地址且在每台设备上经用户同意后才启用（详见 [Sync & Replication](../modules/sync-replication.md) 与 `apps/sync-worker/README.md`）。个人空间分区与普通项目同构，统一落盘在 `projects/personal/`。团队空间与团队授权仍未实现。验证：`tests/space-ownership.test.ts`、`tests/personal-http.test.ts`。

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
