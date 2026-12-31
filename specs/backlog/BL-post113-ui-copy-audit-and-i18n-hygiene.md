# BL-post113-ui-copy-audit-and-i18n-hygiene

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-ui-copy-audit-and-i18n-hygiene | 清零 `node scripts/audit-ui-copy.mjs --strict` 当前剩余告警并评估接入 CI（原 `en.json` `round`→`turn` 已于 2026-12-14 完成，未引用词条清理已由 `127-4c` 完成；2026-12-31 复测余 82 项：65 项有意混排标本 + 12 项 `zh.bureaucratic-tone` + 2 项 `zh.bare-empty` + 3 项 `src.hardcoded-intl-zh`） | 2026-12-06 仓库健康审计（2026-12-31 复测校准）；`scripts/audit-ui-copy.mjs`、`scripts/gates/translations.mjs` | 已知缺口 | `audit-ui-copy.mjs --strict` 当前仅按需执行、未接 CI；需清理新增的 17 项非标本告警并待用户批准混排标本白名单及是否接入 CI | 第 113 批收口完成后（修改 `audit-ui-copy.mjs` 规则或将其接入 CI 均属于门禁变更，改动门禁/CI 需先经用户确认） | 中 | D／工作台语言与文案维护人（执行会话待分配） |

## 现网基线与优化要点（2026-12-14 本分支更新）

- **2026-12-14 本分支已完成（见 [bl-next-1214](../archive/bl-next-1214/spec.md)）**：
  - 原 2026-12-06 基线的 10 项及之后主线新增的 **149 项非中英混排标本 UI 文案告警已全部清零**（涉及 17 份语言文件，涵盖 `en.retired-term`、`en.round-drift`、`zh.arch-jargon`、`zh.retired-term`、`zh.beginner-jargon`、`zh.bureaucratic-tone`、`zh.bare-empty`、`zh.bent-quotes`）。
  - 英文 `round` → `turn` 用词已统一：`apps/workbench/resources/locales/en.json` 中 10 处会话／任务轮次文案与 `plugins/native/coding/locales/en.json` 中 15 处 `en.round-drift` 已改为 `turn`/`turns`；保留面试轮次标本（`workbench.navigation-specimens.second-interview-round-notes`）、同步轮次（`workbench.sync-error.{round-invalid,cycle-closed}`）与区分轮／步的预算项（`workbench.settings-assistant.{budget-round-turns,budget-auto-rounds}`）。
  - 未引用词条键清理已由 127-4c 完成并由 `scripts/gates/translations.mjs` 持续门禁。
- **剩余待处理项（2026-12-31 复测）**：
  1. `node scripts/audit-ui-copy.mjs --strict` 现报 **82 项**（5 条规则）：
     - **65 项有意混排标本**：`apps/workbench/resources/locales/catalog/{en,ja}.json` 中的 `workbench.catalog.assistant-mixed.*`（`en.cjk-leak` 39 项 + `ja.simplified-chinese-leak` 26 项），待用户批准在 `scripts/audit-ui-copy.mjs` 加白名单。
     - **17 项非标本项**：`zh.bureaucratic-tone` 12 项（`matters`/`home`/`kit`/`coding`/`schedule` 中的「尚未」「暂无」）、`zh.bare-empty` 2 项（`workbench.desk.empty`、`workbench.home.cell.nothing-yet`）、`src.hardcoded-intl-zh` 3 项（`observation/src/summary.ts`、`plugin-sdk/src/card-values.ts`、`plugin-sdk/src/ui/message-format.ts` 的 `Intl.DateTimeFormat` 固定时区/ISO 日期格式用法）。
  2. 上述清理与白名单确认归零后，评估是否将 `node scripts/audit-ui-copy.mjs --strict` 纳入 `.github/workflows/ci.yml`（**改动门禁/CI 需先经用户确认**）。
- **关联已有条目（不重复建设）**：共用词典键归属已随 [#2952](https://github.com/molis-ai/molis-work/pull/2952) 核销；其余硬编码日期／导出 `lang` 残余见 [BL-b16-language-hardcoding-residual](BL-b16-language-hardcoding-residual.md)。
