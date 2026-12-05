# B2 · 评审登记项与流程运行页「撤销」短方案（12-04）

> 状态（12-04 晚）：A 已开 PR #2606（含「提醒」统一用词，已并进 A）；B 方向审阅不挡，口径见文末「B 的定稿口径」，等 A 合入后开；服务端报错三语排 B 之后。

每项写三件事：终态在哪、删掉哪条旧路、用户看得见的变化。详细版的撤销方案见同目录 `b2-workflow-run-undo-plan-1204.md`，本文更正其中一处（第 B.1 条的路径读取）。

## A. 小修：一个 PR，不用等，直接开（同一时间只挂这一个）

| 项 | 终态位置 | 删掉的旧路 | 用户看得见的变化 |
| --- | --- | --- | --- |
| A1 插件调不到 reschedule/delete/recover 的断言 | `tests/schedule-reminder-recovery.test.ts`、`tests/schedule-operation-recovery.test.ts` 改断言 `actionReachesAudience(…, "plugin") === false` | 删 `plugin.grant_denied` 那几条弱断言（它们在授权之前就会被拒，证明不了受众） | 无 |
| A2 空转的 MCP 断言 | `tests/schedule-actions.test.ts`：先显式授权给 MCP 客户端，再断言仍看不到这几个动作 | 删原来没授权就断言「看不到」的那段 | 无 |
| A3 两条补测 | `tests/schedule-missed-runs.test.ts`：`skippedAt` 相同按原定时间、再按 id 排；恢复中的那条不计入名额、满额时挤掉最早跳过的 | — | 无 |
| A4 页面提示补测 | `tests/schedule-reminder-recovery.test.ts` 浏览器用例：「超过一年」提示，及中、日两种语言的提示 | — | 无 |
| A5 「不早于现在」措辞 | 三语词条 `schedule.error.reschedule-past` 等与 60 秒宽限对齐（如「请选一个比现在晚的时间」，服务端仍给 60 秒宽限） | 删「不早于现在」这几处旧词 | 过去时间的提示措辞变了，判定不变 |
| A6 收窄出口 | `plugins/native/schedule/src/index.ts` 把 `export * from "./reminders.js"` 等改成具名导出，只留包外真在用的 | 删 `makeRoomForReminder` 等内部函数的包外可见性 | 无 |
| A7 需要确认的已跳过提醒也给「删除」 | `src/browser/stage.ts` 详情底部：需确认时只显示「删除」（重新定时仍要先确认插件） | 无旧路，补一处空缺 | 这种提醒也能直接删掉 |

不放进这个 PR、各自排后面的：

- **Schedule 服务端写死的中文报错改按错误码三语**：`src` 里约 39 处 `throw`，改成 `ActionError(code, kind, details)`，由宿主出口统一转译 `common.error.*` / `schedule.error.*`；删掉服务端拼中文句子的旧路。用户看得见：英文、日文界面不再冒中文报错。量不小，单独一个 PR，排在 A 合入之后。
- **「其他插件的闹钟」与页头「提醒」**：术语表 `docs/system/GLOSSARY.md` 目前没有「提醒 / 闹钟」条目。【请方向审阅定】我的推荐是界面统一叫「提醒」（组名改「其他插件的提醒」），「闹钟」只留在说明技术原因的句子里（如「本地服务没开时提醒不会响」），并在术语表补一行。属文案取舍，定了再改，不进 A。
放进 A（同一个小 PR，来自 U 线输入框表里归 B2 的「顺手项」）：

| 项 | 终态位置 | 删掉的旧路 | 用户看得见的变化 |
| --- | --- | --- | --- |
| A8 瞬时输入框标成 `type="search"` | dataset 筛选框（`plugins/native/dataset/src/ui.ts:92`）；pages 查找、替换框（`src/editor-find.ts:74`、`:83`） | 无 | 切语言时这几个框里打过字也不再多问一次「会丢」；样式不变（`mw-input` 已统一外观，核对清除按钮不冒出系统叉） |

## B. 流程运行页「撤销」

### 终态

- **一份撤销计算，放在 contracts**：新文件 `packages/contracts/src/platform/action-undo.ts`，导出 `declaredUndo(view, output)` 和它用的点路径读取 `actionPathValue(value, "a.b")`（`ActionMetadata.undo.input` 与 `background_job.id` 规定的都是点路径）。
  - 更正：详细版说「复用 action-result.ts 的 `valueAt`」不对。`valueAt` 读的是 JSON Pointer（`/a/b`），撤销声明用的是点路径（`spark.id`），换过去会让 Jelly、灵光、Pages 的撤销全部算不出。终态是点路径读取跟着 `declaredUndo` 一起进 contracts。
- **撤销线索存在 Workflows 自己这一步上**：`runActionStep` 已经有 `reach.find(...)` 得到的 view 和 `result`，顺手算 `declaredUndo`，写进这一步的 `undo: { reference, input }`；撤销后写 `undone_at`。都在 Workflows 分区库已有的 `steps` JSON 里，不改表、零迁移。
- **执行撤销是 Workflows 自己的动作** `workflows.runs.undo-step@1`（`local_write`、`scheduling: "concurrent"`）：重读这一步 → `reach.check` → `reach.invoke` owner 的撤销命令 → `beforeEffect()` → 写 `undone_at`。判权照常走 UnifiedPermissionService，不另设审批，不建平台回执表。

### 删掉的旧路

- 删 `apps/local-host/src/action-undo.ts`；`assistant-outcomes.ts`、`contextual-create.ts` 改从 contracts 引入。
- 删 `apps/local-host/src/assistant/assistant-jobs.ts` 的 `pathValue`，`background_job` 读路径也改用 contracts 那一份。仓里读 Manifest 点路径从此只有一处实现。
- 不新增任何按插件名的分支：哪个动作有撤销只看它自己的 `undo` 声明。

### 用户看得见的变化

- 运行页某一步的结果区，在「打开」旁多一个次要按钮「撤销」，只在这一步的动作声明了撤销且输出里算得出时出现。
- 点了直接撤（不弹确认），按钮变成 quiet 的「已撤销」；撤不了（例如对象之后又被改过）在结果区下方显示 owner 给的原因（三语转译）。
- 这一步后面已经跑过的步骤不会跟着撤。【请定】我推荐在「已撤销」旁加一行 quiet 小字「后面的步骤不受影响」，只在后面确有已到达的步骤时出现。
- 定时、后台跑的流程也一样：只有本人在运行页点了才撤，从不自动撤。
- 左侧步骤链不加标记。

### 测试与范围

- contracts 单元：`declaredUndo` 与点路径读取（local-host 现有用例搬过来，断言不动）。
- Workflows：声明了 `undo` 的测试动作走一步后这一步带 `undo`；`undo-step` 后 owner 收到撤销输入、写 `undone_at`；再撤报已撤销；没声明的不带。
- 浏览器：运行页出现「撤销」→「已撤销」，中英 × 深浅四张图走 `shouldSaveReviewScreenshots()`。
- 动 contracts 算共享核心，跑定向测试与 `pnpm api:update`，全量交 CI。观测由 `action.call` 网关行覆盖。

## 顺序

A（一个 PR）→ 合入后 B（一个 PR，等方向审阅过）→ 服务端报错三语。formDraft 清单另写，等 B1 合入再铺。

## B 的定稿口径（统筹 12-04 定 + 方向审阅 `direction-review-b2-run-undo-1204.md`，取代上文 B 节中不一致处）

1. **记线索前先找撤销命令**：`runActionStep` 用同一个 `reach.find(undo 引用)`；找不到（受众够不着、主人没装）就不记 `undo`，界面无按钮。Workflows 不另判 `plugin` 字段或效应等级。
2. **执行时只重做 `reach.find` + `reach.check`**：内核要确认或拒绝就照走；对象在不在由主人的撤销命令判断，Workflows 不读对象；主人的错误照样转译后显示，失败提示用 `molisToast`。
3. **点路径读取进 contracts 叫 `actionDotPathValue`**；`assistant-jobs.ts:62` 读 `background_job.id` 同改用它，不留本地副本。点路径与 JSON Pointer（`action-result.ts` 的 `valueAt`）统一登记为 C 线后续（合同改动那一刀统一，B 不并）。
4. **不照搬助理 `spendUndos`、情境条 `installOf`**：主人已撤或写 `undone_at` 前被取消，页面仍留「撤销」，再点由主人拒绝；不加对账；点下后的进行中状态只在界面。
5. **词条**：先查 `common.control.undo` 等能否复用，能用不新开；行内次要按钮；不套 U-K。
6. **请定 ① 已定**：「已撤销」旁的 quiet 小字「后面的步骤不受影响」，只在后面确有已跑过的步骤时显示。
7. **开 PR 时**：C 线合审合同；中英 × 深浅四张图交统筹。

## 进度（B2，12-04 10:15）

- 按 12-04 新做法：撤销与服务端报错三语叠在 `claude/b2-run-undo`（工作树 b2-undo），两件做完开一个 PR。
- 撤销：代码、单元/集成用例、浏览器用例（中英×深浅四张图）、Workflows README 与 skills/continuity.md 已写；按钮按定稿用 `mw-btn--secondary`。等机器槽构建后跑定向测试与 api:update。
- 报错三语：Host 出口现在只认 `common.*` 的 text_key，插件自己的键不认（英日界面得到通用句）。已问统筹 A（出口认抛错插件自己前缀下的键，由拒变放）/ B（只在 Schedule 页面按 details.reason 映射）。Schedule 改动等 #2606 合入后 merge main 再做，避开同文件冲突。
