# BL-b36-review-followups-roles

分组：9. 平台小项与工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b36-review-followups-roles | 角色添加面板支持Escape/焦点回位；能力包角色说明按界面语言呈现 | 第 36 批评审台 | 已知缺口 | 两处当前生产路径有明确行为缺口；其余旧补测/重构观察移除。 | BL-b36-roles-acceptance | 中 | 角色负责人 |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

| 子项 | 当前证据 | 预期与修复范围 |
| --- | --- | --- |
| 添加面板Escape | workbench/src/browser/characters/client.ts:138-147 首句在没有menu时直接return，只开add panel时Escape无效；:162-168只有按钮切换。 | 候选内Escape收起并回添加触发钮，若有菜单/抽屉先关内层，忙碌时不破坏提交；改client.ts及实际键盘行为测试，验再次打开。 |
| 能力包角色说明本地化 | modules/characters/src/action-handlers.ts:118,121,132,135硬编码中文；workbench/src/browser/kit/details.ts:22直接显示description。contracts/platform/kit-report.ts:117-118当前仍是string。 | 平台说明/管理标签改结构化词条并在界面按语言呈现，用户标题保持原文。贯通kit-report及标签合同、characters producer、horizontal/kit汇聚/校验、工作台消费者与三语词包；不能局部把TextRef塞进string或反读中文。 |

验收：zh/en/ja平台状态与标签正确、用户标题不被改写；角色候选Escape、焦点回位和菜单优先级正确。与BL-957同批安排角色相关文件，避免并行冲突。
