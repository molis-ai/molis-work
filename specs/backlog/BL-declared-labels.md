# BL-declared-labels

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-declared-labels | 插件在 `presentation` 里声明的状态名、字段名，在首页、速看、对话和事项页都能显示 | [118-3 收尾](../post-anticorruption-roadmap/reference/batches/118.md#batch-118-3-progress)，2026-12-23 | 已知缺口 | 平台只把带 `owner` 的词交给首页，状态名和字段名没带，人看到的是「这句话暂时显示不了」；速看、对话、讨论和事项页没有给词这一步。Inbox 和风险现在就这样，待办先用平台的词绕开 | 无 | 中 | 平台界面 |

每一处只给要画的那一行用到的词，来自它自己的主人，不放宽 [S-* 不变量](../../docs/system/SECURITY-INVARIANTS.md)；规则见[界面合同](../surface-composition/spec.md) §14.6。做完后，待办可以改回自己的状态词。
