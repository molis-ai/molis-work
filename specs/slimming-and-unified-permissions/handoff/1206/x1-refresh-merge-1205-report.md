# PR #2646 宿主刷新链合并报告（负责人 Codex）

已将 `origin/main` 的 `fb771a6545`（#2644）合入 `x/113-x1-refresh-host`。交付提交为 `fad1f7592522d2687968bbbf5b6d6caf7169f072`，第一父提交为 `603ae9fc5b7af1e7a855ea22bc224188ca84e070`，第二父提交为 `fb771a65455e58860906007531fbcd7f9932dbad`。提交说明末行是指定的 Co-Authored-By。

在指定工作树执行 `git fetch origin main` 时，沙箱拒绝写入该工作树的 `FETCH_HEAD`。独立检出从本机仓库取得 `origin/main` 的提交对象，并通过 GitHub 读取 `molis-ai/molis-work@main`，完整 SHA 一致。随后执行 `git merge origin/main`。目标工作树保留在干净的 `603ae9fc5b`。

## 接回工作树

bundle 已在目标仓库通过 `git bundle verify`，并在相同起点的干净检出通过快进实测。以下命令会先核对分支、起点和工作树状态。[交付 bundle](./x1-refresh-merge-1205.bundle)

```sh
cd '/Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205' &&
test "$(git branch --show-current)" = x/113-x1-refresh-host &&
test "$(git rev-parse HEAD)" = 603ae9fc5b7af1e7a855ea22bc224188ca84e070 &&
test -z "$(git status --porcelain)" &&
git fetch --no-tags '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1-refresh-merge-1205.bundle' refs/heads/x/113-x1-refresh-host &&
git merge --ff-only FETCH_HEAD
```

## 逐文件合并结果

共同祖先是 `f2592551b1`。Git 在四个点名文件中报告了一个文本冲突。

| 文件 | 合并结果 |
| --- | --- |
| `apps/workbench/src/declared-stages.ts` | 两边都定义了默认打开视图。本文件沿用 X1 从 contracts 导入和导出的 `stageOpeningView`。#2644 的目录也调用这一个函数，输入可以是完整 Manifest 或只带视图的目录项。选择顺序是 Manifest 中第一个 `stage`，其次是第一个 `navigator`。宿主选舞台、刷新授权绑定视图、目录选页签图标都用这条规则。 |
| `apps/local-host/src/plugin-actions-client.ts` | 从共同祖先到本次 main，该文件改动为零；合并后与 `603ae9fc5b` 逐字节一致。页面直接命令保留来源页标识，嵌套或同时执行的独立命令各用自己的调用上下文。 |
| `apps/workbench/src/browser/plugin-frame/child.ts` | 与 `603ae9fc5b` 逐字节一致。子帧经 SDK 的 `onRefresh` 订阅、接收、合并隐藏期间的刷新，并处理撤销。 |
| `apps/workbench/src/browser/plugin-frame/parent.ts` | 与 `603ae9fc5b` 逐字节一致。父帧通过 `pageRefreshTransport` 复用外壳 SSE，将获准的刷新提示投递给子帧及插槽。运行代码和测试中对旧 `/view-revision` 及其轮询入口的引用为零。 |
| `tooling/gates/test-typecheck-baseline.json` | Git 自动合并。独立读取两个父版本逐文件计算较小值，缺失条目按零处理，结果与交付文件全等。文件没有 `total` 字段，无需调用冲突脚本。 |

#2644 的目录完整保留条目、视图、依赖和显示文字。页签优先显示打开视图声明的图标，再取目录视图图标，最后使用 `package`。隐藏分屏超过保留数量时，先逐出未声明 `keep_alive` 的视图，同组按使用先后逐出。

`git show --remerge-diff` 将人工处理定位到 `declared-stages.ts`、`plugin-directory.ts`、`plugin-manifest.ts` 和生成的公开 API 快照。测试断言、等待和隔离名单的人工改动均为零。

## 工程验证

使用 Node 24.15.0 和 pnpm 11.9.0。

| 检查 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | 通过。临时目录的默认仓缺少 tarball，改用本机 pnpm 仓的可写副本完成离线安装，锁文件零差异。 |
| `pnpm build` | 通过。Swift 的默认模块缓存只读，重跑时通过编译器参数指向临时缓存。 |
| `pnpm merge:regenerate` | 通过，合并驱动没有列出待重生的文件。 |
| `pnpm api:update` | 生成并提交 `tooling/gates/api/contracts/platform/plugin.txt`，记录 `stageOpeningView` 也接受目录视图列表这一输入形式。 |
| `pnpm health:check` | 通过，对照的 merge-base 为 `fb771a65`。 |
| `pnpm typecheck:tests:check` | 通过。786 个文件的既有诊断合计 3443，与各文件基线吻合。 |
| `git diff --check` | 分别对两个父提交检查通过。 |

另跑的包边界检查为 0 错误，翻译门禁为 0 问题。文案巡检报告 4 条现有提示，涉及的 3 个文件相对第一父提交均无改动。交付前再次向 GitHub 核对，`main` 仍是本次合入的提交。[GitHub 上的 main 提交](https://github.com/molis-ai/molis-work/commit/fb771a65455e58860906007531fbcd7f9932dbad)

## 离线回归

每个进程只跑一个测试文件，各用独立的临时 Home 和仓库重任务槽。标准启动器在运行测试之前申请回环端口，返回 `listen EPERM 127.0.0.1`。纯离线文件直接使用相同的 Node 测试参数。需要 HTTP 的文件使用上一轮的进程内传输，保留原 HTTP 编解码、宿主路由、会话及数据库，字节经一对内存流传递。

通过 319 项，其中 23 个完整文件直接通过 179 项，17 个完整文件经进程内 HTTP 通过 135 项，另有两个文件的定向用例通过 5 项。另计 11 项在系统拒绝启动扩展宿主时失败，见下节。[验证摘录](./x1-refresh-merge-1205-verification.log)

- `plugin-frame-browser-diagnostics` 的 23 项覆盖单会话共享事件、补发挂载前的提示、隐藏视图恢复，以及工作栏首读碰上页签恢复时立即重读正确地址。
- `attention-route` 的 16 项和 `plugin-ui-invalidate` 的 9 项覆盖每帧共用对象可读性、另一个发布者可继续发帧、投递前复核权限、16 KiB 预算超限退为整主题提示、跨启动游标触发 `reset`，以及页面直接命令按来源分发。
- `plugin-directory` 的 19 项、`tab-workspace-view` 的 11 项和 `home-plugin-stage-pages` 的 4 项覆盖目录完整输出、长标题、打开视图图标及回退、实际显示的视图与 `keep_alive` 逐出顺序。

### 统筹复跑

1. **已安装插件的导航与图标。** `tests/home-plugin-stage-navigation.test.ts` 的 9 项均在安装启动时遇到 `sandbox-exec: sandbox_apply: Operation not permitted`。需要在允许 macOS 启动扩展宿主的环境按整文件复跑。其中 `RAC-2620` 检查安装后各页签的图标，`RAC-2621.3` 还要进入真实插件帧。
2. **工作栏与第三方安装。** `tests/plugin-sample-equal-standing.test.ts` 的两个 `PEQ-05` 已通过。两个 `44C` 安装用例也遇到上述系统拒绝。`P1-1` 的最终浏览器验收仍待执行，包括「办完」计数变为正数、点开原 Feed 条目以及完成投递。
3. **真实浏览器和真实连接。** `tests/immersive-workbench.e2e.test.ts` 检查安装插件后页签呈现的实际图标，`tests/workbench-frame-container.e2e.test.ts` 和 `tests/plugin-frame-readiness.e2e.test.ts` 检查同一帧的挂载和可见性。`tests/desktop-entry-failures.test.ts` 已通过进程加载和 CLI 的 3 项，真实 HTTP、SSE、升级后的 PTY 和退出清理需在可监听端口的机器复跑。

在具备回环端口、macOS 扩展宿主和独立测试浏览器的工作树中，优先逐文件运行以下命令。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs tests/home-plugin-stage-navigation.test.ts
node scripts/run-tests.mjs tests/plugin-sample-equal-standing.test.ts
node scripts/run-tests.mjs tests/immersive-workbench.e2e.test.ts
node scripts/run-tests.mjs tests/workbench-frame-container.e2e.test.ts
node scripts/run-tests.mjs tests/plugin-frame-readiness.e2e.test.ts
node scripts/run-tests.mjs tests/attention-route.test.ts
node scripts/run-tests.mjs tests/plugin-ui-invalidate.test.ts
node scripts/run-tests.mjs tests/desktop-entry-failures.test.ts
```

本轮无法实跑的其余相关浏览器文件如下，均位于 `tests/`，后缀为 `.e2e.test.ts`。

- `appearance-side-windows`、`attention-context`、`coding-client-lifecycle`、`companion-client-lifecycle`、`desktop-shelf-side`、`feed-capture`。
- `feed-feedback`、`feed-source-menu-refresh`、`idle-request-budget`、`inbox-current`、`plugin-page-reviews`、`plugin-tab-groups`。
- `plugin-task-float`、`product-interaction`、`schedule-isolated-page`、`surface-cross-positions`、`visual-order`、`visual-order-details`。
- `visual-order-details-dark`、`workbench-hidden-refresh`、`plugin-frame-input-receipt`。

### 已通过的整文件

以下文件均位于 `tests/`，后缀为 `.test.ts`。右栏也可作为统筹复验真实 TCP 的清单。

| 直接执行 | 通过项 | 进程内 HTTP | 通过项 |
| --- | ---: | --- | ---: |
| `plugin-frame-browser-diagnostics` | 23 | `attention-route` | 16 |
| `plugin-refresh-contract` | 9 | `plugin-ui-invalidate` | 9 |
| `plugin-directory` | 19 | `home-plugin-stage-pages` | 4 |
| `tab-workspace-view` | 11 | `goals-declared-stage` | 3 |
| `declared-stages` | 8 | `workspace-production-events` | 3 |
| `list-silent-refresh` | 4 | `plugin-directory-marks` | 3 |
| `surface-composition` | 10 | `security-invariants-plugin-pages` | 41 |
| `plugin-stopped-services` | 5 | `security-invariants-workspace-settings-events` | 9 |
| `client-script-undeclared` | 5 | `home-plugin-platform` | 9 |
| `plugin-catalog-registry` | 3 | `action-cross-entry` | 8 |
| `plugin-artifact-schemas` | 7 | `plugin-stop-timeout` | 3 |
| `plugin-english-name-declaration` | 7 | `coding-companion-http` | 1 |
| `plugin-hue-declaration` | 8 | `plugin-route-operations` | 4 |
| `plugin-market-catalog` | 6 | `security-invariants-im-discussion-surfaces` | 1 |
| `characters-appearance` | 4 | `home-plugin-private-store` | 3 |
| `soft-workbench-refinement` | 14 | `coding-session-follow` | 9 |
| `ui-baseline` | 8 | `ui-resources` | 9 |
| `cursor-skill-links` | 1 |  |  |
| `git-client-bundle` | 2 |  |  |
| `schedule-plugin` | 7 |  |  |
| `schedule-readiness` | 8 |  |  |
| `desktop-shell-bootstrap` | 6 |  |  |
| `shelf-client-bundle` | 4 |  |  |

`ui-resources` 首跑有一个子进程尝试监听回环端口。让该子进程继承与父进程相同的内存传输后，整文件 9/9 通过，表中只计最终结果。
