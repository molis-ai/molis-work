# BL-goal-evidence-display

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-goal-evidence-display | 逐项依据已随平台 `acceptance.read@1`（第 44 批 44-3 起取代原 `goals.state.read` 私有字段）返回，且工作台要求栏（`apps/workbench/src/work-acceptance-parts.ts`）已按「验收证据不分档」原则如实展示报告方（`reported_by`）、所跑方法（`method`）、观察结果、命令回执／产物引用与结论／缺口（`verdict` / `gap`）。仍留：Goal 文档内联要求列表（`plugins/native/goals/src/event-document-ui.ts:237-251`）与收尾原因仍只显示简短状态，未内联展开报告方、方法、命令回执与版本差异 | [第 24 批第 3 项](../post-anticorruption-roadmap/reference/batches/24.md#batch-24-item-3)；[11-04 核账](../post-anticorruption-roadmap/reference/batches/24.md#batch-24-audit)缺口 8；[proactive-assistant](../proactive-assistant/spec.md) | 部分实现 | 2026-12-08 核（P1-31 / data-09）：平台要求栏与评审合同 `ReviewEvidence` 均已去除四档分类、统一为客观检查事实 + 本人决定引用；Goal 文档内联展示待第 66-3 批界面定样收口 | 第 66-3 批界面定样 | 中 | E 轨（Goal 页面）、A 轨（平台要求栏） |
