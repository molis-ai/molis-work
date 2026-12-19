# Molis Work 文档入口

按你要做的事或规范分层选一条阅读路径；需要判断某项规则或事实以哪份文档为准时，查 [SSOT「文档各管什么」](SSOT-MATRIX.md#1-文档各管什么)。本页只导航，不另维护功能状态、包清单或执行规则。

## 按任务阅读

| 要做的事 | 从这里开始 | 按需继续 |
| --- | --- | --- |
| 使用产品、连接 Runtime | [产品介绍](../README.zh.md)（[English](../README.md)）→ [安装与维护](installation.md)（[English](installation.en.md)） | [Runtime 协议](runtime.md)（[English](runtime.en.md)）、[MCP 接入](mcp.md)（[English](mcp.en.md)） |
| 在仓库外写插件 | [安装版作者入门](../skills/molis-plugin-dev/authoring.md) · [制作技能内容包](platform/PLUGIN-DEVELOPMENT.md#skills-for-agents-methods) | [开发 Skill](../skills/molis-plugin-dev/SKILL.md) · [开发手册](platform/PLUGIN-DEVELOPMENT.md) |
| 维护随产品构建的内置插件 | [宿主装配](../skills/molis-plugin-dev/host.md) | [动作合同](../specs/action-architecture/spec.md) · 对应包 README |
| 定义公开状态或插件对象的状态机 | [平台词表](../packages/contracts/src/platform/state-vocabulary.ts) · [Manifest 声明 Skill](../skills/molis-plugin-dev/elements.md) | [状态机合同](../specs/state-machine-platform/spec.md)与[插件手册](platform/PLUGIN-DEVELOPMENT.md#state-and-state-machines) |
| 设计、修改或评审界面、交互与组件 | [统一设计指南](design/DESIGN.md) · [设计 Skill](../skills/molis-design-ui/SKILL.md) | [按场景布局](design/DESIGN.md#composition) · [选组件](design/DESIGN.md#components) · [颜色与边界](design/DESIGN.md#appearance) · [交互与恢复](design/DESIGN.md#interaction) · [工作台与插件](design/DESIGN.md#surfaces) · [组件板](../tooling/design-board/README.md) |
| 写界面文字、语言文件或调整主题 | [文案](design/DESIGN.md#copy) · [术语](system/GLOSSARY.md) · [外观](design/DESIGN.md#appearance) | [语言文件写法](../skills/molis-plugin-dev/text-and-appearance.md) · [平台装配](platform/UI-PLATFORM.md#5-ui-text-language-and-appearance) · [令牌与实现](../packages/design-system/README.md) |
| 修改平台、写代码、做重构或审 PR | [仓库协作规则](../AGENTS.md) → [代码质量与防腐开发规范](system/CODE-QUALITY-AND-ANTICORRUPTION.md) → [CLI 与开发](cli-and-development.md)（[English](cli-and-development.en.md)） | [SSOT 包归属](SSOT-MATRIX.md)、[包边界规则](system/PACKAGE-BOUNDARIES.md)、[包的开发要求](system/DEVELOPMENT-REQUIREMENTS.md)、[并行开发](system/PARALLEL-DEVELOPMENT.md)、[护栏与门禁](../tooling/gates/README.md)；改界面先读 [DESIGN](design/DESIGN.md)，调模型看 [Prologue AI Skill](../skills/molis-prologue-ai/SKILL.md)与[手册](platform/PROLOGUE-AI.md) |
| 遵循不干涉原则、平台-插件彻底解耦与统一长期权限（决定 70） | [决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) → [瘦身与统一权限总规范](../specs/slimming-and-unified-permissions/spec.md) | [第 113 批实施计划](../specs/post-anticorruption-roadmap/reference/batches/113.md)（覆盖 `C-01..C-12`、`L5-01..L5-16`、`S01..S22` Opt-In Manifest、`BLIND-01..28`、零签名/UUID/单扩展进程/`srcdoc` 与 `UnifiedPermissionService`） |
| 发布、安装维护或处理 Home 数据 | [发布策略](releases/POLICY.md) → [发布检查清单](releases/CHECKLIST.md) | [安装与维护](installation.md)、[Home 数据归属](system/HOME-DATA.md)、[合同变更](system/CONTRACT-CHANGES.md)；版本变化查 [CHANGELOG](releases/CHANGELOG.md)及该版本的发布记录 |
| 接续任务或确定下一步 | [规格书索引](../specs/README.md) → 对应任务的 spec、当前状态与证据 | [统一待办](../specs/BACKLOG.md)查剩余事项，[路线书](../specs/post-anticorruption-roadmap/spec.md)查依赖与排期，[需求开发流程](../specs/post-anticorruption-roadmap/reference/development-workflow.md)查从立项到收尾的步骤；[评审与巡检提示词](prompts/README.md)提供阶段性巡检与 PR 评审流程 |

## 规范文档总览（现行标准）

各规范文档的职责分工，见 [SSOT「文档各管什么」](SSOT-MATRIX.md#1-文档各管什么)。

| 类别 | 现行规范文档 |
| --- | --- |
| **总则与工程质量** | [仓库协作规则（`AGENTS.md`）](../AGENTS.md) · [代码质量与防腐开发规范](system/CODE-QUALITY-AND-ANTICORRUPTION.md) · [包的开发要求](system/DEVELOPMENT-REQUIREMENTS.md) · [并行开发与分层测试](system/PARALLEL-DEVELOPMENT.md) |
| **边界、安全与合同** | [包边界规则与包清单](system/PACKAGE-BOUNDARIES.md) · [安全不变量（`C-01..C-12`）](system/SECURITY-INVARIANTS.md) · [合同变更流程](system/CONTRACT-CHANGES.md) · [仓库卫生](system/REPOSITORY-HYGIENE.md) · [护栏口径](../tooling/gates/README.md) · [护栏脚本实现](../scripts/gates/README.md) |
| **架构与事实参考** | [SSOT 索引](SSOT-MATRIX.md) · [系统架构](system/ARCHITECTURE.md) · [调用链](system/CALL-CHAINS.md) · [术语表](system/GLOSSARY.md) · [Home 数据归属](system/HOME-DATA.md) · [架构决策（ADR）](decisions/README.md) |
| **领域手册与执行 Skill** | [平台机制](platform/README.md)（[Plugin 开发](platform/PLUGIN-DEVELOPMENT.md)、[Prologue AI](platform/PROLOGUE-AI.md)、[UI Platform](platform/UI-PLATFORM.md)、[出站网络](platform/NETWORK.md)） · [业务模块](modules/README.md) · [横向服务](horizontal/README.md) · [插件开发 Skill](../skills/molis-plugin-dev/SKILL.md) · [Prologue AI Skill](../skills/molis-prologue-ai/SKILL.md) · [统一设计指南](design/DESIGN.md) · [设计 Skill](../skills/molis-design-ui/SKILL.md) |

## 怎样判断材料的用途

| 材料 | 怎样使用 |
| --- | --- |
| 现行规范 | 从上方「规范文档总览」、[SSOT](SSOT-MATRIX.md#1-文档各管什么)和[规格书索引的「现行规范」](../specs/README.md#现行规范)进入。仓库红线与验证档位在 [`AGENTS.md`](../AGENTS.md)，长期编码与架构防腐规则在 [代码质量与防腐开发规范](system/CODE-QUALITY-AND-ANTICORRUPTION.md)；规范里的目标和约束不等于每项能力均已实现或发布。 |
| 巡检与评审提示词（非隐藏编码规范） | [评审与巡检提示词](prompts/README.md)（含[全仓防腐巡检](prompts/repository-anti-corruption.md)与[系统复查 / PR 单轮聚焦评审](prompts/repository-systematic-review.md)）只定义阶段性巡检与评审工作流，不再承载独立编码规则；日常开发规则一律以现行规范为准。 |
| 执行中或待验收的需求 | [规格书索引的「在做的」](../specs/README.md#在做的)也包含尚未实现的需求。读对应 spec 的状态、验收与证据；分支实现、合入 main、工程验证、产品实操与用户验收分别判断。 |
| 历史记录与已归档台账 | [文档归档索引](archive/README.md)、[规格书归档](../specs/archive/README.md)、[0.1.x Bug 台账](molis-work-bug-cards.md)与[已删除/已并入的 BL 编号](backlog-removed.md)保留当时的事实与决定，不作为当前操作步骤。归档不等于全部实现或验收通过，剩余事项见归档说明指向的待办。 |
| 评审与 QA 证据 | [评审记录索引](reviews/README.md)按日期列出审查、复审与日评；[QA 证据](qa/README.md)保留历史截图。两者都是当时基线的记录，当前状态看 spec、BACKLOG 与最新 PR。 |
| 设计与运营材料 | [统一设计指南](design/DESIGN.md)维护通用设计要求。[设计目录](design/README.md)另收录原型和探索稿。[产品运营文档](product-operations/README.md)用于产品表达与场景研究，使用时保留其基线、成熟度与示意标记。 |

遇到文档与实现不一致，沿 SSOT 找到 owner 后核对当前代码和验证记录，再修正对应说明。旧截图、历史报告或某次测试通过，都不能单独证明当前版本可用。
