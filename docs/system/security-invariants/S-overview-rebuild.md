# S-overview-rebuild

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-overview-rebuild | 总览索引是派生索引（存储原语 `rebuildDerivedIndex`，可丢、可重建、只有宿主写、不带版本或格式标记）：宿主就绪后在后台把它清空、按当时的安装逐个重读；每读一个库之前都重新问这个安装此刻是否仍启用、仍可达（C-09），重建开始后才被停用、撤权或删掉的不再读回、不再登记，已有的行一并忘掉；重建期间读总览得到「还在整理」（`updating` 与 `refreshing`），不把空结果当成完整结果；重建失败只让总览暂时缺这一块，不影响任何业务写入；宿主关闭时重建停止，之后不再往 Home 写。提交后的增量派生在同一事务的检查之下、`COMMIT` 后同步进行，撤权插不进去 | `packages/storage/src/derived-index.ts`（`rebuildDerivedIndex`、`deriveOwner`）；`apps/local-host/src/partition-platform-services.ts`（`PartitionPlatformServices.rebuildOverview`）；`apps/local-host/src/project-host.ts`（`configurePersonalPlanning`）；`packages/storage/src/adapters/overview-index.ts`（`clear`） | `tests/partition-platform-services.test.ts`「113 item 20 S1 C-09 S-overview-rebuild the Host's rebuild reads every enabled library again」 | `tests/storage-partition-library.test.ts`「113 item 20 S1 C-09 a derived index reads an owner only while it is current」 |
