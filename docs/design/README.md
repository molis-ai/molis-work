# 设计参考与原型（现役索引）

生产 UI 的权威规范见根目录 [DESIGN.md](../../DESIGN.md)，日常开发执行手册见 [设计与前端工程 Skill](../../skills/molis-design-ui/SKILL.md)，生产控件实件以组件板 `/__ui/catalog` 为准。本目录里的内容仅作**设计探路与视觉参考**，与生产规范冲突时以 `DESIGN.md` 与 `skills/molis-design-ui/` 为准。

2026-11-21 按[路线书决定 60](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-60)收口存量原型：4 套原型工具统一收归 [`kit/`](kit/README.md)，已落地或被取代的 50 份历史设计稿全部移入 [`archive/`](archive/README.md)，主目录只保留 **9 个高信噪比现役目录**；此后新增的定样记在第 3 节。

## 1. 唯一共享原型实件（画新原型只引这里）

- [组件板实件 kit](kit/README.md) — `pnpm build && node docs/design/kit/build.mjs` 一键生成全量 `kit.css / kit.js / settings.css` 与 `dist/`，取代已归档的 `_catalog`、`component-board`、`coding-frame`、`assistant-cards`

## 2. 现行视觉与壳层基准（2 份）

- [逐屏打磨第一轮：高保真样稿（含第十三版底栏 `helm.html`）](screen-polish/README.md)
- [Folio 配色定样](folio-baseline/README.md)

## 3. 未落地待实施原型

> 注：不再手写固定份数以免与目录漂移；以下仅列仍有效待实施的原型。`plugin-studio-main-path` 与 `studio-package-install` 已被[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70)（无插件版本号、创作台重塑为特化 Coding Agent）取代，移列下方「历史归档与决定 70 已取代原型」。

- [助理三条路径定样](assistant-proactive-paths/README.md)
- [37-1 · 生成页面运行、采用与恢复定样（原型）](generated-page-adoption/README.md)
- [第 37 批合并定样：36A 第一页挂载与事项工作台](batch-37-workbench/README.md) — 2026-11-23 新增，待用户确认；实现与定样同一个 PR，落地后移入归档
- [Onboarding 全程：可点的定样（路线书第 04 批）](onboarding-full-journey/README.md)
- [运行与恢复定样（第 25、26 批）](runtime-and-recovery/README.md)
- [主线：顶部事项切换定样（第 37-2 批）](work-mainline-switch/README.md)
- [Jelly 瘦身定样（第 112-2 批，用户选方案 B：日历旁放当天）](jelly-slim/README.md) — 2026-11-26 新增，实现与定样同一个 PR；落地核对完后按决定 60 移入归档
- [组装层设计语言定样（可点，待用户定方向）](composition-language/README.md) — 2026-12-04 新增：怎样把控件拼成一页（一张纸、一个主角、一条线），含「现在 / 新」对照和每屏预算
- [待办详情页定样（可点，已定稿）](todo-detail/README.md) — 2026-11-21 新增，实现与定样同一个 PR；落地核对完后按决定 60 移入归档

## 4. 历史归档与决定 70 已取代原型

- [设计原型历史归档索引](archive/README.md) — 已落地功能原型、已被新定样取代的早期方案与历史工具壳
- [创作台主路径定样（已由决定 70 / 第 113-5 批取代）](plugin-studio-main-path/README.md) — 旧阶段式创作台原型，现行创作台为特化 Coding Agent（见 [`114.md`](../../specs/post-anticorruption-roadmap/reference/batches/114.md)）
- [创作台安装单定样（已由决定 70 / 第 113-5 批取代）](studio-package-install/README.md) — 旧含 `1.0.0 → 1.1.0` 版本升级头与签名包原型，现行安装采用唯一 `plugin_uuid` 无版本号替换确认单
