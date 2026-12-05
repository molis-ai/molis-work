# R1 集成：各分支待修清单（评审结论汇总，主会话维护）

**2026-11-29 统筹通知：改门禁/CI 是用户保留决定，gates PR 单独开、不得被其他 PR 依赖。**
叠放顺序（每个 PR 以前一个为底，底是现 main，每层都要在现有门禁含旧行数锁下全绿）：
（独立）gates `worktree-agent-a7ee7fd9acd3cd821`，等用户确认 CI 改动
1 deadfiles #152 → 2 regex #153 → 3 ack `worktree-agent-aeeb48f4664378796` → 4 perm-ttl `worktree-agent-a91aa1eaaf1b65ed6` → 5 bugs `worktree-agent-a4657a7f1e2074fcd` → 6 net `worktree-agent-ad8d89a3ed8046f14` → 7 rules `worktree-agent-add5947dcaac3c30b` → 8 breaker `worktree-agent-acf644f09b18cde9a`；gates 独立 #151

## deadfiles（评审：无阻断）
- 文案残留：`orchestration/core/external-checks.ts:35`（`CheckerDescriptor.params` 注释改为「子集外关键字被忽略，由 checker 自己的 checkParams 把关」）、`tool/core/system.ts:1789`「（已核过是能用的 schema）」、`packages/sdk/src/README.md:27` orchestration 行（隔离评审、第 21 段）、`agent/README.md:19`「Session 执行后端」、`memory/README.md:134`「第三方 loop/Harness」、`docs/product/requirements/scenarios/headless.md:9,23`、`programs/reference-matrix.md:176`「可换执行后端」行、`engines/agent/modes.md:22`、`modules/skill/install.md:40`（`plugin/catalog`）、`engines/orchestration/subagent.md:42,68-70`（工人租约、插入动作、协作策略）。
- `docs/slices/slimming-batch-113.md` 第 88/361/363/474 行附近提到从 createRuntime 解绑 goals/heartbeats 的地方加一句：2026-11-29 用户裁决保留，记给后续「个人助理优化」批次。

## regex
- `packages/sdk/test/context-memory-projection.test.ts:87-96` 仍断言 `‹system›` 全角改写（C-03 已删）→ 改为断言原样 `<system>` 且仍包在不可信数据块里。
- （`migration-guards.test.ts` 那条失败由 gates 删该文件解决。）

## ack（评审）
- **A-04 宽容装配（必须，否则 Work 换包即崩）**：`agent/core/start-input.ts:560-566` 对未知 `toolNames` 报 `AGENT_START_INVALID` → 改为求交过滤未装配/未知工具名并发一条开发诊断（不报错）；`character/core/profile.ts:238-245` 角色 `tools` 里**不存在**的名字同样过滤（真实存在但超出会话上限的仍按现有规则，不在本刀改）。补测试：带 `"acknowledge-inputs"` 的 toolNames / 角色照常开跑。
- `session/core/export.ts:248-268`：`validateExport` 过滤掉退役事件后要把 `kept` 写回 run 再返回，避免导入后同进程 `replay()`/`exportPackage()` 吐出已退役事件类型。补测试。
- `tool/core/system.ts:795-800,904-908,944-948,369,1592`：`forInputs`/`inputs`/`about` 描述改为「由 App 提供的输入编号」，不再暗示模型自己能看到。
- 过时注释：`effect-policy/core/pending-state.ts:72,78`、`orchestration/core/taskboard-contract.ts:137`。

## breaker
- 与 ack 一样做旧账宽容读：`circuit-tripped` 事件并入 ack 新增的 `isRetiredEvent`（读时丢弃）；已存 run 状态 `"circuit-tripped"` 读时按 `"failed"` 处理（不计入未结束、可回放/导出）。补测试。
- 评审确认（高）：旧 run 记录 `metadata.state = "circuit-tripped"` 会让 `readLedger` 返回 undefined → `replay` 抛 `RUN_NOT_REPLAYABLE` → 整个会话无法续聊、导出失败、`listOpenWork`/recovery 永远挂一条关不掉的「未结束」、子代理行每次启动 `reconcile-required`、旧导出包导入被拒、搜索静默跳过。修法：读侧把持久化状态 `"circuit-tripped"` 视为终态 `failed`（`records.ts` / `run-journal.ts isUnfinishedRun` / `recovery.ts` / `subagent-recovery` / `attempt-recovery` 走同一处判定），`circuit-tripped` 事件按退役事件读时丢弃（或转 `failed` 终态事件，以能回放为准）；导入包同理。补一份手写旧账回归测试（会话可续聊、可导出、recovery 不列出、旧导出包可导入）。
- 文案：`kernel/effect-policy/pending.md:49`「熔断」、`requirement-order.md:316`「熔断优先于它」、`kernel/model/usage.md:5,21`、`kernel/context/budget.md:5,52`「Agent 轮次熔断」改成轮次/预算上限的说法。

## perm-ttl
- （等评审结果）

## rules
- 写手在补：记住的批准只覆盖同等或更宽 escalation/grants 的请求。

## bugs / net / gates
- （等评审结果）

## PR 描述必写（统筹 2026-11-29 补充边界）
- 拆掉任何让运行停下的条件时，写清剩下哪些条件仍会让它停。breaker PR：`maxTurns`（每轮循环，`loop.ts:116`）、墙钟期限（默认 15 分钟，`agent-run-drive.ts`）、token / 费用 / `maxToolCalls` 预算、目标停滞上限 `giveUp`、护栏、取消与转向；不消耗轮次的路径各自有上限（重采样 2、溢出压缩 2、工具名修复 1、续写 8 且仅工具轮重置）。
- perm-ttl PR：审批不再自动过期，但运行结束 / 取消 / 显式拒绝仍关闭待批；App 给的有限 TTL 照样计时。
- 运行失控、烧钱、路径越界三类判断一律保留。
