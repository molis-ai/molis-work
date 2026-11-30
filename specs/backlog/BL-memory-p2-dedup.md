# BL-memory-p2-dedup

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-memory-p2-dedup | 去重：合并重复的自动条目。**触发条件**：管理页或召回结果里重复条目占到可测的比例。**算数**：重复率下降；人工条目不被自动合并 | [prologue-memory-strategy §9.1、§3.2](../prologue-memory-strategy/spec.md)；[决定 36](../post-anticorruption-roadmap/reference/decisions.md#decision-36) | 明确后续做 | 2026-11-14 由 [63A-2](../post-anticorruption-roadmap/reference/batches/63a.md#batch-63a-item-2)（现 [`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-4)，决定 73） 的整理承接（[决定 46](../post-anticorruption-roadmap/reference/decisions.md#decision-46)，2026-11-18 确认）：同义重述按 [prologue-memory-strategy §15](../prologue-memory-strategy/spec.md) 的关系划分合并，不再只认相似度 ≥ 0.85 的字面重复，部分重合不整体合并（MEM-69） | [P0 收尾](../prologue-memory-strategy/spec.md#p0-收尾与验收边界2026-11-13)（#2020 分支的 BL-1073） | 低 | C2／Memory |
