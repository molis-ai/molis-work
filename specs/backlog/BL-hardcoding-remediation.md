# BL-hardcoding-remediation

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-hardcoding-remediation | 写死与不灵活逻辑整改。分 8 组：A 插件一条路、B 结构化输出、C 截断与上限、D 时间与地区、E 一份事实一个主人、F 检索与判断、G 模型可见文本（并入 127）、H 环境变量。先合 Wave 0 薄合同，再按组并行小 PR，改到哪里同 PR 删到哪里 | 2026-12-08 全仓写死逻辑盘点与用户弹窗裁定（[方案](../hardcoding-remediation/spec.md) §9 Q1–Q4；[盘点清单](../hardcoding-remediation/inventory.md)） | 未实现 | 方案刚定；部分条目与 113.3 在途 PR（#2801、#2809 等；#2808、#2815 已合）及第 127 批重叠，需等其合入后复核 | 113.3 在途 PR；第 127 批（G 组）；词表整改 #2800 → #2810 → #2824（A、B 组的 agent-host 与 coding 部分排在其后） | 高 | Claude（方案维护）；各组实现待分配 |

## 要点

- 方案与分批：[`specs/hardcoding-remediation/spec.md`](../hardcoding-remediation/spec.md)；逐条位置与状态：[`inventory.md`](../hardcoding-remediation/inventory.md)。
- 开发规范已入[防腐规范 §4.6](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#46-写死与不灵活逻辑谁说了算就由谁定)，PR 模板与批次执行手册第六节第 ④ 类同步引用。
- 待用户定：Q5（新项目默认带 Schedule 的预设从平台模块挪到发行配置）。
- 做完一组就在 `inventory.md` 把对应条目改为「已合 #N」；全部结清后删除本条目。
