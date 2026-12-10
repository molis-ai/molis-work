# 跨对象关联与上下文读取

保存 Goal、Feed、Artifact、Session 等对象之间的引用边，让上下文关系有统一历史而不复制对象正文。

包名：`@molis-ai/molis-work-module-context-ledger`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

createContextLedger(db, { authorize }) 提供边的查询、写入和删除；createContextMaterializer 从选定关系出发，通过注入的 owner Query 读取临时上下文，返回节点和来源边。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | Ledger 与 materializer 工厂 |
| [src/service.ts](src/service.ts) | 授权与关联操作 |
| [src/materialization.ts](src/materialization.ts) | 上下文解析 |
| [src/repository.ts](src/repository.ts) | 关联持久化 |

可对照现有调用方 [plugins/native/feed/src/runtime-ports.ts](../../plugins/native/feed/src/runtime-ports.ts) 阅读装配方式（它经平台的情境账服务读写，不直接开库）。

## 接入与边界

精确 Artifact 引用包含版本；历史未知版本保持 null。物化会显式报告 missing/denied/unavailable/stale 或预算截断；循环只访问一次。没有第二份正文缓存，也没有实现未来异步物化或 Publication Receipt 生命周期。

由 Local Host 装配数据库与协作端口；跨 Module 协作使用公开 Contract，不从另一 Module 深层导入实现。完整依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-module-context-ledger typecheck
pnpm --filter @molis-ai/molis-work-module-context-ledger build
```

已有行为示例与回归：[context-ledger.test.ts](../../tests/context-ledger.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/context-ledger.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

`createContextLedger` 不建表，只核对 `context_edges` 已存在；建表归库的 owner，在打开或建库时显式调用 `createContextLedgerSchema(db)`（`CREATE TABLE IF NOT EXISTS`），普通查询不触发 DDL。

`createContextHistoryReplication` 是同连接的被动同步端口，可信语义 owner 明确来源模块、分区和可携带关系/目标类型。它完整校验稳定键、来源、字段、逐键连续历史及归属，再在原事务内替换该来源的这些关系；不跨 owner 写 SQL，不借正常绑定命令重放历史，不授予被引用内容权限。外国来源/关系已占用的键和中途撤权均拒绝并回滚。普通 `commands` 仍只追加；显式选择同步分支后的保留与恢复由调用方的 replica 负责，不能用该端口绕过冲突确认或恢复执行。

- 负责：对象引用、跨 owner 关系、发布与物化记录。
- 不负责：被引用对象（Goal、Artifact、Feed、Session）的内容。
- 公开入口：`@molis-ai/molis-work-module-context-ledger`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/modules/context-ledger`。
- 依赖：`@molis-ai/molis-work-contracts`。方向：只依赖 contracts/modules、contracts/services 与 kernel；不导入另一个 Module 的实现或 Store（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 只存引用边，不复制正文、不跨 Store Join。
  - 存在一条边不等于授予内容权限；物化经目标 owner 的查询，owner 可以拒绝。
  - 新 Artifact 引用必须带精确版本；旧引用指向缺失的 Goal 时保留引用，不制造、不猜测。
- 改动后必跑：`node scripts/run-tests.mjs tests/context-ledger.test.ts tests/context-materialization.test.ts tests/context-owner-isolation.test.ts`
- 相关手册：[docs/modules/context-ledger.md](../../docs/modules/context-ledger.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/modules/context-ledger.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

查询可传 `keys` 精确选择至多 200 条引用键；空数组返回空集合，超限或空键拒绝。SQL 在 owner 内过滤，插件服务为每个键补本插件命名空间；当前页消费者可一次读取关联，避免全表装入或逐条授权查询。
