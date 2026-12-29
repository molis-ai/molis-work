# BL-segmented-compaction

分组：9. 平台小项与工程流程 / Prologue 上游

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-segmented-compaction | 旧对话按事情分段压缩（[决定 131](../post-anticorruption-roadmap/reference/decisions.md#decision-131)）还剩换包。Prologue 的存档（[#307](https://github.com/molis-ai/molis-prologue/pull/307)）已合入；切段、写段摘要、写「现在的情况」、收短最早的段在 [#313](https://github.com/molis-ai/molis-prologue/pull/313)；新旧对比做过三次，一骏 2026-12-28 答「算过」。#313 合入后换包：打开分段，改压缩提示词，让 `read-round-text` 按 `r5` 这样的编号打开一轮、写错时说明怎么写、不给起点就从头读，同时删掉整份替换的旧代码，把各处「过线换上以后」「换包以前」的说明改成现状。对比用的脚本和三次成绩还在本地分支，一起交。 | 决定 131、[方案](https://claude.ai/artifact/SEuj1gkTB6YrC134hTJt9j) | 明确后续做 | 先等上游合入；合入和换包动手前各要本人同意 | Prologue 上游；换包窗口 | 中 | Agent 运行时（统筹转上游） |
