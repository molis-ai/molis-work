# #2614 与 X 线「安装号去签名」那刀的交叉点（S 写，12-05，替换 1204 版）

对应 #2614 新头（推上后 PR 正文「与 X 线去签名那刀的交叉点」一节是同一份）。行号按合了 main `02eb0f5c69` 之后的头。

## #2614 保留/恢复/新加、由 X 那刀统一删的发布者绑定
- Home 库账本 `plugin_home_libraries.publisher_signature`、`InstalledLibraryOwner.publisher_signature`、错误码 `plugin.home_database.publisher_mismatch`、卸载留给 `other_holder`（`apps/local-host/src/installed-plugin-libraries.ts`；`plugin-database-entries.ts` 传入记录的发布者）。
- Plugin Runtime `assertUuidStoresFree`（`packages/plugin-runtime/src/index.ts`）：`install` 与 **`changeVersion`（新加，0-A ①）** 共用——包或目标版本声明 `owner_files`／`databases.home`／`databases.partition`，同 UUID 有另一发布者的记录在装或卸载留了数据，就 `plugin.definition_conflict` 拒，不写。不声明的包仍可两个签名并存。
- **新加（0-A ②）**：Plugin Runtime `installationCleanup` 与合同 `PluginInstallationCleanup { owner_files }`（`PluginExecutor.uninstalled`／`keptDataDiscarded` 的第二参数，`stageDiscard` 同）。规则：本安装自己的 Manifest 声明了文件就删；否则同 UUID 没有另一发布者的安装（装着或留数据、且声明了文件或读不到声明）才删。去签名后同 UUID 一个范围只有一条记录，这个参数与兜底整个删掉，文件夹归 UUID、不留数据就删。
- 导出：`apps/local-host/src/plugin-data-export.ts:97/101/134/301`（`publisherSignature`）与 `verifyInstalledHomeLibrary` 的账本发布者核对。
- 守这些的用例：RAC-316 三条（`tests/installed-plugin-libraries.test.ts`，第三条是新加的「不声明库的另一发布者换不成声明库的版本」）、S-64 RAC-357-U1 另一发布者两组 × project/home（`tests/security-invariants-sandbox-owner-files.test.ts`，「never gets the files…」与新加的「declares no files is refused a version that declares them…」）、sandbox-owner-files 第 5 例（导出）。X 那刀删绑定时这些改写成「问一次、沿用」的断言，不是删掉。「a version that stopped declaring files」那组（同一发布者）去签名后照旧成立。

## 头上仍在比较发布者、#2614 不动语义的
- `packages/plugin-runtime/src/project-database.ts`（项目库账本 `publisher_signature`，PLIB-04）
- `packages/plugin-runtime/src/plugin-upgrade-steps.ts:427`
- `packages/plugin-runtime/src/project-snapshot.ts:14-20`
- `packages/plugin-runtime/src/project-database-discard.ts`
- `apps/local-host/src/sync-activation.ts:18`
- `apps/local-host/src/plugin-sync-database.ts:87` 的 `pluginSyncBusinessRecord`
- `apps/local-host/src/home-library-recovery.ts:70-71`
- `docs/system/HOME-DATA.md` §「plugin-packages/」

## X 那刀要补的情形
- 卸载留数据后装同 UUID 的另一份包：`checkExistingInstall` 的名单不含已卸载记录（`apps/local-host/src/plugin-install-service.ts:384-385`）。现在由 Runtime 直接拒；X 那刀改成确认「沿用上次保留的数据」。
- 分区库删除仍是「本版本 Manifest 声明了 `databases.partition` 才删」（`installed-plugin-host.ts:219-222` 的 `discardPartitionLibraries`）：同一插件后来版本不再声明分区库时会留下库文件；随「文件归 UUID」一起收。
- 路径只认 `libraries/<uuid>.db`、`plugin-files/<uuid>/`。
