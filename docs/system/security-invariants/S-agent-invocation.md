# S-agent-invocation

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-agent-invocation | Agent 注册包装缺少真实调用控制或控制已拒绝时，拒绝执行处理器及业务写入；不得补空授权检查 | `horizontal/agent-host/src/capability-registration.ts` | `tests/agent-start-authority.test.ts`「D0134 missing invocation and failed authority never reach Agent Host」；`tests/security-invariants-project-mcp-management.test.ts`「C-09: the MCP store rechecks the enclosing operation after the saving action's last await」 | 无 |

项目 MCP 管理沿用原调用的信号、异步核对和同步写前检查。保存凭据、派出传输帧、提交配置、记录检查结果时都要复核原调用与外层运行。普通保存按连接排队，绑定凭据时核对本人所见的配置版本。回归见 `tests/security-invariants-project-mcp-management.test.ts`、`tests/agent-host-actions.test.ts`。
