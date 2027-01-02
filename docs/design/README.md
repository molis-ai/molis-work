# 界面设计与原型

[统一设计指南](DESIGN.md)是工作台、插件和组件板共同的设计依据。设计和评审从这里开始。

- **组织内容**　[场景与布局](DESIGN.md#composition) · [组件选择](DESIGN.md#components) · [表格与卡片](DESIGN.md#tables-and-cards) · [图表](DESIGN.md#data-charts)
- **处理层次**　[颜色、边界与光影](DESIGN.md#appearance) · [动效](DESIGN.md#motion) · [文案](DESIGN.md#copy)
- **走通操作**　[交互与恢复](DESIGN.md#interaction) · [焦点与可访问性](DESIGN.md#focus-and-accessibility) · [工作台与插件](DESIGN.md#surfaces) · [验收](DESIGN.md#verification)

开发时用[设计 Skill](../../skills/molis-design-ui/SKILL.md)定位任务，在[组件板](../../tooling/design-board/README.md)试用共享部件。新原型从[共享实件](kit/README.md)取样式和部件。先运行 `pnpm build`，再运行 `node docs/design/kit/build.mjs`，可加 `--check` 核对已提交的文件。

## 查看当前界面

[中文首页](../../README.zh.md#现在的工作台)和[英文首页](../../README.md#the-workbench-today)展示同一个示例项目在桌面和窄屏下的首页。当前工作台的[顶栏与底栏](../../apps/workbench/src/immersive-shell.ts)、[项目首页](../../apps/workbench/src/project-home.ts)和[皮肤](../../packages/design-system/resources/skins/)分别由对应模块维护。

## 仍可操作的样稿

样稿用于比较方案或复核已确认的交互，使用示例数据。产品行为、工程进度和验收范围见对应需求与实现。

| 任务 | 样稿 | 使用范围 |
| --- | --- | --- |
| [整体设计](whole-product/README.md) | [按批次看](whole-product/index.html) · [外壳对比](whole-product/shell.html) | 按批次查定样与备选方案。工作台骨架以[第七版外壳](whole-product/README.md#shell-cards)为准 |
| [134 · 对话阅读](conversation-reading/README.md) | [生成对照页](conversation-reading/README.md) | 三种排法仍用于[试用者对照](../../specs/backlog/BL-conversation-reading.md)。实际接入见[联合验收记录](../../specs/conversation-execution-ui/spec.md#conversation-134-6-record) |
| [122-3 · 事项关联](../../specs/work-mainline/spec.md) | [第三版交互稿](matter-links/index.html) | 核对关联内容的预览、固定和先后关系 |
| [133-1 · 助理最大化](assistant-maximized/README.md) | [场景演示](assistant-maximized/index.html) | 对照新对话、长文、任务与草稿恢复，范围见[事项线](../../specs/work-line/spec.md#assistant-maximized) |
| [131-1 · 外部会话](external-sessions/README.md) | [首次接入](external-sessions/index.html#first) · [阅读](external-sessions/index.html#read) · [整理](external-sessions/index.html#summary) | 会话接入与整理。交接另看[115 批定样](whole-product/index.html#ses-idle) |
| [126-2 · 自定义外观](custom-appearance/README.md) | [六套示例](custom-appearance/index.html) | [本期暂停](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-117)，保留供恢复时比较 |

## 设计记录

以下保留定样时的选择和理由。已撤下的演示文件可以按各页注明的提交从 Git 历史取回。

- **插件页面**　[知识库](cognia-library/README.md) · [Git 改动与冲突](git-changes/README.md) · [Git 的 PR 与提交签名](git-pull-requests/README.md)
- **助理与审批**　[主动协助](assistant-proactive-paths/README.md) · [多项待批与执行档位](batch-review-105-1b/README.md) · [无系统沙箱时的知情放行](command-sandbox-consent/README.md)
- **引导与工作区**　[首次引导](onboarding-full-journey/README.md) · [生成页采用与恢复](generated-page-adoption/README.md) · [事项切换](work-mainline-switch/README.md) · [事项工作台](batch-37-workbench/README.md)
- **布局探索**　[组合方式](composition-language/README.md) · [逐屏打磨与早期底栏](screen-polish/README.md) · [历史归档](archive/README.md)
- **创作台旧方案**　[阶段式创作](plugin-studio-main-path/README.md)与[带版本号的安装单](studio-package-install/README.md)已被[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)取代。现行实现见[插件创作台](../../horizontal/plugin-studio/README.md)。
