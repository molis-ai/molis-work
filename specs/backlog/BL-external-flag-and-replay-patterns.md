# BL-external-flag-and-replay-patterns

分组：7. 平台与架构 / 动作与授权

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-external-flag-and-replay-patterns | 动作元数据 `external?: true` 语义收口（原 ② `horizontal/evaluation/src/replay.ts` 中的 `EXTERNAL_CAPABILITY_PATTERNS` 正则表已删除，2026-12-31 复核代码为 0 命中）。仅余 ①：`external?: true` 与 `effect: "external_send"` 两轴并存但缺少准确定性（全仓仅沙箱生图协议设置，内置生图、网页搜索与连接器调用均未设）；需在 `specs/action-architecture/spec.md` 写准 `external` 含义并盘点补齐所有外发动作声明，或明确不再用于安全判定并删除该字段 | 第 113 批 W1-d（#2477）统筹评审第 8 条与第三节（2026-12-31 复核校准） | 明确后续做 | 跨所有插件与平台动作盘点 `external?: true` 声明边界或决定删字段，需单独核对 | #2477 合入 | 中 | C 线定 `external` 合同措辞 |
