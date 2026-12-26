# BL-post113-ui-copy-audit-and-i18n-hygiene

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-ui-copy-audit-and-i18n-hygiene | 清零 `node scripts/audit-ui-copy.mjs --strict` 现网 10 项告警（6 条规则）、统一 `en.json` 中残留的 `round`→`turn` 英文措辞（10 处对话轮次文案）（未引用词条清理已由 127-4c 完成）；在**第 113 批收口完成后集中优化波**统一收口并评估接入 CI | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`scripts/audit-ui-copy.mjs`、`scripts/gates/translations.mjs` | 已知缺口 | `audit-ui-copy.mjs --strict` 当前仅按需执行、未接 CI；剩余措辞调整涉及多包语言资源，留待第 113 批收口后集中优化波统一处理 | 第 113 批收口完成后（将 `audit-ui-copy --strict` 接入 CI 属于门禁变更，改动门禁/CI 需先经用户确认） | 中 | D／工作台语言与文案维护人（执行会话待分配） |

## 现网基线与优化要点（2026-12-14 本分支更新）

- **2026-12-14 本分支已完成（见 [bl-next-1214](../archive/bl-next-1214/spec.md)）**：
  - 原 2026-12-06 基线的 10 项及之后主线新增的 **149 项非中英混排标本 UI 文案告警已全部清零**（涉及 17 份语言文件，涵盖 `en.retired-term`、`en.round-drift`、`zh.arch-jargon`、`zh.retired-term`、`zh.beginner-jargon`、`zh.bureaucratic-tone`、`zh.bare-empty`、`zh.bent-quotes`）。
  - 英文 `round` → `turn` 用词已统一：`apps/workbench/resources/locales/en.json` 中 10 处会话／任务轮次文案与 `plugins/native/coding/locales/en.json` 中 15 处 `en.round-drift` 已改为 `turn`/`turns`；保留面试轮次标本（`workbench.navigation-specimens.second-interview-round-notes`）、同步轮次（`workbench.sync-error.{round-invalid,cycle-closed}`）与区分轮／步的预算项（`workbench.settings-assistant.{budget-round-turns,budget-auto-rounds}`）。
  - 未引用词条键清理已由 127-4c 完成并由 `scripts/gates/translations.mjs` 持续门禁。
- **剩余待决项（涉及门禁／CI 改动，须先经用户确认）**：
  1. `node scripts/audit-ui-copy.mjs --strict` 当前仅余 **70 项**告警，**全部**来自 `apps/workbench/resources/locales/catalog/{en,ja}.json` 中的 `workbench.catalog.assistant-mixed.*`（`en.cjk-leak` 43 项 + `ja.simplified-chinese-leak` 27 项）——这些条目是 `#3127` 有意设立的中英混排排版标本（`assistantBoardSamples(0, "mixed")`），因本轮不改门禁脚本未修改 `scripts/audit-ui-copy.mjs` 的豁免规则。待用户批准在 `scripts/audit-ui-copy.mjs` 中为 `workbench.catalog.assistant-mixed.*` 标本加白名单后，`--strict` 即可归零。
  2. 上述白名单确认归零后，评估是否将 `node scripts/audit-ui-copy.mjs --strict` 纳入 `.github/workflows/ci.yml`（**改动门禁/CI 需先经用户确认**）。
- **关联已有条目（不重复建设）**：共用词典键归属已随 [#2952](https://github.com/molis-ai/molis-work/pull/2952) 核销；其余硬编码日期／导出 `lang` 残余见 [BL-b16-language-hardcoding-residual](BL-b16-language-hardcoding-residual.md)。
