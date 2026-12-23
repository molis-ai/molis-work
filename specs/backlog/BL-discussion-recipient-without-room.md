# BL-discussion-recipient-without-room

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-discussion-recipient-without-room | 选择项目页的「发给」里列着「项目主讨论」，那一页没有讨论可发 | 132-4 整体审查，2026-12-23 | 已知缺口 | 早于 132-4 就有，由源码推出，还没有在那一页实际点过 | 无 | 低 | D 轨 |

[`recipients.ts`](../../apps/workbench/src/browser/assistant/recipients.ts) 的 `discussionSendToGroup` 只看有没有选中项目。讨论只在工作台里装载，选择项目页没有它，选了以后写的话发不出去。先在那一页点一遍确认，再改成没有装载讨论时不列这一组。
