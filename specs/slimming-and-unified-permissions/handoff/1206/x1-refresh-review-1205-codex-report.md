# PR #2646 · 第 113 批 X1 宿主刷新复查交付（负责人 Codex）

交付提交 `603ae9fc5b7af1e7a855ea22bc224188ca84e070`，直接父提交 `4bd67dadd4d1ad9f925745f4cfc3b99dc30cd531`。已修复工作栏首读竞态，移除第二条刷新链，并完成对象可读性、预算及跨启动续传的修复。P1-1 的最后一个验收点是专用浏览器实际画出「办完」计数，能继续点击原 Feed 条目并投递。此项交统筹复跑。[可粘贴的 PR 正文](./x1-refresh-review-1205-pr.md)

## P1-1 的断点

| 环节 | 实测结果 |
| --- | --- |
| Feed 写入与帧 | 复用了 P1-1 的 `attention: false` 入库路径。分区日志提交通知经 `onEventAppended` → `onAttentionChangeOf` → `pages.events.attention(project)` 进入总线。观察到 `kind: "attention"`、正确的项目 ID，没有 `topics` 或 `subjects`。这是工作栏重读项目主线的提示。 |
| 宿主投递和读取 | `/api/events` 对项目帧检查当前会话、账号与分区。带真实页面会话读取 `/projects/<id>/api/attention` 返回 200，命中原 Feed 条目，`wing: "done"`、`needs_attention: false`、`issues: []`。路由测试覆盖有权、无权、撤权及重放。 |
| 外壳订阅 | 原用例在建立第二个页面之前已写入条目。如果另一窗口已接收该帧，新页面需要靠首读取当前值。项目脚本在恢复标签之前发起首读。恢复期间若当前显示面改变，旧处理器丢弃原地址的响应，随后没有为新地址发请求。即使当时宿主能读出条目，工作栏也收不到供绘制的 `molis-work:attention`。 |
| 修复和反证 | 原请求结束时复核当前地址，地址变动立即重读。复用实际生成的项目脚本，令从窗口首读与恢复标签交错。基线缺少预期的第二次请求；修复后立即请求当前 Feed 地址，依次分发两次正确的行数据，也忽略其他项目的提示。工作栏本身仍用这一份响应更新 `[data-n]`。 |

关键位置为 `apps/local-host/src/attention-changes.ts:58`、`apps/local-host/src/project-host.ts:327`、`apps/local-host/src/attention-http.ts:104`、`apps/workbench/src/scripts/client/attention.ts:198` 和 `apps/workbench/src/browser/work-bar.ts:771`。另在项目 HTML 读取前记录游标，已被选为主窗口的页面可以从该处续传。稍后挂载的页面只接收期间积累的路由提示，补发缓存不保存对象 ID。原 `tests/plugin-sample-equal-standing.test.ts` 相对父提交零差异。[基线反证](./x1-refresh-review-1205-evidence/p1-before.log) · [Feed 与已认证路由](./x1-refresh-review-1205-evidence/p1-feed-owner.log) · [产出的客户端脚本用例](./x1-refresh-review-1205-evidence/client-diagnostics.log)

## 其余裁定

| 项目 | 实现与验证 |
| --- | --- |
| 1 · 慢读取与撤权 | 发布安装按帧只核实一次有名对象，各帧独立完成，完成后才分配送达序号。连接只在写出前同步检查会话、账号、分区、来源及安装是否有效。实时与重放走这一出口。测试挂起一个发布者的读取，验证另一个带对象的帧和目录帧先送达。等待时撤权或断开的连接均收不到后出的对象，重放也不重新调用插件。未使用强杀或超时。 |
| 2、5 · 空列表和 16 KiB | 预算按 UTF-8 JSON 计入 `topics`、`revision`、`subjects`。对象列表空或超限时，整主题提示仍按原分区投递。全部对象经授权检查均不可读时，没有对外提示。多个主题合计太大则分帧，保留每个可表示的主题；单个视图名自身超限则刷新同一安装的 `self`。256 帧最多 4 MiB **可变元数据**，另有传输字段和 JS 对象开销。测试覆盖多字节文本、实时通知及重放。 |
| 3 · 移除第二条链 | 移除 `observeFrameRevision`、`/view-revision`、修订号存储和长轮询、`watchRevision`、`invalidateView`、`partitionCommandCompleted` 及旧跨窗口通知。`ui.invalidate` 只发布到外壳 SSE。Git、Coding、Schedule、Feed、Inbox、宿主插槽和桌面置物架均迁到同一传输；插件用 `onRefresh` 重读。文档读取前后使用已有的页面授权检查。查询了旧名的全部消费者，运行代码、测试、现行平台和插件手册中没有遗留入口，也没有旧轮询专属错误码或三语词条。历史清单仍记载当初要求移除的入口。 |
| 4 · 宿主重启 | SSE 的 `id` 为“本次宿主启动 UUID + 序号”。启动标识不符直接发无内容 `reset`，即便同一个数字在新历史中有效。随后可以接收新帧。发送历史、会话主窗口与跨窗口分发都使用完整游标。 |
| 6 · 未认证项目探测 | 项目不存在时的 HTTP 行为保持原合同，本次未改该判断。 |

相关行为已写入 `specs/slimming-and-unified-permissions/spec.md` §5.7.1、平台/宿主/UI 手册、开发 Skill 和仓库评审提示。覆盖上述交付的新增断言在 `tests/attention-route.test.ts` 及 `tests/plugin-frame-browser-diagnostics.test.ts`。[慢读取、撤权、预算和重启的验证](./x1-refresh-review-1205-evidence/publication.log)

## S- 断言与安全不变量

- **S-47 / SYS-15-U7**：旧路由兼作“是否可以接收嵌入来源提示”的探针。测试现在用真正的 Coding、Git 挂载及其 `refresh_activation`、`refresh_source` 请求 `plugin-page-check`，精确声明的来源返回 200，外来来源、外来原始状态仍返回 403。文档读取前后均检查当前页授权。SYS-15-U10 的 Git 审批浏览器用例以真正的暂存结果观察完成，仍要求可信用户确认。
- **S-18 / C-09**：停止、重启或重装后，旧激活的服务句柄必须被拒且不得产生刷新。测试直接观察发布总线上的帧，并保留旧句柄的副作用断言。`S-surface-slots` 的浏览器用例改从新的刷新通知触发读取，保留同一挂载、丢回复后不得重复执行的断言。
- **S-54 / RAC-463**：用于触发项目打开的旧查询已删除。并发和失败重试夹具改经 Coding 的只读会话列表，会话列表只依赖该夹具已有的服务。200、公告次数、并发等待及不同平台互不阻塞的断言原样保留，整文件 9/9。
- **不变量文档**：`docs/system/SECURITY-INVARIANTS.md` 记录 C-01、C-09、C-10、C-11 的逐帧检查和 D-13 的来源/挂载约束。`docs/system/security-invariants/S-47.md` 补充转发和文档读取边界。未新增或放宽硬安全底线，未调整隔离名单或测试超时。

## 工程验证

Node 24.15.0、pnpm 11.9.0。构建、`pnpm api:update`、`pnpm health:check`、`pnpm typecheck:tests:check` 和 `git diff --check` 均已通过。公开签名快照移除两个旧入口，重复生成零差异。健康门禁对照 `f2592551`，测试类型门禁为 787 个文件、3446 条既有诊断，与基线相同。[构建末段](./x1-refresh-review-1205-evidence/build-tail.log) · [API](./x1-refresh-review-1205-evidence/api.log) · [健康门禁](./x1-refresh-review-1205-evidence/health.log) · [测试类型门禁](./x1-refresh-review-1205-evidence/test-types.log)

每次只跑一个文件。11 个不依赖端口的完整文件共 83 项通过。另有 13 个完整文件共 116 项在进程内 HTTP 等价入口通过，保留 Node HTTP 编解码、会话、真实路由、宿主和数据库，将 TCP 字节传输换为双向流。慢读取等用例还直接连到真实 SSE 出口观测写出的帧。结果按文件列在[验证清单](./x1-refresh-review-1205-evidence/tests.txt)。

`security-invariants-plugin-pages` 在本机使用带符号链接的默认临时路径时，有一条项目删除钩子测试在父提交上也失败。改用指向同一临时卷的规范路径 `TMPDIR=/private/tmp`，原失败用例在基线通过，本提交整文件 41/41。未修改删除逻辑。

## 统筹复跑

沙箱中的标准测试启动器在准备阶段监听 `127.0.0.1` 返回 `EPERM`。专用浏览器、真实 TCP、多窗口选主和最终 DOM 仍需在统筹环境验证。以下每个文件单独执行 `node scripts/run-tests.mjs tests/<文件名>`；使用仓库指定的独立测试浏览器。

1. **先跑** `plugin-sample-equal-standing.test.ts` 的 P1-1，观察第 422 行计数变为正数，点进原 Feed 条目，再完成后续投递。上一轮统筹通过的 `appearance-side-windows.e2e.test.ts`、`visual-order.e2e.test.ts`、`visual-order-details.e2e.test.ts` 和 `visual-order-details-dark.e2e.test.ts` 也请用新提交复验。
2. **浏览器迁移**：`coding-client-lifecycle`、`companion-client-lifecycle`、`desktop-shelf-side`、`feed-capture`、`feed-feedback`、`feed-source-menu-refresh`、`inbox-current`、`plugin-page-reviews`、`plugin-tab-groups`、`plugin-task-float`、`product-interaction`、`schedule-isolated-page`、`surface-cross-positions`、`workbench-frame-container`，后缀均为 `.e2e.test.ts`。
3. **真实监听/桌面进程**：`desktop-entry-failures.test.ts` 的 SSE 和 PTY 退出路径，以及验证清单“内存 HTTP”栏的文件。优先复跑 `attention-route`、`plugin-ui-invalidate`、`security-invariants-plugin-pages`、`security-invariants-workspace-settings-events` 和 `coding-companion-http`。

## 接回指定工作树

原工作树仍在 `4bd67dadd4`，源码改动在工作区、未暂存。沙箱拒绝创建 `.git/worktrees/113-x1-1205/index.lock`。已在独立检出生成单个提交，提交补丁与原工作树的二进制 diff 逐字节相同，提交末行包含指定的 Co-Authored-By。[交付 bundle](./x1-refresh-review-1205.bundle) · [bundle 校验](./x1-refresh-review-1205-evidence/bundle.log) · [已实测的快进结果](./x1-refresh-review-1205-evidence/fast-forward.log)

下面一段适用于当前带有本次改动的工作树。先核对父提交、暂存区和目标内容，每个条件均满足才快进；其间如又发生跟踪文件改动，命令会停在校验处。已在还原相同工作区差异的独立检出执行通过。

```sh
cd '/Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205' &&
git fetch --no-tags '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1-refresh-review-1205.bundle' refs/heads/x/113-x1-refresh-host &&
test "$(git rev-parse HEAD)" = 4bd67dadd4d1ad9f925745f4cfc3b99dc30cd531 &&
git merge-base --is-ancestor HEAD FETCH_HEAD &&
git diff --cached --quiet &&
git diff --quiet FETCH_HEAD -- &&
git add -u &&
git diff --cached --quiet FETCH_HEAD -- &&
git merge --ff-only FETCH_HEAD
```

若从干净的父提交检出接回，只需上面的 `git fetch` 和 `git merge --ff-only FETCH_HEAD` 两步。这条路径也已实测到达 `603ae9fc5b`。
