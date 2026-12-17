# Agent Host

`@molis-ai/molis-work-service-agent-host` 是 Molis Work 中**唯一依赖 `@prologue/sdk` 的包**，负责 Agent Runtime 注册、能力矩阵、冻结的启动授权（`AgentStartAuthority`）、宿主审查队列（`AgentReviewQueue`）、子代理协作边界以及 Prologue 推理与记忆适配。

## 核心职责与边界

### 它拥有什么

- **单一 Prologue 适配边界**：全仓只有本包（[src/adapters/prologue.ts](src/adapters/prologue.ts) 与 `src/adapters/*`）对接 `@prologue/sdk`；其他任何包（`contracts`、`plugin-sdk`、`local-host`、`workbench`、插件）不得导入 `@prologue/sdk`。Node 适配器要求绝对路径 `storageRoot`，经 Storage 独占写锁获取或借用当前 Home 的唯一执行所有权，冲突明确报 `agent.storage_busy`。
- **Run 终态与能力矩阵**：通过 `@molis-ai/molis-work-contracts/services/agent-host` 的 `isTerminalAgentPhase` 与 `isTerminalOrReconcilingAgentPhase` 判定终态（`reconcile-required` 表示存在已派出且回执真未知的外部写副作用，需本人核销后才继续）。能力矩阵由适配器如实申报，不支持的能力返回真实 `unsupported`，不伪装或静默降级。停止的种类走 `stop_category`（在拿到 SDK 事件或错误码的地方由 `runtimeStopCategory` 定下），供应商让模型调用失败时是 `model-failed` 加 `model_failure`，与单次调用同用 `modelFailureReason`；`stop_reason` 是给开发者的诊断，界面只按种类和原因取词（决定 90、97）。
- **计划步骤的本人决定**：跳过、移出范围、重估点数、更新进度、核对完成与重新执行，由宿主记在本轮的 `step_facts` 里，指标与核销都从这份记录读；步骤回报里的文字只给人读，持有步骤的模型写什么都不会被当成本人决定（回报上的 `decision` 只由宿主标）。
- **冻结启动授权（`AgentStartAuthority`）**：开轮前校验三项硬条件——角色在 Manifest 声明、角色所需工具在 [src/tool-catalog.ts](src/tool-catalog.ts)（`AGENT_TOOLS`）且 Runtime 真支持、目录经宿主 `realpath` 校验。目录遵循两层轻模型：`RunDirectories` 区分可读写与只读文件夹（只读目录拒写且禁启进程，`projects.directory_read_only`）；`AGENTS.md` 等仓库说明仅在默认工作目录或宿主工作树中可信。启动后冻结的 `call_id`、`reply_language`、角色权限与工具集只取自宿主签发，绝不读业务请求体；若 Runtime 返回扩权角色立即取消该 Run。
- **单一审查队列与一次性批准**：[src/reviews.ts](src/reviews.ts) 拥有 `AgentReviewQueue`，构造期强制注入 `UnifiedPermissionService`（`AgentHost` 与 `createPrologueNodeAdapter` / `createPrologueDelegations` 同样强依赖 UPS，零私建内存回退）。**批准刻意不是插件可调动作**——仅用户在宿主审查面可作决定，每次批准仅消费一次，不设人工审批倒计时 TTL；拒绝、取消、停用或卸载立即撤回对应待审卡并释放执行回调（`C-09`）。已派出的外部动作结果未知时进入对账态，绝不自动重放（`C-08`）。

### 它不拥有什么

编码或助理的业务语义、插件自身角色与提示词内容（`prompts/taskboard.md` 系统任务板用法提示除外）、模型选择与密钥存储、以及用户批准决定本身。

## 关键运行规则

### 子代理核销树与无角色分身继承

- **整棵会话树停写核销（`C-08`）**：任一子任务出现外部写副作用结果不明（`reconcile-required`）时，同一会话树内所有非只读写入与新派活立即暂停（只读继续），由根会话核销卡交本人裁决「已发生 / 未发生」后再恢复。
- **无角色子任务默认继承**：派发子任务允许不指定角色；此时作为助理分身自动继承本人的记忆、偏好与事实，且工具与权限严格不超出父级（子角色工具裁剪统一在 [src/child-role-tools.ts](src/child-role-tools.ts) 判定）。

### 模型地址密钥迁移、同源复用与 A2 `U-03` 守卫（`C-02`）

- 仅当本人在设置页亲手修改某条独占模型配置的地址时，该配置原密钥随之迁移至新地址（多处共用密钥拒绝迁移）。
- 运行时切换备选模型且无自有密钥时，仅当备选端点与起跑端点严格同源（协议 + 主机 + 端口）才沿用起跑密钥，跨源绝不携带。
- **A2 `U-03`（恢复 `#108`）**：AI 与非人类插件严禁修改模型地址或新建付费生图端点。

### 外部 MCP 工具按服务标注裁决

- 模型和 MCP 分别从各自的账号解析原始 Work 凭据引用。交给 Prologue 的凭据按用途标为 `model:` 或 `mcp:`，同一通道内才会复用同一引用的交接结果。
- 透传外部 MCP 服务的 `readOnlyHint` 与 `destructiveHint` 标注：显式 `readOnlyHint: true` 的工具归为只读可直接调用；标为破坏性或未标注的工具调用前先问本人，**严禁按工具名关键词（如 `get_` / `delete_`）猜测风险**。
- MCP 工具调用在每次网络派发与结果交付前复核当前工作区授权、配置版本与 `assertCurrent` 闭包；目录查询不自动拉起断线连接。

### 无业务硬上限、无机械强杀与图片输入

- 模型需要一段材料预览时，调用 `truncateForModel(text, maxContentCharacters, readRef)`。调用方给出可显示的原文码点数，以及本轮有权读回全文的引用。放得下就原样返回；放不下就在预览末尾另附英文标记，写明省略的码点数和引用。本人输入按决定 91 全文投递或按需读取。
- **图片不设张数与轮次合计业务上限**：支持 PNG/JPEG/GIF/WebP 经宿主私有路径入队并在结束/取消后释放，不写死一轮张数上限，仅保留 Prologue/Work 侧物理内存护栏（`RUN_MATERIAL_BYTES`，`L5`）。
- **不设机械墙钟强杀与重复调用熔断**：命令与 AI 运行默认不设业务墙钟强杀（保留随时手动停止与久跑提醒）；重复工具调用与连续失败不自动中止 Run，将客观次数事实注入模型上下文由模型自判并允许用户一键停；流式断线默认重试上限 2 次；存盘可回看产物不占用 512 MiB 运行时内存池，项目删除时经 `removeProject` 随对话清除（`src/adapters/prologue-session-purge.ts`）。

### 任务板提示词、动作建议与证据核对

- **单一英文任务板用法**：`prompts/taskboard.md`（[src/taskboard-prompt.ts](src/taskboard-prompt.ts)）登记为 `system:agent-host/taskboard`（`protected`），由带计划/分派/任务板工具的轮次及子任务自动注入，各角色提示词不再重复。
- **动作建议与执行**：`suggest-action`（`molis-suggest-<scope>`）只记录通过 schema 校验的建议，不执行不排审；插件经 `agent.offers.run` 按精确 `action_digest` 与原会话归属执行（`S-28`、`S-29`）。
- **命令证据核对**：[src/recovery-actions.ts](src/recovery-actions.ts) 的 `agent.evidence.check` 仅按宿主绑定的 `runtime_session_id`（`hostBoundSession`）核对命令回执事实与后续文件改动（`mayWriteFiles` / `mayKeepWriting`），不信外部自报会话号（`S-agent-evidence-own-session`）。
- **观测钩子**：通过 `observeRun` 与 `onModelRequest` 将脱敏事件与实际模型请求字节写入 `horizontal/observation`，记录器失败不影响运行。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)（集成测试替身入口 `@molis-ai/molis-work-service-agent-host/testing`）。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | `AgentHost` 注册、能力矩阵与冻结启动授权 |
| [src/reviews.ts](src/reviews.ts) | `AgentReviewQueue` 审查队列、一次性消费与回执 |
| [src/capability-registration.ts](src/capability-registration.ts) | 插件可调的 Agent 公开动作与授权边界 |
| [src/session-actions.ts](src/session-actions.ts) | 会话轮次接续、补充输入（`agent.inputs.send` / `withdraw`） |
| [src/tool-catalog.ts](src/tool-catalog.ts) | `AGENT_TOOLS` 全集与宿主/SDK 工具名映射 |
| [src/child-role-tools.ts](src/child-role-tools.ts) | 子角色工具收敛判定与无角色分身约束 |
| [src/taskboard-prompt.ts](src/taskboard-prompt.ts) | `system:agent-host/taskboard` 单份英文保护提示词 |
| [src/recovery-actions.ts](src/recovery-actions.ts) | `agent.evidence.check` 与恢复查询 |
| [src/adapters/prologue.ts](src/adapters/prologue.ts) | 唯一 `@prologue/sdk` 运行时适配器入口 |

## 本地开发

在仓库根目录执行（Node.js 24+ 与 pnpm）：

```bash
pnpm --filter @molis-ai/molis-work-service-agent-host typecheck
pnpm --filter @molis-ai/molis-work-service-agent-host build
```

## 开发要求

- 负责：Agent Runtime 注册、能力矩阵、冻结启动授权、宿主审查队列、子代理协作与核销边界、以及唯一 `@prologue/sdk` 推理与记忆接线。
- 不负责：编码与助理业务含义、业务角色与用户提示词正文（`prompts/taskboard.md` 除外）、模型选择与密钥存储、以及用户的批准决定本身。
- 公开入口：`@molis-ai/molis-work-service-agent-host`（`src/index.ts`）与 `@molis-ai/molis-work-service-agent-host/testing`（`src/testing.ts`），均经 `dist` 导出，不深入 `src/` 导入；合同 `@molis-ai/molis-work-contracts/services/agent-host`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-service-prompts`、`@molis-ai/molis-work-storage`；第三方依赖含唯一 `@prologue/sdk`（见 [package.json](package.json)）。方向见[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节。
- 不变量：
  - 仓库里唯一依赖 `@prologue/sdk` 的包；所有模型推理、Agent 循环、记忆底层桥接与会话清除只经本包适配层走单链，不建第二套执行核。
  - 启动授权与受理边界：开轮前同步校验角色、工具全集（`AGENT_TOOLS`）与两层目录权限（只读目录拒写禁进程），受理时刻同步调用 `AgentStartAuthority.handing`（受理后任何失联均按结果未知待核对，绝不自动重放）；`call_id` 与 `reply_language` 只取宿主冻结值，不读请求输入。
  - 审查队列与单次批准（`C-08` / `C-09`）：批准永不作为插件动作暴露，每次批准仅消费一次且无倒计时 TTL；停用/卸载/撤权立即撤回待审卡并终止派发（派出前复核拒绝保持 `isDispatchRefusal` 原错，不伪报网络错误）。
  - 子代理核销树与无角色分身：任一子任务外部写结果未知时整棵会话树暂停非只读写入与新派活直至根核销；无角色子任务继承本人记忆偏好且不超父权。
  - 密钥同源与 A2 `U-03`（`C-02`）：模型密钥不进 JS 返回值或模型上下文；仅本人手动改独占配置地址时迁移密钥，备选模型仅严格同源沿用密钥；非人类插件严禁改模型地址或新建付费生图端点。
  - 外部 MCP 按标注裁决与无业务强杀：严格透传 MCP `readOnlyHint`/`destructiveHint` 标注、不按工具名猜风险；图片不设张数业务上限，运行不设业务墙钟强杀与重复调用自动熔断。
  - 项目删除彻底清对话与证据防伪造：`removeProject` 分页预览并经 `sessions.purgeMany` 清除项目对话、命令回执与审阅材料；`agent.evidence.check` 仅认宿主绑定会话（`hostBoundSession`），严禁信任外部自报会话号。
- 改动后必跑：`node scripts/run-tests.mjs tests/agent-host.test.ts tests/agent-host-composition.test.ts tests/agent-host-wiring.test.ts tests/agent-start-authority.test.ts tests/agent-host-tool-catalog.test.ts tests/agent-sdk-effects.test.ts tests/agent-budget-prologue.test.ts tests/agent-action-tools-prologue.test.ts tests/agent-host-offers.test.ts tests/prologue-images.test.ts tests/prologue-inference-images.test.ts tests/prologue-subagents.test.ts tests/prologue-conversation-removal.test.ts tests/security-invariants-agent-evidence.test.ts tests/security-invariants-agent-suggestions.test.ts tests/security-invariants-agent-offer-runs.test.ts tests/security-invariants-home-storage-sdk.test.ts tests/security-invariants-run-dispatch.test.ts tests/observation-agent-runs.test.ts`
- 相关手册：[docs/horizontal/agent-host.md](../../docs/horizontal/agent-host.md)、[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md)、[skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
