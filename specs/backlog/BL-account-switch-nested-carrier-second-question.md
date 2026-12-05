# BL-account-switch-nested-carrier-second-question

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-account-switch-nested-carrier-second-question | 换账号或退出登录时，嵌在页面里的同源载体（`account-frame-cohort.ts`）在顶层准备期间跑自己的 `prepareAccountChange`：载体里有已声明的未保存内容或后台任务时，它先弹一次「有没存好的修改」；随后顶层若自己也有未保存内容、草稿或到了截止（第 102 条那句），会再弹一次。两次都确定才继续，任一取消都保持 A，不会丢字或错切账号，只是问了两遍。顶层只问一次的说法（ASR-04）对载体不成立 | [#2598](https://github.com/molis-ai/molis-work/pull/2598) 统筹复审（12-04） | 已知缺口 | 要把载体的未保存与任务汇报给顶层、由顶层合成一问，属于载体准备合同的改动；与页内确认框改版一起做更合适 | 页内确认框改版 | 低 | U 线 |
