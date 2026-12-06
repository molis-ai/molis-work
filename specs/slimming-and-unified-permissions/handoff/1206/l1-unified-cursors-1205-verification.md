# L1 #2641 · 合并与游标回归

验证日期为 2026-12-05。负责人为一骏，执行为 Codex。

## 提交与交付

起点 `dfacc3123f`。合并提交 `2ad8d8124d` 的第二父提交为 `829aab052a`（X1 #2646）。交付提交 `a12b32b5e764577f4a9f2fa690fca3c641b174e0`，目录树 `0a45ad3da55942ed4f11b3d70ab1d18a1d98ff9d`。原工作树因沙箱拒写 `.git/FETCH_HEAD` 保持原状。在临时独立克隆中执行 merge，解决双方变更，运行 `pnpm merge:regenerate`。bundle 可由起点快进，另外的干净检出已验证最终提交和目录树。每次提交末尾均含指定的共同作者信息。

## 门禁

| 检查 | 结果 |
| --- | --- |
| Node 与 pnpm | 24.15.0、11.9.0，使用既有离线依赖。 |
| `pnpm build` | 工作区构建通过。 |
| `pnpm api:update` | 最终公开合同快照已提交。相对合并提交共 7 份快照变化。 |
| `pnpm health:check --base origin/main` | 对 `829aab05` 通过。 |
| `pnpm typecheck:tests:check --base origin/main` | Test typecheck gate passed: 3378 errors across 774 files (baseline 3378, summed from its files) |
| `git diff --check` | 通过。相对合并提交未调整测试类型基线或隔离名单。 |

## 本轮直接验证的行为

- `SLIM-20-L1-cursor` 逐页拼回含 emoji 的原文，身份、项目、资源、查询或修订不匹配会被拒绝。搜索同时验证 X1-08 的刷新行为。
- 观测超额整次拒收并记缺失，其他上报者仍可写。OCL-15 覆盖重启后延续当天计量。缓冲 JSON 入口接受 262,144 字节，并在 262,145 字节时返回 413。
- 个人设置可保存、读回和导出 64 KiB 偏好，接收并解决 1 MiB 同步冲突。可携带值含凭据或本机路径时，既有拒绝与数据状态断言继续通过。
- B2R-04 在旧提交通过，曾在合并后稳定复现额外唤醒 `partition-main`。助手收到提醒后先查当前动作目录，再决定是否读取项目的后台任务表。相同用例修复后通过。
- 能力搜索拒绝跨查询重用的游标时，工具提示保留原有的 `cursor` 字段诊断。

## 离线逐文件回归

共 49 个定向文件，44 个整文件通过，5 个各有用例失败。共运行 704 个测试用例，686 个通过，18 个失败，零跳过。

每个文件单独启动一个 Node 24.15 测试进程，各自使用临时 Home 和 SQLite。沙箱拒绝内核级回环监听。标为“进程内 HTTP”的检查使用同进程双工流连接 Node HTTP 客户端与服务端，运行真实处理器与权限检查。回归随本轮修复分阶段执行。最后一批重跑受后续改动影响的文件，每个文件只计最后一份记录。需要真实端口、多个进程互连、原生 OCR 或独立浏览器的覆盖情况见下文。部分带有 HTTP 的测试在全部用例结束后由 Node 的 `--test-force-exit` 退出，保留每项断言结果。

| 测试文件 | 结果 | 通过/运行 | 传输 |
| --- | --- | ---: | --- |
| system-search.test.ts | 整文件通过 | 41/41 | 进程内 HTTP |
| system-search-authority.test.ts | 整文件未通过 | 0/12 | 进程内 HTTP |
| system-search-cancellation.test.ts | 整文件通过 | 4/4 | 进程内 HTTP |
| system-search-refresh-budget.test.ts | 整文件通过 | 1/1 | 进程内 HTTP |
| partition-platform-services.test.ts | 整文件通过 | 25/25 | 进程内 HTTP |
| security-invariants-partition-isolation.test.ts | 整文件通过 | 36/36 | 进程内 HTTP |
| security-invariants-home-overview.test.ts | 整文件通过 | 2/2 | 进程内 HTTP |
| security-invariants-attention-inbox.test.ts | 整文件通过 | 17/17 | 进程内 HTTP |
| security-invariants-person-settings.test.ts | 整文件通过 | 7/7 | 本地 |
| security-invariants-work-line-doors.test.ts | 整文件通过 | 4/4 | 进程内 HTTP |
| security-invariants-observation-records.test.ts | 整文件通过 | 11/11 | 进程内 HTTP |
| observation-layer.test.ts | 整文件通过 | 23/23 | 本地 |
| knowledge-reads.test.ts | 整文件通过 | 14/14 | 本地 |
| artifact-subject-context.test.ts | 整文件通过 | 5/5 | 本地 |
| security-invariants-subject-context.test.ts | 整文件通过 | 24/24 | 本地 |
| presentation-surface-contracts.test.ts | 整文件通过 | 29/29 | 本地 |
| plugin-refresh-contract.test.ts | 整文件通过 | 9/9 | 本地 |
| mainline-items.test.ts | 整文件通过 | 16/16 | 本地 |
| workflow-content-actions.test.ts | 整文件通过 | 9/9 | 本地 |
| material-recent-uses.test.ts | 整文件通过 | 1/1 | 本地 |
| system-materials-actions.test.ts | 整文件通过 | 11/11 | 进程内 HTTP |
| security-invariants-material-origins.test.ts | 整文件通过 | 11/11 | 本地 |
| risk-plugin.test.ts | 整文件通过 | 8/8 | 进程内 HTTP |
| plugin-sdk-exports.test.ts | 整文件通过 | 10/10 | 本地 |
| plugin-sdk-subpaths.test.ts | 整文件通过 | 8/8 | 本地 |
| work-placement.test.ts | 整文件通过 | 20/20 | 本地 |
| side-panel-platform.test.ts | 整文件未通过 | 9/10 | 进程内 HTTP |
| security-invariants-task-grants-page.test.ts | 整文件通过 | 3/3 | 进程内 HTTP |
| assistant-business-gateway.test.ts | 整文件通过 | 92/92 | 进程内 HTTP |
| material-documents.test.ts | 整文件通过 | 12/12 | 本地 |
| mcp-resume-view.test.ts | 整文件通过 | 3/3 | 进程内 HTTP |
| artifact-document-import.test.ts | 整文件未通过 | 19/20 | 进程内 HTTP |
| knowledge-cards.test.ts | 整文件通过 | 26/26 | 本地 |
| plugin-ui-invalidate.test.ts | 整文件通过 | 9/9 | 进程内 HTTP |
| knowledge-source-retention.test.ts | 整文件通过 | 3/3 | 进程内 HTTP |
| security-invariants-surface-home-text.test.ts | 整文件通过 | 3/3 | 进程内 HTTP |
| security-invariants-workspace-settings-events.test.ts | 整文件通过 | 9/9 | 进程内 HTTP |
| artifact-search-summary.test.ts | 整文件通过 | 9/9 | 本地 |
| characters-action-handlers.test.ts | 整文件通过 | 5/5 | 本地 |
| security-invariants-surface-composition.test.ts | 整文件通过 | 8/8 | 进程内 HTTP |
| surface-composition.test.ts | 整文件通过 | 10/10 | 本地 |
| memory-management-pages.test.ts | 整文件通过 | 7/7 | 本地 |
| plugin-sample-equal-standing.test.ts | 整文件未通过 | 2/5 | 进程内 HTTP |
| project-approvals.test.ts | 整文件通过 | 40/40 | 本地 |
| memory-management-forgetting.test.ts | 整文件通过 | 12/12 | 本地 |
| memory-session-clear.test.ts | 整文件通过 | 13/13 | 进程内 HTTP |
| assistant-task-reports.test.ts | 整文件通过 | 19/19 | 进程内 HTTP |
| sessions-service.test.ts | 整文件通过 | 11/11 | 进程内 HTTP |
| security-invariants-external-sessions.test.ts | 整文件未通过 | 16/17 | 进程内 HTTP |

## 剩余验证

- `system-search-authority.test.ts` 0/12。12 项均依赖独立 stdio MCP 客户端访问父进程的真实 HTTP 端口。沙箱拒绝回环监听，进程内传输无法跨进程，客户端的 Host 健康握手失败。
- `side-panel-platform.test.ts` 9/10。LH4D 需要真的 TCP 和 WebSocket 监听，进程内 HTTP 无法建立 DevTools 所需的端点。其余 9 项通过。
- `artifact-document-import.test.ts` 19/20。PMAT-47 空图 OCR 在本机返回 workbench.import.warning-ocr-failed。在干净起点 dfacc3123f 复跑同一用例得到同一警告。
- `plugin-sample-equal-standing.test.ts` 2/5。两项 PEQ-05 通过。三个第三方插件安装用例均在插件子进程启动时被 macOS 拒绝二次沙箱（sandbox_apply: Operation not permitted）并返回 crashed，尚未走到浏览器操作。两个 44C 安装用例在起点 dfacc3123f 也命中相同的系统拒绝。
- `security-invariants-external-sessions.test.ts` 16/17。S-sessions-read-roots 2 建立真实 Unix 套接字夹具时收到 listen EPERM。其余 16 项通过。

对真实 MCP 回环监听、Unix 套接字、DevTools 测试和本机 OCR 的沙箱外复核申请，自动审批返回 `approval request failed`。

整套 CI 47599942429 已在原提交 dfacc3123f 通过。本轮验证对应本地交付提交，远端分支尚未更新。

在支持真实本地端口和独立测试浏览器的环境中，可在应用 bundle 后按单文件运行 `node scripts/run-tests.mjs tests/<文件名>.test.ts`。

本机详细日志在 [molis-l1-cursors-1205.8Wrwah](</private/tmp/molis-l1-cursors-1205.8Wrwah>)。构建、API、健康和测试类型结果分别在 `latest-build.log`、`latest-api.log`、`latest-health.log`、`latest-types.log`。
