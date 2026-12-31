# 评审记录索引

按日期与主题查现行仍有引用或尚在跟进的评审、日评与复审记录。它们是当时基线的记录，不是实时状态；当前状态看 `specs/README`、对应 spec 和 BACKLOG。

| 日期 / 文件 | 标题 | 当时状态 / 范围（未回写，当前看 spec） |
| --- | --- | --- |
| [adversarial-review-2026-11-01](adversarial-review-2026-11-01.md) | 全仓对抗式审查：问题台账 | 现行台账（2026-11-03 起只维护这一张表）。用户定只出报告，审查本身不执行整治；什么时候做、放在哪一批，看[路线书执行目录](../../specs/post-anticorruption-roadmap/spec.md#execution-batches)。 |
| [anthropic-capability-assembly-2026-10-18](anthropic-capability-assembly-2026-10-18.md) | 能力装配笔记：个人助理与 Coding | 设计笔记（2026-10-18，只读分析）。回答的是“Anthropic 那些能力在 Molis Work 里放在哪、由谁消费、怎么装”，不是实施 spec。 |
| [anthropic-ecosystem-assessment-2026-10-18](anthropic-ecosystem-assessment-2026-10-18.md) | Anthropic 插件生态对照评估 | 评估记录（2026-10-18，只读）。对照 Anthropic 的五个公开仓库，给出 Prologue、Molis Work 平台、Coding、个人助理的补充建议。 |
| [implicit-state-machines-2026-11-08](implicit-state-machines-2026-11-08.md) | Molis Work 隐式状态机盘点 | 审计报告（现行快照）。对象是本机 `main` 的 `5945c0271a`（2026-11-08）。只记录现状，不改代码，不含改造决定。 |
| [platform-capability-audit-2026-11-14](platform-capability-audit-2026-11-14.md) | 平台能力通用化审查 | 只读审查报告（2026-11-14）。10 处该是平台能力、现在各写一份的地方，已分进批次（决定 44），去处见路线书依赖图 11-14 一节。 |
| [platform-execution-audit-2026-12-26](platform-execution-audit-2026-12-26/recheck/README.md) | Work 与 Prologue 平台执行逻辑分叉复核 | 阶段一，[更新方案](platform-execution-audit-2026-12-26/recheck/README.md) · [PR 顺序](platform-execution-audit-2026-12-26/recheck/pr-sequence.tsv) · [原报告](platform-execution-audit-2026-12-26/report.md)（118 个能力组、111 个主体组合；原始归档 `phase1.zip`、`recheck-4161.zip` 与 7 份大明细 `.tsv` 已按仓库卫生规范移出工作树，仅保留文字摘要报告，校验与 Git 历史取回见原报告与复查页） |
| [2026-11-08-low](daily-quality/2026-11-08-low.md) | 2026-11-08 日评：低优先级 A/B 分类与方案 | 关联未结待办 `BL-daily-a1-residuals`（D0069 测试类型诊断存量修复）。 |
| [2026-11-08-medium-supplement](daily-quality/2026-11-08-medium-supplement.md) | 2026-11-08 中优先级 A 类：四项分层补充方案 | 四项补充方案均已获用户批准并完成代码实施（2026-11-09），仍由 `docs/system/PACKAGE-BOUNDARIES.md` 引用。 |
| [2026-11-08-test-types](daily-quality/2026-11-08-test-types.md) | 2026-11-08 D0069：tests 类型检查阶段交付 | 仍由 `docs/cli-and-development.md` 引用说明 `pnpm typecheck:tests` 来历。 |

## 已移出工作树的历史评审（保留在 Git 历史 `a45ddf09fc`）

其余 32 份无活跃引用的 2026-10～12 历史审查报告、PR 复审表（含 `pr-review-2026-10-17-to-20.csv`）、12 月个人同步基线与 `daily-quality/` 过程日志已于 2026-12-31 移出当前工作树，完整保留在 Git 历史（不改写历史）：

```sh
git ls-tree -r --name-only a45ddf09fc -- docs/reviews
git show a45ddf09fc:docs/reviews/<file>
```
