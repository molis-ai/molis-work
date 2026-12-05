# BL-d16-judgment-config-hash-after-delete

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-d16-judgment-config-hash-after-delete | D-16 后观测与判断记录按 `function_key` + `function_config_hash` 对上规则。规则删掉后，新的观测里 `function_config_hash` 为 `null`，已有判断记录也对不回当时的规则内容（撤销是按原 key 再存，内容相同则哈希相同，可以对上；改过再存就对不上）。要定：判断记录是否随记录存一份当时规则的摘要，还是接受删后只剩 key | [#2600](https://github.com/molis-ai/molis-work/pull/2600) 评审建议 S5 | 已知缺口 | 只影响删掉的规则的回看；要不要存摘要涉及判断库结构，单独定 | #2600 合入 | 低 | A 线 |
