# 本地存储基础设施

`@molis-ai/molis-work-storage` 为各 owner 提供 SQLite 连接、共享日志、幂等记录、原子文件写入、固定资产 Blob、快照备份与本地密钥/密文存储技术端口，避免各模块自建底层机制。工作区内部包，经仓库构建与 Host 装配使用。

记忆账本与遗忘文件由[记忆服务](../../horizontal/memory/README.md#账本与遗忘文件)维护；同步改动日志、副本与冲突页位于 `packages/sync-journal`，同步引擎位于 `modules/sync-replication`。

## 核心原语与边界

- **Home 所有权锁（`src/adapters/storage-owner.ts`）**：`acquireStorageOwner` 是 Host、独立 Agent 与离线 Home 操作共用的 `.molis-runtime-owner.db` SQLite EXCLUSIVE 锁；同进程第二次获取也拒绝，不按 PID 放行。`assertStorageOwner` / `borrowStorageOwner` 只认同一 canonical root 与原 inode 的 live capability，一次只借给一个执行服务；`retainStorageOwner` 将 Catalog 寿命与单次借用分开。持锁进程不得用普通文件 API 开关该锁文件，避免干扰 POSIX 锁；快照与字节对照须排除锁与侧车。`hasOnlyStorageOwnerFiles` / `hasStorageBusinessFiles` 只读检查目录技术文件与业务条目，不授予采用或写入权。回归：`tests/security-invariants-home-storage-owner.test.ts`、`tests/security-invariants-home-storage-sdk.test.ts`、`tests/security-invariants-home-storage-host.test.ts`。
- **基线开库与只读观察**：`LocalSqliteStorage` 配置 `WAL`、`synchronous=NORMAL`、外键与 `busy_timeout`，`LocalSqliteJournal` 借用连接处理日志与幂等（不负责关闭连接）；`eventCursor(projectId, objectType?)` 按对象类型读 journal 游标，不提供订阅身份或重放。`openBaselineHomeSqlite` 先只读核对 `C-11` 空间归属（外来空间零字节写入拒绝），再开写连接并以 `applySqliteBaseline` 幂等 `CREATE ... IF NOT EXISTS` 建表（不再按 `PRAGMA user_version` 或 `:memory:` 结构比对拒开，硬守 `C-11`、`C-03` 与 `C-12`）。`openExistingBaselineHomeSqlite` 只读已有完整基线（外来或缺失归属报 `storage.space_ownership_mismatch`）；`openReadOnlyHomeSqlite` 提供 SQLite 强制只读连接；`readSqliteStore`（`sqlite-read-only.ts`）以 `immutable` 只读打开且不生旁路文件；`inspectCatalogFile` 对无 WAL 文件用 immutable 观察、对活动 WAL 沿同一项目连接只读事务观察，避免干扰常驻 POSIX 锁。`homeStoreRegistry`（`home-stores.ts`）约束 Home 路径唯一主人。回归：`tests/storage-baseline.test.ts`、`tests/home-plugin-read-cost.test.ts`、`tests/issue-home.test.ts`、`tests/security-invariants-project-metadata-sync.test.ts`。
- **空间归属与文件互斥**：`ensureStorageSpace` / `personalStorageSpace` / `teamStorageSpace` / `bindDatabaseSpace` / `spaceAssetRef` 维护不可变空间归属并拒绝重标记（详见[空间归属](../../docs/platform/STORAGE-AND-EXCHANGE.md#12-space-ownership)）。`runWithMolisWorkHome` 将路径解析绑定到当前 Home。`createAtomicFileDocument` 为可信组合根提供普通 UTF-8 文件的 `read` / `compareAndSet` / `withReadLock` / `compareAndSetChecked`（复用 SQLite 文件互斥锁，先核原字节再做同步校验后原子替换；坏 UTF-8、符号链接、争用或撤权均保留原文件）。
- **密钥、密文与证据正文**：
  - 已有钥匙串加密凭据主密钥读取失败后，同进程、Home 与配置停止自动重试并报 `KeychainUnavailableError`，不改密文、不自动降级文件存储。`createLazyFileSecretStore` 懒打开凭据库，读取未存引用不初始化后端；传 `{ keychain: "cached" }` 供被动服务复用已解锁缓存，未解锁时明确拒绝且不污染失败缓存。已有第 1 版 vault（含空 entries）保持原 backend 绑定，原 key 缺失或无效即拒绝、不换新 key。
  - `createLocalPayloadProtection` 复用本地 AES-GCM 与独立密钥身份指纹；密钥指纹或受保护数据存在时，缺钥/错钥拒绝读写且不自动换 key。`inspectSealedSecretsSnapshot`、`readSealedSecretSnapshotEntry`、`readExistingSecret` 与 `inspectEvidenceContentSnapshot` 只读认证快照或现行密文，不建目录/锁库/替代 key，并拒绝软硬链接。
  - `createEvidenceContentStore`（`src/adapters/evidence-content.ts`）在 Host 指定目录（Feed 用 `security/evidence/`）以共用密钥 `system:evidence:content-key:v1` 按内容寻址（`molis-work-evidence/sha256/...`）保存加密正文；缺钥、错钥或损坏密文拒绝读写且不生成替代密钥。`delete` 删单份正文，`collect({ candidates, isReferenced })` 仅在调用方核全无引用后回收。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 `package.json` 声明的子路径；下列链接仅用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/sqlite.ts](src/sqlite.ts) | 连接、事务、事件日志和幂等 |
| [src/adapters/local-security-paths.ts](src/adapters/local-security-paths.ts) | Home 作用域与安全路径 |
| [src/adapters/file-secret-store.ts](src/adapters/file-secret-store.ts) | 本地凭据与密文快照适配 |
| [src/search-store.ts](src/search-store.ts) | `search/search.db` 的切分、查询计划、开库与完整性检查 |
| [src/asset-blobs.ts](src/asset-blobs.ts) | 固定资产按 UUID 只写一次、流式读出与摘要校验 |
| [src/fixed-versions.ts](src/fixed-versions.ts) | 插件分区库里平台自有的固定版本表 `molis_fixed_versions`：建表与读写，插件自己的 SQL 碰不到 |
| [src/library-commit.ts](src/library-commit.ts) | 插件库写事务的唯一入口（提交前后钩子、保存点） |
| [src/derived-index.ts](src/derived-index.ts) | 派生索引唯一调度（提交前标脏、首次读重建、内存退避） |

可对照调用方 [apps/local-host/src/project-database.ts](../../apps/local-host/src/project-database.ts) 与依赖清单 [package.json](package.json) 阅读装配方式。

## 本地开发

在**仓库根目录**执行（Node.js 24+ 与仓库配置的 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-storage typecheck
pnpm --filter @molis-ai/molis-work-storage build
pnpm test:run tests/feed-security.test.ts tests/web-home-isolation.test.ts tests/secret-store-keychain-retry.test.ts
```

参考回归：[feed-security.test.ts](../../tests/feed-security.test.ts)、[web-home-isolation.test.ts](../../tests/web-home-isolation.test.ts)。

## 开发要求

- **底层连接与授权回调**：`openSqliteConnection` 封装 `node:sqlite`（版本随 `.nvmrc`），保留单句、参数个数、命名参数、布尔/`Date` 与写语句禁 `get` 等严格拒绝；错误名统一经 `sqliteErrorName` 读取结果码（不看 `error.code`）。`SqliteDatabase.setAuthorizer` 接入原生 `sqlite3_set_authorizer`，`nativeSqliteOwnerBoundary`（`sqlite-owner-boundary.ts`）执行插件行语句隔离。
- **分区库与连接池（`partition-library.ts`，`S-PR1`）**：`pluginLibraryFile` 仅接受插件 UUID 生成 `<root>/libraries/<plugin_uuid>.db`（非法名拒 `actions.input_invalid`）；`openPartitionLibrary` 建目录前后均查真实路径包含并拒绝库或 `-wal`/`-shm` 符号链接（`C-03`；新建前由 `precreateOwnerOnly` 以 `O_CREAT | O_EXCL | O_NOFOLLOW` 按 `0600` 预建，已存在及 `-wal`/`-shm` 经 `lstatSync` 拒绝符号链接并确认常规文件后再 `chmodSync(0600)`，避免 POSIX 重开关闭同路径 fd 丢失进程内 SQLite WAL `fcntl` 锁），开 `WAL + synchronous=NORMAL + foreign_keys=ON + busy_timeout=5000` 写连接、幂等建表、绑定空间并返回 `{ writer, reader, close() }`。`createLibraryPool` 按键懒开并按 Home 登记，`releaseHeldHomeSqlite(home)` 统一关闭；`idleMs` 是唯一回收旋钮，不设连接/行数/大小上限，用完须调 `dispose()`。回归：`tests/storage-partition-library.test.ts`。
- **Home 块共用库（`home-database.ts`，`C-12`）**：Home 级平台表收敛到 `HOME_BLOCKS = ["home", "observation", "search", "sync"]`（`<Home>/<块>/<块>.db`）。表仅由宿主经 `registerHomeTables` 登记（表名跨块唯一，幂等 `CREATE ... IF NOT EXISTS`，插件不进 Home 块）；`openHomeDatabase` / `withHomeDatabase` / `withHomeTransaction` 借用同块共用写连接（空闲 30s 关闭、不自动建不存在的 Home）。**共用连接严格仅借给同步函数**（禁跨 `await`，返回 Promise 或事务中重入借用均以运行时异常拒绝；需等待外部调用时拆成「同步读 → 借用外 `await` → 同步写」）；`homeTransaction` 统一管理 `BEGIN IMMEDIATE` / `COMMIT` / 回滚（回滚失败即关连接）。`forgetHomeProject` 在同块事务内执行登记的清理。回归：`tests/storage-partition-library.test.ts`、`tests/security-invariants-home-backup.test.ts`、`tests/home-store-baselines.test.ts`。
- **插件库写事务（`library-commit.ts`，`C-09`）**：`runLibraryTransaction` 是插件库 `BEGIN IMMEDIATE` / `COMMIT` / 回滚的唯一入口（仅收同步函数，`options.check` 失效或抛错即回滚）。提供 `beforeCommit`（仅宿主用于脏标记，不暴露给插件）、`afterCommit` 与 `savepoint`（回滚连同其中钩子一并撤销；事务结束后再用钩子拒 `actions.forbidden`）。回归：`tests/storage-partition-library.test.ts`、`tests/security-invariants-plugin-savepoint.test.ts`。
- **派生索引调度（`derived-index.ts`，`S-49`）**：服务总览索引（`search.db` 的 `overview_libraries` / `overview_rows`，[spec §6.1](../../specs/unified-partition-plugins/spec.md)）：写事务经 `join` 在 `beforeCommit` 标脏（锁序固定主人库 → 索引库，标脏失败记本进程可疑不挡主人写）、`afterCommit` 触发刷新；插件换包调 `partitionChanged` 标脏，停用/卸载/删分区调 `drop`（读不清分区清单时不误清）；读时仅刷新陈旧主人并分批让出事件循环，取消即释放源快照，失败退避 `retryAfterMs` 仅放内存。列表按时间与完整行身份稳定排序，游标对调用者保密。回归：`tests/storage-partition-library.test.ts`、`tests/partition-platform-services.test.ts`、`tests/security-invariants-home-overview.test.ts`。
- **备份与带版本文件**：`backupSnapshotSqlite` 以 SQLite backup API 复制含已提交 WAL 的快照（`online: true` 支持活库并发写入），校验版本、schema 与 integrity/外键并拒符号链接，供整 Home 备份编排（[HOME-DATA 第 7 节](../../docs/system/HOME-DATA.md#7-backup-hot-backup-and-restore-of-the-whole-home)）；静态非法报 `actions.input_invalid`，复制中改动报 `actions.conflict`。`versioned-file.ts` 的 `readVersionedFile` / `assertVersionedFileWritable` 只读判版、版本不符或损坏拒绝覆盖。

- 负责：SQLite（`WAL + synchronous=NORMAL`、幂等 `CREATE TABLE IF NOT EXISTS` 基线、单 Home 独占写锁）、文件系统、Blob、事务、备份与本地密钥存储的技术端口；系统搜索的本地全文索引适配（`openTextSearchIndex`，`{home}/search/search.db`）。
- 不负责：Module schema 的业务含义、跨 Module 查询；搜索来源的发现、同步与权限（归 `horizontal/search`）。
- 公开入口：`@molis-ai/molis-work-storage`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/storage`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`；第三方依赖见 `package.json`。方向：平台包只依赖 contracts/platform 与更低层平台包（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 密钥与正文存储跟随创建时的 Home，不靠切换全局变量混用目录。证据正文只有一把密钥，目录由 Host 选（Feed 用 `security/evidence/`）；已有正文缺钥或认证失败时原错误传回，密文与密钥记录不变。环境口令只用 `molis-work-secretstore-v1` 派生，旧盐不参与读取。
  - 钥匙串主密钥读取失败后，同一进程、Home 与配置停止自动重试；不改密文、不自动降级到文件存储。
  - 已有现行第1版 vault（包括 entries 为空）时必须读取它绑定的原有有效密钥；缺失或无效即拒绝读取、写入和后端诊断，不生成替代 key。恢复原 key 后可重新打开。回归见 [secret-store-missing-key.test.ts](../../tests/secret-store-missing-key.test.ts)。
  - 密文快照预检必须只读，不创建锁/目录/key；密文中有任一条认证失败就整体拒绝，不能因活 vault 损坏而拒绝检查健康快照。明确恢复读取仍核原 key、普通单链接文件及调用 owner 的引用归属。
  - 只有部分操作需要凭据的服务用 `createLazyFileSecretStore`：读取尚未保存的引用不初始化后端。
  - 写之前的检查只有一份（`writableFile`：按现行格式读出文件，再查除被删那一条以外的每个条目都是现行的密封格式），`put`、`delete`、`createIfAbsent`、`deleteIfPresent` 和导出的 `assertSecretStoreWritable(home)` 共用。后者先按 `SECRET_STORE_FILE` 调 `assertVersionedFileWritable`（拒绝码与别的带版本文件相同），再问 `writableFile`；只读、不解密、不要主密钥、不建锁库和目录。只读的 `get` 只看自己那一条，别的条目坏了照样读得到。
  - 原子文件写入、日志与幂等记录由这里提供，Module 不各建一套。
  - 搜索索引是可删除的派生缓存：文件缺失、损坏或 schema 版本不符时清空重建，不读回任何业务事实。
  - 索引切分：中日韩每字单独、相邻两字成词，其余字母数字按小写词、查询用前缀；候选必须在原文（NFKC、小写）里真实出现才返回，两字中文与 `Q4` 这类短词可查。
  - 正文由读取器提供的条目，只对能读该种类的调用来源返回。
  - 项目被删除时清掉它在个人库里的行：`forgetHomeProject` 对已存在的块在一个写事务里运行表主人声明的 `forgetProject`（块不存在就不创建）。
- 知识卡（`horizontal/knowledge`）与搜索索引（`horizontal/search`）的 SQLite 语句读取整数使用 BigInt，避免全文索引遗留的 64 位内部行号导致返回抛错。回归：`tests/knowledge-cards.test.ts` 与 `tests/model-first-setup.e2e.test.ts`。
- 跨分区证据持有账本（`src/adapters/evidence-ledger.ts`，`EVIDENCE_HOME_TABLES`，`S-98`）：持有者与记录类型从本包根导出，回收权限使用 `PLUGIN_EVIDENCE_COLLECT_PERMISSION`。表 `evidence_holds` 落在 `home/home.db`，释放和登记候选同事务提交，随后持写锁复查并回收无引用加密正文；失败候选保留至下次重试（`evidence-content.ts`）。回归：`tests/feed-evidence-holds.test.ts`、`tests/partition-platform-services.test.ts`。
- 改动后必跑：`node scripts/run-tests.mjs tests/sqlite-driver-conformance.test.ts tests/sqlite-build-options.test.ts tests/storage-baseline.test.ts tests/versioned-file.test.ts tests/security-invariants-versioned-file.test.ts tests/home-store-baselines.test.ts tests/secret-store-keychain-retry.test.ts tests/secret-store-format.test.ts tests/home-backup-recovery.test.ts tests/plugin-private-storage.test.ts tests/system-search.test.ts tests/feed-local-history-delete.test.ts tests/project-deletion-owners.test.ts tests/project-deletion-studios.test.ts tests/security-invariants-secret-snapshot.test.ts tests/secret-store-missing-key.test.ts`
- 空间归属改动另跑：`node scripts/run-tests.mjs tests/space-ownership.test.ts tests/web-home-isolation.test.ts`。
- 相关手册：[docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)
