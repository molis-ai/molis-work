# BL-daily-a1-residuals

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-daily-a1-residuals | D0069：测试类型诊断的存量修复，不恢复已退役的错误计数门禁 | [daily-quality-low-a1 spec §3、§4](../archive/daily-quality-low-a1/spec.md)；[2026-11-08 日评](../../docs/reviews/daily-quality/2026-11-08-low.md) | 明确后续做 | 完整构建后实际剩10文件11条诊断，已有具体首批清单；不恢复计数门禁。 | 无 | 低 | 2026-11-08 日评原维护人（执行会话待分配） |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

保留 D0069 的存量修复；`package.json` 的 `typecheck:tests` 与 `tooling/types/tsconfig.tests.json` 仍在。原批准范围见 `specs/archive/daily-quality-low-a1/spec.md:83`、`docs/reviews/daily-quality/2026-11-08-low.md:253,290`。113-2 取消的是诊断数只降不升门禁，不据此重开“是否保留类型检查”的决定。

执行时先在对应源码和构建一致的头运行 `pnpm typecheck:tests`，按首批实际诊断选具体测试文件，区分真实参数/形状错误与过时构建/fixture 配置；不沿用旧 3,056/4,335 数字，不用 any、ignore、noCheck 或放宽产品断言清零。验收为所修文件类型通过及对应业务回归通过。CI 门禁不在本项自动授权内，已退役计数门禁不恢复。

这是低优先级测试维护，不是产品缺陷已修复；首批文件见下面的本次诊断；开工重核后按文件分配，不能与产品修复同时认领 tests/**。


2026-12-10 在本线完整构建后的 `0600da66a27162f7426e4bd44de183decff93819` 运行检查，实际为 **10个文件、11条诊断**（代码与main `ad6d493331` 相同）。这替代旧几千条数字，首批可按下表派发；不扩大到全tests目录。

| 文件与行 | 当前诊断 |
| --- | --- |
| scripts/memory-evaluation/environment.mts:89 | 已随 `3C #8`（决定 107）归档至 `docs/archive/memory-evaluation/`，无需再修。 |
| tests/assistant-attention.test.ts:188 | TS2554：要求1个参数，调用未给。 |
| tests/blueprint-adoption-service.test.ts:422,427 | 两条TS2322：string/null写入string字段。 |
| tests/context-onboarding-todo.test.ts:10 | TS6133：ONBOARDING_DRAFT_PART_CHARS导入未用。 |
| tests/contextual-fragment-offers.test.ts:122 | TS18048：card.summary可能undefined。 |
| tests/goals-tree-actions.test.ts:359 | TS2532：对象可能undefined。 |
| tests/issues-replication.test.ts:20 | TS2339：BuiltinPluginEntry无sync属性。 |
| tests/pages-comments.test.ts:104 | TS2345：anchor.kind被推断为string，不匹配text/document。 |
| tests/run-tests-pool.test.ts:480 | TS2790：delete目标不是可选属性。 |
| tests/side-panel-platform.test.ts:402 | TS7053：测试DOM对象缺动态索引签名。 |

每处按真实调用合同修正fixture/参数/类型推断或删除无用导入；不能以断言强转掩盖真实空值。相关实现行为若需改动，先回到对应功能需求。本次仅列诊断，没有修测试。
