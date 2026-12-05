# PR #2614（113 批 S 线：插件库只按 UUID 放）安全与正确性评审 — 12-04

评审对象：PR 头 `refs/tmp/pr2614-a`（a2cd108443），基线 `origin/main`（740d23dbb9，即 merge-base）。只读评审：没有构建，没有跑测试，没有 checkout。下文行号都指 PR 头。

**结论：有要问用户的。** 有一类拒绝在 main 上有、PR 头上没有了，而且 PR 正文没提：插件卸载时选了「保留数据」，之后**另一个发布者**用同一个 UUID 装进来，就能拿到前一个发布者留下的数据。这正是 X 线「去掉安装 ID 里的签名」那一刀要处理的事，本 PR 提前做了。其余部分大体可以入队。

---

## 〇、main 会拒、PR 头不再拒的事（统筹要拿去问用户）

### 0-1 换了发布者，仍拿到 Home 库 【已核实，读代码；没跑端到端】

- **main：** 账本里记着建库的发布者。发布者对不上，`openInstalledPluginLibrary` 就拒，错误码 `plugin.home_database.publisher_mismatch`，提示「换了发布者不能打开」。
- **PR 头：**
  - 账本 `plugin_home_libraries` 只剩 plugin_id、version、schema_digest、created_at 四列（`apps/local-host/src/installed-plugin-libraries.ts:22-35`）。
  - 打开库时只核对版本和表结构（`:94-113`），错误码 `publisher_mismatch` 已删。
  - 库的主人只看 UUID（`apps/local-host/src/plugin-database-entries.ts:58`）。

**会出事的步骤：**
1. 发布者甲的插件卸载时选「保留数据」。安装记录变成 `uninstalled`，同时打上 `retain_private_data`；库和账本行都留着（RAC-319 证明会留）。
2. 发布者乙打包了同一个 UUID 的插件，来安装。
3. 安装确认时的检查 `checkExistingInstall`（`apps/local-host/src/plugin-install-service.ts:178-189`）只在「同 UUID 的记录还在」时拒绝。它拿到的名单来自 `installedPluginEntries`，而这份名单不含已卸载的记录，除非调用时传 `keptFor`（`plugin-installation-directory.ts:40-44`）。确认这一步调用时没传（`plugin-install-service.ts:366-367`）。所以乙不会被拒。
4. 生命周期里找「上一次保留的数据」时，要求发布者也相同（`installed-plugin-lifecycle.ts:224`）。乙的发布者不同，找不到，所以既不提示「要不要丢弃上次留下的数据」，也不会丢弃。
5. 乙拿到新的 install_id，但它的 UUID 和甲一样，于是打开 `libraries/<uuid>.db` 时读到的是甲留下的行。表结构相同就能直接打开，库路径只由 UUID 决定。
6. 导出也一样：`plugin-data-export.ts:298-312` 删掉了「账本发布者 ≠ 安装发布者」这条拒绝。

**正文的说法不对：**
- 正文说「Home 库换发布者由 Runtime 升级拒绝（RAC-317）」。RAC-317（`tests/installed-plugin-libraries.test.ts:142`）只测**升级**，管不到「卸载留数据之后重装」。
- CONTRACT-CHANGES 引了 RAC-1500～1502。这三条只测「前一个安装还在运行或已停用」的情况，同样不覆盖已卸载、留着数据的情况。
- main 上原来测这条拒绝的 RAC-316，被改写成了一个弱场景（见第 2 节）。

**可达性：** 【未证实】现在生产环境里有没有「由宿主运行、又声明了 `databases.home`」的外装包。X-2a 说 Home 执行器不跑外装代码。所以 0-1 也可能只是一个还走不到的隐患；但 0-2 现在就走得到。

### 0-2 插件自己的文件不再按发布者分开 【已核实】

- **main：** 文件夹按 install_id 命名，install_id 由 UUID 加签名算出。换一个发布者，就是另一个文件夹。
- **PR 头：** 文件夹改成 `plugin-files/<plugin_uuid>/`（`apps/local-host/src/plugin-sandbox-owner-files.ts:47`）。0-1 里的步骤照样走得通：乙会接手甲留下的文件。项目分区里装的代码包今天就能走到这一步。
- 测试 `tests/security-invariants-sandbox-owner-files.test.ts` 的 RAC-357-U1 删掉了「同 UUID、另一发布者」的对照对象。理由写的是「一个 Home 里一个 UUID 只有一份安装（S-75）」，但这只对「正在安装着」的记录成立。

### 0-3 导出时「账本发布者和安装发布者不符就拒」被删 【已核实】

- 位置：`plugin-data-export.ts:298-312`。
- 对应的测试 `security-invariants-sandbox-owner-files.test.ts` 里第 5 例，改成了「账本记的结构不同就拒」。
- 这一条和 0-1 是同一件事。

### 0-4 「清除全部数据」时对账本的两条拒绝被删 【已核实；我判断可以接受】

- **main：** 账本读不出来，就不执行清除（这是 uninstall 的冲突项）；账本行被篡改，同样不执行。
- **PR 头：** 清除时直接删整个 `libraries/` 目录加上账本（`apps/local-host/src/installer/uninstall.ts:44-58`；`home-stores.ts:92-93`）。要删的路径不再从账本行推出来，所以「篡改账本让清除删到别处」这条路本身已经没有了。
- 这项不算安全退步，但正文没提，统筹知悉即可。RAC-321 已改成只断言「整个目录都被清」。

**要问用户的（建议附「（推荐）」）：**
- **A（推荐）：** 本 PR 恢复绑定，等 X 线去签名那一刀时再统一处理。具体做法二选一：
  - 账本加回 `publisher_signature`，文件夹继续用 UUID 命名；或
  - 安装确认时，如果同 UUID 有别的发布者留下的数据，就拒绝，或者要求本人先丢弃那份数据。

  无论哪种，RAC-316 都要恢复成「另一发布者拿不到」的断言。
- **B：** 接受现状。同一 UUID 只要换了发布者，就视为同一插件，可以继承留下的数据。选这个就要在 S-91 和 S-64 两行里明写，并补测试。

---

## 1、必须改

1. **0-1 到 0-3 要么恢复，要么拿到用户明确同意。** 同时：
   - 改正正文和 CONTRACT-CHANGES 里「RAC-317 / RAC-1500～1502 已覆盖」的说法。
   - 把删掉的拒绝补进正文的表里：发布者绑定、导出的发布者核对、清除前的账本核对。

## 2、建议

1. **RAC-316 改写后太弱。**
   - 位置：`tests/installed-plugin-libraries.test.ts:125`。
   - 新写法只把 Manifest 的 name 改成别人的 UUID，然后断言拿不到别人的库。路径本来就由记录里的 UUID 定，这样写一定会过，测不到任何拒绝。
   - 按 0 节的结论，应该改成「另一发布者、同 UUID、甲卸载时留了数据」这个场景。
2. **账本结构改了，版本号没变。**
   - `plugin_home_libraries` 删了两列，`plugin_project_databases` 删了 `store_name`，但 `LEDGER_BASELINE` 仍是第 1 版。
   - 仓里已经没有 `tooling/versions.json` 和 `tests/fixtures/golden-homes/`：main 上也没有，见 clean-home-rebuild 的决定。
   - 这符合「开发前原地改、不写迁移」（CONTRACT-CHANGES:656）。但开发机上按旧结构建出来的 Home 会在 `openBaselineHomeSqlite` 那里被拒。【推断：这是拒绝，不会悄悄出错】
   - 另外，AGENTS.md「合同只认现行取值」那条仍要求 versions.json；那条规定已经过时，不是本 PR 的问题。
3. **UPP-34 的提交（396fba2e3c）和本 PR 的主题无关。** 修的问题是：版本切换在 Runtime 提交之后、做标记之前，宿主就停了，于是分区总览没被标脏。修法是切换前后各标一次（`installed-plugin-version.ts:47-57`）。
   - 测试（`tests/installed-plugin-host.test.ts:457`）确实走了真实的 `lifecycle('upgrade')`。但它把 `platform.upgrade` 换成了一个直接抛错的替身，只断言「Runtime 提交时盘上已有标记」。提交说明里写的「重开后读到新版本写的行」没有被断言。
   - 这条测试只在 Mac 上跑（`mac`）。
4. **README 有一处没改：** `apps/local-host/README.md:360` 仍写 `<项目库>#<库名>`，代码已经是 `#<plugin_uuid>`（`platform-upgrade-stores.ts:135`）。
5. **存储层主人文件的检查偏松。**
   - `ownerFilesBase` 和 `preparedOwnerFilesBase` 收任何安全的目录名，并不要求插件主人必须是 UUID。
   - 现在是靠宿主只传 `definition.manifest.plugin_uuid` 来保证。外装包不能用 `system.` 前缀，由 `packages/plugin-runtime/src/install-identity.ts:93` 拒绝，所以拿不到 `system.shelf` 的文件夹。【推断：install 路径会走到这条检查】
   - 可以考虑在宿主的 `pluginOwnerFilesFor` 里加一句 `isPluginOrPlatformId` 断言，多一层保险。

## 3、已核实无问题

- **库路径的 UUID 都来自可信来源：**
  - 存储层：`pluginLibraryFile` 只收小写的 RFC UUID，并检查路径没有跑出根目录（`packages/storage/src/partition-library.ts:17-21`）。测试 SLIM-05（`tests/storage-partition-library.test.ts:36-48`）列了 `..`、`a/b`、大写、`<uuid>/../x` 等写法，断言都被拒，并且什么文件都没建。
  - Home 库：UUID 取自安装记录（`plugin-database-entries.ts:58`），或取自宿主自己启动名单上的 Manifest。
  - 分区库：UUID 取自装配时给出的 pluginId（`partition-plugin-assembly.ts` 的 `libraryPath()`）。
  - 动作输入和页面参数都碰不到库路径。
- **RAC-318 断言的是拒绝本身：** UUID 位置上已经有文件、账本却没记它时，报 `object_taken`，文件保持原样（`installed-plugin-libraries.ts:108`）。
- **PLIB-04：** `tests/plugin-project-database-ledger.test.ts:174,185`；`project-plugin-database-refusal.test.ts:97`。
- **项目库账本仍核对发布者：** `packages/plugin-runtime/src/project-database.ts:250`、`plugin-upgrade-steps.ts:427`。删掉「库名已被占用」之后，「已有同名对象」仍然会拒（`project-database.ts:301-302`）。
- **「同分区两个插件同名库」的拒绝被删：** 路径改成按 UUID 之后，确实不会再撞。我推断 main 上分区库本来就不按发布者区分（它按 store_name 命名，也没有账本），所以这一项不算退步。
- **UPG-04「另一个库」那一例被删：** 版本升级里 `store_name` 不同就拒的那段（`installed-plugin-version.ts` 原第 44-45 行）已删，路径确实不存在了。UPG-04 其余的拒绝仍在（`tests/security-invariants-installed-database-upgrade.test.ts:147`）。
- **W4-11-03 被删：** main 上是 `tests/plugin-project-database.test.ts:424`，测的是库名登记，这个前提已经没有了。
- **生命周期：**
  - 不留数据的卸载会删 UUID 文件夹和库（`home-plugin-executor.ts:210-216`）。
  - 重装时选择丢弃上次的数据，会按 UUID 暂存删除（`installed-plugin-lifecycle.ts:237-244`）。
  - 分区库的丢弃改用记录里的 UUID（`installed-plugin-host.ts:212-214`）。
  - Home 级卸载时，跨分区清理的删除换成了 UUID。
- **备份、升级、导出、同步都已改成按 UUID 找：**
  - 备份：`home-backup.ts:125`（Shelf 改走 plugin-files）。PLIB-16 测了快照往返（`installed-plugin-libraries.test.ts:212`）。
  - 升级：`platform-upgrade-stores.ts:69-75`（新增 Home 库描述符）、`:85`、`:135`、`:181`。
  - 恢复检查：`home-library-recovery.ts:26`。
  - 导出：`plugin-data-export.ts:251,383`。
- **零兼容：** 在代码里 grep `store_name`、`home_store`、`partitionLibraryPath`、`INSTALLED_LIBRARY_NAME`、`installedHomeLibraryName`，PR 头上都没有了。
  - 测试夹具里留着一个同名函数 `partitionLibraryFile(home, partition, uuid)`（`tests/fixtures/plugin-home-stores.ts:82`），它本来就是按 UUID 算的，没有问题。
  - CONTRACT-CHANGES 有记录（:656-665）。skills 下四份已同步。插件 README 和 SECURITY-INVARIANTS 中没有残留。
- **五行安全不变量（S-31、S-46、S-64、S-91、S-partition-isolation）：** 文字与代码一致；行里引用的测试名在 PR 头上都找得到（抽查了 RAC-316、RAC-318、PLIB-04、S-64 RAC-359）。但 S-91 删掉了「发布者取自安装记录」，这就是 0-1。
- **新增代码：** 没有 sleep 或 setTimeout，没有 `input as` 或 `as unknown as`（在新增行里 grep 过）。

**机械部分，抽查过：**
- 约 20 个内置插件的 `database.ts` 删掉 `store_name`。
- 插件 README。
- 测试夹具改调 `partitionLibraryFile(…UUID)`。
- `goal-event-history/*.sql` 四份去掉 `store_name` 列。
- 合同快照的三个 txt 文件。

**分类：**
- 行为改动：约 35 个文件，集中在 apps/local-host、storage、plugin-runtime、contracts。
- 文档：约 30 个。
- 其余是测试和机械改名。

## 4、未证实

- **`feed-assembly.ts` 和 `inbox-plugin.test.ts` 各多一个类型错误。** 这两个文件在 PR 头上和 origin/main 完全一样（`git diff --quiet` 通过），也不引用任何被删的名字。PR 对 feed 和 inbox 只删了 `database.ts` 里的 `store_name` 一行。所以我推断这两个错误在 main 上也有，但没跑 tsc，不能确认。
- **0-1 在 Home 库上今天能不能走到：** 要看有没有「宿主运行的外装包声明了 `databases.home`」。
- **0-1 / 0-2 端到端：** Runtime 在同 UUID、另一发布者的记录已是「已卸载并保留数据」时，是否真的允许再插入一条记录。我是读代码推断的（RAC-1500～1502 只拒在运行或已停用的记录），没跑。

---

## 复看（7ecd3073ea）

评审对象：`refs/tmp/pr2614-b`（7ecd3073ea，含 origin/main 82bd1a38b7）。和上次（a2cd108443）比，新增四个提交：24b130ff5e（发布者绑定修正）、5935ecf8a9 和 2aa9c22f51（原 #2616 同步层，决定 105）、7ecd3073ea（类型检查基线）。只读：没构建，没跑测试。

**结论：改完再入队。** 有一个缺口，改法不改变产品语义，不必问用户。

### 〇、main 会拒、PR 头不再拒的事（放最前）

**0-A 主人文件经升级换手，换手后还会被别人的卸载删掉（已核实代码路径，端到端是推断，没有测试覆盖）**

另一发布者的拒绝只在 Runtime 的 `install` 里，而且只在**进来的包自己声明了存储**时才查：`packages/plugin-runtime/src/index.ts:139-143`（`keepsByUuid`）。升级走 `changeVersion`，它在 `index.ts:260-262` 只核对「目标和当前记录是同一 UUID、同一发布者」，不看同一 UUID 有没有别的发布者的记录还装着或留着数据。确认安装时 `plugin-install-service.ts:368-369` 也没传 `keptFor`，看不到已卸载但留了数据的记录。

可走通的路径：
1. 发布者 A 的插件声明 `owner_files`，卸载时选保留数据。
2. 发布者 B 发一个同 UUID、不声明任何存储的包。确认安装和 Runtime 都放行。
3. B 升级到声明 `owner_files` 的新版。`changeVersion` 放行，`plugin-sandbox-owner-files.ts:52` 按 UUID 拿到 `plugin-files/<uuid>/`，也就是 A 留下的文件夹。

main 上主人文件按 `install_id`（uuid 加签名的哈希）放，B 拿不到。所以这是一条 main 拒、PR 头不拒的路。分区库同理：`partition-plugin-assembly.ts:350-356` 打开分区库时不核对发布者，B 升级成声明 `databases.partition` 也会打开 A 留下的 `libraries/<uuid>.db`。不过 main 按作者写的 `store_name` 放，本来就能被撞，这一半不算新退步。Home 库有账本发布者核对（`installed-plugin-libraries.ts:110`），不受影响。

还有一处会删掉数据：B（不声明存储）在 A 留着数据时装上，之后 B 以不保留数据的方式卸载。`plugin-executor.ts:145-147` 和 `home-plugin-executor.ts:210-211` 只看 `retain_private_data`，按 UUID 调 `removePluginOwnerFiles`，会把 A 保留的文件夹删掉。main 上按 `install_id` 删，只删 B 自己的。旁边的注释（`plugin-executor.ts:144`）说「另一发布者的包在保留期间装不进来」，对不声明存储的包不成立。

S-64、S-91 两行写的是「同一 UUID 的另一发布者的包在前一个还装着、或卸载时保留了数据时装不进来……拿不到这个目录」，比代码说得宽。

**建议改法（三处都要，不改变两个签名能否并存的语义）：**
- `changeVersion` 里加同样的检查：目标声明了 `owner_files` 或 `databases.*`，而同 UUID 有别的发布者的记录还装着或留着数据，就拒。
- 卸载时只有这个安装自己的 Manifest 声明了 `owner_files`，才删主人文件；分区库已经这样做了（`installed-plugin-host.ts:214`）。
- RAC-357-U1 和 RAC-316 各补一例：先装不声明存储的 B，再升级成声明存储的 B'，断言被拒；B 不保留数据卸载后，A 的文件仍在。

另一种改法是在 install 里去掉 `keepsByUuid` 条件，一律拒。这会改变 RAC-504a 等测试里两个签名并存的现行语义，那样就要先问用户。

### A、上次的事项

- **0-1、0-3 发布者绑定：** 已修（已核实）。
  - 账本加了 `publisher_signature`，换了发布者打开就拒（`installed-plugin-libraries.ts:110`）。
  - 导出要求发布者一致（`plugin-data-export.ts` 约 298-315）。
  - 安装时拒（`index.ts:139-143`）。
  - 测试：RAC-316（`tests/installed-plugin-libraries.test.ts:126`），断言不写记录、不启动、账本行不变；RAC-357-U1 peer（`tests/security-invariants-sandbox-owner-files.test.ts:439`）覆盖仍装着和留着数据两种情况。
  - 缺口：升级路径和「B 不声明存储」的情况，见 0-A。
  - 没有「问一次就继承」的口子（已核实）。
- **0-4：** 已写进正文（已核实）。
- **UPP-34：** 部分修了。关闭后断言了脏标记仍在，但没断言重开后读到的是新行（建议，不挡）。
- **README `#<插件 UUID>`：** 已修（`apps/local-host/README.md:360`，已核实）。
- **宿主 UUID 断言：** 已加（`plugin-sandbox-owner-files.ts:47`，已核实）。
- **备份基线：** 随包插件的 `libraries/<uuid>.db` 已登记（`home-backup.ts` 的 `registeredLibraries`，已核实）。
- **`-journal`：** 已加进 `discardPartitionLibraries`（已核实）。
- **Shelf 的 CI 修正：** 只改了路径，断言没有放宽（已核实）。

### B、同步层改动（决定 105）

- **「拒↔收」表：** 在已关闭的 #2616 正文里，**#2614 正文里没有**（已核实）。建议把表搬进 #2614 正文，并补上表外四处由拒变收的地方（已核实）：
  1. `project-chunked-content.ts` 的信封检查从 `exact` 改成 `present`。
  2. `project-replication-content.ts` 的证据信封同样改成 `present`；可以收超集，多出来的引用丢掉、不存。
  3. 聚合的 owner `validate` 改到写入之后跑，靠事务回滚。
  4. 聚合副本可以不带子表。

  这四处都还在事务内，在场的单元格照旧检查，我没找到能借此越过检查的路径。
- **由收变拒：** 没声明 `project_id` 列、但副本里带了别的项目的 `project_id`，现在以 `replica_scope_mismatch` 拒（`project-replica.ts:151`）。PCSYNC-22 在 `security-invariants-source-sync.test.ts` 里有新用例（已核实）。
- **带编号的测试（已核实）：**
  - **S-115：** 原来断言「暂存的副本不带未知字段」，改成断言带回。拒绝的三种情况仍在：缺键、单元格类型错、别的项目。
  - **S-116 PCSYNC-06：** 触发器从 AFTER INSERT 改成 AFTER UPDATE，因为现在原地更新。回滚断言没变。
  - **S-131 PCSYNC-22：** 原来断言「全库任何表都不含注入字段」，改成「只有业务行不含」。注入字段现在本来就存进 `replica_extras`，这是决定 105 的设计。新增断言：本机的连接设置不会被发出去，未知字段原样带回。
  - **SLIM-08：** 覆盖了引号加分号的恶意键、10 万字符的键、自有的 `__proto__`（无原型污染）、不建新列新表、删除两边都会清掉、100,000,001 字符进冲突、信封缺部分。
  - **GSYNC-05：** 改用嵌套对象触发 `replica_value_invalid`；断言 Goal 的全部事实回滚，这条还在。
  - **S-133：** 编码端不变。
- **extras 怎么存：** 只存 JSON（`replica.ts:80-89`），列名和表名都取自定义，没有 SQL 注入。`__proto__` 经 `defineProperty` 写入（`portable-fields.ts:19`、`aggregate-replica.ts:182`）。extras 计入 100 MB 上限（`aggregate-replica.ts:183`、`project-replica-content.ts:88`）。都已核实。
- **缺列能不能绕过检查或跨项目：**
  - 补齐之后才跑严格的 `validate`，`project_id` 必须是本项目（`project-replica-content.ts:77`、`plugin-sync-sections.ts:73,77`）。
  - 键在别的项目已有的行会以 `replica_identity_scope_mismatch` 拒（`project-replica.ts:76-83`）。所以 `write` 的 UPDATE 虽然只按键、不带项目条件（`project-replica.ts:105`），也不会跨项目。上次这条建议撤回（已核实）。
  - 缺列的默认值取自本机表结构，不来自副本（`project-replica.ts:48-55`）。
- **防来回发送：** 设备 id 可能重复，所以每个键被别处改写后最多回发一次，之后挂起，本机再改才解除（`replica.ts:237-242`）。`sync-item-isolation` 有三个用例（已核实）。`ownedLocally` 目前没有生产代码用到。
- **不认识的表：** 不建、不动，原样回传（已核实）。
- **技能文档：** `skills/molis-plugin-dev/sync.md`、`generated-code(.en).md`、`CONTRACT-CHANGES.md` 和代码一致。`CONTRACT-CHANGES` 里写了「同步控制库多两张表，不升版」。这和仓库「改库结构要升版本」的硬约束有出入，但已登记，又是开发前阶段零迁移，请统筹确认（推断）。

### C、S 行、测试卫生、基线

- S-31、S-46、S-64、S-91、S-partition-isolation 五行里「」引的测试名，在 PR 头上都能找到（已核实）。
- **S-partition-isolation 行没跟上代码（建议，只改文档）：** 还写着 `plugin-files/<安装>/` 和「两个插件申报同名的库时两个都不起」。库已经按 UUID 放，不会再同名。
- **S-64、S-91 行比代码说得宽：** 见 0-A，随修复一起改。
- 新代码没有 sleep 或 setTimeout，没有新增处理器输入的 `as` 强转（已核实）。
- 测试类型检查基线从 3509 降到 3507，只降不升（已核实）。
