# S-subtask-stop-record

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-subtask-stop-record | `C-09` 第四条封闭例外（用户 2026-12-09 弹窗裁定“允许只记被停了”）：本人结束了一轮所在的工作（点“停止”，子任务或它所在的工作）时，这一轮不算撤权，平台仍在委派它的工作图上记下这一步“被停止了”，只记状态，不写任何工作内容，委派方的下一轮据此得知；这一轮被撤权（`revocationSignal`、插件撤权）、原调用方自己的最终检查不再通过、工作的授权被收回或改了范围、或这一轮已不在登记中时一笔不写，委派方也不被唤起。 | `horizontal/agent-host/src/adapters/prologue-run.ts`（`roundEnded`：授权仍在时照旧记；否则只有 `stoppedByPerson` 通过的停止才记）、`horizontal/agent-host/src/adapters/prologue-delegations.ts`（`endedByPerson`：只因本人结束、没有撤权或改范围） | `tests/security-invariants-work-delegations.test.ts`「C-09 a withdrawn subtask caller records no stop and never wakes its parent」 | `tests/assistant-delegation-handback.test.ts`「APR-11: no automatic hand-back after stop」「a sub-task someone stopped is not news enough to move its delegating work on」 |
