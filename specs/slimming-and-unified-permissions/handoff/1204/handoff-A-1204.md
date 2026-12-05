# A 线交接 · 12-04

## 分支与头
- **#2615** `a-line/113-batch-after-d16`，头 **34f85ee20b**（已推，无未提交改动）。复看已过，整轮 47463506666 在跑；绿了即可入队。不要再往这条分支推。
  - 本机工作树 `scratchpad/gb-a16`（eb287664 会话下）。
- A 线其余分支都已合入：#2590 image-egress-guard、#2502 artifacts-portable-strings、#2599 prologue-swap-238、#2573 resource-pool-memory、#2493 upkeep-schedule-key。本机没有未推的分支或未提交的改动，所以不需要 WIP 草稿 PR。
  - `scratchpad/gb-d16` 停在 #2600 旧头 142bc071e8（detached，已 squash 合入），可删。

## #2615 做完的（全部）
1. 删项目时一起清没有索引的子会话（BL-project-delete-unindexed-child-sessions）。孙会话不会漏：子角色没有 `dispatch-subagent`，见正文第 1 节的文件和行号。
2. #2600 四条后续：试跑和样例走项目接口；回到第三步时重绘「用途」（PFG-19 断言，做过反证）；C-09 不碰盘断言；`setInstallGrant` 注释。
3. 改名 `functions.published.<key>` → `functions.rule.<key>`（合同，C 审）。
4. ⑧ 第 108 条：本人在设置页改地址时，这条配置自己当前的密钥跟着走；换选别的连接、别处在用、非本人入口、换账号都仍拒。共 6 条 S 用例，S 行是 `S-model-key-follows`。

## 没做完 / A 线剩余清单
- **⑧ 方向稿** `a-line-08-key-origin-direction-1204.md`：已按第 108 条做完（#2615）。合入后把稿头的「状态」改成已合入。
- **BLIND-28** 多文档插件「保存时让我选」（用户 11-30 定）：排在波 3，没开始。同批要去掉 automation-recommender 偏好 `choices` 的 200 上限（`a-line-remaining-1203.md:64,103`）。
- **D-16 十二类资产直存**（`a-line-d16-status-and-next-cut-1204.md`）：①判断规则已完成（#2600 与 #2615）；⑤已合入；⑦大部分已合入；⑧已完成（#2615）。还没做的：
  - ② Skill 去版本字段：BL-skill-version-field-removal 归 A，卡在 X 波 3。
  - ④ Character 去 CAS：等换包后的 SDK。
  - ⑥ 记忆去 preview→apply：排在换包之后。
  - ③⑨⑩⑫ 归 U，⑪ 归 N/P/observation，A 不碰。
  - 每一刀都要给出这类资产的「一键撤销」后端（U-K 在等）。
- **任务板 Work 一半**（`a-line-154-taskboard-plan.md`、`a-line-conversation-board-plan.md`）：随第二次换包（第 101 条，上游 `16d157178c`）做。换包清单见 `a-line-swap-must-dos-1202.md`。
- **统筹记的小后续**（`a-line-followups-1204.md`）：#2571 的两条接线用例；#2573 的 coverage-plan 空格和 `images-over-runtime-total` 文案改白话。下一个碰这些文件的 PR 顺手补；交接前没逐条核对是否已补。
- 其余计划稿（插件记忆范围、读不出的对话、写手授权等）见笔记夹里 `a-line-*-plan*.md`，状态以 113.md 为准。

## 规矩提醒
走 slot-3 槽，每批最多 5 个文件；本机不跑全量；只 merge、不 rebase；合同改动要 C/P 会审；不动真实 Home。
