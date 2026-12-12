# 到点叫醒（Home 到期登记表）

Home 级统一到期登记表（`DueRegistry`）与定时器（`DueTimer`）。保存分区插件通过 `services.due` 登记的到期项与总览表提醒，到点经按分区装配唤醒对应的（插件, 分区）实例。它不执行业务。

包名：`@molis-ai/molis-work-service-scheduler`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

插件通过 `services.due.register(entryKey, dueAt)` 在 Home 的 `due-registry` 库登记到期项（第 113 批 `113-4 ②` 删除旧的共享项目库 `ScheduleService` / `services.scheduler` / `background.wakeups`）。`DueTimer` 到点只经按分区装配唤醒对应的（插件, 分区）实例并调用其 `due` 回调，不唤醒休眠中的其他分区（`S-partition-wake-scope`）。超过宽限期（`RUN_MISSED_GRACE_MS`）错过的项一律不补跑，记为过期（用户 2026-12-06 §5.3）。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | 包公开入口，导出 `DueRegistry`、`DueTimer`、`openDueRegistry`、`DUE_REGISTRY_STORE` |
| [src/due-registry.ts](src/due-registry.ts) | Home 到期登记表、游标分页、总览提醒同步与 `DueTimer` |

可对照现有调用方 [apps/local-host/src/partition-platform-services.ts](../../apps/local-host/src/partition-platform-services.ts)。

## 接入与边界

不拥有 cron 表达式、Automation rule、Feed 来源意图或业务任务状态。任务状态、租约与幂等收据由各插件自己的分区独立库负责（如 `plugins/native/schedule`、`plugins/native/feed`）。

工作区依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-service-scheduler typecheck
pnpm --filter @molis-ai/molis-work-service-scheduler build
```

已有行为示例与回归：[scheduler.test.ts](../../tests/scheduler.test.ts)、[partition-platform-services.test.ts](../../tests/partition-platform-services.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/scheduler.test.ts tests/partition-platform-services.test.ts
```

## 开发要求

到期列表按时间、安装、分区、条目键和来源稳定翻页。定时器使用本轮开始时的到期时刻，处理后续页时仍按原键和到期时间确认投递。

- 负责：Home 级到期登记表（`DueRegistry`）、`DueTimer` 单次叫醒、错过宽限期外标记过期与按分区/安装清理。
- 不负责：cron 表达式、自动化规则、来源计划意图、业务任务状态与动作参数。
- 公开入口：`@molis-ai/molis-work-service-scheduler`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/scheduler`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。方向：合同、公共工具与存储适配端口；不决定业务状态（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 到期登记表（`src/due-registry.ts`，统一工作分区 §6.1）：Home 一份 `due-registry` 库按（安装, 分区, 键）登记插件自己的到期项与从总览表提醒列读来的提醒；一个 `DueTimer` 到点只经按分区装配唤醒那一个（插件, 分区），不起别的分区（`S-partition-wake-scope`）；关机或休眠期间错过的项（超过宽限期 `RUN_MISSED_GRACE_MS`）一律不补跑，直接记为过期、不唤醒（用户 2026-12-06 §5.3 裁定）；总览提醒按键与时间只响一次；分区删除、插件在分区停用或卸载时这里的项一并清掉（`tests/partition-platform-services.test.ts`）。
  - 不执行业务，只按登记唤醒对应插件实例。
- 改动后必跑：`node scripts/run-tests.mjs tests/scheduler.test.ts tests/partition-platform-services.test.ts tests/schedule-conversation-tasks.test.ts`
- 相关手册：[docs/horizontal/scheduler.md](../../docs/horizontal/scheduler.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)
- [Scheduler 服务说明](../../docs/horizontal/scheduler.md)
- [定时任务插件需求](../../specs/archive/schedule-plugin/spec.md)

- SSOT: `docs/SSOT-MATRIX.md`
- Contract: `@molis-ai/molis-work-contracts/services/scheduler`
