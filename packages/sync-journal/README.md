# @molis-ai/molis-work-sync-journal

本机改动日志：给要同步的 SQLite 库记下每次写入（`replica` 表、序号、确认前缀），以及本人配置（外观、蓝图、判断规则）的同步副本。只记账、不传输；传输、合并与冲突处理在 `modules/sync-replication`。

## 接入与边界

`replica.ts` 提供借用 owner 连接的事务变更日志、持久 Outbox、游标和冲突备份，不解释业务字段或调用网络；业务写入须在同事务内记录变更。

首次初始化才调用 `initializeReplica(db,true)`（默认）；已经通过当前 owner 版本检查的库可用 `initializeReplica(db,false)` 验证既有状态，状态缺失即拒绝，不重新生成设备身份或清空下载位置。Work 的同一正常/被动打开器使用此区分。

私密 owner 可由可信组合根向 `createSqliteReplica` 注入 contracts 的 `SyncLocalProtection` 端口。待发送 operation、冲突及恢复的双方正文均经同一个序列化器保护，绑定稳定键与用途，解码严格验证 UTF-8/JSON；保护模式拒绝明文，密钥不可用或撤权时不清队列、不尝试明文读取。序列化器不创建密钥。owner 必须将此模式固定在自己的当前库格式与组合根中，并由提供方额外绑定 Home/空间及集合；不能把可选技术端口当成任意现有库自动切换格式的升级器。网络传输、共同下载缓存及实际 Work owner 的密钥接入仍须分别验证。

`createSqliteReplica().inspectReceive` 只读观察事件当前属于忽略、游标追赶、本人回执、冲突或可应用，用于 Host 判断是否需要异步准备。它与 `receive` 使用同一份日志判断，不读取业务 owner、不改游标/队列/冲突；观察不是接纳凭证，任何等待之后 `receive` 必须在原事务中重新判断。Host 不能据旧观察绕过新编辑或新回执。验证：`tests/replica-dependencies.test.ts`。

`next({deletionsOnly:true})` 供满额同步挑选独立删除，其他记录继续排队。已冻结的正向 operation 不变形，不借较新的本机编辑改写不确定的请求；新的变化在原回执确认后再生成下一份 operation。筛选不清日志、不推进游标、不跨 owner 判断是否删除。

`nextConflictedUpload` freezes a held operation for trusted policy inspection. `reconcileRejectedUpload` compares that exact frozen operation with the verified current head under the owner's authorization and transaction. It keeps newer journal entries, seals the discarded owner value through the existing recovery serializer, and preserves the download cursor. A point-read rollback does not call the owner's acknowledged-deletion hook.

`hasReplicaBodies` 检查该技术日志的待发送、冲突及恢复正文是否仍存在，供可信密钥 owner 使用，不解密或创建业务数据。

## 开发要求

- 负责：改动日志表与写入记账（`initializeReplica`、`queueReplicaChange`、`replicaTransaction`、`createSqliteReplica`）、确认前缀与接收处置、同步正文序列化、冲突页读取、本人配置副本（`personalConfigReplica` / `personalConfigJournal` / `assertPortableConfig`）、同步错误码。
- 不负责：网络传输、同步轮次与调度、集合登记与插件同步服务（归 `modules/sync-replication`）；SQLite 连接、事务错误与 Home 布局（归 `packages/storage`）。
- 公开入口：`@molis-ai/molis-work-sync-journal`（`src/index.ts`，经 `dist` 导出）；合同 `@molis-ai/molis-work-contracts/platform/sync-transport`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。方向：底层平台包，平台服务（外观、蓝图、权限）与模块可依赖它，它不依赖模块或平台服务（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 日志记录与业务写入在同一个事务里提交；业务写失败时日志行一起回滚。
  - `acknowledge` 只确认匹配的冻结操作前缀，不清掉之后的新编辑；每个键的确认 revision 只增不减。
  - 本人配置副本只收可携带的配置：密钥、连接与本机路径不进副本（`assertPortableConfig` 拒绝）。这道检查只管发出和收到的内容（`authorizeKey`）；本机自己持有的值查看、解决冲突、放进和取回恢复记录时只核对归属与信封（`authorizeHeld`）。冲突里本机那份不能发出时带 `local_unsendable`，选另一台设备的版本不把它上传进云端历史。
- 改动后必跑：`node scripts/run-tests.mjs tests/personal-sync.test.ts tests/security-invariants-sync-outbound-scan.test.ts`。
- 相关手册：[docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
