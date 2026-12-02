# BL-external-flag-and-replay-patterns

分组：7. 平台与架构 / 动作与授权

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-external-flag-and-replay-patterns | 两件连在一起的事。① 动作元数据上 `external?: true` 与 `effect: "external_send"` 两轴并存，但 `external` 没有写准的定义：全仓只有沙箱生图协议设了它，内置生图（`images.jobs.start`）、网页搜索、连接器调用都不设。要做的是：在 `specs/action-architecture/spec.md` 写准 `external` 的含义（内容离开本机，与是否可撤回无关），盘点所有会把内容发出去的动作并补齐声明；或者定下不再拿它做任何安全判定并删掉这个字段。② 评测隔离回放（`horizontal/evaluation/src/replay.ts`）里按动作 id 匹配的正则表 `EXTERNAL_CAPABILITY_PATTERNS`：W1-d（#2477）已加「`effect === "external_send"` 即拦」，但正则表没删，因为删它之前要先确认会外发的动作都声明到位，否则是放宽评测隔离。①盘点完成后，带着盘点结果删掉正则表（含有动作视图时的那一支），隔离只按声明判断，并补一条用例：一个名字不像外发、但声明了外发的动作在隔离回放里被拦；一个名字像外发、但声明为只读的动作不被拦。 | 第 113 批 W1-d（#2477）统筹评审第 8 条与第三节 | 明确后续做 | 删表要先有盘点结果；盘点跨所有插件与平台动作，不属于 W1-d 的范围 | #2477 合入 | 中 | T 线（113-8）盘点与删表，C 线定 `external` 的合同措辞 |
