# BL-quiet-reopen-overrides-choice

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-quiet-reopen-overrides-choice | 整页重载（切语言、刷新）后，工作台会安静地重新打开重载前开着的那条记录（`tab-workspace-plugins.ts` `reopenRecord`：约 1.5 秒后发 `molis-work:select-item`，插件框里 `pageSelection` 最长再等 10 秒去点那一行）。这段时间里本人若已点开另一条记录或点了「返回」，这次重新打开仍会点回旧的那条，把本人刚做的选择换掉。应当在本人先动了（插件报出别的当前对象，或本人在这个面里点击、按键）时取消这次安静重新打开 | [#2598](https://github.com/molis-ai/molis-work/pull/2598) Form FSS-35 偶发失败的定性（统筹 12-04） | 已知缺口 | 只在重载后几秒内就点别的记录时出现；#2598 的用例改为先等重新打开落定 | 无 | 中 | U 线 |
