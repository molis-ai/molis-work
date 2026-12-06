# PR #2646 刷新回归核验（负责人 Codex）

从 `dd14f78651` 合并含 #2645 的 `origin/main`（`decb32d4fc`）。合并提交为 `4fa290f4bb`，修复提交为 `9a3e287c646efe5dd957095003335e922bb1da1b`。N53 和 FULL16 的失败路径已修复并离线复验。W3 的主人事实和操作 ID 均通过独立核验，原文件仍有一条刷新断言失败。真实浏览器验收待统筹执行。

## 三个失败点

| 用例 | 定位和复验 |
| --- | --- |
| N53 选择页首次读取 | 打开所选项目时，19 个已启用的插件依次启动并发布目录通知。选择页的 attention 订阅把这些通知合成了第二次读取，两次响应都没有待更新的后台任务。修复后，用实际选择页脚本、已播种的项目、授权的 HTTP 和 SSE 重演，首读从 **2 次降为 1 次**。随后用设置接口移除 Feed，观察到两条目录通知和一条成员变更引起的 attention 通知，attention 请求总数从 1 变为 2。项目工作栏继续监听提供方目录。 |
| RAC-2515 FULL16 | CI 卡在交接处。列表读取已完成且内容相同，较新的详情读取也已结束，旧逻辑因此跳过了选中项 A 的详情，最早的 A 结果还被留置。用构建产物、SDK 的隐藏刷新队列和子框架导航，在模拟 DOM 上重演。旧产物停在 A 第 1 版，修复后读到第 2 版，旧请求返回后仍显示第 2 版，滚动位置保持。切到 B 后隐藏，期间两次通知触发 0 次读取，重显后显示 B 第 3 版。从 A 打开 B、从 B 返回 A，两次导航分别带 A 和 B 的标签 ID。 |
| W3-09-1-01 | `schedule.tasks.create` 声明 `self, search`。宿主在写操作成功后按声明发布通知，搜索服务收到 `search` 帧后更新对应分区。页面、MCP 和插件 SDK 三次真实创建的标题、说明、时钟、启用状态和到期时间均与主人存储一致，三个操作 ID 各不相同，完整 ID 和短前缀各自都能找到相应记录。原测试首先在第 86 行要求唯一主题 `self`，第 87 行要求搜索回调始终为 0。助理用同一 Schedule 动作创建同样的任务，第 81 行要求搜索回调为 1，第 96 行要求后续拒绝不增加次数。 |

只改创建动作的主题做了往返验证，两份原测试都逐文件执行。交付保留了 Schedule 的搜索更新。

| 创建动作的主题 | 页面 / MCP / SDK 原文件 | 助理原文件 |
| --- | ---: | ---: |
| `self, search`（交付状态） | 7/8 | 3/3 |
| 临时改为 `self` | 8/8 | 2/3，搜索回调实际为 0 |

两份断言均保持原样。同一任务是否通知搜索仍需按一个契约裁决。[页面、MCP、SDK 断言](https://github.com/molis-ai/molis-work/blob/dd14f786518491666d2e03467acd3e1556a03a71/tests/action-cross-entry.test.ts#L83-L87) · [助理断言](https://github.com/molis-ai/molis-work/blob/dd14f786518491666d2e03467acd3e1556a03a71/tests/assistant-cross-entry.test.ts#L81-L96)

## 门禁和离线回归

Node `24.15.0`、pnpm `11.9.0`。`pnpm build`、`pnpm api:update`、`pnpm health:check --base origin/main`、`pnpm typecheck:tests:check --base origin/main` 和 `pnpm boundary:check` 全部通过。最终 API 更新写入 0 份快照。测试类型门禁记录的 3,382 个既有诊断与基线相同。

18 个仓内原测试文件分别执行，按最终有效运行计为 **154/155**。各项为通过数 / 总数。

| 范围 | 文件与结果 |
| --- | --- |
| 动作与检索 | `action-cross-entry` 7/8，`assistant-cross-entry` 3/3，`system-search-refresh-budget` 1/1 |
| 刷新与页面 | `attention-route` 17/17，`plugin-frame-browser-diagnostics` 23/23，`list-silent-refresh` 4/4，`plugin-refresh-contract` 9/9，`plugin-ui-invalidate` 9/9，`workspace-production-events` 3/3 |
| 插件与成员 | `feed-native-plugin` 16/16，`plugin-tab-groups-multiselect` 4/4，`project-plugin-membership-http` 5/5，`project-plugin-membership-revision` 11/11，`project-plugin-enablement-refresh` 10/10 |
| 界面静态回归 | `soft-workbench-refinement` 14/14，`ui-baseline` 8/8，`ui-resources` 9/9，`cursor-skill-links` 1/1 |

沙箱拒绝标准测试运行器绑定 `127.0.0.1`（`listen EPERM`）。离线 HTTP 用进程内传输，继续经过实际路由、授权、动作和存储。语言资源用例的子进程也使用该传输，插件启停用例使用 macOS 临时目录的规范物理路径。真实浏览器的整个请求预算、原生点击和标签布局存储仍待复跑。请在可监听回环端口的测试机逐个运行 `node scripts/run-tests.mjs tests/page-reads-quiet.e2e.test.ts` 和 `node scripts/run-tests.mjs tests/plugin-tab-groups.e2e.test.ts`。[原 CI 的选择页记录](https://github.com/molis-ai/molis-work/actions/runs/47583928542/job/145875410643) · [原 CI 的标签页记录](https://github.com/molis-ai/molis-work/actions/runs/47583928542/job/145875410675)

## Bundle 与快进

指定工作树写 `FETCH_HEAD` 时被沙箱拒绝，保留在干净的 `dd14f78651`。独立检出中使用 merge 合并，保留了两处文档冲突的双方内容。测试类型基线由 Git 自动合并，`pnpm merge:regenerate` 重生了 DOM 事件快照。两笔新提交均有指定的共同作者行。修复提交涉及 5 个文件，测试和等待逻辑的 diff 为空。

已在独立的干净检出从 `dd14f78651` 实际快进到 `9a3e287c64`，并在指定工作树通过 `git bundle verify`。[下载 bundle](x1-ci-last3-1205.bundle)

```sh
cd /Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205
git fetch --no-tags '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1-ci-last3-1205.bundle' refs/heads/x/113-x1-refresh-host
git merge --ff-only FETCH_HEAD
```

