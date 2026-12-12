# 要求、证据与认可

把一件工作要满足的各项要求挂到任何插件的对象上（助理的后台任务、待办、Goal……），记下每次交付的确切版本、每项要求的核对报告与客观证据引用、以及用户本人的认可或退回，并从这些记录现算每项此刻的状态。本包是平台中立能力，不认识 Goals；没有 Goals 的项目照样完整可用（[主动助理](../../specs/proactive-assistant/spec.md) §7.3.1；[授权需求书](../../specs/agent-approval/spec.md) §3.5）。

包名：`@molis-ai/molis-work-module-acceptance`。由 Host 装配成 `system.acceptance` 的六个动作：`acceptance.requirements.set`、`acceptance.deliveries.record`、`acceptance.reports.submit`、`acceptance.read`、`acceptance.review`、`acceptance.decide`。`acceptance.read` 一次读取调用方指定的 `subjects` 并按原序返回 `views`；`acceptance.decide` 声明 `requires_trusted_decision: true`，由受保护可信决定入口（Web、CLI、管理 MCP）经 `acceptance.review` 冻结审查快照后，在项目库同一事务内写入逐项决定与不可变的 `ProjectTrustedDecision`。

## 验收证据不分档原则

**验收证据不分档，由人结合上下文认可。** 平台不再设 `self_reported` / `peer_reviewed` / `machine_checked` 三档可信等级或由 `weigh()` 自动定级拒收，而是如实记录并展示三项客观事实：

1. **谁报的**（报告方身份与来源会话）；
2. **跑了什么**（核对方式、引用的命令回执或成果版本）；
3. **结果如何**（通过/未通过的客观结果、命令退出码或观测到的缺口）。

所有合法提交的报告均按客观事实保留并呈现给本人；认可或退回的最终裁决权始终归用户本人。

## 一次典型调用

助理将任务交给后台执行时，通过 `acceptance.requirements.set` 挂上逐项要求（可标明需本人认可的项）。任务交回第 3 版时用 `acceptance.deliveries.record` 记下交付版本与来源轮次；随后通过 `acceptance.reports.submit` 如实记录每项要求的核对报告、执行检查与证据引用。

用户在要求栏中认可或退回各项（可附原因）：页面把本次选择连同所见要求版本和交付版本交给 `acceptance.decide`；若任一项在显示后发生变更，整次决定不生效。返工交回第 4 版时标明改动项：未动项沿用此前核验与认可，改动项回到「待核、待定」。

## 插件和页面怎样用

- **插件给自己的对象挂要求**：在 Manifest 权限中声明 `acceptance:report`（读回状态再加 `acceptance:read`），通过动作服务调用 `acceptance.requirements.set`、`acceptance.deliveries.record`、`acceptance.reports.submit`，`subject` 填 `{ provider_id, subject: { kind, id } }`。认可与退回仅限本人，`acceptance.decide` 不对插件开放。
- **助理的后台任务**：助理交办时随 `delegate-work` 写入要求，任务通过 `report-delivery` 交回；宿主将对象固定为任务自身（`system.assistant.rules` 的 `assistant_work`），模型无法指向他人对象（`S-assistant-delivery-own-object`）。实现见 `apps/local-host/src/assistant/assistant-delegation.ts`，验证见 `tests/assistant-delegation-acceptance.test.ts`。
- **工作台页面**：事件卡概况与要求栏走受保护本人入口 `/api/acceptance/{read,decide,requirements}`（`apps/local-host/src/acceptance-http.ts`），绘制见 `apps/workbench/src/work-acceptance-parts.ts`，行为见 [事项线需求书](../../specs/work-line/spec.md) §6.5。

## 从哪里读代码

| 文件 | 用途 |
| --- | --- |
| [src/schema.ts](src/schema.ts) | 项目库中平台认可的五张表：对象、要求版本、交付、报告、决定（业务表只追加） |
| [src/store.ts](src/store.ts) | 追加与读取实现（不对外导出）；记录随项目库一起删除 |
| [src/state.ts](src/state.ts) | `acceptanceView`：从记录现算每项要求的状态、各轮报告事实与进度（纯函数） |
| [src/service.ts](src/service.ts) | 操作规则与证据事实记录；调用方身份由 Host 注入（`AcceptanceCaller`）；`openAcceptance` 为公开入口 |
| [src/replica.ts](src/replica.ts) | 跨设备同步：按对象键同步，要求与交付单调前进（分叉即冲突由本人裁决），报告与决定取并集 |

合同位于 `@molis-ai/molis-work-contracts/modules/acceptance`；Host 装配位于 `apps/local-host/src/acceptance-actions.ts`。Host 在项目库同一事务内先写逐项决定再写 `ProjectTrustedDecision`（`apps/local-host/src/acceptance-library.ts`），视图只将本库具备可信决定记录的决定计为本人认可。

## 本地开发

在仓库根目录执行（Node.js 24+ 与 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-module-acceptance typecheck
pnpm --filter @molis-ai/molis-work-module-acceptance build
node scripts/run-tests.mjs tests/acceptance-requirements.test.ts tests/security-invariants-acceptance.test.ts
```

## 开发要求

- 负责：对象要求及其版本、交付版本与改动范围、核对报告的客观事实记录（谁报的、跑了什么、结果如何与证据引用）、用户本人的认可与退回、各轮记录，以及从记录现算视图状态。
- 不负责：业务对象本身（归对应插件）、证据正文（成果库版本与 Agent Host 命令回执仅存引用，按调用方权限向原主人读取）、界面展示（归工作台）、动作注册与授权（归 Host 装配）。
- 公开入口：`@molis-ai/molis-work-module-acceptance`（`src/index.ts`，经 `dist` 导出）；合同 `@molis-ai/molis-work-contracts/modules/acceptance`，审查形状沿用 `platform/reviews` 共用合同。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-sync-journal`。不依赖 Goals、助理或任何插件包。
- 不变量：
  - 验收证据不分档：平台不对验收报告做等级分档（不设 `self_reported` / `peer_reviewed` / `machine_checked` 层级门槛或自动降级拒收），如实记录并呈现报告方、所跑检查与客观结果，由本人结合上下文决定认可与否。
  - 本人受保护决定（`S-acceptance-person-decides`）：只有用户本人经受保护可信决定入口可认可或退回，`acceptance.decide` 绑定 `requires_trusted_decision: true` 与 `acceptance.review`；任何绕过受保护入口的直接调用、Agent、工作流、MCP、插件或转办调用一律拒绝且零写入（`C-05` / `C-09`）。
  - 同库原子提交：逐项决定与 `ProjectTrustedDecision` 在项目库同一事务内提交，任一失败两边均不落盘，同幂等键重试返回原决定。
  - 对象主人归属与项目隔离（`S-acceptance-subject-owner`、`C-11`）：`set` 仅限对象提供方、代理宿主或本人；`deliver`、`report`、`read` 须能经对象主人读取动作读到该对象；跨项目不可见。
  - 交付后变更与只追加历史：交付后仅本人可修改要求并产生新版本，旧核验与认可不自动延续至新要求或已改动项；除对象表外记录只追加、不改写不删除；执行完成、核对报告与本人认可分开计数互不替代。
- 改动后必跑：`node scripts/run-tests.mjs tests/acceptance-requirements.test.ts tests/security-invariants-acceptance.test.ts`
- 相关手册：[specs/proactive-assistant/spec.md](../../specs/proactive-assistant/spec.md) §7.3.1、[specs/agent-approval/spec.md](../../specs/agent-approval/spec.md) §3.5、[docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
