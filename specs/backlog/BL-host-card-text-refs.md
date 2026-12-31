# BL-host-card-text-refs

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-host-card-text-refs | Host／助理操作卡持久化译文问题（2026-12-31 复核：原列 `apps/local-host/src/automation-proactive.ts` 与 `assistant-step-gate.ts` 均已删除，但 `horizontal/assistant/src/assistant-line-actions.ts` 仍有 22 处 `uiText` 调用，放卡时译好存下导致切换界面语言后仍显示放卡时语言，违反「存键和参数，不存译文」） | 第 61 批全 PR 评审（[#2133](https://github.com/molis-ai/molis-work/pull/2133)；2026-12-31 复核校准） | 已知缺口 | 根源在操作卡合同：`AssistantPreparedCard`／`ActionCard` 的标题、选项与结果文字缺少 `TextRef`，需先改卡片合同与助理库，再改 `horizontal/assistant/src/assistant-line-actions.ts` 等放卡方 | 与 [BL-action-card-outcome-text](../../docs/backlog-removed.md)（已结清）同一处合同 | 中 | 助理与操作卡维护人 |
