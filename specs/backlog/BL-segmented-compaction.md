# BL-segmented-compaction

分组：9. 平台小项与工程流程 / Prologue 上游

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-segmented-compaction | 旧对话按事情分段压缩（[决定 131](../post-anticorruption-roadmap/reference/decisions.md#decision-131)）还剩：① Prologue 的存档记下每份摘要的位置和来源，收回一份资料只作废用到它的那一份；② Prologue 里切段、写段摘要、写「现在的情况」、合并最早的段；③ 用[同一批长对话](https://github.com/molis-ai/molis-work/pull/4497)比新旧做法；④ 过了决定 131 ⑦ 的八条线再换包，改压缩提示词，让 `read-round-text` 能打开一段，同时删掉整份替换的旧代码，把各处「过线换上以后」的说明改成现状。没过线就不换，这些说明也要收回。 | 决定 131、[方案](https://claude.ai/artifact/SEuj1gkTB6YrC134hTJt9j) | 明确后续做 | 要先有现状成绩，再分步改上游；②、④ 动手前各要本人同意 | Prologue 上游；换包窗口 | 中 | Agent 运行时（统筹转上游） |
