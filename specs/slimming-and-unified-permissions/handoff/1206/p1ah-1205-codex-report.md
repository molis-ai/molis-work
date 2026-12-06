# 第 113 批 P1 · agent-host 去人工时限

任务键 `p1ah`，写手 Codex，2026-12-05。工作树 `/Users/yijun/code/molis-work/.claude/worktrees/113-p1-agent-host-1205`，分支 `p1/113-p1-agent-host-1205`，基线 `origin/main@a06098e73f`。下文文件行号相对这个工作树，已删除文件采用基线行号。

**交付状态为部分完成。** agent-host 的审批、等人输入、动作执行和能力翻页已改，宿主自己的 36 份文本拒绝已删。已用真实 Prologue SDK 验证原审批两天后只执行一次、原问题 25 小时后仍可回答。助理发送入口的 30 槽和中英文基础提示词都在 `apps/local-host`，超出本工单列出的写入范围，尚未修改。构建、提交、推送和构建产物上的回归由统筹执行。

## 逐项改动

| 项目 | 行为与实现 |
| --- | --- |
| 插件审批 | `horizontal/agent-host/src/adapters/prologue-plugin-operations.ts:57`、同文件第 214 行。向 SDK 创建操作时不再传 10 分钟的 `approvalTtlMs`。原操作、提案、安装身份和一次性消费仍一一对应。 |
| 审批队列 | `horizontal/agent-host/src/reviews.ts:342`、第 432、592、617、669、723、736 行。排队、读状态、确认可处理、提交决定与消费都以原待审及执行方的当前状态为准。取消会撤回原等待。删除 `horizontal/agent-host/src/review-deadlines.ts:1` 整个调度器和原 `horizontal/agent-host/src/errors.ts:35` 的 `review_expired`。公开请求在 `horizontal/agent-host/src/review-presentation.ts:34` 返回 `expires_at: null`。 |
| 审批镜像、回退与恢复 | `horizontal/agent-host/src/adapters/prologue-approvals.ts:144`、第 166 行、`prologue-checkpoints.ts:178`、第 284 行、`prologue-review-documents.ts:164`、第 275、368、379 行、`prologue-node-kit.ts:155`、`prologue-session-index.ts:60`（后四个文件同目录）。去掉 Work 截止时间缓存和历史到期字段。执行方已关闭的原待批不能复活。若 SDK 来源确实声明了截止时间，镜像发布前会核实来源仍可处理。 |
| 等待输入 | `horizontal/agent-host/src/adapters/prologue-node-port.ts:94` 不再配置 24 小时 `inputWaitTtlMs`。`prologue-questions.ts:5` 和 `prologue-question-port.ts:30`、第 75、90 行核对原问题及等候者，包括停在问题上的可恢复会话。实际交回答案之前仍须通过 `beforeEffect` 和 SDK 写入时的权限检查。 |
| 动作执行时限 | `horizontal/agent-host/src/adapters/prologue-round-gateway.ts:53`、第 57 行。业务网关与逐动作工具均采用运行时的 `maxTimeoutMs`，动作声明的较短执行时限仍生效。`prologue-action-gateway.ts:243` 去掉“比时限提前五秒中止”的本地定时器。已派出写操作被停下后会保留原调用供核对回执，结果未明时不自动重发。SDK 在 `package/dist/tool/core/invoke-timers.js:42` 与 `package/dist/kernel/core/timer.js:16` 管理真执行计时，超长延时分段调度。 |
| 查找动作 | `horizontal/agent-host/src/adapters/prologue-action-gateway.ts:116`、第 131、389、462 行。沿用 `packages/contracts/src/platform/refresh.ts:59` 的 `cursor`、`page_size`、`next_cursor` 和末页 `null`。8 是默认每页条数，可请求更大页。每页重读可见目录，按可用性、匹配分及精确身份稳定排序。上一页末项被删除也能从其排序位置继续。原结果保留 `capabilities`、`shown` 和 `found`。 |
| 文本材料 | `horizontal/agent-host/src/adapters/prologue-frozen.ts:125` 去掉 36 份整轮拒绝，逐项核对内容和重复身份。`prologue-node-port.ts:93` 说明图文共用的运行时批量配置。`prologue-run.ts:795` 逐项挂载，实际数量判断归 SDK。 |
| 手册与 Skill | `docs/horizontal/agent-host.md:37`、第 43 行、`horizontal/agent-host/README.md:27`、第 112、115、134 行、`docs/platform/PROLOGUE-AI.md:227`、第 328、435、466、470、507、557、571、574、765 行。角色工具变化直接比较冻结的工具集。手册中的修改对象示例已移除带版本重试。`skills/molis-prologue-ai/SKILL.md:52` 至第 55 行按决定 74 用英文说明等待、翻页、执行时限和材料挂载。 |

## 30 槽的查证

只读核对的归档是 `vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz`。以下 `package/` 路径为归档成员。

1. `package/dist/resource/core/intake.js:3` 将 `maxItemsPerBatch` 的**默认值**设为 30。`package/dist/composition/core/config.js:100`、第 217 行把应用提供的资源配置覆盖到默认值上。
2. `package/dist/composition/core/start-agent-run.js:267` 至第 273 行把当前 `config.resource.intake.maxItemsPerBatch` 交给文本挂载器。`package/dist/agent/core/agent-materials.js:78` 至第 96 行在绑定数超过这个值时返回 `RESOURCE_LIMIT_EXCEEDED`，在限内逐份读取。`horizontal/agent-host/src/adapters/prologue-node-port.ts:95` 将 Work 当前值配置为 **50**。
3. agent-host 通过 `horizontal/agent-host/src/adapters/prologue-run.ts:472`、第 795 行走上述挂载入口。SDK 计算最终挂载的文本资源总数，可能包含第 149 行起加入的本轮上下文。50 不能直接换算成每次发送可选的附件数。
4. 用真实 SDK 存储逐项写入并读回，37 份、50 份正文及其顺序均一致。配置为 50 时，第 51 份触发 SDK 拒绝。恢复 SDK 默认配置时，第 31 份触发拒绝。Work 原先自行计算的 `30 - 角色数 - 1` 没有对应的 SDK 物理约束。

## 由拒变放

| 旧行为 | 现在及依据 |
| --- | --- |
| 插件操作等待 10 分钟后过期，不能批准 | 原 SDK 待批两天后可批准，再次提交同一决定被拒，执行次数为一。`tests/prologue-git.test.ts:161` |
| 不打开审批页也会被定时器判过期，连拒绝都要重新发起 | 两天后仍待审，用户可以拒绝，也可以取消另一项。等待期间没有执行。`tests/agent-review-lifecycle.test.ts:38`。终态释放用例同步去掉到期分支及其真实等待，保留拒绝、取消、成功和失败。`tests/fixtures/review-lifecycle-gc.mjs:39` |
| 列表或提交决定时按日期把原请求改成过期 | 原请求仍可见，批准前不能消费，用户批准后记录实际决定人。`tests/agent-host.test.ts:374` |
| 读取执行方期间跨过截止时间，队列丢弃已经发起的决定 | 期间跨过两天，原执行方及授权仍有效时，决定按实际提交时间落账，仅可消费一次。`tests/agent-review-decisions.test.ts:96` |
| 撤权后再过 10 分钟，连拒绝原提案也不允许 | 仍拦批准，允许用户拒绝，业务副作用为零。`tests/git-operation-review.test.ts:45`。SDK 已关闭的原请求仍禁止交付，Work 显示为已撤回。`tests/prologue-approval-bridge.test.ts:312` |
| 输入等待满 24 小时后，原问题不能再回答 | 同一问题在 25 小时后仍能收到原答案。覆盖真实工具与 Work 的回答端口，问卷场景见 `tests/agent-question-types.test.ts:89`。SDK 的无期限默认和开问题写法见 `package/dist/composition/core/config.js:63`、`package/dist/agent/core/system-tools-agent.js:240`。 |
| 慢动作最多登记 60 秒，网关写动作可能还会提前五秒中止 | 实测网关登记 180 秒，逐动作工具遵从自己的 120 秒。另一个已派出调用在模拟 61 秒时仍等待，收到运行时取消后才报告结果未知。`tests/assistant-business-gateway.test.ts:1299`、第 1314 行 |
| 第 9 位及之后的同名提供方无法从查找结果到达 | 原查询可翻到末页并调用第 11 位提供方，亦可选大页。测试以执行到的 `provider_id` 核对目标。`tests/assistant-business-gateway.test.ts:1420` |
| agent-host 收到第 37 份文本就拒绝整轮 | 37 份可进入 SDK，正文和顺序保留。模型入口与重开后的固定来源回归见 `tests/prologue-materials.test.ts:32`。助理发送入口自身的 30 槽尚未移除。 |

## 验证和统筹复跑

本机使用 Node 24.15.0 和锁定的离线依赖。此检出没有已构建的工作区包。TypeScript 将包名解析到同一检出的公开源码，`tsc --noEmit` 检查 agent-host 及三个新网关用例通过。执行测试时同样以源码解析工作区模块，Prologue 采用仓内的实际 SDK。没有启动应用宿主或绑定端口。

| 本机执行 | 结果 |
| --- | --- |
| `agent-host`、`agent-pending-questions`、`agent-review-provenance`、`prologue-approval-attachment` 四个 owner 测试文件 | 52 通过 |
| `agent-review-lifecycle`、`agent-review-decisions`、`git-operation-review`、`prologue-approval-bridge` 四个 owner 测试文件 | 42 通过，1 个 S-50 用例在子进程加载阶段失败，详情见下 |
| `tests/prologue-git.test.ts:161`、`tests/security-invariants-surface-round.test.ts:342` 中异步读审批材料、引用、权限时原请求失效的六种情形 | 1 个真实 SDK 审批用例和 6 个原安全用例全部通过 |
| `tests/assistant-business-gateway.test.ts:1299`、第 1314、1420 行 | 为避开该文件顶层的应用依赖，在临时目录原样运行三个用例及其动作定义，调用实际生产网关。3 个通过。整文件待构建后复跑。 |
| 独立 SDK 实操 | Work 公开的 SDK 工具执行器真正打开 `ask-user`，推进 SDK 时钟 25 小时后由 Work `answerPending` 成功交回原答案。文本挂载在 37、50、51 份及 SDK 默认 31 份的结果见上。 |

**S-50 待构建复跑。** `tests/agent-review-lifecycle.test.ts:123` 的子进程导入 `plugins/native/coding/src/prompts.ts:1` 后找不到 `native-markdown.js`。`packages/plugin-sdk/tooling/build-native-markdown.mjs:18` 在构建时生成该文件。该子进程未到达安全断言，结果仍待验证。原用例与隔离名单均未修改。

统筹在 `pnpm build` 后按仓库入口 `node scripts/run-tests.mjs` 跑以下文件，每行是一个文件。含 HTTP 模型、重启、真实执行方和整文件网关集成的用例由这次回归覆盖。

```text
tests/agent-host.test.ts
tests/agent-review-lifecycle.test.ts
tests/agent-review-decisions.test.ts
tests/agent-review-provenance.test.ts
tests/git-operation-review.test.ts
tests/prologue-git.test.ts
tests/prologue-approval-bridge.test.ts
tests/prologue-approval-attachment.test.ts
tests/prologue-checkpoints.test.ts
tests/security-invariants-surface-round.test.ts
tests/agent-pending-questions.test.ts
tests/agent-question-types.test.ts
tests/agent-action-tools-prologue.test.ts
tests/assistant-business-gateway.test.ts
tests/prologue-materials.test.ts
```

## 范围外待统筹

- **助理基础提示词。** `apps/local-host/prompts/assistant-base.md:19` 与 `apps/local-host/prompts/assistant-base.en.md:19` 仍要求传并发版本并在冲突后重试。`apps/local-host/src/assistant/assistant-agent.ts:19` 加载该提示词。两处替换文字分别为“修改已有对象前先读当前内容。”和 “Read the current contents of an existing object before editing it.” 修改后复跑 `tests/prompt-registration.test.ts`。
- **助理 30 槽。** `apps/local-host/src/assistant/assistant-round-materials.ts:56` 的 `roundRoom` 被第 62 行发送前检查和第 325 行装配共用。`apps/local-host/src/assistant/assistant-service.ts:289` 调用发送前检查。需同时去掉两处总数拒绝、第 331、332 行的截断及第 335 行起只为截断服务的状态回退。依现有顺序拼接全部目录、情况、动态材料和角色，并按实际材料发放方法句柄。单份签名角色的完整性检查单独在第 72 行，不应随总数检查消失。完成后，`tests/assistant-methods.test.ts:283`、第 439、566 行的固定 30 条及整轮拒绝断言应改为核对实际发送的用户材料、撤销信息和句柄，再跑整文件。
- **三语词条与公开类型。** `workbench.brought-text.round-too-full` 目前仍有上述两处调用。最后一个调用移除后可同时删 `apps/workbench/resources/locales/zh.json:9473`、`en.json:10263`、`ja.json:9303`。另有 `packages/contracts/src/services/agent-host.ts:216` 的公开 `agent.review_expired` 和 `agent-host-reviews.ts:149` 的 `expired` 状态仍在范围外。`apps/workbench/src/agent-review-surface.ts:198` 仍引用 `workbench.agent-review.expired`。需由合同和界面 owner 联动处理后再删对应三语状态标签。现行请求合同第 171 行要求 `expires_at`，本补丁统一返回 `null`。
- 已就两份提示词和两个助理实现文件申请扩大范围。交付时仍按工单指定的目录写入，未动这些文件、`vendor/`、门禁、CI 或 Git 记录。
