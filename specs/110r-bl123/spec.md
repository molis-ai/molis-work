# T5 · 记忆与证据的存储归属

依照 BL-123、[110-1e](../post-anticorruption-roadmap/reference/batches/110.md) 及 113 批的证据归属决定，交付本地提交与定向验证结果。基线为 `3c74bbcf70`。

- 记忆账本、留存清理和遗忘文件归 `horizontal/memory/src/storage/`。由记忆包根导出原有记忆接口，Host 登记对应表和文件的主人，调用方与夹具从记忆包读取。开库、锁、快照文件和事务回滚复用 storage 的公开接口。数据库路径、DDL、遗忘文件格式和业务规则保持原样。
- 跨分区证据账本及两种持有记录类型归 `packages/storage`。权限从平台合同 `platform/plugin-source-pull` 读取，删除重复权限与旧的 `services/evidence` 子路径。依据实际 exports 校正计数。
- 沿用现有门禁与安全断言。以 storage 源码零处导入服务合同、改动包构建、隔离 Home 中每批至多五份非浏览器测试，以及 `pnpm health:check`、`pnpm boundary:check`、`pnpm lint:ci` 为验收依据。按现有先例将已结清的 BL 移入墓碑，结果落在同目录的 `result.md`。
