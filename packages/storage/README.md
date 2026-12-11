# 本地存储基础设施

Memory ledger 现行基线为 1（2026-11-19 发布前 v1 复位），表结构与业务行保持不变；版本不符（含旧的 2 与未来版本）一律拒绝，不转换、不降版。索引库本身仍归 SDK。回归：`tests/memory-initialization.test.ts`。

A4-M 本地初始合同：同一 format_version:1 的每项独立遗忘决定必填 selection_mode=related|exact-identities。旧非空缺字段、未知值、exact 带 sources 或没有正式/候选身份均拒绝，不猜测、不转换；空 decisions 合法。同 operation 比较 mode、scope/owner、完整正式/候选版本与来源。ledger.forget 由原写主人明确传 mode；related 保留原关联清理，exact 不擦未选候选自己的正文与历史关联。已忘正式身份的修订、使用、变动与迟到成功门保持。冷恢复仅由独立接受事实派生 mode，坏 ledger 不能降低模式；同身份的 related 不被 exact 削弱。复用原 owner、原文件和现有库，不新增 store/schema/迁移。完整短合同与22路径白名单见 Memory 包 A4-M 小节；本段不接 Session 管理、Action 或 UI。

`belongsToProject` 的第三参是惰性的保留内容读取函数：只有需要解释冻结上传/冲突内业务归属的 owner 才调用，沿同一授权和原正文保护解码，最多返回该键两份现有记录；Storage 不解释其 payload。只从稳定键判断范围的 owner 不触碰正文或密钥。

`SyncReplicaAdapter.hasProjectChanges(projectId)` 是 owner 对指定项目未结算内容的只读判断，覆盖待提交变化、冻结上传及保留冲突（包括等待依赖）；删除后的键仍须可判定归属，其他项目不能误计。缺少此端口或归属不可知必须报告不支持/不可用，不能返回 false 冒充已同步；它不确认上传，也不授权回收。SQLite owner 通过可信 `belongsToProject(key,projectId)` 投影现有日志键的业务归属，共同 Storage 不猜键、不跨 owner 查表，查询不受上传启用筛选影响。当前 Aggregate、Pages、Images、Workflows 及已有项目分区已兑现；分区映射由可信组合根显式提供，不从输入猜测，失效分区拒绝观察。Todo 已按当前/删除后归属及未确认保留内容判断；Work 已按 work.project 关系及未确认保留内容判断，交接目标不作为归属；Home 文档和未启用分区的完整被动读取尚待接线，项目云端生命周期仍未因此启用。

为各 owner 提供 SQLite 连接、共享日志、幂等记录、原子文件写入和本地安全存储适配，避免每个模块各建一套底层机制。

`withSqliteLibraryTransaction` 把现有 Home 库附加到项目 owner 的连接，一次 SQLite 提交覆盖两份文件；调用方核对登记、版本、空间与业务归属，Storage 核对原文件身份、同卷、DELETE/EXTRA 模式并管理 ATTACH/事务/DETACH。提交回调先于清理运行，供可信决定记录“已经提交”。成果固定和 Acceptance 共用此入口；两者的业务 SQL 仍归各自 owner。`assertSqliteLibraryReady` 是打开前的文件及日志预检，不解释或自动恢复日志；恢复仍由持有 Home authority 的现有回滚恢复入口负责。

包名：`@molis-ai/molis-work-storage`。工作区内部包，通过仓库构建和 Host 装配使用。


`openExistingBaselineHomeSqlite` 只读取已有完整当前基线，先核对已有Home/库空间归属并在实际只读连接复查；外来或缺失归属返回 `storage.space_ownership_mismatch`，不补描述符、归属表或业务表。

`openReadOnlyHomeSqlite` 为插件查询服务提供 SQLite 自身强制的只读连接；Host 用 `openBaselineHomeSqlite` 开当前业务基线，再持有读写连接——打开前先只读核对版本与结构（同版本也必须有基线的每张表），错版本与坏结构不改文件即拒绝，热日志库留给可写打开做 SQLite 崩溃恢复后再完整核对。`homeStoreRegistry`（`home-stores.ts`）是 Home 存储登记的形状与检查：路径只能是 Home 下的一个名字或 `config/` 下的一个文件，一个路径只有一个主人；登记本身由 Host 组装（`apps/local-host/src/home-stores.ts`），这里不认识任何插件或模块。记忆账本与搜索索引的登记（`MEMORY_LEDGER_HOME_STORE`、`TEXT_SEARCH_HOME_STORE`）在各自的适配器旁，普通卸载保留，明确 purge 才清除。当前基线、回滚与错版拒绝由 `tests/issue-home.test.ts` 验证。

`acquireStorageOwner` 是 Host、独立 Agent 与离线 Home 操作共用的 SQLite EXCLUSIVE 所有权技术端口，路径仍是显式绝对目录里的 `.molis-runtime-owner.db`。获取始终严格，同一进程第二次获取也拒绝；不另建锁或根据 PID 放行。`assertStorageOwner` 与 `borrowStorageOwner` 只认本模块认证、同一 canonical root 和原 inode 的 live capability；复制对象不能借用，一个父 owner 同时只给一个执行服务借用。子服务关闭仅归还借用，父 owner 在借用归还前不能释放。失败关闭由原拥有者明确重试，普通释放保留锁 inode；Home 整体恢复必须持有它，且保留原锁 inode；该锁及侧车不进备份。回归：`tests/security-invariants-home-storage-owner.test.ts`、`tests/security-invariants-home-storage-sdk.test.ts`、`tests/security-invariants-home-storage-host.test.ts`。

持锁进程不能再用普通文件 API 打开/关闭该锁原件来读取或计算摘要：POSIX 文件锁会受到同进程其他描述符关闭的影响。快照和字节对照在读取前排除锁与侧车；inode、模式与目录检查只用元数据。`hasOnlyStorageOwnerFiles` 在 live proof 下只读核对目录是否仅含这些技术文件，任何 SDK 或业务条目都返回 false，不能用它自动采用已有记忆数据。`hasStorageBusinessFiles` 只读同一组技术文件之外是否有条目，缺目录或仅合法技术文件为 false，未知条目为 true，不安全技术链接或异常拒绝；它不授予所有权、采用或写入权，供原数据 owner 保持未启动 SDK 时的 ledger-only 删除。

## 一次典型调用

LocalSqliteStorage 打开连接并配置 WAL、FULL synchronous、外键和 busy timeout；LocalSqliteJournal 借用连接处理日志/幂等。Host 用 `openBaselineHomeSqlite` 打开一个 Home 库：**这个 wrapper** 先只读核对版本与结构（同版本也必须有基线的每张表；热日志库的只读预检报 SQLITE_READONLY_ROLLBACK 时交给可写打开的 SQLite 崩溃恢复，恢复后再完整核对），再开可写连接并调用 `applySqliteBaseline`。公开的 `applySqliteBaseline` 处理的是**已有连接**：只在该连接上核对版本与基线表结构、给空库建基线，本身不做只读预检，也不负责其他 owner 的路径、密钥或 JSON 检查；直接 `openHomeSqliteDatabase` 后再 apply 的调用点保留各自顺序。低版本（`storage.upgrade_pending`）、高版本（`storage.store_too_new`）、有表无版本（`storage.schema_version_mismatch`）或同版本基线表缺失/形状不同（`storage.schema_structure_mismatch`）都拒绝，打开路径不升级；runWithMolisWorkHome 将文件适配限定到当前 Home。

`describeSqliteBaseline` 用内存 SQLite 描述当前基线的完整 DDL，连接在返回前关闭，不碰 Home 库。`assertSqliteBaselineShape` 复用现行文件身份和 `schema_version` 的成功比较：默认 baseline 模式核必需表和声明触发器，允许插件额外表；exact 模式核全部表、列、索引和外键相等，用于 Home 插件运行库原有严格检查。`includeSpace` 在原基线上增加 Storage 自己的空间表结构，不另声明一个库；两种模式和空间形式分别核对，失败不缓存。每次仍由调用者检查版本、Home 归属及当前业务行，不能把结构比较当作授权或把只读事务连接长期缓存；SQLite 连接技术留在 storage。原 Inspector、Home 插件库和升级末尾比较共用期望结构的组合，暖读、绑定行消失和损坏/恢复反例见 `sqlite-shape-memo`、`home-plugin-read-cost` 测试。

`inspectCatalogFile` 只返回目录库已有 owner/version，不建库、改日志模式、修复或 checkpoint。没有 WAL/SHM 的已关闭文件用 Node SQLite 单连接只读 immutable 观察，前后核对文件与日志状态；已有完整活动 WAL 则用与目录 owner 相同的项目连接（`openSqliteConnection`）按普通只读事务读取，不能忽略尚未 checkpoint 的已提交版本。同进程不能用另一套 SQLite 实例探测活动库，否则关闭探测连接会干扰常驻连接的 POSIX 锁，让其他进程误清理 WAL/SHM 或取得仍被占用的写锁。部分日志、回滚日志或观察期间文件变化直接拒绝重试。它只用于前置拒绝，正常写连接仍须复查自身 owner/version；不把 mutable 文件的 immutable 观察当最终写入授权。旧 WAL 主文件的拒绝不留下新侧文件，相关验证在 `tests/security-invariants-project-metadata-sync.test.ts`（含 PCSYNC-MCP-RECONNECT-01/02 跨进程锁回归）；标准 MCP 异常退出重连见 `tests/images-concurrency.test.ts`。

`eventCursor(projectId, objectType?)` 可以只读取某类对象的 journal 游标。Host 用它发现同项目其他连接已提交的变化；调用方负责避开本连接尚未提交的事务。它不提供业务订阅身份、确认或副作用重放，这些仍由各 owner 管理。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/sqlite.ts](src/sqlite.ts) | 连接、事务、事件日志和幂等 |
| [src/schema.ts](src/schema.ts) | schema 辅助与 opaque blob |
| [src/adapters/local-security-paths.ts](src/adapters/local-security-paths.ts) | Home 作用域 |
| [src/adapters/file-secret-store.ts](src/adapters/file-secret-store.ts) | 本地凭据适配 |
| [src/adapters/text-search-index.ts](src/adapters/text-search-index.ts) | 系统搜索的本地全文索引（切分、写入、查询、重建） |
| [src/library-commit.ts](src/library-commit.ts) | 插件库写事务的唯一入口（提交前后的钩子、保存点） |
| [src/derived-index.ts](src/derived-index.ts) | 派生索引的唯一调度（提交前标脏、首次读时重建、内存退避） |

可对照现有调用方 [apps/local-host/src/project-database.ts](../../apps/local-host/src/project-database.ts) 阅读装配方式。

## 接入与边界

`ensureStorageSpace(home)` 持久化不可变的 Home 归属；`personalStorageSpace(issuer, applicationId, userId)` 生成稳定个人空间标识。`bindDatabaseSpace` 为 Store 绑定归属并拒绝重标记，`spaceAssetRef` 生成带空间的资产引用。业务记录和附件继承其 Store/Home，不由 storage 解释插件 payload；独立夹具数据库不自动归入进程默认 Home。详见 [空间归属](../../docs/platform/STORAGE-AND-EXCHANGE.md#12-空间归属2026-09-30)。

借用连接的 Journal 不负责关闭连接；连接拥有者负责释放。Secret/body 存储跟随创建时的 Home，不能靠切换全局变量混用用户目录。`replica.ts` 提供借用 owner 连接的事务变更日志、持久 Outbox、游标和冲突备份，不解释业务字段或调用网络；业务写入须在同事务内记录变更。

`borrowedReplicaDatabase` 为返回 unknown 的 SQLite 驱动提供同一个严格行类型桥，只接受 SQLite 标量和字节，不读取业务表；`hasReplicaBodies` 检查该技术日志的待发送、冲突及恢复正文是否仍存在，供可信密钥 owner 使用，不解密或创建业务数据。

首次初始化才调用 `initializeReplica(db,true)`（默认）；已经通过当前 owner 版本检查的库可用 `initializeReplica(db,false)` 验证既有状态，状态缺失即拒绝，不重新生成设备身份或清空下载位置。Work 的同一正常/被动打开器使用此区分。

私密 owner 可由可信组合根向 `createSqliteReplica` 注入 contracts 的 `SyncLocalProtection` 端口。待发送 operation、冲突及恢复的双方正文均经同一个序列化器保护，绑定稳定键与用途，解码严格验证 UTF-8/JSON；保护模式拒绝明文，密钥不可用或撤权时不清队列、不尝试明文读取。序列化器不创建密钥。owner 必须将此模式固定在自己的当前库格式与组合根中，并由提供方额外绑定 Home/空间及集合；不能把可选技术端口当成任意现有库自动切换格式的升级器。网络传输、共同下载缓存及实际 Work owner 的密钥接入仍须分别验证。

`createSqliteReplica().inspectReceive` 只读观察事件当前属于忽略、游标追赶、本人回执、冲突或可应用，用于 Host 判断是否需要异步准备。它与 `receive` 使用同一份日志判断，不读取业务 owner、不改游标/队列/冲突；观察不是接纳凭证，任何等待之后 `receive` 必须在原事务中重新判断。Host 不能据旧观察绕过新编辑或新回执。验证：`tests/replica-dependencies.test.ts`。

`next({deletionsOnly:true})` 供满额同步挑选独立删除，其他记录继续排队。已冻结的正向 operation 不变形，不借较新的本机编辑改写不确定的请求；新的变化在原回执确认后再生成下一份 operation。筛选不清日志、不推进游标、不跨 owner 判断是否删除。

`createAtomicFileDocument(filename, authorize)` 为可信组合根选择的普通 UTF-8 文件提供 `read/compareAndSet`。旧字节比较和既有原子文件替换在同一个 SQLite 文件互斥区执行；与密钥存储复用原有的互斥技术，锁库不保存业务内容。进程崩溃由 SQLite/操作系统释放锁，不推测并删除旧锁。不同进程争用、坏 UTF-8、文件链接或最终撤权都保留原文件；业务 owner 可把内容与同步日志放在同一条件文档。它不理解目录 schema，也不自行把旧目录转换成新格式；Shelf 目录使用这一端口，文件语义仍归 Shelf。

`aggregate-replica.ts` 为 owner 明确声明的业务聚合提供事务触发器、子记录原子恢复、编辑版本高水位及冲突日志；表/字段白名单和语义验证由插件给出，不遍历或上传整个数据库。仅个人空间初始化；可信 Host 提供项目可用性和关联资产检查。公开入口为 `initializeAggregateReplication`、`createAggregateReplica` 与 `AggregateReplicaContext`。

已有钥匙串加密凭据的主密钥读取失败（拒绝、取消、超时或无效返回）后，同一进程、Home 和凭据配置停止自动重试，避免页面刷新或状态轮询反复触发授权。错误为 `KeychainUnavailableError`；恢复本机钥匙串访问后重启应用或对应 MCP 连接再试。此失败只保留在进程内，不改现有密文、密钥、后端或钥匙串权限，不自动降级文件存储。不同进程的首次读取仍分别发生；这不是跨进程授权合并机制。

只在部分操作需要凭据的服务使用 `createLazyFileSecretStore(homeDirectory)`：创建时固定 Home，调用时才沿用原凭据库与锁；只读取尚未保存的凭据引用时直接返回空值，不初始化后端。Functions 的 Host、HTTP、MCP 和设置装配使用此入口，因此本地列表、说明、草稿与场景查询不因服务初始化而请求钥匙串。已有凭据的读取、写入、迁移与后端诊断仍走原保护；配置了环境凭据的 Functions 也不提前打开无关的本地凭据库。这里不承诺消除所有钥匙串提示，模型健康检查和实际需要本地密钥的调用仍可能读取钥匙串。

冲突确认指纹通过 `SyncConflictState` 端口由可信组合根传入；组合根复用公开 SDK 的同一份工具，Storage 不复制算法。缺少端口时拒绝生成比较确认，不回退到旧内容覆盖。其他运行依赖见 [package.json](package.json)。

`createLocalPayloadProtection` 复用与既有 Search AEAD 相同的内部 AES-GCM 字节实现，既有 Search 密文前缀保持不变。可信组合根明确提供 Home 固定的 SecretStore、密钥引用、作用域、授权尾检和完整的已存保护数据检查；首次初始化通过原 SecretStore 的跨进程 `createIfAbsent` 保存密钥与独立身份指纹。密钥身份指纹仍在，或仍有受保护数据时，缺失、无效或被替换的密钥均拒绝读写，即使业务缓存暂为空也不自动换 key。只有密钥、指纹均不存在且没有任何受保护数据时，才允许作为全新状态初始化。保护不传密钥、不创建另一份凭据库；它本身不代表某个业务 owner 已接线。`createSyncBodySerialization` 公开复用同一个严格 JSON 密封序列化器，供共同协调器的延迟事件使用；用途与稳定键绑定，不另写第二套密文 JSON 格式。
`inspectSealedSecretsSnapshot(home, ciphertext)` 只读核对快照里的 vault：用同 Home 原主密钥逐条验证 AES-GCM，只返回后端、条目数和 `{location, sha256}` 密钥身份引用，不返回 key 或正文；Home 恢复在动任何东西之前用它认证快照密文。`inspectEvidenceContentSnapshot(home, feedDirectory, vault)` 同样只读认证快照里的证据正文。`readSealedSecretSnapshotEntry(home, ciphertext, authRef)` 只读核对所给的现行第1版 vault 与同 Home 原主密钥，逐条验证 AES-GCM 后返回那一条正文，不创建目录、锁库或替代 key，不依赖现 Home 的 vault 是否完好；单独空 vault 没有密文依赖。`readExistingSecret(home, authRef)` 对当前 vault 做同样的只读检查，并拒绝软/硬链接文件，不借用 store 缓存。它们不是普通诊断或 HTTP 返回接口；调用方仍负责自己的引用归属。已密封的 Runtime 原配置备份由其 owner 使用这些端口读取。

已有 vault 的 backend 在 entries 为空时也保持绑定：正常重开不按新的环境偏好切换，原 key 缺失/无效即拒绝，不生成替代值；只有从未存在 vault 的首次初始化走原选择规则。单独空 vault inspection 的无密文依赖结论不代表 vault 外的 owner payload 没有依赖。

工作区依赖：`@molis-ai/molis-work-contracts` 与 `@molis-ai/molis-work-plugin-sdk`。后者提供凭据封套读取时的对象判断和同步回执比较用的规范化 JSON。其他运行依赖见 [package.json](package.json)。

`createEvidenceContentStore` 为 Feed 保存受限大小的加密正文，Host 显式选择目录并固定 Home。`createSearchOpaqueBlobStore`、`createSearchAead`、`createSearchSecretStore` 为 SEL 提供持久化。Feed 正文只使用 `security/evidence/`；共用 `system:evidence:content-key:v1` 一把密钥。缺钥、错钥或损坏密文拒绝读取和同内容写入，不生成恢复副本或替代密钥。`molis-work-evidence/sha256/...` 引用、现行密文格式及 `opaque_blobs` 表名保持不变；旧的 `createFeedSearch*` 三个导出名已删，只剩 `createSearch*` 一套，不保留第二份存储。来源游标、研究策略和条目处置归消费者。正文按内容寻址、整个 Home 共用，本包看不到谁在引用：`EvidenceContentStore.delete` 删一份正文，`collect({ candidates, isReferenced })` 只删调用方数过引用、确认无人持有的候选；`createSearchOpaqueBlobStore` 返回的 `collect({ namespace, discard })` 按键删 SEL 操作记录（值保持密封、不被读取）。数引用的一方（Feed 删除来源）负责数全。

## 本地开发

`receiveProjectReplicaRows` 按本版本读另一台设备的副本（决定 105）：在场的单元格检查类型、`_json`、非空唯一键与项目身份，本版本不认识的表与列作为 `extras` 返回，缺的表与列留给 section 的 `fillFrom` 用本机值补齐（新行取列默认值）。`validateProjectReplicaRows` 是补齐后的严格检查：声明的表与列都要在。两者都不读取业务表或授予权限，owner 仍负责语义验证。section 的 `write` 按键原地比对：同事务捕获本机行交 `beforeClear`/`restore`，删副本里没有的行、更新变了的行、插入新行；全部表为空即删除这个 section。

`validateProjectReplicaJournal` 复用 Journal 的现行事件/回执字段、身份、业务家族与去重校验，在创建目标项目前可纯检查完整输入。它不访问数据库、不授予读取权限；实际 `createProjectReplicaJournal.validate/apply` 仍再次检查目标库已有稳定 ID 的归属，不能以纯检查替代目标事务。

`createProjectContentReplicaFactory` 将显式 `ProjectReplicaDefinition` 组合成事务一致的项目内容单元，校验身份、字段、归属和外键，再按 owner 的纯投影恢复。它不发现业务表或插件，不触发监听与执行；私有连接配置只合并同事务捕获的目标本机状态。定义来自 Host 已登记的业务 owner，集合与日志命名来自同一个插件目录描述符。

`validateProjectContentReplication` 与真正应用共用 envelope 与各 section 在场单元格的检查，供创建目标项目前使用；owner 语义校验在应用时对补齐后的行执行，不替代目标事务的稳定 ID/权限检查。副本里本版本不认识的字段、部分、表与列存进 `replica_extras`，与本机行一起回传，读回时声明的字段优先。`beforeClear` 在同事务捕获当前行后先调用 owner 护栏，普通恢复与空墓碑都不能跳过；拒绝时不留下旧捕获。技术高水位可由 owner 明确声明为本机保留行，不进入网络，但不因此获得业务对象重建权限。

`replicaMarkRowsSql` 接受可信 owner 生成、返回 `key` 列的 SELECT，把同一次业务提交影响的各个稳定键写入共同日志；网络输入不能决定 SQL。Runtime 的私有文档 owner 使用它记录独立对象，不把整份 KV 文档错误当成一个项目冲突单元。它不读取业务事实，不改变共同 replica 的事务、游标或回执规则。

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-storage typecheck
pnpm --filter @molis-ai/molis-work-storage build
```

已有行为示例与回归：[feed-security.test.ts](../../tests/feed-security.test.ts)、[web-home-isolation.test.ts](../../tests/web-home-isolation.test.ts)。完成上述构建后运行：

```bash
pnpm test:run tests/feed-security.test.ts tests/web-home-isolation.test.ts tests/secret-store-keychain-retry.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

同步读取批次复用现 `forgetting.read`，不新增公开 Port、全局缓存或第二个写主人。Memory 的范围过滤与最后等待后的交付复核各自取得事实，并在同步阶段尾由原读门重新核验。`recordUses` 在现 SQLite 事务内取得一份当前事实，逐条检查已接受身份及当前 forgotten marker，保留原回执强度、版本/Run 冲突和全部 returned/omitted 行；COMMIT 紧前重新经原 owner 的 read 比较完整事实，变化、关闭、文件替换/链接/损坏、恢复屏障或未知结果均拒绝并回滚。本事务嵌套到既有事务时，返回前先核本阶段，外层 COMMIT 前再次核验；回执批次任意失败都会阻止外层提交，即使外层捕获该错误也回滚，事务结束清除失败状态。不把内部事务成功当成持久提交。可替换性沿原 Storage Port；这些检查不可配置，App/用户没有新增开关。定向回归沿 `tests/memory-forgetting-facts.test.ts` 与 `tests/memory-ledger-transaction.test.ts`，不改变 schema 或遗忘文件格式。

Home 顶层 `memory-forgetting.json` 是同一 Storage owner 的无正文遗忘事实，登记为普通文件 store，内容严格遵循 `format_version: 1`。只读写这一现行路径，不双读、自动改名或转换旧归档；文件缺失或损坏在非空 Home 中拒绝。仅 fresh-only 初始化可建立空文件。固定 operation 的 actor、scope/owner、正式/候选身份版本和来源事件必须完整一致；同操作确认不会改选，合并只增不减。决定写入用原原子文件 helper 的 durable 选项：只清理本次独占创建的临时文件，文件 fsync、rename、目录 fsync 全部完成才返回接受。rename 后失败保留实际可见文件，正常读门立即阻止使用，原操作重新确认持久化；不得谎称回滚。活入口共享原 owner 实例的不可变事实，不逐条重读 JSON；文件身份意外变化、生命周期退出与无法核验状态均拒绝，真实重开严格重读。整个 Home 恢复时它随快照换回（见 `docs/system/HOME-DATA.md` §7）。


项目连接从 `openSqliteConnection` 打开，返回 storage 的 `SqliteDatabase` 接口；它只打开连接，不建表。底下是 `node:sqlite`，SQLite 跟着 Node 走，所以版本由 `.nvmrc` 定（`specs/sqlite-driver-switch/spec.md` §2.1）。这一层保留调用方靠得住的拒绝：一次一句、参数个数、命名参数、布尔和 `Date`、对写语句用 `get`，因为 `node:sqlite` 在这些地方不报错、悄悄照做。失败的名字用 `sqliteErrorName`（`SQLITE_BUSY` 等，从 SQLite 的结果码读），不看 `error.code`：`node:sqlite` 全是 `ERR_SQLITE_ERROR`。需要项目库的日志和 WAL 设置时由 `LocalSqliteStorage` 配置。测试从 test-kit 的 `/sqlite` 入口取得同一驱动。基线检查在持有该库的驱动上执行。

分区库打开原语在 `partition-library.ts`（113-4 ①，S-PR1）：`pluginLibraryFile(root, pluginUuid)` 给出 `<root>/libraries/<plugin_uuid>.db`（分区与 Home 同一条规则，路径来自 contracts 的 `pluginLibraryPath`），名字只能是插件 UUID，其余（slug、路径分隔符、`..`、大写、空串）以 `actions.input_invalid` 拒绝且不建任何文件；`openPartitionLibrary({ homeDirectory, partitionRoot, pluginUuid, initialize? })` 在建目录前后各做一次真实路径包含检查（`libraries` 目录、库文件或它的 `-wal`/`-shm` 是链接即拒绝，`actions.forbidden`，C-03；收窄到 0600 经不跟随链接打开的描述符做，换进来的链接改不到别的文件），打开 WAL + `synchronous=NORMAL` + `foreign_keys=ON` + `busy_timeout=5000` 的写连接，跑调用方的 `initialize`（只写 `CREATE TABLE IF NOT EXISTS`，没有版本号、基线或结构比对），绑定 Home 存储空间，再开一个只读连接，返回 `{ writer, reader, close() }`。`createLibraryPool({ homeDirectory, open, idleMs, onError? })` 是按键懒打开的共享连接池，按所属 Home 的真实路径登记，`releaseHeldHomeSqlite(home)` 连同池里的连接一并关掉（恢复换库、撤权时不留旧文件上的连接，下次取再打开）：`acquire(key)` 首次才打开，同键共享一个连接并计租约，租约归零后 `idleMs` 内无人再取就关闭（计时器 `unref`，再取即取消）；`with`、`openCount`、`close(key)`、`closeAll` 为便利与测试出口；`dispose()` 结束一个池（关掉连接并从所属 Home 的登记里摘掉，之后再取即抛错），按分区或按激活建的池用完要调它，登记才不会越积越多。池不设连接数、行数或大小上限，`idleMs` 是唯一旋钮。旧的 `partitionLibraryPath` 已删（第 113 批 S 线）；`apps/local-host` 的 `openPartitionPluginLibrary` 待 X 线切换后整删（[BL-partition-library-old-open](../../specs/backlog/BL-partition-library-old-open.md)）。回归：`tests/storage-partition-library.test.ts`。

Home 块在 `home-database.ts`（113-4 ②）：平台包放 Home 级表的库，按块分文件。块名是封闭集合 `HOME_BLOCKS`（现为 `home`、`observation`；加块只改这一行，没有第二个登记口），路径 `<Home>/<块>/<块>.db`。下文的 `home.db` 指任一块，规矩按块各自成立、代码共用一份：每块各一个共用连接、各自的事务与结构核对。`openHomeDatabase(home, tables)` 是唯一入口，块从 `tables.block` 读（`withHomeDatabase` 是借还一体的写法）：调用方的表必须已由宿主名单按原样登记，否则以 `actions.definition_invalid` 拒绝（打开不登记）；然后借出这个 Home 的共用连接（与分区库同一个打开函数 `openLibraryFile`：WAL + `synchronous=NORMAL` 写连接加只读连接，路径包含检查，库文件与 `-wal`/`-shm` 不许是链接），空闲 30 秒关闭，`releaseHeldHomeSqlite` 一并关闭，Home 不存在时拒绝且不建。`registerHomeTables({ block, owner, schema, forgetProject? })` 登记一个主人在一个块里的表，只记数据、不开库、不抛（宿主名单在模块加载时登记，import 宿主的进程不因此碰 SQLite）。第一次用到时（打开、`homeDatabaseMismatch`）按登记顺序逐条解析、每条一次并记住结果：`schema` 必须能重复执行，至少建一张表；块不在 `HOME_BLOCKS` 里、名字已被别的主人登记，或同一主人同名不同结构，都以 `actions.input_invalid` 拒绝；表名在所有块之间唯一，同一张表不会一块一份。被拒条目的主人打开时得到这个错误，别的主人照常打开；比较遇到名单里有被拒的就抛（不论比哪一块），不会少比一个主人。`registerHomeTables` 只由宿主装配调用（`apps/local-host/src/home-stores.ts` 的 `HOME_DATABASE_TABLES`）。之后登记的表在下一次借用时补建。每个连接在每代登记上核一次：库里已有的登记表与登记的建表语句结构（列、CHECK、外键、索引）不同，就以 `storage.schema_structure_mismatch` 拒绝，写明是哪张表、哪个主人；不迁移、不就地修改。`homeDatabaseMismatch(block, db)` 是唯一的比较：打开、备份与恢复都用它，只比这一块登记过且库里已有的表，没人登记的表原样留着、不拒；块没有版本，不看 `user_version`。插件不进 Home 块。删项目也由登记推出：主人在登记里给 `forgetProject: { id, label, forget(db, projectId) }`，宿主从名单里取带它的项作删除步骤，`forgetHomeProject(home, tables, projectId)` 在该块的一个事务里跑 `forget`，块的文件不存在就直接返回、不建库；运行中的服务按 `id` 接管这一步（例如采集层先清写入队列）。**共用连接只借给同步代码**：一个 Home 的所有主人经同一个写连接读写 `home.db`，借用期间不许等任何东西（别的主人的动作、模型、`beforeEffect()`），否则别的主人的语句会落进这次借用里的事务。所以 `withHomeDatabase(home, tables, work)` 只收同步函数：类型不收返回 Promise 的函数，漏过来的在返回时以 `actions.definition_invalid` 拒绝（连接照样还回）。要等外部结果的流程拆成三段：同步借用读 → 借用之外 `await` 校验与 `beforeEffect()` → 再同步借用写，并按读到的版本提交（版本变了按主人现有的冲突错误拒绝）。事务的开始、提交、回滚只写在一处：`homeTransaction(writer, work, owner?)`（`BEGIN IMMEDIATE`、同步的 `work`、`COMMIT`，抛错回滚；返回 Promise 的回滚并拒绝；`COMMIT` 本身失败（磁盘满、IO 错、延迟约束）也回滚，错误照抛给调用方；回滚再失败就关掉这条写连接，SQLite 关连接即丢弃未提交的事务，下一次借用发现连接已关就重开，共用写连接从不停在事务里；不嵌套，已在事务里再开即拒绝、外层原样）；`withHomeTransaction(home, tables, work)` 是借用加事务一体的写法。共用写连接正在事务里时再借用（任何主人的 `openHomeDatabase` / `withHomeDatabase` / `withHomeTransaction`）一律拒绝并还回租约：否则别的主人的普通写会并进这个事务、随它回滚一起没了；事务里的读写只用事务自己的连接。各主人的存储类（`MainlineStore`、`HomePagesStore`、统一权限服务的 `write`、采集层写入器与读写动作、`EvaluationStore`）与删项目的清理都调它，不再各写一份。守这条规矩的是运行时拒绝，不是约定；用例挂 C-12。回归：`tests/storage-partition-library.test.ts`（含两块各自的连接与事务、表名跨块唯一、未知块名拒绝、`forgetHomeProject`）、`tests/security-invariants-home-backup.test.ts` 的 HB-17（`home.db` 与 `observation.db`）、`tests/home-store-baselines.test.ts`（宿主名单在每块整个解析无拒绝）。

插件库的写事务在 `library-commit.ts`（113 第 20 项 S1）：`runLibraryTransaction(connection, body, options)` 是插件库事务开始、提交、回滚的唯一一处（`BEGIN IMMEDIATE`、同步的 `body`、`options.check`、`COMMIT`；抛错、返回 Promise 或 `check` 不再成立都回滚；返回 Promise 的 `body` 在类型上就被拒，漏过的在返回时以 `actions.async_required` 拒绝）。`body` 拿到三个钩子：`beforeCommit(effect, once?)` 登记提交前的效果，在 `check` 之后、`COMMIT` 之前按登记顺序执行，仍在事务里，抛错即回滚；它只给宿主自己的记账用（派生索引的脏标记），宿主不把它交给插件，插件拿到的事务句柄上没有它。`afterCommit(effect, once?)` 登记提交后才跑的效果，`COMMIT` 成功后按登记顺序执行，`once` 对同一个函数只留一份；某个效果抛错时，后面的效果不再跑，异常原样交给调用方，而这时库已经提交（调用方看到异常不等于没写进去；搬进原语之前就是这样）；`savepoint(body)` 开一个保存点，`keep: false` 或抛错时连同里面登记的两种效果一起退回。回滚丢掉全部效果；事务结束后再用钩子以 `actions.forbidden` 拒绝（C-09：撤权、停用后零业务写入）。宿主的插件数据库客户端（`apps/local-host/src/plugin-database-client.ts`）与平台服务加入事务（`plugin-transaction.ts` 的 `joinPluginTransaction`）都用这一份，不再各自记效果与保存点。回归：`tests/storage-partition-library.test.ts`、`tests/security-invariants-plugin-savepoint.test.ts`。

派生索引的调度在 `derived-index.ts`（113 第 20 项 S2）：`derivedIndex(registration, options)` 是「从各主人库读出来、可以整个丢掉重建的索引」唯一的一套调度，现在只有系统概览（`search.db` 的 `overview_libraries` / `overview_rows`，[spec §6.1](../../specs/unified-partition-plugins/spec.md)）用它。主人提供 `key`、`stale`（索引里没有它的现行内容：从没读过，或之后被标脏）、`mark`、`derive`；原语只管什么时候调它们，从不自己查主人在不在。
- 写：宿主在主人的写事务里调 `join(hooks, owner)`：`beforeCommit` 写脏标记、`afterCommit` 读一遍。标记在 `COMMIT` 之前落盘，锁顺序固定为主人库的写锁 → 索引库，反过来从不发生。已标脏、还没读过的不再重复标。标记写不进去（索引库忙、满、坏）不挡主人的写：这个主人在本进程里记成「可疑」，按陈旧对待直到读成功，期间它的写不再等索引库。同一事务里写多次只登记一份；退回的保存点连同登记一起退回。宿主拿不到库或服务没在运行时，不走 `join`，也在提交前把这个（分区, 安装）标脏（概览的 `markDirty`，服务没在运行就标整个分区），标不上记一条警告。所以「库已写、索引还说是现行的」只在标记本身失败时出现，见下面的双重故障。
- 不标的写：插件库的日志表（事件、幂等记录）不含概览行，写它们不标。
- 换包（升级）：安装 ID 不变，索引不会自己发现内容换了。宿主在 `changeInstalledVersion` 换完包之后（换成或被拒都算），对这个安装在每个分区调一次 `partitionChanged`（`installationChanged`），标成陈旧，下一次读就重建。
- 读：`refresh(owners)` 只看陈旧的。只有一个、又没有积压时当场读；多个就排进积压，事件循环每转一圈读一个（`setImmediate`，`unref`）。返回 `pending`（还没读到的，读的人据此显示「还在读」，不能当成完整的空结果）与 `unavailable`（读失败的）。宿主启动什么都不调：第一次被读时才重建。
- 在不在：交给调度的主人都算在（正在写，或调用方刚解析出来）。只有明确的停用、卸载、删分区才算不在：宿主调 `drop(match)`，原语连同积压一起忘掉它，积压不会把它读回来；索引里它的行与到期提醒由宿主清。解析不出这个分区有哪些安装（目录或 Manifest 读错）时宿主什么都不读、什么都不清，库保持标脏，下一次读再试，绝不当成「已不在」。
- 失败退避只放内存：读失败的主人 `retryAfterMs`（默认 30 秒）内读的人不再重试，直接列进 `unavailable`；主人再写或宿主调 `retry(match)`（重新启用、同步写入等）立即可重试。进程重启即清零。不在库里记失败时间，也不为此升库版本：退避只是省读，重启后多读一次无害。`close()` 清掉全部内存状态。
- 已知限制（双重故障）：标记没写进去、之后进程在读成功前崩溃，这个主人在索引里仍显示旧内容，直到它下一次写或被别处标脏。单独一项故障都不会这样：只有标记失败时本进程仍按陈旧读；只有崩溃时盘上的标记还在，重启后首次读就重建。
回归：`tests/storage-partition-library.test.ts`（原语与提交前效果）、`tests/partition-platform-services.test.ts`（概览接线、读不清不清、删分区不复活）、`tests/security-invariants-home-overview.test.ts`（S-49 标记先于提交、随回滚）。

`inspectMemoryLedger` 只读当前完整账本与可信 actor 的 personal/project-default 偏好；缺文件只返回 absent，不授予 fresh 资格。源库及 WAL/SHM 不经 SQLite 打开，私有副本使用同一基线与 contracts 完整性规则，源字节/模式/侧车保持。`retainStorageOwner` 将 Catalog 寿命与 SDK 单 borrow 分开。

`backupSnapshotSqlite` 只读源库、使用 SQLite backup API 包含已提交 WAL，在私有副本核版本、schema 未变、integrity/外键并刷盘；传入 `online: true` 时，容忍活库并发 WAL 写入但仍对生成的独立副本执行完整核对。摘要与有界读取端口拒绝链接、特殊文件和读取期间的改动。它们是整个 Home 备份（`apps/local-host/src/home-backup.ts`，见 [HOME-DATA 第 7 节](../../docs/system/HOME-DATA.md#7-备份整个-home-的热备份与恢复)）所用的原语；Home 路径、复制范围、写锁与保留项由 Host 编排，不在 storage 复制业务名单。

复制期间的技术拒绝沿共同 `ActionError`：静态不合法为平台 `actions.input_invalid`，开始复制后观察到改变为 `actions.conflict`；源库原 `storage.schema_version_mismatch`、取消和 I/O 原样传播，不依赖消息文本。

升级链的单库跑法在 `sqlite-upgrade.ts`（`runSqliteUpgrade`，[设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §2.2）：调用方持存储主人锁、这个文件上没有别的连接，自己开好连接交进来，跑法校验段连续，在一个写事务里依次跑段、写版本，提交前查完整性、外键、结构（含 Home 空间表）、各表行数和主人的检查；任何一步失败都回滚并报 `storage.upgrade_failed`，段抛出的原始错误只放在 `cause`，不进消息和 `details`。事务不能等，`run`、`verify` 返回 Promise 或别的 thenable 一律按失败算；这时函数可能还没跑完，所以 `runSqliteUpgrade` 抛出后调用方要同步关掉连接，中间不能有 `await`，否则这个函数后面的写还会落进库。段带 `rebuilds_tables` 时外键在事务外关掉，结束后恢复原状并读回确认。快照与放回在 `upgrade-snapshot.ts`。版本拒绝的 `details` 带 `found`、`expected` 和 `path`：`path` 与消息里的位置只写相对 Home 的路径，没有 Home 时只写文件名，因为动作错误原样给调用方。

整个 Home 的升级过程在宿主的 `apps/local-host/src/home-upgrade.ts`，这里只给它用的端口：`upgrade-inspection.ts` 不留痕地读一个库的版本和空间归属（不打开写连接、不生成旁路文件），并造升级的拒绝；`onUpgradePending` 让持锁进程听到「打开了低版本的库」，监听可以换一个错误（宿主用它把已失败的库报成 `upgrade_failed`）；不持锁的进程没有监听，所以读者不写任何东西；`onStorageOwnerRelease` 在锁真正释放之后通知，监听随之退场（一个监听抛错只发进程警告 `MOLIS_STORAGE_OWNER_RELEASE_LISTENER_FAILED`，不挡其余监听，也改变不了锁已放掉）；`storageOwnerHeldHere` 说这把锁是不是这个进程自己拿着，这时不能去看它的库（文件锁属于进程）；`upgradeStepsProblem` 在碰库之前按跑法同样的规则查段（设计 §2.2 第 1 步）。

带版本的 JSON 文件在 `versioned-file.ts`（[设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §2.6）：主人声明 `VersionedFile`（版本、版本字段、段、`parse`），路径写在升级过程的描述符上。读者走 `readVersionedFile`，只读不转换；写之前走 `assertVersionedFileWritable`，比程序新、还没升、读不了的文件都拒绝，不写。`upgradeVersionedFile` 由持锁的升级过程调，`upgradeVersionedFileInPlace` 给还没有宿主的安装器用，都是整份替换、不留副本。`captureUpgradeFileSnapshot` 拍文件的快照，清单条目没有 `sqlite` 这一块。

打开路径的结构比较按基线对象加文件路径记忆（`comparedShapes`，设计 §3.2）：dev、ino、size、mtimeMs、`PRAGMA schema_version`、版本都没变就不再比，只记比过且相符的。

SQLite 自己的授权回调：`SqliteDatabase.setAuthorizer` 接 Node 的 `setAuthorizer`（`sqlite3_set_authorizer`），给 `null` 撤掉。`sqlite-owner-boundary.ts` 里有两个用它的边界：`nativeSqliteOwnerBoundary` 管行语句，`nativeSqliteSchemaBoundary` 管一句改表或索引的结构语句（插件升级段的第二层，[设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §2.4）。后者只许改、删或建索引在给定的表上，建新名字的表，读写 SQLite 在这句里自己改的记账表（`sqlite_master`、`sqlite_temp_master`、`sqlite_sequence`）和调 `ALTER TABLE` 内部用的几个函数；别的问题一律拒，没见过的也拒，所以换了版本的 SQLite 只会误拒合法的段。SQLite 问它自己的内部语句和问调用方的语句是同一种问法，所以调用方只把已经读成结构语句的那一句送来，行语句不走它。拒绝时准备就失败（`SQLITE_AUTH`，被拒的函数是 `SQLITE_ERROR`），一步也不运行。

升级快照与放回在 `upgrade-snapshot.ts`（[设计](../../specs/upgrade-continuity/upgrade-chain-design.md) §2.2 第 2、3 步、§5），全部同步，调用方持这个 Home 的存储主人锁（函数自己核：`lockDirectory` 是锁所在的目录，宿主放在 `<home>/agent-runtime`，只能是这个 Home 本身或它的直接子目录）、这个文件上没有别的连接：`captureUpgradeSnapshot` 做 checkpoint，确认 `-wal`、`-shm`、`-journal` 都不在了（回滚日志模式的库，写在日志刷盘之前被杀，会留下 SQLite 自己也不理的空日志或首字节为 0 的日志，这种在独占锁下清掉；活着的写者的日志字节相同，拿不到独占锁就报错，什么都不删；同一进程里另一份 SQLite 的连接看不见，所以这个前提要调用方守），再把主文件原样拷进 `upgrade/<run-id>/`，这份就是放回的基准；连接由调用方给（`SqliteBaselineDatabase` 加 `close`），用这个库自己的驱动，不用 `openHomeSqliteDatabase`（它一打开就可能写空间表）。`restoreUpgradeSnapshot` 先核快照的 sha256、大小和清单的形状（清单的其他字段不防改），不符就报 `snapshot_invalid` 并停下，库文件和旁路文件都不动；相符才删旁路文件、经同目录临时文件 `rename` 放回、恢复原 mode、再核一遍。两个函数的每一步都能中断后重来，`tests/upgrade-snapshot.test.ts` 在每个文件操作之前 `kill -9` 一次验证。放不放回看版本，不看失败的 `reason`：已是目标版本的不放回（提交之后才失败），其余一律放回，因为段写 `COMMIT; BEGIN`，或 `async` 段在第一个 `await` 之前写 `COMMIT` 时，版本还是旧的、前半已经提交。从 `runSqliteUpgrade` 抛出，到关连接、调放回，中间不能有 `await`。`assertUpgradeDiskSpace` 按整个 Home 算（主文件加 `-wal`，乘 2），不够就报 `storage.upgrade_no_space`，什么都不动。路径只从可信 Home 和描述符推导，清单里写的路径只用来对上单元，不用来找文件；密文原样进快照，密钥不进，清单只记依赖。`pruneUpgradeSnapshots` 留下指定的一轮，删别的轮。`manifest.json` 只管这一轮拍了什么，单元走到哪一步由调用方的升级记录管。不变量见 [S-upgrade-snapshot-confinement](../../docs/system/security-invariants/S-upgrade-snapshot-confinement.md)、[S-upgrade-restore-verified](../../docs/system/security-invariants/S-upgrade-restore-verified.md)、[S-upgrade-journal-removal](../../docs/system/security-invariants/S-upgrade-journal-removal.md)。

- 负责：SQLite、文件系统、Blob、事务、当前 schema 基线与版本校验、备份与本地密钥存储的技术端口；系统搜索的本地全文索引适配（`openTextSearchIndex`，`{home}/search/search.db`）。
- 不负责：Module schema 的业务含义、跨 Module 查询；搜索来源的发现、同步与权限（归 `horizontal/search`）。
- 公开入口：`@molis-ai/molis-work-storage`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/storage`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`；第三方依赖见 `package.json`。方向：平台包只依赖 contracts/platform 与更低层平台包（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 密钥与正文存储跟随创建时的 Home，不靠切换全局变量混用目录。证据正文只有一把密钥，目录由 Host 选（Feed 用 `security/evidence/`）；已有正文缺钥或认证失败时原错误传回，密文与密钥记录不变。环境口令只用 `molis-work-secretstore-v1` 派生，旧盐不参与读取。
  - 钥匙串主密钥读取失败后，同一进程、Home 与配置停止自动重试；不改密文、不自动降级到文件存储。
  - 已有现行第1版 vault（包括 entries 为空）时必须读取它绑定的原有有效密钥；缺失或无效即拒绝读取、写入和后端诊断，不生成替代 key。恢复原 key 后可重新打开。回归见 [secret-store-missing-key.test.ts](../../tests/secret-store-missing-key.test.ts)。
  - 密文快照预检必须只读，不创建锁/目录/key；密文中有任一条认证失败就整体拒绝，不能因活 vault 损坏而拒绝检查健康快照。明确恢复读取仍核原 key、普通单链接文件及调用 owner 的引用归属。
  - 只有部分操作需要凭据的服务用 `createLazyFileSecretStore`：读取尚未保存的引用不初始化后端。
  - 写之前的检查只有一份（`writableFile`：按现行格式读出文件，再查除被删那一条以外的每个条目都是现行的密封格式），`put`、`delete`、`createIfAbsent`、`deleteIfPresent` 和导出的 `assertSecretStoreWritable(home)` 共用。后者先按 `SECRET_STORE_FILE` 调 `assertVersionedFileWritable`（拒绝码与别的带版本文件相同），再问 `writableFile`；只读、不解密、不要主密钥、不建锁库和目录。要把请求的回答存进这里的调用方，在发请求之前调它（宿主里的调用方见 `apps/local-host/README.md` 升级清单那一段）。只读的 `get` 只看自己那一条，别的条目坏了照样读得到。
  - 原子文件写入、日志与幂等记录由这里提供，Module 不各建一套。
  - 记忆账本只有成功开始写事务后才进入嵌套状态；连接锁导致开始失败后，同一实例的后续多步写入仍完整回滚或提交。回归见 [memory-ledger-transaction.test.ts](../../tests/memory-ledger-transaction.test.ts)。
  - 搜索索引是可删除的派生缓存：文件缺失、损坏或 schema 版本不符时清空重建，不读回任何业务事实。
  - 索引切分：中日韩每字单独、相邻两字成词，其余字母数字按小写词、查询用前缀；候选必须在原文（NFKC、小写）里真实出现才返回，两字中文与 `Q4` 这类短词可查。
  - 正文由读取器提供的条目，只对能读该种类的调用来源返回。
  - 项目被删除时清掉它在个人库里的行：`clearInExistingHomeSqlite` 对已存在的库在一个写事务里运行删除（库不存在就不创建、版本不符照常拒绝）；`deleteSecretEntriesWithPrefix` 按引用前缀删密封的密钥，不解密；记忆账本的 `forgetScopes` 一并忘掉已不存在的范围。
- 知识卡与搜索索引适配器的 SQLite 语句读取整数使用 BigInt，避免全文索引遗留的 64 位内部行号使已成功的写入在返回结果时抛错；对外卡片、用量和回执仍沿原合同。回归：`tests/knowledge-cards.test.ts` 的 K01-01 与 `tests/model-first-setup.e2e.test.ts`。
- 改动后必跑：`node scripts/run-tests.mjs tests/sqlite-driver-conformance.test.ts tests/sqlite-build-options.test.ts tests/storage-baseline.test.ts tests/upgrade-chain.test.ts tests/upgrade-snapshot.test.ts tests/security-invariants-upgrade-snapshot.test.ts tests/versioned-file.test.ts tests/security-invariants-versioned-file.test.ts tests/sqlite-shape-memo.test.ts tests/upgrade-chain-registry.test.ts tests/home-upgrade.test.ts tests/security-invariants-home-upgrade.test.ts tests/home-store-baselines.test.ts tests/secret-store-keychain-retry.test.ts tests/secret-store-format.test.ts tests/home-backup-recovery.test.ts tests/plugin-private-storage.test.ts tests/system-search.test.ts tests/feed-local-history-delete.test.ts tests/project-deletion-owners.test.ts tests/project-deletion-studios.test.ts tests/security-invariants-secret-snapshot.test.ts tests/secret-store-missing-key.test.ts tests/plugin-upgrade-steps.test.ts tests/security-invariants-plugin-upgrade-steps.test.ts tests/plugin-table-upgrade.test.ts`

- 空间归属改动另跑：`node scripts/run-tests.mjs tests/space-ownership.test.ts tests/web-home-isolation.test.ts`。
- 相关手册：[docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/SSOT-MATRIX.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

### B4 原操作发现与固定选中批量（本地实施合同）

按原 Memory V0 spec 末尾已批准合同：本人有界发现无正文原操作，原 change/clear 继续；选中 disable/remove 经 SDK 固定 preview/mutateBatch，原 marker 保存原 ID/version/operation 和真实完成投影。scope clear 与 remove batch 全部固定组接受后才物理清理，接受部分失败不伪称原子。页面不持久正文或命令，不追删新目标；缺原请求/结果标需对账。路径白名单与红绿验收沿统筹批准的 B4 提案，保留本包原开发要求；不改 SDK/vendor、Storage schema 或独立 forgetting v1。

Memory recordUses 的批量 SQL 仍属于原同步 BEGIN IMMEDIATE 事务：有界读取全体身份的当前 marker 与旧回执，逐项按输入顺序保留执行/版本冲突、状态单调性和首次插入列值，批量持久全部回执。写后核 marker，原独立遗忘事实在嵌套边界及最终 COMMIT 前重核；任一变化或冲突 poison 整个外层事务。批内回执重入使预取失效并拒绝整个事务，顺序批次仍可执行。没有异步/摘要回执或跨事务缓存；物理查询合并不减少逻辑身份检查。见现 Memory spec 的 WARM-APP-02/03。

项目 owner 可声明 `journalUpdateCondition`，仅约束 UPDATE 日志，`$old`/`$new` 引用原行/新行；INSERT/DELETE 不受该谓词影响。Coding 用它区分本机运行缓存与新终态历史：活动/待核对缓存不制造业务冲突，真正结束的 SDK 会话保持待导出和待同步。

`retainLocalReplicaSnapshot` 供 owner 在本机删除的同一业务事务内保存完整原件，复用既有本机恢复日志及可选的正文保护，不构造云端事件或修订。`local_delete` 可在原项目/账号范围、无后来内容/冻结上传/冲突且版本匹配时离线撤销；未上传原件不按本机时钟过期。Images 是实际消费者。

`createAtomicFileDocument` 的 `withReadLock` 与 `compareAndSetChecked` 使用同一 SQLite 文件互斥锁。后者先核对完整原字节，再运行 owner 的同步文件验证，成功才原子替换；旧输入不运行验证。存储层不扫描或解释业务文件。

`createAggregateCopy` 与 `createCollectionCopy` 为 owner 声明的保存内容提供独立复制入口。来源可以从本地空间只读导出。目标库的归属须为当前个人空间，拒绝团队目标后不进入 owner 写入。owner 明确声明 copy kind、依赖及 JSON 引用重映射；普通正文不搜索 ID。根记录和全局子记录建立新标识，完整答卷、保存版本及终态对话保留。目标相同结果重试不重复导入，已编辑目标拒绝覆盖，最终撤权回滚业务与日志。此接口不是整项目复制用户入口，项目编排及其他 owner 尚在实现。

`hasReplicaHistory` 只检查技术日志；副本当前不存在但已有删除/替换历史时，复制重试必须拒绝重新创建。

自动记录等被动服务可给 `createLazyFileSecretStore(home, { keychain: "cached" })`（或原立即工厂同一选项）：复用该Home已有的解锁缓存，env/file后端仍按原规则读写；未解锁的Keychain在系统访问前明确拒绝，新Home也不因此改选file。该拒绝不是一次Keychain故障，不污染失败缓存；后续真正需要凭据的操作仍可按原模式访问，成功后被动服务复用同一缓存。Observation的digest/seal使用此模式，明确证据解封仍使用原模式。

Before final project cleanup, inspect only the scoped plugin journal flags in the existing partition libraries, including stopped plugins. Read them without activation or file creation. A failed scope or file check must preserve the project. A frozen oversize upload may be replaced only on proof that the operation never committed.

The first-launch checks use `memoryHomeBusinessEntries` before and after acquiring the storage owner. Only verified storage metadata and the desktop single-instance files qualify as technical entries. Existing business data still prevents initialization of a missing memory ledger.
