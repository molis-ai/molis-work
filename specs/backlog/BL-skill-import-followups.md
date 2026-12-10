# BL-skill-import-followups

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-skill-import-followups | 技能导入显示变化、体积与将移除的技能；Home 动作接受无项目上下文 | [08批](../post-anticorruption-roadmap/reference/batches/08.md)、[合同第6节](../skill-packs/contract-design.md#6-外部-skills-导入) | 已知缺口 | 预览漏读已给字段；Home scope 与处理器要求 project 不一致。 | 08 基础能力 | 中 | Codex（08 接续） |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

| 子项 | 当前证据 | 预期与修复范围 |
| --- | --- | --- |
| ① 预览与覆盖差异 | `apps/workbench/src/settings-skills.ts:57-76` 不显示候选 change/file_count/bytes；`apps/local-host/src/skill-import.ts:106-110` 已提供。confirm 直接同意安装，重导少选会替换旧包并删除未选技能（security-invariants-skill-import.test.ts:421-435）。 | 显示新建/更新与体积，并随当前勾选列出将移除的旧技能，确认前可见；不能只显示扫描时的默认选择差异。改 settings-skills.ts、skill-import.ts、contracts/services/skills.ts 的预览合同及 schema、工作台三语和导入/界面测试。 |
| ② Home 无项目调用 | contracts/services/skills.ts:496 的 person 为 scope:home，import preview/confirm 复用它；plugin-install-actions.ts:161-165,200-208 却要求 project_id。 | 按已接受 skill-packs/contract-design.md:346 的“无项目=个人空间”实现；只改导入动作的调用者归属，不放宽一般安装的本人授权。改 plugin-install-actions.ts 与无项目动作测试。 |

验收：新导入、重导增删/取消、选择变化、无项目个人空间/有项目导入、异步撤权后不安装；“从项目目录选择导入”另由 BL-skill-import-project-directory 承接，不混成该功能已完成。
