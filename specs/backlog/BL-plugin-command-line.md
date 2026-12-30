# BL-plugin-command-line

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-plugin-command-line | 插件在 Manifest 声明命令行子命令，`molis-work` 按已装插件生成，例如 `molis-work coding run "修好导出乱码"` | [决定 43](../post-anticorruption-roadmap/reference/decisions.md#decision-43) ③、[`84-A`](../post-anticorruption-roadmap/reference/batches/84.md#batch-84-item-1) 的 ①，由[决定 148](../post-anticorruption-roadmap/reference/decisions.md#decision-148) 从 `115-5` 移出 | 明确后续做 | 2026-12-30 一骏定「先不做」：平时在 Molis 里说就行，定时的事「自动」页已能到点派活 | 无。不挡任何一步 | 低 | 执行会话待分配 |

重新做之前先让本人定三件事。下面是 2026-12-30 查代码后的推荐，本人还没有定：

1. **在哪里批准**：只在工作台。终端里按键的可能是别的 AI，等于它能替本人批准；[决定 126](../post-anticorruption-roadmap/reference/decisions.md#decision-126) ⑦ 定了批准验收和目标决定只在工作台做。这和 `84-A` 写的「终端里按键确认」不同。
2. **第一次用某个项目时问一次**：现在开一轮编码的动作只给本人（`plugins/native/coding/src/route-actions.ts` 的 `LOCAL`），命令行会是新的例外。
3. **已接入的外部工具先不跟着开放**：它们当初被允许时没有说到这件事。

可以直接用的：外部工具连接本机服务的通道、身份和按空间的开关（`apps/local-host/src/action-gateway-http.ts`、`mcp-action-client.ts`）。沙箱里的命令读不到连接凭据（`installationCredentialFolders`），所以 Coding 自己的命令叫不起另一个 Coding。
