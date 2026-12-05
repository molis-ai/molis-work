# 注意事项与恢复提示

记录需要用户关注的对象、原因、稍后提醒和恢复线索，让 Feed 等入口能表达后续处理状态。

包名：`@molis-ai/molis-work-module-attention-resumption`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

主人插件在自己库里写条目；人在 Inbox 或概览里处理时，Local Host 经 `AttentionDispositions` 记下处置；读时 `attentionReader` 取主人的行、叠上处置（`effectiveAttention`）交给调用方。状态转换由合同的 `ATTENTION_STATUS_TRANSITIONS` 约束。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | 处置表、生效状态合成、按库读行；旧路的 AttentionModule |
| [src/replication.ts](src/replication.ts) | 项目一致单元：处置与旧共享库条目的同步与恢复 |

可对照现有调用方 [Feed Runtime 装配](../../plugins/native/feed/src/runtime-ports.ts) 阅读装配方式。

## 接入与边界

注意事项不是 OS 通知、调度任务或自动执行指令。本包不启动 Runtime，也不拥有 Feed 条目、Session 或 Goal 内容。

条目归主人插件（第 113 批第 20 项）：有自有分区库的插件把条目写在自己库的 `molis_attention_entries`（合同 `ATTENTION_TABLE_SQL`，SDK `attentionEntries(tx)`），本包不写它。本包持有人的处置表 `attention_dispositions`（`AttentionDispositions`），以及把主人的行与处置合成生效状态的 `effectiveAttention`：处置看到的修订不小于主人修订就以人为准（内容变了记诊断），主人写出更高修订才回到主人的状态，不看时间。读取入口在 Local Host 的 `attentionReader`，本包只给按库读行的函数（`ownedAttentionRows`，以及旧共享库的 `sharedAttentionRows`）。

旧路：写 `databases.project` 的主人（Feed、Goals）照旧经 `AttentionModule` 在项目库的 `attention_entries`/`attention_events` 写条目，创建、状态变化和按对象删除与 Owner 的同库事务一起提交；由 Goals 搬家的 PR 删除这两张表和这条路。条目与事件存明确的 `owner_plugin_uuid`，去重、按对象查询和删除都含 owner，不按 kind 或 ID 猜。

由 Local Host 装配数据库与协作端口；跨 Module 协作使用公开 Contract，不从另一 Module 深层导入实现。完整依赖见 [package.json](package.json)。

## 本地开发

`attentionContentReplicationDefinition` 声明处置与旧共享库条目、事件的项目一致单元，只携带引用、原因、处置和历史；恢复不调用对象解析、判断或执行。引用对象暂不可用时保留定位，不复制正文。收到的修订不回退：内容不同就越过目标端修订，内容相同保持目标端修订。自有库主人的条目不走这里，随主人库的 `ATTENTION_SYNC_COLLECTION` 同步。

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-module-attention-resumption typecheck
pnpm --filter @molis-ai/molis-work-module-attention-resumption build
```

已有行为示例与回归：[feed-module-repositories.test.ts](../../tests/feed-module-repositories.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/feed-module-repositories.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

- 负责：需要用户关注的条目、原因、稍后提醒与恢复线索。
- 不负责：Feed 条目、Action、Goal、Session、通知、Runtime 进程。
- 公开入口：`@molis-ai/molis-work-module-attention-resumption`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/modules/attention-resumption`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（只取根导出的通用 `parseJson`，与其它层同一份规则）。方向：只依赖 contracts/modules、contracts/services、kernel 与公开 SDK；不导入另一个 Module 的实现或 Store（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 处置状态不能替代 Goal 的工作状态或完成结论。
  - 已完成或已取消 Goal 的继续归 Goals 的 `resumeWork`，必须给出原因。
  - 切换关注对象不改绑终端、不发送消息。
- 改动后必跑：`node scripts/run-tests.mjs tests/feed-out-rules.test.ts tests/context-owner-isolation.test.ts tests/goal-decision-attention.test.ts tests/attention-atomic-effects.test.ts tests/feed-inbox-lifecycle.test.ts tests/security-invariants-attention-inbox.test.ts tests/security-invariants-attention-sync.test.ts`
- 相关手册：[docs/modules/attention-resumption.md](../../docs/modules/attention-resumption.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/modules/attention-resumption.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。
