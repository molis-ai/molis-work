# BL-assistant-rules-cancel-and-revoke

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-assistant-rules-cancel-and-revoke | 助理的提醒规则、定时和判断规则的修改：取消或撤权后，已经在路上的那次调用仍会写入；提醒规则的设置页入口不按动作的 schema 检查 | 第 56-3 批收口复查，用隔离环境复现（2026-12-12） | 缺陷，main 上原有 | 第 56-3 批只换输入类型，不改权限和行为 | 无 | 高 | 待分配 |

## 四处

| 在哪里 | 现在怎样 | 该怎样 |
| --- | --- | --- |
| `assistant.rules.add`（`assistant-rule-actions.ts` → `assistant-followups.ts` 的 `addRule`） | 处理器没有把调用者传下去；等页面列表时取消、撤权或提供方被卸载，返回后照样保存规则。设置页的 `POST /api/assistant/rules` 同样不再核对请求 | 写入前用原调用核对一次，和 `assistant.followups.add` 一样 |
| `functions.authoring.update`（`modules/judgment-rules/src/authoring-actions.ts`） | 「能不能改这条规则」只在开头问一次；检查保存期间撤回这条规则的修改许可，旧请求仍能改 | 许可要一直有效到事务提交；撤回后再授予，只对新请求有效 |
| `assistant.followups.add`（`assistant-followups.ts` 的 `save`） | 先写定时记录再排队；排队时取消，会再执行一次删除来收回。记录确实清掉了，但这是取消之后的写入，不在 [C-09 的四条例外](../../docs/system/SECURITY-INVARIANTS.md)里 | 换成先排好、再一次写入；或由用户定为第五条例外 |
| `POST /api/assistant/rules`（`assistant-http.ts`） | 请求体直接交给业务服务：`surfaces` 传成文字而不是列表时当作没写，「只在主页不提醒」就变成处处不提醒。设置页自己传的是列表，目前碰不到 | 改走 `assistant.rules.add`，或用同一份 schema 检查；格式不对就拒绝 |

修的时候补上交错测试：等待期间取消、撤权、撤权后立刻重新授权，都不应该多一次写入。
