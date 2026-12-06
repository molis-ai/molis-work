# B-1「BP」逐插件对账 · 2026-12-06（只读）

- 基线：`origin/main` = `ea48f96147`（#2661 之后）。行号均为该提交上的行号。
- 来源：波 0 清单（#1743）中标 `BP·<类别>` 的行 + 总规范 §5.4 B-1 摘要；另按同类做了一遍逐插件扫查（标「新发现」）。
- 在途：25 个开着的 PR 全部取了完整文件列表并拉到本地比对改动行。「在途覆盖」只写**改到这项代码本身**的 PR；只改了同一文件别的行（多为接刷新/分页）的写在「文件重叠」，排期时要注意先后。
- 已合入、与本表有关的：#2520（G5）、#2521（G4）、#2531（Feed/Risk/Inbox）、#2533（G6 单机版本检查）、#2594/#2606（Schedule 甲方案）、#2625（Workflows 撤销一步）。
- 状态：**仍在** / **部分**（清了一半）/ **已清** / **保留**（真实删除前的确认，属 C-08，不改）/ **误列**（波 0 归错类）/ **新发现**。判断不确定的标「（待定）」。

---

## 1. 逐插件表

### coding

| BP 编号 | 现状（origin/main） | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·误杀正则（Markdown `=======` 判冲突） | `src/browser/writer-integration.ts:63` `MARKER = /^(<{7}\|={7}\|>{7}\|\|{7})( \|$)/m`，`:138` 只要有一行命中就 `blocked` | 仍在 | 只在出现成对 `<<<<<<<`…`=======`…`>>>>>>>` 块时才算冲突（`:66` 的 `HUNKS` 已有现成写法） | 无 |
| BP·付费毁果（计划回答） | `src/plan-content.ts:98` 有多个 JSON 块就拒；`:105` 不是 JSON 就拒；`:52` 点数不是斐波那契数就拒；`:36` 步骤数必须 1–20、`:67` 不超 12,000 字 | 部分（回答还留在对话里，但不能采用成计划） | 多个块时取最后一个或让本人选；点数不合规时保留原值并标注、不整份拒（步数/字数上限归去上限那条线）。斐波那契数的校验函数在 contracts，见 §4 | 无 |
| BP·付费毁果（`agent.answer_invalid`） | `src/routes-sessions.ts:421` 校验的是本人回答代理提问的答案，由运行时判定，不是模型结果 | 误列 | — | — |
| BP·多余确认（归档会话） | `src/browser/main/click-round.ts:87`、`src/browser/main/directory-mount.ts:64` 弹 `coding.session.archive-confirm`；归档可恢复（同文件 `codingRestore`） | 仍在 | 去掉确认，改成「已归档 · 撤销」提示 | 无（#2664 改了这两个文件的刷新行） |
| BP·多余确认（`draft.ts:73,91,131`） | 这里的 `confirm(id)` 是草稿模块的内部函数，不是对话框 | 误列 | — | — |

### cognia

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·极端状态锁（导入资料永久只读） | `src/store.ts:141` `updateMaterial` 只允许 `manual`/`knowledge` 来源，导入的报「导入资料请在来源中修改后重新导入」 | 仍在 | 允许编辑导入资料（改后标「本机已改」；再导入时怎么处理要定一句，见 §5） | 无（#2658 改了 store.ts 别的行） |
| BP·付费毁果（缺标题/引用即不存草稿） | `src/ai.ts:41` 不是 `# 标题` 开头就丢；`:44` 没有 `[S n]` 引用或引用了不存在的编号就丢 | 仍在 | 没标题就用提问当标题；没引用也照存草稿并标「未引用资料」 | 无 |
| BP·多余确认 | `src/browser/actions.ts:20,28,43,58`，对应 `store.ts:149/156/56/62` 的真实删除 | 保留 | — | — |

### dataset

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·付费毁果（AI 列名） | `src/actions.ts:104-111` 取回答第一行，表格中途被改也照加 | 已清（#2520） | — | — |
| 新发现（待定）：上次固定版本没存完就拒删/拒移 | `src/store.ts:186,235` `publication_pending`；同样写法见 form `store.ts:267,277`、ppt `store.ts:118,168`、pages `store.ts:258` | 新发现（待定） | 这是跨库两步提交的恢复态，触发很少；改成「删除时一并放弃这次未完成的固定」还是保留，需要定 | 无 |

### diff

无。

### feed

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·付费毁果 | `src/information-plan.ts:92-140` 回答不丢，只是不给「直接执行」；`src/scenes.ts:61` 判断期间条目被改也照存 | 已清 | — | — |
| BP·多余确认（删来源） | `src/browser/sources.ts:296-299` 只在「连本地历史一起删」时确认一次，保留历史的删除直接执行 | 已清 | — | — |
| 新发现（低）：错过的拉取 7 天后不能再决定 | `src/missed-pulls.ts:52` 过了 7 天点「现在拉」返回 `gone`；`src/store/sources.ts:110` 37 天后删记录 | 新发现（低） | 和 Schedule 甲方案对齐（留在列表标「已跳过」），或认定拉取可手动补、保持现状；7 天常量在 contracts | 无（#2670/#2641 改了这两个文件，只重排写法/分页） |

（「5 条以上资料全丢」归上限类，已清，见 §3。）

### form

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| 新发现：AI 拟题一题不合规整批丢 | `src/drafting.ts:45-53` 任一题缺标题/类型、选择题少于 2 个选项就整批拒；`:133` 本人答完追问后模型仍追问就拒；`:139` 状态不是 `done` 就拒 | 新发现 | 能用的题收下，不合规的题按文本题或「待补」保留；第二次追问照常显示 | 无 |
| publication_pending 拒删/拒移 | 见 dataset | 新发现（待定） | 同上 | 无 |

### git

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·误杀正则（`=======`） | `src/browser/conflicts.ts:13-18` 单独一行 `=======` 就算标记；`:52` 有标记就不许「标为已解决」，`:164` 同样挡住 | 仍在 | 残留检测只认完整冲突块（`blocksOf` 已能解析）；和 coding 同一处改法 | 无 |

### goals

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·必填原因（移入/恢复回收站） | `src/module/lifecycle-archive.ts:89` `trash_reason_required`；页面 `src/browser/dialogs.ts:163-165` 不写理由不能提交 | 仍在 | 理由改选填（服务端与页面一起改），删错误码与三语词条 | 无 |
| BP·必填原因（建立/解除关系） | `src/module/goal-commands.ts:117,181`；`src/contract/goal-tree-action-schemas.ts:19` `required: ["relation_id","reason"]`；页面 `src/browser/relation.ts:172` | 仍在 | 同上 | 无 |
| BP·必填原因（提案逐项决定） | `src/goal-tree-decision-inputs.ts:85`、`src/goal-tree-decision-plan.ts:66` `decision_reason_required`；页面 `src/browser/proposal.ts:63` | 部分 | 只去掉「必填理由」；`whole_confirmation_*` 与可信入口核对属于「本人决定核对精确版本」，按 AGENTS 保留 | 无 |
| BP·极端状态锁（8 重门禁拒手动完成） | `src/module/event-state-completion.ts:25-110` 有 9 类未满足就只记「完成报告但未生效」（`event-state-effects.ts:370-372`）；收尾/继续/处理 Concern 必填理由 `event-state-effects.ts:327,420`、`event-state-concerns.ts:106`；收尾必带两个版本号 `event-state-effects.ts:312,317`、`event-state-agreement.ts:46,51` | 仍在 | 本人从可信入口点「完成」即生效，未满足项改成提示；理由选填；版本号可省（后写为准）。哪些仍要拦需拍板，见 §5 | 无 |
| BP·静默删数据（丢 <4 字步骤） | `src/fragment-offers.ts:33` `.filter(part => part.length >= 4)` | 仍在 | 去掉长度过滤，只滤空串（`MAX_STEPS`、`clip 80` 归去上限） | 无 |
| BP·误杀正则（`\bon[a-z]+\s*=`） | `src/module/event-facts-validation.ts:14` `EXECUTABLE_CONFIG`，`:70` 命中即拒存 | 仍在 | 收窄到 HTML 标签内的属性写法（`<[^>]*\son[a-z]+\s*=`）；`<script`/`javascript:` 等保留（C-05 相邻，未登记在 SECURITY-INVARIANTS，只有 `tests/goal-events.test.ts:312`） | 无 |
| BP·人为阻滞（220ms） | `src/browser/page-hooks.ts:139`、`src/browser/momentum.ts:118`：单击等 220ms 看是不是双击 | 仍在 | 单击立即打开，双击再加开分框 | 无（#2654 改了这两个文件的刷新行） |
| 新发现：只有已完成的 Goal 能归档 | `src/module/lifecycle-archive.ts:41` `not_satisfied`；和上面的完成门禁叠在一起，没完成的只能进回收站（还要写理由） | 新发现 | 任意状态都可归档 | 无 |
| 新发现（待定）：AI 提案每条必须带理由与来源 | `src/governance/provenance.ts:19-22` 缺一条就整份提案拒收 | 新发现（待定） | 这是给代理的入参校验，会带回改法让代理重试，不是静默丢；可改成缺理由照收、标「未说明」 | 无 |

### images

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| A-60 / BP·付费毁果（连接改变即丢结果） | 发出前改服务就停发，已清（#2520）；发出后 `src/service-job.ts:38` 连接 revision 一变仍「本次结果未保存」 | 部分 | 发出后只在账号断开/停用（C-09）时不存 | **#2654**（改成只认授权断开，revision 只在发出前比） |
| BP·多余确认 | `src/browser/commands.ts:21,36`，对应 `store.ts:66` 真实删除 | 保留 | — | — |
| 新发现：「留存」后按钮人为冷却 1.2 秒 | `src/browser/result.ts:61` 请求结束后再等 1200ms 才可再点 | 新发现 | 请求结束就恢复 | 无（#2654 改了该文件别的行） |

### inbox

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·付费毁果（判断期间条目一变就弃） | `src/scene-runtime.ts:193-197`、`src/scenes.ts:38-42`：revision、状态、内容任一变化就 `actions.subject_changed`，判断「永不采用」 | 仍在 | 只有内容变了才标「依据已变」并照存；revision/状态变化不弃（照 feed `scenes.ts:61` 写法）。平台判断场景自己的 `binding_changed`/`provider_changed` 见 §4 | 无（#2670 改了 scene-runtime.ts 别的行） |

### issues

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·付费毁果（命名回答不合格整份丢） | `src/naming.ts:29-35` 标题超 200 字、有换行或类型不在三选一，就 `model_reply_invalid` | 仍在 | 标题取第一行；类型认不出就留空让本人选（90s / 4000 token 归去上限） | 无 |
| BP·多余确认 | `src/browser/detail.ts:82`（离开时有未存改动）、`src/browser/capture.ts:172`（放弃草稿）、`src/browser/client.ts:28`（删除，`store.ts:118` 真实删除） | 保留 | — | — |

### jelly / lingguang / ppt

无（ppt 的 publication_pending 见 dataset；lingguang `actions.ts:147` 空回复时保留输入，合理）。

### pages

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·静默删数据（离开时删空白文档） | `src/browser/blank.ts:39-75`（`blankLeaving`/`dropBlank`/`leaveBlank`/`bindBlank`），设计说明在 `:8-31`（W2-18 决定 6） | 仍在 | 删掉自动撤回，或改成列表里给「删除空白文档」。会推翻旧决定，需拍板 | 无 |
| BP·多余确认 | `src/browser/click.ts:75`（文件夹）、`:184`（文档），对应 `store.ts:342,268` 真实删除 | 保留 | — | 无（#2670 改了相邻刷新行） |
| BP·多余确认（`pages.editor.save-unconfirmed`） | `src/editor-ai.ts:72` 是「暂时不确定是否存上」的状态文字，不是确认框 | 误列 | — | — |
| 新发现：「更短」改写没变短就丢 | `src/ai-run.ts:26-27` 精简改写不比原文短就报错、不给候选（#2521 复审有意保留） | 新发现 | 照样给候选，标「没有比原文短」 | 无 |
| 新发现（待定）：撤销记录 14 天后自动删 | `src/store.ts:350` 每次记新修改顺手删 14 天前的 `page_changes`；`:278` 提示「已过期（保留 14 天）」 | 新发现（待定） | 删的是撤销线索不是文档，可保留；若按不替用户判断，改成不过期 | 无（#2670 改了 store.ts 别的行） |

### risk

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·极端状态锁（403 整页只读） | `readOnly` 已不存在；`src/browser/client.ts:85` 只对打不开的那一条做处理 | 已清（#2531） | — | — |

### schedule

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·静默删数据（7 天硬删错过提醒） | 按甲方案：第 7 天自动跳过，提醒留在列表标「已跳过」、可重新定时（`src/missed-runs.ts:110-122`，新动作 `schedule.reminders.reschedule@1`） | 已清（#2594/#2606） | —（「已跳过占 200 条、满了挤掉最早的」归上限，见 §3） | — |
| BP·多余确认（归档） | `src/browser/actions.ts:43`；归档没有恢复入口，还会撤回它能读的数据 | 仍在（待定） | 要么补「恢复」再去掉确认，要么因不可恢复保留确认 | 无 |

### todo

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·静默删数据（提醒 48h 后丢） | `TODO_REMINDER_STALE_HOURS` 已删 | 已清（#2521） | — | — |
| BP·付费毁果（整理两次不合格判失败） | `src/organize-actions.ts:140-160`：一段两次解析失败只把这段材料标「未整理」可重试，整理好的段保留；全部段都失败才报 `model_invalid` | 部分 | 解析不了的回答原文给本人看，不止标失败 | 无（#2654/#2641 改了该文件别的行） |
| 新发现：候选找不到逐字原文就丢 | `src/organize-model.ts:204-206` 证据摘录与材料对不上就 `unverified += 1; continue`，候选本身不显示 | 新发现 | 照列，标「未核实」（`slice(0, 80)` 等上限归去上限） | 无（#2641 改了该文件别的行） |

### work-brief

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·极端状态锁（一份待定提案锁整份保存） | `proposal_pending` 已删 | 已清（#2520） | — | — |
| 新发现（待定）：一条依据读不到就整份拒存 | `src/briefs.ts:49`（每句必须有依据）、`:55`（依据读不到）、`:74,77`（下一步动作不可用），都是「简报没有保存」（WBR-03 规定） | 新发现（待定） | 读不到的依据标「读不到」照存；涉及 WBR-03，需确认 | 无（#2641/#2654 改了该文件别的行） |

### workflows

| BP 编号 | 现状 | 状态 | 差距 | 在途覆盖 |
| --- | --- | --- | --- | --- |
| BP·极端状态锁（停死无续跑） | 判断拦下就把这次运行置为 `stopped`（`src/handoff.ts:82-85`、`src/model.ts:206`），之后没有任何动作能改回 `active`；#2625 加的「撤销一步」撤的是对方插件里的写入，不是续跑 | 仍在 | 新增「本人放行这一站 / 重试这一站」动作，把 `stopped` 改回 `active`。C-09 停后零写入不变（续跑是本人新发起的动作）。需要简单设计 | 无（#2664 改了 continuation.ts/store.ts 的刷新行） |

（「>20KB 整块替换」归截断类，已清，见 §3。）

---

## 2. 建议 PR 切分（按插件、文件互不重叠）

| PR | 范围 | 规模估计 | 先后 / 依赖 |
| --- | --- | --- | --- |
| **BP-A goals（无需拍板部分）** | 回收站/关系/提案决定的理由改选填，<4 字过滤，`on*=` 收窄，220ms，任意状态可归档 | 约 12–15 文件（含页面 3 处、错误码、三语词条、`tests/goal-events.test.ts` 等） | 在 #2654 之后（page-hooks/momentum 重叠） |
| **BP-A2 goals 完成门禁** | 本人手动完成即生效、收尾/继续/Concern 理由选填、版本号可省 | 约 6–8 文件 | 等 §5 第 1 条拍板；可与 BP-A 合并 |
| **BP-B coding + git** | 两处冲突标记改为只认完整块；coding 计划解析容错；归档会话去确认、改撤销提示 | 约 6–8 文件 | 在 #2664 之后（directory-mount/click-round 重叠） |
| **BP-C 付费结果：inbox + issues + cognia + form** | inbox 判断只在内容变时标注、不弃；issues 命名容错；cognia 无标题/无引用照存；form 拟题逐题收；cognia 导入资料可编辑 | 约 8–10 文件 | inbox 在 #2670 之后，cognia 在 #2658 之后；cognia 导入编辑等 §5 第 4 条 |
| **BP-D pages + todo + images + work-brief** | pages「更短」照给候选；todo 未核实候选照列、解析失败给原文；images 去 1.2 秒冷却；（拍板后）pages 空白文档、work-brief 依据读不到照存 | 约 8–10 文件 | todo/images/work-brief 在 #2654、#2641 之后；pages 在 #2670 之后 |
| **BP-E workflows + schedule（+ feed）** | workflows 续跑动作与按钮；schedule 归档补恢复或保留确认；feed 错过拉取是否对齐甲方案 | 约 8–12 文件 | 在 #2664 之后；workflows 需先定设计，feed 牵涉 contracts 常量 |

每个 PR 同批清掉对应的错误码、三语词条，以及只为锁住旧行为而写的测试；改了动作 schema 的跑 `pnpm api:update`。

---

## 3. 排除清单（属「去上限」或「接统一刷新」，交给别的工作）

- **17 插件 100MB 同步锁**：现只剩 cognia `src/sync-validation.ts:40`、images `src/portable-record.ts:36`、issues `src/replication.ts:12,103`，三处都由 **#2668**（草稿，按套餐算额度）删除；其余插件已清。
- **workflows >20KB 整块替换**：已清（#2520），`src/browser/run.ts:153` 只剩「摘录」提示。
- **feed 5 条以上资料全丢**：已清，`src/projection.ts:75`。
- **pages 生成稿超 10 万字整份丢**：`src/generate.ts:60`（上限与付费毁果交叉，建议随去上限一起处理）。
- **issues 命名 90 秒 / 4000 token**：`src/naming.ts:15`（D-30，#2677 只改平台侧，未改此处）。
- **todo 整理候选 80 条、证据 5 条、存疑 6 条**：`src/organize-model.ts:193` 等。
- **goals 拆步骤最多 6 步、每步 80 字**：`src/fragment-offers.ts:21,34`。
- **coding 计划 1–20 步、12,000 字**：`src/plan-content.ts:36,67`。
- **schedule 已跳过提醒占 200 条、满了挤掉最早的**（#2594 引入，会静默删数据）。
- **cognia 选中材料 10 万字上限**：`src/ai.ts:36`。
- **轮询与刷新**：goals `page-hooks.ts:322` 4 秒轮询、todo `events.ts:135` 60 秒、ppt `present.ts:97` 250ms、coding `settings/mcp.ts:295` 等，归接统一刷新（#2654/#2664/#2670/#2658 在做）。

C-01..C-12 底线（波 0 §7）一条不碰：goals 的 `<script`/`javascript:`/`<iframe`、coding/feed/pages 的 sanitize、git `runGit` 防注入、各插件真实删除前的确认（C-08）、取消/撤权后零写入（C-09）。

---

## 4. 牵涉平台或合同文件（需统筹问）

1. **模型配置中途变化就丢结果（「一键击漂移」）**：`apps/local-host/src/host-complete-text.ts:158-161` 抛 `actions.configuration_changed`（「生成期间模型或连接已变化，结果未提交」），合同在 `packages/contracts/src/platform/plugin-model.ts:57-63`（PG-047，平台在每次写入时也会自己再查）。pages `generate.ts:78`、ppt `actions.ts:180`、workflows `handoff.ts:99`、issues `naming.ts:54`、feed `information-plan.ts:136` 都走这里。只改插件去不掉，属 Category A（A-58..63）。
2. **斐波那契故事点硬锁**：`isValidFibonacciStoryPoints` 在 `packages/contracts/src/services/agent-host`（A-63），coding 只是引用。
3. **错过的运行 7 天约定**：`packages/contracts/src/platform/scheduled-runs.ts:27` `RUN_MISSED_KEPT_MS`（Schedule 甲方案明确「contracts 不动」；feed 要不要对齐取决于此）。
4. **Inbox 判断场景的平台侧丢弃码**：`binding_changed`/`provider_changed` 由平台判断场景服务给出（`inbox/src/scenes.ts:86` 只是容忍列表），插件侧只能处理自己的 `subject_changed`。

---

## 5. 需要用户拍板的

1. **Goals 手动完成**：本人在可信入口点「完成」时，是否一律生效、未满足项只做提示？还是「本人已明确拒绝这次完成」「项目规定要单独批准」这两类仍要拦？（建议：只保留这两类，因为它们本来就是本人的决定。）
2. **Pages 空白文档**：离开时自动撤回空白文档是 W2-18 决定 6 的有意设计，删掉等于推翻旧决定。
3. **Workflows 续跑**：判断拦下后，是加「本人放行这一站」还是「重试这一站」（或两个都加）。
4. **Cognia 导入资料可编辑**：改过的资料再从来源导入时，以谁为准（建议：并存，不覆盖本人改动）。
5. **Work Brief WBR-03**：依据读不到或下一步动作不可用时，是照存加标注，还是维持整份拒存。
6. **Schedule 归档**：补「恢复」入口后去掉确认，还是因不可恢复保留确认。
7. **publication_pending 拒删/拒移**（dataset/form/ppt/pages）：保留还是改为删除时一并放弃（低优先）。
8. **Feed 错过的拉取**：是否照 Schedule 甲方案留在列表标「已跳过」（低优先）。

---

## 6. 顺带看到的（不是 B-1，只记录）

- issues 删除仍必带 `expected_version`（`src/store.ts:44,118`）。这是单机版本检查，#2533 清了 8 个插件，issues 不在其中。
