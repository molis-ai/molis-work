# BL-command-with-read-effect

分组：7. 平台与架构 / 动作与授权

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-command-with-read-effect | 一个 `kind: "command"` 的动作可以声明 `effect: "read"` 并通过登记；`packages/action-service` 的 `kernel/contextual.ts` 在判断是否要确认、是否算写入时只看 `effect`，不看 `kind`。于是把会改数据的 command 标成 `read` 就能绕过写入一侧的全部处理（确认卡、撤权后的零写入复核、界面上的后果标记）。W1-d 之前的旧代码也是这样，不是新增的口子。要做的是二选一并写进 `specs/action-architecture/spec.md`：登记时拒收 `command + read`（真只读的改成 query）；或者写明哪一类 command 可以是 `read`（例如只触发一次刷新、不留业务记录的），并在内核按 `kind` 与 `effect` 两项一起判断。定了以后补一条断言拒绝本身的用例，并在 `docs/system/SECURITY-INVARIANTS.md` 登记。 | 第 113 批 W1-d（#2477）评审第三节 | 明确后续做 | 要先盘点现有的 `command + read` 有多少、各自为什么；不属于 W1-d 的范围 | #2477 合入 | 中 | C 线（动作合同）与 P 线（统一权限服务）合定 |
