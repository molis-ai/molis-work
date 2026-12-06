# C 线交接（2026-12-06）

C 线停止，剩下的活交给 P 线。没有往 `batch/113-final` 并任何东西。下面三个分支都是**只 merge、不 rebase**。

## 分支与最新提交

| 分支 | 最新提交 | 内容 | 状态 |
| --- | --- | --- | --- |
| `c/113-internal-action-service`（PR #2696） | `b268ff3aad` | 6 条 `/api/internal/*` 收成唯一 `/api/internal/action-service`；本次补上安全评审要的修复（见下） | 修复已提交；相关测试只跑了一部分 |
| `c/113-direct-person-entry-docs`（PR #2698） | `a3a6ce829b` | 调用主体 ①：保留 `direct_person_entry`，写清它和 principal/`isDirectHuman` 的区别；文档里的 `IRREVERSIBLE_ID` 清掉 | 已推，完成 |
| `c/113-remove-actor-kind`（没开 PR） | `7b84add7d6` | 调用主体 ②：删 `ActionCallContext.actor_kind`（WIP） | 源码改完、`pnpm build` 通过；测试没清完 |

推送需要用户在本会话里逐次同意（自动模式的分类器拦过两次 `git push`）。如果这两个提交还没推上去，就是还在等用户同意。

## #2696 的修复（`b268ff3aad`）

- 操作放进请求头 `x-molis-work-operation`。`postToResidentHost` 看到请求体有 `operation` 就自动带上这个头，所以客户端不用改。
- 缺少或未知操作，在读请求体之前就回 400。`account.connect` 只在安装根上应答，Home 一律 400。
- 每个操作按自己原来的上限边收边量请求体，超过当场 413（共用 `readLocalWebBody`）：
  - 动作目录和管理 16 MiB；
  - 装插件 24 MiB；
  - 快照与 `context.*` 64 KiB；
  - 账号连接不读请求体。
- 请求体的 `operation` 必须和请求头一致，否则 400（跨操作拒绝）。
- 有两项检查回到了读请求体之前：
  - 快照的页面会话头和 `sec-fetch-site` 检查：`serveHomeSnapshot` 改成接收一个读请求体的函数，检查过了才调用它；Host 和安装根两处都这样。
  - 安装根上 `account.connect` 的检查顺序回到 main 原样：先查原生凭据，再过根令牌门。
- 新增用例 `tests/security-invariants-gateway.test.ts`「S-07 the gateway knows the operation from its header before it reads the body」，覆盖：
  - 缺少或未知操作，请求体还在发送时就回 400；
  - `context.*` 和快照超过 64 KiB，请求体没发完就回 413；同样大小发给动作目录不算超限；
  - 快照在读请求体之前就拒页面会话头；
  - 7 种跨操作组合都回 400，什么也没写。
- 同步了文档：S-07、CALL-CHAINS、LOCAL-HOST、local-host README。PR 正文草稿在 `/private/tmp/claude-501/s/734417406801/scratchpad/gw-pr-body-final.md`，已按新形状改好。
- 测试里直接发请求的地方都补了这个请求头。另外 `security-invariants-local-entry` 里那个在途请求改带 `discover` 头：不带的话 Host 不读请求体就直接 400，测不到在途。

### 测试进度（一次跑一个文件）

- 已过：
  - `security-invariants-gateway`（7/7）
  - `action-gateway`（15/15）
  - `security-invariants-home-context-lifecycle`（5/5）
- 失败 1 个：`security-invariants-home-context` 的「S-07 RAC-105-A-09」，在 `homeContextStdio` 拉起 stdio MCP 时 `MCP error -32001: Request timed out`（101 秒，当时机器 4/4 槽全满）。同一用例在修复前是过的。需要在空闲时单独重跑，确认是负载问题还是 stdio 启动真的坏了。
- **没跑：**
  - security-invariants-home-snapshot-lifecycle
  - security-invariants-plugin-install-cli
  - security-invariants-management
  - resident-management-actions
  - goals-absent-project
  - project-deletion-service
  - platform-action-errors
  - security-invariants-local-entry
  - space-surface-account-race
  - security-invariants-home-backup
  - account-process-connection
  - 以及第一轮跑过的第二批：mcp-context-actions、mcp-protocol、mcp、security-invariants-mcp-autostart、runtime-integration(-ownership)、project-deletion-processes、space-ownership、personal-http、cross-device-gateway、security-invariants-home-snapshot-entries 等
- health:check、boundary:check、secrets:check：修复后没重跑（修复前都过）。

## 还没做的

### ② actor_kind（`c/113-remove-actor-kind@7b84add7d6`）

已经定下的口径（统筹裁定 A）：

- 读 `actor_kind` 的地方逐处改读 `principal`，只许等价或更严：
  - 要求本人的，改成 `principal.kind === "human"`；
  - 原来判 Runtime 的，改成 `principal.kind !== "human"`；
  - 助理的，改成 `principal.kind === "assistant"`；
  - 插件自己后台的，改成 `principal.kind === "plugin"`；
  - 结算比对改成 `isDeepStrictEqual(context.principal, origin.execution.principal)`。
- **唯一会放宽的一处：助理委派的 workAccess。** 按裁定 A 改成 `isDirectHuman(caller) && caller.user_action !== undefined`（`assistant-delegation-actions.ts`）；`assistant-work-permission-http.ts` 补发 `user_action`（`entryUserAction("web", …)`）。**还欠一条拒绝用例**：本人的页面经通用动作通道调这些委派动作，仍然被拒。
- 工作记录的 `actor.actor_kind` 改成 `actor.principal_kind`，列名同改。
- Goals 自己业务里的 `actor_kind`（事件和意图上的 `"user"|"runtime"`）保留，它在 `action-contract.ts` 里由 principal 推出来。
- 输入的身份字段黑名单里保留 `actor_kind`（`management-reference.ts:8`、`apps/mcp/src/runtime-context-tools.ts:26`），这是故意的。
- CONTRACT-CHANGES 已追加「第 113 批 C 线调用主体 ②（2026-12-06）」。设计稿第 9 行要等 #2698 合入后再改（两边冲突）。

剩下的：

- 测试清理做了一部分：79 个测试文件已改，同一行带 `audience`/`principal`/`permissions` 的调用上下文已经清零。跨多行的调用上下文、`actor_kind: "runtime"` 改成非本人 principal 的写法、工作记录断言改 `principal_kind`，都还要逐个核对。子代理中途被叫停，改动的正确性**没有核验**，`typecheck:tests` 也没确认通过。
- 补上面那条拒绝用例。
- 逐个跑受影响的测试：person-settings、observation、memory-class、management-door-identity、evaluation、goals、助理委派、trusted decision、search overview 等。
- PR 正文要逐条列出每处映射，并写明哪些等价、哪些更严。

### ③ read_only_effects → EffectClass

还没动。约 17 个文件，和 #2627 重叠：contracts `actions.ts`，plugin-runtime `action-scope.ts`/`callback-context.ts`，shelf `actions.ts`，feed `plugin.ts`，`plugin-action-query.ts`、`plugin-actions-client.ts`、`plugin-scene-service.ts`、`permissions.ts`，`action-architecture/spec.md`。#2627 改的文件列表在 `/private/tmp/claude-501/s/734417406801/scratchpad/pr2627-files.txt`。

### A-63 删掉 contracts 里的 Fibonacci 故事点校验

还没动。现状：

- 校验函数在 `packages/contracts/src/services/agent-host-start.ts:186-192`，`FIBONACCI_STORY_POINTS` 和 `isValidFibonacciStoryPoints` 都在这里，并经 `services/agent-host.ts:36` 导出。
- agent-host 里用到它的地方：
  - `execution-plan.ts:1-18`（并经 index 导出）；
  - `adapters/prologue-plan-steps.ts`（第 310、327、337、609、626 行）；
  - `adapters/prologue-plan-progress.ts`（加权进度）。
- 合同的注释在 `agent-host-session.ts:186,219`。
- CONTRACT-CHANGES 第 250 行写着它是「唯一校验」。
- Coding 插件也在用：`plugins/native/coding/src/plan-content.ts`、`browser/plan-progress.ts`、`browser/plans.ts`、`locales`、`prompts/coding-planner.*.md`。

建议做法：

- 平台只留数值形状（有限正数，加权进度的数学需要它）。
- 「必须是斐波那契数」挪进 Coding 插件自己的代码；插件文案、提示词不动。
- 同批改 CONTRACT-CHANGES，提交说明写明依据：决定 70，平台不校验业务取值。

### BLIND-28：五个单一消费者的包并进它们唯一的消费者

还没动：automation-recommender、kit、person-settings、context-ledger、attention-resumption。

- 先逐个核实是不是真的只有一个消费者，不是就告诉统筹。
- 然后跑 `node scripts/package-owners.mjs --write`，改 `scripts/workspace-packages.mjs`、PACKAGE-BOUNDARIES、SSOT-MATRIX。
