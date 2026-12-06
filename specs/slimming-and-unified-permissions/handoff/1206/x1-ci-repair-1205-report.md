# PR #2646 · X1 宿主刷新链 CI 修复（负责人 Codex）

工程修复已提交到 `dd14f786518491666d2e03467acd3e1556a03a71`。构建、API、health 和测试类型门禁通过。19 个仓内测试文件逐个离线运行，199/199 通过。原失败清单中的 9 个浏览器文件、3 个使用 HTTP 的文件待统筹以真实浏览器或监听端口复跑。原 CI 的 Coding 用例在同一提交重试已通过，归因仍未确定。[原 CI 运行](https://github.com/molis-ai/molis-work/actions/runs/47576843487)

## 合并和取回

起点为 `d9564e806cb3fc9579cda139bbfb644c99081179`。合并提交 `a8d42ea04a53ad3a8190660b538f009d655a1c46` 的第二父提交为 `2eca28fa69262e28eb4aa5521542ccec44442207`，它包含 #2642、#2623、#2622。合并时保留了素材选择器的页面授权和 Coding 的分区实现。S-54 使用同平台 Schedule 的列表请求触发初始化，原有的安全断言全部保留。`pnpm merge:regenerate` 重建 4 份公开 API 快照；之后的修复提交未修改测试类型基线。

指定工作树写 `FETCH_HEAD` 时被沙箱拒绝。合并和修复在独立检出完成，两个提交均带有要求的 Co-Authored-By 末行。指定工作树仍干净，HEAD 为 `d9564e806c`。bundle 已在指定工作树通过 `git bundle verify`，另一个起于同一提交的干净检出已用以下命令实际快进至 `dd14f78651`。[Git bundle](./x1-ci-repair-1205.bundle)

```sh
cd /Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205
git fetch --no-tags '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1-ci-repair-1205.bundle' refs/heads/x/113-x1-refresh-host
git merge --ff-only FETCH_HEAD
```

## 13 个失败文件

文件均位于 `tests/`。清单中 12 个文件在原 CI 重试后仍失败，Coding 在同一次运行重试转绿。保留了 S- 和安全语义断言。修改过的测试通过刷新帧或读取状态推进。

| 文件 | 定性 | 处理 | 验证 |
| --- | --- | --- | --- |
| `assistant-cross-entry.test.ts` | 产品回归 | Schedule 的任务写入和推进声明 `search` 通知。成功操作会更新检索目录，拒绝操作保留原诊断。 | 离线 HTTP 3/3 |
| `board-assistant.e2e.test.ts` | 产品回归（含组件板样例） | 样例 SSE 使用 Host 启动标识和序号。打开或切换到已有通知的工作时，助理把当前工作标记为已读。 | 待浏览器 |
| `coding-environment-recovery.e2e.test.ts` | 偶发，归因未定 | 同一旧提交第一次点击基线检查按钮时，按下和抬起命中了不同元素；CI 随即重试通过。保留实现和断言。 | 旧 CI 重试 1/1，新提交待浏览器 |
| `companion-client-lifecycle.e2e.test.ts` | 产品回归 | Git 准备期间积压的刷新先核对当前操作的结果，迟到的索引决定不会清掉正在等待的提交评审。 | 待浏览器 |
| `feed-feedback.e2e.test.ts` | 产品回归和测试触发方式 | Feed 在刷新读取失败时显示一次错误并保留界面。测试通过实际运行的 Feed 发布 SSE，下一条通知重读并核对草稿、筛选和选中项。 | 待浏览器 |
| `home-offers.e2e.test.ts` | 产品回归 | 插件开始运行后，目录向对应的空间发送通知；已打开且可见的首页面板据此重新读取可用操作和未确认结果。 | 待浏览器 |
| `inbox-current.e2e.test.ts` | 产品回归和测试触发方式 | Inbox 的刷新读取失败交给页面自己的错误处理；测试通过实际运行的 Inbox 发布 SSE，并保留对选中项和未发草稿的原断言。 | 待浏览器 |
| `page-reads-quiet.e2e.test.ts` | 产品回归 | 项目选择页随 HTML 带上渲染时的刷新游标。重复写入相同选中项目时不再触发额外的 attention 读取。 | 待浏览器 |
| `plugin-tab-groups.e2e.test.ts` | 产品回归和测试时序 | 隐藏标签记住匹配的变更。列表未变、选中详情仍在读取时，新通知接手该详情并保留位置。测试只在首次详情读取已开始后拦住目标列表请求。 | 待浏览器 |
| `product-interaction.e2e.test.ts` | 测试依赖旧触发方式 | 直接等待回调会与用例稍后才释放的读取互相等待。改由真实 Feed owner 发布 SSE，继续使用原来的页面状态、读取次数和滚动位置断言。 | 待浏览器 |
| `project-deletion-studios.test.ts` | 产品回归 | 项目删除 owner、对象读取器和刷新订阅随 Host 释放；最后一个 Host 关闭时结束 SSE，丢弃队列和缓存。保留登记表原断言，补测关闭后送达数和新启动标识。 | 离线直接运行 3/3 |
| `security-invariants-im-discussion-surfaces.test.ts` | 产品回归 | 只为明确声明 `result_subject` 的写操作解析对象，避免从返回值猜测讨论对象而触发额外读取。显式指定的对象继续校验当前权限。安全测试原样通过。 | 离线 HTTP 1/1 |
| `system-search-refresh-budget.test.ts` | 产品回归和测试时序 | Pages 和 Form 为可检索内容写入声明 `search`。测试等初始通知和两条真实检索通知送达，再推进原有的防抖时钟。原断言仍要求一次目录发现、Pages 和 Form 各读一次、Goals 零次。 | 离线 HTTP 1/1 |

## 两条重点路径

- 列表失败恢复。外壳用服务端渲染时的游标订阅。跟随标签收到的首帧若属于新 Host，外壳会先向已挂载的读者发 reset。可见页面重读；隐藏页面记下实际匹配的变更，恢复可见时合并读取。Feed 和 Inbox 把当前读取失败显示在页面上，仍保持订阅、选中项和草稿。另用真实 SSR 游标、页面会话、授权路由、SSE 数据和构建后的浏览器脚本做了进程内诊断，刷新回调第一次读取抛错，第二帧到达后恰好调用第二次。这个单独的诊断通过，未计入 199 项。
- Host 关闭。`plugin-pages` 的项目删除登记随 Host 绑定和注销。最后一个 Host 释放该 Home 的页面权限实例和事件流，关闭长连接并丢弃尚未送达的刷新。回归同时检查本地监听、SSE 监听、结束信号、新启动标识，以及原来的文件级 owner 是否恢复。

## 验证记录

| 项目 | 实际结果 |
| --- | --- |
| `pnpm build` | Node 24.15.0、pnpm 11.9.0，成功 |
| `pnpm api:update` | 最终 0 写入、0 删除 |
| `pnpm health:check --base origin/main` | 对照 `2eca28fa69` 通过 |
| `pnpm typecheck:tests:check --base origin/main` | 通过。785 个文件上的 3436 条既有报错与基线相同，零新增 |
| `git diff --check` | 通过 |

标准测试启动器创建回环监听时收到 `listen EPERM 127.0.0.1`。7 个文件直接用 Node 在隔离 Home 内串行运行。另 12 个文件保留了真实的 HTTP 解析、鉴权、业务处理器和断言，以进程内双工流承载连接；HTTP 部分仍需真实端口复核。下表为最终通过数，同一文件的重复运行仅计一次。

| 仓内测试文件 | 方式 | 通过 |
| --- | --- | ---: |
| `project-deletion-studios.test.ts` | 直接运行 | 3/3 |
| `security-invariants-im-discussion-surfaces.test.ts` | 进程内 HTTP | 1/1 |
| `assistant-cross-entry.test.ts` | 进程内 HTTP | 3/3 |
| `system-search-refresh-budget.test.ts` | 进程内 HTTP | 1/1 |
| `attention-route.test.ts` | 进程内 HTTP | 17/17 |
| `plugin-frame-browser-diagnostics.test.ts` | 直接运行 | 23/23 |
| `plugin-ui-invalidate.test.ts` | 进程内 HTTP | 9/9 |
| `security-invariants-plugin-pages.test.ts` | 进程内 HTTP | 42/42 |
| `security-invariants-workspace-settings-events.test.ts` | 进程内 HTTP | 9/9 |
| `workspace-production-events.test.ts` | 进程内 HTTP | 3/3 |
| `plugin-route-operations.test.ts` | 进程内 HTTP | 4/4 |
| `coding-session-follow.test.ts` | 进程内 HTTP | 9/9 |
| `list-silent-refresh.test.ts` | 直接运行 | 4/4 |
| `plugin-refresh-contract.test.ts` | 直接运行 | 9/9 |
| `schedule-conversation-tasks.test.ts` | 直接运行 | 16/16 |
| `system-search.test.ts` | 进程内 HTTP | 39/39 |
| `pages-landing-actions.test.ts` | 进程内 HTTP | 4/4 |
| `git-operation-review.test.ts` | 直接运行 | 2/2 |
| `git-operation-details.test.ts` | 直接运行 | 1/1 |

统筹复跑时优先运行原清单中的 9 个浏览器文件，以及 `assistant-cross-entry`、`security-invariants-im-discussion-surfaces`、`system-search-refresh-budget` 三个 HTTP 文件。其余涉及端口的关联用例已在验证记录中标出。请在正常测试机用 `node scripts/run-tests.mjs tests/<文件名>` 逐文件运行，浏览器沿用仓库独立测试配置。
