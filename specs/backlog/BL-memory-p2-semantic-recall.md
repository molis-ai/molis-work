# BL-memory-p2-semantic-recall

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-memory-p2-semantic-recall | 语义／混合召回：在关键词之外增加可选的语义召回。**触发条件**：固定验证集里换了说法就召不回应该召回的记忆，且人工复核确认是漏召回。**算数**：同一验证集上漏召回下降，误召回、注入 token 和时延不超过冻结的界 | [prologue-memory-strategy §9.1、§3.2](../prologue-memory-strategy/spec.md)；[决定 36](../post-anticorruption-roadmap/reference/decisions.md#decision-36) | 明确后续做 | 没触发；先要有 P0 的质量与成本对照（BL-1073）。2026-11-14 补（[prologue-memory-strategy §15](../prologue-memory-strategy/spec.md)）：先做 P2-02（开轮召回接上游任务语境、候选按范围公平收归 63A-2 的 Host 侧），再按 MEM-65 把漏召回逐段定位，只有定位到「没进候选」且是同义问题才算触发。2026-12-22 用户定（决定 113）[`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-recall) 改成 AI 看着目录自己翻，不再按字面筛；切换后，触发条件改看新旧对照里 AI 该翻没翻的比例 | [P0 收尾](../prologue-memory-strategy/spec.md#p0-收尾与验收边界2026-11-13)（#2020 分支的 BL-1073） | 低 | C2／Memory |
