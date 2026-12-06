# 113 · PR #2642 合并与 CI 修复（2026-12-05，负责人 Codex）

旧 CI 的两个红项来自同一个 D-19 浏览器用例。测试在 Shelf 按钮渲染出来后就调用了 iframe 的请求客户端。此时客户端可能尚未安装，Linux CI 两次都在首次请求前抛出 `ReferenceError`。修复只替换了原有的就绪条件。最终提交 **`a2cbf44bef`** 已包含远端 `main@f2592551b1`（#2626）和修复 `c23e81157c`。[PR 正文](https://github.com/molis-ai/molis-work/pull/2642) · [修复后的用例](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tests/security-invariants-plugin-pages.e2e.test.ts:481)

**交付状态**　四项工程检查通过，90 条离线用例通过。24 条浏览器或监听端口用例待统筹复跑，其中包括旧 CI 唯一失败的 D-19。原工作树干净，仍在 `bb92a96e01`。合并提交随已验证的本地 bundle 交付。

## 逐条复核

| 上次红项 | 根因与处理 | 证据 |
| --- | --- | --- |
| Linux Security invariants (1/8) | 本 PR 新增用例的夹具时序错误。首跑和重试都是同文件 12/13 通过，唯一失败发生在首次 `forge()`，还没有执行可信粘贴、材料抓取或重放断言。服务端 HTML 自带菜单，子页在启动时安装 `molisWorkRequest`，挂好插件后才发 `ready`。现由宿主确认 Shelf 已就绪后执行同一请求。 | [首跑调用栈](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/nfix-logs/145646592750.log:559>) · [重试](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/nfix-logs/145646592750.log:614>) · [菜单](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/modules/shelf/src/surface/ui.ts:62) · [子页安装客户端](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/workbench/src/browser/plugin-frame/child.ts:73) · [子页发出 ready](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/workbench/src/browser/plugin-frame/child.ts:217) · [宿主登记就绪](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/workbench/src/browser/plugin-frame/parent.ts:633) |
| Verify | 汇总作业读到 `SECURITY_INVARIANTS_RESULT=failure` 后返回 1。相同日志中构建、门禁、macOS 安全用例和产品子集均成功。该作业没有第二个产品失败。 | [汇总输入与退出结果](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/nfix-logs/145666052342.log:73>) |

修复文件是 [tests/security-invariants-plugin-pages.e2e.test.ts](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tests/security-invariants-plugin-pages.e2e.test.ts:480)。同一文件另一条 Shelf 侧栏用例也读取宿主的 `ready`。D-19 原有的三处等待仍是三处，就绪检查仍用 10 秒默认预算。与 PR 原头逐段比对，此前所有用例以及 D-19 从构造请求到结尾的代码逐字一致。S- 断言、重试、隔离名单和 CI 配置均无 nfix 改动。[同文件已有用法](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tests/security-invariants-plugin-pages.e2e.test.ts:180)

## 合并与交付

| 本地提交 | 内容 |
| --- | --- |
| `781870a009` | 将当时最新的 `origin/main@0faa870b99` 合入原 PR 头 `bb92a96e01`。按合并驱动的清单运行 `pnpm merge:regenerate`，重生两个 API 快照。 |
| `c23e81157c` | 修正上述测试就绪条件，涉及一个文件。 |
| `bdf14a200a` | 验证期间 #2643 进入 `main`，再合 `b9062096b6`，重生插件合同快照。保留了 #2643 的 Shelf 新存储路径和本 PR 的 D-19 权限、代理与状态码行为。 |
| `a2cbf44bef` | 合入交付核对时的 `f2592551b1`。#2626 增加 SDK 草稿保存能力。本次 `pnpm merge:regenerate` 报告无待重生文件。 |

三次合并均无文本冲突。最终 787 个测试类型基线条目逐文件等于两边较小值，合计 3,447，文件中无 `total`。两份重生快照都保留了 N 线新增的公开接口。[材料 HTTP 状态](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tooling/gates/api/contracts/platform/plugin.txt:3437) · [受信粘贴入口](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tooling/gates/api/contracts/platform/ui.txt:944)

相对 `origin/main@f2592551b1`，仍是原 PR 的 86 个文件，`git diff --check` 通过。[插件合同重生记录](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/regenerate-final.log) · [交付时的重生检查](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/regenerate-delivery.log) · [Shelf 存储夹具](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tests/shelf-plugin.test.ts:120) · [D-19 用例](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/tests/shelf-plugin.test.ts:551)

`gh pr view` 在当前 shell 无法连接 GitHub。通过已连接的 GitHub 读取了 PR 正文，也核对了本次合入的主线 SHA。指定工作树执行 `git merge` 时，沙箱拒写共享 Git 目录的 `ORIG_HEAD.lock`，因此在独立副本提交。Git bundle 已在原工作树通过 `git bundle verify`，并在另一份从 `bb92a96e01` 开始的干净检出中实测快进到 `a2cbf44bef`。未推送。[快进验证记录](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/bundle-handoff.log) · [接回用的 Git bundle](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/nfix-1205.bundle>)

原工作树接回命令

```sh
git -C '/Users/yijun/code/molis-work/.claude/worktrees/113-n-1205' pull --ff-only '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/nfix-1205.bundle' n/113-n-d19
```

## 最终提交验证

Node 24.15.0，pnpm 11.9.0。临时副本使用已有 pnpm 缓存的可写副本，冻结锁文件离线安装，复用 325 个包，下载 0 个。Swift 使用临时模块缓存，本地 helper 采用 ad-hoc 签名。[安装记录](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/install-cache.log)

| 命令 | 结果 |
| --- | --- |
| `pnpm -s build` | 通过。工作区本次重建 66 个包，5 个复用上一轮已通过的构建，根产物生成成功。[构建日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/build-delivery.log) |
| `pnpm -s api:update` | 通过，写入 0，删除 0。[快照日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/api-delivery.log) |
| `pnpm -s health:check` | 对 `f2592551b1` 的门禁通过。[健康检查](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/health-delivery.log) |
| `pnpm -s typecheck:tests:check --base origin/main` | 通过。787 个文件共 3,447 项既有诊断，与逐文件基线一致。[类型检查](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/types-delivery.log) |

仓库的单文件启动器会先监听随机回环端口。7 个非浏览器文件均在这一步收到 `listen EPERM 127.0.0.1`。随后仍按文件取仓库重任务槽，使用 Node 原生测试入口 `node --import tsx --test --test-concurrency=1`、各自独立的临时 Home、文件凭据后端，逐个运行能离线执行的原用例。涉及 HTTP 的混合文件按用例名选择。浏览器文件需要允许监听端口的环境和独立测试浏览器，本机缺少指定的测试浏览器启动器。[启动器](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/scripts/ci-linux-probe/run.mjs:26) · [回环实测](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/listen.log) · [单文件启动错误](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/model-dns.standard.log)

| 测试文件 | 本机执行 | 待统筹复跑 |
| --- | ---: | --- |
| `model-dns.test.ts` | [4 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/model-dns.isolated.log) | 0 |
| `anysearch-single-owner.test.ts` | [10 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/anysearch-single-owner.isolated.log) | 0 |
| `jelly-source-providers.test.ts` | [32 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/jelly-source-providers.isolated.log) | 0 |
| `web-search-default-source.test.ts` | [20 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/web-search-default-source.isolated.log) | 0 |
| `feed-sources.test.ts` | [11 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/feed-sources.isolated.log) | 1 条 Feed Web API 用例需要监听 |
| `shelf-plugin.test.ts` | [11 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/shelf-plugin.isolated.log) | 2 条 Shelf HTTP 用例需要监听 |
| `security-invariants-plugin-local-page.test.ts` | [2 通过](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/targeted/security-invariants-plugin-local-page.isolated.log) | 8 条需要真实回环服务，含 D-19 的 HTTP 状态码用例 |
| `security-invariants-plugin-pages.e2e.test.ts` | 未启动 | 全部 13 条，含本次修正的真实粘贴用例 |

合计 **90 条通过，24 条待实跑**。离线覆盖了系统 DNS、代理选择、材料读取的 203 与 404、Shelf 权限声明及代理错误回传。真实鼠标和键盘输入、父子页握手、真实回环 HTTP 链路仍需由上表的完整文件验证。[逐文件运行记录](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/test-delivery.log)

在有回环监听权限、已指定独立测试浏览器的检出里，统筹可用以下四个完整文件覆盖剩余 24 条。先在接回提交的工作树重建，再逐个运行。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
pnpm -s build
node scripts/run-tests.mjs tests/security-invariants-plugin-pages.e2e.test.ts
node scripts/run-tests.mjs tests/security-invariants-plugin-local-page.test.ts
node scripts/run-tests.mjs tests/shelf-plugin.test.ts
node scripts/run-tests.mjs tests/feed-sources.test.ts
```

## 本批约束复核

- **本次粘贴的有效期。** 父页第一次匹配到本人选择的值就清掉标记。宿主则按本次路由保存凭据，绑定安装和确切 URL，路由结束时清除。PR 正文写“用一次就清”，规格写“本次直接动作”。如果“一次”指单次材料服务读取，宿主当前的查询并不消费凭据。本次记录这处口径差异供统筹裁定，旧 CI 在进入此路径前已经失败。[D-19 规格](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/specs/slimming-and-unified-permissions/spec.md:349) · [父页消费](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/workbench/src/browser/plugin-frame/parent.ts:389) · [宿主校验](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/material-paste-entry.ts:8) · [路由结束清理](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/plugin-actions-client.ts:110)
- **统一权限服务。** N 线传递的是本次可信用户动作，没有新增长期授权表。材料读取仍走已有的 `materials:fetch` 调用链，在副作用前重核授权。材料客户端仍会自行拒绝缺少调用方权限的请求，插件启动上下文也会按本地授权快照作出拒绝。这两处在合并前就已存在。仅凭本 PR 无法认定权限判定已全部收口到 `UnifiedPermissionService`。[调用方检查](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/packages/plugin-runtime/src/materials-service.ts:93) · [宿主接线](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/plugin-materials-service.ts:40) · [启动时的授权快照](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/packages/plugin-runtime/src/activation-context.ts:22)
- **硬性限制。** 合并前的材料读取器已有 单跳 HTTP 请求 20 秒定时器，HTML 正文少于 40 字符也会直接失败；本 PR 的手贴 HTML 仍复用该路径。短正文门槛是内容质量判断，值得统筹按决定 70 处理。旧 CI 的调用栈没有走到这些检查。[请求定时器](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/material-source-reader.ts:122) · [短正文门槛](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/material-source-reader.ts:139) · [手贴 HTML 的调用点](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/material-source-providers.ts:242)
- **插件平权与旧路径清理。** 整仓健康门禁仍记录 262 处平台插件名命中。在 N 线相对新 `main` 的生产增量里，粘贴路径按安装和目标 URL 分发，未发现按 Shelf、灵光或 Feed 名称分派。Shelf 已撤掉闲置的 `materials:fetch_local`、动作声明和三语用途文案。S-44 公开服务仍按其自身合同提供。生产源码未再命中 `dns.google`，固定 6 秒的外部 DNS 探测已删除。[宿主入口](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/apps/local-host/src/plugin-route-operations.ts:170) · [Shelf 清单](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/modules/shelf/src/surface/manifest.ts:24) · [S-44 服务](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/packages/plugin-runtime/src/materials-service.ts:124) · [系统 DNS](/private/tmp/claude-501/s/014332130738/scratchpad/codex/nfix-1205.Yft4br/repo/horizontal/agent-host/src/adapters/node-model-dns.ts:11)
