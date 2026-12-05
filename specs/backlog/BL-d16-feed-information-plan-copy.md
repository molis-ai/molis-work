# BL-d16-feed-information-plan-copy

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-d16-feed-information-plan-copy | Feed 信息计划的「规则方案已准备好」（`feed.information-plan.rule-ready`，三语）和 `prompts/feed.information-plan*.md` 还说「先创建草稿、试跑后再确认启用」。D-16 后规则保存即生效、没有草稿，要按 `configure_filter` 现在的实际流程改文案和提示词（提示词改动按正文哈希自动检测，另需看 Feed 评测） | [#2600](https://github.com/molis-ai/molis-work/pull/2600) 改 S3 时发现 | 明确后续做 | 涉及提示词与模型行为，不和 D-16 的规则服务改动混在一起 | #2600 合入 | 中 | A 线 |
