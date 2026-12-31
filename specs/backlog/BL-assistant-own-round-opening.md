# BL-assistant-own-round-opening

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-assistant-own-round-opening | 助理开始一轮之前的备料（`assistant-round-materials.ts`）和等完之后接着做（`assistant-continuations.ts`）还是自己的一份，其他插件共用平台那份（`rounds/catalogue.ts`、`rounds/going-on.ts`）。两边要合成一份，否则规则改了一边容易漏另一边 | 117-2 之后的链路审查（2026-12-30）：「这次不用技能」在等待之后丢掉，就是只改了一边 | 明确后续做 | 权限和审批没有绕开，眼下没有用户看得见的问题；助理还多带事项、记忆和待办这些材料，合并前要先出方案 | 无 | 低 | 助理线 |
