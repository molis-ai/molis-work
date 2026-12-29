# Attention & Resumption

Attention 保存需要用户关注的对象引用、原因和处置状态。状态在 `open`、`in_progress`、`done`、`dismissed` 之间转换（`ATTENTION_STATUS_TRANSITIONS`，主人的写和人的处置用同一张表）。

模块不拥有 Feed 内容、Goal 约定或 Session。Goal 引用由公开 Goals 查询校验；Feed/Inbox 开始处理并生成 Goal 时，Native Feed 经 Goals 的一个动作（`goals.attach.create`）建 Goal，来源由 Goals 自己记成输入，保留原关联与升格来源。Attention 的处置状态不能替代 Goal 的工作状态或完成结论。

条目归主人插件（第 113 批第 20 项）：插件在 Manifest 声明 `attention.subjects` 并持有 `attention:write`，把条目写在自己分区库里的 `molis_attention_entries`（`ATTENTION_TABLE_SQL`，经 SDK `attentionEntries(tx)` 写，与它所指的业务写入同一事务）。条目本身不写项目号和主人号，平台从读到它的位置得知两者；`entry_id` 只在主人库内唯一，跨主人用 `owner_plugin_uuid` + `entry_id` 指一条。人的处置（完成、忽略、重开）归平台：`services.attention.setStatus(ref, status, seenRevision)` 只写平台的 `attention_dispositions`，不碰主人的行，也不抬高主人的修订。

读只有一条路：`horizontal/attention` 的 `attentionReader`（`src/reader.ts`）逐个主人读它的库（有哪些主人由宿主的 `apps/local-host/src/attention-owners.ts` 查好交进来），再按 SDK `checkAttentionEntry` 重新核对每一行（未声明的种类或原因、指向别的插件对象的行一律丢弃，丢弃只在本机诊断日志里留一行不含内容的记录），然后按修订叠上人的处置：处置记下时看到的修订不小于主人当前修订就以人为准；修订相同而内容变了仍以人为准并记诊断；主人写出更高修订（重新提出）才回到主人的状态。时间（`updated_at`）不参与判断。插件的 `services.attention`、Inbox 和项目概览的「等你处理」都调它。停用、卸载、未授 `attention:write`、本分区被关掉的插件，它的条目不出现；只停下（stopped）的插件条目照旧可读。自有库的主人必须有已归档的发行物，否则不读。读按游标分页，平台不设业务条数上限。

全部声明关注项的主人（含 Feed、Goals 等内置插件与已安装外部包）均已统一使用各自独立 WAL 分区库（`databases.partition`）中的 `molis_attention_entries` 表；原共享项目库中的 `attention_entries` / `attention_events` 与旧 `join` 事务路径已彻底删除。

同步：自有分区库的主人在 `sync.collections` 原样列 `ATTENTION_SYNC_COLLECTION`（`molis_attention_entries`），不写同步代码；Local Host 从集合声明选择平台定义的条目投影（`horizontal/attention/src/sync.ts`），经同一适配器读写主人的分区库，条目随主人的库同步，收到的修订不回退（内容不同则越过本机修订，内容相同保持本机修订）。人的处置（`attention_dispositions`）随平台身份 `system.attention` 的 `attention_replica_*` 流水同步（项目库基线）。

注意事项处置与读口已归属 [`horizontal/attention`](../horizontal/attention.md)；系统通知与渠道设置见 [Notifications](../horizontal/notifications.md)，定时唤醒见 [Scheduler](../horizontal/scheduler.md)，外部会话与恢复见 [Sessions](../horizontal/sessions.md) 与 [`modules/projects`](projects.md)（`src/runtime-bindings/`）。completed/cancelled Goal 的明确继续属于 Goals `resumeWork`，必须有原因。切换关注对象不会自动改绑终端或发送消息。

参见 [Attention](../horizontal/attention.md)、[Notifications](../horizontal/notifications.md)、[Scheduler](../horizontal/scheduler.md)、[Sessions](../horizontal/sessions.md)、[Projects](projects.md)、[Goals](goals.md) 与 [Feed](feed.md)。
