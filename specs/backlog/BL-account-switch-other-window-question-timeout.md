# BL-account-switch-other-window-question-timeout

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-account-switch-other-window-question-timeout | 换账号时发起的那个窗口给别的窗口 30 秒回话（`account-cohort.ts` `begin`）。别的窗口若正弹着「有没存好的字」之类的确认、本人在那里停超过 30 秒，发起窗口就按「窗口没回应」取消这次切换；那个窗口之后回答，会看到「草稿保存未完成」之类的提示。结果是取消、可重试，不会不等回答就切换。发起窗口自己的确认已在 #2598 改为不算进这 30 秒 | [#2598](https://github.com/molis-ai/molis-work/pull/2598) 统筹复审（12-04） | 已知缺口 | 需要别的窗口向 Host 报告「正在问本人」，属于 Host 参与者合同的改动 | 无 | 低 | U 线 |
