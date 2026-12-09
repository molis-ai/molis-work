# Scheduler（Home 统一到期登记表）

**白话：** 保存分区插件通过 `services.due` 登记的到期项与总览提醒，到点只冷唤醒对应（插件, 分区）实例并调用其 `PluginDefinition.onDue`；它不执行业务，也不理解为什么要触发。

**权威包说明：** [`horizontal/scheduler/README.md`](../../horizontal/scheduler/README.md)（包名 `@molis-ai/molis-work-service-scheduler`，实现仅 `src/index.ts` 与 `src/due-registry.ts`）。

## 提供

- **Home 统一到期登记表（`DueRegistry`）与单一定时器（`DueTimer`）**：落盘于 Home 块 `home`（`<Home>/home/home.db`，见 [HOME-DATA.md](../system/HOME-DATA.md)），遵守 `L5-12`（`MAX_TIMER_MS = 2 ** 31 - 1`）。
- **插件公开入口 `services.due` + `PluginDefinition.onDue`**：
  - 插件通过 `services.due.register({ entry_key, due_at })` 登记或更新到期项，通过 `services.due.list({ cursor, page_size })` 游标分页读取自己的到期项。
  - 到点后由宿主经 `PartitionPluginHost` 只冷唤醒对应的 `(plugin_uuid, partition_id)` 实例并调用 `PluginDefinition.onDue(entries, context)`，不唤醒休眠中的其他分区（`S-partition-wake-scope`）；内置插件与外部安装插件共用同一条唤醒路径。
  - `onDue` 回调在任何写入前必须先调用 `await context.beforeEffect()`（守 `C-09` 取消/撤权/停用零写）。
- **总览提醒同步**：插件在自身独立分区库事务中写入 `molis_overview_rows.remind_at` 时，平台同步维护对应到期登记并在到点时只唤醒该分区内插件。

## 过期与不补跑口径（D14）

- 过期宽限期唯一常量为 `RUN_MISSED_GRACE_MS = 10 * 60 * 1000`（10 分钟，定义于 `packages/contracts/src/platform/scheduled-runs.ts`）。
- 离线或休眠期间错过宽限期的定时项一律记为过期、**不补跑**（用户 2026-12-06 §5.3 与 2026-12-08 [决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D14）。
- 定时任务到期执行时复核执行者权限；已入队的通知按现状照常投递（[决定 88 补充 A6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。

## 已退役的旧接口（严禁再引用）

第 113 批（`113-4 ②`）已彻底删除旧共享项目库 `ScheduleService`、`services.scheduler`（`PluginScheduleClient`）、Manifest `background.wakeups`、30 秒全项目轮询定时器以及旧 Builder 迁移兼容逻辑。详情与写法示例见 [`skills/molis-plugin-dev/partitions.md`](../../skills/molis-plugin-dev/partitions.md#overview-projection--due-reminders)。

## 不拥有

cron 表达式、日历重复规则、Automation rule、Feed 来源意图或业务任务状态。任务状态、租约与幂等收据归各插件自身独立分区库（如 `plugins/native/schedule`、`plugins/native/feed`）。

## 当前来源与需求

`horizontal/scheduler` + Host 装配 `apps/local-host/src/partition-platform-services.ts`；需求见 `specs/unified-partition-plugins/spec.md` §6.1 与 `specs/archive/schedule-plugin/spec.md`。
