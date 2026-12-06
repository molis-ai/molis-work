# PR #2641 Coding 环境复验

修复提交 `65abb96c614290d2fc88e96c152a4b4b752b4025`，父提交 `d3a35bf6b6e94bc4a8b04274b09a57edae6f2efe`。[交付 bundle](l1-coding-readiness-1205.bundle)

## 原因与修复

CI 运行 `47588936134` 中的两处 `attention` 来自 Coding 的依赖检查。`inspectRootDirectory` 看到 `package.json` 就填入依赖管理器，两个目录都被填成了 `npm`。`inspectCodingEnvironment` 随后看到 `node_modules` 缺失，令 `needsNodeDeps` 成立。基线版本走生产文件读取和环境检查时，300,051 个字符的清单全文匹配，包含 1,101 项的根目录返回 `truncated: false`，两个脚本名都已读出。

修复让脚本发现和依赖安装各自使用对应的事实。仅有脚本的独立包返回 `ready`，`deps_manager` 为 `null`，`deps_installed` 为 `false`。有锁文件、非空的依赖声明或工作区配置时，缺少本地安装仍提示准备依赖。实测覆盖运行、开发、可选和 peer 依赖。中、英、日的环境清单均可准备无依赖包的 `npm test`，有待安装依赖时显示安装操作。提交包含 Coding 实现、三语文案、包说明及现有 L1 spec，两个原测试文件的差异为零。

`actions.cancelled` 在 QEA-55 主动中止在途请求的用例里另外复现。服务端观察到断开，下一次读取成功，此用例与大目录用例都通过。二进制模板、损坏的 Git 索引和公开动作拒绝仍返回 `unavailable`，恢复后可读。

## 逐文件回归

Node `24.15.0`、pnpm `11.9.0`。原始标准入口逐个运行两个 Coding 文件时，沙箱在分配测试端口时报 `listen EPERM 127.0.0.1`。随后通过机器槽、独立测试 Home 和相同的 Node 测试运行器逐文件执行。需要 HTTP 的文件用内存双向连接运行 Node HTTP 客户端与产品服务端，保留请求解析、服务端清理、取消以及真实文件、Git 和数据库行为。真实 TCP 监听和新提交的远端全量 CI 尚未验证。

| 测试文件 | 运行范围 | 通过 |
| --- | --- | ---: |
| `coding-environment-failures.test.ts` | 整文件，含 `ready / test` | 3 |
| `coding-environment-boundaries.test.ts` | 整文件，含 `ready / build`、取消、重读和缓存复用 | 6 |
| `workspace-read-actions.test.ts` | 整文件 | 1 |
| `workspace-read-one-id.test.ts` | 整文件 | 4 |
| `side-panel-platform.test.ts` | SLIM-20-L1k，完整字节与跨块字符 | 1 |
| `system-materials-actions.test.ts` | 整文件，含文本分窗和读取中文件变更 | 11 |
| `workspace-git-read.test.ts` | 整文件 | 3 |
| `presentation-surface-contracts.test.ts` | 整文件，含分页、调用方取消和提供方注销 | 29 |
| `runtime-provider-identity.test.ts` | 整文件 | 7 |
| `assistant-card-outcomes.test.ts` | 整文件 | 8 |
| `integration-pagination.test.ts` | 整文件 | 7 |
| `surface-home-contracts.test.ts` | 整文件 | 9 |
| `mainline-items.test.ts` | B36F-06，第 501 个挂载对象与分页 | 1 |
| `coding-batch33-harness.test.ts` | CHO-13，已有锁文件且缺依赖时仍提示安装 | 1 |
| **总计** | **14 个文件，逐文件执行** | **91** |

## 门禁与交付

- `pnpm build` 退出 0。
- `pnpm api:update` 退出 0，快照写入 0、移除 0。
- `pnpm health:check --base origin/main` 通过，对照基线 `decb32d4`。
- `pnpm typecheck:tests:check --base origin/main` 通过，诊断数为 3,379，与基线相同。
- `git diff --check` 和 `git bundle verify` 通过。目标工作树的 `index.lock` 被沙箱拒绝，提交在独立检出完成。提交信息末行为 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 另一个干净检出从父提交实际执行下列快进操作，得到提交 `65abb96c61` 和树 `963581352cb9b93fa3849d77aa72dec74d16ce33`。导入后的差异与受测改动逐字节一致。交付时目标分支仍在 `d3a35bf6b6`，工作树干净。

```sh
repo='/Users/yijun/code/molis-work/.claude/worktrees/113-l1-paging-1205'
bundle='/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/l1-coding-readiness-1205.bundle'
git -C "$repo" fetch "$bundle" refs/heads/s/113-l1-paging-1205 &&
  git -C "$repo" merge --ff-only FETCH_HEAD
```
