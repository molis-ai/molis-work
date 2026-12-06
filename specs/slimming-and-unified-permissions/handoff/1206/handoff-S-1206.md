# S 线交接给 X 线（S 写，12-06）

## 1. 推送情况（统筹 12-06 叫停时）
- **没有推进公共分支 `batch/113-final` 的提交**。只推了自己的分支，由核心线并：
  - `origin/s/113-s-one-partition-host` @ `4e7f219544`（基于 main `ea48f96147`）：删 HomePluginHost 那刀的**半成品** WIP。已做：删 `home-plugins.ts`、`home-plugin-executor.ts`、`plugin-project-cleanup.ts`；`home-plugin-http.ts` 改名 `shelf-part-http.ts`；新 `shelf-part.ts`（宿主按固定身份挂置物架）；modules/shelf `home-plugin.ts` 改名 `part.ts`；contracts `plugin-registration.ts` 删 `runtime`；plugin-runtime `public-api.ts` 导出供挂载用；project-host、local-web-actions、scope-installations、project-plugin-ports、plugin-owner-files-entries（改到一半）等约 30 个文件。**未构建、未跑任何测试**；其余约 25 个 `homePlugins` 调用方（web-request、plugin-page-http、plugin-directory(-http)、web-catalog-settings/routes、surface-*、blueprint-host、kit-actions、permission-host、plugin-connection-slots-http、plugin-trust-actions、task-grant(s)-*、web-context-onboarding、running-plugin-text、runtime-project-copy、runtime-sync-discovery、ui-text-provider、web-capabilities、web-project-pages/context、agent-host-composition、authorization-action-owners、assistant/*）、测试、文档与 Skill 都还没改。子代理被中途停下，改动**未经复核**，接手先通读 diff。
  - `origin/s/113-s-native-ext` @ `9fc02c2fa6`（113-5 ②，见第 2 节）：本机相关测试当时已过（见 `s-native-ext-plan.md`），未跑全量。
- **还没跑完的测试**：删 HomePluginHost 那刀全部没跑（构建都没跑）。

## 2. 还在别处的半成品
- 分支 `s/113-s-native-ext`（113-5 ②，自带插件进单扩展进程 PR① 前三段，3 个提交，**未推**，在本机工作树 admiring-mendeleev-38c463 的分支上）：
  - `66183dc757` ExtensionHost 非 Mac 只套 Node 权限模型；每个插件一个 worker、实例各一张函数表；信号与函数属性跨进程。
  - `78ab86fcc7` 宿主交出的句柄回到宿主时是它自己的对象（事务交还给服务）。
  - `9fc02c2fa6` 自带插件构建成代码包（`dist/builtin-plugins/<uuid>/`）；同步借出的句柄活到整次操作；测试插件的代码包工具 `tests/fixtures/plugin-code-package.ts`。
  - 方案、裁定、内存数字、夹具分批：`s-native-ext-plan.md`、`s-native-ext-fixture-batches.md`。剩下的步骤见那两份（等 #2656、#2627 合入后做宿主侧：夹具入口改代码包目录、partitionSync 进代码包、local_tools 同意进统一权限服务、内置即同意落统一权限服务并删 owns()/inProcess/execution 分叉；PR② 与 C4+X5 同批，删宿主演示通道）。
  - 已推到 `origin/s/113-s-native-ext` @ `9fc02c2fa6`。

## 3. 还没做的事（编号沿用 s-one-host-plan-1206.md）
### 3.1 Inbox 迁库 + 项目日志自有库形态（已读完、未改一行）
- 插件侧照 Risk `fe28d546e7`：`plugins/native/inbox/src/database.ts` 改 `INBOX_DATABASE`（`PartitionPluginDatabaseDeclaration`，`deletion: { label: { key: "inbox.project-deletion.data" }, order }` 排在 Risk 的 70 旁）；`manifest.ts` 改 `databases: { partition: INBOX_DATABASE }`，保留 `journal:project` 权限；`plugin.ts` 由 `services.project_database` 改 `services.database`（约 95–160 行：读绑定、`database.transaction`、`tx.journal.appendEvent`）；三语词条、README。
- 宿主侧：开分区库处（`plugin-home-database-client.ts` 的 `openPartitionPluginDatabase` / `partition-plugin-assembly.ts`）在 Manifest 有 `journal:project` 时（沿用现有那一处声明，不加新开关）对库的写连接执行 `LOCAL_JOURNAL_SCHEMA_SQL`，读写两条连接各建 `LocalSqliteJournal`，走同一个 `projectJournalBinding`（`plugin-project-journal.ts`，`project_id` 取实例分区、`actor_id` 取宿主），挂到 `services.database` 的事务上，与项目库形态同一写法；`nativeSqliteOwnerBoundary` 保持插件 SQL 看不见 `events`/`idempotency_records`；去掉 `plugin-host-services.ts` 约 162/307/382/425 行「没有 project_database 就拒」对有分区库插件的那几处。共享库日志路保留给 Goals、Feed。
- 测试：S-63 `tests/security-invariants-plugin-project-journal.test.ts` 加跑一遍自有库形态（只加不改）；inbox-*、`security-invariants-attention-inbox`（只改装配）、project-database-baseline、home-library-declaration、project-deletion-declarations/owners、primitive-catalog-bar。
- 文档：HOME-DATA、CONTRACT-CHANGES、S-63 代码位置列、113.md、`skills/molis-plugin-dev` 日志一节。
- 创建号规则（113.md「删后同 ID 重建」挂 Inbox 搬家刀）：Inbox 自己的表只有场景绑定，条目归注意事项主人，初看不适用，未最终确认。

### 3.2 Goals、Feed、Schedule 迁库（顺序 Inbox → Goals → Feed → Schedule）
- 各服务的自有库做法与四件待拍板的事见 `s-own-library-decisions-1206.md`（日程定时任务放哪、提醒撤权后发不发、Goals 本人决定跨库、Feed 条目与成果是否同提交）。未拍板前别动这三个插件。
- 关联账本 contextLedger 随 Goals 落（Goals、Feed 共用）；Feed 的定时唤醒改用已有 `services.due`；最后一个用到旧注意事项 join 的（Goals、Feed 里后迁的）删 join 与主库两张表；Feed 是项目日志共享形态最后用户，删它；Schedule 是 `overview.join` 最后用户，删 `plugin_overview_rows` 与 `services.overview`。

### 3.3 删 `databases.project` 与主库组实例（原第 7 刀，四插件迁完后）
- 删 `databases.project`、`plugin_project_databases` 账本、`PluginProjectDatabase` 合同（plugin-runtime `project-database*.ts`、`project-snapshot.ts`、`plugin-upgrade-steps.ts` 相关段、contracts `plugin-database.ts`/`plugin-host-services.ts`/`plugin-data-sections.ts`、宿主 `project-plugin-databases.ts`、`project-database-schema.ts` 的 `PLUGIN_PROJECT_DATABASES_SCHEMA_SQL` 等）。
- 拆主库组实例 `PARTITION_MAIN_GROUP`：git、diff、夹具、无分区库安装包各自成实例；删 `startGroupInstance`、`openHomelessPartition`、`ProjectPluginState.platform`、`currentProjectPlatform`/`runningProjectPlatform`、installed-plugin-host 的 `projectPlatform`；改 `specs/unified-partition-plugins/unified-assembly-design.md` §2.2。
- `databases.home` 一并删（外装包可能还声明它，`installed-plugin-libraries.ts`、`plugin-install-service.ts` 的 `validateInstalledHomeSchema`、`plugin-host-services.ts:281`；X 线去签名那刀碰同样文件）。
- 会动的 S- 项：S-46（删）、S-91（改指向）、S-upgrade-plugin-steps-scope（收窄）、S-49、S-68、S-partition-isolation。按规矩先列给统筹。

### 3.4 ③ 存储收敛与 113-4 ②
- D2-01 Artifact + 过程项合表加 `visibility`（与 A 线「只存引用」排先后）；plugin-install 产物与 personal-space 存储收敛（并进 ③ 或紧随）。未开始。

## 4. 已定口径
- 置物架是平台挂载：宿主按固定身份起它（无安装记录、同意账本、监督器、升级、启停），不进插件目录/设置/信任/连接位；按安装号认调用者时从 `host.shelf` 取它的固定记录。`HostSurfaceRegistration.runtime` 删。
- 每把「旧 join」由最后一个用它的插件的迁库刀删；新的自有库形态必须和第一个真实调用方一起落（零死代码，不只带测试夹具）。
- 项目日志自有库形态：平台写、记调用者身份（S-63 不变），不改成插件自己写表。
- 113-5 ② 的裁定（非 Mac 只用 Node 权限模型、每插件一个 worker、local_tools 同意进统一权限服务、内置即同意落统一权限服务、srcdoc 另刀、C4+X5 并进 PR②、宿主演示通道归 S 删）见 `s-native-ext-plan.md`。
