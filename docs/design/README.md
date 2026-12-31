# 界面设计与原型

[统一设计指南](DESIGN.md)是工作台、插件和组件板共同的设计依据。设计和评审从这里开始。

- **组织内容**　[场景与布局](DESIGN.md#composition) · [组件选择](DESIGN.md#components) · [表格与卡片](DESIGN.md#tables-and-cards) · [图表](DESIGN.md#data-charts)
- **处理层次**　[颜色、边界与光影](DESIGN.md#appearance) · [动效](DESIGN.md#motion) · [文案](DESIGN.md#copy)
- **走通操作**　[交互与恢复](DESIGN.md#interaction) · [焦点与可访问性](DESIGN.md#focus-and-accessibility) · [工作台与插件](DESIGN.md#surfaces) · [验收](DESIGN.md#verification)

开发时用[设计 Skill](../../skills/molis-design-ui/SKILL.md)定位任务，在[组件板](../../tooling/design-board/README.md)试用共享部件。下面的原型供比较方案和追溯决定，正式页面的交付情况查对应任务与实现。

2026-11-21 按[路线书决定 60](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-60)收口存量原型：4 套原型工具统一收归 [`kit/`](kit/README.md)，已落地或被取代的 50 份历史设计稿全部移入 [`archive/`](archive/README.md)，之后落地的也陆续归到那里。此后新增的定样记在第 3 节。

## 1. 唯一共享原型实件（画新原型只引这里）

- [组件板实件 kit](kit/README.md) — `pnpm build && node docs/design/kit/build.mjs` 一键生成 `kit.css / kit.js` 与 `dist/`（含 `dist/settings.css`），`--check` 校验漂移；取代已归档的 `_catalog`、`component-board`、`coding-frame`、`assistant-cards`

## 2. 视觉与壳层参考

- 工作台底栏 · Mention（原 `workbench-mention/Mention.html` 及 `?draft=multi` / `?draft=long` 三种状态样稿，91B-1 与 111-3a 组合设计参考）已移出当前工作树，保留在 Git 历史（`a45ddf09fc`）。
- [组装层设计语言对照稿](composition-language/README.md)展示同一组内容的不同排法（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md` 索引）。现行口径见[页面组合](DESIGN.md#composition)，采用情况见[组件板任务](../../specs/archive/catalog-consolidation/spec.md)。
- [逐屏打磨第一轮：高保真样稿（原含第十三版底栏 `helm.html`，原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md` 索引）](screen-polish/README.md)
- [统一设计指南（`DESIGN.md`）](DESIGN.md) — 工作台视觉、交互、组件与验证的唯一设计依据（原 5 行短索引 `taste.md` 已移除）

## 3. 按任务查找原型

> 注：不再手写固定份数以免与目录漂移；以下按任务列出参考稿，实施状态以对应规格和代码为准。`plugin-studio-main-path` 与 `studio-package-install` 已被[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（无插件版本号、创作台重塑为特化 Coding Agent）取代，移列下方「历史归档与决定 70 已取代原型」。

- [122-3 · 事项关联交互样稿（可点）](matter-links/index.html) — 事项中的关联内容、先后关系与预览交互样稿（使用本地示例，刷新复原）
- [133-1 · 助理最大化对话界面](assistant-maximized/README.md)（2026-12-21 已定，批次已合入） · [打开交互稿](assistant-maximized/index.html)。
- [65-0 · 没有系统沙箱时的知情放行（已确认，批次已合入）](command-sandbox-consent/README.md) — 2026-12-20 新增（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）：「命令执行」里写明没有系统沙箱，本人勾选后生效，只对这台电脑、随时可撤回，放行后每条命令仍逐条问。
- [131-1 · 外部会话页面与工作台内整理](external-sessions/README.md)（2026-12-20 已定，批次已合入）。[首次接入](external-sessions/index.html#first) · [查找与阅读](external-sessions/index.html#read) · [整理稿](external-sessions/index.html#summary)。交接预演留给第 115 批。
- [整体设计（可点，工作台骨架 2026-12-14、91-2T 任务板 2026-12-15、111-3a 空间与发布 2026-12-17 已定稿，其余各批细节待确认）](whole-product/index.html)：91-0c、91-2T、111-3a、114-2、115 两波、116-1～126-1、128-1，以及 114-4、114-6、63-2、75-A、129-6、REL-4、SRV 各批的定样合成一版。点「按批次看」逐批翻；每批定了什么、对应哪几屏、和路线书不同的地方见[说明](whole-product/README.md)
- [91B-3 · Cognia 定样（可点，已确认，批次已合入）](cognia-library/README.md) — 2026-12-20 新增：搜索和提问合成一个框，草稿上列表，阅读和编辑就在页面上，导入先看再写。
- [105-1b · 一轮多项待批的逐项选择与命令执行档位定样（批次已合入）](batch-review-105-1b/README.md) — 2026-12-15 新增（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）：本人定了批量审批用 D（一次一张卡），视觉按 #3226 整体设计重画，A / B / C 留作对比；档位开关只放设置页（甲）。
- [91B-3 · Git 定样（可点，已确认，批次已合入）](git-changes/README.md) — 2026-12-20 新增：列表做首页、打开的文件占满中间，一次能暂存多个文件，审批卡只显示改动，冲突逐处选。
- [134-1 · 对话内体验定样（可点，已确认，批次已合入）](conversation-reading/README.md) — 2026-12-23 新增：助理和 Coding 一轮对话怎么读，资料就近放，附件先看一眼、做出来的直接打开，过程收在原处。
- [115-9 · Git 的 PR 定样（可点，已确认）](git-pull-requests/README.md) — 2026-12-23 新增：PR 在 Git 首页原处展开，修复、批准、回复、评审和合并都不换页，提交写明谁签名。方案见 [spec](../../specs/git-pull-requests/spec.md)
- [126-2 · 一句话做一套风格（可点）](custom-appearance/README.md) — 2026-12-23 新增：真实模型按六句话做出的六套外观，和「只改一处」的效果。126-2 本期暂停，没有请用户逐屏确认，留给恢复时用
- [助理三条路径定样](assistant-proactive-paths/README.md)（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）
- [37-1 · 生成页面运行、采用与恢复定样（原型）](generated-page-adoption/README.md)（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）
- [第 37 批合并定样与事项工作台](batch-37-workbench/README.md) 已于 2026-11-23 确认设计，工程交付见 [#2288](https://github.com/molis-ai/molis-work/pull/2288)（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）。实机体验另验。
- [Onboarding 全程：定样说明（路线书第 04 批）](onboarding-full-journey/README.md)（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）
- [主线：顶部事项切换定样（第 37-2 批）](work-mainline-switch/README.md)（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）
- [Jelly 瘦身定样（第 112-2 批，用户选方案 B：日历旁放当天，批次已合入）](jelly-slim/README.md) — 2026-11-26 新增（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）。
- [待办详情页定样（已定稿，批次已合入）](todo-detail/README.md) — 2026-11-21 新增（原型 HTML/JS/CSS 已移至 Git 历史 `a45ddf09fc`，保留 `README.md`）。

## 4. 历史归档与决定 70 已取代原型

- [设计原型历史归档索引](archive/README.md) — 已落地功能原型、已被新定样取代的早期方案与历史工具壳
- [运行与恢复定样（第 25、26 批，已归档）](archive/runtime-and-recovery/README.md) — 按 `3C #28` 归档（决定 70 / `REL-2..4` 豁免注记见对应批次）
- [创作台主路径定样（已由决定 70 / 第 113-5 批取代）](plugin-studio-main-path/README.md) — 旧阶段式创作台原型，HTML/JS/CSS 样稿已清理至 Git 历史（仅保留 `README.md` 索引），现行创作台为特化 Coding Agent（见 [`114.md`](../../specs/post-anticorruption-roadmap/reference/batches/114.md)）
- [创作台安装单定样（已由决定 70 / 第 113-5 批取代）](studio-package-install/README.md) — 旧含 `1.0.0 → 1.1.0` 版本升级头与签名包原型，HTML/JS/CSS 样稿已清理至 Git 历史（仅保留 `README.md` 索引），现行安装采用唯一 `plugin_uuid` 无版本号替换确认单
