## 2026-12-05 · 去签名 2b 回归 · 负责人 Codex

工作树 `113-x-2517-61ab58`，分支 `x/113-x-designing-tail-1205`，HEAD `e57cf08900`。技能目录通过，成果操作还剩一条旧绑定预期，代码插件的完整宿主验证受执行环境限制。对照采用一骏在 `2eca28fa69` 实跑的 main 结果，以及该提交中的合同和夹具。上轮将技能目录的两条失败归到起点有误，这次按分支回归处理。

| 检查 | main（一骏本机） | 当前工作树实跑 |
| --- | --- | --- |
| `tests/installed-plugin-host.test.ts` | 41/41 | 6/41 通过，35 条失败，无跳过 |
| `tests/plugin-artifact-operations.test.ts` | 9/9 | 8/9 通过，1 条失败，无跳过 |
| `tests/skill-catalog-actions.test.ts` | 12/12 | 13/13 通过，无跳过 |
| `pnpm build` | — | 退出码 0 |
| `pnpm boundary:check` | — | 退出码 0，71 个包，错误 0 |

### 宿主安装与恢复

- **项目成员报找不到插件，或恢复后发现零个动作。修了夹具。** 三处直接调用 `PluginRuntime.install` 的测试准备都只存了 Manifest，漏掉已保存包的完整内容摘要。正式安装会把 `release.digest` 写进安装行。项目目录按行中的 UUID 和摘要找 Manifest，恢复时也按这两项打开包，所以只修成员列表会遗漏动作恢复。三处现共用与正式安装一致的记录。复跑中 `catalog.plugin_not_found` 为 0。两个 P1-10 用例均能完成成员设置并通过原有并发断言。[正式安装](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/installed-code-definition.ts:111>)、[目录读取](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/plugin-package-store.ts:119>)、[恢复读取](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/installed-plugin-common.ts:50>)、[夹具](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:112>)
- **两例仍按旧身份准备数据。修了夹具。** 启动失败归因用例曾用 UUID 和作者名计算安装 ID 并排序，现用两个顺序明确的 UUID，仍逐个核对真实安装 ID 和各自的错误。T2-FIX-02 曾从旧的单层目录读取留存文件，现按确认包的 UUID 和实际内容摘要定位到 `<UUID>/<摘要>/bundle.json`。首次失败和重试后都核对唯一的摘要目录、原字节、动作不可见、无法启用，重启后再次核对。T2-FIX-02 通过，启动错误归因仍需能启动扩展进程的环境。[错误归因夹具](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:945>)、[失败重试用例](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:1082>)
- **直接替换包时遗漏两种情况。修了产品。** 去掉按发布者和版本判断的代码后，内部显式 `upgrade` 会接受同一摘要，也会在缺少本次安装确认时装入不同内容。两种情况均用真实内容包和安装库在修复前复现。现在同一摘要的显式升级返回原有 `plugin.upgrade_required`，公开安装入口再次确认相同包仍复用原安装。不同摘要沿用安装预览已有的确认，较早版本标签也可确认替换。原有「无本次确认，仍停在 4」的拒绝和状态断言保留，补测「确认后可换到 2，摘要随之改变」。其余模拟已确认升级的测试调用传入正式入口同样的 `consent`。[生命周期修复](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/installed-plugin-lifecycle.ts:338>)、[正式确认入口](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-plugin-ports.ts:219>)、[较早标签用例](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:413>)
- **35 条宿主用例的验证缺口。** 当前 macOS 沙箱执行真实扩展宿主时，日志中出现 53 次 `sandbox-exec: sandbox_apply: Operation not permitted`。后续可见启动失败、发现零个动作、`actions.missing` 或状态为崩溃。启动后的动作、调度、关闭和恢复行为仍需原生环境复验。通过的六条是 S-task-grant-subjects 卸载任务授权、两条 P1-10 并发刷新、S-91 分区清理重试、S-71 卸载绑定清理、T2-FIX-02 启动失败留存。T2 在此覆盖宿主如何处理启动失败，插件入口里的代码未实际执行。[逐条宿主结果](/private/tmp/molis-tail-2b.ma4fqg/verify-installed-plugin-host.tap)

### 成果与过程项

- **W5-01-D1-03 的 `artifacts.plugin_denied`。修了夹具。** 手工写入的过程项还带旧的 `test-binding`。现按生产写入路径给两处底层登记传入同一个插件 UUID，保留实际的个人所有者。碰撞用例和同组列举用例通过，跨插件、跨用户拒绝仍有原断言覆盖。[生产写入与归属检查](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/artifacts/src/plugin-operations.ts:180>)、[两类对象夹具](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:186>)、[碰撞夹具](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:224>)
- **W5-01-D1-01/04/06 的严格等值仍失败。** main 的 Manifest 曾给 `publisher.signature` 填入 `"test-binding"`，第 86 行至今仍把这个旧签名写作预期值。当前生产写入绑定到调用方原始插件 UUID，实际返回 `83d13fd7-8764-4c78-8bb1-802aa4a69ef4`，正是夹具中预先固定的 `PLUGIN`。伪造的输入和随后被改写的 Manifest 都不能决定这个值。遵照本轮「断言不动」，这一行保留原文。所需例外只涉及把右侧旧字符串改为 `PLUGIN`，成果和过程项仍各做一次严格等值检查。这条用例没有 S- 标记。[待决定的断言](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:86>)、[生产写入](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/artifacts/src/plugin-operations.ts:55>)、[本次成果测试输出](/private/tmp/molis-tail-2b.ma4fqg/verify-plugin-artifact-operations.tap)

### 技能导入确认

- **发现时少一项、XD-02/SKC-05 调用过早被拒。修了夹具。** main 的导入确认只要求技能管理权限。本分支让确认走包安装合同，同时要求 `plugin-install:write`。测试里的工作台用户仍只带技能读写权限，所以一个用例看不到确认，另一个在校验导入参数前就因权限不足退出。给比较不同调用者的夹具补齐安装写权限，显式的只读 Agent 继续只读。两个原用例及整个文件 13/13 通过。另验证只有技能管理权限的本人仍能预览、不能发现或调用确认，补足安装写权限后才能确认。取消或撤权后的原有 S-skill-import 测试也通过。[权限合同](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/services/skills.ts:637>)、[夹具](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/skill-catalog-actions.test.ts:23>)、[原有拒绝断言](</Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-import.test.ts:327>)、[技能测试输出](/private/tmp/molis-tail-2b.ma4fqg/verify-skill-catalog-actions.tap)

### 断言与验证条件

- 对照 `e57cf08900`，三个文件中标题带 `S-` 的 5 条用例、共 28 个已有 `assert` 调用逐字一致。成果与技能文件的全部原断言保留。宿主补了 4 个断言；隔离和模拟提交中断两项的调用参数补入已有确认，两项仍分别检查原错误。三个文件均保留全部用例，未加等待或跳过。[逐文件核对](/private/tmp/molis-tail-2b.ma4fqg/assertions.json)
- Node 24.15.0、pnpm 11.9.0。三个文件依次经机器槽运行 `node --import tsx --test --test-concurrency=1`，之后运行 `pnpm build` 与 `pnpm boundary:check`。临时 Home 使用同一系统临时目录的规范绝对路径，避免 macOS 的 `/var` 与 `/private/var` 别名干扰身份比较。四项补充验证通过，前三项使用实际内容包、宿主和 SQLite 验证摘要、确认及重启，第四项验证技能权限合同。另有一条既有 S-skill-import 撤权用例通过。[补充验证](/private/tmp/molis-tail-2b.ma4fqg/final-supplement.tap)、[S-skill-import](/private/tmp/molis-tail-2b.ma4fqg/skill-authority.tap)、[构建输出](/private/tmp/molis-tail-2b.ma4fqg/verify-build.log)、[边界检查](/private/tmp/molis-tail-2b.ma4fqg/verify-boundary.log)
- `git diff --check` 通过。工作树改动限宿主生命周期及其 README、现有 UUID spec、这三个测试文件。未改 VCS 声明、`vendor/`、`tooling/gates/` 或 `.github/`，未暂存、提交或推送。
