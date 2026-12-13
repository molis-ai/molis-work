# BL-action-input-declared-vs-actual

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-action-input-declared-vs-actual | 动作声明放行、处理器再拒绝的最后几处：助理定时与提醒规则、角色资料、判断规则 | 第 56-3 批逐包迁移动作输入时查出（2026-12-12）；其余约 35 处已按用户「不必要的逻辑直接去掉」处理完 | 部分实现 | 这几个文件正在由 BL-assistant-rules-cancel-and-revoke 修改，等它合入 | BL-assistant-rules-cancel-and-revoke | 低 | 待分配 |

| 动作 | 声明 | 实际 |
| --- | --- | --- |
| `assistant.followups.add` | 文字可为空 | 拒绝；时间要在将来 |
| `assistant.methods.read` | 角色编号可为空 | 拒绝 |
| 判断规则 | Choice 可只有一个选项 | 至少两个 |
| `assistant.rules.add` | `pause` 时 `until` 可省 | 必填，且要晚于现在 |
| `functions.authoring.create` | 可以单独给 `samples`，`definition` 可与新建字段同给 | 都拒绝 |

做法：说不出必要性的检查直接删；必要的只写在 schema 一处，处理器不再重复检查。

助理面板的写入（`assistant.panel.*`）和首次引导（`onboarding.context.select`、`.draft`、`.adopt`）的声明只写到「一个对象」，归第 `117-2` 批重写。
