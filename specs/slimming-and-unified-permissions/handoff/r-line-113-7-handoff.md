# R 线 113-7 交接状态（终版，2026-11-30）

本轮（用户指示「做到一半的独立任务做完」）已把交接检查点时在写的 7 刀全部做到合入。不开新刀。上一版检查点状态存为 r-line-113-7-handoff.checkpoint-1.md。

## 7 刀合入
| 刀 | PR | 合入提交（= 合入后 main） | 动 Rust |
|---|---|---|---|
| R4-16 资源 / 资料源 / 媒体类型 | #203 | b342685b3 | 否 |
| R4-04 只读工具并发 / 头尾截断 / image.mediaType / run-script | #204 | 8b156fdb4 | 否 |
| R4-18 ui-control / 测试替身 | #205 | b6309beb2 | 否 |
| R4-12b 任务板 / 调度 | #206 | 558166935 | 否 |
| R4-08 工作区放宽 + Host 存储守卫（正则判据撤回） | #207 | f040fbf83 | 是 |
| R4-06 效果策略小项 + 读不进对账 | #208 | 581143a32 | 否 |
| R4-20 流式先推后存 / run-blocks / 模型超时 180 s | #209 | ef8bb138e | 否 |

另：#202（docs/sync-113-7-not-done，用户账号名下合入，非 R 线）在 #206 之前进了 main（02b4336cf），各刀已同步。
上游最终 main：**ef8bb138e**（#209 合入后；没有打开的 PR）。

## 剩余排程（都未开写）
- R4-19（官方默认件，只新增可选导出）→ R4-09（装配 / MCP / 探测 / 配置；不改 guardrailOnError 默认并记 not-done；MCP 工具登记读 config.tool.maxTimeoutMs）。
- 并行：R4-11（子代理登记 / 恢复）、R4-12a（队列 / 后台 / 等待）。
- R4-10（坏行隔离 / 恢复），在 R4-11、R4-12a 之后。冲突预警：subagent-placement.ts ~116 行（R4-12b 已动）与 R4-11 同区。
- 测试归拢 1–2 个 PR。
- 文档收尾（合入 = 上游全部做完 → 最终 main 交统筹问用户换包）。

## 分给后续刀的遗留
- 给 R4-09：QUESTIONNAIRE_LIMITS 可配（config.tool）；observationTtlMs 是否从 surfaces.limits 挪进 config；config.source 从未传给 createSourceRegistry（装配 bug，ingestSourceFrom 每文件一整块、超 4000 字被隔离不可检索）；MCP 工具登记读 config.tool.maxTimeoutMs；guardrailOnError 默认不改、记 not-done。
- 后续刀或 not-done：ask-user 工具入参解析仍拒未知字段 / 形状错字段（宜宽容丢弃）；任务板默认 onFailure（要改模型工具 schema）；assess() 抖动升 destructive 保留；JPEG / WebP 截图不缩；测试替身 createMemorySurface 不核 expected；R4-04 并发池是滑动窗口、场景包里配错 maxParallel 无诊断；R4-20 首字前串行写与 onSteer 刷盘合并（OM-C14 余项）、块大小 / 并块门未进 config.session；R4-08 摄入跳过超限文件的开发期诊断（需新增 Work 可见 AuditKind）。
- 文档收尾要带：#198 低项（session-create 工具说明、behaviour-tail.md D、hand-off drop 不过滤历史）；#199 errors-exports.md A2 两句；#200 低项（model-session-tree.md B4/D、session-tree 记录先进程后落盘的取舍）；agent-loop-defaults.md B（maxTurns 8→20、护栏超时 5→30 s，App 传了值不受影响）；#199 合入提交 909b992a4 记进换包总表；各刀分片换包说明并入总表；下面「给 Work 换包的新增注意事项」并入总表。

## 本轮新增的未做项
- **W-07 检索正则放宽撤回**：语法判据三轮评审仍漏（`\p{` 无 `}` 死循环、多种形状比旧判据松），按 AGENTS §6.6 撤回，`assertPatternIsSafe` 与 main 逐字一致。根本解法：检索正则放进 worker 并掐时（或线性引擎），另起一刀。旧判据自身对「`(` 后接一长串量词字符」是平方级（2 万字符约 190 ms），一并留给那一刀。
- **模型 surface-observe 命中 ask 也能问**：要改 tool/core/invoke.ts 只读路径带 gate，并给 surface-observe `subjectOf: namedByOwner`（统筹定本轮不做）。
- **下一批接口窗口候选**：删 GUARDRAIL_FAILED、SOURCE_LIMIT_EXCEEDED、TOOL_PARALLEL_LIMIT、CODE_MODE_RESULT_TOO_LARGE；删公开但内置不用的 intoWaves / lockOn；并发宽度夹紧诊断单独起名（现沿用 tool-timeout-clamped，因 AuditKind 是封闭联合）；摄入跳过超限文件的诊断种类；轮次用尽改 AGENT_BUDGET_EXCEEDED；「护栏被跳过」专门信号；AGENTS.md §3.7.1 warn-and-continue 措辞对齐。

## 给 Work 换包的新增注意事项（文档收尾并入总表）
- 只读且幂等的工具执行器可能被同时调用（默认 4 个，config.tool.maxParallel；拿不准先设 1）。
- App 登记为读的工具若内部可能做写且结果会不明（抛 outcomeUnknown / EFFECT_RECONCILE_REQUIRED），必须登记成非读；否则 Agent 循环与 invokeAll 把它当普通失败、模型可能重试。
- 流式文字不是已存事实：Work 有几处把 text-delta 拼起来存下，要改成读边界事件或用 replay / readRunProgress；崩溃或重连后以回放为准。
- 跨 Runtime 读同一份存储的读者在并块频繁时可能拿到可重试的 STORAGE_UNAVAILABLE，再读一次即可。
- .prologue / .claude / .husky 按档位可写（.git 与 node_modules 仍只读）；SDK 之外信这两个目录的工具会读到 Agent 改过的内容（workspace-relax.md B16）。
- 其余见各刀分片换包说明：resource-source.md、tool-concurrency.md（A 节两条：image.mediaType 放宽；断言「观察里没有输出末尾」的测试要改）、ui-control-testing.md、taskboard-schedule.md、workspace-relax.md、effect-policy-items.md、streaming-append.md。

## 本机状态
- 上游：没有打开的 PR；7 个分支都已推送、与本地一致。
- 7 个子代理工作树（<仓库>/.claude/worktrees/agent-*）都干净、无未推送提交，可以丢。
- R 线主会话工作树（chore/claude-autocompact，#196 已合入）干净、无未推送提交。
- 只在本机的：便条目录里的 r-line-113-7-mapping.md（全部裁决明细）、r-line-module-relax-audit.md（逐模块松绑审计，后续刀要用）、r-line-writer-brief.md（写手规则模板）；scratchpad 里的 PR 正文草稿与评审复现脚本（内容已落进各 PR 与测试）。
