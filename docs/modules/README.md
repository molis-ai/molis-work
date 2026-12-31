# Modules

Molis Work 是本地优先的插件基座加多个插件，每项事实只有一个 owner（见 [SSOT](../SSOT-MATRIX.md)）。Module 是正式业务事实（成果库、项目、置物架等）的 owner；插件在 Module 之上组合界面与动作，Pages、Cognia 等插件自有的私人库由插件自己保管（SSOT 第 7 节）。每个 Module 自己保存状态、执行业务规则，并通过 Query、Command、Event 的公开 Contract 与外界协作；它不能直接导入另一个 Module 的实现或 Store。

## 模块地图

| 类别 | Modules |
| --- | --- |
| 基础 | [Identity, Team & Access](identity-team-access.md)、[Projects](projects.md)、[Context Ledger](context-ledger.md)、[Sync & Replication](sync-replication.md) |
| 信息与个人工作 | [Sources](sources.md)、[Signals](signals.md)、[Feed](feed.md)、[Actions](actions.md)、[Shelf](shelf.md)、[Judgment Rules](../../modules/judgment-rules/README.md)、[Characters](../../modules/characters/README.md) |
| 目标与工作上下文 | [Goals](goals.md) |
| 成果与过程项 | [Artifacts](artifacts.md) |
| 协作与自动化 | [本机项目讨论](../../modules/local-collab/README.md)、[Acceptance](../../modules/acceptance/README.md)、[Governance & Collaboration](governance-collaboration.md)、[Automation](automation.md) |

Identity, Team & Access、Automation 目前没有包（`absent`，见 [SSOT](../SSOT-MATRIX.md)），对应文档只记录目标边界；Actions 页描述的是已在用的系统级动作服务（`packages/kernel` 与 Local Host），个人/外部 Action 请求的 `modules/actions` 同样没有包。

Sources、Signals、Feed 三页写的是边界，代码已并入 Feed 插件（`plugins/native/feed/src/store/`，FI-5）；Goals 与 Governance & Collaboration 两页描述 Goals 边界与 Goal Tree 提案，代码在 Goals 插件（`plugins/native/goals/src/module/`、`src/governance/`，S9-3），平台级项目指导、可信决定与项目审批规则、要求与逐项认可已分别归属 `modules/projects`、`horizontal/permissions`、`modules/acceptance`（第 44 批）；Runtime 工作入口与项目绑定（[Private Work Context](private-work-context.md)，原 `modules/private-work-context`）已并入 `modules/projects`（`src/runtime-bindings/`）；注意事项处置规则见 [Attention & Resumption](attention-resumption.md)，包实现在 [`horizontal/attention`](../horizontal/attention.md)。`modules/` 下登记的 9 个包包括 `acceptance`、`artifacts`、`characters`、`context-ledger`、`judgment-rules`、`local-collab`、`projects`、`shelf`、`sync-replication`。

共同边界、部署与调用规则见 [`docs/system/ARCHITECTURE.md`](../system/ARCHITECTURE.md)。逐包完整 Contract 见 [`specs/archive/molis-work-architecture-reorganization/spec.md`](../../specs/archive/molis-work-architecture-reorganization/spec.md) 第 20 节。

当前 Goal 工作统一使用事件、约定、要求、决定、收尾和继续。旧 Claim/Run/Evidence/Review 协议及其历史已删除（#268），Execution 与 Evidence & Verification 两个模块随之删除；真实 Session、插件终端服务（`services.terminal`）与底层 PTY 宿主（`horizontal/runtime-host`）由平台负责；Goals 不再用终端（决定 77）。当前行为以[事件工作流需求书](../../specs/archive/goal-event-workflow-cleanup/spec.md)和各模块文档为准，早期架构 Contract 中的旧命令不再是可调用接口。

## 通用开发要求

- public entrypoint 只暴露 Query、Command、Event、稳定错误和必要 Schema。
- Repository、数据库行、内部状态机和实现类型默认不导出。
- 跨 Module 关系由 Context Ledger 保存；跨模块内容通过公开 Contract 传递：动作目录、成果库的固定版本、生产方的过程项。
- 每个写 Command 有 version/idempotency 语义，每个 Event 可幂等消费。
- package README 说明怎样开发；本目录说明为什么这样分，不能出现两套 owner 定义。
