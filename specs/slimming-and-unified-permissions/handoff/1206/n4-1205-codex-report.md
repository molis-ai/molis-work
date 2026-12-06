# 第 113 批 N 线第四轮 D-19 · 负责人 N 线写手

**插件身份红项已修复。浏览器红项已调整输入操作，仍待真机确认。** 本轮仓内改动限于以下两份测试。

1. **插件直调。** 原夹具手填了插件身份，宿主在进入资料读取前就返回 `host.plugin_caller_invalid`。改用当前项目内已启动插件的 `services.actions` 后，宿主签发身份，调用进入资料读取，准确返回原断言要求的 `material.source.invalid_url`。可信粘贴的 203、200 和上游 404 也通过了。[本机页用例](/Users/yijun/code/molis-work/.claude/worktrees/113-n-1205/tests/security-invariants-plugin-local-page.test.ts:169)
2. **工作台粘贴。** 用例现在从隔离 iframe 打开弹窗后，先实际点击工作台输入框，再输入地址并提交。统筹旧日志只记录了列表标题超时，无法据此确认焦点就是根因。以弹窗已交回选定地址为起点，进程内验证了 Shelf 只取一次 `/handbook`，保留上游 203，列表显示 `Company handbook D19.md`，粘贴前伪造和随后重放均被拒绝。[浏览器用例](/Users/yijun/code/molis-work/.claude/worktrees/113-n-1205/tests/security-invariants-plugin-pages.e2e.test.ts:496) · [请求记录](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/d19-paths.log)

四份非浏览器文件已逐个调用标准运行器，均在回环监听预检遇到 `EPERM`。随后在隔离 Home 中用进程内 HTTP 传输运行这四份原测试文件，56/56 通过。[标准入口日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/official.log)

| 测试文件 | 本轮结果 |
| --- | --- |
| `security-invariants-plugin-local-page.test.ts` | [10/10 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/local-page-in-process.log) |
| `security-invariants-plugin-pages.e2e.test.ts` | 本轮因监听限制未运行。统筹上次为 [12/13](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n-verify2/t-security-invariants-plugin-pages.e2e.log)，本次输入框点击待实测 |
| `security-invariants-plugin-materials.test.ts` | [18/18 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/materials-in-process.log) |
| `shelf-plugin.test.ts` | [13/13 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/shelf-in-process.log) |
| `material-web.test.ts` | [15/15 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/material-web-final.log) |

两份测试沿用全部断言期望和既有等待。测试类型门禁与基线持平，`git diff --check` 通过。仅改测试，沿用现有构建。[类型检查](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n4-d19.UtSjPO/test-types.log)
