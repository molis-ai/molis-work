# 风险

发布保留风险内容与进展。关联项也发布给该项目时才能打开。另存为独立的开放风险，不复制原来的关联、复查任务或操作历史。

风险总览、详情和右栏记录共用按需加载的 `client.mjs`。入口根据 `host.side` 选择紧凑布局，关联卡片继续交由 `host.view.surfaceSlot` 展示。总览的行由 `ui.record_row` 声明，⌘/Ctrl 点击或中键在后台标签打开；页面按窗格宽度排版（`@container plugin-stage`），处置中与已安排的复查不用转圈的状态环，复查时间用页面自己的日历选。风险总览与详情响应手动刷新、当前项目的风险写入和视图重新可见。重新可见时会读取 Schedule 中的复查状态。风险列表和关联选择框按 `next_cursor` 续读，筛选条件贯穿各页。

把项目的风险记成自己的对象：总览按状态分组，详情里看描述、影响 × 可能性、应对、关联对象与进展，到点由 Schedule 开一轮复查。别的插件引用风险（Goal 的顾虑写 `cited_subjects`，Work Brief 读 `risk.list` 与读取器），不复制它的内容。

包名：`@molis-ai/molis-work-plugin-risk`。工作区内部包，是每个项目 Plugin Runtime 的一个插件（`createRiskPlugin()`，`src/registration.ts` 里 `registration` 声明的工厂；页面入口是同文件的 `workbench` 导出），不在宿主里手写装配。需求见 [specs/risk-plugin/spec.md](../../../specs/risk-plugin/spec.md)，设计见 [implementation.md](../../../specs/risk-plugin/implementation.md)。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。

| 文件 | 用途 |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | `createRiskPlugin()`：分区库 `<partition>/libraries/<plugin_uuid>.db`（`services.database`）、动作目录接到动作处理器上；同步由分区声明和 `syncProjection` 提供 |
| [src/actions.ts](src/actions.ts) | 动作合同（输入类型由 schema 推出）与处理器 |
| [src/store.ts](src/store.ts) | 三张表的读写；每次写与它的进展行在同一个事务里提交 |
| [src/search.ts](src/search.ts) | 系统搜索来源与对象读取器 `risk.subject.read` |
| [src/presentation.ts](src/presentation.ts) | 呈现声明：状态环、行与卡片的字段、首页概况 |
| [src/methods.ts](src/methods.ts) | 助理方法 `risk-review`，正文在 [methods/](methods/) |

## 开发要求

- 负责：项目里的风险记录、它们的关联对象与进展时间线，以及读取它们的公开来源（列表、读取器、搜索、呈现）。
- 不负责：复查的时间与结果（Schedule 的任务，本插件不存第二份）；被关联对象的内容（各自主人的读取器）；调用模型（本插件不调 AI）。
- 公开入口：`@molis-ai/molis-work-plugin-risk`（`src/index.ts`，经 `dist` 导出）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 只读写自己分区库里的四张表（`risk_items`、`risk_links`、`risk_events`，以及同步用的 `risk_editor_versions`）；别的对象经它主人的读取器、以调用者身份读（`actions:delegate`）。
  - 本机写以最后一次保存为准，不比对 `revision`（多端冲突由同步层的冲突出口处理）；已关闭的风险改字段或关联报 `risk.closed`。
  - `risk.status.set` 与 `risk.review.cancel` 均声明 `effect: "destructive"`（C-08）：取消复查成功后，`schedule.tasks.delete` 永久删除对应的任务和对话记录。风险转为关闭后，再按调用者的权限尝试删除复查任务。无权列出任务时，即使没有返回 `review_left`，复查也可能保留。用 `risk.review.get` 核查，若 Schedule 不可用，就说明无法确认清理结果。
  - 进展只存取值、字段名和人写的原话，不存译好的句子。
  - 失败都是 `ActionError`，码是 `risk.<原因>`（`riskErrors`）。
- 改动后必跑：`node scripts/run-tests.mjs tests/risk-plugin.test.ts tests/schedule-one-off-tasks.test.ts tests/security-invariants-plugin-installations.test.ts`（复查委托 Schedule 的一次性对象任务）
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-plugin-risk typecheck
pnpm --filter @molis-ai/molis-work-plugin-risk build
```
