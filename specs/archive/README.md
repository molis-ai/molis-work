# 规格书归档

`specs/archive/` 存放已经归档的 spec：任务完成（包括只差用户验收）后按 [规格书规则](../README.md#归档) 移到这里。归档不等于全部实现或验收通过；每份 spec 开头写判定、依据和日期，剩余事项在 [统一待办](../BACKLOG.md)。

- 不在这里手写维护归档目录静态总数（以实时目录为准）；2026-10 以后的归档开头带有 `> 归档（…）` 块，较早归档按开头状态句和当时的归档说明读。
- 不在这里维护逐份汇总表：按目录名、`rg '^> 归档' specs/archive` 或 [梳理记录](../README.md#梳理记录) 查。
- 现行规范不归档，仍在 `specs/<task>/spec.md`，见[规格书索引的「现行规范」](../README.md#现行规范)。
- 历史文档与旧架构材料另见 [文档归档](../../docs/archive/README.md)。

2026-11-13 新增归档：daily-quality-d0002、d0071、d0039、d0244、d0038。

2026-12-12 新增归档：action-input-contracts。

2026-12-19 新增归档（`3C #29` / 决定 107）：molis-work-architecture-reorganization、plugin-platform-v2、desktop-startup（`<3s` 目标已并入 `REL-1`）、catalog-consolidation（12 条审计发现已并入 `91B-3`）、craft-finish、onboarding-coverage/{role-scope-contract,role-service-design}.md、coding-plugin/（历史子稿 12 项，保留 `spec.md` 与 `next-requirements.md`）；`service-matrix.md` 与 `delegation-contract-design.md` 迁至 `docs/platform/`。

2026-12-29 新增归档（已完成单 PR 规格书收口）：dataset-figure-choices（`#4572`）、earlier-attachment-positions（`#4574`）、exact-figure（`#4571`）、image-copy-result（`#4573`）、jelly-last-date（`#4570`）、jelly-repeat-change（`#4569`）、pages-reading-outline（`#4166`）、plugin-frame-text（`#4186`）、project-terminal-idle（`#4613`）；同期将中文第 39 批设计草稿 `delegation-contract-design.md` 从 `docs/platform/` 迁回 `specs/agent-approval/`。

2026-12-30 新增归档（12-29 日评收口 · 用户决定 8）：screen-polish、plugin-equal-standing、computer-use、documentation-consolidation（`specs/risk-plugin` 待在途 PR `#4741` 合入后再归档）。

2026-12-31 新增归档（全仓文档与规格书梳理收口 · Phase 2+3）：
- 第一批（9 份）：risk-plugin（`#4741` 合入后按 12-29 用户决定 8 归档，剩余事项见 `BL-b17-risk-acceptance`/`BL-risk-review-history-adopt`/`BL-risk-links-batch`）、coding-review-flow（`#4667`）、discussion-side-drop（`#4646`）、workbench-side-regressions（`#4645`）、bl-product-followups（`#2956`，`evidence/` 截图移至 Git 历史 `a45ddf09fc`）、roadmap-delivery-order（`#3086`/`#3152`/`#3525`）、settings-directory（`#4540`）、official-plugin-directory（`#4377`/`#4549`）、language-quality（`#4163`）；补齐决定 107 归档的 `plugin-platform-v2`、`molis-work-architecture-reorganization`、`craft-finish` 三份归档头与相对路径。
- 第二批（17 份，经用户确认 C7a）：plugin-specials-demotion、prompt-governance、project-discussion、draft-and-return、skill-packs、automation-recommender、agent-approval、ai-development-handbook、plugin-tab-groups、workbench-experience-upgrade（`img/*.jpg` 与 `index.html` 移至 Git 历史 `a45ddf09fc`）、agent-text-audit、character-creation、plugin-recent-and-artifact-read、feed-bounded-reads、plugin-uuid-install、account-switch-refresh、prologue-adoption。
- 同期按 C4 将零外部引用且无验收编号门禁依赖的历史归档 `spec.md` 与伴随稿移至 Git 历史 `a45ddf09fc`（保留全部带验收编号及被活文档/路线书/测试引用的归档目录）。
