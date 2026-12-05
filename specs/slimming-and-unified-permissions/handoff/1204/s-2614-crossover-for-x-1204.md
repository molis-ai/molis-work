# #2614 与 X 线「安装号去签名」那刀的交叉点（S 写，12-04，给 X 的副本）

对应 #2614 新头（推上后在 PR 正文同一节）。在 X 自己的 `x-install-id-vs-2614-crossover.md` 基础上，按 S 恢复后的代码对过一遍。

## #2614 保留/恢复、由 X 那刀统一删的发布者绑定
- Home 库账本 `plugin_home_libraries.publisher_signature`、`InstalledLibraryOwner.publisher_signature`、错误码 `plugin.home_database.publisher_mismatch`、卸载留给 `other_holder`（`apps/local-host/src/installed-plugin-libraries.ts`；`plugin-database-entries.ts` 传入记录的发布者）。
- **新加**：Plugin Runtime `install`（`packages/plugin-runtime/src/index.ts`）——包声明 `owner_files`／`databases.home`／`databases.partition`，同 UUID 有另一发布者的记录在装或卸载留了数据，就 `plugin.definition_conflict` 拒，不写任何东西。不声明库与文件的包仍可两个签名并存。
- 导出：`apps/local-host/src/plugin-data-export.ts:95/99`（`publisherSignature`）与 `verifyInstalledHomeLibrary` 的账本发布者核对。
- 守这些的用例：RAC-316 两条（`tests/installed-plugin-libraries.test.ts`）、S-64 RAC-357-U1 project/home（`tests/security-invariants-sandbox-owner-files.test.ts`）、sandbox-owner-files 第 5 例（导出）。X 那刀删绑定时这些要改写成「问一次、沿用」的断言，不是删掉。

## 头上仍在比较发布者、#2614 不动语义的
- `packages/plugin-runtime/src/project-database.ts`（项目库账本 `publisher_signature`，PLIB-04）
- `packages/plugin-runtime/src/plugin-upgrade-steps.ts:427`
- `packages/plugin-runtime/src/project-snapshot.ts:15`
- `packages/plugin-runtime/src/project-database-discard.ts`
- `apps/local-host/src/sync-activation.ts:18`
- `apps/local-host/src/plugin-sync-database.ts` 的 `pluginSyncBusinessRecord`
- `apps/local-host/src/home-library-recovery.ts:70-71`
- `docs/system/HOME-DATA.md` §「plugin-packages/」

## X 那刀要补的情形（照 X 原笔记）
- 卸载留数据后装同 UUID 的另一份包：`checkExistingInstall` 的名单不含已卸载记录（`plugin-install-service.ts:366-367`）。现在由 Runtime `install` 直接拒；X 那刀改成确认「沿用上次保留的数据」。
- 路径只认 `libraries/<uuid>.db`、`plugin-files/<uuid>/`。
