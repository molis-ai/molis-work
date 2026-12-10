# S-assistant-memory-management

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-assistant-memory-management | 保留的助理记忆管理 HTTP：本人在旧页面的保存按后写胜出落到当前版本并留撤销（D6，用户 2026-12-10），非本人调用方拿旧版本的写入一律拒绝；不得从当前版本补值或绕过原项目范围；断连已到达而尚未提交的更新/删除不得继续写正式记忆、业务流水或接受遗忘。当前版本的新请求可以恢复，正常完成不取消；不撤回已提交效果。 | `apps/local-host/src/assistant/assistant-http.ts`、`apps/local-host/src/assistant/assistant-memory-bridge.ts`、`packages/contracts/src/services/assistant-memory.ts` | `tests/security-invariants-assistant-memory-management.test.ts`「QEA-56 · retained Assistant」「QEA-57 · retained Assistant」：真实版本冲突、缺版本、项目范围及断连与 SDK 交错，比较正式记录/流水/遗忘决定并验证恢复 | |

## 由拒变放对照（用户 2026-12-10）

| 原拒绝 | 新放行 | 用户出处 | 新守卫 |
| --- | --- | --- | --- |
| 本人在还没刷新的旧页面上改、停用、启用或删除一条记忆，若期间已有更新的写入，返回 409 `memory.conflict` | 本人的保存落到当前版本，后写胜出，被覆盖的一版可以一键撤销 | 用户 2026-12-10 对 QEA-56 的裁定「改成后写胜出」，承接决定 88 D6 | 非本人调用方（助理、Agent、工作流、插件）拿旧版本写入仍返回 `memory.conflict`，本人更新的一版保持不变（`tests/memory-service-cas.test.ts` D6 用例末段）；项目范围、断连止写与不从当前版本补值不变 |
