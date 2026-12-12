# BL-b36-review-followups-roles

分组：9. 平台小项与工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b36-review-followups-roles | 角色添加面板支持Escape/焦点回位；能力包角色说明按界面语言呈现 | 第 36 批评审台 | 部分实现 | 候选面板键盘操作在本分支修复，能力包角色说明的三语合同待统一。 | BL-b36-roles-acceptance | 中 | 角色负责人 |

2026-12-12 复核。保留原两项验收与归属。

| 子项 | 当前证据 | 预期与修复范围 |
| --- | --- | --- |
| 添加面板 Escape | 本分支在项目角色候选区及触发钮处理 Escape。菜单先关闭，未完成的提交及输入法不受干预。 | `project-role-picker.e2e.test.ts` 在隔离浏览器实测菜单优先、候选收起、触发钮回焦和再次打开。 |
| 能力包角色说明本地化 | modules/characters/src/action-handlers.ts:118,121,132,135硬编码中文；workbench/src/browser/kit/details.ts:22直接显示description。contracts/platform/kit-report.ts:117-118当前仍是string。 | 平台说明/管理标签改结构化词条并在界面按语言呈现，用户标题保持原文。贯通kit-report及标签合同、characters producer、horizontal/kit汇聚/校验、工作台消费者与三语词包；不能局部把TextRef塞进string或反读中文。 |

验收：zh/en/ja平台状态与标签正确、用户标题不被改写；角色候选Escape、焦点回位和菜单优先级正确。与BL-957同批安排角色相关文件，避免并行冲突。
