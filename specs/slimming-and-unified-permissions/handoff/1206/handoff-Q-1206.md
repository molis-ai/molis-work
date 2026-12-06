# Q 线交接（12-06）

已推的三个分支都只推到自己的分支，没有并进 `batch/113-final`。

## 1. #2641 并入公共分支（解完冲突，未编译）
- 分支 `claude/q-113-2641-into-batch` @ `9cf585c9d4`：`origin/batch/113-final`（62606d9f0a）merge `origin/s/113-l1-paging-1205`（db6fd9ab25），51 个冲突文件已解并提交。
- **没跑**：`pnpm build`（启动后按统筹要求停了）、类型检查和任何测试。接手后先 build，按报错修，再逐个跑相关测试。
- 解法依据见同目录 `q-2641-batch-merge-brief-1206.md`。
  - 两边都分页的同一列表，只留 SDK `pageCursor` 一种游标。
  - 保留 B 线的刷新与失效、结构化错误、删上限、去版本号。
  - 删掉总览常量 `OVERVIEW_ROW_LIMIT`、`OVERVIEW_TEXT_LIMITS`、`OVERVIEW_EVENT_WINDOW_DAYS`；Jelly 改在 manifest 里自己声明 `event_window_days: 90`。
  - 记忆不按长度、也不按形状拒存（#2641 加决定 61）。
- **待拍板**：
  - B 线原先把总览 500 行上限改成插件自己的上限：Coding 的 `BACKGROUND_TASK_SUMMARY_LIMIT`、Jelly 的 `JELLY_EVENT_SUMMARY_LIMIT`。合并时按 #2641 删了，两边对应的 500 行淘汰测试换成了「501 行全保留」。如果插件自己的上限是有意保留的，要改回来。
  - Pages 的 `actions.ts` 自动合并后坏了，已改成 `subjectContextPage(x, input, caller)`。
- **只在 B 线分页、仍用插件自带游标（不是 pageCursor）的列表**，算后续工作：
  - Feed、Inbox、Form、PPT、Pages 的 `pagination.ts`；
  - Jelly：calendar、note.days、note.list；
  - Lingguang：`lingguang.list`；
  - Goals：`goals.list`、`inputs`；
  - Todo：items、organize、reminders、history；
  - Work Brief：list、versions；
  - Coding：`sessions.list`（没加密的 JSON，带 `project_id`）。
- **合并方带进来的硬编码数字（不是这次解冲突加的）**：Inbox 与 Feed 总览里的 `.slice(0, 5)`、Pages presentation 里的 `maxItems: 50`。

## 2. #2641 自己的分支
- `s/113-l1-paging-1205` @ `db6fd9ab25`：完整测试 run 47644978483 的红灯已修。
  - 搜索翻页位置失效的提示：属回归，已改回。
  - `assistant-work-continuity`、`sandbox-presentation`、`surface-home` 夹具：属预期变化，测试已按新合同改，断言没放宽。
  - 分类写在 PR 正文里。这 5 个测试本机都过了。

## 3. #2695 技能预算（含安全评审必修项）
- `claude/q-113-skill-budget` @ `3cf84e7993`，PR 正文已更新。
  - 有轮次号、没有 `auto_chars` 的轮次，自选的自动技能一律拒为 over_limit（失败即关闭）。
  - 子代理每一轮按它所用模型（父轮的模型）的窗口另算一份预算，在 `bindBusinessSubagent` 写入。首次派出和接续都写；`subagentGateway` 保留 `budgetSkills`。
  - 严格按相关度截断：第一个放不下就停，它和这一轮之后新选的都截掉。
  - 预算按展开占位符之后的正文计。
  - 新增 4 条断言已写进 S-skill-catalog。
- **已过**（build 后跑）：`security-invariants-skill-selection`、`prologue-subagent-conversation`、`coding-auto-skills`、`agent-host-skill-reads`。
- **修了测试但没重跑完**（停在排队）：
  - `security-invariants-doc`：S-skill-catalog 里子代理测试的引用挪到了文件末尾。
  - `assistant-methods`：B1 用例先 `budgetSkills`，另加一条「没有预算时得到 over_limit」。
- **后来跑完**（还是同一次 build）：`skill-catalog-runtime`、`characters-agent-host`、`system-skill-packs` 都过了。`security-invariants-skill-catalog` 的 SKC-06/09 超时（90 秒，当时本机很忙，被取消），没有断言失败，要重跑确认；修复前它是过的。**没跑**：`pnpm health:check`。
- 还没并进 `batch/113-final`。
