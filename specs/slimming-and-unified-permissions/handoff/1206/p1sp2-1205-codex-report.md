# 第 113 批 P1 文档对齐 · 第二轮交接报告

`docs/113-spec-p1-1205` 在上一轮提交 `5d326d3ce1` 上修改了 4 份文档，共 13 处。`git diff --check` 通过。改动留在当前工作树，由统筹提交与推送。

## 逐项改动

| 事项 | 改动 | 文件与行 |
| --- | --- | --- |
| 113-6 框区与隐藏帧 | 任务表和可复制的执行说明均按第 127 条取消每页框区数上限，只挂载可见框区。已打开窗格的隐藏帧保活数 `KEPT_PANE_FRAMES=4` 作为资源参数保留，并标明「统筹口径，非用户原话」。 | [113.md:37](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:37)、[113.md:393](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:393) |
| 113-8 本机接续 | 两处均按 BLIND-25 标为统筹口径，非用户原话。清理本机接续对 Goals 的专用调用及连带死代码，保留 `apps/server/` 本机启动器与 `server/` 云端个人同步、团队讨论服务。讨论前端并入 D6-04 后再裁撤独立的 `packages/im-ui/`。 | [113.md:39](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:39)、[113.md:395](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:395) |
| 原第 36 条 | P 线的写入规则直接链接到「统一权限服务的写入」锚点 `#permission-grant-writes`，链接文字注明「统筹口径，非用户原话」。 | [113.md:200](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:200)、[总规范:916](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:916) |
| 合同设计附件 | 删除清单第 18 项列明仍使用旧成果引用的字段 `ProjectScope.artifacts`，它要随成果引用合同改用 `AssetRef[]`。同目录 `service.ts` 中对 Goals 的专用调用按 BLIND-25 清理。附件也标明统筹口径及保留的两项服务。 | [contract-identity-design.md:417](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/contract-identity-design.md:417)、[types.ts:3](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/modules/local-collab/src/continuity/types.ts:3) |
| 第 18 批平台区域设计稿 | 分别在每页数量、打开消息、区域相交和 TGA-07 旧验收四处追加「第 113 批第 127 条已取消该上限」。 | [task-grants-platform-area.md:63](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/proactive-assistant/task-grants-platform-area.md:63)、[第 72 行](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/proactive-assistant/task-grants-platform-area.md:72)、[第 106 行](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/proactive-assistant/task-grants-platform-area.md:106)、[第 210 行](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/proactive-assistant/task-grants-platform-area.md:210) |
| 第 13 批连接卡设计稿 | §13.5 已在当批合入。对连接卡与平台区域合计每页四块、C3 的「超过上限」拒绝用例、两批共用上限的交接说明，各在原句后追加同一句。 | [assistant-service-connections/spec.md:955](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/assistant-service-connections/spec.md:955)、[第 1045 行](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/assistant-service-connections/spec.md:1045)、[第 1074 行](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/assistant-service-connections/spec.md:1074) |

## 未改项目及原因

- 总规范已在限额清单、S11 和口径（二）明确区分框区数量与隐藏帧保活数，整份文件与本轮开始时的 HEAD 逐字节一致，包括 §5.9 第 1～129 条。[限额清单:574](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:574)、[S11:645](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:645)、[第 127 条:912](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:912)、[口径（二）:953](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:953)
- 复搜整个 `specs/` 与 `docs/`，只有批次页的一处有效引用需要改指。总规范还保留两处「原第 36 条」字样，一处是指向新位置的移位说明，另一处是新位置本身的来源标记。路线书另有关于 Memory 的「决定 36」，归属独立的决定表。[移位说明:754](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:754)、[来源标记:918](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:918)、[路线书决定表:72](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/decisions.md:72)
- 两份历史设计稿的注记只指每页框区数量。逐行比对确认，去掉注记及表格单元格为引出注记补的句号，即可还原原文。`C-01..C-12` 的含义保留，`docs/system/security-invariants/` 留给各线随实现维护。

## 验证与存疑

已验证三个新增文档链接均可定位，其中写入口径直达命名锚点，两份历史稿链接的 12-05 决定段均含第 127 条。文档口径没有待裁决项。

当前检出仍有两处可见的实现差距。框区达到 4 块时创建仍返回 `null`，本机接续仍以 `goal_ids` 调用 `states.read` 并按 `goal_id` 取状态。本轮只改文档，未运行构建或产品测试。[framed-area.ts:209](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/apps/workbench/src/browser/plugin-frame/framed-area.ts:209)、[service.ts:91](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/modules/local-collab/src/continuity/service.ts:91)
