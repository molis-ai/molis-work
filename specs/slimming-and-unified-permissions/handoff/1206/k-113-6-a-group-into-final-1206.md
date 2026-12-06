第 113 批 113-6 ③ 通用卡点（A1–A8、A12）：答案回来以后，超时、结构不符、长度、单机配置变动都不再丢弃付费 AI 结果和已提交的写结果。只有取消、撤权、停用、解绑仍按 C-09 丢弃，并把超时从 C-09 的取消信号里拆了出来。

## 由拒变放（逐条依据：决定 70「不干涉：禁止丢弃已提交的写结果或付费 AI 产物」、D-34）

| # | 以前 | 现在 | 位置 |
| --- | --- | --- | --- |
| A1 | 命令的返回值不符合 `output_schema` → `actions.output_invalid_after_effect`，已做完的写结果被当成失败 | 照原样交出；不符的地方（只记 schema 路径，不记用户输入的键）写进诊断调用日志 `output_mismatch`。查询和判断仍按形状拒收（平台按形状读，S-mainline-own-line 是 C-11 护栏） | `packages/kernel/src/action-registered-execution.ts`、`action-settlement.ts`、`apps/local-host/src/action-call-log.ts` |
| A2 | 插件调模型要 JSON 但模型答的不是 JSON → `plugin.model_output_invalid`，付费答案被丢 | 返回原文加 `json_invalid: true`，由插件自己决定怎么用 | `packages/plugin-runtime/src/model-service.ts`、`contracts/platform/plugin-model.ts` |
| A3 | 结构化输出没通过 Prologue 的结构检查（`MODEL_STRUCTURED_INVALID`）或本机 JSON 解析失败 → 抛错 | 保留原文，`kept: "structure_invalid"`，不带 `structured` | `horizontal/agent-host/src/adapters/prologue-inference.ts` |
| A4 | 输出超过 18 万字或 10 万个事件 → `agent.inference.truncated`，已生成的文字全丢 | 只在单个字符串的物理上限（V8 `0x1fff_ffe8`）停下，已收到的文字保留，`kept: "truncated"`；事件只计数、不设上限 | 同上 |
| A5 | 时限和取消是同一个信号：答案已回来、还在做最后检查时时钟到点 → 答案被丢 | 时钟只结束「等答案」；答案到了之后，只有取消或撤权才丢（C-09） | 同上，以及 `apps/local-host/src/host-complete-text.ts` |
| A6 | 生成中改了提供方名称、连接名称、上下文长度、模型列表、视觉标记等 → `configuration_changed`，结果丢弃 | 只在真正决定「答案由谁、用哪把钥匙产生」的绑定变化时丢弃：provider_id、base_url、api_format、credential_ref、model_id、凭据快照、连接身份和它的停用/换钥/断开/移除标记、可用性。停用后再启用也算变化 | `host-complete-text.ts`、`connector-lifecycle.ts`（`connectorChangeMark`）、`configured-models.ts` |
| A7 | 生图：图片已经生成并计费，读出时时钟到点 → 丢弃 | 生成回来后读出不受时钟限制，只受取消或撤权限制 | `prologue-inference.ts` |
| A8 | 插件后台 Agent `timeout_ms` 最多 600 秒、默认 600 秒时钟，并和 C-09 的生命周期合在一起 | 不设平台上限、不设默认时钟（D-30）；插件给的时钟单独放，只结束等待，不改 C-09 的取消、停止、撤权 | `apps/local-host/src/plugin-agent-service.ts`、`contracts/platform/plugin-agents.ts` |
| A12 | 宿主把 `MODEL_STRUCTURED_INVALID` 包装成「结构不符」报错，入门资料把它当失败重试 | 已随 A3 不再出现，删去对应分支 | `host-complete-text.ts`、`context-onboarding-delta.ts` |

零死代码：`actions.output_invalid_after_effect` 和 `plugin.model_output_invalid` 两个错误码已经从合同、SDK 卡片结果表、宿主出口、Agent 动作调用、feed/issues 插件、README 中全部删除。

## 仍然丢弃的（C-09，不变）

取消、撤权、停用插件、断开或移除连接、换钥：答案回来以后也照样丢弃，零业务写入。每一处放宽都配了对应断言：

- `tests/host-configured-text.test.ts`：只改名称、上下文长度、模型列表时，答案照存并且只发一次请求；停用、换钥、断开、移除、停用后再启用时，结果丢弃。
- `tests/prologue-inference-images.test.ts`：最后检查阶段时钟到点，答案保留；同一阶段被取消，答案丢弃，暂存区清空。
- `tests/security-invariants-plugin-agents.test.ts`：一小时的插件时钟能接受，结果写入；取消、停止，以及答案回来前时钟到点（SYS-15-A3），都是零写入。
- `tests/host-inference-completion.test.ts`：最后检查阶段被取消，答案丢弃；时钟到点（100 ms 时限，检查拖到 300 ms），答案照样交回。
- `tests/security-invariants-plugin-model-materials.test.ts` W5-01-SHM-02：最后一道 `beforeEffect` 时改了视觉标记（这次调用不带图），答案照存；断开连接、停用提供方、撤权、撤许可、重启，都丢弃，零写入。
- `tests/action-call-log.test.ts`、`action-sync`、`action-query-result-current`、`action-call-id`：命令返回值不符合形状时照样交出，日志只记 schema 路径。
- `tests/plugin-model-service.test.ts` 和两个插件调模型安全测试：非 JSON 的答案照存；提供方报错或空答案仍然拒收。

## 不在本 PR（后续）

- kernel 动作的 `execution.timeout_ms` 到期后，迟到的提交仍会被丢（`actions.expired`），需要另外拆分。
- 置物架 `finalizeShelfRecipeResult` 仍会丢掉非 JSON 的结果和不像成果的结果，归 B 组。
- 宿主默认的 120 秒时钟保留，但只用于等答案。

## 对调用方的影响

- `PluginModelResult` 新增可选字段 `json_invalid`。
- `PrologueTextResult` 新增可选字段 `kept`。
- `CallOutcome` 和调用日志新增可选字段 `output_mismatch`。
- 删除两个错误码。
- 插件 Agent 的 `timeout_ms` 不再有 600 秒上限。

已并入 `batch/113-final`（`e73896a3ec`，按用户 12-06「合到唯一 113 final 分支」，没有单独开 PR），源分支是 `claude/k-113-6-paid-results`。
合并时这样解决：
- final 分支新加的不需要密钥的模型（`auth_mode: none`）：绑定里加上 `auth_mode`；把 `configured-models.ts` 里遗留的 `connection_revision` 改成 `connection_id`。
- final 分支新的文字上限（`max_output_tokens × 128`，不超过单个字符串的上限）：保留这个上限，超出时按 `kept: "truncated"` 保留已收到的文字。SLIM-20-L1s 的断言相应改成「保留」；只收到空片段时报 `agent.inference.empty`。
- 生图 20 MiB 的上限：final 分支已改成 Buffer 的物理上限，所以 A9 已覆盖。

本机在合并后的分支上跑过：全量构建通过；本线 16 个改动测试文件，加 `host-inference-completion`、`context-onboarding`、`model-first-setup-http`、`model-thinking`，全部通过；`boundary:check`、`health:check`、`secrets:check` 通过。
核心改动，需要随 #2703 跑完整测试。

