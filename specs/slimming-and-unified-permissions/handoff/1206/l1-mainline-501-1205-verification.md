# PR #2641 · L1 合并与主线挂载验证

负责人 Codex。交付提交 `a8bfd93707d2a39ac3eec4a1e514f099d1d2d0e0`，已合入 `origin/main@2eca28fa69`。主线事项能接受第 501 个挂载，分页动作和工作台处理器均读回了全部 501 个 ID。四项指定工程门禁通过。33 个离线整文件测试中有 19 个通过，14 个在当前环境未能通过整文件。

## Git 交付

原工作树起始和交付时均干净，HEAD 为 `76b80d5a9dc3779a473478d60c8bcc3b6ff8ee9c`。沙箱拒绝原工作树写入 `FETCH_HEAD`，命令行也无法解析 GitHub 域名。合并时及交付前经 GitHub 读取的 main 均为 `2eca28fa69262e28eb4aa5521542ccec44442207`。在临时检出取用同一 Git 对象后执行了 `git merge origin/main`。main 的第一父链包含 #2652、#2642、#2623、#2622，其中 #2652 已是起始提交的祖先。

| 提交 | 内容 |
| --- | --- |
| `9a67da86e0` | 两个父提交依次为 `76b80d5a9d`、`2eca28fa69`。解决九处冲突，提交 `pnpm merge:regenerate` 重生的七份 API 快照。 |
| `5aed865e6b` | 移除 500 挂载限制，贯通存储、公开动作、工作台和助理，更新契约、回归与主线 API 快照。 |
| `a8bfd93707` | 能力包回归逐一验证 65 个角色身份，更新先前仍描述旧截断的能力包合同。 |

三个提交的末行都是 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。在原仓库执行 `git bundle verify` 通过。另从原工作树单独克隆，在 `76b80d5a9d` 上执行下列 fetch 和快进合并，得到交付 HEAD 和相同的树对象 `f8eae5fc53ac72fc8e6043d09f8f97078db0a6bf`，检出仍干净。

```sh
cd /Users/yijun/code/molis-work/.claude/worktrees/113-l1-paging-1205
git fetch "/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/l1-mainline-501-1205.bundle" refs/heads/s/113-l1-paging-1205
git merge --ff-only FETCH_HEAD
```

[Git bundle](./l1-mainline-501-1205.bundle) · [可直接贴入 PR 的两段说明](./l1-mainline-501-1205-pr.md)

## 九个冲突

| 文件 | 采用的行为 |
| --- | --- |
| `apps/local-host/src/agent-definitions/kit-report.ts` | 提示词的使用位置优先取提供方译文，再按当前语言计算位置。保留受保护提示词过滤、角色的 `owner_id/role_id`、执行方式与工具。名称、说明和位置完整返回。 |
| `apps/local-host/src/kit-actions.ts` | 按分区实际的 `kitEnabled` 返回启用状态，保留完整的插件摘要。 |
| `apps/local-host/src/kit-mcp-reports.ts` | 保留完整的 MCP 客户端名称和标题，管理链接指向六组设置目录中的 `/settings/runtimes?client=…`。 |
| `docs/platform/PLUGIN-PLATFORM.md` | 记录完整授权事件载荷、分区内共享日志和 `PartitionPeers` 投递。每个订阅安装以自己的游标续读，跨分区隔离。 |
| `plugins/native/coding/src/store.ts` | 在 Coding 自己的分区库事务里，用 `overviewRows(tx)` 更新或移除当前会话的总览行。保留下一轮配置的读写，移除为维持 500 行而排序、计数和淘汰旧会话的逻辑。 |
| `skills/molis-plugin-dev/text-and-appearance.md` | 采用提供方的 `OwnedTextRef`、标题参数、Manifest 名称及 `PromptPlaceText[]` 的本地化写法，保留业务文本完整性约定。 |
| `tests/coding-store.test.ts` | 在 Coding 的真实分区库总览表中逐个核对 `s-0000` 到 `s-0500` 共 501 个标识。 |
| `tests/home-background-completeness.test.ts` | 分别在两个项目的 Coding 分区库里写入总览，按每页一条读到两条后停用其中一个安装。保留“只移除该安装的投影，另一项目及宿主任务仍在”的断言。 |
| `tests/security-invariants-partition-isolation.test.ts` | 主库清理场景改用仍写项目主库的 Schedule 的 `scheduled_run`。读取按 `page_size` 和 `items` 验证，继续检查读中撤权、分区移除与两库清理。 |

测试类型基线由 Git 自动合并，两侧逐文件更低的既有诊断均保留。两父基线分别为 3435 和 3437，合并结果为 3433。指定的 `bl-resolve.sh` 没有触发条件。

## 主线合同与安全断言

- 移除写前计数、`MAINLINE_LIMITS.held`、`mainline.limit` 和读取输出的 `maxItems`。中、英、日三份词典均没有主线容量专用键。原错误按类别使用 `common.error.too-large`，这个键还有其他真实的 413 调用。主线安全规范 `S-mainline-own-line.md` 原文没有挂载上限。
- `mainline.items.contents@1` 在调用人的项目和事项内按挂入时间、对象种类、对象 ID 从 SQLite 取页。来源关联和读取问题随首页返回。工作台读到末页，助理延续已有的 20 个挂载预览。重复挂载保留原挂入时间。
- B36F-06 从同一时刻挂入的 500 个对象起步。只放入任务及同时新建事件再放入任务都能成功。逐个核对事件归属、目标事项，以及横跨 250 + 251 两页和一页 501 项的全部标识与末页游标。另一人拿到有效游标时仍被拒绝。
- 保留原来对权限、撤权、原事件和原事项归属的断言。组合请求改以不存在的目标触发拒绝，继续验证任务主人没有被提前写入。专门的主线归属安全测试文件与起始提交内容一致。
- 每个上报者每日 64 MiB 的常量、计账和拒绝实现、观测层测试、对应的 S- 测试与起始提交内容相同。`observation-layer` 整文件通过，`S-observation-records 5` 的超额拒绝断言单独在整文件日志中显示通过。
- 能力包整文件回归发现一条仍要求将 65 个角色截为 64 个的旧断言。已改为核对全部 65 个角色 ID 及顺序。第 65 个角色不可用的提示、管理链接边界和取消断言均保留，`F-horiz-runtime-35` 通过。

## 工程门禁

使用 Node 24.15.0、pnpm 11.9.0。临时检出的冻结离线安装遇到本机缓存缺包，两个检出的 lockfile 相同，因此复用了原工作树已安装的依赖。构建使用沙箱可写的 Swift、Clang 缓存，按合并后的源码重建。

| 命令 | 结果 |
| --- | --- |
| `pnpm build` | 全工作区构建通过。 |
| `pnpm merge:regenerate` | 重生七份并入 merge 的快照，覆盖 actions、dom-events、kit-report、model-prompts、plugin、ui、plugin-sdk/index。 |
| `pnpm api:update` | 主线接口快照已提交。最终复跑写入 0 个、删除 0 个。 |
| `pnpm health:check` | 相对 `origin/main@2eca28fa` 通过。 |
| `pnpm typecheck:tests:check --base origin/main` | 785 个文件、3433 条既有诊断，和逐文件基线一致。 |
| `pnpm boundary:check` | 71 个包、4363 个源码文件，0 项边界错误。 |
| `git diff --check 76b80d5a9d..HEAD` | 通过。 |

## 离线验证

标准 `scripts/run-tests.mjs` 在准备临时 Home 时尝试监听 `127.0.0.1`，沙箱返回 `listen EPERM`。改为在仓库机器重任务槽内运行 Node/tsx 测试，每次一个文件，使用独立临时 Home、文件凭据后端和 `--test-concurrency=1`。19 个完整通过的文件共 244 项。其余 14 个文件中有 49 项先行通过，文件整体保留为未通过。表中列的是最终复跑结果。

| 文件 | 整文件结果 | 已通过的用例 |
| --- | --- | ---: |
| `tests/mainline-items.test.ts` | 整文件通过 | 16 |
| `tests/coding-store.test.ts` | 整文件通过 | 7 |
| `tests/plugin-events.test.ts` | 整文件通过 | 22 |
| `tests/home-background-completeness.test.ts` | Node 原生断言中止 | 0 |
| `tests/security-invariants-partition-isolation.test.ts` | Node 原生断言中止 | 5 |
| `tests/security-invariants-mainline-own-line.test.ts` | 整文件通过 | 6 |
| `tests/kit-system-reporters.test.ts` | 整文件通过 | 1 |
| `tests/kit-catalog.test.ts` | 监听被拒（EPERM） | 2 |
| `tests/capability-pack-contract.test.ts` | 整文件通过 | 7 |
| `tests/security-invariants-protected-prompts.test.ts` | Node 原生断言中止 | 0 |
| `tests/agent-definitions.test.ts` | Node 原生断言中止 | 4 |
| `tests/settings-direct-access.test.ts` | 监听被拒（EPERM） | 0 |
| `tests/settings-document-rows.test.ts` | 整文件通过 | 7 |
| `tests/workspace-production-events.test.ts` | Node 原生断言中止 | 0 |
| `tests/observation-layer.test.ts` | 整文件通过 | 23 |
| `tests/security-invariants-observation-records.test.ts` | Node 原生断言中止 | 9 |
| `tests/mainline-workbench.test.ts` | Node 原生断言中止 | 0 |
| `tests/mainline-place.test.ts` | 整文件通过 | 3 |
| `tests/mainline-line-read.test.ts` | 整文件通过 | 5 |
| `tests/mainline-background-tasks.test.ts` | Node 原生断言中止 | 2 |
| `tests/mainline-missed-runs.test.ts` | 整文件通过 | 3 |
| `tests/work-item-sources.test.ts` | 整文件通过 | 4 |
| `tests/clean-home-core-stores.test.ts` | 整文件通过 | 10 |
| `tests/object-link.test.ts` | 整文件通过 | 3 |
| `tests/home-event-actions.test.ts` | 整文件通过 | 6 |
| `tests/coding-background-tasks.test.ts` | Node 原生断言中止 | 0 |
| `tests/runtime-overview.test.ts` | 监听被拒（EPERM），Node 原生断言中止 | 6 |
| `tests/security-invariants-home-overview.test.ts` | Node 原生断言中止 | 0 |
| `tests/storage-partition-library.test.ts` | 整文件通过 | 41 |
| `tests/partition-platform-services.test.ts` | Node 原生断言中止 | 21 |
| `tests/plugin-sdk-subpaths.test.ts` | 整文件通过 | 8 |
| `tests/placement-provider-ambiguity.test.ts` | 整文件通过 | 63 |
| `tests/surface-home-contracts.test.ts` | 整文件通过 | 9 |

原生中止的日志记录 Node 24.15.0 的 `InternalCallbackScope::Close` 断言。真实 HTTP 监听和浏览器路径在本次环境中未完成验证。此次改动没有新增测试等待或隔离名单。

### 补充验证

- 单独运行分区隔离文件中的四个离线用例，四项通过。其中包含两个分区的生命周期独立及 AP-01 的总览路径隔离。
- 将请求体作为内存流交给构建产物中的工作台 HTTP 处理器，经过真实 Host、SQLite、分页动作和展示组合，逐一对比返回的 501 个有序对象及其挂载标记。该用例含数据准备耗时约 86 秒。
- 两个真实 Coding 分区库写入总览，逐页读取一条。撤掉第一个分区的可见性后，在交付时重读只得到第二个分区。分区复核为空时返回零行。此项覆盖投影和权限复核，HTTP 停用路由仍属于上表未完成的整文件路径。

本次原始测试与门禁日志保存在临时验证目录 `/private/tmp/molis-l1-2641-merge.URHqVR`。
