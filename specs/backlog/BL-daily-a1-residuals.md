# BL-daily-a1-residuals

分组：9. 平台小项与工程流程 / 工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-daily-a1-residuals | D0069：测试类型诊断的存量修复，不恢复已退役的错误计数门禁 | [daily-quality-low-a1 spec §3、§4](../archive/daily-quality-low-a1/spec.md)；[2026-11-08 日评](../../docs/reviews/daily-quality/2026-11-08-low.md) | 明确后续做 | 原批准先交检查命令，存量修复仍由测试主人接续；不把删除计数门禁等同修好类型错误。 | 无 | 低 | 2026-11-08 日评原维护人（执行会话待分配） |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

保留 D0069 的存量修复；`package.json` 的 `typecheck:tests` 与 `tooling/types/tsconfig.tests.json` 仍在。原批准范围见 `specs/archive/daily-quality-low-a1/spec.md:83`、`docs/reviews/daily-quality/2026-11-08-low.md:253,290`。113-2 取消的是诊断数只降不升门禁，不据此重开“是否保留类型检查”的决定。

执行时先在对应源码和构建一致的头运行 `pnpm typecheck:tests`，按首批实际诊断选具体测试文件，区分真实参数/形状错误与过时构建/fixture 配置；不沿用旧 3,056/4,335 数字，不用 any、ignore、noCheck 或放宽产品断言清零。验收为所修文件类型通过及对应业务回归通过。CI 门禁不在本项自动授权内，已退役计数门禁不恢复。

这是低优先级测试维护，不是产品缺陷已修复；具体文件清单必须由当时诊断确定，不能与产品修复同时认领 tests/**。
