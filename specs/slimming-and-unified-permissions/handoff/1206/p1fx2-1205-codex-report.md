# 113 P1 合并分支修红第二轮（p1fx2，负责人 Codex）

**S-47 第 386 行的 403 已修复。** 同一受信本机调用方关闭第一页并重试后，第二页 `other` 返回 200。指定文件在内存 HTTP 传输下 37/37 通过。构建、health 和测试类型门禁通过。沙箱拒绝监听回环端口，修复后的真实 TCP 结果仍待统筹机验证。

## 根因

`servePartition` 给路径加上项目 ID，然后调用 `serveHomeRuntime.request`。后者在每个请求中发送同一个夹具生成的本机控制凭据，使用 Node 的 `fetch` 连接池。这组请求没有浏览器会话 cookie 或页面会话证明。[tests/fixtures/partition-plugin-fixture-b.ts:76](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/fixtures/partition-plugin-fixture-b.ts:76)、[tests/fixtures/home-runtime.ts:54](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/fixtures/home-runtime.ts:54)

统筹日志记录了第 386 行的失败。在 Node 24.15.0 的内存 HTTP 复现中，连接 1 打开第一页，连接 2 打开 `other`。第一页的普通请求占用连接 1，连接池于是复用连接 2 发送关闭第一页的带正文 `DELETE`。关闭成功，Undici 随后回收连接 2。

修复前 `a3d29e588f` 的 `apps/local-host/src/web-sessions.ts:295` 在签发 socket 的 `close` 事件上中止页面归属信号。这触发了 `other` 自己的关闭回调，直接删除页面记录。下一次 GET 查不到 `other`，因此返回 403。第 249 行的清扫只在开页或发放文案授权时运行。[apps/local-host/src/home-page-authority.ts:58](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/home-page-authority.ts:58)、[apps/local-host/src/plugin-page-authority.ts:174](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/plugin-page-authority.ts:174)、[apps/local-host/src/plugin-page-authority.ts:347](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/plugin-page-authority.ts:347)

## 本轮改动

| 位置 | 改动 |
| --- | --- |
| [apps/local-host/src/web-sessions.ts:138](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/web-sessions.ts:138)、[apps/local-host/src/web-sessions.ts:346](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/web-sessions.ts:346) | 已认证的本机请求绑定到该宿主下控制凭据的生命周期。同一凭据换连接可继续使用页面。每次使用都复核读者的身份和凭据。 |
| [apps/local-host/src/web-sessions.ts:181](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/web-sessions.ts:181)、[apps/local-host/src/web-sessions.ts:188](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/web-sessions.ts:188) | 凭据作用域撤销时中止该调用方的页面和在途操作，宿主关闭时收回全部。浏览器页面继续绑定签发它的 WebSession。 |
| [tests/security-invariants-plugin-pages.test.ts:551](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/security-invariants-plugin-pages.test.ts:551)、[tests/security-invariants-plugin-pages.test.ts:558](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/security-invariants-plugin-pages.test.ts:558) | B12 新增两项断言，覆盖同一条连接上的另一有效凭据被拒，以及签发 socket 关闭后原调用仍有效。随后显式撤销签发凭据，触发原有的中止、禁止写入和禁止复用断言。所有既有 S- 断言原样保留，等待逻辑无改动。 |
| [apps/local-host/README.md:153](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/README.md:153)、[docs/system/security-invariants/S-47.md:7](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/docs/system/security-invariants/S-47.md:7) | 同步记录本机页面的归属及回收条件。 |

## 验证

| 检查 | 结果 |
| --- | --- |
| `node scripts/run-tests.mjs tests/security-invariants-plugin-pages.test.ts` | 运行器在申请测试环境的回环端口时收到 `listen EPERM 127.0.0.1`，尚未进入用例。 |
| 同一文件，内存 HTTP 传输 | 使用 Node 自带的 fetch 连接池、HTTP 解析、实际宿主路由和隔离 Home，将 TCP 替换为进程内双向流。修复前复现第 386 行的 `403 !== 200`。修复后单文件 37/37 通过，0 跳过。首次收尾和重试均为 200，收尾只写一次，普通在途调用返回 499 且没有晚写，`other` 返回 200。 |
| B12 单独运行 | 不加载内存传输适配器，使用 `node --import tsx --test --test-concurrency=1 --test-name-pattern='B12 S-47' tests/security-invariants-plugin-pages.test.ts`，1/1 通过。覆盖另一有效会话被拒、登出和到期后的拒绝，以及本机凭据撤销后的在途调用中止。 |
| `pnpm build`、`pnpm health:check --base origin/main`、`pnpm typecheck:tests:check --base origin/main`、`git diff --check` | 均通过。测试类型诊断 3505 条，与基线持平。 |

改动仅保存在工作树。上轮改动及统筹对 `tests/plugin-authoring.test.ts` 的修改均保留。
