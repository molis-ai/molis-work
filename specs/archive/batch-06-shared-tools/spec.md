> 归档（2026-12-08）：本专项已完成或已由第 113／113.1 批吸收替代，仅作历史设计参考，不再作为现行开发依据。

# 第 06 批成果固定、平台资料产生者与 SDK 公用工具

状态：已随第 06 批 [#2009](https://github.com/molis-ai/molis-work/pull/2009) 合入 main `a720834a09`（2026-11-13）。N12 四插件采用、Files 退役与 SDK 共用实现完成；真实 Home 采用另授权，剩余真实 Home 与本人验收。

这是 [06-2](../../post-anticorruption-roadmap/reference/batches/06.md#batch-06-item-2) 与 [Files 退役](../../post-anticorruption-roadmap/reference/batches/06.md#batch-06-item-1) 的 S1 技术切片。原需求沿用 [审查台账 N12／N13／N15／N16](../../../docs/reviews/adversarial-review-2026-11-01.md)、[项目资料 WMD §5–7](../../product-flow-governance/workspace-and-materials-design.md) 和 [06 批 11-08 方案](../../post-anticorruption-roadmap/reference/batches/06.md#batch-06-plan-2026-11-08)。第 05 批公共资料合同已随 #1979 合入。实施目标沿 06 批的合同、消费者切换、迁移回读、删除和完整体验验收。分片状态与证据见各节。

## 1. 使用结果和切片顺序

- 在文稿、表格、问卷或演示稿里固定当前版本，仍从原入口得到一份可打开的成果。发布提交和对象上的成果引用一致。中断恢复要保全已固定内容与后来的编辑。并发编辑、移动、撤权或取消时，失败落在原入口，用户可重读后按现有权限重试。
- 项目资料和 Coding 使用同一份文件树、阅读和选择能力。用户看到当前文件，也能固定一份全文或选区供 Diff、Text Stats 等使用。重开项目时旧引用仍可读，目录当前权限仍由现有入口判断。模型可按既有资料授权引用，人工浏览和固定独立于模型。阅读位置与临时浏览目录属于工作台界面。界面的定样与本人验收沿 WMD 和 06-1 走。
- S1 先审两份合同，各自解决阻塞。成果固定的存储决定单独卡住其四个消费者。平台资料生产和迁移可按 §3 继续预审。S3 与 S1 的共享核心由同一轨道接力。S5 在合同可用、UI 走查和旧数据回读条件具备时切换消费者。S6 在回读和切换都通过后删除 Files。全批一个 PR，合同最终头合审。

## 2. N12 成果固定合同

### 现状与边界

`services.artifacts.join(tx, write)` 已用于 Feed 的项目事务。Host 的 [plugin-transaction.ts](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/apps/local-host/src/plugin-transaction.ts) 以客户端和存活期识别事务，成果 owner 在同一项目连接内执行 `head/publish`、提交成果和事件。现有 [S-100 拒绝测试](https://github.com/molis-ai/molis-work/blob/66a8234cbd28130eec53947bdf304f8fc531f96a/tests/security-invariants-plugin-artifact-join.test.ts) 覆盖串行动作、错误事务、异步闭包、保存点回滚及撤权。

Dataset、Form、Pages、PPT 声明的是 `databases.home.project_rows`。项目实例有插件独立的 Home 库连接，多个项目共享这个库，行用 `project_id` 区分。成果仍在 `projects/<project_id>/molis-work.db`。插件现有流程依次写 pending、向成果库注册固定版本、更新原对象的固定引用。待处理记录包含原作者、源对象版本和快照。移走后回来时，用成果线最新版本与对象计数共同确定下一版本。Pages 恢复时只在原 Goal 关联未被后来编辑修改的情况下更新它。实现在四个插件的 `promote.ts`、`store.ts` 和 `database.ts`，并与各自复制、移动、删除和同步判断相连。

两类连接都默认 WAL，见 [plugin-database.ts](https://github.com/molis-ai/molis-work/blob/66a8234cbd28130eec53947bdf304f8fc531f96a/apps/local-host/src/plugin-database.ts) 与 [storage/sqlite.ts](../../../packages/storage/src/sqlite.ts)。双事务有半提交窗口。WAL 下用 `ATTACH` 虽能处理同一进程里的拒绝与回滚，机器在 COMMIT 中断仍可只提交一个文件。现有 WAL、两个事实位置、所有旧 pending 恢复语义三项同时保留时，无法直接复用同库 `join` 达成跨库原子提交。[SQLite ATTACH](https://sqlite.org/lang_attach.html) · [SQLite 多文件提交](https://www.sqlite.org/atomiccommit.html#multi_file_commit)

### 存储选项与开工条件

| 路径 | 收益与代价 |
| --- | --- |
| **独立预审选 A 作隔离验证：Host 私有的多文件回滚日志事务** | 原表、位置和 DDL 可保留。以既有项目连接为磁盘 `main`，由 Host 用固定别名附加同一个 Home 的精确插件库。沿用成果 writer、项目事件、两库复制日志，以及已绑在该项目连接上的监督器。两份库使用支持 super-journal 的回滚日志和同步配置。把 journal 模式统一在库打开策略，连同升级、快照、备份和关闭一起核对，点击固定时沿用已核实的模式。项目库供所有插件使用，须证明并发读、两库锁顺序、异常恢复、同步和耗时可接受。 |
| B：将可固定的文档行与其依赖搬到项目库 | 一份 WAL 文件，复用 Feed 的提交边界。要搬四份数据、更新 project_rows／项目表声明、个人分区、移动／同步／复制和升级，且偏离本批保留 Home 行的决定。只在 A 因并发、封装或耐久性不成立且用户选择改范围时重新设计。 |
| C：由成果库接管跨库恢复日志 | 可以保留 WAL 与分库。要新增耐久状态、隔离半成品、恢复/清理权限规则和连续升级。重启后可自动补写的时机会碰 S-18，尤其是原调用已撤权的情形。本批取舍先审 A。 |

**采用前隔离探针。** 用仓库 `openSqliteConnection`、Node 24.15.0／SQLite 3.51.3 和两个磁盘文件做了隔离探针。两库使用 `DELETE`／`FULL`。在项目主文件已出现新 pin、Home 文件尚无新值、super-journal 和两份回滚日志均在时中止进程。两次重开均得到旧业务行、事件和两库复制记录。32 MiB 负载只用于拉长 COMMIT 窗口。同版本 CAS 失败及显式抛错均双回滚。`busy_timeout` 设为 100 ms，实际 125–148 ms 才拒绝。任一侧长读阻塞 COMMIT，Home 写者阻塞 `BEGIN IMMEDIATE`。该探针未走产品开库、权限和备份路径，未覆盖断电和 super-journal 删除后的中止窗口。

采用 A 前，以现行 Host、成果 owner 与真实两库日志重复验证 BSH-02、BSH-03。正常启动与升级在 `StorageOwner` 原租约下，先从 Catalog 与已登记的 Manifest 导出路径，校验回滚日志 footer 和 super-journal 名单形成精确闭包，再将配对的库及日志复制到私有临时目录，在副本中重定位日志路径并用同一 SQLite 驱动恢复。只凭 `immutable=1` 会读到未提交的 owner/version，已实测其从表面同空间 v2 回滚到外来 v99。先验恢复副本的空间、版本、项目根和库登记，再重核原租约与文件身份，交给 SQLite 恢复原件。未知路径、外来库和较新版在原件写开前拒绝。业务预检与升级 stamp 快径排在恢复之后。离线 Home 快照和恢复目标只做检测，发现未恢复的事务时拒绝并提示先走正常恢复，保持快照源只读。已有 `snapshotFileStat` 可核普通文件、规范路径及硬链接。进程中止后剩余的零头日志由 U1 既有独占校验处理。项目 SQL worker 当前会重设 WAL，须服从项目库 owner 的模式。实测通过后由存储主人技术裁定，再同步 [Home 数据说明](../../../docs/system/HOME-DATA.md) 与 [升级链的日志及快照说明](../upgrade-continuity/upgrade-chain-design.md)。真实 Home 的操作窗口另约。若 A 需要放宽授权、长期冻结访问或改变产品语义，回合同台处理具体阻塞。

候选的项目库、Home 库和项目 SQL worker 统一采用 `DELETE`／`EXTRA`（3）。原 WAL／FULL 的单库写入有耐久承诺。SQLite 的 rollback DELETE／FULL 在提交后立即断电时可能回滚上一笔已确认写入。EXTRA 在删除 journal 后同步目录。此前 FULL 探针只证明多文件 COMMIT 的进程中止窗口。平台测试使用实际打包驱动，包含带 Unicode 的 Home 路径。[SQLite synchronous](https://sqlite.org/pragma.html#pragma_synchronous)

| 检测状态 | 同一 Home 租约下的处理 |
| --- | --- |
| 热 child 无有效 marker 回指 | 核恢复前像后由 SQLite 单库回滚。super 已创建、child 尚无回指也可到达此状态。 |
| WAL 改用 DELETE 时中止 | SQLite 先 checkpoint 并关掉 WAL，再用单库回滚日志改第 1 页。原头仍是 2/2、无 WAL/SHM 且只有无回指的单页日志时，同样预演并核前像。恢复留下原 WAL 模式，可信项目或库在正常打开时再切换。 |
| 可信双库 marker 有活回指 | 第二份 child 可能尚未写回指，或先前恢复已删除。按同序在副本原生回放并验身份，才恢复原件全组。 |
| child 的可信 footer 指向已消失的 marker | 保留已提交像，由 SQLite 完成各 child 清理。 |
| 没有活回指的孤立 marker | 核全部候选均无回指并证明是这两库的受控残留，才精确收尾。 |
| 外部路径、链接、未知或冲突标记、较新原像或不合格恢复像 | 保留原件和日志并拒绝。不得移动升级 stamp 或修改外部哨兵。 |

候选库的中央普通写开拒绝尚有待恢复日志的路径，覆盖 baseline 现有 776 回退。U1 `finishInterrupted` 的快照回滚会清侧车，所以同锁恢复校验还须排在这一步之前。快照只读检测未恢复 child 与孤立 marker，阻止 marker 被当作普通文件入档。恢复目标同样只检侧车，仍允许用备份替换不透明的原目标；只读检测不要求其 Catalog 或版本可用。恢复用例覆盖盖 stamp、U1 未完、恢复时再次中止、marker 前后、独立单库和备份回读。缺失 child 的重入依赖原租约和 SQLite 自己管理的日志，手工删除日志留为拒绝或未知状态。

预演副本放在现有快照排除的 `upgrade` 内私有临时目录，使用短文件名。镜像原相对路径会让原本可打开的 480–500 字节长路径超出当前 SQLite VFS 上限。重定位保留原 marker 路径的非 ASCII 字节，并按改写的 ASCII 字节和调整副本 checksum。footer 只承认已登记路径及 SQLite 可产生的 checksum 编码。判定前像由打包 SQLite 重放，解析器不写原件的页或日志。原租约和文件节点复核在写开原件之前。再次启动在同锁下收尾自己格式的废弃预演目录。

后续构建遇到已登记库的旧回滚前像，先按现行升级链校验有连续步骤、原像和回放像均未超过支持版本、空间和对应 owner 仍匹配。只有原生回放完成后才由 U1 升级。候选首次建库先走已有 WAL 初始化和绑定，完成基线后再选 `DELETE`／`EXTRA`。版本 0 只有在同租约、精确登记的单个 Home 库、无双库 marker／回指且回放确认空库或仅有同空间绑定时，才可以回到已有初始化入口。原像已声称业务版本而回放归零时拒绝，由原构建先收尾。双库回放两边都须带有效空间、项目根与安装声明。

旧 pending 从原构建的发布入口由仍具权限的原作者完成。候选启用前持 Home 独占锁只读预检四库，覆盖所有项目行和个人分区，原构建须停止写入。仅未完成记录为零才启动新发布入口。非零时拒绝候选启动并列出需原作者恢复的对象，保留快照及原列。隔离用例须用原入口证明原作者恢复与后续编辑保留。期限明确的存量续接如确需另定，先登记 `CONTRACT-CHANGES` 的「当前保留机制」并获准。删列须有连续升级段。真实采用窗口须保留可启动的原构建和配置。由仍具原权限的作者经原入口结清后停止原 Host 及写入口，再让候选持同一 Home 的独占租约检查全部分区。发现非零时，候选在 U1、模式转换和插件激活之前拒绝并释放租约。只有先前已有热日志会先由 SQLite 原生恢复，拒绝不产生新的业务、升级或安装写。此时仍用原构建处理遗留项。新构建没有接手旧回执的入口，隔离验证也未核实真实 Home 的待处理数量。

Host 接线回修在同一真实租约下依次做原生日志恢复、pending 零检查、U1 stamp 或未完步骤。候选新读开和写开之前先核主库、WAL、SHM 的精确普通文件身份，避免只读 WAL 连接改写链接指向的外部文件。项目模式资格与恢复使用同一份可信 Catalog 路径，再验项目根和当前空间。未登记的 staging 或单独项目库仍走原模式。已实测 Node 24.15.0／SQLite 3.51.3 在 WAL 改 DELETE 的第 1 页写入前中止，原头 2/2、无 WAL/SHM，回滚日志有一个 4096 字节页及 512 字节日志头所在扇区。原生回放保留旧 WAL 与已提交业务行。[SQLite 模式切换实现](https://raw.githubusercontent.com/sqlite/sqlite/version-3.51.3/src/vdbe.c)

### 合同与调用链

```ts
// PluginDatabase
transactionProjectRow?<T>(id: string, write: (tx: PluginProjectRowTransaction) => T): Promise<T>;

export interface PluginProjectRowTransaction {
  read(): PluginSqlRow | null;
  compareAndSet(expectedVersion: number, changes: Readonly<PluginSqlRow>): boolean;
}

// PluginArtifactClient
join?<T>(tx: PluginDatabaseTransaction | PluginProjectRowTransaction, write: (writer: PluginArtifactWriter) => T): T;

// PluginProjectRowsDeclaration
readonly artifact_join?: {
  readonly table: string;
  readonly id_column: string;
  readonly version_column: string;
  readonly artifact_id_column: string;
  readonly artifact_version_column: string;
  readonly write_columns: readonly string[];
  readonly pending_column?: string;
};
```

| Manifest owner | `artifact_join.table` | 额外可写列 |
| --- | --- | --- |
| Dataset | `datasets` | `updated_at` |
| Form | `forms` | `updated_at` |
| Pages | `pages` | `updated_at`, `goal_id` |
| PPT | `presentations` | `updated_at` |

四张表已是 `project_rows.tables` 的直接根表，项目列为 `project_id`。
`artifact_join` 是这条规则的一处有意例外：表仍归各插件 owner，Host 只按 Manifest 声明的表、主键列与可写列生成 SQL，并在 row authorizer 下执行；`tooling/gates/table-owners.json` 看不到动态表名，这条由 Manifest 形状校验与 `boundArtifactRootRow` 的列检查兜底，不在门禁里重复登记。其余现有字段分别为 `id`（TEXT 主键）、`version`（INTEGER）、`artifact_id`、`artifact_version` 与 `publication_pending_json`。SDK 验证字段形状、标识符与直接根表，Host 核现行 schema 的键、列与类型。项目、主键、版本、成果引用和 pending 不进入插件可写列名单。根行读取与 CAS 的两个身份键使用精确二进制匹配，更新冲突时回滚。被更新的列不能是外键目标，避免隐式更新其他行。声明和物理库仍归各自插件 owner。

1. `*.promote` 与 `*.artifacts.pin` 共用原 owner 固定入口。四个插件的这八个动作当前都是串行，均已声明本库读写和 `artifact:write`。采用时只将这八个动作改成 concurrent。新事务要求仍在运行的本项目、本安装与世代的 concurrent command。Host 直接等待 Runtime 捕获的 `scope.caller.beforeEffect()`，随后检查仍是同一调用。每次根行／成果操作以及 COMMIT 前再查原调用、取消、当前授权、安装世代和事务存活。插件只给对象 id 和同步闭包。
2. `artifacts.join` 仍凭当前活着的 Host 句柄。普通 Home 事务交给 join 时拒绝。Host 持当前真实 Home 租约，从 Catalog 项目连接、登记的 Home 库、同一空间和文件身份导出固定别名。核本项目磁盘 `main`、两库模式与同步级别后开始同步事务。根行按可信 `project_id + id` 读，CAS 加 `expected_version`。SQLite native authorizer 约束附属 schema、表和列；所需原生常量由 Storage 的 SQLite 驱动提供，缺失即拒绝。原版复制触发器按精确 SQL 核验，限制到同附属库的根行读取、技术表和 owner 声明的版本追踪表。根行句柄、writer 和回调同步失效。项目内个人分区沿 Catalog 归属核对。公开 `v1 --db` 的 Goals 管理入口和插件开发入口保持现行调用。移动测试用真实 Catalog 项目。
3. 插件用根行快照与现有 writer `head`、`nextPinnedVersion` 计算下一版，对上一固定版保留 `readOwn` 的快照、类型和 origin 校验。继续由插件生成名称、快照、类型与 origin。每次 Home join 只接受一次实际新 pin 和同一根行的一次成功 CAS。拒绝 `replayed`，核 `pinned` origin 的对象 id 与源 revision，向插件返回发布结果前先捕获实际 ref 原语，Host 增加业务行版本。新路径署名沿四家现行 `caller.actor_id`，Feed 旧 join 保留原署名。重复 pin、CAS 失败或缺一方时，即使闭包吞掉拒绝也回滚。成果、项目事件和两库复制日志沿现有 owner，完成通知等到最终提交。原 pending 仍由旧入口恢复，候选的空 pending 路径保持 `recovered` 字段并返回 `false`。
4. 同步闭包放在 Runtime 现有只读子调用里，子调用不给写用的 `beforeEffect`、保留授权或后台权。普通 `artifacts.publish`、过程项、数据库事务和嵌套命令均遵守现有只读拒绝。专用根行与成果 writer 只接受该子调用中的确切活句柄，并向原调用查实时授权。回调返回可结构化复制的数据。同步检查和 `structuredClone` 在子调用内、COMMIT 前完成，复制失败回滚。子调用 helper 只收到 Host 的 `void`，外层 Promise 收到数据副本。回归覆盖 `result.then` getter 和普通 publish 尝试并检查零副作用，并用一份实际较大的固定结果量复制成本和字段一致性。保存点、写入失败、回调失败及最终拒绝都须保全原行和原固定版。相同 `expected_version` 竞争只成功一次。移出后移回时沿原成果线续号，比较读取保留原 origin。已经发出 COMMIT 且未得到结果时重读，停止自动重试。
5. `relocate` 的五份业务移动仍归 Dataset、Form、Pages、PPT、Lingguang。跨分区撤权回退走 placement。N22-06 的 `normalizeProjectId` 已合入 #1893。块③在固定切换后比较五个 `duplicate` 的子行、回执、来源和 id 语义。Coding 当前没有 `duplicate`。只有确认某段纯协议在五家语义相同后才共享。复制整体、表 SQL 和事务留 owner。块⑤对齐 §4 的公用工具。

公开源码为 contracts `platform/plugin-artifacts.ts`、`platform/plugin-database.ts`，已有 `platform/plugin.ts` 出口，变更快照 `tooling/gates/api/contracts/platform/plugin.txt` 由主会话和 #1999／#2000 排接力。SDK 内部 Manifest 检查在 `project-rows-declarations.ts`。Host 涉及 `plugin-project-rows.ts`、`plugin-database*.ts`、`plugin-artifact-join.ts`、`plugin-host-services.ts` 与受控附库。`storage/sqlite.ts`、Host `project-database.ts`、`project-statement-engine.ts` 对齐开库，可信恢复接入现行升级／快照入口。四插件只在平台证据通过后改 `database.ts` 声明、owner 固定逻辑和八个动作的调度。用 `pnpm api:update` 和 `pnpm actions:update` 核快照，固定动作 id、版本与输入输出形状延续现行合同。

### 开工前检查

| # | 本片结论 |
| --- | --- |
| 1 | 四插件拥有源对象，成果 Module 拥有固定版，Storage 管提交与日志。读取继续经当前 owner。 |
| 2 | 声明和方法在公用合同中。使用现已能登记 `project_rows` 且获同进程执行许可的 Runtime 项目插件。现行沙箱边界仍拒绝该 Home 库形态。 |
| 3 | 八个既有动作保持一个注册来源及原 action id。项目、行为者、安装和世代取自 Runtime。 |
| 4 | 一个批次 PR 内更新两处公开合同和四家消费者。并行快照由主会话协调。 |
| 5 | Host 管跨库装配，Storage 管数据库机制，Module 复用现有 writer。四个插件保留自己的快照编解码。 |
| 6 | 保留两库的表位置、版本和 schema。根行操作按表主人声明生成，现行两库复制触发器参与事务。 |
| 7 | 旧式发布停写且待处理归零后切换。遇到非零保留数据并拒绝候选。 |
| 8 | S-18 与 S-100 补实际拒绝，恢复边界补外部路径、错误归属和较新库拒绝。 |
| 9 | 原动作请求次数保持。隔离比较实际打开／附库、事务、目录与授权调用次数，另测冷启动和持读写锁等待。 |
| 10 | 验证旧固定版本、移动回读、COMMIT 中断、升级快照和离线备份恢复。 |
| 11 | 仍只固定用户要留的现有声明成果类型。 |
| 12 | 不涉及，保持已有界面入口和结果形状。 |
| 13 | 复用既有权限、冲突和发布错误。若恢复需要独立错误，用 storage 或 Host 现行错误 owner 声明。 |
| 14 | 已占的 `platform/plugin.txt` 由主会话安排。优先避开 Runtime/SDK 总入口、`storage/index.ts`、`sqlite-baseline.ts`、`plugin-platform.ts` 和 `project-host.ts`。 |
| 15 | 插件按一套声明和调用面使用。平台复用现有 owner 与写授权。助理从原动作读写。Goals、工作流、MCP、同步保有现有引用与日志。后续同类只需注册本库根行；本批先支付开库模式、恢复和并发验证成本，受 BSH-02／03 与存储主人裁定约束。 |

### 实测基线

在 `d8d527b78` 正式构建上，用固定时钟的隔离 Home 通过四个实际 HTTP `promote` 入口，各连续固定三版。SQLite 及目录探针只在请求内启用，后台定时器暂停。`BEGIN` 包含只读事务，`COMMIT` 与根行更新为 SQLite 实际语句次数。

| 插件 | 开库 | BEGIN | COMMIT | 保存点 | 附库 | 根行更新 | 目录读取 | discover 三次样本 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Dataset | 8 | 11 | 3 | 0 | 0 | 2 | 8 | 3, 4, 4 |
| Form | 8 | 11 | 3 | 0 | 0 | 2 | 8 | 3, 4, 4 |
| Pages | 9 | 12 | 3 | 0 | 0 | 3 | 9 | 3, 4, 4 |
| PPT | 9 | 12 | 3 | 0 | 0 | 2 | 9 | 3, 4, 4 |

用四个原版 Manifest 的真实复制 schema 在独立磁盘文件测附库。`mode=rw` 拒绝缺失目标，四次根行 CAS 各追加一条相应复制记录。触发器读取根 `project_id/id/version` 与 `replica_state`，写入 `replica_changes`。Pages 按 tracking 声明写 `pages_editor_versions`，其余三家写各自聚合编辑版本表。SQLite authorizer 报告这些读写属于附属 schema。该探针尚未接入产品守卫。

隔离平台验收已执行 `tests/plugin-home-artifact-join.test.ts` 的 5 项和 `tests/plugin-home-rollback-recovery.test.ts` 的 7 项。权限、精确行、CAS、成果、事件和两库日志走真实 SQLite 与成果 owner。恢复测试含双回指 COMMIT 内 SIGKILL、用同一恢复函数回放主库后再次 SIGKILL，再次启动保留两库旧值并清理侧车。另在已正常提交的同一对文件上放回原生 child 残留，模拟 super 已删除后的清理阶段，两库新值保留。单独 Unicode 探针命中只有一份 child 已写回指、主库原始文件已有新值的实际中断窗口。上述证据尚未替代产品 Host 的已盖 stamp 启动、升级及离线备份验收。

旧构建的 Dataset 实际 HTTP 固定响应含 400 行、658,249 字节。对同一返回值做 41 次独立 `structuredClone`，末次与原响应深值相等，耗时中位 0.350 ms、p95 为 0.507 ms。这个探针只量复制。四家采用后的请求次数和返回值仍须经实际入口重测。

### 宿主入口回修验收

S3 批次头接回后，完整 `pnpm build` 通过，`pnpm api:update` 只刷新 `platform/plugin`。同一组真实 Home owner、Catalog、备份和恢复用例通过。有效 stamp 保留，已回滚事件不进备份，未解决日志让源备份和不透明目标恢复拒绝。旧 pending 阻止 U1，外部硬链接主库／WAL／SHM 哨兵无变化，未登记 staging 重开仍是 WAL，登记项目恢复后正常打开为 DELETE／EXTRA。

同一驱动用可暂停的原生 PRAGMA 游标保留未刷新的单页日志，实际中止后从真实 Catalog Home 启动恢复。另在隔离的 Node 子进程拦截第 1 页原生写入前中止，得到已刷新的 4,616 字节日志。通过已构建 Storage 公开入口预演再回放原件，两次读取都是原业务值，旧 WAL 头保留，之后正常切到 DELETE。这组实测覆盖进程中止。

通过公开 `MolisWorkLocalHost` 和真实 Runtime 登记动作替换原内部测试导入。三文件八项通过，覆盖成果、根行、事件和两库复制共同提交，原作者、版本冲突、只读子作用域、失效句柄、重放保护、撤权／取消、精确行键、唯一冲突及外键声明。测试侧分别关掉 pending 零检查、SHM 身份检查、WAL 转换恢复识别和可变外键拒绝，四个对应回归失败。四插件采用后的固定入口与真实调用成本留在采用证据中。

四个原版插件在真实 Catalog 项目结清旧 pending。调用在已出现成果后取消，原稿还未记下固定版本，实际 GET 读到 pending v1 和原稿 revision 1。随后经实际编辑动作改变草稿，另一位有权限的操作者尝试恢复均以各自的 `publication_owner` 拒绝。原作者完成后，草稿至 v3，原固定成果仍只有 v1 且作者保留。Pages 的固定版保留原 Goal 与正文，草稿保留后来编辑的正文和新 Goal。关闭原 Host 后，另一进程带全四份候选声明取得原 Home 租约并通过零 pending 检查。此证据来自采用前 `a6034b64c` 的完整构建和隔离临时 Home。

日志模式切换必须同时持有匹配 Home 的实际租约，并由该 Home 的 Catalog 认出当前项目。独立复核用公开 Goals `--db` 指向另一 Home 的登记库，复现仅按路径反推时可越过目标租约把 WAL 改为 DELETE。托管 Host 才能为匹配项目授权切换。其他已有候选文件沿用现行模式，保留独立管理入口的既有行为，也避免把已经转换的文件切回 WAL。验收同一个 B Home 的无租约外部入口及持有租约的正常启动。

- **BSH-03（租约）。** 公开 Goals `--db` 指向另一 Home 的登记项目时，原调用照常取得快照，不能切换另一 Home 的日志模式。持有对应 Home 租约的正常托管项目打开后进入 DELETE／EXTRA。
- **BSH-03（升级首开）。** 无 stamp、实际可升级的登记项目仍须在 SQLite 首次读取前验证精确主文件、WAL 与 SHM。链接拒绝时项目、外部文件与升级记录保持原字节，移除链接后可用相同 U1 路径升级。
- **BSH-03（成员）。** 正常恢复仅处理真实 Catalog 成员和声明的 Home 库。未登记的 WAL staging 即使留有新建中止日志，也留给其既有 owner，不能阻塞已登记项目启动。离线恢复目标保持不透明，仍使用只检查、不写入的检测。

这三项在 `a6034b64c` 的已构建 Host 上均能失败。另一 Home 的 CLI 快照将库头从 `2/2` 改成 `1/1`。SQLite 将外部 SHM 从 36,864 字节截到 32,768 字节。对刚启动的 WAL PRAGMA 中止进程，得到 0 字节 staging 主库和 512 字节 child，旧扫描使整个 Home 启动失败。回修后的完整构建及 `tests/plugin-home-artifact-host-recovery.test.ts` 7 项通过。异 Home 快照保留 WAL，持租约的托管打开采用 DELETE／EXTRA，后来独立打开保留已切换模式。外部 SHM、原库与 U1 记录在拒绝时保留，解链后同一路径实际完成升级。未登记 stage 留原件，正常项目可以启动。

同一组用例用真实 Catalog、真实 Dataset 动作建原稿，另一个进程用成果 owner 和两个 SQLite 文件开始提交。在两份 child 均已回指活动 super-journal 时实际中止。新 `MolisWorkLocalHost` 清完日志才续跑同一轮未完成 U1 记录，原稿保持 v1，未提交的成果与事件都不存在，项目与 Home 的复制日志计数均不变。32 MiB 仅拉长测试中的原生提交窗口。

**BSH-03（关闭交接）。** 已安装项目插件的 SQL 子进程必须实际退出，Host 才能释放这一 Home 的租约并允许下一个 owner 开库。用真实安装监督器和 SQL 子进程暂停一次 SIGKILL 的交付。旧 Host 已返回关闭成功，下一 owner 能拿锁，但原 PID 仍存在。沿现有 child close promise 等当前及尚未退出的旧进程，项目插件停止、失败清理和 Home 关闭共用该完成点。测试在持有退出的阶段断言下一 owner 拿不到锁，恢复交付后确认原进程退出、原库可由下一 owner 打开。同一入库用例在原构建因下一 owner 过早获得租约失败，修后完整构建与该用例通过。夹具提高这一条 SQL 子进程的启动 RSS 上限，以隔离退出时序与启动内存，产品仍用原限额。

### 四插件采用

Dataset、Form、Pages、PPT 在自己已有的 Home 根表声明固定字段，额外可写列为 `updated_at`，Pages 还声明 `goal_id`。现有 DDL、表版本和 pending 列保留。每家用同一个已有行解码器读取绑定根行，按读取版本及实际项目中的成果线计算下一版。对上一版继续走 owner 的 `readOwn`，检查 type、schema、发布者签名、inline 快照结构和 pinned 对象。已有 opaque revision 仍可续号。没有新公开辅助函数和读回格式。

`promote` 和 Goals 可调用的 `artifacts.pin` 各自保留原动作版本及输入输出，四家都声明并行调度。Host 在等待后控制原调用的写授权。每次对一行只完成一次实际 `publish` 与一次 CAS，保存原先的 payload、标题、固定作者及返回字段。按实际成果 ref 构造更新后的完整记录，沿用当前的版本加一和时间规则，省去重读和解码大正文。Pages 使用现有 Goal 规范化，并在同一个提交里记录 Goal 及成果。候选入口只返回 `recovered: false`，停用旧三段写回路径。没有行事务的旧独立环境保留编辑与只读入口，固定动作明确不可用。

验收继续使用同条件 HTTP 计数脚本，记录每家开库、BEGIN、COMMIT、附库、根行写与目录读。项目 A／B 与个人空间使用实际 Catalog 和 Host 动作核移动续号和旧固定版回读。原分段失败测试用真实权限与原子写故障证明双方零写，原文件状态夹具继续钉住同步遇 pending 的既有拒绝。 真实浏览器以当前草稿重试固定。Form 在失败与后续编辑之间保留该次失败提示，同一个固定入口成功后只清它自己的发布提示。Pages 的成功版号从工作台的固定成果提示核对。

**固定入口实测。** 同一个冻结时钟和后台定时器的真实 HTTP 场景，各家从空稿连续发出三次 `promote`，验证固定版号 1、2、3。观测生产驱动开库、SQL 边界与目录调用，探针只在测试侧。基点为 `d8d527b78`。

| 插件 | 开库 | BEGIN | COMMIT | 保存点 | 附库 | 根行 UPDATE | 项目目录读 | discover 三次 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dataset | 8 → 6 | 11 → 7 | 3 → 1 | 0 → 1 | 0 → 1 | 2 → 1 | 8 → 6 | 3/4/4 → 0/1/1 |
| Form | 8 → 6 | 11 → 7 | 3 → 1 | 0 → 1 | 0 → 1 | 2 → 1 | 8 → 6 | 3/4/4 → 0/1/1 |
| Pages | 9 → 6 | 12 → 7 | 3 → 1 | 0 → 1 | 0 → 1 | 3 → 1 | 9 → 6 | 3/4/4 → 0/1/1 |
| PPT | 9 → 6 | 12 → 7 | 3 → 1 | 0 → 1 | 0 → 1 | 2 → 1 | 9 → 6 | 3/4/4 → 0/1/1 |

**检查 9 冷开与锁。** 从真实 Catalog 新建且还在 WAL 的项目起步，Form 库文件尚不存在。用公开 Host 构造与开始监听的一次样本为 263.9 ms。第一次 Form HTTP 创建从未打开的项目起步，用时 1,139.9 ms，之后两文件的 journal 头均为 DELETE。后续在同一 Host 上从独立进程持续持锁，业务请求返回后才释放。读进程先读真实表取得共享锁，写进程用 `BEGIN IMMEDIATE` 保留写锁。

| 持锁一侧 | 实际失败点 | SQLite 等待（ms） | HTTP 拒绝（ms） | 解锁后同版本重试（ms） |
| --- | --- | --- | --- | --- |
| 项目读 | COMMIT | 123.5 | 141.7 | 13.7 |
| Home 读 | COMMIT | 120.0 | 135.8 | 11.9 |
| 项目写 | BEGIN IMMEDIATE | 119.7 | 128.6 | 11.6 |
| Home 写 | BEGIN IMMEDIATE | 120.1 | 128.7 | 13.8 |

四次都从真实原生 SQL 得到 `SQLITE_BUSY`。拒绝后仍持锁时，根行、成果、事件与两边复制记录等于请求前，两库均无残留 child journal。释放锁后用相同的 `expected_version` 显式重试，各提交恰好一个新固定版及同版本事件，根行和两侧复制均更新。时间为该次机器样本，测试断言失败点、零写和重试结果。

节点计数只覆盖这些请求。另一个真实 Dataset 固定返回 658,249 字节，400 行深值与实际编辑结果一致。生产事务生成一次结构化副本，本次 0.517 ms。同一结果独立复制 41 次的中位数 0.343 ms、p95 0.420 ms，仅量复制这一步。动作快照仅记录八个既有动作改为并行调度，动作版本、权限、受众及输入输出 schema 保持原值。

**所有者与调用边界。** 四家实际 Catalog 动作各有普通成功路径。项目 A → B → 个人空间 → A 后，各自沿所属成果库续号，原固定版可读，Pages 的 Goal 与固定正文保持。用生产 SQL 调用在插入成果后、根行 CAS 后触发取消和原调用授权失效。四家两个入口都拒绝，根行、成果、事件与两库复制保持原值。 该夹具改变原调用的同步 guard 来模拟撤权或提供方失效。实际安装世代替换由独立的已登记动作回归覆盖。两次并行提交相同读取版本时各有一次成功、一次 owner 版本冲突。Goals 的 14 条真实父／子中断用例通过。保留产出成果前的拒绝和子动作已经提交时只拒绝父动作的区别。HTTP 与四份 MCP 保留既有权限和参数约束，原库写失败后，下一次固定保存最新编辑。

**BSH-02 活句柄隔离。** 用同一个受信登记动作从源根行读到当前版本，分别交给本 Home 另一项目以及另一 Home 同项目 ID 的实际服务。两次都以 `actions.forbidden` 拒绝，另一作用域的成果回调未执行。双方根行、成果、事件和复制记录保持原值，源项目随后可正常固定 v1。

四份浏览器用独立临时 Home 和 Chrome Headless Shell，通过八条 1440 px／390 px 定向用例。首次夹具预开 WAL 观察连接，会挡住登记项目的模式转换。调整为先由真实租约下的登记项目打开选择模式，浏览器 Host 随后正常启动。Pages 验证工作台提示的第 1 版、按钮、库记录与保存状态。Form 两种宽度先复现成果已存但旧失败提示仍在，再验证只清当前固定的失败提示，编辑期间保留草稿与提示。Dataset、Form、PPT 浏览器测试的自造触发器在根行程序检查时被拒，覆盖失败提示与显式重试。Pages 浏览器和各家动作的 UNIQUE 约束故障到达真实 Home 根行写。

**BSH-01 提交结果丢失。** 在 Form 的实际浏览器固定入口等待真实 HTTP 成功返回，在编辑器收到返回值之前丢弃它。原请求已提交 v1。编辑器的实际 GET 重读拿到相同成果引用，按钮显示可另存一个版本，整个恢复只发出一次固定 POST。源对象 revision 只增一，根行没有 pending，项目成果库只有该 v1。

**本片验证范围。** 已跑真实 Host 恢复、U1 顺序、离线快照与不透明恢复目标定向、原构建四家旧 pending 原作者结清及本节定向用例。整批继续跑 [Host](../../../apps/local-host/README.md) 的 Home upgrade／maintenance 与 snapshot／restore CLI、内容、owner 和安全专项，[Storage](../../../packages/storage/README.md) 的 driver conformance、upgrade chain／snapshot 和 Home backup recovery，[成果](../../../modules/artifacts/README.md)、[Runtime](../../../packages/plugin-runtime/README.md) 与四个插件的 README 其余适用项，包含比较与删除。完整测试与页面资源比较未在此重复。真实 Home 的旧 pending 数量与实际采用仍待维护窗口。

N12③ 比过五份 `duplicate`。Dataset 用 `copy:` 目标分区回执复用创建后更新，保留列、行和描述，按新表内容算状态，初始两步版本不抄旧版本或历史。Form 直接插入 v1 草稿，题目稳定 ID 保留，答卷和 `share_id` 留在来源。PPT 同用目标分区回执并记来源，新 v1 为每页换 ID，带正文与配色。Pages 走导入回执，源 ID 或源 revision 变化即不能重用同一请求，目标只取得标题与正文，原文件夹、Goal、评论和修改历史留原处。Lingguang 的指纹包含源 ID 与分区，源正文后改时同一请求仍返回原副本，新记录只取标题与正文。Dataset、Form、PPT 先按各自回执读目标。Pages 先读当前源再核请求哈希，Lingguang 先核源身份指纹。五份只共享已存在的放置入参与作用域合同。它们没有同义的 owner 回执或复制写入，保留在各自库。

## 3. Files 退役的系统产生者合同

**界面定样（用户 2026-11-09）。** 采用 [A「就地预览」](../../../docs/design/archive/batch-06-materials/README.md)：侧栏和 Coding 文件区就地阅读，保留任务上下文；长文有明确主区入口，宽屏选择器并排、窄屏逐页。原来源分组、最近五份、工作目录抬头及临时浏览不改执行位置保持。B「主区阅读」不作默认。后续组件板标本和 D 轨合审、真实资料与授权、迁移回读仍须完成；本次确认是选样，不是产品实操验收。

A 的资料引用、Goal/Coding 消费者、插件选择器、分段阅读与 N52 调用合同见[就地预览接入设计](materials-ui-contract.md)。用户 2026-11-09 明确保留功能与代码范围，但已有 v2/v6 保持、取消本批新增升版：项目库保持 2、D1 保持 6、过程项同步及 Agent 轮次索引保持 1。此前 2→3、6→7、1→2 是已被覆盖的设计，不再执行；官方 Coding 两个私有键（含非 Files）及历史轮次来源完整性继续做，具体数据保全沿同版本采用合同。此决定不授权清空旧数据或操作真实 Home、部署和云端。

### 注册、写入和读回

**一个平台登记和一个 Runtime 输出来源解析端口。** `system.materials` 是 `kind: "system"` 的受信任项目级动作提供方。登记是类型、输出、动作绑定及稳定签名的唯一来源。签名跨重启与产品升级稳定，只由构建内受信任声明取得，映射到现行 `producer_plugin_id`／`producer_binding_signature`。owner 比对登记 id、签名和个人归属。调用的权限与个人 owner 来自实际调用上下文，`audit_actor_id` 只用于署名。系统身份仅持有登记的过程项写能力，独立于插件生命周期、场景、订阅和 Home 授权。

同一登记使用 `process_items.produces` 现有形状及共享校验，声明集合、固定快照、固定选区的现行 type/schema 与 `files/before/after/selection` 四个输出端口，其中 before/after 共用快照类型。输出端口需要对应已声明类型，`projectTypeDeclared` 在当前项目同样比对真实登记和签名。现行插件授权及资产导入的 S-81 特例按各自边界继续工作。系统生产通过受限的过程项 owner 端口，严禁以新通用模块 API 接受调用者传来的 producer、项目或权限。

`horizontal/knowledge` 管 `workspace_file` 的可发现来源和读取形状。生产动作复用 05 的目录读取合同和工作区文件读服务。捕获请求限于目录身份、相对路径、先前读取的指纹、选区和声明的输出口。重新读原文，验证路径、项目权限、指纹、范围、内联大小。参考目录只授予读取，耗时读取使用 concurrent。文件树和正文走 `file_source` 的 entries/content，沿用同提供方、kind 匹配和 live action 权限；二进制预览保留既有来源信任和 MIME 白名单、字节上限、`nosniff`。工作区 Files 原有能力是文本预览，其他类型只有在获准的现行预览路径才给字节，前端文件扩展名或来源自报字段无法提权。

现有 `createPluginOutputsClient.publish` 先记过程项，再单独写 graph 输出并立即评估。系统写入口采用同一项目连接的同步事务，复用现有版本分配、类型检查、过程项登记、日志和端口行保存。一次 `beforeEffect()` 返回后同步核当前 action、actor、项目、目录和来源版本；两次业务写与最终提交前仍受同一原调用检查。端口写失败则成果事件、过程项与复制日志一起回滚，成功才通知和评估消费者。打开文件是否同时交付集合由 WMD 定样明确。换浏览位置或目录授权失效时收回活动端口，旧固定版本按其自身授权仍可读。

Manifest 借用现行对象形状表达精确系统来源，例如 `default_source: { plugin_id: "system.materials", port: "before" }`。只在 [SDK 端口声明校验](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/packages/plugin-sdk/src/wiring-declarations.ts) 接受这一个平台声明 id 和合格端口语法，继续按既有 `PLUGIN_ID` 校验插件身份、安装和信任。写了这份输入声明只表达消费意图。Runtime resolver 从 supervisor 或 Host 登记返回当前项目有效的 id、名称、签名和输出声明，供绑定、候选、写入、读取和默认同意共用。目标仍须是有效插件。现行 `source_plugin_id` 存储字段可表达两类输出来源，系统来源不进入安装与生命周期列表。

`resolvePortInput` 用实际接收者与项目读权限核对输出版本，检查来源现行可用、声明 type/schema、输出引用、记录 producer id/signature，个人过程项还须匹配其 `owner_actor_id`。固定成果沿原固定绑定口。默认绑定核当前完整 subject 的有效同意，拒绝缓存、旧签名和仅凭 `origin: "default"` 的访问。读取、消费者入队后开始交付、消费回调的 `beforeEffect` 和最后收尾都通过现有 `#resolve` 路径复核，revision 仅用于触发重新评估与取消旧交付。

### 默认同意的切换与恢复

[Supervisor 启动](https://github.com/molis-ai/molis-work/blob/66a8234cbd28130eec53947bdf304f8fc531f96a/packages/plugin-runtime/src/supervisor-releases.ts) 现按新 Manifest 计算 host-build 同意，[账本](../../../packages/plugin-runtime/src/consent-ledger.ts) 只按完整 subject 去重。来源换名会使原撤回失去拦截作用。修订为：能证明目标是本 Home 真正首次安装、且目标与来源均属可信宿主构建时，才自动签发指向系统来源的同意。升级、重启及同一目标身份在本 Home 其他项目曾有安装或相应撤回历史时，按存量处理。账本的同意范围跨项目，仅当前项目缺安装记录不能证明首次安装。查不到 Home 范围的历史证据时走本人确认。旧记录按原 subject 撤销或失效，迁移只搬配置和历史，不写新 grant。现有 [外部安装预览](../../../apps/local-host/src/plugin-install-service.ts#L219) 传空来源解析，仍不在外部安装中自动授予默认连线。系统来源被识别不改变外部授权范围。

| 采用前的状态 | 采用后与恢复 |
| --- | --- |
| 旧默认有效 | 保留原版本、输出和可恢复的配置。活动默认等本人确认新来源的完整 subject，确认后使用原引用。 |
| 旧默认已撤回 | 继续关闭默认，重启或再次采用不会由 Host 代签。只有本人明确重新同意才能启用。 |
| 旧默认无同意 | 保持未绑定，只在本人确认新来源后启用。 |
| 人工选择 | 其他来源的人工绑定继续生效。可由现有受保护手选路径证明的 Files 绑定，按相同端口、内容类型与输出引用改属，保持 `origin: "user"`，通过新来源、当前接收者与个人 owner 检查后继续交付。它与默认同意独立。缺少授权证据或恢复入口时，本项目预检停在同版本采用之前，保留旧行，等本人能在受保护入口明确重选。 |
| 固定成果版本 | 保留原成果引用和既有读取规则，默认来源切换不替换。 |
| 真正新装 | 宿主随带目标可沿 host-build 初始同意签发当前 subject；外部安装保持当前预览与确认范围。 |

本人恢复走宿主插件设置的受保护同意入口。当前只有 list/revoke。在同一入口补最小的“同意默认来源”操作，以目标插件和端口定位，Host 读取当前安装和声明、当前来源签名与权限后生成完整 subject，再在 `beforeEffect()` 后同步复核并按本人授权入账。设置界面说明具体来源与端口，沿 D 轨定样。仅宿主设置能给出本人的受保护入口证明，签名和权限由 Host 推导。插件页、Agent、工作流及 MCP 无法代签。原 Files 手选路径须核现有入口能否承担明确重选，缺口由 S4/S5 确认最小入口和有效授权的存放位置。恢复默认同意后重新评估消费者。

### 项目库 v2 同版本采用与交接

- 项目库 `molis-work.db` 维持 v2。依[同版本采用](current-version-adoption.md)在隔离环境由受信 Home owner 显式接管。原 owner 按准确旧基线完成旧升级与恢复，采用程序重新检查原件和当前结构。项目事务只组合各 owner 的确定性操作，过程项归 `modules/artifacts`，绑定、输出、安装归 Plugin Runtime。保留机制见[合同变更](../../../docs/system/CONTRACT-CHANGES.md)。
- 仅改由旧官方 Files 身份与 `official-files-binding` 产生、且全线版本均为三种已声明 type/schema 的身份行。预检身份、碰撞、混合版本和缺引用，失败保留原库。把 `producer_*` 身份切到系统登记，保留版本行的生产版本史、作者、scope、owner、payload、digest、状态、supersedes、时间及原 `artifact_id@version`。更新 `plugin_port_outputs.plugin_id` 与 `plugin_port_bindings.source_plugin_id`，保留引用、输出失效状态、scope_key 和 origin，生效按同意表。固定成果输入表沿原规则。新产出从 `system.materials:<port>` 起线，已有固定版本经原 ref 读取。逐个核对工作流引用、端口与读回内容。
- 同版本采用里的历史改属不能被当作新业务产出。用 owner 的现有同步标志或在事务内恢复精确基线触发器，并核原有事件和同步游标。是否允许启用新版与删除 Files 另过下一节的同步检查。
- 安装、私有设置、同意有不同存储范围。项目库步骤完成该项目的改属、绑定输出和本库安装清理；Home 同意账本由 Runtime owner 幂等撤销，只撤与 Files 相关的现行同意，处理匹配的 Home 私有值与安装。以显式采用和原件备份做先后闸门；在所有相关项目采用、旧资料回读与消费者切换都成功前，不执行最后删除或启动混合来源。中断按同版本采用合同核准确原形或当前结构重入。正式 Home 的启动升级／维护时间另授权。
- 给隔离旧版金样准备包含 Files 三种历史过程项（两个固定版本至少一条）、其绑定、同意和私有值，覆盖显式撤权与绑定替代、用户固定成果、普通插件历史及多项目。保持旧基线真实可重放，回读断言 ref、内容、授权、来源、活动输出、同步日志和下次发布。然后开 S6 删除门。
- 代码面为 `horizontal/knowledge` 和 Host 资料装配、`contracts/modules/artifacts`、`contracts/platform/plugin-*`、`modules/artifacts/{plugin-operations,registration,repository}` 所在包、Host 的 `declared-types.ts` 与 `plugin-platform.ts`、Runtime 的 `wiring*.ts`、`services.ts`、`trust-rules.ts`、同意与旧存储 owner。迁移对齐项目库 schema 与 goldens。Files 的产品动线、Coding 工作区与 Side 文件接入由 S4/S5 负责。动作注册表更新以 `host-actions.tsv`、消费者快照和文档同批交付，`pnpm api:update` 与 `pnpm actions:update` 集中生成。移除 Files 的六个动作时逐个对照当前调用方与固定引用，并按现行合同规则说明缺失动作后的恢复。

### 过程项同步的采用门槛

以下状态由现有 owner 分别核对。项目库的采用事务只负责本库数据。同步队列里保存的历史内容按原身份和原操作处理。

| 载体 | 已核实的行为与采用处理 |
| --- | --- |
| 已拉到项目库的身份与版本 | 通过显式采用改属，保持 ref、正文和历史。 |
| 项目库 `process_items_replica_changes` | 只存 seq/key，尚未冻结的操作以后会读取升级后的业务行。保持原 key、顺序和游标。若该 key 涉及旧同步选择，优先在旧版、旧身份下正常发完，并确认该轮收发一致，再开始切换。 |
| 项目库 `process_items_replica_outbox.operation` | 冻结 payload、base 和 operationId；同 id 回执与冻结值逐字段比较。使用现有发件和回执按原样结清。无法结清即阻塞。不能就地改同 id 的值、删条目或重置游标。 |
| 项目库 conflict/recovery 与 `sync.db` 的 deferred/download failures | 项目 conflict 可能持完整事件，recovery 持本地/远端快照；`sync.db` 的同步失败 owner 持延迟重试事件与游标，和项目冲突表分开。分别列出命中旧 Files 身份的项，走既有冲突解决或重试，核还有可恢复的旧身份快照。剩余项目由对应 owner 提出有限迁移或阻塞采用。历史证据不得删除，升级编排不直接改队列。 |
| 只在远端、旧客户端迟到、换机重拉 | [固定版本 apply](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/modules/artifacts/src/fixed-version-replication.ts) 在本机已有同 id 时会拒不同生产者，无本机行时可照旧 payload 建身份。[Host prepare](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/apps/local-host/src/personal-artifact-sync.ts) 还可能在 apply 前建出项目。须有让远端历史读到、避免旧身份重新落地且保持授权的切换证据。 |

隔离实施走现有同步协调器的 [PersonalSync.run](../../../modules/sync-replication/src/index.ts) 和 [双 Home + Rust/D1/R2 夹具](../../../apps/sync-worker/process-items.test.mjs)。先用原构建拉齐真实旧流，核正文、回执、队列、冲突和 deferred，再按同版本协议封旧并播种完整活动图。改属在项目 v2 的显式隔离事务中执行。验证空 Home、未排空旧端及本地已有身份行三种接管，检查拒绝是否发生在建项之前。原流保留原操作历史与游标，当前活动流有独立状态。
独立复核确认现有 `PUT /v1/policy` 的 revision CAS 与 D1 写入条件能够拒绝撤选后的旧 namespace 新操作；准确重放原回执须验零新增。上传不推进 policy revision，末次拉取与撤选之间仍有窗口；撤选后的 changes、history、附件读取都验当前选择，保存 head 不延长读权。最小隔离试验先用可控旧端正常结清、停止生产和自动／手动同步、排空在途，再由最后受权旧端拉齐并核正文与相关失败，最后 CAS 撤选或替换。`setDevice(false)` 只关自动工作，不阻止手动运行。新 namespace 还需从干净队列／head 合法播种整个已选集合（含非 Files），不能沿用固定前缀的旧 outbox。

**2026-11-09 隔离探针（历史，使用模拟版本分流）。** Node 24.15.0／SQLite 3.51.3 下的单文件探针通过（最终 1/1，20.5 秒）。使用真实 `createStaticPersonalSync`／`PersonalSync.run`、项目目录与过程项 owner；HTTP 在进程内模拟，SQLite 执行现行 D1 schema 及从 Rust 提取的 heads、policy CAS、changes、receipt 和事件插入 SQL。未运行 Rust Worker、Miniflare、R2、真实 Auth 或云端；仅 inline 内容。探针在临时目录，测试 Home 与进程已清理，不算正式 BSH-11 验收。

- 丢失上传响应后，原 outbox 的 operationId、base、payload 保持冻结，之后本地编辑也不改原项；下轮原回执能结清。双旧 Home 拉齐后 pending、conflicts、failures 均空，三版 Files 快照（含归档）与同集合另一 owner 的历史均能读回。
- `prepare` 确实可能先建项目，后续暂态失败把完整事件留在 `sync_failures`，stream cursor 已前进，重试后才推进 partition cursor 并清失败。本地先改属再收旧尾部时，事件进入项目 `replica_conflicts`，顶层 `error` 仍为 null；总状态和 cursor 到 head 都不足以证明已排空。
- 旧上传推进 head 而不动 policy revision，现行 policy CAS 仍能撤选，证实末次拉齐与撤选之间存在漏历史窗口。撤选后原 receipt 精确重放保持旧 revision 且零新增，同 id 改 payload/base 或新的旧版操作均被拒。
- 仅选 v2 时 head 为零，空 Home 没有历史。沿用旧 per-key head 在空 v2 播种被拒且保留 frozen。用干净 seed replica 经 owner read/apply 收齐完整版本图，明确 v2 选择再走正常 run，空 Home 可读回三版快照（新 system owner）及另一 owner 历史，v1 传输历史保留但配额增加。已排空的旧设备先收 v2 heads 后可继续上传，旧 partition cursor 保留。v2 选择为测试注入，尚无产品实现；没有证明撤选后旧传输历史仍可在普通 history 入口展示。

**2026-11-09 用户决定：扩大本批隔离实现。** 用户在本会话选择“扩大本批隔离实现（推荐）”，将下述服务端封旧、历史与附件恢复、客户端播种及中断恢复纳入 06。授权是实现代码并在隔离环境验收；不含真实部署、真实 Home 或云端数据切换，这些仍另约授权窗口。原四项交付不减少，Files 不移出本批。具体合同、存储 owner、升级步骤和跨批冲突先设计核清，再由唯一 writer 串行实现。

**采用边界。** 单次 head CAS 仍不足：旧客户端可通过普通 policy PUT 重选 v1。现有产品也没有能证明全部旧写端永久停用的设备名册／强制退场机制，所以“人工停完设备”仅是探针控制条件，不作为产品验收方案。同步关闭且无待处理状态的本地路径可以独立验证，不能作为有云端历史的项目通行证；禁止用“拒绝所有旧事件”顶替可回读的切换方案。

扩大实现的具体范围为：服务端对账号／集合保存持久、单向的旧版本退役事实；原子核 policy revision 和已完整拉齐的旧 head，普通策略保存不能反开。实际数据变更处封住旧版新增写、附件 reserve、history 删除和 trash purge（不能只在 HTTP 前置检查），精确旧回执重放保持零新增。保留旧历史正文／附件的受权读取、导出与恢复入口，并明确与现行保留期的关系。客户端使用已核完整图进行显式选择与幂等播种，容量不足、中断和重启可恢复；现有 immutable receipt、同账号 ready blob digest 复用、quota 和 owner 端口继续共用。正式采用须过真实 Worker Auth/D1/R2 拒绝、旧归档／恢复记录与附件回读、容量不足和中断续播测试。实现限本次 `process_items` 旧版到新版的采用，不顺带改其他同步集合或造通用迁移平台；准确版本与合同在设计中核现行登记后确定。

隔离实施的现行版本与采用步骤按[同版本采用](current-version-adoption.md)，其余容量、授权、恢复和 BSH-14-A～F 约束沿[同步切换与旧设备恢复合同](sync-cutover.md)。同版本设计已独立复核，尚无实现或新切换运行证据。封旧前核已验证的冻结值并原子预留容量；旧专有附件不能借其他集合绕过撤权；旧队列必须在改属前保全，脏旧设备通过明确恢复件与新版本人接管继续。普通读取尾检、实际 mutation 拒绝、真实 Worker/R2 交错与双 Home 恢复均是采用条件。协议本地复核不代表这些运行证据通过。

### Files 的 M0 裁决依据

预审允许独立推进来源、界面定样与隔离合同验证。**Files 整块采用与删除当前 NO-GO。** 实施前核过最小 resolver 和同意恢复入口，落定 knowledge 来源、工作台文件界面、Coding 嵌入和 Runtime 四项前置。数据切换还要证明项目步骤、Home 账本和同步的次序，覆盖 BSH-07 与 BSH-11。若同步仍没有保全远端历史和授权的最小做法，按 06 批止损规则向主会话报整块延期，维持 Files 活动入口。N12 存储和 Files 本库事务各自判定。

N52 随 S4/S5 接同一公共界面：现有 `/sources` 响应合并可见来源的第一页、`next_cursor` 和来源状态，侧栏与 Goal 放置选择器共用；每个来源仍调用其已登记动作，不新增聚合动作或存储。首次读取共用上下文与发现，实际执行保持现行实时授权。源状态和部分失败在 HTTP 边界明确建模，分页、内容和当前引用身份沿原 owner；采用前按 BSH-13 真实验证。

实施记录（2026-11-11）：合并的首屏走 `GET /api/side/files/sources?first_pages=1`（每个来源 `state` 为 `ready` 带 `page`、`failed` 带 `error`/`code`、`unavailable` 带 `reason` 且零调用）；不带参数的 `/sources` 照旧只列可读来源。没有直接改掉原响应，是因为原请求在原调用预算（`tooling/gates/call-budget.json`，已随 `113-2` 删除）里有自己的一行、只许下降；新请求另记一行 `sideFileFirstPages`（1 次上下文、2 次发现，第二次是带 `required_actions` 的动作实际执行时的依赖核对）。侧栏与 Goal「加输入」共用 `apps/workbench/src/side-file-sources-client.ts`。验收见 `tests/side-panel-platform.test.ts` 的 BSH-13 用例。

## 4. S3 公用 SDK 工具

- **N13／N12⑤。** `/browser` 沿用浏览器安全的叶子入口，复用 `/ui` 的 HTML 转义与已存在请求基础 `molisWorkRequest`。仅提取实际共用的 `required`、错误消息／状态、abort 识别和 `pluginRequest(host, { fallback, codes })`。保持不同路由的已定项目参数、body、翻译回退、失败 code/status 与当前生命周期 `signal`，调用点负责附上实际的挂载／离开信号（Dataset BL-1033）。浏览器助手复用 Pages 已有文档内容 owner。search/body/start 的输入、权限、摘要和错误先比对，只有纯粹的适配相同才共享。页面专用控件与非同义辅助代码仍在各自插件。
- **N15。** 取时区部件复用 SDK `card-values.ts` 的 `wallClockIn` 内现成 `formatToParts` 规则，提取 `zonedParts` 并保持本地时区、h23、跨日和 DST 行为。通过实际 `Intl` 接受的时区统一 `isTimeZone`，保留 Jelly/Coding 调用方现有空输入政策。面向界面先复用 SDK `ui/message-format.ts` 的 `formatDate` 与现行 locale。缺相同格式时补小段共用日期标签，保持今天／日期回退由当前语言决定，将审查发现的英文界面缺口归 [语言书 §6.1](../../font-and-skin-system/spec.md#61-现状与注意事项2026-10-21视觉细节目标-vux-40-的英文实走所得)。 2026-11-09 核查确认四文档插件的短月日标签同义，但现有 `formatDate` 的坏值回退和月份长度不同，不能无差别替换；Images／Workflows／Jelly 的各自格式保留。用量午夜的 DST 偏差已修（2026-11-13：`startOfToday` 按目标日午夜偏移，`tests/assistant-usage-ledger-dst.test.ts` 钉住洛杉矶两侧与上海），不再单列 BL。
- **N16／E3。** 在 `whole-units.ts` 实现 `cutWithEllipsis`，沿用 `cutHead/cutCharacters`，输出不拆代理对。按调用点核截断前清理、UTF-16／码点预算、尾记是否计入预算及既有 `…`／`...`，明确选项只覆盖现存差异。E3 的无省略号提醒标题直接改用 `cutHead`。门禁只增加用户已批准的直接 `slice` 后加省略号的源码计数，按文件比较基点只减不增，跳过无关的一般切片。库快照与用例随同一 PR。
- #1987 已收口 `isRecord`、`compareCodeUnits` 和 Shelf/工作台的转义。这里直接复用该 SDK 实现，contracts 的工具依赖方向按 BL 另算。SDK 公开入口和快照写前按实际文件查 #1999／#2000，当前已知 `packages/plugin-sdk/src/index.ts` 与部分入口在途。先以有消费的子路径缩小出口范围，再等待同文件的接力。

### S3 执行切片（7b9bddc95）

目标是功能可用。以 18 个页面 `dom.ts` 和 16 个页面 `request.ts` 为文件基线（16 含 Coding 的 `browser/main/request.ts`），按被替换的函数另量实际重复。SDK 的 `browser.ts` 负责必需节点、单行提示单元格、错误读取和共同请求映射。其余页面工具由原 owner 维护。Dataset、Form、PPT 保留同一项目的 URL 查询与写入正文；Pages 只检查存在项目。Lingguang、Todo 仍选择插件或平台路由。Form 保留 `details`、PPT 保留单次 signal、Todo 保留写后的变更通知。Issues 的写结果未知、Jelly 的流式传输、Files/Git 的嵌入动作、Shelf 的文本及失败快照、Cognia 的目录授权和 Schedule 的薄适配继续沿自己的协议。

Dataset 用 `mountPluginClient` 给页面请求提供作用域，取消的结果不进入旧页的结果、提示或失败状态。列表、编辑器、下载和确认框在采用异步结果时仍核对挂载状态，包括传输层最后一次检查与结果应用之间卸载，以及重读等待自动保存取消的交错。403 拒绝读取继续显示原错误码与状态，用户文字用宿主 `readRefusal`。走生产客户端与真实请求传输，在隔离浏览器中延迟响应，验证取消、目录及确认框状态、403 失败显示和同一入口成功后恢复。服务端仅将五家的项目参数检查、正文复制与移除 `project_id` 移入 SDK `routes.ts`，按可信上下文比较查询与正文。五家的业务映射和拒绝文字由原 owner 提供。沿真实 Runtime HTTP 验请求不匹配、状态／错误码及无业务写入。

时间部件以 `card-values.ts` 为已有规则来源，SDK 提供可复用的 Intl formatter 和有效时区检查。卡片保留分钟和短偏移，助理保留秒、毫秒及原有 DST 回退。Dataset、Form、Pages、PPT 的短日期按浏览器原 locale 和本地年比较，SDK 函数允许显式传入 locale 验证中英文。截断只共享有实际调用方的 UTF-16／码点计量、触发长度、尾记及截后清理。门禁在源码计数中识别直接切片拼省略号，原计数与无关切片分开。

定向验证沿 BSH-09／10，覆盖 SDK 公共入口、Dataset 浏览器、文档路由、助理提醒／用量和操作卡；每次公开导出生成对应的 API 快照。收尾运行 `pnpm build`、定向 `node scripts/run-tests.mjs --jobs 1` 与 `node scripts/check-health-gates.mjs --base origin/main`，构建和测试分别占本机槽位。共享核心的 Full 由本批最终头的 CI 提供。N12 的 `join`、复制协议、Files 切换和真实 Home 仍依 §2／3 独立处理。

**S3 实测（2026-11-09）。** BSH-09 归并了 14 份必需节点查询、4 份提示单元格、7 个客户端的共同请求处理，以及五个服务端文档路由的项目字段校验。纯辅助文件从 18 个 `dom.ts` 减到 16 个，16 个请求文件保有各自的路由适配。Images 支持 DELETE，Coding 自己控制可见时的读取信号与多种请求方法。Dataset 的实际浏览器先验证 403 拒绝与重试，然后验证传输中断、响应正文通过传输尾检后卸载，以及重读等待取消中的保存。后两种交错在初版候选分别写了脱离页面的目录和确认框，消费点复查后测试通过。

时区读法覆盖 h23、DST 两侧的短偏移、秒和毫秒。短日期已接 Dataset、Form、Pages、PPT。核对第 16 批固定头后，Pages 保留列表调用的 `formatTime` 名称，直接转出 SDK 的短日期工具，仍取浏览器默认 locale。原实现与 SDK 在洛杉矶、上海时区的 12 组 Intl 输出一致，覆盖空值、无效值、跨年、同年和往年。（2026-11-13 补：同步 main 后这四处短日期都改走第 16 批的 `format`，SDK 的 `shortDateLabel` 没有调用方，收尾检查时删去，连同它的用例与 API 快照行。）Pages 的客户端束、中英文短日期和真实浏览器列表共 5 项通过。BSH-10 在同一基点上把直接切片拼省略号从 21 处降到 5 处。余下三处带完整说明的截断归各自上下文和编辑预览，另两处是内联收据脚本和测试诊断。门禁用真实 Git 基点证明新文件、已有文件增长都被拒，普通切片通过。

BSH-10 独立复核发现，括号内的省略号和以省略号开头的模板曾绕过直接拼接检查。新增的两个 Git 基点用例先复现门禁误通过。修复后 37 项源码计数测试全过，包含这两种增长的拒绝、变量与非起始省略号等反例。按同一口径重数仍为 21 处降到 5 处。

候选的完整构建、包边界及与 `origin/main` 比较的健康门禁通过。25 个定向文件共 277 项通过，含真实 Dataset 浏览器、五家 Runtime 路由、日期及省略号边界。文档路由测试在构建结束后独立复跑 22 项，公开 SDK 的离线打包样例也通过。公开 API 快照仅涉及 SDK 根入口、`/browser` 与 `/whole-units`。最终真实 Host 页面资源和 CI Full 随本批集成头验证。

**N47 的 Runtime 主人已独立裁定 GO（06-4）。** 在实际交给插件的最终 callback view 装惰性 `allowed_actions`。首次读取才克隆数组和每条引用，同一回调内保持同一个可改副本，其他回调和原权限快照各自隔离。保留缺省字段与空数组的区别、可枚举、赋值和序列化语义。Host ingress 继续立即取得独立权限快照，首次读取依据同一可信来源。检查 [action-provider](../../../packages/plugin-runtime/src/action-provider.ts) 和 [scene-provider](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/packages/plugin-runtime/src/scene-provider.ts) 构造视图时的对象 spread，它会过早触发 getter。最终 view 安装 getter，或在转交时保留描述符。普通回调、availability 和场景入口各测未读、首次读、重复读与改值，再测嵌套调用及序列化。

独立合成探针走生产回调函数，1,502 次各 164 条引用共复制 246,328 个引用对象，即使回调完全不读。该值是探针证据，真实 brief 请求的前后成本由 06-4 单独测。

## 5. 验收标准

| 编号 | 通过条件与拟接用例 |
| --- | --- |
| BSH-01 | 四插件既有固定入口、Goals 提交与比较读取正确。并发编辑预期版本冲突。同一对象移出再回，原项目固定版本保留、新版本续号。原作者经旧入口恢复已有 pending，后来的编辑和 Pages Goal 得以保留；预检发现非零或发生竞态时拒绝切换。接 `creative-artifact-promote`、`document-pin-after-move`、`artifact-compare-moved` 和各插件动作测试。 |
| BSH-02 | Home join 拒绝另一项目、另一 Home/空间、另一安装、卸下重装后的旧 handle、普通 Home 事务、过期 writer、异步回调及伪造项目或路径。用一个能正常提交的 fixture 变更单一条件，断言实际拒绝和无业务行、成果、事件、同步日志副作用。接 `security-invariants-plugin-artifact-join`。 |
| BSH-03 | 用 barrier 在等待之后、业务行写后、两个 writer 调用之间及最终提交前触发取消、撤权、停用、provider 变化，断言操作拒绝、双方零新增与无提交通知。故障点覆盖保存点丢弃、第二文件失败、崩溃重开；同一 fixture 的正常路径必须同时落两边。 |
| BSH-04 | 真实放置调用在插件移动已提交时触发原调用撤权，恢复到原项目，旧固定版仍可读且没有新成果或位置边。关停和插件报错项目的分支断言 S-35 的拒绝，无第二次写。接 `security-invariants-placement-revert` 及文档移动测试。 |
| BSH-05 | 系统资料 action 的有效请求同提交发布声明过程项、匹配端口和事件。另一项目、无目录授权、非法路径／指纹、伪造系统身份、未声明 type/schema、给成果库写过程项、读另一 owner、越权的二进制预览、最后等待之后取消撤权停用均拒绝。注入端口写失败验证过程项、端口、事件与同步日志零新增、无交付通知。沿 S-18、S-81、WMD-05。 |
| BSH-06 | Runtime 的系统来源按精确引用绑定和回读，保留安装身份验证。覆盖旧默认有效、撤回、无同意、手选、固定和新装矩阵；验证旧绑定跨项目及重启不会令 Host 自动补发同意。拒绝假签名、错类型、失效来源、撤权同意、替换来源和越过本人入口代签。无 revision 变化的撤权也要使 live 读取和已排队/运行的尾部效果被拒。接 `plugin-input-graph`、`plugin-default-bindings`、`security-invariants-default-consent`。 |
| BSH-07 | 从有业务样本的隔离 Home 显式采用现行 v2 结构，逐条读回同 ref、内容、digest、scope/owner、端口与用户绑定。新系统 owner 可读，旧 Files 身份和已撤权同意被拒；重开、重复执行和中途失败恢复无重复副作用，别的生产者数据保留，过程项仍不出现在成果库。Diff／Text Stats 走真实输入消费，承接 WMD-04。 |
| BSH-08 | 不安装 Files 时 WMD-01 的 Coding 与另一个插件可使用真实资料；已有引用能打开，普通浏览和选区捕获走同一来源。删除前有 BSH-07 回读与消费者切换证据。界面走查与本人验收沿 WMD-10。 |
| BSH-09 | 采用 SDK 后，各页面请求保持 HTTP 方法、参数、错误码、文案、状态和 abort 语义；Dataset 离开后取消及错误对应状态；已有日期显示行为按中英文、无效时间与 DST 证据验证。统计 dom/request 副本和例外。 |
| BSH-10 | UTF-16 边界的 emoji 与生僻字不留半字，短串不变，码点与含尾记长度守住调用方预算。源码新增直接切片拼省略号时门禁稳定拒绝，已有计数只减不增。 |
| BSH-11 | 双 Home 以现有同步运行回读仅远端历史、结清冻结 outbox 与原回执、解决项目 conflict/recovery 及独立延迟下载。切换后证明可回读旧 ref、新空 Home 能取回历史、旧设备事件不能复活旧 owner 或先建出无权项目。任何非空阻塞项保全队列和游标并拦住采用。接 `apps/sync-worker/process-items.test.mjs`。 |
| BSH-12 | N47 的最终回调未读时克隆 0 条，第一次读取克隆当前引用，同回调保持 identity，缺省、空数组、枚举、赋值和序列化一致。通过 action、scene 与嵌套回调测试证明改一份无外溢，Host ingress 快照行为保持。真实请求记录前后复制量。 |
| BSH-13 | N52：真实多来源项目分别打开项目资料与 Goal「加输入」，每次首屏一次 HTTP 聚合请求、零逐来源 entries 请求，宿主一次上下文与发现。共用来源第一页、游标及可见但未配置的状态；未配置来源零条目调用，单个失败不遮住其余结果。分页和正文按需读取；发现后撤权仍由实际动作拒绝，零未授权内容交付。 |
| BSH-14 | 已授权的隔离同步切换：真实 Worker/Auth/D1/R2 夹具证明旧 head 或 policy revision 改变时原子拒绝切换，退役后普通策略不能反开，旧新增写、附件 reserve、history/trash 删除在实际变更处被拒，精确原回执重放零新增。有权账号读回保留期内独立归档／恢复记录、正文和附件，撤权后拒绝。完整选中集合含其他 owner 经显式选择与幂等播种可被空 Home 取回；配额不足、取消、中断和重启保留原件及已确认进度，完成前不放行普通新版上传，离线旧端未结清队列不丢失。仅隔离验证，不执行真实部署或云端迁移。 |

验证由实现会话按项目规则排槽。构建后先跑上述定向用例、四插件及 `modules/artifacts`、`packages/plugin-runtime` README 的适用必跑项，再由全批运行合同、边界、安全、金样回放、页面资源及共享核心全量。页面脚本改动比较真实下发字节，使用独立浏览器和临时 Home。公开快照检查 `pnpm api:update`、`pnpm actions:update`、`pnpm test:contracts`，版本变化核对 `pnpm schemas:update`。安全不变量表同步登记拒绝用例（尤其 S-18、S-35、S-46／S-100、S-76 与 S-81）。测试名或注释逐个引用 BSH 编号。各切片的实际证据见对应章节，整批联合验证由主会话运行。

## 6. 开工前检查

| # | 核对结果 |
| --- | --- |
| 1 事实主人 | 草稿、复制、移动归各插件；固定版本归成果库；失败移动的恢复归 Placement；目录配置归 projects、读取归既有工作区与 knowledge，系统资料登记声明过程项产出；Runtime 管绑定与同意，工作台管临时浏览。 |
| 2 同等待遇 | join 由同一 SDK/Host 边界与声明决定，内置和外部在相同受支持运行面用同一守卫。系统身份只在 Host 的既有系统动作注册边界成立。插件仍经 Runtime，系统来源无需合成插件。 |
| 3 能力注册 | 四插件沿原动作定义与 caller。资料产出、entries/content 各在自己的 owner 登记一次，可信字段经上下文，涉及外部读等待的动作 concurrent。 |
| 4 合同 | 改 join 事务资格及必要的 writer 读口、系统过程项产生者和 Runtime 来源解析，固定动作输入输出尽量维持。公开快照集中一份，阶段一同批改全部消费者。合同台及相关轨道先审设计、在最终头合审，沿决定 31 合入一个批 PR。 |
| 5 包边界 | SDK 只放共享工具，Module 掌握成果/过程项和日志端口，Storage 管事务，Runtime 管来源解析及权限，Host 装配，knowledge 管资料读取。插件互不导入实现。 |
| 6 表与存储 | N12 候选 A 保留 DDL。存储主人依据耐久性、安全、并发和性能证据裁定日志模式。Files 在项目库 v2 显式采用，项目、同意和同步各归其 owner。 |
| 7 兼容与迁移 | Files 一次性步骤与隔离队列核查已授权，采用前登记当前保留机制。N12 优先由旧入口结清至零，非零存量需另定有限续接并获准。持续旧同步格式转换、服务端或真实云写有单独的授权边界。 |
| 8 安全边界 | BSH-02～07、BSH-11 覆盖跨分区、撤权、取消、停用、S-35、身份、声明与同步拒绝。实现前先拟拒绝用例，并按最终边界更新不变量文件。 |
| 9 调用次数 | 固定走一次动作、一个联合提交，项目授权在有效的提交边界重查。默认绑定按一次 resolver/本项目来源，文件捕获一次现读加必要权限复查。保留 N56 的预算验收，避免逐条发现或轮询。 |
| 10 升级与数据 | 两套待处理数据分别走 §2 与 §3，已有固定引用、事件、同步和偏好用隔离回读证明。真实 Home 另约。 |
| 11 成果与过程项 | 四插件固定供人引用，走既有 `artifacts.produces`。三种资料输出供插件交换，仍属过程项。 |
| 12 页面与外壳 | S1 仅后端合同。公共文件界面与 Coding/侧栏需先定样。S3 维持现有组件、挂载和生命周期，译文按现有机制，涉及新增资源或超过预算按原规则处理。 |
| 13 错误 | 复用原 owner 的版本、来源、权限、端口和版本冲突码。必要的新码经 `defineErrorCodes`，按原 HTTP 分类。 |
| 14 冲突面 | C 轨独占 contracts、SDK、artifacts、Runtime 和快照。Host 枢纽包括 `plugin-host-services.ts`、`plugin-platform.ts`、项目库基线与注册。四个文档归 E，Coding 归 B，工作台归 D。#1999/#2000 占用按文件确认。S1/S3/S7 的共享核心串行交接。 |
| 15 全局最优 | **插件**用同一个 join 与浏览器 SDK，保留各自数据和业务行为。**平台**用一个 Runtime resolver 和一份资料登记，A 的跨库回滚日志成本先实测并评审。**助理**通过现行已授权的动作发现、固定和读取，人工主路径独立。**平台能力**保留现有 WMD 来源、成果/过程项、工作流/MCP 引用、同步与同意契约；接入 S4/S5 而非重复生产。**后续开发**与 16 批语言迁移、26 批状态能力、56 批输入余项分开；新资料类型加登记与生产动作，后续版本走同一升级链。比较过跨库日志、同库改造与恢复账，及合成插件与窄 resolver，取舍见 §2、§3。 |

待决由主会话归口。N12 隔离采用证据见 §2，真实 Home 切换仍走原构建结清与独立窗口。Files 优先验证双 Home 同步切换与存量同意恢复。已有 Files 同版本隔离采用与 N56 的授权继续有效。
