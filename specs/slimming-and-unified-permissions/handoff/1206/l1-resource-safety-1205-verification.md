# 第 113 批 L1 资源保护修复验证

提交 `76b80d5a9dc3779a473478d60c8bcc3b6ff8ee9c` 的父提交是 `442def4f54184c55ebbfdae3b24e0491488d5a4a`。提交末尾包含指定的 Co-Authored-By。原工作树为 `s/113-l1-paging-1205`，交付时 HEAD 仍是父提交，Git 工作树干净。沙箱拒绝创建原工作树的 `index.lock`，因此使用同目录下的 `l1-resource-safety-1205.bundle` 交付。`git bundle verify` 通过，并已在从父提交开始的独立检出执行 `git fetch` 和 `git merge --ff-only FETCH_HEAD`，核对结果与交付提交一致。

## 工程门禁

使用 Node 24.15.0 和 pnpm 11.9.0。以下四项均通过。

| 命令 | 结果 |
| --- | --- |
| `pnpm -s build` | 工作区构建成功 |
| `pnpm -s api:update` | 已提交生成的 API 快照，最终复跑零差异 |
| `pnpm -s health:check` | 通过，相对 origin/main 的 merge-base 为 `803ab2a0` |
| `pnpm -s typecheck:tests:check --base origin/main` | 通过，785 个文件共 3435 条既有诊断，与基线相同 |

## 修复对应的验证

| 路径 | 实际验证 |
| --- | --- |
| 观测脱敏与额度 | SDK 对未配对的私钥起始标记测量 CPU 随输入增长的比例，另验配对、嵌套标记与尾部保留。观测服务按实际 UTF-8 JSON 的字节数计账，覆盖引号、换行、多字节 detail 和 subjects。重开数据库后，刚好达到额度的报告完整入库，下一份遭拒。 |
| 验收请求流 | 同一生产 HTTP 处理器收到分块的无效 JSON。256 KiB 时进入解析并返回 400，多一个字节即返回 413。使用真实 IncomingMessage 和 ServerResponse，在内存中送入数据。另有经真实监听入口提交超大需求、复查原记录的回归用例。 |
| 总览同步 | 2,005 行的真实 SQLite 分区库分批投影，刷新挂起时查不到半份结果。两批之间另行提交的写入不会混入当前 SQLite 快照，删除游标行后仍可续读，中途停用后旧任务不能恢复记录。SDK 前缀删除在 SQLite 中正确处理补充平面字符和字面百分号。 |
| 全文搜索 | 同分、同时间、同标题时仍按唯一稳定位置续读。删除上一页结尾并穿插另一次搜索后，读取下一页没有重新计算排名，只有返回的三条正文被规范化。首次匹配与排序在 SQLite 中完成，后续页按排序键继续。 |
| 分页取消与放置 | 中止已排队、一直给新游标或当前页仍未返回的请求，均可结束收集，迟到的数据被丢弃。放置服务只对请求页的候选解析标题。SDK 负责可取消的执行，contracts 定义页面形状。 |
| 工作区文件 | 对超过 8 MiB 的真实文件读取正文与 Base64，跨块 UTF-8 字符、三字节分组、摘要与原始内容均核对。观测 Buffer.alloc 调用确认没有按文件全长分配。 |
| 模型输出 | 让同一文本流和同一空事件流分别经过大小不同的请求令牌预算。小预算会取消运行并归档，大预算完整返回。实现按每个请求的 max_output_tokens 折算，并受 Node 字符串物理容量约束。 |
| 总览绑定与路径 | 直接调用绑定时，非法 page_size 在读取提供方之前遭拒。复制到能力目录后的可空游标仍可识别，错误的类型成员仍遭拒绝。知识 glob 与 grep 的文件系统错误中带有绝对路径，公开 unread.reason 只保留安全原因。 |

首页提供方替换和权限复核的两个原有断言也已复测。修复 Schema 类型数组的比较后，完整首页合同 9/9、内容站点 21/21、知识工作区 4/4、个人同步 5/5 通过。保留第 501 个主线挂载和超额观测上报的原有 S- 断言。

## 离线整文件结果

标准协调器准备临时 Home 时监听 127.0.0.1，当前沙箱返回 EPERM。随后通过机器重任务槽运行 Node/tsx，每次一个文件、一个临时 Home、文件凭据后端，测试并发数为 1。26 个相关文件中有 18 个整文件通过。

| 通过的文件 | 通过用例 |
| --- | ---: |
| `tests/content-station-request-id.test.ts` | 21 |
| `tests/knowledge-agentic-search.test.ts` | 13 |
| `tests/knowledge-locate-budget.test.ts` | 8 |
| `tests/knowledge-reads.test.ts` | 14 |
| `tests/knowledge-service.test.ts` | 16 |
| `tests/knowledge-workspace.test.ts` | 4 |
| `tests/observation-layer.test.ts` | 23 |
| `tests/personal-sync-creative.test.ts` | 5 |
| `tests/placement-provider-ambiguity.test.ts` | 63 |
| `tests/placement-relation.test.ts` | 9 |
| `tests/plugin-sdk-subpaths.test.ts` | 8 |
| `tests/presentation-surface-contracts.test.ts` | 28 |
| `tests/project-arrival-http.test.ts` | 3 |
| `tests/runtime-sync-coordinator.test.ts` | 2 |
| `tests/scheduler.test.ts` | 37 |
| `tests/storage-partition-library.test.ts` | 41 |
| `tests/surface-home-contracts.test.ts` | 9 |
| `tests/workflow-content-actions.test.ts` | 9 |


其余 8 个文件保留为未通过。七个文件在 Node 24.15.0 的 `InternalCallbackScope::Close` 原生断言处中止，换用同一 Node 的内置 TypeScript 读取后仍能观察到原生中止。上一轮保存的 system-search 日志也记录了同一断言。side-panel-platform 的真实监听用例遇到 `listen EPERM`。文件未完整通过时，单独通过的回归只证明具体覆盖的路径。

- `tests/partition-platform-services.test.ts`，Node 原生退出断言。
- `tests/prologue-inference-native.test.ts`，Node 原生退出断言。
- `tests/security-invariants-home-overview.test.ts`，Node 原生退出断言。
- `tests/security-invariants-observation-records.test.ts`，Node 原生退出断言。
- `tests/security-invariants-partition-isolation.test.ts`，Node 原生退出断言。
- `tests/security-invariants-work-line-doors.test.ts`，Node 原生退出断言。
- `tests/side-panel-platform.test.ts`，回环监听 EPERM。
- `tests/system-search.test.ts`，Node 原生退出断言。

实际浏览器端到端与 CI 全套结果均未在此次本地交付中验证。
